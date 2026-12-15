# Design Doc: Conversational AI Resume Coach & Style-Matched Master Resume Refinement

## 1. Problem & Goals

### Problem
1. **Wall-of-Text / Off-Theme Output:** Single-shot bullet refinement and note intake did not inspect the candidate's existing resume bullets for voice, tense, length, and formatting—so multi-topic notes collapsed into a single dense paragraph instead of crisp, style-matched resume bullets.
2. **No Interactive Follow-Up:** Updating an outdated resume requires pulling out missing specifics (exact title/dates, team/system scale, % reductions, latency/throughput, tech stack). A one-shot textarea cannot converse with the user or ask clarifying questions.

### Goals
1. **Style-Matched Generation:** Extract representative bullet/summary exemplars from the candidate's existing `UserProfile` (`experience_blocks` / `master_resume_text`) and inject them into all Master Resume AI prompts so every generated bullet matches the candidate's existing theme, tense, average word count (15–28 words), and formatting—never returning multi-sentence paragraphs as a single bullet.
2. **Multi-Turn Conversational AI Resume Coach:** Replace the one-shot `MasterAiIntakeCard` with an interactive chat panel (`MasterAiCoachPanel.jsx`) backed by `POST /api/master-resume/coach-chat`. The coach:
   - Reads the user's rough update and existing resume style.
   - Immediately splits multi-topic notes into separate, crisp, style-matched bullets inside a **live evolving draft**.
   - Asks **2–3 specific, high-leverage follow-up questions** (missing title/dates, metrics/outcomes, scale, tech stack) so the user can converse naturally to enrich the draft before clicking **Merge into Master**.
3. **Smart Bullet Splitting in Experience Editor:** Add a **"Split into Bullets"** preset to `MasterExperienceSection.jsx` (and return optional `split_bullets: List[str]` from `/api/master-resume/refine-bullet`) so pasting a paragraph into a bullet cleanly decomposes into style-matched bullets.

### Non-Goals
- Persisting chat transcripts to a new database table (conversation state lives in the active builder session; only the accepted master resume updates persist to `UserProfile`).
- Fabricating metrics or employers—missing numbers must be asked for, never invented.

---

## 2. Architecture & Data Flow

```mermaid
flowchart LR
    UI["MasterResumeBuilder\n+ MasterAiCoachPanel (Chat + Live Draft)\n+ MasterExperienceSection (Split/Refine)"]
    API["frontend/src/api.js\n(coachMasterResumeChat, refineMasterBullet)"]
    ROUTE["backend/main.py\nPOST /api/master-resume/coach-chat\nPOST /api/master-resume/refine-bullet"]
    SVC["backend/master_resume.py\n(extract_style_exemplars)"]
    AI["backend/ai_engine.py\n(coach_master_resume_turn, refine_master_bullet)"]
    DB[("SQLModel / UserProfile\n(existing experience_blocks & skills)")]

    UI --> API --> ROUTE
    ROUTE --> SVC --> DB
    ROUTE --> AI
```

---

## 3. API Contracts (`backend/main.py`)

All request bodies enforce Pydantic v2 `ConfigDict(extra="forbid")`.

### 3.1 `POST /api/master-resume/coach-chat`
- **Request (`MasterCoachChatPayload`)**:
  ```json
  {
    "messages": [
      {"role": "user", "content": "Led 4 healthcare engineering teams..."}
    ],
    "target_section": "experience",
    "current_draft": null
  }
  ```
  - `messages`: 1–30 items (`role` in `{"user", "assistant"}`, `content` 2–6000 chars).
  - `target_section`: `"experience" | "project" | "summary"`.
  - `current_draft`: optional dict representing the current live draft being refined across turns.
- **Response**:
  ```json
  {
    "assistant_message": "Great scope! I drafted 4 style-matched bullets from what you shared. To sharpen impact, a few quick questions:",
    "follow_up_questions": [
      "What was your exact title, company name, and date range?",
      "Roughly how much did faxing/EHR rejections drop (e.g., % or volume)?",
      "How many hospitals or patients did the Kafka ML pipelines serve?"
    ],
    "target_section": "experience",
    "updated_draft": {
      "role": "Engineering Manager",
      "company": "",
      "location": "",
      "start_date": "",
      "end_date": "Present",
      "skills_used": ["Kafka", "ETL", "Machine Learning"],
      "bullets": [
        "Led 4 engineering teams (10+ engineers) delivering healthcare technology solutions for payers and hospital networks.",
        "Optimized longitudinal patient data workflows to reduce faxing, shrink EHR footprints, and minimize payer rejections.",
        "Engineered Kafka-based real-time ETL pipelines powering predictive ML models for sepsis, AKI, blood transfusion, and NEWS2/SOFA scoring.",
        "Delivered clinician-facing analytics applications supporting value-based care initiatives."
      ]
    },
    "draft_summary": "",
    "suggested_skills": ["Kafka", "ETL", "Machine Learning"],
    "is_ready_to_merge": false
  }
  ```

### 3.2 `POST /api/master-resume/refine-bullet` *(backward-compatible enhancement)*
- Automatically injects `style_exemplars` extracted from `UserProfile.experience_blocks` into `ai_engine.refine_master_bullet`.
- Adds `"split_bullets"` preset (and auto-splits when a single bullet contains 3+ distinct sentences/initiatives if requested), returning optional `refined_bullets: List[str]` alongside `refined_bullet: str` so existing callers remain 100% compatible.

---

## 4. Offline Resilience, Security & Observability
- **Offline Heuristic Fallback:** `coach_master_resume_turn` has a deterministic fallback that splits multi-sentence notes into crisp individual bullets (never a single wall-of-text paragraph), detects missing metadata (role/company, dates, quantified metrics, tech stack), and generates targeted follow-up questions.
- **Strict Grounding:** Prompts explicitly forbid fabricating numbers, titles, or companies.
- **Validation & XSS:** `ConfigDict(extra="forbid")`, bounded message count/lengths, React JSX rendering only.
- **Observability:** Structured `[MasterResume]` logs on every coach turn (`turns`, `target_section`, `bullets_count`, `questions_count`) and error path.

---

## 5. Verification Plan
- `backend/venv/bin/python -m py_compile backend/*.py`
- `PYTHONPATH=backend:. backend/venv/bin/python -m unittest tests/test_master_resume.py -v` covering:
  - Multi-turn `POST /api/master-resume/coach-chat` (splits paragraph into multiple crisp bullets + returns follow-up questions + merges user's follow-up answers into updated draft).
  - Style-matched `POST /api/master-resume/refine-bullet` including `split_bullets` preset.
  - Negative `422` tests for empty messages, invalid role, and forbidden extra fields.
- `cd frontend && npm run lint && npm run build`
