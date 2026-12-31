# Design Doc: Naukri Links, Company Reviews, Top Skills & Direct Apply

## 1. Problem & Goals

CLIFF currently extracts core Naukri.com fields (`title`, `company`, `location`, `raw_description`, `posted_date`, `company_size`, `company_industry`, `is_easy_apply`), but four high-value Naukri page elements are not yet captured or surfaced in `JobDetailPage`:

1. **Company links:** Naukri TopTier's `"All about us"` sidebar includes the company's actual website link (🔗 icon button) and Naukri company profile link, but `Job.company_url` is currently empty for Naukri jobs.
2. **Company reviews & rating:** Naukri displays the company's star rating (e.g. `3.8 ★`), review count (`43 Reviews`), AmbitionBox/Naukri reviews link, and legal entity name (`MED-METRIX INTERNATIONAL (INDIA) PRIVATE LIMITED`), none of which are persisted or rendered in CLIFF.
3. **Top Skills (Expertise):** Naukri highlights key required skills under **Expertise** (with starred priority skills like `★ TypeScript`, `★ Node.js`, `★ AWS`, `★ Angular`, plus `Full Stack`). Today these are only appended as plain text in `raw_description`, not stored or displayed as dedicated top-skill pills.
4. **Apply URL & Applying from CLIFF:** Naukri jobs have either an external `"Go to company site"` / `"Apply on company site"` link or a Naukri `"Quick apply"` button. Today `Job` has no `apply_url` field and `JobDetailPage` has no dedicated **Apply** / **Copy Apply Link** action.

### Goals
- Extract and persist `company_url` (preferring actual company website, falling back to Naukri company profile), `company_reviews` (rating, review count, reviews URL, legal name, website URL), `top_skills` (ordered list from Naukri Expertise/skills chips), and `apply_url` (direct external apply link when present, otherwise canonical job URL).
- Add backward-compatible, idempotent `Job` columns (`apply_url`, `top_skills`, `company_reviews`) across Neon Postgres (`ADD COLUMN IF NOT EXISTS`) and SQLite tests.
- Surface a clean **Company & Reviews** card (Naukri-style rating badge + clickable reviews & company links), a **Top Skills** pill bar (cross-highlighted against candidate matched/missing skills), and a **Direct Apply + Copy Apply Link** action in `JobDetailPage` via focused new React subcomponents (keeping `JobDetailPage.jsx` clean and subcomponents ≤ 200 lines).

### Non-Goals
- Submitting Naukri `"Quick apply"` server-side from the FastAPI backend (Naukri Quick Apply is a JS button backed by authenticated Naukri browser cookies/anti-bot checks). For Quick Apply jobs, CLIFF links directly to the Naukri job page and provides a 1-click **Copy Apply Link** action; for external company-site jobs, CLIFF links directly to the extracted external `apply_url`.
- Scraping AmbitionBox review body text server-side.

---

## 2. End-to-End Architecture

```mermaid
flowchart LR
    DOM["Naukri TopTier / Classic DOM\n(Header + Expertise + All about us + Apply CTA)"]
    SEL["extension/ats-selectors.js\n(extractNaukriDomLinks + extractNaukriTextFields)"]
    CS["extension/content-scraper.js\n(company_url, apply_url, top_skills, company_reviews)"]
    API["FastAPI POST /api/jobs\n(JobCreatePayload + Idempotency + Upsert)"]
    DB["SQLModel Job Table (Neon / SQLite)\n(apply_url, top_skills JSON, company_reviews JSON)"]
    UI["JobDetailPage.jsx\n+ CompanyReviewCard.jsx\n+ TopSkillsCard.jsx\n+ Apply CTA & Copy Link"]

    DOM --> SEL --> CS --> API --> DB --> UI
```

---

## 3. Schema & API Contracts

### 3.1 `SQLModel` (`backend/models.py`) & Migration (`backend/database.py`)
Add three backward-compatible optional fields to `Job`:
- `apply_url: Optional[str] = Field(default="")`
- `top_skills: List[str] = Field(default=[], sa_column=Column(JSON))`
- `company_reviews: Optional[Dict[str, Any]] = Field(default={}, sa_column=Column(JSON))`

Add `_ensure_job_columns()` in `backend/database.py` (invoked from `create_db_and_tables()`):
- Postgres: `ALTER TABLE job ADD COLUMN IF NOT EXISTS apply_url VARCHAR DEFAULT '';`, `top_skills JSONB DEFAULT '[]'::jsonb;`, `company_reviews JSONB DEFAULT '{}'::jsonb;`
- SQLite: `ALTER TABLE job ADD COLUMN ...` with matching defaults.
- Preserve existing `Job` cascade deletes (`JobIntelligence`, `JobLearningModule`, `TailoredResume`, `CoverLetter`).

### 3.2 FastAPI Contracts (`backend/main.py`)
- **`JobCreatePayload`**: Add optional validated fields:
  - `apply_url: Optional[str] = ""`
  - `top_skills: Optional[List[str]] = None`
  - `company_reviews: Optional[Dict[str, Any]] = None`
