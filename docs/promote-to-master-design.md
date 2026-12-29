# Design Doc: Selective Propagation from Tailored Resume to Master Resume

## 1. Goals & Scope
Allow users to selectively promote improved pieces from any per-job `TailoredResume` (`/studio/:jobId/resume`) back into their ground-truth **Master Resume** (`UserProfile`) without overwriting job-specific framing or losing Master Resume structure.

- **Diff-First Review Modal (`PromoteToMasterModal.jsx`):** Triggered from a single **Promote to Master…** button in the `/studio/:jobId/resume` toolbar (uses `useBodyScrollLock` + `Escape` to close).
- **Selective Checkboxes:**
  1. **Executive Summary** (unchecked by default to avoid promoting job-specific framing accidentally).
  2. **Modified & Added Experience Bullets** grouped by role (`company` + `role`), showing Master → Tailored diff, with per-bullet **Replace** (default for modified bullets) vs **Append** (default for newly added bullets) mode.
  3. **Newly Added Skills** (skills in `TailoredResume` absent from `UserProfile.skills`), routed to their target category.
- **Atomic Persistence & Background Rescoring:** Updates `UserProfile` (`experience_blocks`, `skills`, `resume_sections`, `master_resume_text`), updates `TailoredResume.original_bullets` for promoted bullets so the diff clears, and triggers deterministic rescoring of tracked jobs (`compute_skill_match`) when skills change.

## 2. Reuse & Non-Duplication
- **Scroll Lock:** Reuse `frontend/src/hooks/useBodyScrollLock.js`.
- **Skill Normalization & Routing:** Reuse `normalize_skill_categories`, `flatten_skill_categories`, and `normalize_skill_match_tokens` (`backend/resume_normalizer.py`) plus `synthesize_master_resume_text` (`backend/master_resume.py`).
- **Deterministic Rescoring:** Reuse `compute_skill_match` (`backend/ai_engine.py`) instead of re-calling Gemini per job when skills are promoted.
- **API Centralization:** Route HTTP calls through `frontend/src/api.js`.

## 3. Contracts

### 3.1 `GET /api/resumes/{resume_id}/master-diff`
Computes the exact diff between `TailoredResume` and the current `UserProfile` Master Resume:
```json
{
  "resume_id": 4,
  "summary_diff": {
    "has_change": true,
    "master": "Engineering Manager with 12+ years...",
    "tailored": "Hands-on Engineering Manager..."
  },
  "bullet_diffs": [
    {
      "role": "Engineering Manager",
      "company": "HCA Healthcare",
      "master_exp_index": 0,
      "tailored_exp_index": 0,
      "changes": [
        {
          "tailored_bullet_index": 1,
          "master_bullet_index": 1,
          "change_type": "modified",
          "master_text": "Engineer Kafka-based live ETL pipelines...",
          "tailored_text": "Architected Kafka-based real-time data pipelines..."
        }
      ]
    }
  ],
  "new_skills": [
    { "skill": "API integrations", "category": "Backend" }
  ]
}
```

### 3.2 `POST /api/resumes/{resume_id}/promote-to-master`
- **Request Body (`PromoteToMasterPayload`, `extra="forbid"`):**
  ```json
  {
    "promote_summary": false,
    "promoted_bullets": [
      {
        "master_exp_index": 0,
        "master_bullet_index": 1,
        "tailored_exp_index": 0,
        "tailored_bullet_index": 1,
        "mode": "replace"
      }
    ],
    "promoted_skills": [
      { "skill": "API integrations", "category": "Backend" }
    ]
  }
  ```
- **Response Body:**
  ```json
  {
    "promoted_summary": false,
    "promoted_bullets_count": 1,
    "promoted_skills_count": 1,
    "rescored_jobs_count": 11,
    "resume": { "...updated serialized TailoredResume..." }
  }
  ```

## 4. End-to-End Flow

```mermaid
flowchart LR
    A["/studio/:id/resume Toolbar"] -->|Click Promote to Master| B["GET /api/resumes/:id/master-diff"]
    B --> C["PromoteToMasterModal (Checkboxes + Diff)"]
    C -->|Select Pieces & Confirm| D["POST /api/resumes/:id/promote-to-master"]
    D --> E["Update UserProfile + Sync original_bullets"]
    E -->|If skills changed| F["Rescore Tracked Jobs via compute_skill_match"]
    F --> G["Refresh TailoredResume & Pipeline State"]
```

## 5. Edge Cases
- **Unsaved Tailored Edits:** If `isDirty` is true when clicking **Promote to Master…**, auto-save (`PUT /api/resumes/{id}`) first so the diff reflects the latest edits.
- **Role Index Drift:** Match tailored roles to Master Resume roles by `(company, role)` case-insensitively (never rely solely on array index).
- **No Changes Detected:** Show a clean `"Your tailored resume has no unpromoted changes vs. Master Resume"` state inside the modal.
- **Duplicate Skills / Cap:** Deduplicate promoted skills via `normalize_skill_match_tokens` and preserve the 80-skill Master Resume cap.
- **Stale `master_bullet_index`:** Validate bounds on the server; if out of bounds, fall back cleanly to `"append"` or return HTTP 400.

## 6. Verification Plan
- **Backend:** `py_compile backend/*.py` + new unit tests in `tests/test_promote_to_master.py` covering diff calculation, selective bullet replace vs append, summary opt-in, skill promotion + deduplication + tracked job rescoring, and `extra="forbid"` validation.
- **Frontend:** `cd frontend && npm test && npm run lint`.
- **Manual Check:** Edit 1 bullet + add 1 skill on `/studio/18/resume` → click **Promote to Master…** → promote only the bullet & skill (leave summary unchecked) → verify `/resume` reflects both and the diff clears.
