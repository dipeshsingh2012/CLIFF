# Design Doc: Naukri.com Job Parsing (Chrome Extension + Backend Scraper)

## 1. Problem & Goals

CLIFF currently cannot parse or ingest job postings from **Naukri.com** (`https://www.naukri.com/job-listings-...`) via either the Chrome Extension or the backend URL scraper (`/api/jobs/from-url`). Auditing the pipeline reveals six gaps:

1. **Manifest injection & permission gap (`extension/manifest.json:26-60`):** `naukri.com` is absent from `host_permissions` and `content_scripts[0].matches` (`ats-selectors.js`, `cliff-dock.js`, `content-scraper.js`), so neither the floating **Save Job** dock nor the `scrape_job` message listener loads on Naukri pages.
2. **Centralized selector & noise-filter gap (`extension/ats-selectors.js:6-187,351-355`):** `ATS_SELECTORS` has no `naukri` config entry, and `"naukri"` is not excluded from `NOISE_COMPANY_RE` or the `og:site_name` filter, risking company misattribution as `"Naukri"`.
3. **Extension scraper & metadata gap (`extension/content-scraper.js:25-48,149-162`):** `canonicalizeJobUrl()` does not normalize `naukri.com` / `m.naukri.com` URLs or strip Naukri tracking query parameters (`?src=jobsearchDesk&sid=...&xp=...&px=...`), and Naukri-specific metadata (INR/LPA salary, location, experience, posted date, applicant count, key skills chips) is not extracted.
4. **Popup context detection gap (`extension/popup.js:88-126`):** `naukri.com` falls through to `"Generic Page"` instead of showing a `"Naukri Job"` badge with the job-board ingest button.
5. **Backend URL canonicalization gap (`backend/main.py:1153-1197,1354-1369`):** `_canonicalize_job_url()` does not normalize `naukri.com` URLs, and `POST /api/jobs/from-url` queries/inserts raw `target_url` instead of the canonicalized URL—allowing duplicate `Job` rows between URL paste and extension ingest.
6. **Backend scraper & SSRF hardening gap (`backend/scraper.py:39-121,173-345`):** `backend/scraper.py` does not parse Schema.org JSON-LD (`JobPosting`), does not exclude `"naukri"` / `"naukri.com"` from company/title cleaners, lacks Naukri XPath selectors and JS-shell detection (when Naukri returns an Akamai 403 or empty SPA shell), and lacks SSRF IP validation on outbound fetches.

### Goals
- **Primary path (Chrome Extension):** Enable reliable 1-click job ingestion on `*.naukri.com/job-listings-*` pages from the live rendered browser DOM via both the **Floating CLIFF Dock** and the **Extension Popup** (`"Naukri Job"` badge).
- **Rich Naukri metadata extraction:** Extract title, company, location, full description, Key Skills chips, salary (INR / LPA), experience range, posted date, applicant count, and company logo using JSON-LD first + resilient CSS-module substring selectors (`[class*="..."]`).
- **Backend URL scraper parity (`/api/jobs/from-url`):** Add JSON-LD `JobPosting` parsing, Naukri DOM XPath selectors, Naukri title/company cleaning, SSRF URL validation, and graceful Akamai/JS-shell detection that guides the user to the Chrome Extension when Naukri blocks server-side HTTP requests.
- **Cross-channel URL deduplication:** Canonicalize `naukri.com` / `m.naukri.com` / `www.naukri.com` job URLs identically in both the extension and FastAPI (`POST /api/jobs` and `POST /api/jobs/from-url`) so repeat ingests with different `?src=` / `?sid=` params update the same `Job` record.

### Non-Goals
- Scraping Naukri search result pages in bulk or bypassing Akamai/CAPTCHA/anti-bot challenges on the backend.
- Autofilling Naukri's internal profile-based 1-click apply modals (external company ATS redirects remain handled by existing Greenhouse/Lever/Workday/Ashby/Rippling autofill scripts).
- Modifying `SQLModel` tables, database schemas, or FastAPI request/response payload contracts.

---

## 2. End-to-End Architecture