- **`format_job(job)`**: Include `apply_url`, `top_skills`, and `company_reviews` in the serialized response.
- **Idempotency (`_get_changed_ingest_fields`)**: Include `apply_url`, `company_url`, `top_skills`, and `company_reviews` in change detection so re-saving an existing job with newly extracted links/reviews/skills triggers an in-place update (`action: "updated"`), while identical repeats remain `action: "unchanged"`.
- **URL Safety**: Validate `apply_url`, `company_url`, and `company_reviews.reviews_url` / `website_url` to allow only `http://` or `https://` URLs (stripping `javascript:` / invalid schemes before persisting or rendering).

### 3.3 Chrome Extension Extraction (`extension/ats-selectors.js`, `extension/content-scraper.js`)
Add `extractNaukriDomLinks(doc)` helper in `extension/ats-selectors.js`:
1. **Company website & Naukri company link:**
   - Locate the `"All about us"` section (or company header) and find external `<a href>` (not `naukri.com` / `ambitionbox.com` / `facebook` / `twitter` / `instagram` / `youtube`) as `website_url`, plus Naukri company profile `<a href>` (`*naukri.com/*-jobs*` or `*/company/*`) as fallback `company_url`.
2. **Reviews (`company_reviews`):**
   - Extract `reviews_url` from `<a href>` matching `ambitionbox.com` or `reviews` (or whose text matches `/\d+\s+reviews?/i`).
   - Extract `rating` (e.g. `3.8`), `review_count` (e.g. `43 Reviews`), and `legal_name` (uppercase legal entity line under the rating in `"All about us"`).
3. **Top Skills (`top_skills`):**
   - Collect skills from the **Expertise** section / `key-skill` chips (preserving Naukri's priority order where starred skills come first), falling back to the comma-separated skills line in the header.
4. **Apply URL (`apply_url`):**
   - Search for `<a href>` buttons/links whose text matches `Go to company site` / `Apply on company site` / `Apply now` (excluding `naukri.com` login/register links). If found, capture as `apply_url`.
   - When the CTA is Naukri's `"Quick apply"` `<button>` (no external `href`), leave `apply_url` empty and set `is_easy_apply = true` so CLIFF knows to link to the Naukri job tab for 1-click Quick Apply.

### 3.4 Frontend UI (`frontend/src/components/`)
Create two focused, reusable components (≤ 150 lines each) and render them in `JobDetailPage.jsx`:
1. **`CompanyReviewCard.jsx`** (left column of `JobDetailPage`):
   - Renders when `company_reviews` (rating/reviews_url/legal_name) or `company_url` is present.
   - Displays company logo, name, legal entity subtitle, Naukri-style amber star rating badge (`★ 3.8`), clickable **`43 Reviews ↗`** link, and **`Company Site ↗`** link.
2. **`TopSkillsCard.jsx`** (left column above Skill Alignment Breakdown):
   - Renders when `job.top_skills?.length > 0`.
   - Displays Naukri's highlighted **Top Skills** as pills, color-coded if matched against the candidate's matched skills (emerald check) vs unmatched (neutral/amber) + copy button.
3. **Header Apply CTA & Copy Link (`JobDetailPage.jsx`)**:
   - Primary **`Apply on Company Site ↗`** (when `job.apply_url` is set) or **`Quick Apply on Naukri ↗`** (when `job.is_easy_apply` / fallback to `job.url`), plus a **`Copy Apply Link`** icon button with copied feedback.

---

## 4. Security & Edge Cases Checklist
- [ ] **URL scheme validation:** Reject/drop any non-`http(s)` `apply_url`, `company_url`, `reviews_url`, or `website_url` (blocks `javascript:` XSS vectors) in both backend and frontend.
- [ ] **Backward-compatible DDL:** `apply_url`, `top_skills`, and `company_reviews` all have explicit defaults and `IF NOT EXISTS` on Postgres, and `format_job` safely defaults `None` → `""` / `[]` / `{}`.
- [ ] **Idempotency:** Re-saving an existing Naukri job with newly scraped links/reviews/skills updates it in-place; repeating the same payload stays `action: "unchanged"` with zero LLM calls.
- [ ] **Component size cap:** New UI cards extracted into `CompanyReviewCard.jsx` and `TopSkillsCard.jsx` rather than bloating `JobDetailPage.jsx`.

---

## 5. Verification Plan
1. **Extension:** `node --check extension/ats-selectors.js extension/content-scraper.js` + Node DOM/text fixture test verifying `company_url`, `company_reviews`, `top_skills`, and `apply_url` extraction.
2. **Backend:** `py_compile backend/*.py` + unit/regression tests in `tests/test_naukri_scraper.py` covering:
   - Persisting and returning `apply_url`, `company_url`, `top_skills`, and `company_reviews` on `POST /api/jobs` and `GET /api/jobs/{id}`.
   - Idempotent in-place update when links/reviews/skills are added to an existing job, and `unchanged` on exact repeat.
   - Negative security test: `javascript:alert(1)` in `apply_url` / `company_url` / `reviews_url` is stripped to `""`.
3. **Frontend:** `cd frontend && npm run lint` (0 errors).
