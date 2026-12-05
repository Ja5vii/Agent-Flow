import { runShellCommand, getDefaultCwd } from "./platform.js";
import { buildRepoDigest, buildGitDiffDigest } from "./repo-context.js";
import { store } from "./store.js";
import { hashKey, calcCostUsd, estimateTokensFromText, trimText } from "./telemetry.js";

export function interpolate(template, context, maxFieldChars = 2200) {
  if (typeof template !== "string") return template;
  return template.replace(/\{\{([^}]+)\}\}/g, (_, expr) => {
    const parts = expr.trim().split(".");
    let val = context;
    for (const p of parts) {
      if (val == null) return "";
      val = val[p];
    }
    const raw = typeof val === "object" ? JSON.stringify(val) : String(val ?? "");
    return trimText(raw, maxFieldChars);
  });
}

export function evaluateCondition(condition, context) {
  if (!condition) return true;
  const left = interpolate(condition.left || "", context).trim();
  const op = condition.operator || "contains";
  const right = interpolate(condition.right || "", context).trim();

  switch (op) {
    case "equals":
      return left === right;
    case "not_equals":
      return left !== right;
    case "contains":
      return left.toLowerCase().includes(right.toLowerCase());
    case "not_contains":
      return !left.toLowerCase().includes(right.toLowerCase());
    case "matches":
      return new RegExp(right, "i").test(left);
    default:
      return Boolean(left);
  }
}

async function callProvider(cfg, prompt, systemPrompt) {
  const keyName = cfg.apiKeyEnv || "OPENAI_API_KEY";
  const apiKey = store.getApiKey(keyName);
  const baseUrl = (cfg.baseUrl || process.env.LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const model = cfg.model || "gpt-4o-mini";

  if (!apiKey && !cfg.baseUrl && !process.env.LLM_BASE_URL) {
    const output = `[SIMULADO · ${model}] Análisis: ${prompt.slice(0, 140)}`;
    const pTok = estimateTokensFromText(prompt);
    const cTok = estimateTokensFromText(output);
    return { output, model, tokens: pTok + cTok, costUsd: 0, cached: false };
  }

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
    },
    body: JSON.stringify({
      model,
      temperature: cfg.temperature ?? 0.2,
      max_tokens: cfg.maxTokens ?? 300,
      messages: [
        ...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []),
        { role: "user", content: prompt }
      ]
    })
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(`[${model}] ${data.error?.message || `HTTP ${res.status}`}`);
  }

  const output = data.choices?.[0]?.message?.content || "";
  const pTok = data.usage?.prompt_tokens ?? estimateTokensFromText(prompt);
  const cTok = data.usage?.completion_tokens ?? estimateTokensFromText(output);
  const tokens = pTok + cTok;
  const costUsd = calcCostUsd(model, pTok, cTok);

  return { output, model, tokens, costUsd, cached: false };
}

export async function executeStep(step, context) {
  const maxChars = step.maxInputChars ?? 2200;

  switch (step.type) {
    case "repo_digest": {
      const targetDir = step.dir ? interpolate(step.dir, context, 500) : getDefaultCwd();
      const mode = step.mode || "both";
      const maxOutputChars = step.maxOutputChars ?? 3000;

      let output = "";
      if (mode === "git_diff") {
        output = await buildGitDiffDigest(targetDir, { maxChars: maxOutputChars });
      } else if (mode === "structure") {
        output = buildRepoDigest(targetDir, { maxTotalChars: maxOutputChars });
      } else {
        const half = Math.floor(maxOutputChars / 2);
        const s = buildRepoDigest(targetDir, { maxTotalChars: half });
        const d = await buildGitDiffDigest(targetDir, { maxChars: half });
        output = `${s}\n\n${d}`;
      }

      return {
        output,
        providerInfo: `repo_digest (${mode})`,
        tokens: 0,
        savedTokens: 0,
        costUsd: 0,
        cached: false
      };
    }

    case "shell": {
      const cmd = interpolate(step.command, context, maxChars);
      const cwd = step.cwd ? interpolate(step.cwd, context, 500) : getDefaultCwd();
      const { stdout, stderr } = await runShellCommand(cmd, { cwd, timeoutMs: step.timeoutMs || 30000 });
      return {
        output: trimText((stdout || stderr || "OK").trim(), step.maxOutputChars ?? 3200),
        providerInfo: `cmd: ${cmd.slice(0, 60)}`,
        tokens: 0,
        savedTokens: 0,
        costUsd: 0,
        cached: false
      };
    }

    case "http": {
      const url = interpolate(step.url, context, maxChars);
      const res = await fetch(url, {
        method: step.method || "GET",
        headers: step.headers || { "Content-Type": "application/json" },
        body: step.body ? interpolate(JSON.stringify(step.body), context, maxChars) : undefined
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
      return {
        output: trimText(text, step.maxOutputChars ?? 3200),
        providerInfo: `${step.method || "GET"} ${url.slice(0, 60)}`,
        tokens: 0,
        savedTokens: 0,
        costUsd: 0,
        cached: false
      };
    }

    case "llm": {
      const prompt = interpolate(step.prompt, context, maxChars);
      const systemPrompt = step.system ? interpolate(step.system, context, 900) : "";
      const candidates = step.providers?.length
        ? step.providers
        : [{ model: step.model, baseUrl: step.baseUrl, apiKeyEnv: step.apiKeyEnv, temperature: step.temperature, maxTokens: step.maxTokens }];

      const cacheEnabled = step.cache !== false;
      const cacheKey = hashKey({
        type: "llm",
        prompt,
        systemPrompt,
        models: candidates.map((c) => c.model || "gpt-4o-mini")
      });

      if (cacheEnabled) {
        const hit = store.getCachedLlm(cacheKey);
        if (hit) {
          const estSaved = hit.tokens_saved || estimateTokensFromText(prompt) + estimateTokensFromText(hit.output);
          return {
            output: hit.output,
            providerInfo: `CACHE · ${hit.model}`,
            tokens: 0,
            savedTokens: estSaved,
            costUsd: 0,
            cached: true
          };
        }
      }

      let lastErr = null;
      for (const cfg of candidates) {
        try {
          const r = await callProvider(cfg, prompt, systemPrompt);
          if (cacheEnabled && r.output) {
            store.setCachedLlm(cacheKey, r.model, r.output, r.tokens);
          }
          return {
            output: r.output,
            providerInfo: `LLM · ${r.model}`,
            tokens: r.tokens,
            savedTokens: 0,
            costUsd: r.costUsd,
            cached: false
          };
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr || new Error("Todos los proveedores LLM fallaron.");
    }

    default:
      throw new Error(`Tipo de nodo no soportado: ${step.type}`);
  }
}
