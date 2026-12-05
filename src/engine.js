import crypto from "node:crypto";
import { store } from "./store.js";
import { executeStep, evaluateCondition } from "./runners.js";

const pendingApprovals = new Map();
const MAX_CONCURRENT_RUNS = Number(process.env.AGENTFLOW_CONCURRENCY || 6);
let activeRuns = 0;
const queue = [];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function resolveApproval(runId, approved) {
  const resolver = pendingApprovals.get(runId);
  if (!resolver) return false;
  pendingApprovals.delete(runId);
  resolver(approved);
  return true;
}

export function enqueueWorkflow(workflow, emit, options = {}) {
  const runId = options.resumeRunId || `run_${crypto.randomBytes(4).toString("hex")}`;
  const existing = options.resumeRunId ? store.getRun(options.resumeRunId) : null;

  const initialContext = existing?.context || {
    inputs: options.inputs || {},
    trigger: options.trigger || { type: "manual", payload: {} },
    steps: {}
  };

  if (options.inputs && !existing) {
    initialContext.inputs = options.inputs;
  }

  if (!existing) {
    store.createRun({
      id: runId,
      workflow_id: workflow.id,
      trigger_type: options.trigger?.type || "manual",
      status: "queued",
      started_at: new Date().toISOString(),
      context: initialContext
    });
  } else {
    store.updateRun(runId, "queued", initialContext, null);
  }

  emit("run:update", { runId, workflowId: workflow.id, status: "queued" });
  queue.push({ workflow, emit, runId, initialContext });
  drainQueue();
  return runId;
}

function drainQueue() {
  while (activeRuns < MAX_CONCURRENT_RUNS && queue.length > 0) {
    const job = queue.shift();
    activeRuns++;
    runWorkflow(job.workflow, job.emit, job.runId, job.initialContext).finally(() => {
      activeRuns--;
      drainQueue();
    });
  }
}

