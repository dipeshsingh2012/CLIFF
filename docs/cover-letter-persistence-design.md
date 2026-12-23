# Cover Letter Persistence Design

## Goals & Non-Goals

### Goals
- Persist generated cover letters and recruiter outreach DMs in PostgreSQL (and SQLite in tests) per `job_id`, mirroring the existing `TailoredResume` pattern.
- Auto-load a job's saved cover letter when opening `/studio/:jobId/cover_letter` or switching target jobs in `StudioView`.
- Persist regenerations (incrementing `version`) and support inline edits via `PUT /api/jobs/{job_id}/cover-letter`.
- Cascade-delete `CoverLetter` rows when a parent `Job` is deleted via `DELETE /api/jobs/{job_id}`.

### Non-Goals
- Multi-version history browsing UI (single active row per `job_id` with `version` counter, matching `TailoredResume`).
- Backend DOCX export for cover letters (existing client-side TXT and Print/PDF export in `frontend/src/utils/coverLetterExport.js` remains).

## Architecture & Layer Boundaries

- **Model (`backend/models.py`):** Add `CoverLetter(SQLModel, table=True)` with `job_id` foreign key (`job.id`), `tone`, `subject_line`, `cover_letter`, `recruiter_dm`, `key_hooks` (`JSON`), `version`, `created_at`, `updated_at`.
- **Domain Service (`backend/cover_letter_service.py`):** Extract upsert, fetch, update, and serialization helpers (`upsert_cover_letter`, `get_cover_letter_for_job`, `update_cover_letter_content`, `serialize_cover_letter`) to keep `backend/main.py` thin.
- **API Routes (`backend/main.py`):**
  - Update `POST /api/ai/cover-letter` to upsert into `CoverLetter` whenever `payload.job_id` resolves to an existing `Job`.
  - Add `GET /api/jobs/{job_id}/cover-letter`.
  - Add `PUT /api/jobs/{job_id}/cover-letter` using a strict Pydantic v2 `CoverLetterUpdatePayload` (`ConfigDict(extra="forbid")`).
  - Update `DELETE /api/jobs/{job_id}` to cascade-delete `CoverLetter` child rows before deleting the parent `Job`.
- **Frontend API (`frontend/src/api.js`):** Add `getCoverLetter(jobId)` (returns `null` on `404`, mirroring `getTailoredResume`) and `updateCoverLetter(jobId, payload)`.
- **Frontend UI (`frontend/src/components/StudioView.jsx`):** Auto-fetch saved cover letter on `selectedJob?.id` change (and sync tone selector to saved `tone`), display version/saved timestamp, and keep existing Copy / TXT / Print-PDF actions.

## Data Flow

```mermaid
flowchart LR
    UI["StudioView (cover_letter tab)"] -->|"GET /api/jobs/:id/cover-letter"| API["FastAPI main.py"]
    UI -->|"POST /api/ai/cover-letter"| API
    API -->|"generate_cover_letter()"| AI["ai_engine.py (Vertex AI / Fallback)"]
    API -->|"upsert / get / update"| SVC["cover_letter_service.py"]
    SVC -->|"SQLModel Session"| DB["Neon Postgres / SQLite (coverletter)"]
    API -->|"DELETE /api/jobs/:id cascade"| DB
```

## Contracts

### Database Table (`coverletter`)

| Column | Type | Default / Constraint |
| --- | --- | --- |
| `id` | `INTEGER` | PK |
| `job_id` | `INTEGER` | `FK(job.id)`, indexed, nullable=False |
| `job_title` | `VARCHAR` | `""` |
| `company` | `VARCHAR` | `""` |
| `tone` | `VARCHAR` | `"Confident & Professional"` |
| `subject_line` | `TEXT` | `""` |
| `cover_letter` | `TEXT` | `""` |
| `recruiter_dm` | `TEXT` | `""` |
| `key_hooks` | `JSON` | `[]` |
| `version` | `INTEGER` | `1` |
| `created_at` | `TIMESTAMP` | UTC now |
| `updated_at` | `TIMESTAMP` | UTC now |

New table creation is handled automatically and idempotently by `SQLModel.metadata.create_all(engine)` in `backend/database.py` (compatible with both Neon Postgres and SQLite).

### API Endpoints

- `POST /api/ai/cover-letter`: Unchanged request schema (`CoverLetterPayload`). When `job_id` matches an existing `Job`, upserts `CoverLetter` and returns `subject_line`, `cover_letter`, `recruiter_dm`, `key_hooks`, plus `id`, `job_id`, `tone`, `version`, `created_at`, `updated_at`.
- `GET /api/jobs/{job_id}/cover-letter`: Returns serialized `CoverLetter` (`200`) or `404` if not yet generated.
- `PUT /api/jobs/{job_id}/cover-letter`: Accepts `CoverLetterUpdatePayload` (`extra="forbid"`, optional `subject_line`, `cover_letter`, `recruiter_dm`, `key_hooks`, `tone`). Returns updated serialized `CoverLetter` (`200`), `404` if job/cover letter missing, or `422` on unknown/invalid fields.

## Observability & Logging

- Logger: `logging.getLogger("cliff.cover_letter")` with `[CoverLetter]` tag.
- Log `state=created`, `state=updated`, `state=not_found`, and `state=deleted` with `job_id`, `cover_letter_id`, and `version`.
- Update `[Job Delete]` log line to include cascaded cover letters count.

## Edge Cases, Security & Verification Matrix

- **Validation:** `CoverLetterUpdatePayload` uses `ConfigDict(extra="forbid")` to block mass-assignment fields (`422`).
- **Missing records:** `GET` / `PUT` on a non-existent `job_id` or ungenerated cover letter returns `404`.
- **Cascade integrity:** Deleting a `Job` deletes its `CoverLetter` rows first so foreign-key constraints in PostgreSQL never fail.
- **Race condition in UI:** Track active `jobId` in `useEffect` cleanup so switching jobs rapidly never overwrites state with a stale fetch.
- **Verification commands:**
  - `/home/dipes/projects/CLIFF/backend/venv/bin/python -m py_compile backend/*.py`
  - `PYTHONPATH=backend:. /home/dipes/projects/CLIFF/backend/venv/bin/python -m unittest tests/test_api.py -q`
  - `cd /home/dipes/projects/CLIFF/frontend && npm run lint`
