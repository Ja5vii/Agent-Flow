import fs from "node:fs";
import path from "node:path";
import { runShellCommand } from "./platform.js";

const IGNORE_DIRS = new Set([
  ".git",
  ".agentflow",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  "target",
  ".idea",
  ".vscode"
]);

const IGNORE_FILES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "Cargo.lock",
  "poetry.lock",
  ".DS_Store"
]);

const CODE_EXTS = new Set([
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx",
  ".py", ".go", ".rs", ".java", ".kt", ".cs",
  ".php", ".rb", ".sql", ".sh", ".ps1", ".yml", ".yaml", ".json", ".md"
]);

export function buildRepoDigest(rootDir, { maxFiles = 60, maxTotalChars = 3000 } = {}) {
  const absRoot = path.resolve(rootDir || process.cwd());
  if (!fs.existsSync(absRoot)) {
    return `Directorio no encontrado: ${absRoot}`;
  }

  const files = [];

  function walk(dir, depth = 0) {
    if (depth > 4 || files.length >= maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const ent of entries) {
      if (files.length >= maxFiles) break;
      if (IGNORE_DIRS.has(ent.name) || IGNORE_FILES.has(ent.name)) continue;

      const full = path.join(dir, ent.name);
      const rel = path.relative(absRoot, full);

      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (CODE_EXTS.has(ext) || ent.name === "Dockerfile" || ent.name === "Makefile") {
          const stat = fs.statSync(full);
          files.push({ rel, full, size: stat.size, ext });
        }
      }
    }
  }

  walk(absRoot);

  const lines = [];
  lines.push(`PROYECTO: ${path.basename(absRoot)} (${files.length} archivos indexados)`);
  lines.push("ESTRUCTURA:");
  for (const f of files.slice(0, 35)) {
    lines.push(`- ${f.rel} (${f.size}B)`);
  }

  const manifests = ["package.json", "pyproject.toml", "go.mod", "Cargo.toml"];
  for (const m of manifests) {
    const mPath = path.join(absRoot, m);
    if (fs.existsSync(mPath)) {
      const raw = fs.readFileSync(mPath, "utf8").slice(0, 800);
      lines.push(`\n[${m}]:\n${raw}`);
    }
  }

  lines.push("\nFIRMAS / CABECERAS:");
  for (const f of files.filter((x) => !manifests.includes(x.rel) && x.size < 40_000).slice(0, 10)) {
    try {
      const head = fs
        .readFileSync(f.full, "utf8")
        .split(/\r?\n/)
        .slice(0, 20)
        .filter((l) => l.trim() && !l.trim().startsWith("//"))
        .join("\n");
      if (head) {
        lines.push(`--- ${f.rel} ---\n${head.slice(0, 350)}`);
      }
    } catch {}
  }

  const joined = lines.join("\n");
  return joined.length > maxTotalChars
    ? `${joined.slice(0, maxTotalChars)}\n... [RECORTADO A ${maxTotalChars} CHARS]`
    : joined;
}

export async function buildGitDiffDigest(rootDir, { maxChars = 2500 } = {}) {
  const absRoot = path.resolve(rootDir || process.cwd());
  try {
    const { stdout: status } = await runShellCommand("git status --short", { cwd: absRoot, timeoutMs: 8000 });
    const { stdout: diff } = await runShellCommand("git diff --unified=1", { cwd: absRoot, timeoutMs: 8000 });
    const combined = `GIT STATUS:\n${status.trim() || "(limpio)"}\n\nGIT DIFF:\n${diff.trim() || "(sin cambios)"}`;
    return combined.length > maxChars
      ? `${combined.slice(0, maxChars)}\n... [DIFF RECORTADO A ${maxChars} CHARS]`
      : combined;
  } catch {
    return "Repositorio Git no disponible o no inicializado.";
  }
}