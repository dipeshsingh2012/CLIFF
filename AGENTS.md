---
description: Core workspace rules for CLIFF (plan-first gate, atomic edits, craftsmanship, security/SSRF/DB, React/Tailwind & MV3 extension, verification).
---

# CLIFF Workspace Rules (`/home/dipes/projects/CLIFF`)

## 0. Root-Cause Fixes Only (Repo-Wide Engineering Standard)
- **Diagnose Before Editing (Mandatory Gate):** Before editing non-trivial pipeline or cross-layer code, trace the exact end-to-end data flow (e.g., `Extension DOM Scraper -> Message Passing -> Backend API -> DB Query -> Gemini Prompt -> DOM Injection`) and cite exact file paths and line numbers where context is lost, truncated, or hardcoded.
- **Banned Band-Aid Patterns:**
  - **No silent fallbacks or swallowed errors:** Never substitute fake string-template sentences when an LLM API fails (specifically: no `provider=heuristic state=fallback` on `/api/ai/draft-answer` hiding Vertex AI errors behind `200 OK`). Surface explicit `provider=vertex_error` details in structured logs, HTTP errors, and the Chrome extension UI.
  - **No post-hoc string/regex scrubbing** of LLM outputs to hide weak prompts (e.g., no `.replace()` filters for buzzwords—fix the prompt and input context; linters are observational telemetry only).
  - **No duplicate parallel pipelines or misleading telemetry:** Consolidate or delete legacy prompt templates, unused helpers, and deprecated model strings, and never log a requested model name as succeeded when the call actually failed (`draft_ms=0.0`).
  - **No scattered site-specific hacks:** Keep ATS-specific DOM selectors in a dedicated centralized `atsSelectors` config map (`extension/ats-selectors.js`) rather than ad-hoc `if (url.includes(...))` conditionals.
- **Phased Execution:** For multi-layer changes, get approval on the diagnosis first, then execute in isolated layers (rules & backend context integrity → AI chain → extension DOM & debug UI).

## 1. Workflow & Dev Safety
- **Contract-surface gate**: Before adding/altering a `SQLModel` table/column, FastAPI request/response contract, GCS/Terraform infra contract, Chrome extension manifest permission/message contract, or major UI view/route, write `docs/<slug>-design.md` (goals, reuse, contracts, edge cases, Mermaid, verification) + plan artifact (`RequestFeedback: true`) and wait for approval. *Exempt*: single-file bugfixes & internal refactors with unchanged contracts.
- **No server restarts**: Never restart FastAPI/Uvicorn (`:8000`) or Vite (`:8080`) unless explicitly asked.
- **Minimal HMR churn**: Batch all edits per file into **one atomic `edit_file`** (`Edits`). Avoid modifying `frontend/vite.config.js` unless asked.
- **Ambiguity**: Clarify product/UX decisions briefly before assuming.

## 2. Craftsmanship & Size Caps
- **Style & reuse**: Mirror local idioms (`backend/ai_engine.py`, `backend/scraper.py`, `backend/database.py`, `frontend/src/api.js`). Search existing backend modules and `frontend/src/components/` before adding new helpers.
- **DRY & shared abstractions**: Never copy-paste an existing React component, backend service, or prompt pipeline for a sibling feature (e.g., Master Resume Coach vs. Job Studio Co-Pilot). Parameterize or extract a shared component/helper (via props, config maps, or shared functions) before creating a new file; keep thin wrappers only when domain boundaries genuinely diverge.
- **Decoupling**: Keep `backend/main.py` routes thin (HTTP/DI/status only) and extract new domain logic into focused modules in `backend/` rather than growing `main.py`; never couple LLM prompts to DB sessions. Keep React components presentational and route all HTTP calls through `frontend/src/api.js`.
- **Size caps**: **≤ 50 lines/function**, **≤ 200 lines/React component**—decompose immediately when exceeded.
- **Naming & comments**: `camelCase`/`PascalCase` (JS/JSX), boolean prefixes `is`/`has`/`can`/`should`; named constants over magic numbers; guard edge cases early (see `.agents/rules/python-style.md` for Python naming, typing, and docstrings).
- **Minimal regex / structured parsing**: Prefer `urllib.parse`, `lxml.html`, `json`, `pypdf`/`python-docx`, and structured LLM outputs over brittle regex chains.

