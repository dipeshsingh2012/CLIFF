# Design Doc: Chrome Extension & Backend Rippling ATS (`ats.rippling.com`) Job Ingestion

## 1. Problem & Goals

Attempting to ingest a Rippling ATS posting such as `https://ats.rippling.com/forbes-advisor/jobs/6fc866b2-6fe1-4add-b45a-baef0ea1dba2?src=LinkedIn` via the CLIFF Chrome Extension currently fails across four layers:

1. **Manifest injection & permission gap (`extension/manifest.json:26-65`):** `ats.rippling.com` is absent from `host_permissions` and both `content_scripts` match arrays (`content-scraper.js` and `content-autofill.js`). Neither the floating CLIFF dock ("Save Job") nor the `scrape_job` / `autofill_form` message listeners are injected on Rippling job pages.
2. **Centralized selector & metadata gap (`extension/ats-selectors.js:6-108,186`):** `ATS_SELECTORS` has no `rippling` config entry, and `og:site_name` filtering does not exclude `"rippling"`, risking misattribution of the company name as `"Rippling"` instead of the hiring company (`"Forbes Advisor"`).
3. **Popup context detection gap (`extension/popup.js:94-117`):** `ats.rippling.com` is not recognized in the ATS branch, so the popup falls through to `"Generic Page"` instead of showing the ATS ingest & autofill controls with a `"Rippling Job"` badge.
4. **URL canonicalization & backend scraper gap (`extension/content-scraper.js:25-45`, `extension/content-autofill.js:214-223`, `backend/main.py:1317-1328`, `backend/scraper.py:40-68`):** Tracking query strings (`?src=LinkedIn`) and apply sub-routes (`/apply`, `/application`) are not stripped for `ats.rippling.com` on the backend, so repeat ingests with different tracking params or from the apply route would create duplicate `Job` rows. Additionally, `backend/scraper.py` does not extract the company name from Rippling's first path segment (`forbes-advisor` → `Forbes Advisor`).

