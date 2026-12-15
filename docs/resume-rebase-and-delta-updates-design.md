# CLIFF Non-Destructive Resume Rebase & Base-Preserving Delta Updates Design

## 1. Goals & Non-Goals

### Goals
1. **Non-Destructive Rebase from Original PDF/DOCX (`POST /api/master-resume/rebase-from-file` & `/resume/{id}/rebase-from-file`):**
   - Allow candidates who already have newer roles/edits saved in the DB to upload their original formatted PDF/DOCX without losing newer DB additions.
   - Extract rich structural metadata from the original file: `headline`, clean clickable `links` (`SocialLink`: `{label, url}`), exact `skill_categories`, bullet conventions, and baseline experience, storing it in `UserProfile.base_snapshot`.
   - Diff the current DB state against the parsed base file, then replay newer DB roles, updated historical end dates, and new skills on top of the base structure.
2. **Base-Preserving Incremental Delta Updates (`apply_resume_update`):**
   - Separate `parse_initial_resume` from `apply_resume_update(stored_resume, update_payload)`.
   - Keep untouched base fields verbatim (name, headline, link labels, untouched bullets, education, languages).
   - Route new skills into the base resume's existing `SkillCategory` buckets (creating a new category like `AI & Data` only when ≥3 new skills do not fit existing categories), with alias canonicalization and global deduplication.
   - Detect when a newer `"Present"` role supersedes a prior `"Present"` role from the base file, preserving/normalizing the prior role's historical `end_date` (`MMM YYYY`) and deterministically transitioning its bullets to past tense (`Lead` → `Led`, `Own` → `Owned`, `Define` → `Defined`, `Partner` → `Partnered`, `Drive` → `Drove`).
3. **Exporter & React UX Upgrades:**
   - Render `headline`, clickable clean anchor labels (`LinkedIn`), bold `Category:` skill rows, and native `•` bulleted paragraphs in DOCX and Print-HTML (PDF).
   - Add **"Restore / Rebase from Original PDF"** action & modal in `MasterResumeBuilder` showing a clear diff summary and highlighting newly merged roles, skill chips, and `[X%]` metric placeholders.

### Non-Goals
- Overwriting or deleting newer DB roles when rebasing from an older PDF.
- Migrating the React JS/JSX frontend to `.ts`/`.tsx` (JSDoc `@typedef` contracts in `frontend/src/types/resume.js` remain synced with Pydantic v2).

---

## 2. Architecture Flow

```mermaid
flowchart TD
    A[User uploads original PDF/DOCX] --> B[extract_document_with_links]
    B --> C[parse_initial_resume -> base_resume]
    C --> D[Persist base_resume in UserProfile.base_snapshot]
    E[Current DB UserProfile] --> F[diff_db_against_base]
    C --> F
    F -->|Newer roles, updated end dates, new skills| G[apply_resume_update]
    G --> G1[Category-Preserving Skill Merge + Alias Dedupe]
    G --> G2[Prior Present Role -> Historical end_date + Past Tense]
    G --> G3[Normalize Dates MMM YYYY + Implied 1st-Person Verbs]
    G --> G4[lint_resume: Casing, Tense, Unquantified Senior Bullets, Education]
    G1 & G2 & G3 & G4 --> H[Persist Merged Master Resume + Return Merge Summary]
    H --> I[React Rebase Modal Diff Preview + Highlighted Preview]
    H --> J[DOCX / Print-HTML Export with Headline, Clickable Links & Categories]
```

---

## 3. Data & API Contracts

### Database (`backend/models.py`, `backend/database.py`)
- Add `UserProfile.base_snapshot: Dict[str, Any] = Field(default={}, sa_column=Column(JSON))`.
- Idempotent DDL migration in `_ensure_userprofile_columns()`:
  - PostgreSQL: `ALTER TABLE userprofile ADD COLUMN IF NOT EXISTS base_snapshot JSONB DEFAULT '{}'::jsonb;`
  - SQLite: `ALTER TABLE userprofile ADD COLUMN base_snapshot TEXT DEFAULT '{}';`