## 3. Backend (`backend/`)
- **Env & tests**: Use `/home/dipes/projects/CLIFF/backend/venv/bin/python` and `PYTHONPATH=backend:. backend/venv/bin/pytest tests/ -q` (SQLite default in tests; Postgres 16 in CI; Neon Postgres in prod). Keep Python syntax **3.11-compatible** (`.github/workflows/ci.yml` runs Python 3.11).
- **AI Engine**: Route all LLM calls via `backend/ai_engine.py` (`_call_llm_json` / `_call_llm_json_with_telemetry` via Vertex AI Gemini in `GCP_PROJECT_ID`/`GCP_REGION`). For `/api/ai/draft-answer` (`backend/draft_pipeline.py`), **never** fall back silently to heuristic string templates—surface `provider=vertex_error` and return a structured error response. Preserve offline/keyless heuristic fallbacks only for non-draft parsing utilities (`_heuristic_skill_extraction`, `_heuristic_resume_parse`).
- **Scraper, Proxy & Storage safety**: Route scraping/proxy HTML rewriting through `backend/scraper.py` (`fetch_and_parse_url`, `rewrite_html_for_proxy`, `generate_reader_mode_html`). Validate URLs (`http`/`https` only), block SSRF targets (loopback, RFC1918 private networks, link-local / GCP metadata `169.254.169.254`), enforce `httpx` timeouts/size caps, and sanitize rewritten/reader HTML. Validate GCS `object_name`/`bucket_name`, Pub/Sub push payloads (`/api/internal/events/resume-uploaded`), and uploaded resume file types/sizes.
- **Validation & DB**: Ban untyped `dict` request bodies; require Pydantic v2 `BaseModel` with `model_config = ConfigDict(extra="forbid")`. Keep `SQLModel` migrations backward-compatible across Neon Postgres (nullable or explicit default, `IF NOT EXISTS`) and SQLite tests, and maintain cascade cleanup for `Job` children (`JobIntelligence`, `JobLearningModule`). Mask credentials in logs (`_mask_db_url`) and never log API keys.
- **Observability**: Add structured `logger.info`/`warning` with `[FeatureTag]` (e.g., `[Lifespan]`, `[Database]`, `[AI Engine]`, `[Scraper]`) and preserve `x-request-id` middleware.

## 4. Frontend (`frontend/src/`) & Chrome Extension (`extension/`)
- **Frontend stack**: React 19 + Vite 8 + Tailwind CSS 3 + `lucide-react` + `react-markdown`/`remark-gfm`, linted with `oxlint`.
- **API centralization**: Put all API calls in `frontend/src/api.js` via `getApiBase()`—never hardcode `localhost:8000` or Cloud Run URLs in components.
- **A11y & UX**: Maintain dark Tailwind styling, explicit form labels, `aria-label` on icon-only buttons, and keyboard-accessible modals (`Escape` to close).
- **Chrome Extension (`extension/`)**: Manifest V3 only; least-privilege `permissions`/`host_permissions`; no `eval`/inline scripts; safe DOM construction (never inject unsanitized scraped/LLM strings via `innerHTML`); keep `background.js` service worker stateless with `chrome.storage` and `chrome.alarms`.

## 5. Observability & Logging
- **Required on the first pass**: Every new or modified backend/service function must include structured logging for state transitions and external API, scraper, GCS, or database boundaries at `info` level. Log retries, validation failures, SSRF/HTTP failures, and every `except` path at `warning` or `error` level. Include the error object and stack trace (prefer `logger.exception(...)`) plus relevant correlation context.
- **Project logger**: Use Python `logging`; import `logging`, then define `logger = logging.getLogger("cliff.<module>")` (existing loggers: `cliff.backend`, `cliff.database`, `cliff.ai`, `cliff.scraper`). Use `logger.info(...)`, `logger.warning(...)`, `logger.error(...)`, or `logger.exception(...)` with `%s` placeholder args rather than interpolating an f-string.
- **Standard context**: Prefer `request_id` (from `x-request-id` middleware), `job_id`, `task_id`, `url`, and `object_name`. Only include fields available to the function; mask credentials (`_mask_db_url`) and never log API keys or secrets.
- **No silent failures**: Never use `print()` in Python; in the frontend, route API debug logs through `logApi` in `frontend/src/api.js` rather than scattering raw `console.log` in components. Do not swallow exceptions without logging, and do not log and discard an error without a return, fallback, or re-raise that the caller can observe.

```python
import logging
logger = logging.getLogger("cliff.scraper")
try:
    logger.info("[Scraper] state=fetching request_id=%s url=%s", request_id, url)
except Exception as exc:
    logger.exception("[Scraper] state=failed request_id=%s url=%s error=%s", request_id, url, exc)
```

## 6. Verification & Output
- **Backend**: `/home/dipes/projects/CLIFF/backend/venv/bin/python -m py_compile backend/*.py` and `PYTHONPATH=backend:. /home/dipes/projects/CLIFF/backend/venv/bin/pytest tests/ -q`
- **Frontend**: `cd /home/dipes/projects/CLIFF/frontend && npm run lint` (and `npm run build` for CI/release verification when requested)
- **Regression**: Add an offline-safe `tests/` unit test (SQLite + mocked external HTTP/LLM) reproducing every fixed bug.
- **Style**: Concise, scannable replies with clickable `file://` line links; report any extra bugs uncovered.
