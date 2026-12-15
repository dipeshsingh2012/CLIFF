# Design Doc: Grounded Resume Builder, Versioning, Live ATS Scoring & Export

## 1. Goals & Non-Goals

### Goals
1. **Grounded Tailoring (No Hallucinations):** Feed structured `UserProfile.experience_blocks` alongside full `master_resume_text` (removing the `2000`/`3500` char truncations) into `tailor_resume`, enforcing strict factual grounding (no invented employers, titles, dates, or fabricated metrics) and preserving `original_bullets` for diffing.
2. **Persistence & Versioning:** Store tailored resumes per job in a new `TailoredResume` SQLModel table so tailored drafts survive job switches and page reloads, with cascade cleanup when a parent `Job` is deleted.
3. **Inline Editing & Per-Bullet AI Refinement:** Allow users to edit the tailored summary, experience bullets, and priority skills directly, toggle an **Original vs. Tailored** diff view, and refine individual bullets (`shorten`, `quantify`, `ats_keywords`, `leadership`, or custom prompt) without regenerating the entire resume.
4. **Live ATS Re-Scoring:** Compute a deterministic before/after ATS keyword match score (`baseline_match_score` → `tailored_match_score`) with `matched_keywords` and `missing_keywords` on generation, inline edit, and bullet refinement.
5. **Ready-to-Submit Export:** Export any tailored resume as an ATS-safe single-column **DOCX** (via `python-docx`) or a clean 1-page **Print / Save as PDF** HTML view (`@page` print CSS, HTML-escaped).

### Non-Goals
- Multi-column graphical Canva-style templates (harmful to ATS parsers).
- Installing heavy native PDF binary dependencies (WeasyPrint/Chromium/Typst) into the Cloud Run container in this iteration.
- Multi-tenant auth/user scoping (tracked separately in Phase 8).

---

## 2. Architecture & Layer Boundaries

```mermaid
flowchart LR
    UI["StudioView -> ResumeBuilderPanel\n+ ResumeExperienceEditor + ResumeAtsSidebar"]
    API["frontend/src/api.js\n(getApiBase + logApi)"]
    ROUTES["backend/main.py\n(Thin FastAPI Routes + Pydantic v2)"]
    SVC["backend/resume_builder.py\n(ATS Scoring, Persistence, DOCX/HTML Export)"]
    AI["backend/ai_engine.py\n(Grounded tailor_resume + refine_resume_bullet)"]
    DB[("SQLModel / Neon Postgres & SQLite\nUserProfile, Job, JobIntelligence, TailoredResume")]

    UI --> API --> ROUTES
    ROUTES --> SVC
    ROUTES --> AI
    SVC --> DB
```

### Reuse Audit
- **`backend/ai_engine.py`**: Reuse `_call_llm_json` (Vertex AI Gemini primary → OpenAI fallback → deterministic heuristic safety net).
- **`backend/models.py`**: Reuse `UserProfile.experience_blocks`, `UserProfile.master_resume_text`, `Job`, and `JobIntelligence.extracted_hard_skills` / `extracted_soft_skills`.
- **`backend/requirements.txt`**: Reuse already-installed `python-docx>=1.1.0` for `.docx` export.
- **`frontend/src/api.js`**: Reuse `getApiBase()` and `logApi` conventions.
- **`frontend/src/components/StudioView.jsx`**: Replace the inline read-only resume sub-tab with `<ResumeBuilderPanel />`, reducing `StudioView.jsx` size while keeping each new component ≤ 200 lines.

---

## 3. Data & API Contracts

### 3.1 New SQLModel Table: `TailoredResume` (`backend/models.py`)
All columns have explicit defaults or are nullable for Neon Postgres / SQLite backward compatibility:
- `id: Optional[int]` (PK)
- `job_id: Optional[int]` (FK → `job.id`, indexed, nullable)
- `job_title: str = ""`
- `company: str = ""`
- `tailored_summary: str = ""` (`Text`)
- `tailored_experience: List[Dict[str, Any]] = []` (`JSON`) — items: `{role, company, period, bullets: list[str], original_bullets: list[str]}`
- `highlighted_skills: List[str] = []` (`JSON`)
- `match_strategy_notes: str = ""` (`Text`)
- `baseline_match_score: int = 0` (0–100)
- `tailored_match_score: int = 0` (0–100)
- `matched_keywords: List[str] = []` (`JSON`)
- `missing_keywords: List[str] = []` (`JSON`)
- `version: int = 1`
- `created_at: datetime` (UTC)
- `updated_at: datetime` (UTC)

