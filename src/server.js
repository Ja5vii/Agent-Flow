import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { store } from "./store.js";
import { enqueueWorkflow, resolveApproval } from "./engine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, "..", "public");

function seedDefaults() {
  if (store.listWorkflows().length > 0) return;

  store.saveWorkflow({
    id: "project-audit-flow",
    name: "Auditoría de Proyecto (Bajo Consumo + Aprobación)",
    description: "Indexa el proyecto sin tokens, analiza con IA usando caché y pide confirmación.",
    maxRunTokens: 4500,
    steps: [
      {
        id: "scan_step",
        name: "Escanear Proyecto",
        type: "repo_digest",
        mode: "both",
        dependsOn: []
      },
      {
        id: "ai_step",
        name: "Analizar con IA",
        type: "llm",
        model: "gpt-4o-mini",
        maxTokens: 260,
        cache: true,
        artifactName: "audit-summary.md",
        dependsOn: ["scan_step"],
        prompt: "Resume en 3 puntos clave mejoras y riesgos:\n{{steps.scan_step.output}}"
      },
      {
        id: "gate_step",
        name: "Aprobación Manual",
        type: "approval",
        dependsOn: ["ai_step"],
        message: "¿Aprobar el informe generado?"
      }
    ]
  });
}

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
}

export function startServer(port = 4321, onReady = () => {}) {
  seedDefaults();
  const clients = new Set();

  function emit(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(payload);
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);

    if (url.pathname === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive"
      });
      res.write("\n");
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }

    if (url.pathname === "/api/vault" && req.method === "GET") {
      return sendJson(res, 200, store.listVaultStatus());
    }

    if (url.pathname === "/api/vault" && req.method === "POST") {
      const { providerKey, apiKey } = await readBody(req);
      const cleanName = String(providerKey || "OPENAI_API_KEY").trim();
      const cleanSecret = String(apiKey || "").trim();
      if (!cleanSecret) {
        return sendJson(res, 400, { error: "apiKey requerida" });
      }
      const info = store.setApiKey(cleanName, cleanSecret);
      return sendJson(res, 201, { saved: true, ...info });
    }

    if (url.pathname.startsWith("/api/vault/") && req.method === "DELETE") {
      const keyName = decodeURIComponent(url.pathname.split("/")[3] || "");
      if (!keyName) return sendJson(res, 400, { error: "providerKey requerida" });
      store.deleteApiKey(keyName);
      return sendJson(res, 200, { deleted: true, providerKey: keyName });
    }

    if (url.pathname === "/api/workflows" && req.method === "GET") {
      return sendJson(res, 200, store.listWorkflows());
    }

    if (url.pathname === "/api/workflows" && req.method === "POST") {
      const wf = await readBody(req);
      if (!wf.id || !wf.name || !Array.isArray(wf.steps) || wf.steps.length === 0) {
        return sendJson(res, 400, { error: "id, name and non-empty steps array required" });
      }
      store.saveWorkflow(wf);
      return sendJson(res, 201, wf);
    }

    if (url.pathname.startsWith("/api/workflows/") && req.method === "DELETE") {
      const id = url.pathname.split("/")[3];
      store.deleteWorkflow(id);
      return sendJson(res, 200, { deleted: true, id });
    }

    if (url.pathname.startsWith("/api/workflows/") && url.pathname.endsWith("/run") && req.method === "POST") {
      const id = url.pathname.split("/")[3];
      const wf = store.getWorkflow(id);
      if (!wf) return sendJson(res, 404, { error: "Workflow not found" });
      const body = await readBody(req);
      const runId = enqueueWorkflow(wf, emit, {
        trigger: { type: "manual", payload: body.inputs || {} },
        inputs: body.inputs || {}
      });
      return sendJson(res, 202, { started: true, runId });
    }

    if (url.pathname === "/api/runs" && req.method === "GET") {
      return sendJson(res, 200, store.listRuns());
    }

    if (url.pathname.startsWith("/api/runs/") && url.pathname.endsWith("/logs") && req.method === "GET") {
      const runId = url.pathname.split("/")[3];
      return sendJson(res, 200, store.getRunLogs(runId));
    }

    if (url.pathname.startsWith("/api/runs/") && url.pathname.endsWith("/artifacts") && req.method === "GET") {
      const runId = url.pathname.split("/")[3];
      return sendJson(res, 200, store.listArtifacts(runId));
    }

    if (url.pathname.startsWith("/api/runs/") && url.pathname.endsWith("/replay") && req.method === "POST") {
      const runId = url.pathname.split("/")[3];
      const run = store.getRun(runId);
      if (!run) return sendJson(res, 404, { error: "Run not found" });
      const wf = store.getWorkflow(run.workflow_id);
      if (!wf) return sendJson(res, 404, { error: "Workflow not found" });

      const replayedId = enqueueWorkflow(wf, emit, {
        resumeRunId: runId,
        trigger: { type: "replay", payload: run.context?.trigger?.payload || {} },
        inputs: run.context?.inputs || {}
      });
      return sendJson(res, 202, { replayed: true, runId: replayedId });
    }

    if (url.pathname.startsWith("/api/runs/") && url.pathname.endsWith("/approve") && req.method === "POST") {
      const runId = url.pathname.split("/")[3];
      const { approved } = await readBody(req);
      const ok = resolveApproval(runId, Boolean(approved));
      return sendJson(res, ok ? 200 : 404, { ok });
    }

    const filePath = path.join(publicDir, url.pathname === "/" ? "index.html" : url.pathname);
    if (filePath.startsWith(publicDir) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const ext = path.extname(filePath);
      const types = { ".html": "text/html", ".css": "text/css", ".js": "application/javascript" };
      res.writeHead(200, { "Content-Type": types[ext] || "text/plain" });
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  server.listen(port, "127.0.0.1", () => onReady(server));
  return server;
}