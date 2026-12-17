# Design Doc: Job-Aware Resume Studio Co-Pilot & Executive Summary Designation Grounding

## 1. Problem & Goals

On `/studio/:jobId/resume` (`ResumeBuilderPanel.jsx`), two issues affect tailoring quality and usability:
1. **No Co-Pilot Assistance in Job Studio:** While the Master Resume Builder includes `MasterAiCoachPanel`, the Job Studio Resume Builder has no interactive co-pilot—only full-resume regeneration, per-bullet presets, and a static ATS sidebar. Candidates cannot ask job-specific positioning questions, get honest advice on missing keywords, or iteratively refine the Executive Summary.
2. **Exact JD Title Cloned into Tailored Executive Summary:** In `backend/ai_engine.py` (`tailor_resume`), Rule 1 forbids inventing titles in *experience history*, but there is no rule preventing the model from adopting the target JD's exact job title as the candidate's persona/designation in `tailored_summary`. When the candidate's current designation differs from the JD title, this reads as keyword-stuffed or misleading.

### Goals
- **Summary Designation Grounding:** Enforce in `tailor_resume()` (and its heuristic fallback) that `tailored_summary` anchors on the candidate's **actual current designation** from their experience blocks and aligns to the JD via truthful domain scope, matched skills, and outcomes—never claiming the JD's exact title unless the candidate already holds it.
- **Job-Aware Resume Co-Pilot (`POST /api/resumes/{resume_id}/copilot`):** Add a multi-turn, job-aware AI Co-Pilot to `/studio/:jobId/resume` (`ResumeCopilotPanel.jsx`) that sees the target JD, missing keywords, master experience blocks, and the user's current tailored draft.
- **One-Click Safe Application:** Allow the Co-Pilot to propose a revised `suggested_summary` and truthful `suggested_skills`, which the user can review and apply directly into the editor (marking `isDirty = true` for explicit **Save & Re-Score**).
- **Zero DB Schema Changes:** Reuses existing `TailoredResume`, `Job`, and `UserProfile` models.

### Non-Goals
- Auto-saving Co-Pilot suggestions without user confirmation.
- Replacing per-bullet `refine-bullet` presets or `MasterAiCoachPanel`.

---

## 2. End-to-End Flow

```mermaid
flowchart LR
    UI["ResumeBuilderPanel.jsx\n(/studio/:jobId/resume)"]
    CP["Shared MasterAiCoachPanel.jsx\n(Parameterized for Master & Job Studio + Quick Prompts)"]
    APIJS["frontend/src/api.js\n(askResumeCopilot)"]
    ROUTE["FastAPI POST /api/resumes/{resume_id}/copilot\n(ResumeCopilotPayload -> copilot_tailored_resume_turn)"]
    AI["backend/ai_engine.py\n(Gemini JSON + Heuristic Fallback + Designation Rule)"]

    UI --> CP
    CP --> APIJS
    APIJS --> ROUTE
    ROUTE --> AI
    AI --> ROUTE
    ROUTE --> CP
    CP -->|Apply Summary / Skills| UI
```

---

## 3. Contracts & Layer Boundaries

### 3.1 Request Contract (`POST /api/resumes/{resume_id}/copilot`)
Pydantic v2 `ResumeCopilotPayload` (`model_config = ConfigDict(extra="forbid")`):
- `messages: List[CoachChatMessage]` (min 1, max 20; reuses `CoachChatMessage`)
- `focus_section: Literal["general", "summary", "experience", "skills"] = "general"`
- `current_summary: Optional[str]` (max 4000)
- `current_experience: Optional[List[ExperienceBlockPayload]]` (optional unsaved draft context)
- `current_skills: Optional[List[str]]`

### 3.2 Response Contract
```json
{
  "assistant_message": "Keep your current Senior Software Engineer title...",
  "suggested_summary": "Senior Software Engineer with ...",
  "suggested_skills": ["FastAPI"],
  "follow_up_questions": [
    "Want me to emphasize distributed systems scale in sentence 2?"
  ]
}
```
- `suggested_summary` is `null` unless the user asked for or benefits from a summary rewrite.
- `suggested_skills` only includes truthful skills grounded in the candidate's profile/experience.

### 3.3 Executive Summary Grounding (`backend/ai_engine.py`)
- Helper `_extract_current_designation(experience_blocks)` resolves the candidate's active role title (`is_current == True` or `end_date == "Present"`, else first block's `role`).
- `tailor_resume()` prompt adds explicit Rule 9: anchor `tailored_summary` on the candidate's real current designation; never adopt or parrot `{job_title}` as the candidate's current title unless it matches their actual role.
- Heuristic fallback in `tailor_resume()` uses the resolved current designation instead of claiming `{job_title}`.

### 3.4 Frontend Component Architecture (DRY Reuse)
- **Generalize `frontend/src/components/MasterAiCoachPanel.jsx`** (no duplicate component file) with backward-compatible defaults for `MasterResumeBuilder.jsx` plus optional props for Job Studio (`title`, `subtitle`, `storageKey`, `targets`, `quickPrompts`, `acceptLabel`, `startPlaceholder`, `replyPlaceholder`, `defaultOpen`, `externalPrompt`, `onConsumeExternalPrompt`).
- Extract draft preview rendering into a small presentational `CoachDraftPreview.jsx` helper if needed to keep every component ≤ 200 lines.
- **`frontend/src/components/ResumeBuilderPanel.jsx`**: Mount the shared `MasterAiCoachPanel` with per-resume `storageKey` (`cliff.resumeCopilot.v1.${resume.id}`), quick prompts (*"Keep my current title in summary"*, *"Bridge missing keywords honestly"*, *"Tighten summary to 3 lines"*), and a **Keep My Title / Co-Pilot** shortcut in the Executive Summary header.
- **`frontend/src/api.js`**: Add `askResumeCopilot(resumeId, payload)` using `getApiBase()` and `logApi`.

---

## 4. Security, Validation & Edge Cases
- **Strict Pydantic validation:** `ConfigDict(extra="forbid")` rejects unknown fields with `422`.
- **Missing resume:** Returns `404` if `resume_id` does not exist.
- **Offline / keyless resilience:** Falls back cleanly to `_heuristic_tailored_copilot_turn` when Vertex AI credentials are absent, with structured `[ResumeCopilot]` logs.
- **No fabricated skills/titles:** Both LLM prompt and heuristic fallback ground designation and skills strictly in `UserProfile` / `experience_blocks`.

---

## 5. Verification Plan
- **Backend unit tests (`tests/test_api.py`):**
  - `test_tailor_resume_keeps_current_designation_in_summary`: Verify `tailor_resume` fallback/output anchors on the candidate's current role rather than claiming the JD's exact title.
  - `test_resume_copilot_endpoint_happy_path_and_validation`: Verify `POST /api/resumes/{id}/copilot` returns grounded `assistant_message`, `suggested_summary`, and `follow_up_questions`; verify `404` for unknown `resume_id` and `422` for forbidden extra fields.
- **Backend checks:** `py_compile backend/*.py` and `unittest tests/test_api.py tests/test_draft_pipeline.py`.
- **Frontend checks:** `cd frontend && npm run lint`.
