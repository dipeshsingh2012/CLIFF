# CLIFF Resume Pipeline End-to-End Refactor Design

## 1. Goals & Non-Goals

### Goals
- **Eliminate common LLM resume defects** across both the Job-Tailored Resume Builder (`TailoredResume`) and Standalone Master Resume Builder (`UserProfile`):
  - Unorganized flat keyword dumps -> Categorized skills (`SkillCategory[]`, 4–5 categories, ≤40 total skills).
  - Duplicate skill synonyms -> Deterministic canonicalization & case-insensitive global deduplication (`resume_normalizer.py`).
  - Inconsistent date formats -> Strict `MMM YYYY` / `Present` standardization (`Jul 2026`, `Present`) with `is_current` boolean.
  - Unquantified leadership bullets -> Prompt enforcement of **Action + Context + Quantified Impact** with explicit bracketed metric placeholders (`[X%]`, `[X ms]`, `[$X]`) surfaced in `BulletItem.missing_metrics`.
  - Bloated early-career sections -> Recency-based bullet budgeting (≤5 yrs / current: 4–6 bullets; 5–8 yrs ago: 2–3 bullets; >8 yrs ago: 1–2 bullets).
  - Casing typos, verb-tense mismatches, and incomplete Education -> Deterministic pre-export linter (`lint_resume`).
- **Enforce Pydantic v2 structured outputs** via native `google-genai` `response_schema` while preserving offline/keyless deterministic heuristic fallbacks.
- **Keep single-column ATS-safe DOCX & Print-HTML (PDF) exports** with clean `Category: skill1, skill2, skill3` rows.
- **Upgrade React UI** with categorized skill editing, one-click inline metric placeholder replacement in previews, and non-blocking linter warnings.

### Non-Goals
- Migrating the existing Vite React JS/JSX frontend to TypeScript compilation (the repo uses React 19 + Vite 8 + JSX + `oxlint`; we will provide JSDoc `@typedef` contracts in `frontend/src/types/resume.js` for full editor type-checking without breaking Vite/oxlint).
- Adding heavy external Python dependencies like `python-dateutil` or `instructor` (`pydantic` 2.14.1 and `google-genai` 2.31.0 are already installed and natively support `response_schema`; date normalization uses Python stdlib `datetime` + `re`).

---

## 2. Layer Boundaries & Reuse

| Layer | File(s) | Responsibility |
|---|---|---|
| **Schemas** | `backend/resume_schemas.py` *(new)* | Pydantic v2 models: `SkillCategory`, `BulletItem`, `ExperienceItem`, `EducationItem`, `LintWarning`, `ResumeSchema`. |
| **Normalization & Linting** | `backend/resume_normalizer.py` *(new)* | Canonical skill alias map & global deduplication, `MMM YYYY` date parser, recency bullet budgeting, placeholder extraction, `lint_resume`, and `normalize_tailored_resume` / `normalize_master_resume`. |
| **AI Gateway & Prompts** | `backend/ai_engine.py` | Extend `_call_llm_json(..., response_schema=...)` for native Gemini structured outputs; update prompts for Action+Context+Impact, metric placeholders, recency caps, and categorized skills; preserve offline heuristics. |
| **Domain Services & Exporters** | `backend/resume_builder.py`, `backend/master_resume.py` | Persist & serialize `skill_categories`, `bullet_items`, `is_current`, `lint_warnings`; render categorized skill rows (`Category: skill1, skill2`) in single-column DOCX & Print-HTML. |
| **Persistence** | `backend/models.py`, `backend/database.py` | Add `TailoredResume.skill_categories` (JSON, default `[]`) with idempotent `_ensure_tailored_resume_columns()` DDL migration (Postgres `JSONB` + SQLite `TEXT`). Store Master Resume `skill_categories` inside existing `UserProfile.resume_sections` JSON. |
| **API Routes** | `backend/main.py` | Keep routes thin; accept optional `skill_categories` and `is_current` on `PUT /api/resumes/{id}` and `PUT /api/master-resume` (backward-compatible with flat `skills` / `highlighted_skills`). |
| **Frontend Types & Components** | `frontend/src/types/resume.js` *(new)*, `CategorizedSkillsEditor.jsx` *(new)*, `MetricHighlightText.jsx` *(new)*, `ResumeLintBanner.jsx` *(new)*, `MasterResumeBuilder.jsx`, `MasterCredentialsSection.jsx`, `MasterResumePreview.jsx`, `ResumeBuilderPanel.jsx`, `ResumeExperienceEditor.jsx`, `ResumeAtsSidebar.jsx` | Sync client data shapes, categorized skills editing (add/edit/delete/reorder chips & categories), one-click amber metric placeholder replacement, and non-blocking lint warnings. |

---

## 3. Architecture Flow

```mermaid
flowchart TD
    A[User Profile + JD] --> B[ai_engine.tailor_resume]
    B -->|response_schema=ResumeSchema| C[Vertex AI Gemini / Heuristic Fallback]
    C --> D[resume_normalizer.normalize_tailored_resume]
    D --> D1[Canonicalize & Dedupe SkillCategories]
    D --> D2[Standardize Dates to MMM YYYY + is_current]
    D --> D3[Enforce Recency Bullet Budget]
    D --> D4[Extract BulletItem.missing_metrics]
    D1 & D2 & D3 & D4 --> E[resume_normalizer.lint_resume]
    E --> F[Persist TailoredResume / UserProfile]
    F --> G[React Editor & Preview]
    G -->|Inline Metric Click / Skill Category Edit| F
    F --> H[Single-Column DOCX & Print-HTML Export]
```

