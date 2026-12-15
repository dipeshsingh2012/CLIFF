---
name: security-db-review
description: Pre-merge security, SSRF, GCS, MV3 extension, and SQLModel/Neon migration checklist for CLIFF. Trigger when modifying models.py/database.py, /api/proxy, scraper.py, GCS uploads, CORS/auth, terraform/, or extension/manifest.json. Skip for unrelated UI tweaks.
---

# Security, SSRF, Extension & DB Checklist

Verify every item before finalizing changes to `models.py`, `database.py`, `/api/proxy`, `scraper.py`, GCS uploads, CORS/auth, `terraform/`, or `extension/manifest.json` (in addition to `AGENTS.md`):

- [ ] **SSRF & Scraper/Proxy Safety**: Validate URLs (`http`/`https` only); resolve hostnames and block loopback (`127.0.0.0/8`, `::1`), RFC1918 private networks, link-local, and cloud metadata (`169.254.169.254`). Enforce `httpx` connect/read timeouts, redirect re-validation, and response size caps; sanitize rewritten/reader HTML against XSS.
- [ ] **Validation & Mass Assignment**: Ban untyped `dict` request bodies; require Pydantic v2 `BaseModel` with `model_config = ConfigDict(extra="forbid")` and explicit field constraints.
- [ ] **GCS, Pub/Sub & Resume Upload Safety**: Validate `bucket_name`/`object_name` (no path traversal or arbitrary bucket access), authenticate/validate Pub/Sub push events (`/api/internal/events/resume-uploaded`) and handle retries idempotently, enforce allowed resume MIME types/extensions (`.pdf`, `.docx`, `.txt`) and file size caps, and never log credentials, signed URLs, or API keys.
- [ ] **SQLModel, Neon & SQLite DDL**: New columns must be nullable or have an explicit default with `IF NOT EXISTS` so Neon Postgres migrations and SQLite tests stay backward-compatible. Preserve cascade cleanup for `Job` children (`JobIntelligence`, `JobLearningModule`) and mask DB credentials via `_mask_db_url`.
- [ ] **Chrome Extension MV3**: Least-privilege `permissions`/`host_permissions` in `extension/manifest.json`; zero `eval`/inline scripts; safe DOM construction (never inject unsanitized scraped/LLM strings via `innerHTML`).
- [ ] **Negative Security Tests**: Offline-safe `pytest` coverage (SQLite + mocked HTTP/LLM) for `400`/`404`/`422`, SSRF target rejection, oversized/invalid uploads, and extra/forbidden Pydantic fields.