- Store `headline`, `links` (`List[SocialLink]`), `skill_categories`, and `languages` inside `UserProfile.resume_sections` JSON.

### Pydantic v2 Schemas (`backend/resume_schemas.py`)
- `SocialLink(BaseModel)`: `label: str`, `url: str` (validated `http`/`https` or `mailto:` on export).
- `BaseResumeSchema(BaseModel)`: `full_name`, `headline`, `email`, `phone`, `location`, `links: List[SocialLink]`, `summary`, `skills: List[SkillCategory]`, `experience: List[ExperienceItem]`, `education: List[EducationItem]`, `projects`, `certifications`, `languages`.
- `ResumeUpdateRequest(BaseModel)`: `added_experience`, `updated_end_dates`, `added_skills`, `headline`, `links`, `summary`.

### Endpoints (`backend/main.py`)
- `POST /api/master-resume/rebase-from-file` (and alias `POST /resume/{resume_id}/rebase-from-file`):
  - Multipart file upload (`file: UploadFile`, `.pdf`/`.docx`/`.txt`, max 10 MB).
  - Returns `{ "resume": <serialized master resume>, "merge_summary": { "restored_categories_count", "restored_headline", "restored_links_count", "preserved_roles", "transitioned_roles", "added_skills", "merged_role_keys" } }`.
- `PUT /api/master-resume` & `GET /api/master-resume`:
  - Extended with `headline`, `links`, `languages`, and `has_base_snapshot: bool`.

---

## 4. Security, Edge Cases & Observability
- **Upload validation**: Enforce allowed extensions (`.pdf`, `.docx`, `.txt`) and 10 MB size cap (`400`/`413`).
- **Hyperlink XSS/SSRF safety**: Only render clickable `http://`, `https://`, or `mailto:` links in DOCX/HTML exports; escape all labels and URLs via `html.escape`.
- **Past-tense transition safety**: Only transition bullets on roles that were `"Present"` in the base file and are superseded by a newer `"Present"` role; never mutate already-historical roles or untouched bullets.
- **Unquantified senior/leadership bullets**: `lint_resume` flags unquantified senior/leadership bullets lacking numbers and provides a helper to suggest `[X%]` / `[X]` placeholders without fabricating metrics.
- **Logging**: `logger = logging.getLogger("cliff.resume_rebase")` with `[ResumeRebase]` structured logs on parse, diff, merge, and error paths.

---

## 5. Verification Plan
1. `backend/venv/bin/python -m py_compile backend/*.py`
2. Unit & integration tests in `tests/test_resume_rebase.py` verifying:
   - Rebasing from an older PDF preserves a newer DB role (e.g. HCA Healthcare) while restoring original 6 skill categories, headline, and clean link labels (`LinkedIn`).
   - Category-preserving skill merge routes new skills into existing base categories and creates a new category only for 3+ unmatched skills; deduplicates aliases (`Go`/`Golang`, `React`/`React.js`).
   - Prior `"Present"` role (e.g., OptymEdge) keeps its updated historical `end_date` normalized to `MMM YYYY` (`"27th July, 2026"` → `"Jul 2026"`) and transitions bullets to past tense (`Lead` → `Led`, `Own` → `Owned`, `Define` → `Defined`, `Partner` → `Partnered`, `Drive` → `Drove`).
   - `lint_resume` catches `"HEalthcare"`, third-person `-s` verbs (`"Leads"`), and unquantified leadership bullets.
   - DOCX & Print-HTML export render `headline`, clickable `LinkedIn` anchor, bold `Category:` rows, and native bullets.
   - Negative validation tests (oversized/disallowed file types → `400`).
3. `cd frontend && npm run lint && npm run build`
