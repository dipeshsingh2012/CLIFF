# Design Doc: Standalone Master Resume Builder UI (`/resume`)

## 1. Goals & Non-Goals

### Goals
1. **Dedicated Master Resume Workspace (`/resume`):** Add a standalone **Master Resume** top-level tab in CLIFF's navigation (`Navbar.jsx` + `router.js`) and a quick-launch link from `ProfileManager.jsx`, separate from the job-specific AI Studio.
2. **Full Structured Editing (Single Source of Truth):** Allow candidates to author, edit, reorder, and delete all master resume sections—**Contact Header**, **Professional Summary**, **Work Experience Blocks & Bullets**, **Skills Matrix**, **Projects**, **Education**, and **Certifications**—persisted directly on `UserProfile` so job match scoring, job tailoring, cover letters, and Chrome extension autofill all stay automatically synchronized.
3. **Automatic Canonical Text Synthesis & Reverse Sync:** Saving in the Master Resume Builder deterministically synthesizes clean ATS `UserProfile.master_resume_text` and triggers background job match re-scoring. Users can also click **Sync from Raw Text** to re-parse `master_resume_text` into structured blocks.
4. **Master-Level AI Assistance (Offline-Safe):**
   - **Per-Bullet AI Refiner:** Rewrite any master experience/project bullet with presets (`Shorten`, `STAR / Impact`, `Metrics`, `Leadership`) or a custom instruction—without requiring a target job.
   - **AI Quick-Add from Rough Notes:** Paste unstructured notes about recent work or projects and synthesize structured role/project blocks, quantified bullets, and suggested skills for one-click merge.
5. **Live ATS Preview, Health Check & Export:** Render a live single-column ATS document preview alongside deterministic resume health indicators (completeness, action-verb/metric coverage, estimated page length) and export as ATS-safe **DOCX** (`python-docx`) or **Print / Save as PDF** (`html.escape`-sanitized HTML).

### Non-Goals
- Multi-column graphical or photo-based resume templates (unfriendly to ATS parsers).
- Maintaining multiple independent master resume profiles per user (single-user local-first `UserProfile` remains the source of truth).
- Installing native headless PDF renderers (WeasyPrint/Chromium) into the Cloud Run container.

---

## 2. Architecture & Layer Boundaries

```mermaid
flowchart LR
    NAV["Navbar / router.js (/resume)"]
    UI["MasterResumeBuilder\n+ HeaderSummary + AiIntake\n+ ExperienceSection + Credentials\n+ LivePreview"]
    API["frontend/src/api.js\n(getApiBase + logApi)"]
    ROUTES["backend/main.py\n(Thin FastAPI Routes + Pydantic v2)"]
    SVC["backend/master_resume.py\n(Synthesis, Bootstrap, Health, DOCX/HTML Export)"]
    AI["backend/ai_engine.py\n(refine_master_bullet, synthesize_notes_to_resume_block)"]
    DB[("SQLModel / Neon Postgres & SQLite\nUserProfile (+ resume_sections JSON)")]

    NAV --> UI --> API --> ROUTES
    ROUTES --> SVC
    ROUTES --> AI
    SVC --> DB
    ROUTES -.->|"BackgroundTask"| SCORE["_rescore_jobs_background"]
```

### Reuse Audit
- **`backend/models.py` & `backend/database.py`**: Reuse `UserProfile` (`full_name`, `email`, `phone`, `location`, `linkedin_url`, `github_url`, `portfolio_url`, `skills`, `experience_blocks`, `master_resume_text`) and add a single backward-compatible `resume_sections: Dict[str, Any]` JSON column with idempotent `ALTER TABLE` migration.
- **`backend/resume_builder.py`**: Reuse `_build_contact_line` and `sanitize_export_filename` patterns for consistent ATS DOCX/HTML export styling.
- **`backend/ai_engine.py`**: Reuse `_call_llm_json` (Vertex AI Gemini primary → OpenAI fallback → deterministic heuristic safety net) and `parse_resume_to_profile`.
- **`backend/main.py`**: Reuse `_rescore_jobs_background` on profile/skills save.
- **`frontend/src/router.js` & `frontend/src/api.js`**: Reuse `useAppRoute` URL state synchronization and centralized `getApiBase()` / `logApi` fetch helpers.

---

## 3. Data & API Contracts

### 3.1 Backward-Compatible `UserProfile` Extension (`backend/models.py` & `backend/database.py`)
Add one JSON column to `UserProfile`:
- `resume_sections: Dict[str, Any] = Field(default={}, sa_column=Column(JSON))`
  - Shape:
    ```json
    {
      "summary": "string",
      "education": [{"school": "", "degree": "", "field": "", "start_date": "", "end_date": "", "location": "", "gpa": ""}],
      "projects": [{"name": "", "role": "", "url": "", "period": "", "tech_stack": [], "bullets": []}],
      "certifications": [{"name": "", "issuer": "", "year": ""}]
    }
    ```
- **Migration Safety (`database.py`):** In `create_db_and_tables()`, inspect existing `userprofile` columns via SQLAlchemy `inspect(engine).get_columns("userprofile")`; if `resume_sections` is missing, execute:
  - Postgres/Neon: `ALTER TABLE userprofile ADD COLUMN IF NOT EXISTS resume_sections JSONB DEFAULT '{}'::jsonb;`
  - SQLite: `ALTER TABLE userprofile ADD COLUMN resume_sections TEXT DEFAULT '{}';`

### 3.2 FastAPI Endpoints (`backend/main.py`)
All request payloads use Pydantic v2 `BaseModel` with `model_config = ConfigDict(extra="forbid")`.