**Cascade Delete:** `DELETE /api/jobs/{job_id}` will delete matching `TailoredResume` rows in the same transaction alongside `JobLearningModule` and `JobIntelligence`.

### 3.2 FastAPI Endpoints (`backend/main.py`)
All new request bodies use Pydantic v2 `BaseModel` with `model_config = ConfigDict(extra="forbid")`.

1. **`POST /api/ai/tailor-resume`** *(enhanced, backward-compatible)*
   - Request: `TailorResumePayload` (`job_id`, `job_title`, `company`, `job_description`, optional `regenerate: bool = False`).
   - Behavior: Uses `profile.experience_blocks` + full `profile.master_resume_text` (up to 16,000 chars) + full JD (up to 12,000 chars). Upserts `TailoredResume` when `job_id` is provided (incrementing `version`), computes `baseline_match_score` and `tailored_match_score`, and returns the full record (preserving `tailored_summary`, `tailored_experience`, `highlighted_skills`, `match_strategy_notes`).
2. **`GET /api/jobs/{job_id}/tailored-resume`**
   - Returns the persisted `TailoredResume` for `job_id`, or `404` if none has been generated yet.
3. **`PUT /api/resumes/{resume_id}`**
   - Request: `TailoredResumeUpdatePayload` (`tailored_summary`, `tailored_experience`, `highlighted_skills`, `match_strategy_notes`, `extra="forbid"`).
   - Recomputes `tailored_match_score`, `matched_keywords`, `missing_keywords`, updates `updated_at`, and returns the updated record (`404` if missing).
4. **`POST /api/resumes/{resume_id}/refine-bullet`**
   - Request: `RefineBulletPayload` (`exp_index: int >= 0`, `bullet_index: int >= 0`, `instruction: str` min 2 / max 300 chars, `extra="forbid"`).
   - Refines the targeted bullet via `ai_engine.refine_resume_bullet`, persists the change, recomputes live ATS score, and returns `{resume, refined_bullet, original_bullet}` (`400`/`404` on out-of-range index or missing resume).
5. **`GET /api/resumes/{resume_id}/export?format=docx|html`**
   - Validates `format` in `{"docx", "html"}` (`400` otherwise).
   - `docx`: Streams ATS-safe single-column `.docx` with sanitized filename in `Content-Disposition`.
   - `html`: Returns HTML-escaped (`html.escape`) single-column ATS print document with `@page` CSS and auto-print support.

---

## 4. Security, Edge Cases & Observability

- **XSS Prevention:** All candidate/LLM strings interpolated into printable HTML export are escaped with `html.escape()`. Frontend renders text via React JSX (never `dangerouslySetInnerHTML`).
- **Validation & Mass Assignment:** Strict `ConfigDict(extra="forbid")` on all new payloads; bounds-checked `exp_index`/`bullet_index`; sanitized export filenames (alphanumeric + underscore/hyphen only).
- **Offline / Keyless Resilience:** Both `tailor_resume` and `refine_resume_bullet` have deterministic heuristic fallbacks that operate on the candidate's real `experience_blocks` rather than fabricated roles.
- **Observability:** Structured `logging.getLogger("cliff.resume")` logs with `[ResumeBuilder]` tags on generation, persistence, ATS scoring, bullet refinement, export, and all error paths using `%s` formatting.

---

## 5. Verification Plan
- `backend/venv/bin/python -m py_compile backend/*.py`
- `PYTHONPATH=backend:. backend/venv/bin/pytest tests/ -q` covering:
  - Happy path: generate & persist tailored resume, fetch by `job_id`, inline edit + live ATS score lift, per-bullet refine, DOCX & HTML export, and `DELETE /api/jobs/{job_id}` cascade cleanup.
  - Edge cases: profile with empty `experience_blocks`, regenerating increments `version`, HTML escaping of `<script>` payloads in export.
  - Negative/security: `404` on unknown `job_id`/`resume_id`, `400` on out-of-bounds bullet index or invalid export `format`, `422` on forbidden extra Pydantic fields.
- `cd frontend && npm run lint`
