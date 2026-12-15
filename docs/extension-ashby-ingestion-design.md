# Design Doc: Chrome Extension Ashby (`jobs.ashbyhq.com`) & ATS Job Ingestion

## 1. Problem & Goals

Currently, attempting to import an Ashby posting such as `https://jobs.ashbyhq.com/The%20Agency%20Fund/278d859d-7b09-4d11-8fae-6fef45ab2b01` via the CLIFF Chrome Extension fails for four reasons:
1. **`manifest.json` injection gap:** `content-scraper.js` is only matched on `*://*.linkedin.com/*`, even though `host_permissions` already grants `*://*.ashbyhq.com/*`.
2. **Popup UI gap:** On `ashbyhq.com` (and other ATS pages), `popup.js` displays `#ats-section` which only exposes **Autofill Form Fields** — there is no **Ingest Job to CLIFF** button or preview card.
3. **Scraper gap:** `content-scraper.js` has LinkedIn-only DOM selectors, hardcodes `source: "LinkedIn"`, does not parse Ashby metadata/DOM or strip `/application` from Ashby URLs, and uses `innerHTML` for floating badge status updates.
4. **Local-first API mismatch in `background.js`:** `background.js` hardcodes `API_BASE` to Cloud Run instead of resolving localhost-first (`http://localhost:8000/api`) with Cloud Run fallback like `popup.js`.

### Goals
- Support 1-click ingestion of **Ashby** (`jobs.ashbyhq.com/<org>/<job-id>` and `/application` sub-routes) via both the **Extension Popup** and the **Floating "Save to CLIFF" Badge**.
- Also unlock extension ingestion on other already-permitted ATS hosts (`greenhouse.io`, `lever.co`, `myworkdayjobs.com`, `myworkday.com`) using Schema.org `JobPosting` JSON-LD + semantic DOM fallbacks.
- Canonicalize Ashby URLs (strip `/application`, trailing slashes, and tracking query params) so ingesting from Overview or Application tabs deduplicates cleanly to the same `Job.url`.
- Ensure MV3 safety: least-privilege manifest (zero new `host_permissions`), safe DOM construction (`textContent` / `createElement`, never `innerHTML` with scraped/error text), and stateless `background.js` with localhost-first backend resolution.

### Non-Goals
- Modifying `content-autofill.js` form-filling heuristics (already injected on `*://*.ashbyhq.com/*`).
- Server-side headless browser scraping of Ashby.

---

## 2. End-to-End Flow

```mermaid
flowchart LR
    TAB["Ashby Tab\njobs.ashbyhq.com/The%20Agency%20Fund/<uuid>[/application]"]
    CS["extension/content-scraper.js\n(Ashby Extractor + JSON-LD + Safe Floating Badge)"]
    POP["extension/popup.html + popup.js\n(#ats-section: Ingest Job + Autofill)"]
    BG["extension/background.js\n(Localhost:8000 -> Cloud Run Fallback)"]
    API["FastAPI POST /api/jobs\n(URL Normalization + Upsert + AI Match Score)"]

    TAB --> CS
    POP -->|chrome.tabs.sendMessage scrape_job| CS
    CS -->|chrome.runtime.sendMessage ingest_job| BG
    POP -->|fetch API_BASE/jobs| API
    BG -->|fetch resolved API_BASE/jobs| API
```

---

## 3. Extraction & Contract Details