```mermaid
flowchart LR
    TAB["Naukri Job Tab\nwww.naukri.com/job-listings-...?src=jobsearchDesk&sid=..."]
    SEL["extension/ats-selectors.js\n(naukri config: JSON-LD + CSS-module selectors)"]
    CS["extension/content-scraper.js\n(Save Job Dock + Naukri metadata + URL canonicalizer)"]
    POP["extension/popup.js\n('Naukri Job' pill -> #linkedin-section ingest)"]
    BG["extension/background.js\n(Localhost:8000 -> Cloud Run Fallback)"]
    API["FastAPI POST /api/jobs\n(_canonicalize_job_url + Upsert + AI Match Score)"]

    URL["Web UI Add Job from URL"]
    SCR["backend/scraper.py\n(SSRF guard + JSON-LD + Naukri XPaths + SPA shell check)"]
    API_URL["FastAPI POST /api/jobs/from-url\n(_canonicalize_job_url + Upsert + AI Match Score)"]

    TAB --> SEL --> CS
    POP -->|scrape_job| CS
    CS -->|ingest_job| BG --> API
    POP -->|POST /api/jobs| API

    URL --> API_URL --> SCR --> API_URL
```

---

## 3. Layer-by-Layer Contract & Design

### 3.1 Manifest Contract (`extension/manifest.json`)
- Add `"*://*.naukri.com/*"` to:
  - `host_permissions`
  - `content_scripts[0].matches` (`ats-selectors.js`, `cliff-dock.js`, `content-scraper.js`)
- Keep `permissions` unchanged (least-privilege MV3; no `autofill` injection on Naukri since Naukri uses 1-click profile apply or redirects to external ATS domains).

### 3.2 Centralized Selectors (`extension/ats-selectors.js`)
Add `naukri` entry to `ATS_SELECTORS`:
- `key: "naukri"`, `label: "Naukri"`, `hostPatterns: ["naukri.com"]`, `companyFromPathSegment: false`
- `titleSelectors`: `['[class*="jd-header-title"]', 'h1[class*="title"]', ".jd-header-title", "main h1", "h1"]`
- `companySelectors`: `['[class*="jd-header-comp-name"] a', '[class*="jd-header-comp-name"]', 'a[class*="comp-name"]', ".comp-name"]`
- `logoSelectors`: `['[class*="jd-header-comp-logo"] img', 'img[class*="comp-logo"]', 'img[alt*="logo" i]']`
- `descriptionSelectors`: `['[class*="JDC__dang-inner-html"]', 'section[class*="job-desc"]', '[class*="job-desc"]', ".job-desc", "main article", "main"]`
- `locationSelectors`: `['[class*="jhc__location"]', '[class*="location"] a', ".locWdth", ".location"]`
- `salarySelectors`: `['[class*="jhc__salary"]', '[class*="salary"]']`
- `experienceSelectors`: `['[class*="jhc__exp"]', '[class*="experience"]']`
- `statsSelectors`: `['[class*="jhc__job-stats"] span', '[class*="jhc__stat"]']`
- `keySkillSelectors`: `['[class*="key-skill"] a', '[class*="key-skill"] span[class*="chip"]']`
- Update `NOISE_COMPANY_RE` and `og:site_name` filter to exclude `naukri` / `naukri.com`.
- Update `parseDocumentTitle()` to strip trailing `| Naukri.com` / `- Naukri.com` noise.

### 3.3 Extension Scraper & Popup (`extension/content-scraper.js`, `extension/popup.js`)
- **`extension/content-scraper.js`**:
  - In `canonicalizeJobUrl()`, normalize `*.naukri.com` (including `m.naukri.com` and bare `naukri.com`) to `https://www.naukri.com<cleanPath>` with query string (`?src=...&sid=...`), hash, and trailing slashes stripped.
  - Extract Naukri-specific fields inside a small helper `extractNaukriFields()` (keeping functions ≤ 50 lines): location, INR/LPA salary (ignoring `"Not Disclosed"`), experience range, posted date & applicant count from job stats, and Key Skills chips (appended as a `Key Skills: ...` section to `raw_description` if not already present, boosting AI skill matching).
- **`extension/popup.js`**:
  - Detect `currentUrl.includes("naukri.com")`, set `detectionPill.innerText = "Naukri Job"`, and display `#linkedin-section` (the job-board ingest card).

### 3.4 Backend Canonicalization & Scraper (`backend/main.py`, `backend/scraper.py`)
- **`backend/main.py`**:
  - In `_canonicalize_job_url(raw_url)`: for `host == "naukri.com"` or `host.endswith(".naukri.com")`, normalize host to `www.naukri.com` (preserving `https`), strip query params, fragment, and trailing slash.
  - In `ingest_job_from_url()` (`POST /api/jobs/from-url`): canonicalize `target_url` via `_canonicalize_job_url()` before DB lookup and `Job` creation so URL-scraped and extension-ingested Naukri jobs deduplicate cleanly.