---

## 4. API & Data Contracts

### Pydantic v2 Output Schema (`backend/resume_schemas.py`)
```python
class SkillCategory(BaseModel):
    category: str
    items: List[str]

class BulletItem(BaseModel):
    text: str
    missing_metrics: List[str] = Field(default_factory=list)

class ExperienceItem(BaseModel):
    role: str
    company: str = ""
    location: str = ""
    start_date: str = ""
    end_date: str = ""
    is_current: bool = False
    period: str = ""
    bullets: List[BulletItem] = Field(default_factory=list)
    original_bullets: List[str] = Field(default_factory=list)
    skills_used: List[str] = Field(default_factory=list)

class ResumeSchema(BaseModel):
    tailored_summary: str
    skills: List[SkillCategory]
    experience: List[ExperienceItem]
    match_strategy_notes: str = ""
```

### Backward-Compatible API Extensions
- **`TailoredResume` response** (`POST /api/ai/tailor-resume`, `GET /api/jobs/{job_id}/tailored-resume`, `PUT /api/resumes/{resume_id}`):
  - Keeps existing keys (`tailored_summary`, `tailored_experience`, `highlighted_skills`, `matched_keywords`, `missing_keywords`, `tailored_match_score`, `version`, etc.).
  - Adds `skill_categories: List[SkillCategory]` and `lint_warnings: List[LintWarning]`.
  - Each item in `tailored_experience` preserves `bullets: List[str]` and `original_bullets: List[str]`, and adds `start_date`, `end_date`, `is_current: bool`, and `bullet_items: List[BulletItem]`.
- **`MasterResume` response** (`GET /api/master-resume`, `PUT /api/master-resume`):
  - Keeps existing keys (`skills`, `experience_blocks`, `education`, `health`, `master_resume_text`, etc.).
  - Adds `skill_categories: List[SkillCategory]` and `lint_warnings: List[LintWarning]`.
  - Each item in `experience_blocks` preserves `bullets: List[str]` and adds `is_current: bool` and `bullet_items: List[BulletItem]`, with normalized `MMM YYYY` dates.
- **Request payloads** (`TailoredResumeUpdatePayload`, `MasterResumeUpdatePayload`):
  - Retain `model_config = ConfigDict(extra="forbid")`.
  - Add optional `skill_categories: Optional[List[SkillCategoryPayload]] = None`. When `skill_categories` is supplied, `skills` / `highlighted_skills` is deterministically flattened & canonicalized from it; when only flat `skills` / `highlighted_skills` is supplied, `skill_categories` is deterministically grouped from it.

---

## 5. Edge Cases, Security & Regression Matrix

| Area | Edge Case / Risk | Mitigation |
|---|---|---|
| **DB Migration** | Existing Neon Postgres or SQLite DB lacks `tailoredresume.skill_categories` | Idempotent `_ensure_tailored_resume_columns()` using `ADD COLUMN IF NOT EXISTS` (Postgres `JSONB DEFAULT '[]'::jsonb`, SQLite `TEXT DEFAULT '[]'`). |
| **Skill Deduplication** | Synonyms across categories (`"React.js"` in Frontend, `"React"` in Frameworks; `"Go Services"` and `"Golang"`) | Canonical alias map + global case-insensitive seen set across all categories; cap at 5 categories and 40 total skills. |
| **Date Normalization** | Verbose dates (`"27th July, 2026"`, `"September 2021"`, `"2022-03"`, `"current"`) vs year-only (`"2019"`) | Parse full/month dates to `"MMM YYYY"`, `"current"/"now"/"present"` -> `"Present"`, preserve year-only `"2019"` without fabricating a month. |
| **Casing Linter** | False positives on tech acronyms (`FastAPI`, `PostgreSQL`, `GraphQL`, `APIs`, `LLMs`, `PyTorch`, `iOS`) | Allowlist standard tech casing + flag true typos like `"HEalthcare"` (`[A-Z]{2,}[a-z]{3,}`) and anomalous mid-word caps (`[a-z][A-Z]{2,}`). |
| **Verb Tense Linter** | Current role using past tense (`"Led"`) or third-person (`"Leads"`); past role using present tense (`"Lead"`) | Check `is_current` against curated present/past/third-person verb sets; emit non-blocking `LintWarning`. |
| **XSS in Exports** | User/LLM injects `<script>` in skill category name or bullet | Escape all strings via `html.escape` in Print-HTML; `python-docx` writes plain text runs. |
| **Offline Mode** | No Vertex AI / Gemini credentials in CI/local tests | Heuristic fallback produces valid `ResumeSchema`-compatible dicts and passes through `resume_normalizer`. |

---

## 6. Observability (`[FeatureTag]` Logging)
- Use `logger = logging.getLogger("cliff.resume_normalizer")` with `[ResumeNormalizer]` tag:
  - `info`: normalization summary (`categories=%s skills=%s roles=%s warnings=%s`).
  - `warning`: date parse fallback, schema validation fallback, or recency bullet trimming.

---

## 7. Verification Plan
1. `backend/venv/bin/python -m py_compile backend/*.py`
2. `PYTHONPATH=backend:. backend/venv/bin/pytest tests/ -q` (including new `tests/test_resume_normalizer.py` covering alias dedupe, `MMM YYYY` date normalization, tense/casing/education linting, recency bullet caps, structured schema validation, and DOCX/HTML categorized skill rendering, plus existing `test_master_resume.py`, `test_resume_builder.py`, and `test_api.py`).
3. `cd frontend && npm run lint && npm run build`
