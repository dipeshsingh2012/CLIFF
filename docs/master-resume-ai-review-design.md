# Design Doc: Master Resume AI Review & 1-Click Auto-Fix

## 1. Problem & Goals

### Problem
When a candidate adds a new role or edits their master resume, cross-section inconsistencies easily creep in:
- The previous role still lists `end_date: "Present"`, creating overlapping "Present" roles.
- Roles may fall out of reverse-chronological order.
- The Professional Summary still reflects an older seniority level or domain.
- New technical/domain skills mentioned in the added role are missing from the Core Skills matrix.
- Individual bullets may be overly dense (>40 words) or use inconsistent verb tense.

### Goals
1. **Whole-Resume Audit (`POST /api/master-resume/review`):** Run deterministic structural/timeline checks combined with holistic AI review across the entire Master Resume (header, summary, skills, experience blocks, projects, education).
2. **Actionable 1-Click Auto-Fixes:** Return structured `issues` (`high` | `medium` | `low`) with concrete, safe `auto_fix` patches (`update_experience_field`, `reorder_experience`, `update_summary`, `add_skills`, `replace_bullet`) so the user can fix timeline dates, reorder roles, refresh their summary, or merge missing skills in one click.
3. **Offline-Safe Deterministic Engine:** Even without Vertex AI/OpenAI credentials, all timeline checks (multiple `Present` roles, out-of-order dates, missing role metadata, missing skills from experience, overly long bullets) run deterministically and produce accurate 1-click fixes.

---

## 2. Architecture & Data Flow

```mermaid
flowchart LR
    UI["MasterResumeBuilder\n-> 'Review Resume' Button\n-> MasterResumeReviewPanel (Issues + 1-Click Fix)"]
    API["frontend/src/api.js\n(reviewMasterResume)"]
    ROUTE["backend/main.py\nPOST /api/master-resume/review"]
    SVC["backend/master_resume.py\n(audit_master_resume_deterministic)"]
    AI["backend/ai_engine.py\n(review_master_resume_ai)"]
    DB[("SQLModel / UserProfile")]

    UI --> API --> ROUTE
    ROUTE --> DB
    ROUTE --> SVC
    ROUTE --> AI
```

---

## 3. API Contract (`backend/main.py`)

### `POST /api/master-resume/review`
- **Request (`MasterReviewPayload`, `extra="forbid"`):**
  - Optional fields (`summary`, `skills`, `experience_blocks`, `projects`, `education`, `certifications`) — if omitted, reviews the persisted `UserProfile`.
- **Response:**
  - `overall_score: int` (0–100)
  - `executive_verdict: str`
  - `issues: List[Dict]` where each issue has:
    - `id: str`
    - `severity: "high" | "medium" | "low"`
    - `category: "timeline" | "summary" | "skills" | "style" | "impact"`
    - `title: str`
    - `detail: str`
    - `auto_fix: Optional[Dict]` (`type` in `{"update_experience_field", "reorder_experience", "update_summary", "add_skills", "replace_bullet"}`)

---

## 4. UI Design (`frontend/src/components/`)
- Add a **"Review with AI"** button in `MasterResumeBuilder.jsx`'s sticky top toolbar.
- Create **`MasterResumeReviewPanel.jsx`** (≤ 200 lines):
  - Displays overall readiness score, executive verdict, and categorized issue cards (`high` red/terracotta, `medium` amber, `low` stone).
  - Each fixable issue shows an **"Apply Fix"** button; a top **"Apply All Auto-Fixes"** button applies every safe patch in one click and marks the draft dirty (auto-saved to `localStorage`) so the user can inspect the live preview and click **Save Master Resume**.

---

## 5. Verification Plan
- `backend/venv/bin/python -m py_compile backend/*.py`
- `PYTHONPATH=backend:. backend/venv/bin/python -m unittest tests/test_master_resume.py -v` covering:
  - Multiple `"Present"` roles detection & exact suggested `end_date` auto-fix.
  - Reverse-chronological ordering check & `reorder_experience` auto-fix.
  - Missing skills from experience blocks & `add_skills` auto-fix.
  - Negative `422` on extra forbidden fields.
- `cd frontend && npx oxlint src/components/Master*.jsx src/api.js && npm run build`
