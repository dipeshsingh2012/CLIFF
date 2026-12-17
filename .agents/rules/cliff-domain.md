---
trigger: model_decision
description: "Apply when working on CLIFF jobs, match scoring, resume upload/GCS/PubSub pipeline, Mini-LMS learning modules/quizzes/graduation, scraper/proxy, or Chrome extension autofill/sync"
---

# CLIFF Domain Rules

## Job Pipeline & Match Scoring
- **URL deduplication & normalization:** `Job.url` is unique and indexed. Normalize incoming job URLs before lookup/insert so duplicate scrapes from LinkedIn/ATS boards or `/api/jobs/from-url` return or update cleanly instead of raising unhandled integrity errors.
- **Cascade integrity:** Deleting a `Job` must cleanly remove its child `JobIntelligence` and `JobLearningModule` records in the same transaction so no orphaned rows remain in Neon Postgres or SQLite.
- **Match score invariants:** Keep `Job.match_score` clamped to `0–100`. When `UserProfile.skills` changes (profile edit, resume upload completion, or Mini-LMS skill graduation), rescore active tracked jobs consistently using the shared intelligence/scoring logic.

## Async Resume Pipeline (GCS + Pub/Sub)
- **Explicit task lifecycle:** `ResumeUploadTask.status` must transition cleanly through `PENDING` → `UPLOADING` → `PROCESSING` → `COMPLETED` | `FAILED`, always updating `stage_message` and `updated_at` (UTC) and recording `error_message` on failure.
- **Idempotent event processing:** `/api/internal/events/resume-uploaded` (Pub/Sub push) and `/api/profile/process-uploaded-resume` may be retried or invoked concurrently; guard against duplicate processing of an already `COMPLETED` task.
- **Offline/local resilience:** Keep direct upload (`/api/profile/upload-resume`) and heuristic resume parsing (`_heuristic_resume_parse`) working when GCS or Vertex AI / OpenAI credentials are absent.

## Mini-LMS Academy (`JobLearningModule`)
- **Server-authoritative grading:** Evaluate quiz submissions (`/api/lms/modules/{module_id}/submit-quiz`) on the server, incrementing `attempts_count`, updating `best_score` monotonically, and setting `status = "MASTERED"` and `completed_at` (UTC) only when the server-computed score meets the mastery threshold.
- **Idempotent skill graduation:** `/api/lms/modules/{module_id}/graduate` must require mastery, deduplicate skills case-insensitively when appending to `UserProfile.skills`, and mark `graduated_to_profile = True` so repeated calls do not duplicate skills or double-rescore unnecessarily.

## Scraper, In-App Proxy & Chrome Extension
- **Safe scraping & reader fallback:** Route URL extraction and proxy rewriting through `backend/scraper.py` (`fetch_and_parse_url`, `rewrite_html_for_proxy`, `generate_reader_mode_html`). Always validate URLs against SSRF targets and sanitize HTML before serving to `InAppBrowser.jsx`.
- **MV3 extension safety:** Keep `extension/background.js` stateless (`chrome.storage` + `chrome.alarms`). In `content-scraper.js`, `content-autofill.js`, and `content-workday.js`, construct DOM nodes safely (never inject scraped or LLM text via `innerHTML`) and never overwrite fields the user has already edited without explicit trigger.

## Resume Tailoring & Co-Pilot Grounding
- **Preserve real current designation:** In `tailored_summary` and co-pilot rewrites, always anchor on the candidate's actual current designation from their experience blocks—never parrot or claim the target JD's exact job title unless the candidate already holds it. Align to the JD through truthful domain scope, matched skills, and proven outcomes.