### 3.1 Ashby-Specific Extraction (`extension/content-scraper.js`)
When `window.location.hostname.endsWith("ashbyhq.com")`:
1. **Canonical URL:** Strip query/hash and trailing `/application` segment so `https://jobs.ashbyhq.com/The%20Agency%20Fund/278d859d-7b09-4d11-8fae-6fef45ab2b01/application?utm_source=...` normalizes to `https://jobs.ashbyhq.com/The%20Agency%20Fund/278d859d-7b09-4d11-8fae-6fef45ab2b01`.
2. **Source:** `"Ashby"` (and `"Greenhouse"`, `"Lever"`, `"Workday"`, `"LinkedIn"`, or `"Web"` dynamically by host).
3. **Structured Metadata Priority:**
   - **Layer 1 — Schema.org `JobPosting` JSON-LD** (`script[type="application/ld+json"]`): title, `hiringOrganization.name`, `jobLocation`, `employmentType`, `datePosted`, `baseSalary`, `description` (converted safely to plain text via `DOMParser` / `textContent`, never `innerHTML`).
   - **Layer 2 — Ashby DOM selectors:**
     - Title: `h1.ashby-job-posting-heading`, `h1[class*="job-posting-heading"]`, `main h1`, `h1`.
     - Company: Organization logo `alt`, `og:site_name`, or decoded first URL path segment (`decodeURIComponent("The%20Agency%20Fund")` → `"The Agency Fund"`).
     - Metadata sidebar (`.ashby-job-posting-left-pane` / `[class*="job-posting-left-pane"]`): parse labeled blocks for **Location**, **Employment Type**, **Location Type / Workplace Type** (`Remote`/`Hybrid`/`On-site`), **Department**, and **Compensation**.
     - Description: `.ashby-job-posting-brief-description`, `[class*="job-posting-description"]`, `[role="tabpanel"]`, or `main` text (excluding the application form container if on `/application` tab — if the user is on `/application`, also fall back to JSON-LD `description` so the full JD is captured even when the Overview tab isn't rendered!).
4. **Safe Floating Badge DOM:**
   - Replace `badge.innerHTML = ...` with `document.createElement` + `textContent` so scraped strings or error messages can never trigger XSS.
   - Position badge cleanly (`bottom: 24px; right: 24px`) without colliding with `content-autofill.js` controls.

### 3.2 Manifest & Popup Updates
- **`extension/manifest.json`**: Add existing ATS hosts (`*://*.ashbyhq.com/*`, `*://*.greenhouse.io/*`, `*://*.lever.co/*`, `*://*.myworkdayjobs.com/*`, `*://*.myworkday.com/*`) to the `content-scraper.js` `matches` array. **Zero new permissions or `host_permissions` required** (all are already declared).
- **`extension/popup.html` & `extension/popup.js`**:
  - Add an **⚡ Ingest Job to CLIFF** button (`#btn-scrape-ats`) inside `#ats-section` above **⚡ Autofill Form Fields**, and move `#job-preview` outside `#linkedin-section` so it renders after ingesting from any section (LinkedIn, ATS, or Generic).
  - Show a provider-specific detection pill (e.g., `"Ashby Job"`, `"Greenhouse ATS"`, `"Lever ATS"`, `"Workday ATS"`).
- **`extension/background.js`**:
  - Add `resolveApiBase()` helper that probes `http://localhost:8000/api/health` (short timeout) and falls back to Cloud Run, keeping `background.js` stateless and aligned with `popup.js`.
- **Backend (`backend/main.py`)**:
  - Normalize incoming `JobCreatePayload.url` to strip trailing `/application` and query params on `jobs.ashbyhq.com` URLs so both Overview and Application tabs deduplicate to one `Job` row.

---

## 4. Security & MV3 Checklist
- [x] **Least-privilege manifest:** Zero new `permissions` or `host_permissions`.
- [x] **No `eval` / inline scripts:** All logic in external JS modules.
- [x] **XSS-safe DOM construction:** Convert `content-scraper.js` badge rendering to `createElement`/`textContent`; parse JSON-LD HTML descriptions with `DOMParser` (`text/html`) and extract `.body.textContent`.
- [x] **Stateless service worker:** `background.js` resolves API base per request/alarm without relying on long-lived in-memory state.

---

## 5. Verification Plan
- Validate `extension/manifest.json` JSON syntax and JS syntax (`node --check extension/*.js`).
- Add backend unit test in `tests/test_api.py` verifying Ashby URL ingestion + `/application` URL deduplication & upsert (`source="Ashby"`).
- Run `python -m py_compile` and `python -m unittest tests/test_resume_builder.py tests/test_api.py -v`.
- Manual reload instructions for `chrome://extensions` → Reload CLIFF → visit `https://jobs.ashbyhq.com/The%20Agency%20Fund/278d859d-7b09-4d11-8fae-6fef45ab2b01` → click **⚡ Ingest Job to CLIFF** in popup or floating badge.
