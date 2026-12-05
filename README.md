# AgentFlow Studio

Cross-platform **no-code** visual orchestrator for AI agents and project workflows, built to **reduce token usage**, **prevent unintended changes**, and **protect API credentials**.

## Key Features

* **No-code visual builder:** create, edit, reorder, and delete nodes (`Project Scan`, `AI Agent`, `Shell Command`, `Approval Gate`) without hand-editing JSON.
* **Token savings:**
  * Surgical repository digest (`repo_digest`) ignoring `node_modules`, `.git`, `dist`, `build`, virtual environments, and lockfiles at **0 tokens**.
  * Persistent hash-based cache (`llm_cache`) to skip duplicate LLM calls.
  * Hard per-run token budget (`maxRunTokens`).
* **Security & human-in-the-loop:**
  * Local vault encrypted with **AES-256-GCM** (`scrypt` + random IV + auth tag).
  * Masked keys in the UI and HTTP responses; secrets are never returned in plaintext.
  * Manual **approval gates** before sensitive steps.
* **Cross-platform & bilingual UI:** runs on **macOS, Windows, and Linux** on Node.js (`>= 22.5.0`) using built-in SQLite (`node:sqlite`), with instant `EN` / `ES` language switching in the Web UI.

## Requirements

* **Node.js `>= 22.5.0`**

## Quick Start

```bash
git clone <YOUR_REPO_URL>
cd agentflow-studio
npm install
npm start