async function runWorkflow(workflow, emit, runId, context) {
  store.updateRun(runId, "running", context);
  emit("run:update", { runId, workflowId: workflow.id, status: "running" });

  const steps = workflow.steps || [];
  const completed = new Set(Object.keys(context.steps || {}));
  const maxRunTokens = Number(workflow.maxRunTokens || process.env.AGENTFLOW_MAX_RUN_TOKENS || 6000);

  for (const [stepId, val] of Object.entries(context.steps || {})) {
    if (val?.error) {
      completed.delete(stepId);
      delete context.steps[stepId];
    }
  }

  try {
    while (completed.size < steps.length) {
      const ready = steps.filter((s) => {
        if (completed.has(s.id)) return false;
        const deps = s.dependsOn || [];
        return deps.every((dep) => {
          if (!completed.has(dep)) return false;
          if (context.steps[dep]?.skipped && !s.alwaysRun) return false;
          return true;
        });
      });

      const skippedNow = steps.filter((s) => {
        if (completed.has(s.id) || ready.some((r) => r.id === s.id)) return false;
        const deps = s.dependsOn || [];
        return deps.some((dep) => completed.has(dep) && context.steps[dep]?.skipped) && !s.alwaysRun;
      });

      for (const s of skippedNow) {
        context.steps[s.id] = { output: "", skipped: true };
        completed.add(s.id);
        store.addStepLog({
          run_id: runId,
          step_id: s.id,
          status: "skipped",
          provider_info: "branch-skip",
          output: "Omitido por condición de rama"
        });
        emit("step:update", { runId, stepId: s.id, status: "skipped", output: "Omitido por rama" });
      }

      if (ready.length === 0 && skippedNow.length === 0) {
        throw new Error("Ciclo de dependencias o paso inalcanzable en el DAG.");
      }

      await Promise.all(
        ready.map(async (step) => {
          if (step.condition && !evaluateCondition(step.condition, context)) {
            context.steps[step.id] = { output: "", skipped: true };
            completed.add(step.id);
            store.addStepLog({
              run_id: runId,
              step_id: step.id,
              status: "skipped",
              provider_info: "condition",
              output: "Condición no cumplida"
            });
            emit("step:update", { runId, stepId: step.id, status: "skipped", output: "Condición no cumplida" });
            return;
          }

          if (step.type === "llm") {
            const currentRun = store.getRun(runId);
            if (currentRun && currentRun.total_tokens >= maxRunTokens) {
              throw new Error(`Límite de tokens alcanzado (${currentRun.total_tokens}/${maxRunTokens}).`);
            }
          }

          const start = Date.now();

          if (step.type === "approval") {
            store.updateRun(runId, "waiting_approval", context);
            store.addStepLog({
              run_id: runId,
              step_id: step.id,
              status: "waiting_approval",
              provider_info: "HITL Gate",
              output: step.message || "Esperando aprobación manual..."
            });
            emit("step:update", { runId, stepId: step.id, status: "waiting_approval" });

            const approved = await new Promise((resolve) => pendingApprovals.set(runId, resolve));
            if (!approved) throw new Error(`Aprobación rechazada en "${step.id}".`);

            context.steps[step.id] = { output: "APPROVED" };
            completed.add(step.id);
            store.updateRun(runId, "running", context);
            store.addStepLog({
              run_id: runId,
              step_id: step.id,
              status: "completed",
              provider_info: "HITL Gate",
              output: "Aprobado por operador",
              duration_ms: Date.now() - start
            });
            emit("step:update", { runId, stepId: step.id, status: "completed", duration: Date.now() - start });
            return;
          }

          emit("step:update", { runId, stepId: step.id, status: "running" });
          const maxRetries = step.retries ?? 2;
          const baseBackoff = step.backoffMs ?? 400;
          let lastError = null;

          for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
              const res = await executeStep(step, context);
              const duration = Date.now() - start;
              context.steps[step.id] = { output: res.output };

              if (step.artifactName) {
                store.saveArtifact({
                  id: `art_${runId}_${step.id}`,
                  run_id: runId,
                  step_id: step.id,
                  name: step.artifactName,
                  content: res.output
                });
              }

              store.addStepLog({
                run_id: runId,
                step_id: step.id,
                attempt,
                status: "completed",
                provider_info: res.providerInfo,
                output: res.output,
                tokens_used: res.tokens,
                cached: res.cached,
                duration_ms: duration
              });

              store.updateRun(runId, "running", context, null, {
                tokens: res.tokens,
                savedTokens: res.savedTokens,
                costUsd: res.costUsd
              });

              emit("step:update", {
                runId,
                stepId: step.id,
                status: "completed",
                providerInfo: res.providerInfo,
                output: res.output,
                tokens: res.tokens,
                savedTokens: res.savedTokens,
                cached: res.cached,
                duration
              });

              completed.add(step.id);
              return;
            } catch (err) {
              lastError = err;
              store.addStepLog({
                run_id: runId,
                step_id: step.id,
                attempt,
                status: "retrying",
                output: `Intento ${attempt}/${maxRetries} fallido: ${err.message}`,
                duration_ms: Date.now() - start
              });
              if (attempt < maxRetries) {
                await sleep(baseBackoff * 2 ** (attempt - 1));
              }
            }
          }

          context.steps[step.id] = { output: "", error: lastError.message };
          store.addStepLog({
            run_id: runId,
            step_id: step.id,
            attempt: maxRetries,
            status: "failed",
            output: lastError.message,
            duration_ms: Date.now() - start
          });
          emit("step:update", { runId, stepId: step.id, status: "failed", output: lastError.message });
          throw lastError;
        })
      );
    }

    store.updateRun(runId, "completed", context, new Date().toISOString());
    emit("run:update", { runId, workflowId: workflow.id, status: "completed" });
  } catch (err) {
    store.updateRun(runId, "failed", { ...context, lastError: err.message }, new Date().toISOString());
    emit("run:update", { runId, workflowId: workflow.id, status: "failed", error: err.message });
  }
}