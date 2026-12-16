# CLIFF AI Draft Pipeline Upgrade — Design Document

## 1. Goals & Non-Goals

### Goals
1. **Within-Family Gemini 4 / 3.5 Model Routing:** Centralize `EXTRACT_MODEL` (`gemini-3.5-flash-lite`), `DRAFT_MODEL` (`gemini-4-hydrogen`, low/minimal thinking), and `PRO_MODEL` (`gemini-4-neon`) in backend config/env while keeping the existing Google GenAI SDK (`google-genai`), keyless Vertex AI ADC / API key auth, and offline heuristic fallback intact.
2. **Rich Extension Form Scraping:** Upgrade `extension/content-autofill.js` and `extension/content-scraper.js` to capture full multi-part question labels, sibling open-ended questions (anti-repetition), `max_chars` constraints, and live or cached JD/company context, and inject answers safely into React/Vue ATS forms.
3. **Full Resume Grounding + Two-Step `Extract -> Draft` Chain:** Ground every draft in the candidate's complete `UserProfile` (experience blocks, projects, skills, metrics, summary), cache Step-1 JD-to-Resume extraction per `(user_id, job_url)` with resume-fingerprint invalidation, and support optional `quality_mode` (`balanced` | `pro`) plus thin-context fallback when `jd_text` is empty.
4. **Human Tone & Anti-Cliché Enforcement:** Refactor generation system prompts with explicit banned AI phrases, few-shot rejected-vs-accepted examples, and a deterministic post-generation phrase linter.
5. **End-to-End Observability:** Persist backend `DraftGenerationLog` entries keyed by `trace_id`, expose `POST /api/logs/{trace_id}/feedback`, store the last 50 events in `chrome.storage.local`, and surface a collapsible **Activity / Debug Logs** drawer in the extension popup with a missing-JD warning, manual JD paste fallback, model/latency badges, and **Copy Debug JSON**.

### Non-Goals
- Changing Google GenAI SDK or authentication mechanism.
- Moving any API keys, LLM calls, or resume lookups to the Chrome extension.
- Breaking existing `/api/ai/draft-answer` callers (`{ question, job_context }` continues to work unchanged).

---

## 2. Existing Architecture & Reuse Map

| Layer | Existing File | Current Role | Planned Upgrade |
| :--- | :--- | :--- | :--- |
| Backend Config | `backend/.env.example`, `backend/ai_engine.py` | `GEMINI_MODEL=gemini-3-flash`, `GEMINI_PRO_MODEL=gemini-3.1-pro` | Centralize `EXTRACT_MODEL`, `DRAFT_MODEL`, `PRO_MODEL`; support `model_override`, `thinking_level`, and token/latency telemetry in `_call_llm_json`. |
| Backend AI Logic | `backend/ai_engine.py` | Single-step `draft_ats_answer` (skills + standard_answers only); cover letter, tailor resume, refine bullet | New focused module `backend/draft_pipeline.py` for 2-step `Extract -> Draft`, full resume grounding, cache, and cliché linter; apply human-tone rules across generation prompts. |
| Backend DB | `backend/models.py`, `backend/database.py` | 6 SQLModel tables (`UserProfile`, `Job`, `JobIntelligence`, `ResumeUploadTask`, `JobLearningModule`, `TailoredResume`) | Add backward-compatible `JobMatchCache` and `DraftGenerationLog` tables (auto-created via `SQLModel.metadata.create_all`). |
| Backend Routes | `backend/main.py` | `POST /api/ai/draft-answer` (`DraftAnswerPayload`) | Backward-compatible payload & response extensions + `POST /api/logs/{trace_id}/feedback`. |
| Extension SW | `extension/background.js` | `resolveApiBase()`, `ingest_job`, `trigger_sync` | Add `draft_answer` and `send_draft_feedback` message handlers routed through `resolveApiBase()`. |
| Extension Scraper | `extension/content-scraper.js` | Scrapes LinkedIn/Ashby/ATS JDs | Persist scraped `{ title, company, jd_text, job_url, ats_domain }` in `chrome.storage.local` for cross-tab `/application` fallback. |
| Extension Autofill | `extension/content-autofill.js` | Basic textarea button sending `{ question, job_context }` directly to prod URL | Extract full label, sibling questions, `max_chars`, live/cached/manual JD; route via `background.js`; React/Vue-safe `InputEvent` injection; log last 50 events; track regenerate/edit feedback. |
| Extension Popup | `extension/popup.html`, `extension/popup.js` | Status pill, ingest/autofill buttons, Workday sync | Add quality mode toggle (`Balanced` / `Pro`) and collapsible **Activity / Debug Logs** drawer with missing-JD warning, manual JD paste fallback, and **Copy Debug JSON**. |

---

## 3. Data & API Contracts

### 3.1 New SQLModel Tables (`backend/models.py`)
* **`JobMatchCache`**:
  * `id: Optional[int]` (PK)
  * `user_id: int` (indexed)
  * `job_url_hash: str` (indexed, SHA-256 of canonical `job_url`)
  * `job_url: str`
  * `resume_fingerprint: str` (SHA-256 of serialized profile experience/projects/skills so edits invalidate cache)
  * `company_hook: str`
  * `role_challenge: str`
  * `matched_experiences: List[Dict[str, Any]]` (JSON)
  * `extract_model: str`
  * `created_at: datetime`
