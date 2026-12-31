# Design Doc: Natural-Language Multi-Site AI Job Discovery (Extension Popup + Backend)

## 1. Goals & Non-Goals

### Goals
- Let a user type a natural-language job search request directly in the CLIFF Chrome Extension popup (e.g., *"Find remote/hybrid data analyst or operations jobs in healthcare/pharma in Bengaluru, 2–5 yrs exp, posted this week"*).
- Use CLIFF's Vertex AI Gemini backend (`backend/ai_engine.py`) + optional user `UserProfile` context to translate natural language into **site-specific structured search plans** (avoiding naive keyword traps such as typing `"healthcare"` into Naukri's keyword box instead of filtering by Industry/Department).
- Support **multiple job boards** via a modular adapter registry (`Naukri`, `LinkedIn`, `Indeed`, `Foundit`, `Wellfound`, `Instahyre`) with clean extensibility for future boards.
- Automatically navigate to the planned search URL **and** apply on-page left-rail/panel DOM filters (e.g., Naukri Industry/Department checkboxes) where URL parameters alone are insufficient.
- Extract discovered job cards from the live results page, rank them against the user's prompt and CLIFF profile (marking already-tracked URLs), and support **multi-select batch ingest** into CLIFF (`POST /api/jobs`) with progress persisted across MV3 popup close/reopen.

