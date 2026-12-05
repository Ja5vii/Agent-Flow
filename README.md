# AgentFlow Studio

Orquestador visual **no-code** multiplataforma para flujos de trabajo y agentes de IA sobre proyectos reales, diseñado para **ahorrar tokens**, **evitar rupturas accidentales** y **proteger las credenciales de API**.

---

## Características principales

* **Interfaz visual *no-code*:** crea, edita, reordena y elimina bloques (`Escaneo Proyecto`, `Agente IA`, `Comando`, `Aprobación`) sin escribir JSON a mano.
* **Ahorro agresivo de tokens:**
  * Indexación quirúrgica de repositorios (`repo_digest`) que ignora `node_modules`, `.git`, `dist`, `build`, entornos virtuales y *lockfiles* con **0 tokens**.
  * Caché persistente por *hash* (`llm_cache`) que evita repetir llamadas idénticas a la IA.
  * Límite duro de tokens por ejecución (`maxRunTokens`).
* **Seguridad para proyectos y APIs:**
  * Bóveda local cifrada con **AES-256-GCM** (`scrypt` + IV aleatorio + *auth tag*) para almacenar API keys sin exponerlas en texto plano ni en respuestas de la API.
  * Puertas de **aprobación manual** antes de ejecutar pasos sensibles.
* **Multiplataforma y cero dependencias externas pesadas:** funciona en **macOS, Linux y Windows** sobre Node.js (`>= 22.5.0`) con SQLite nativo (`node:sqlite`).

---

## Requisitos

* **Node.js `>= 22.5.0`** (incluye `node:sqlite`).

---

## Inicio rápido

```bash
git clone <URL_DE_TU_REPO>
cd agentflow-studio
npm start