### Goals
- Enable 1-click job ingestion from `https://ats.rippling.com/<company-slug>/jobs/<uuid>` (and `/apply` / `/application` sub-routes) via both the **Floating CLIFF Dock** and the **Extension Popup**.
- Enable **Autofill** and **AI Question Drafting** on `ats.rippling.com` application forms using cached JD context.
- Canonicalize `ats.rippling.com` URLs in both the extension and FastAPI (`POST /api/jobs`) by stripping query params (`?src=LinkedIn`), fragments, trailing slashes, and trailing `/apply` or `/application` segments so ingests deduplicate cleanly.
- Maintain parity in `backend/scraper.py` so `/api/jobs/from-url` also resolves company names from Rippling URLs.
- Follow MV3 least-privilege security: scope new permissions strictly to `*://ats.rippling.com/*` (not `*://*.rippling.com/*`, avoiding Rippling's HR/payroll admin app).

### Non-Goals
- Scraping or syncing Rippling's authenticated HR/payroll portals (`app.rippling.com`).
- Modifying `SQLModel` tables, database schemas, or FastAPI request/response payload schemas.

---

## 2. End-to-End Flow

```mermaid
flowchart LR
    TAB["Rippling ATS Tab\nats.rippling.com/forbes-advisor/jobs/<uuid>?src=LinkedIn"]
    SEL["extension/ats-selectors.js\n(rippling config: JSON-LD + DOM + slug)"]
    CS["extension/content-scraper.js\n(Save Job Dock + scrape_job + JD Cache)"]
    AF["extension/content-autofill.js\n(Autofill + AI Draft using cached JD)"]
    POP["extension/popup.js\n('Rippling Job' pill -> #ats-section)"]
    BG["extension/background.js\n(Localhost:8000 -> Cloud Run Fallback)"]
    API["FastAPI POST /api/jobs\n(_canonicalize_job_url + Upsert + Match Score)"]

    TAB --> SEL
    SEL --> CS
    SEL --> AF
    POP -->|scrape_job| CS
    CS -->|ingest_job| BG
    POP -->|POST /api/jobs| API
    BG -->|POST /api/jobs| API
```

---

## 3. Contract & Implementation Details

### 3.1 Manifest Contract (`extension/manifest.json`)
Add `"*://ats.rippling.com/*"` to:
- `host_permissions`
- `content_scripts[0].matches` (`ats-selectors.js`, `cliff-dock.js`, `content-scraper.js`)
- `content_scripts[1].matches` (`ats-selectors.js`, `cliff-dock.js`, `content-autofill.js`)

No new `permissions` entries and no broad `*.rippling.com` wildcard.

### 3.2 Centralized ATS Selectors (`extension/ats-selectors.js`)
Add `rippling` to `ATS_SELECTORS`:
- `key: "rippling"`, `label: "Rippling"`, `hostPatterns: ["ats.rippling.com"]`, `companyFromPathSegment: true`
- `titleSelectors`: `['[data-testid*="job-title"]', '[class*="JobTitle"]', '[class*="job-title"]', "main h1", "h1"]`
- `logoSelectors`: `['img[alt*="logo" i]', "header img[alt]", "nav img[alt]"]`
- `descriptionSelectors`: `['[data-testid*="job-description"]', '[data-testid*="description"]', '[class*="JobDescription"]', '[class*="job-description"]', "main article", "main"]`
- `fieldContainerSelectors`: `['[data-testid*="field"]', '[class*="FormField"]', "fieldset", ".field", ".form-group"]`
- Exclude `rippling` from `og:site_name` fallback (`!/ashby|greenhouse|lever|workday|linkedin|rippling/i.test(ogSite)`).
- Format all-lowercase path slugs (e.g. `forbes-advisor` → `"Forbes Advisor"`) while preserving mixed-case slugs (e.g. `The%20Agency%20Fund` → `"The Agency Fund"`).

### 3.3 Extension Scraper, Autofill & Popup
- **`extension/content-scraper.js`**:
  - In `canonicalizeJobUrl()`, strip trailing `/apply` or `/application` (along with query/hash/trailing slash) for `ats.rippling.com`.
  - In JSON-LD `JobPosting` parsing, handle `data.jobLocation` as either a single object or an array of `Place` objects, including `addressRegion` when available.
- **`extension/content-autofill.js`**:
  - In `canonicalizeCurrentUrl()`, strip trailing `/apply` or `/application` so JD cache keys match across detail and apply views.
  - In `extractMaxChars()`, use centralized `platform.fieldContainerSelectors` instead of hardcoded Ashby selectors.
- **`extension/popup.js`**:
  - Recognize `ats.rippling.com` in the ATS branch and display `"Rippling Job"` in `#detection-pill`.

### 3.4 Backend Canonicalization & Scraper Parity
- **`backend/main.py` (`_canonicalize_job_url`)**:
  - For `host == "ats.rippling.com"`, strip trailing `/apply` or `/application`, trailing slash, query string, and fragment so `https://ats.rippling.com/forbes-advisor/jobs/6fc866b2-6fe1-4add-b45a-baef0ea1dba2?src=LinkedIn` and `.../apply?src=LinkedIn` both canonicalize to `https://ats.rippling.com/forbes-advisor/jobs/6fc866b2-6fe1-4add-b45a-baef0ea1dba2`.
  - Preserve structured `[Jobs Ingest]` logging.
- **`backend/scraper.py` (`_extract_company_from_url_or_title`)**:
  - Add `"rippling"` to the `og_site_name` exclusion list.
  - Extract company name from the first path segment for `ats.rippling.com` URLs (`forbes-advisor` → `"Forbes Advisor"`).

---

## 4. Edge Cases & Security Checklist
- [x] **Least-privilege MV3 manifest:** Scoped strictly to `*://ats.rippling.com/*`; zero new browser `permissions`.
- [x] **No `eval` / inline scripts / `innerHTML`:** Reuses existing `DOMParser` + `textContent` and `cliff-dock.js` safe DOM rendering.
- [x] **SSRF & Scraper safety:** `backend/scraper.py` URL validation and SSRF blocking remain untouched and enforced.
- [x] **Deduplication invariant:** Query params (`?src=LinkedIn`, `?utm_*`) and `/apply` or `/application` sub-routes canonicalize identically in extension and backend.
- [x] **JSON-LD array `jobLocation`:** Handles both object and array `jobLocation` schemas without throwing.

---

## 5. Verification Plan
1. **Extension syntax & JSON validation:**
   - `python -m json.tool extension/manifest.json > /dev/null`
   - `node --check extension/ats-selectors.js extension/content-scraper.js extension/content-autofill.js extension/popup.js`
2. **Backend unit & regression tests (`tests/test_api.py`):**
   - Add `test_rippling_job_ingestion_and_url_dedup` verifying `POST /api/jobs` with `?src=LinkedIn`, `/apply?src=LinkedIn`, and `source="Rippling"` deduplicates to one `Job` row with canonical URL.
   - Add unit test verifying `_extract_company_from_url_or_title` extracts `"Forbes Advisor"` from `https://ats.rippling.com/forbes-advisor/jobs/6fc866b2-6fe1-4add-b45a-baef0ea1dba2?src=LinkedIn` even when `og:site_name="Rippling"`.
3. **Suite checks:**
   - `/home/dipes/projects/CLIFF/backend/venv/bin/python -m py_compile backend/*.py`
   - `PYTHONPATH=backend:. /home/dipes/projects/CLIFF/backend/venv/bin/pytest tests/ -q`
4. **Manual extension reload:** Reload CLIFF in `chrome://extensions`, open the Rippling URL, verify the floating **Save Job** dock and popup **"Rippling Job"** badge appear, and click **Save Job** / **Ingest Job to CLIFF**.
