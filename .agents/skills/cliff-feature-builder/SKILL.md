---
name: cliff-feature-builder
description: 4-phase runbook for non-trivial CLIFF features, DB/API/extension schema changes, and multi-file bugfixes (inspect, design-doc/plan gate, atomic edits, verification + reviewer gate). Skip for single-file CSS/copy tweaks or pure Git commits.
---

# CLIFF 4-Phase Feature Runbook

Follow `AGENTS.md` for all coding, security, React/Tailwind, and Chrome extension MV3 rules.

1. **Phase 1 — Architecture, Reuse & Blast-Radius Audit**
   - Trace end-to-end flow (`Extension/React UI → frontend/src/api.js → FastAPI Route → ai_engine/scraper/service → SQLModel (Neon/SQLite) / GCS`).
   - List reused helpers, components, Pydantic/SQLModel models, and existing tests.
   - Check blast radius: impacted endpoints, `Job` cascades, proxy/SSRF/XSS, extension permissions, and heuristic LLM fallback.

2. **Phase 2 — Design-Doc & Plan Gate** *(required for DB/API/extension/infra/route changes)*
   - Write `docs/<slug>-design.md` (goals/non-goals, layer boundaries, reuse, Mermaid flow, contracts, regression/security matrix, `[FeatureTag]` logs, verification).
   - Write plan artifact `<appDataDir>/brain/<conversation-id>/<feature>_plan.md` (`UserFacing: true, RequestFeedback: true`); wait for approval before editing production files.
   - Load `security-db-review` if touching `models.py`/`database.py`, `/api/proxy`, `scraper.py`, GCS uploads, CORS/auth, `terraform/`, or `extension/manifest.json`.

3. **Phase 3 — Atomic Implementation**
   - Apply all edits per file in one atomic `edit_file` call; obey all `AGENTS.md` rules (no server restarts, thin `main.py` routes, preserve heuristic fallback, `[FeatureTag]` logs).

4. **Phase 4 — Test Matrix, Docs & Pre-Commit Review Gate**
   - Update docstrings and `docs/` / `MASTER_TRACKER.md` contracts.
   - Add tests for **(a)** happy path, **(b)** edge/boundary cases, **(c)** negative validation/security (`400`/`404`/`422`, SSRF/invalid inputs).
   - Run `py_compile`, targeted `pytest`, and `npm run lint`; report results with `file://` links.
   - **Pre-commit gate**: Run `@cliff-reviewer` on `git diff` and resolve all `P0`/`P1` findings before `smart-modular-commit`.
