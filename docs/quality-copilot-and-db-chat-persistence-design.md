# Design: Context-Aware Quality Check Co-Pilot & DB-Persisted Chat Threads

## 1. Goals
1. **Persist Co-Pilot chat conversations in Postgres** (`TailoredResume.copilot_threads`) so Keyword Insertion and Quality Check discussions survive browser clears, devices, and tab switches—and automatically migrate existing `localStorage` conversations (including Job 22's existing chats) into the DB without repeating work.
2. **Make Pre-Export Quality Check Co-Pilot context-aware** so clicking the sparkle (`✨`) icon on a quality check opens a per-issue conversation, tracks `Discussed` / `Draft Ready` state, and never blindly re-sends duplicate `autoSend` prompts.
3. **Eliminate "Skill Only vs. Backed in Bullets" ambiguity** on the Keyword Insertion page by distinguishing skills backed in `tailored_experience` bullets from skills added only to `highlighted_skills`.

## 2. Reuse & Existing Patterns
- **DB Migration**: Extend `_ensure_tailored_resume_columns()` in `backend/database.py` (which already migrates `skill_categories` idempotently across Postgres `JSONB` and SQLite `TEXT`).
- **Co-Pilot UI**: Reuse `MasterAiCoachPanel.jsx` (with `minimal`, `enableModeToggle`, `onClose`, `onlyIfEmpty`, and new `initialSession` / `onSessionChange` props) rather than building a second chat component.
- **Experience Sanitization**: Reuse `sanitizeTailoredExperienceForApi()` from `frontend/src/utils/tailoredResumeActions.js` in `ResumeBuilderPanel.jsx`.

## 3. Data Flow

```mermaid
flowchart LR
  LS["Browser localStorage\ncliff.resumeCopilot.v1.<id>.*"] -->|Auto-migrate on mount| API["PUT /api/resumes/{id}/copilot-threads"]
  UI["MasterAiCoachPanel\n(Keyword & Quality threads)"] -->|onSessionChange| API
  API --> DB[("TailoredResume.copilot_threads\nJSONB / SQLite JSON")]
  DB -->|GET /api/jobs/{jobId}/tailored-resume| UI
```

## 4. Contracts

### 4.1 Database (`backend/models.py` & `backend/database.py`)
- Add `copilot_threads: Dict[str, Any] = Field(default={}, sa_column=Column(JSON))` to `TailoredResume`.
- Migration in `_ensure_tailored_resume_columns()`:
  - Postgres: `ALTER TABLE tailoredresume ADD COLUMN IF NOT EXISTS copilot_threads JSONB DEFAULT '{}'::jsonb;`
  - SQLite: `ALTER TABLE tailoredresume ADD COLUMN copilot_threads TEXT DEFAULT '{}';`
- Thread key convention inside `copilot_threads`:
  - `keyword:<lowercase_skill>` (per-card Keyword Insertion discussion)
  - `keyword:__bulk__` (bulk Keyword Insertion Co-Pilot)
  - `quality:<issue_id>` (per-check Pre-Export Quality Check Co-Pilot)
  - `quality:__all__` ("Fix All with Co-Pilot")

### 4.2 FastAPI (`backend/main.py` & `backend/resume_builder.py`)
- `serialize_tailored_resume(...)` includes `"copilot_threads": dict(record.copilot_threads or {})`.
- New endpoint: `PUT /api/resumes/{resume_id}/copilot-threads`
  - Request body (`CopilotThreadsUpdatePayload`, `ConfigDict(extra="forbid")`):
    - `threads: Dict[str, Dict[str, Any]]` (validated keys, max 100 threads, each thread normalized to `{ targetSection, messages, liveDraft, liveSummary, suggestedExperience, suggestedSkills, questions, updated_at }`).
  - Behavior: Merge-upserts provided keys into `record.copilot_threads` (does not clobber unrelated keys; setting a key to `{"reset": true}` or empty messages clears it), commits, and returns `{ "resume_id": resume_id, "copilot_threads": record.copilot_threads }`.

### 4.3 Frontend (`frontend/src/api.js`, `MasterAiCoachPanel.jsx`, `KeywordInsertionPanel.jsx`, `ResumeBuilderPanel.jsx`, `PreExportQualityChecks.jsx`, `GapOpportunitiesCard.jsx`)
- `saveResumeCopilotThreads(resumeId, threads)` in `frontend/src/api.js`.
- `MasterAiCoachPanel.jsx`:
  - Accepts optional `initialSession` (DB-hydrated thread) and `onSessionChange(threadData)` callback.
  - Merges DB `initialSession` with `localStorage` cache (keeping whichever has more messages / newer `updated_at`), and notifies `onSessionChange` on every turn, edit, merge, or reset.
- `KeywordInsertionPanel.jsx`:
  - On `resume` load, scans `window.localStorage` for `cliff.resumeCopilot.v1.${resume.id}*`, merges with `resume.copilot_threads`, and syncs any local-only threads to the DB automatically via `saveResumeCopilotThreads`.
  - Surfaces a quick banner if any synced thread has an unapplied draft so the user can open and save it in 1 click.
- `PreExportQualityChecks.jsx` + `ResumeBuilderPanel.jsx`:
  - Per-issue inline Co-Pilot (mirroring `GapOpportunitiesCard`'s `renderInlineCopilot`) keyed by `quality:<issue.id>`.
  - Tracks `activeIssueId`, `discussedIssueIds`, and `draftReadyIssueIds` from `resume.copilot_threads`.
  - Clicking the sparkle (`✨`) icon toggles the inline Co-Pilot for that check with `onlyIfEmpty: true` and `autoSend: false` (prefills the prompt for new checks without blind re-sending; reopens existing history for already-discussed checks).
  - Enables `enableModeToggle={true}` (`Discuss | Draft Resume`, defaulting to `"draft"` for quality fixes) and sanitizes `tailored_experience` via `sanitizeTailoredExperienceForApi`.
- `GapOpportunitiesCard.jsx` + `tailoredResumeActions.js`:
  - `buildResumeSkillIndex` distinguishes `experienceCorpus` (summary + experience bullets) from `skillSet` (skills list).
  - Opportunity cards display **`Backed in Resume`** (green) when present in bullets/summary vs **`Skill Only`** (amber) when present only in skills, keeping the **Discuss with AI** button available to add bullet proof.

## 5. Edge Cases
- **Large or stale `localStorage` payloads**: Cap messages per thread (e.g. 60) and strip unknown keys before sending to `PUT /api/resumes/{id}/copilot-threads`.
- **Server not yet restarted with new column**: `saveResumeCopilotThreads` fails gracefully in the UI without breaking local chat; `localStorage` remains as fallback cache.
- **Concurrent tab edits**: Merge-upsert by `thread_key` on the backend prevents overwriting sibling threads.

## 6. Verification Plan
- **Backend**:
  - `backend/venv/bin/python -m py_compile backend/*.py`
  - Add unit test in `tests/test_copilot_threads.py` covering `PUT /api/resumes/{id}/copilot-threads` merge-upsert, `GET /api/jobs/{job_id}/tailored-resume` returning `copilot_threads`, and `extra="forbid"` validation.
  - Run `PYTHONPATH=backend:. backend/venv/bin/python -m unittest tests/test_copilot_threads.py -v` and `tests/test_api.py -v`.
- **Frontend**:
  - `cd frontend && npm run lint && npm run build`.