1. **`GET /api/master-resume`**
   - Returns structured master resume from `UserProfile`:
     `{full_name, email, phone, location, linkedin_url, github_url, portfolio_url, summary, skills, experience_blocks, projects, education, certifications, master_resume_text, health}`.
   - If `resume_sections` is empty on first load, deterministically extracts initial `summary` and `education` from `master_resume_text` (non-destructively) so existing profiles populate immediately.
2. **`PUT /api/master-resume`**
   - Request: `MasterResumeUpdatePayload` (`extra="forbid"`): optional contact fields, `summary`, `skills`, `experience_blocks`, `projects`, `education`, `certifications`, `sync_plain_text: bool = True`.
   - Deduplicates `skills` case-insensitively, normalizes blocks, persists `resume_sections` + `experience_blocks` + `skills`, synthesizes canonical `master_resume_text` when `sync_plain_text=True`, schedules `_rescore_jobs_background(profile.skills)`, and returns the updated master resume + `health`.
3. **`POST /api/master-resume/refine-bullet`**
   - Request: `MasterRefineBulletPayload` (`bullet: str` min 3 / max 1000, `instruction: str` min 2 / max 300, `role: str = ""`, `company: str = ""`, `skills: List[str] = []`).
   - Returns `{original_bullet, refined_bullet, rationale}` via `ai_engine.refine_master_bullet` (with deterministic heuristic fallback).
4. **`POST /api/master-resume/intake-notes`**
   - Request: `MasterIntakeNotesPayload` (`notes: str` min 10 / max 6000, `target_section: Literal["experience", "project", "summary"] = "experience"`).
   - Returns `{target_section, draft_block, draft_summary, suggested_skills, rationale}` via `ai_engine.synthesize_notes_to_master_resume` (with deterministic heuristic fallback).
5. **`POST /api/master-resume/sync-from-text`**
   - Request: `MasterSyncTextPayload` (`raw_text: Optional[str] = None`, `extra="forbid"`).
   - Parses `raw_text` (or current `UserProfile.master_resume_text`) using `parse_resume_to_profile`, merges extracted `experience_blocks`, `skills`, and `summary`/`education`, saves to `UserProfile`, re-scores jobs, and returns the refreshed master resume.
6. **`GET /api/master-resume/export?format=docx|html`**
   - Validates `format` in `{"docx", "html"}` (`400` otherwise).
   - `docx`: Streams ATS-safe single-column `.docx` with sanitized `Content-Disposition` filename.
   - `html`: Returns `html.escape`-sanitized single-column print template with `@page` print CSS and Print/Save-as-PDF toolbar.

---

## 4. Frontend Component Architecture (`frontend/src/`)

Each component stays focused and **≤ 200 lines**:
- `frontend/src/router.js`: Add `"resume"` to `VALID_TABS` (`/resume?section=...`).
- `frontend/src/components/Navbar.jsx`: Add **Master Resume** navigation tab.
- `frontend/src/components/ProfileManager.jsx`: Add a quick **"Open Master Resume Builder"** button linking to `/resume`.
- `frontend/src/components/MasterResumeBuilder.jsx`: Page container managing state, dirty tracking, save/sync, export links, and 2-column layout (Editor + Live Preview).
- `frontend/src/components/MasterHeaderSummary.jsx`: Contact bar preview + editable Professional Summary with AI polish trigger.
- `frontend/src/components/MasterAiIntakeCard.jsx`: Collapsible "Draft from Rough Notes" card supporting Experience, Project, or Summary intake with one-click merge.
- `frontend/src/components/MasterExperienceSection.jsx`: Add/reorder/delete roles, edit metadata, add/edit/delete bullets, and inline AI bullet refiner popover.
- `frontend/src/components/MasterCredentialsSection.jsx`: Skills tags + Projects, Education, and Certifications editors.
- `frontend/src/components/MasterResumePreview.jsx`: Sticky live ATS-clean document preview + deterministic Resume Health checklist + DOCX/PDF export buttons.

---

## 5. Security, Edge Cases & Observability

- **XSS Prevention:** All strings in HTML export are escaped via `html.escape()`. React components render text via JSX only (zero `dangerouslySetInnerHTML`).
- **Validation & Mass Assignment:** All Pydantic request models enforce `ConfigDict(extra="forbid")` and explicit length/type bounds. Export filenames are strictly ASCII-sanitized.
- **Database Migration Safety:** `resume_sections` column is added idempotently with explicit `{}` default across both Neon Postgres and SQLite tests; no destructive DDL.
- **Offline / Keyless Resilience:** Both `refine_master_bullet` and `synthesize_notes_to_master_resume` have deterministic heuristic fallbacks when Vertex AI / OpenAI keys are absent.
- **Observability:** Dedicated `logging.getLogger("cliff.master_resume")` with `[MasterResume]` structured `%s` logs on load, save, text synthesis, AI refine, note intake, export, and every error path.

---

## 6. Verification Plan
- `backend/venv/bin/python -m py_compile backend/*.py`
- `PYTHONPATH=backend:. backend/venv/bin/pytest tests/ -q` including new `tests/test_master_resume.py`:
  - Happy path: `GET /api/master-resume` bootstrap from seed text, `PUT /api/master-resume` saving experience/projects/education/certifications + synthesizing `master_resume_text` + deduplicating skills, `POST /api/master-resume/refine-bullet`, `POST /api/master-resume/intake-notes`, `POST /api/master-resume/sync-from-text`, and `GET /api/master-resume/export` (`docx` + `html`).
  - Edge cases: empty profile fields, XSS `<script>` payload escaping in HTML export, case-insensitive skill deduplication, idempotent DB column migration check.
  - Negative/security: `400` on invalid export format, `422` on extra forbidden Pydantic fields or too-short bullet/notes.
- `cd frontend && npm run lint`