* **`DraftGenerationLog`**:
  * `trace_id: str` (PK, UUID4 hex)
  * `user_id: int` (indexed)
  * `job_url: str`, `ats_domain: str`, `question_label: str`
  * `jd_char_count: int`, `resume_char_count: int`, `sibling_questions_count: int`, `match_cache_hit: bool`
  * `step1_extracted: Dict[str, Any]` (JSON)
  * `drafted_text: str` (Text)
  * `lint_warnings: List[str]` (JSON)
  * `extract_model: str`, `draft_model: str`
  * `extract_latency_ms: float`, `draft_latency_ms: float`
  * `prompt_token_count: int`, `candidates_token_count: int`
  * `feedback_action: Optional[str]` (`"regenerate" | "edited" | "accepted"`)
  * `feedback_edited_text: Optional[str]` (Text)
  * `created_at: datetime`, `updated_at: datetime`

### 3.2 `POST /api/ai/draft-answer` (Backward-Compatible)
* **Request (`DraftAnswerPayload`, `ConfigDict(extra="forbid")`):**
  * Legacy (preserved): `question: Optional[str] = None`, `job_context: Optional[str] = ""`
  * Upgraded (optional): `question_label: Optional[str] = None`, `sibling_questions: List[str] = []`, `max_chars: Optional[int] = None`, `jd_text: Optional[str] = ""`, `company_name: Optional[str] = ""`, `job_url: Optional[str] = ""`, `ats_domain: Optional[str] = ""`, `quality_mode: Literal["balanced", "pro"] = "balanced"`, `used_stories: List[str] = []`
  * Validation: at least one of `question` or `question_label` must be non-empty.
* **Response:**
  * Legacy (preserved): `answer: str`, `bullet_points: List[str]`, `confidence_rating: str`
  * Upgraded additions: `trace_id: str`, `company_hook: str`, `matched_experiences: List[Dict[str, Any]]`, `lint_warnings: List[str]`, `telemetry: { extract_model, draft_model, extract_latency_ms, draft_latency_ms, match_cache_hit, prompt_token_count, candidates_token_count, jd_char_count, resume_char_count }`

### 3.3 `POST /api/logs/{trace_id}/feedback`
* **Request (`DraftFeedbackPayload`, `ConfigDict(extra="forbid")`):**
  * `action: Literal["regenerate", "edited", "accepted"]`
  * `edited_text: Optional[str] = None` (max 8000 chars)
* **Response:** `{ status: "recorded", trace_id, action }` (404 if `trace_id` unknown).

---

## 4. Pipeline Architecture

```mermaid
flowchart LR
  subgraph Ext["Chrome Extension"]
    CS["content-scraper.js\n(Caches JD in chrome.storage)"]
    CA["content-autofill.js\n(Label, Siblings, max_chars, JD)"]
    BG["background.js\n(resolveApiBase proxy)"]
    PU["popup.html / popup.js\n(Activity & Debug Drawer + Manual JD)"]
  end

  subgraph BE["FastAPI Backend"]
    RT["POST /api/ai/draft-answer"]
    S1["Step 1: Extract & Match\ngemini-3.5-flash-lite + JSON Schema"]
    MC[("JobMatchCache\n(user_id + job_url + resume_fp)")]
    S2["Step 2: Draft Answer\ngemini-4-hydrogen (low thinking)\nor gemini-4-neon (pro)"]
    LT["Post-Gen Cliché Linter &\nmax_chars Enforcer"]
    LG[("DraftGenerationLog\n(trace_id + telemetry)")]
  end

  CS -->|"chrome.storage.local"| CA
  PU -->|"manual JD / quality_mode"| CA
  CA -->|"draft_answer"| BG --> RT
  RT --> MC
  MC -->|"Cache Miss"| S1 --> MC
  MC -->|"Cache Hit / Extracted"| S2 --> LT --> LG
  LT -->|"answer + trace_id + telemetry"| CA
  CA -->|"last 50 logs"| PU
```

---

## 5. Edge Cases & Mitigations
1. **Empty JD (`jd_char_count === 0`):** Skip Step-1 LLM call (or run thin-context match) and draft strictly from concrete resume projects + scraped role title without fabricating company praise. Surface warning badge + manual JD paste box in the extension popup.
2. **Stale Match Cache after Resume Update:** `resume_fingerprint` hashes the user's current `experience_blocks`, `projects`, and `skills`; any resume edit automatically bypasses stale cached matches.
3. **Banned Phrase Slip-Through:** Run deterministic regex linter on Step-2 output; record every matched phrase in `lint_warnings` (and if severe, strip/flag in telemetry).
4. **Strict `max_chars` Enforcement:** Pass explicit character budget in the Step-2 prompt and deterministically trim at the last sentence boundary if the model overshoots.
5. **Offline / Keyless Fallback:** When Vertex AI / API key is unavailable, deterministic heuristic Step 1 + Step 2 produces a grounded, cliché-free answer using the candidate's actual `experience_blocks` and `skills`, still logging a valid `trace_id`.

---

## 6. Verification Plan
1. `backend/venv/bin/python -m py_compile backend/*.py`
2. Offline unit & integration tests (`tests/test_draft_pipeline.py`):
   - Backward compatibility of legacy `{ question, job_context }` payload.
   - Step-1 `JobMatchCache` miss -> hit reuse + invalidation on resume change.
   - `quality_mode="balanced"` (`gemini-4-hydrogen`) vs `quality_mode="pro"` (`gemini-4-neon`) model routing.
   - Thin-context fallback (`jd_text=""`) with zero fabricated company flattery.
   - Strict `max_chars` enforcement and banned-phrase post-generation linter.
   - `POST /api/logs/{trace_id}/feedback` persistence and 404 handling.
3. Full existing backend test suite (`test_api`, `test_master_resume`, `test_resume_builder`, `test_resume_normalizer`, `test_resume_rebase`).
4. Extension JS syntax checks (`node --check extension/*.js`) and `manifest.json` validation.
