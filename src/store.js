import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { getDataDir } from "./platform.js";
import { encryptSecret, decryptSecret, maskApiKey } from "./vault.js";

const db = new DatabaseSync(path.join(getDataDir(), "studio.db"));

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS workflows (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    webhook_key TEXT,
    definition TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    workflow_id TEXT NOT NULL,
    trigger_type TEXT NOT NULL DEFAULT 'manual',
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    saved_tokens INTEGER NOT NULL DEFAULT 0,
    total_cost_usd REAL NOT NULL DEFAULT 0,
    context TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS step_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    step_id TEXT NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL,
    provider_info TEXT,
    output TEXT,
    tokens_used INTEGER NOT NULL DEFAULT 0,
    cached INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    timestamp TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS artifacts (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    step_id TEXT NOT NULL,
    name TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS llm_cache (
    cache_key TEXT PRIMARY KEY,
    model TEXT NOT NULL,
    output TEXT NOT NULL,
    tokens_saved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS api_vault (
    provider_key TEXT PRIMARY KEY,
    encrypted_value TEXT NOT NULL,
    masked_hint TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

export const store = {
  saveWorkflow(wf) {
    db.prepare(`
      INSERT OR REPLACE INTO workflows (id, name, webhook_key, definition, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(wf.id, wf.name, wf.webhookKey || wf.id, JSON.stringify(wf), new Date().toISOString());
  },

  deleteWorkflow(id) {
    db.prepare("DELETE FROM workflows WHERE id = ?").run(id);
  },

  listWorkflows() {
    return db
      .prepare("SELECT definition FROM workflows ORDER BY created_at DESC")
      .all()
      .map((r) => JSON.parse(r.definition));
  },

  getWorkflow(id) {
    const row = db.prepare("SELECT definition FROM workflows WHERE id = ?").get(id);
    return row ? JSON.parse(row.definition) : null;
  },

  createRun(run) {
    db.prepare(`
      INSERT INTO runs (id, workflow_id, trigger_type, status, started_at, context)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      run.id,
      run.workflow_id,
      run.trigger_type || "manual",
      run.status,
      run.started_at,
      JSON.stringify(run.context || {})
    );
  },

  getRun(id) {
    const row = db.prepare("SELECT * FROM runs WHERE id = ?").get(id);
    return row ? { ...row, context: JSON.parse(row.context) } : null;
  },

  updateRun(id, status, context, finishedAt = null, metrics = null) {
    if (metrics) {
      db.prepare(`
        UPDATE runs
        SET status = ?, context = ?, finished_at = ?,
            total_tokens = total_tokens + ?, saved_tokens = saved_tokens + ?, total_cost_usd = total_cost_usd + ?
        WHERE id = ?
      `).run(
        status,
        JSON.stringify(context),
        finishedAt,
        metrics.tokens || 0,
        metrics.savedTokens || 0,
        metrics.costUsd || 0,
        id
      );
    } else {
      db.prepare(`
        UPDATE runs SET status = ?, context = ?, finished_at = ? WHERE id = ?
      `).run(status, JSON.stringify(context), finishedAt, id);
    }
  },

  listRuns() {
    return db
      .prepare("SELECT * FROM runs ORDER BY started_at DESC LIMIT 60")
      .all()
      .map((r) => ({ ...r, context: JSON.parse(r.context) }));
  },

  addStepLog(entry) {
    db.prepare(`
      INSERT INTO step_logs (run_id, step_id, attempt, status, provider_info, output, tokens_used, cached, duration_ms, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.run_id,
      entry.step_id,
      entry.attempt || 1,
      entry.status,
      entry.provider_info || "",
      entry.output ?? "",
      entry.tokens_used || 0,
      entry.cached ? 1 : 0,
      entry.duration_ms ?? 0,
      new Date().toISOString()
    );
  },

  getRunLogs(runId) {
    return db.prepare("SELECT * FROM step_logs WHERE run_id = ? ORDER BY id ASC").all(runId);
  },

  saveArtifact(art) {
    db.prepare(`
      INSERT OR REPLACE INTO artifacts (id, run_id, step_id, name, content, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(art.id, art.run_id, art.step_id, art.name, art.content, new Date().toISOString());
  },

  listArtifacts(runId) {
    return db.prepare("SELECT * FROM artifacts WHERE run_id = ? ORDER BY id ASC").all(runId);
  },

  getCachedLlm(cacheKey) {
    return db.prepare("SELECT * FROM llm_cache WHERE cache_key = ?").get(cacheKey) || null;
  },

  setCachedLlm(cacheKey, model, output, tokensSaved) {
    db.prepare(`
      INSERT OR REPLACE INTO llm_cache (cache_key, model, output, tokens_saved, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(cacheKey, model, output, tokensSaved, new Date().toISOString());
  },

  setApiKey(providerKey, plainApiKey) {
    const cleanKey = String(providerKey || "OPENAI_API_KEY").trim();
    const encrypted = encryptSecret(plainApiKey);
    const hint = maskApiKey(plainApiKey);
    db.prepare(`
      INSERT OR REPLACE INTO api_vault (provider_key, encrypted_value, masked_hint, updated_at)
      VALUES (?, ?, ?, ?)
    `).run(cleanKey, encrypted, hint, new Date().toISOString());
    return { providerKey: cleanKey, maskedHint: hint };
  },

  getApiKey(providerKey) {
    const cleanKey = String(providerKey || "OPENAI_API_KEY").trim();
    if (process.env[cleanKey]) {
      return process.env[cleanKey];
    }
    const row = db.prepare("SELECT encrypted_value FROM api_vault WHERE provider_key = ?").get(cleanKey);
    if (!row) return "";
    try {
      return decryptSecret(row.encrypted_value);
    } catch {
      return "";
    }
  },

  deleteApiKey(providerKey) {
    const cleanKey = String(providerKey || "OPENAI_API_KEY").trim();
    db.prepare("DELETE FROM api_vault WHERE provider_key = ?").run(cleanKey);
  },

  listVaultStatus() {
    const rows = db.prepare("SELECT provider_key, masked_hint, updated_at FROM api_vault ORDER BY provider_key ASC").all();
    return rows.map((r) => ({
      providerKey: r.provider_key,
      maskedHint: r.masked_hint,
      source: process.env[r.provider_key] ? "env" : "vault",
      updatedAt: r.updated_at
    }));
  }
};