# Design Doc: Full-Page Job Detail, Modal Scroll Lock & Master-Resume Skill-Gap Insertion

## 1. Goals & Scope
1. **Master-Resume Skill-Gap Opportunities (Grounded, Zero Fabrication):** Analyze a job's `missing_skills` against the candidate's existing Master Resume (`summary`, `experience_blocks`, `project_blocks`, `skills`) to identify truthful places where missing keywords can be surfaced **without inventing new projects, roles, or fake metrics**, while clearly separating genuine gaps that should be bridged via Mini-LMS.
2. **Body Scroll Lock on Active Modals:** Prevent background page scrolling whenever any modal overlay (`AddJobModal`, `RebaseResumeModal`) is open.
3. **Full-Page Job Detail Route:** Replace `JobDetailModal` with a dedicated full-page view (`/jobs/:jobId`) with backward-compatible redirect from `/pipeline?job=:id&view=intel|browser`.
4. **Interactive Keyword Insertion in Studio:** Hand off user-selected gap opportunities from the Job Detail Page directly into the existing Studio **Resume Co-Pilot** (`MasterAiCoachPanel` inside `ResumeBuilderPanel`) to review, confirm, and apply edits interactively.

## 2. Reuse & Non-Duplication
- **Interactive Co-Pilot:** Reuse `MasterAiCoachPanel` (`externalPrompt` prop) and `POST /api/resumes/{resume_id}/copilot` (`askResumeCopilot`) inside `ResumeBuilderPanel.jsx` — no duplicate chat UI or parallel prompt pipeline.
- **LLM Routing & Telemetry:** Route the new gap-opportunity analysis through `backend/ai_engine.py` (`_call_llm_json` via Vertex AI Gemini).
- **Master Resume Source of Truth:** Read directly from `UserProfile` (`resume_summary`, `experience_blocks`, `project_blocks`, `skills`) via existing SQLModel session.
- **Skill Normalization:** Reuse `normalize_skill_match_tokens` / `compute_skill_match` from `backend/resume_normalizer.py` & `backend/ai_engine.py`.
- **Copy Buttons & Clean Reader:** Carry over `SectionCopyButton` and `InAppBrowser` directly into `JobDetailPage.jsx`.

## 3. Contracts

### 3.1 Frontend Routes (`frontend/src/router.js`)
- Add `"jobs"` to `VALID_TABS`:
  - `/jobs/:jobId` (optional `?view=intel|browser`, defaults to `intel`) renders `JobDetailPage`.
  - Legacy `/pipeline?job=:id&view=...` automatically redirects (`replace: true`) to `/jobs/:id?view=...`.
- Studio handoff:
  - `/studio/:jobId/resume?copilot=gaps` opens `ResumeBuilderPanel` and reads the queued gap-insertion payload from `sessionStorage` (`cliff.pendingGapInsertion.<jobId>`).

### 3.2 Backend API (`POST /api/jobs/{job_id}/gap-opportunities`)
- **Request Body (`GapOpportunityRequest`, `extra="forbid"`):**
  ```json
  {
    "skills": ["optional subset of missing_skills; defaults to JobIntelligence.missing_skills"]
  }
  ```
- **Response Body (`GapOpportunityResponse`):**
  ```json
  {
    "job_id": 18,
    "analyzed_gaps": ["API integrations", "front-end development", "Java"],
    "opportunities": [
      {
        "skill": "API integrations",
        "confidence": "high",
        "target_type": "experience",
        "target_index": 0,
        "target_label": "Engineering Manager @ Acme",
        "existing_bullet_index": 2,
        "existing_text": "Built AWS API Gateway and GraphQL endpoints...",
        "proposed_angle": "Clarify third-party/internal API integrations already built via API Gateway & GraphQL.",
        "clarifying_question": "Which external or cross-service systems did your API Gateway layer integrate with?"
      }
    ],
    "genuine_gaps": [
      {
        "skill": "Java",
        "reason": "No Java experience or projects found in Master Resume; bridge via Mini-LMS instead."
      }
    ]
  }
  ```
- **Grounding Guardrail:** Backend validates every `target_index` and `existing_bullet_index` against the actual `UserProfile.experience_blocks` / `project_blocks` and drops any out-of-bounds or ungrounded references.

### 3.3 Shared Modal Scroll Lock Hook (`frontend/src/hooks/useBodyScrollLock.js`)
- Reference-counted `useBodyScrollLock(isLocked)` hook that sets `document.body.style.overflow = "hidden"` while `activeLocks > 0` and restores the previous overflow value on cleanup. Applied to `AddJobModal` and `RebaseResumeModal`.

## 4. End-to-End Flow

```mermaid
flowchart LR
    A["Pipeline Kanban"] -->|Click Job Card| B["Full Page /jobs/:id"]
    B -->|Click Scan Master Resume| C["POST /api/jobs/:id/gap-opportunities"]
    C --> D["Vertex AI Gemini + Grounding Validator"]
    D -->|Opportunities + Genuine Gaps| B
    B -->|Select Opportunities & Click Apply| E["sessionStorage + /studio/:id/resume?copilot=gaps"]
    E --> F["ResumeBuilderPanel + MasterAiCoachPanel (Interactive Co-Pilot)"]
    F -->|Confirm & Apply to Draft| G["PUT /api/resumes/:id (Save & Re-Score)"]
```

## 5. Edge Cases
- **Empty Master Resume:** If `UserProfile` has no `experience_blocks` or `project_blocks`, return `opportunities: []` and place all gaps in `genuine_gaps` with a clear prompt to populate Master Resume first.
- **No Tailored Resume Yet in Studio:** When arriving at `/studio/:id/resume?copilot=gaps` without an existing tailored resume, display a banner showing the queued gap skills and a 1-click button to generate the baseline draft and immediately launch the interactive Co-Pilot prompt.
- **Job Not Found / Direct URL Refresh on `/jobs/18`:** While `jobs` are loading, show a clean loading state; if `jobId` doesn't exist after load, fetch `GET /api/jobs/{id}` or show a clean "Job not found" card with `← Back to Pipeline`.
- **Nested Modals:** Ref-counted scroll lock ensures closing one modal does not unlock scrolling if another modal is still open.
- **LLM Failure:** Surface explicit error details (`HTTP 502` / structured error message) rather than inventing fake insertion opportunities.

## 6. Verification Plan
- **Backend:**
  - `backend/venv/bin/python -m py_compile backend/*.py`
  - Unit tests (`tests/test_gap_opportunities.py`): grounding validation (out-of-bounds indices dropped), no invented projects, empty profile handling, and mocked Vertex AI response for `POST /api/jobs/{id}/gap-opportunities`.
- **Frontend:**
  - `cd frontend && npm run lint` (`oxlint` 0 errors)
  - Manual walkthrough: open `/jobs/18` (and verify `/pipeline?job=18&view=intel` redirects), scan Master Resume gaps, select opportunities, hand off to Studio Interactive Co-Pilot, and verify `AddJobModal` / `RebaseResumeModal` lock background scroll.