### Non-Goals
- Automatic job submission / auto-applying or interacting with recruiter screening chatbots (out of scope for v1).
- Server-side scraping of authenticated/bot-protected search result pages (Naukri/LinkedIn search happens strictly in the user's browser tab via the extension).
- Adding new SQLModel database tables or migrations (reuses existing `Job`, `JobIntelligence`, and `UserProfile`).

---

## 2. Architecture & Layer Boundaries

```mermaid
flowchart TD
    U[User in Extension Popup] -->|"Natural language query + site chips"| P[extension/popup.js]
    P -->|"chrome.runtime.sendMessage: plan_job_search"| BG[extension/background.js]
    BG -->|"POST /api/ai/plan-job-search"| API[backend/main.py]
    API -->|"Thin route + DI"| PLAN[backend/job_search_planner.py]
    PLAN -->|"_call_llm_json (Vertex AI Gemini)"| AI[backend/ai_engine.py]
    PLAN -->|"Site URL + DOM filter plan"| BG

    BG -->|"Open/update tab to site search_url"| TAB[Job Board Tab]
    TAB -->|"DOM idle: apply_search_filters + extract_search_results"| CS[extension/content-search.js + job-search-adapters.js]
    CS -->|"Extracted job cards"| BG
    BG -->|"POST /api/ai/rank-discovered-jobs"| API
    API -->|"Ranked cards + already_tracked flags"| BG
    BG -->|"Persist in chrome.storage.local"| STORE[(chrome.storage.local)]
    STORE -->|"Render selectable results"| P

    U -->|"Checkboxes + Ingest Selected (N)"| P
    P -->|"batch_ingest_jobs"| BG
    BG -->|"Sequential worker tab -> scrape_job -> POST /api/jobs"| API
```

### Layer Responsibilities
- **`backend/job_search_planner.py` (New domain module):**
  - Site taxonomy definitions & deterministic URL builders for `naukri`, `linkedin`, `indeed`, `foundit`, `wellfound`, `instahyre`.
  - Strict Pydantic v2 request/response schemas (`ConfigDict(extra="forbid")`).
  - LLM prompt construction & response validation for:
    1. `plan_job_search(...)` — NL query + optional profile + optional live filter labels → per-site `SiteSearchPlan`.
    2. `rank_discovered_jobs(...)` — NL query + optional profile + up to 25 job cards → relevance scores, concise fit reasons, and `recommended` flags.
  - Zero DB coupling inside LLM helper functions; `main.py` loads `UserProfile` and existing canonical `Job.url` set and passes plain data in.
- **`backend/main.py` (Thin routes only):**
  - `POST /api/ai/plan-job-search`
  - `POST /api/ai/rank-discovered-jobs`
- **`extension/job-search-adapters.js` (New shared adapter map):**
  - Centralized site-specific DOM selectors & filter/card extractors (following `ats-selectors.js` pattern — no scattered `if (url.includes(...))` hacks).
  - Supports `naukri`, `linkedin`, `indeed`, `foundit`, `wellfound`, `instahyre`.
- **`extension/content-search.js` (New content script on supported job boards):**
  - Handles `get_available_filters`, `apply_search_filters`, and `extract_search_results` messages.
  - Safely clicks matching filter checkboxes/chips (expanding "View More" when present), waits for DOM mutation/results settle with bounded timeout, and returns normalized job cards.
- **`extension/background.js` (Stateless MV3 orchestrator):**
  - Handles `plan_job_search`, `run_discovery_on_site`, `rank_discovered_jobs`, `batch_ingest_jobs`, and `get_discovery_state`.
  - Persists active discovery session & batch ingest progress in `chrome.storage.local` (`cliff_discovery_state`) so closing the popup never loses results or aborts an in-flight batch ingest.
  - Runs batch ingest sequentially in a single reusable background tab (reusing existing `scrape_job` in `content-scraper.js` → `POST /api/jobs`) to avoid tab explosion or rate limits.
- **`extension/popup.html` & `extension/popup.js`:**
  - Adds a compact two-tab header (`AI Search` | `Current Page`) inside the popup.
  - `AI Search` tab: NL prompt input, site toggle pills, `Use Profile` toggle, `Find Jobs` CTA, applied-filter summary chips, multi-select result list with match badges & `Tracked` badges, `Select Top Matches` shortcut, and `Ingest Selected (N)` button with live progress.
  - Strict safe DOM construction (`createElement` + `textContent` only; zero `innerHTML` for external/LLM strings).

---

## 3. Reuse Audit

| Existing Asset | How It Is Reused |
| --- | --- |
| `backend/ai_engine.py` (`_call_llm_json_with_telemetry` / `_call_llm_json`) | All Gemini calls for search planning & card ranking route through existing Vertex AI client + telemetry. |
| `backend/main.py` (`_canonicalize_job_url`, `POST /api/jobs`, `GET /api/profile`) | Canonical URL deduplication for `already_tracked` flags; full JD ingestion reuses `POST /api/jobs` unchanged. |
| `extension/ats-selectors.js` & `extension/content-scraper.js` | Reused as-is when the batch worker tab opens each selected job URL to extract the full JD. |
| `extension/background.js` (`resolveApiBase`) | Reused for localhost-first → Cloud Run API resolution. |
| `extension/popup.html` dark Tailwind-inspired CSS variables | Reused for consistent popup visual language. |

---

## 4. API & Extension Contracts

### 4.1 `POST /api/ai/plan-job-search`
**Request (`JobSearchPlanRequest`, `extra="forbid"`):**
```json
{
  "query": "Data analyst or ops roles in healthcare/pharma in Bengaluru, 2-5 yrs, hybrid, last 7 days",
  "sites": ["naukri", "linkedin"],
  "use_profile_context": true,
  "available_filters": {
    "naukri": {
      "Industry": ["Medical Services / Hospital", "Pharmaceutical & Life Sciences"],
      "Department": ["Healthcare & Life Sciences", "Data Science & Analytics"]
    }
  }
}
```
- `query`: `str` (`min_length=3`, `max_length=500`).
- `sites`: `list[Literal["naukri", "linkedin", "indeed", "foundit", "wellfound", "instahyre"]]` (optional; defaults to `["naukri", "linkedin"]`, max 6).
- `available_filters`: optional dict of live on-page filter groups/labels (max 15 groups, max 60 labels/group).

**Response (`JobSearchPlanResponse`):**
```json
{
  "intent_summary": "Targeting Data Analyst / Operations roles within Healthcare & Pharma companies (not clinical roles).",
  "parsed_criteria": {
    "keywords": ["Data Analyst", "Healthcare Operations"],
    "location": "Bengaluru",
    "experience_min_years": 2,
    "experience_max_years": 5,
    "work_modes": ["hybrid", "remote"],
    "freshness_days": 7
  },
  "site_plans": [
    {
      "site": "naukri",
      "label": "Naukri",
      "search_url": "https://www.naukri.com/data-analyst-jobs-in-bengaluru?experience=2&jobAge=7&wfhType=3",
      "dom_filters": [
        { "group": "Industry", "labels": ["Medical Services / Hospital", "Pharmaceutical & Life Sciences"] }
      ],
      "notes": "Filtered by Industry rather than Department to target non-clinical roles at healthcare companies."
    }
  ],
  "provider": "vertex_ai",
  "model": "gemini-3-flash"
}
```
- **Error contract:** If Vertex AI is unavailable or returns invalid JSON, return HTTP `503` with `{"error": "vertex_error", "provider": "vertex_error", "detail": "..."}` — never fabricate silent fake plans.

### 4.2 `POST /api/ai/rank-discovered-jobs`
**Request (`RankDiscoveredJobsRequest`, `extra="forbid"`):**
```json
{
  "query": "Data analyst or ops roles in healthcare/pharma in Bengaluru, 2-5 yrs",
  "use_profile_context": true,
  "cards": [
    {
      "url": "https://www.naukri.com/job-listings-...",
      "site": "naukri",
      "title": "Senior Data Analyst - Healthcare",
      "company": "Apollo Hospitals",
      "location": "Bengaluru",
      "experience": "2-5 Yrs",
      "salary": "Not disclosed",
      "posted": "2 Days Ago",
      "skills": ["SQL", "Python", "Power BI"],
      "snippet": "..."
    }
  ]
}
```
- `cards`: `min_length=1`, `max_length=25`. Each `url` must start with `http://` or `https://`.

**Response (`RankDiscoveredJobsResponse`):**
```json
{
  "ranked_jobs": [
    {
      "url": "https://www.naukri.com/job-listings-...",
      "canonical_url": "https://www.naukri.com/job-listings-...",
      "relevance_score": 92,
      "recommended": true,
      "already_tracked": false,
      "fit_reason": "Matches Bengaluru Data Analyst role at a hospital group with SQL/Python."
    }
  ],
  "provider": "vertex_ai",
  "model": "gemini-3-flash"
}
```

### 4.3 Chrome Extension Message Contracts (`chrome.runtime.sendMessage` / `chrome.tabs.sendMessage`)
- Popup ↔ Background:
  - `plan_and_discover`: `{ query, sites, useProfileContext }`
  - `get_discovery_state`: returns persisted `cliff_discovery_state` (`status`, `intentSummary`, `sitePlans`, `results`, `batchProgress`, `error`)
  - `batch_ingest_jobs`: `{ jobs: [{ url, site, title, company, location, snippet }] }`
  - `clear_discovery_state`: resets saved discovery results
- Background ↔ `content-search.js`:
  - `get_available_filters`: returns `{ site, filters: Record<string, string[]> }`
  - `apply_search_filters`: `{ domFilters: [{ group, labels }] }` → returns `{ applied: string[], missed: string[] }`
  - `extract_search_results`: `{ limit: 25 }` → returns `{ site, cards: [...] }`

### 4.4 `extension/manifest.json` Permission Delta (Least-Privilege MV3)
Add explicit host patterns (no `<all_urls>`) only for the newly supported job boards:
- `*://*.indeed.com/*`
- `*://*.foundit.in/*`
- `*://*.wellfound.com/*`
- `*://*.instahyre.com/*`
And attach `job-search-adapters.js` + `content-search.js` to the 6 supported job-board hosts (`naukri`, `linkedin`, `indeed`, `foundit`, `wellfound`, `instahyre`).

---

## 5. Security, Edge Cases & Regression Matrix

| Risk / Edge Case | Mitigation |
| --- | --- |
| **XSS via scraped job cards / LLM output** | All popup & content-script DOM nodes built via `document.createElement` + `textContent`; validate `http://`/`https://` before assigning any `href` or `chrome.tabs.create({ url })`. |
| **Invalid/malicious URLs from LLM or DOM** | Backend builds `search_url` deterministically from allowlisted site hosts (`www.naukri.com`, `www.linkedin.com`, `in.indeed.com`, `www.foundit.in`, `wellfound.com`, `www.instahyre.com`) — the LLM never supplies raw arbitrary URLs. |
| **Popup closed mid-search or mid-batch-ingest** | Background service worker drives tab orchestration & persists state in `chrome.storage.local`; reopening popup hydrates live state and progress. |
| **DOM filter label drift on Naukri/LinkedIn** | Normalized fuzzy token match against live visible filter labels + optional re-query with `available_filters`; missed filters are reported transparently in UI chips (`Applied` vs `Not found on page`). |
| **Batch ingest rate-limiting / tab explosion** | Sequential single worker tab (max 10 jobs per batch, 12s per-tab scrape timeout, tab closed in `finally`). Falls back to card-level ingest warning if full JD scrape times out. |
| **Duplicate job ingestion** | `rank-discovered-jobs` checks canonical URLs against `Job.url` and tags `already_tracked: true` (unchecked by default in popup). |
| **Vertex AI outage** | Explicit HTTP `503` with `provider=vertex_error`; popup displays actionable error banner without fake results. |

---

## 6. Observability & Structured Logging
- Logger: `logger = logging.getLogger("cliff.job_search")` (plus existing `cliff.backend`, `cliff.ai`).
- Tags: `[JobSearchPlan]`, `[JobSearchRank]` with `request_id`, `sites`, `card_count`, `duration_ms`, `provider`, `model`, and `logger.exception(...)` on failures.
- Extension: structured `console.info` / `console.warn` with `[CLIFF Discovery]` prefix + popup debug drawer events.

---

## 7. Verification Plan
1. **Backend syntax & unit tests:**
   - `/home/dipes/projects/CLIFF/backend/venv/bin/python -m py_compile backend/*.py`
   - New offline-safe `tests/test_job_search_planner.py`:
     - Happy path: `POST /api/ai/plan-job-search` (mocked Gemini) builds valid Naukri + LinkedIn + Indeed + Foundit + Wellfound + Instahyre URLs and DOM filter plans.
     - Happy path: `POST /api/ai/rank-discovered-jobs` ranks cards and flags `already_tracked` via SQLite `Job` lookup.
     - Edge cases: healthcare Industry-vs-Department mapping, URL canonicalization, empty profile context, multi-site dedupe.
     - Negative/security tests: `422` on extra/forbidden Pydantic fields (`extra="forbid"`), invalid site enum, query too short/long, >25 cards, non-http(s) card URLs, and `503` `provider=vertex_error` when LLM fails.
   - Full suite: `PYTHONPATH=backend:. /home/dipes/projects/CLIFF/backend/venv/bin/pytest tests/ -q`
2. **Extension JS syntax & verification:**
   - `node --check extension/job-search-adapters.js extension/content-search.js extension/background.js extension/popup.js`
   - Verify `extension/manifest.json` JSON validity and least-privilege host patterns.
3. **Frontend lint (sanity check):** `cd frontend && npm run lint`.
