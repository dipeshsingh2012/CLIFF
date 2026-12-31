# Design Doc: App-Wide AI Response Timing (`duration_ms`)

## 1. Problem & Goals

CLIFF runs Vertex AI Gemini calls across 8 distinct user-facing workflows, but currently only logs timing internally in backend logs (`ai_ms`, `duration_ms`) or `x-response-time-ms` HTTP headers—users cannot see how long each AI response took in the UI.

### Goals
- **Standardized Backend Contract:** Return a numeric `duration_ms` (rounded to 1 decimal place, e.g. `2415.3`) on every AI endpoint response in `backend/main.py` and `backend/ai_engine.py`, alongside existing `model_name` where applicable.
- **Unified Frontend Display:** Create one shared formatter (`frontend/src/utils/formatDuration.js`) and one lightweight reusable badge (`frontend/src/components/AiLatencyBadge.jsx`) so every AI surface displays response time consistently (e.g. `420ms`, `2.4s`, `1m 12s`).
- **Full Coverage Across All AI Surfaces:**
  1. **Interactive Co-Pilot & Master AI Coach** (`CoachMessageBubble.jsx` — Keywords Co-Pilot, Quality Check Co-Pilot, Master Resume AI Coach) — persisted per assistant message in `localStorage`.
  2. **Gap Opportunities Scan** (`GapOpportunitiesCard.jsx`).
  3. **Tailored Resume Generation** (`ResumeBuilderPanel.jsx`, `KeywordInsertionPanel.jsx`).
  4. **Master Resume AI Review** (`MasterResumeReviewPanel.jsx` / `MasterResumeBuilder.jsx`).
  5. **Cover Letter & Outreach Generation** (`StudioView.jsx`).
  6. **Mini-LMS Academy Track Generation** (`MiniLmsAcademy.jsx`).
  7. **Job Intelligence Parsing** (`POST /api/jobs`, `POST /api/jobs/from-url`, `POST /api/ai/parse-job`).
  8. **Chrome Extension ATS Draft Answer** (`POST /api/ai/draft-answer` → `content-autofill.js` / `popup.js` debug logs).

### Non-Goals
- Adding new SQLModel database columns for historical latency persistence (timing is returned on live AI responses and stored in existing `localStorage` chat sessions for Co-Pilot/Coach bubbles).
- Modifying LLM prompts, routing, or retry policies.

---

## 2. End-to-End Flow

```mermaid
flowchart LR
    UI["React Component / Extension"]
    API["frontend/src/api.js\n(measures fallback elapsed ms)"]
    BE["FastAPI AI Route\n(time.perf_counter() -> duration_ms)"]
    AI["backend/ai_engine.py\n(_call_llm_json_with_telemetry)"]
    BADGE["AiLatencyBadge.jsx + formatDuration.js\n(420ms / 2.4s / 1m 12s)"]

    UI --> API --> BE --> AI
    AI -->|model_name + duration_ms| BE
    BE -->|JSON duration_ms + x-response-time-ms| API
    API --> UI --> BADGE
```

---

## 3. Contract & Layer Design

### 3.1 Backend Response Contract (`backend/ai_engine.py`, `backend/main.py`)
Every AI endpoint includes top-level `duration_ms: float` (wall-clock server execution time in milliseconds, rounded to 1 decimal):

| Endpoint | Module / Function | Response Field |
| --- | --- | --- |
| `POST /api/resumes/{resume_id}/copilot` | `main.py` → `coach_tailored_resume_turn` | `duration_ms`, `model_name` |
| `POST /api/master-resume/coach-chat` | `main.py` → `coach_master_resume_turn` | `duration_ms`, `model_name` |
| `POST /api/master-resume/review` | `main.py` → `review_master_resume` | `duration_ms`, `model_name` |
| `POST /api/jobs/{job_id}/gap-opportunities` | `main.py` → `analyze_job_gap_opportunities` | `duration_ms`, `model_name` |
| `POST /api/ai/tailor-resume` | `main.py` → `tailor_resume_for_job` | `duration_ms` |
| `POST /api/ai/cover-letter` | `main.py` → `generate_cover_letter` | `duration_ms` |
| `POST /api/lms/jobs/{job_id}/generate-track` | `main.py` → `generate_lms_learning_track` | `duration_ms` |
| `POST /api/ai/learning-roadmap` | `main.py` → `generate_learning_roadmap` | `duration_ms` |
| `POST /api/ai/parse-job` & `POST /api/jobs` | `main.py` → `parse_job_intelligence` | `intelligence.duration_ms` |
| `POST /api/ai/draft-answer` | `main.py` → `draft_pipeline.py` | `duration_ms` (alias of `telemetry.total_ms`) |

