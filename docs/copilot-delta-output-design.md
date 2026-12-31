# Design Doc: Delta-Only Co-Pilot Experience Output

## 1. Problem & Goals

In `copilot_tailored_resume_turn` (`backend/ai_engine.py`), the prompt sends **all** roles on input (necessary so the AI has full cross-role career context), and previously instructed Gemini to return the **complete** `suggested_experience` array across all 7+ roles even when only 1 bullet in 1 role changed.

- Output tokens cost **~8× more** than input tokens on Gemini Flash (\$2.50 vs \$0.30 / 1M) and dominate end-to-end latency.
- Re-generating 6 untouched roles consumed ~1,400–1,600 unnecessary output tokens per turn (~75% of turn cost).

### Goals
- **Keep 100% full input context:** Continue passing all tailored roles, full Master Resume (experience, projects, skills, education, certifications), full JD, and full card conversation history.
- **Switch `suggested_experience` output to delta-only:** Instruct Gemini to return **only the modified role(s)** (each annotated with `role_index`, `role`, `company`, and its complete revised `bullets` list), omitting untouched roles.
- **Delta-safe backend merge (`_merge_suggested_experience`):** Safely patch returned delta role(s) onto `current_experience` without ever overwriting an unrelated role (fixing the latent `fallback_idx = 0` hazard when `len(raw_suggested) < len(current_experience)`).
- **Zero frontend contract changes:** The API still returns the full merged `suggested_experience` array to `CoachDraftPreview` (which already diffs against `existingExperience` and shows only changed roles).

---

## 2. Merge Resolution Order (`_merge_suggested_experience`)

```mermaid
flowchart TD
    IN["Delta role item\n{role_index, role, company, bullets}"]
    M1{"Valid role_index\n& company compatible?"}
    M2{"Exact normalized\n(company, role) match?"}
    M3{"Exact or fuzzy\ncompany match?"}
    M4{"Unique exact\nrole title match?"}
    M5{"Full-array response\nlen == len(merged)?"}
    PATCH["Patch merged[target_idx]\n(strip role_index, preserve dates)"]
    SKIP["Log warning & skip\n(never overwrite role 0)"]

    IN --> M1
    M1 -->|Yes| PATCH
    M1 -->|No| M2
    M2 -->|Yes| PATCH
    M2 -->|No| M3
    M3 -->|Yes| PATCH
    M3 -->|No| M4
    M4 -->|Yes| PATCH
    M4 -->|No| M5
    M5 -->|Yes| PATCH
    M5 -->|No| SKIP
```

---

## 3. Contract & Observability
- **Prompt input:** Each item in `Current Tailored Experience Draft` includes `"role_index": idx` (0-based).
- **Prompt output rule:** Return **only** the role(s) whose bullets changed, including their `"role_index"`, `"role"`, `"company"`, and full revised `"bullets"`. Return `null` if no experience bullets changed.
- **Telemetry & logging:** Log `[AI Engine] state=copilot_delta_merged returned_roles=%s total_roles=%s` at `info` level and `[AI Engine] state=copilot_delta_unmatched role=%r company=%r` at `warning` level when an unmatched delta item is safely skipped.

---

## 4. Verification Plan
- `tests/test_copilot_delta_merge.py`:
  1. Single-role delta matched by `role_index` updates only that role and preserves all other roles untouched (and strips `role_index`).
  2. Fuzzy company name (`"HCA Healthcare Inc."` → `"HCA Healthcare"`) matches correctly without `role_index`.
  3. Unmatched delta item in a partial array does **not** overwrite role 0.
  4. Full-array backward-compatible response still merges cleanly.
- `py_compile backend/*.py` and `tests/test_api.py`.
