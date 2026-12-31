# Design Doc: Skill Reading List (Dropped & Deferred Skill Backlog in CLIFF Academy)

## 1. Problem & Goals

While tailoring resumes or reviewing keyword gaps, skills get dropped (to stay within ATS skill caps or role focus) or deferred (genuine gaps the candidate wants to learn later). Currently those dropped/deferred skills disappear with no record of why they were dropped or which jobs required them.

### Goals
- **Idempotent Skill Backlog Persistence (`SavedSkillBacklog`):** Store saved skills keyed case-insensitively by `skill_key` (normalized lowercase skill name), merging `seen_in_jobs` across multiple jobs instead of creating duplicate rows.
- **Rich Metadata:** Capture `skill`, `category`, `status` (`TO_READ` | `LEARNING` | `LEARNED`), `drop_reason`, `jd_excerpt`, `notes`, `reference_links` (validated `http(s)` URLs), and `seen_in_jobs` (`[{ job_id, title, company, url, saved_at }]`).
- **1-Click Capture Across Workflows:**
  1. **Tailored Resume (`CategorizedSkillsEditor.jsx` / `ResumeBuilderPanel.jsx`):** Optional bookmark action right beside the remove (`×`) button on any skill pill (or **"Save to Reading List"** when dropping a skill) that removes it from the tailored resume AND saves it to the Reading List with the current job's metadata and `drop_reason="Dropped from tailored resume"`.
  2. **Keywords Page (`GapOpportunitiesCard.jsx`):** Bookmark icon on Genuine Gap chips to save to the Reading List with `drop_reason="Genuine gap"` + reason snippet.
  3. **Job Detail Page (`JobDetailPage.jsx`):** Bookmark action on Skill Gap pills to save with `drop_reason="Skill gap from JD"`.
- **CLIFF Academy Reading List Tab (`SkillReadingListPanel.jsx` inside `MiniLmsAcademy.jsx`):**
  - Clean 2-tab switcher at the top of CLIFF Academy: **`Job Learning Track`** | **`Skill Reading List (N)`**.
  - Filter by status (`All`, `To Read`, `Learning`, `Learned`), search by skill/company, sort by recurrence (*"Seen in 3 jobs"*).
  - Inline status toggle, editable `notes`, add/remove `reference_links`, clickable source job pills, and 1-click **"Add to Master Resume"** (graduates the skill to `UserProfile.skills` and marks status `LEARNED`).

---

## 2. Schema & API Contracts

### 2.1 `SQLModel` (`backend/models.py`)
```python
class SavedSkillBacklog(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    skill: str
    skill_key: str = Field(unique=True, index=True)  # lowercased, trimmed
    category: str = Field(default="")
    status: str = Field(default="TO_READ")           # TO_READ | LEARNING | LEARNED
    drop_reason: str = Field(default="")
    jd_excerpt: str = Field(default="", sa_column=Column(Text))
    notes: str = Field(default="", sa_column=Column(Text))
    reference_links: List[Dict[str, str]] = Field(default=[], sa_column=Column(JSON))
    seen_in_jobs: List[Dict[str, Any]] = Field(default=[], sa_column=Column(JSON))
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
```
- Created automatically and idempotently by `SQLModel.metadata.create_all(engine)` on Neon Postgres and SQLite.

### 2.2 FastAPI Endpoints (`backend/main.py` + `backend/skill_backlog_service.py`)
All request payloads use Pydantic v2 `BaseModel` with `model_config = ConfigDict(extra="forbid")`:
- **`GET /api/skill-backlog`** (optional `?status=TO_READ|LEARNING|LEARNED`): returns all saved skills sorted by `len(seen_in_jobs)` desc, then `updated_at` desc.
- **`POST /api/skill-backlog`** (idempotent upsert by `skill_key`):
  - If `skill_key` exists: appends `source_job` to `seen_in_jobs` (deduplicated by `job_id`), updates `drop_reason`/`jd_excerpt`/`notes` if non-empty and not overwriting existing user notes, returns `action: "updated"` (or `"unchanged"`).
  - If new: creates row and returns `action: "created"`.
- **`PUT /api/skill-backlog/{item_id}`**: updates `status`, `category`, `notes`, `drop_reason`, and `reference_links` (sanitizing URLs to `http(s)` only).
- **`DELETE /api/skill-backlog/{item_id}`**: deletes the item.
- **`POST /api/skill-backlog/{item_id}/graduate`**: adds `skill` to `UserProfile.skills` + `resume_sections.skill_categories` (deduplicated), marks `status = "LEARNED"`, and rescores tracked jobs deterministically via `compute_skill_match`.

---

## 3. End-to-End Flow

```mermaid
flowchart LR
    DROP["Drop/Defer Skill\n(Tailored Resume / Keywords / Job Detail)"]
    API["POST /api/skill-backlog\n(Idempotent Upsert by skill_key + merge seen_in_jobs)"]
    DB["SavedSkillBacklog Table\n(Neon / SQLite)"]
    ACAD["CLIFF Academy -> Skill Reading List\n(Filter, Notes, Reference Links, Job Context)"]
    GRAD["POST /api/skill-backlog/:id/graduate\n(Add to Master Resume + Rescore Jobs)"]

    DROP --> API --> DB --> ACAD --> GRAD
```

---

## 4. Security, Edge Cases & Verification
- **URL sanitization:** Only `http://` and `https://` allowed in `reference_links` and `seen_in_jobs[].url` (blocks `javascript:` XSS).
- **Strict validation:** `ConfigDict(extra="forbid")` on all request models; `status` validated via `Literal["TO_READ", "LEARNING", "LEARNED"]`.
- **Idempotency:** Saving `"AWS CDK"` from Job #21 and `"aws cdk"` from Job #22 merges into **1** row with `seen_in_jobs` length 2; repeating the same job is a clean no-op.
- **Verification:** `py_compile`, dedicated `tests/test_promote_and_backlog.py` (happy path, idempotency, graduation, `404`/`422`, `javascript:` sanitization), and `cd frontend && npm run lint`.