- Preserve structured `[AI Engine]` / `[FeatureTag]` logging with `duration_ms=%.1f`.
- Backward-compatible: strictly additive numeric field (`duration_ms`), zero breaking changes to existing response keys or Pydantic models.

### 3.2 Shared Frontend Formatter & Badge (`frontend/src/`)
- **`frontend/src/utils/formatDuration.js`**:
  - `formatDurationMs(ms)`:
    - Returns `""` for `null` / `undefined` / `NaN` / `< 0`.
    - `< 1000`: `${Math.round(ms)}ms` (e.g. `420ms`).
    - `1000–59999`: `${(ms / 1000).toFixed(1)}s` (e.g. `2.4s`).
    - `≥ 60000`: `${mins}m ${secs}s` (e.g. `1m 12s`).
- **`frontend/src/components/AiLatencyBadge.jsx`** *(≤ 45 lines)*:
  - Compact pill with `Timer` / `Clock` icon showing formatted duration (plus optional `prefix` like `"Generated in"` or `"Scanned in"` and tooltip with exact ms).

### 3.3 UI Integration Points
1. **`MasterAiCoachPanel.jsx` + `CoachMessageBubble.jsx`**:
   - Measure client fallback `performance.now() - t0`, prefer `res.duration_ms`, and store `duration_ms` on each assistant message object in `messages` (persisted in `localStorage`).
   - In `CoachMessageBubble.jsx`, render `AiLatencyBadge` right beside `message.model_name` and `formattedTime`.
2. **`GapOpportunitiesCard.jsx`**:
   - Display `AiLatencyBadge` (`Scanned in 2.8s`) next to the `Re-scan` button when `result.duration_ms` is present.
3. **`ResumeBuilderPanel.jsx` & `KeywordInsertionPanel.jsx`**:
   - Include formatted duration in the generation status message (e.g. `Generated v2 in 4.1s`) and show `AiLatencyBadge` in the Resume Builder header after live generation.
4. **`MasterResumeBuilder.jsx` & `MasterResumeReviewPanel.jsx`**:
   - Show `AiLatencyBadge` next to the review model tag (`Reviewed in 3.5s`).
5. **`StudioView.jsx` (Cover Letter tab)**:
   - Show `AiLatencyBadge` (`Generated in 2.9s`) in the Cover Letter card header after generation.
6. **`MiniLmsAcademy.jsx`**:
   - Show `AiLatencyBadge` (`Generated in 5.2s`) after track/module generation.

---

## 4. Edge Cases & Verification Plan
- **Cached / persisted reads** (`GET /api/jobs/{id}/tailored-resume`, `GET /api/jobs/{id}/cover-letter`, cached gap opportunities): omit the badge cleanly when `duration_ms` is absent rather than showing `0ms`.
- **Fallback / heuristic responses:** still report accurate `duration_ms` (e.g. `18ms`) so fallback vs live Vertex AI latency is immediately obvious.
- **Verification:**
  - `backend/venv/bin/python -m py_compile backend/*.py`
  - Unit tests verifying `duration_ms` is returned as a non-negative float on AI endpoints (`tests/test_api.py` / `tests/test_master_coach.py` / `tests/test_gap_opportunities.py`).
  - Node unit test for `formatDurationMs` (`0`, `420`, `1000`, `2450`, `65000`, `null`).
  - `cd frontend && npm run lint` (0 errors).