- **`backend/scraper.py`**:
  - Add `_validate_public_url(url)` SSRF guard (reject non-`http`/`https`, `localhost`, loopback `127.0.0.0/8`, `::1`, RFC1918 private networks, link-local / GCP metadata `169.254.169.254`, and enforce response byte cap ≤ 5 MB) with structured `[Scraper]` warning logs.
  - Add `_extract_json_ld_job_posting(raw_doc)` helper to parse `<script type="application/ld+json">` (`@type == "JobPosting"`, including `@graph` arrays) for title, company, location, salary, and HTML description before DOM fallback.
  - Add `"naukri"` / `"naukri.com"` to `og_site_name` and domain-fallback exclusions in `_extract_company_from_url_or_title()`, plus Naukri title-pattern parsing (`"<Title> - <Company> - <Location> | Naukri.com"`).
  - Strip `| Naukri.com` / `- Naukri.com` in `_clean_job_title()`.
  - Add Naukri XPath selectors in `fetch_and_parse_url()` (`JDC__dang-inner-html`, `job-desc`, `jd-header-title`, `jd-header-comp-name`, `jhc__location`).
  - Detect Naukri JS-only SPA shells (HTTP 200 with `< 150` chars of extracted content and no JSON-LD) or Akamai 403/429 and raise a clear `RuntimeError` directing the user to ingest via the CLIFF Chrome Extension.

---

## 4. Security, Edge Cases & Observability Checklist
- [ ] **SSRF protection:** `_validate_public_url()` blocks `http://127.0.0.1`, `http://localhost`, `http://169.254.169.254`, RFC1918 private IPs, and non-HTTP schemes before `httpx` requests.
- [ ] **MV3 least privilege:** Only `*://*.naukri.com/*` added to `host_permissions` and `content_scripts[0]`; zero new browser `permissions`; zero `innerHTML` injection of scraped text.
- [ ] **Deduplication invariant:** `https://www.naukri.com/job-listings-sde-acme-123?src=jobsearchDesk&sid=99` and `https://m.naukri.com/job-listings-sde-acme-123/` canonicalize to `https://www.naukri.com/job-listings-sde-acme-123` across extension, `POST /api/jobs`, and `POST /api/jobs/from-url`.
- [ ] **Anti-bot / SPA resilience:** Never silently save empty/garbage JS-shell text as a job; log `[Scraper] state=spa_shell_or_blocked url=%s` at `warning` level and return a clear `422` message instructing the user to use the Chrome Extension.
- [ ] **Structured logging:** Use `logger.info` / `logger.warning` with `%s` formatting and `[Scraper]` / `[Jobs Ingest]` tags.

---

## 5. Verification Plan
1. **Extension validation:**
   - `python -m json.tool extension/manifest.json > /dev/null`
   - `node --check extension/ats-selectors.js extension/content-scraper.js extension/popup.js`
2. **Backend unit & regression tests (`tests/test_api.py` or dedicated `tests/test_naukri_scraper.py`):**
   - **Happy path:**
     - `POST /api/jobs` with Naukri payload + `?src=jobsearchDesk&sid=123` and `m.naukri.com` variant deduplicates to one `Job` row with canonical URL `https://www.naukri.com/job-listings-...`.
     - `fetch_and_parse_url()` parses mocked Naukri HTML containing JSON-LD `JobPosting` (extracting title, company, location, markdown description) and mocked Naukri DOM HTML (CSS-module classes `styles_jd-header-title__abc`, `styles_jd-header-comp-name__xyz`, `styles_JDC__dang-inner-html__123`).
     - `_extract_company_from_url_or_title()` and `_clean_job_title()` never return `"Naukri"` as company and strip `| Naukri.com` from titles.
   - **Edge / boundary cases:**
     - Naukri HTTP 200 empty SPA shell (`<div id="root"></div>`) raises actionable `RuntimeError` pointing to the Chrome Extension instead of saving empty text.
     - Naukri HTTP 403 (Akamai block) raises actionable `RuntimeError`.
   - **Negative security tests:**
     - SSRF rejection for `http://127.0.0.1:8000/secret`, `http://169.254.169.254/latest/meta-data/`, `http://10.0.0.1/admin`, and `file:///etc/passwd`.
3. **Suite checks:**
   - `/home/dipes/projects/CLIFF/backend/venv/bin/python -m py_compile backend/*.py`
   - `PYTHONPATH=backend:. /home/dipes/projects/CLIFF/backend/venv/bin/pytest tests/ -q`
4. **Manual extension smoke test:** Reload CLIFF in `chrome://extensions`, open any `naukri.com/job-listings-*` posting, confirm the floating **Save Job** dock and popup **"Naukri Job"** pill appear, and verify ingested title, company, location, salary, and skills in the dashboard.
