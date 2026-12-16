"""Offline-safe unit & API tests for the Two-Step Grounded AI Draft Pipeline & Observability."""

import os
import unittest
from unittest.mock import patch

os.environ["DATABASE_URL"] = "sqlite:///./test_draft_pipeline.db"
os.environ["USE_VERTEX_AI"] = "false"
os.environ["GEMINI_API_KEY"] = ""

from fastapi.testclient import TestClient  # noqa: E402
from sqlmodel import Session  # noqa: E402

import ai_engine  # noqa: E402
import draft_pipeline  # noqa: E402
from database import create_db_and_tables, engine  # noqa: E402
from main import app  # noqa: E402
from models import DraftGenerationLog, Job  # noqa: E402


class DraftPipelineTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        create_db_and_tables()
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls):
        engine.dispose()
        if os.path.exists("./test_draft_pipeline.db"):
            os.remove("./test_draft_pipeline.db")

    def test_model_config_defaults_valid_vertex_models(self):
        expected_flash = os.getenv("GEMINI_MODEL") or "gemini-3-flash"
        self.assertEqual(ai_engine.EXTRACT_MODEL, expected_flash)
        self.assertEqual(ai_engine.DRAFT_MODEL, expected_flash)
        self.assertEqual(ai_engine.PRO_MODEL, "gemini-3.1-pro")

    def test_banned_phrase_linter_and_max_chars(self):
        warnings = draft_pipeline.lint_banned_phrases(
            "I am thrilled to apply because I admire your mission and leveraged cutting-edge tools at scale."
        )
        self.assertGreaterEqual(len(warnings), 4)
        self.assertEqual(
            draft_pipeline.lint_banned_phrases(
                "I replaced a nightly ETL job with a FastAPI worker pool, cutting p99 latency from 3.2s to 650ms."
            ),
            [],
        )
        trimmed = draft_pipeline.enforce_max_chars(
            "First sentence is crisp. Second sentence pushes past the budget easily.", 30
        )
        self.assertLessEqual(len(trimmed), 30)
        self.assertTrue(trimmed.endswith("."))

    def test_saved_job_db_priority_cache_and_feedback(self):
        saved_url = "https://jobs.ashbyhq.com/The%20Agency%20Fund/278d859d-7b09-4d11-8fae-6fef45ab2b01"
        saved_jd = (
            "We are building real-time clinical intake pipelines in Python, FastAPI, and PostgreSQL "
            "with strict p99 latency targets under 700ms across millions of daily patient records, "
            "migrating away from legacy nightly batch ETL cron jobs."
        )
        with Session(engine) as session:
            job = Job(
                title="Staff Backend Engineer",
                company="The Agency Fund",
                url=saved_url,
                raw_description=saved_jd,
            )
            session.add(job)
            session.commit()
            session.refresh(job)
            saved_job_id = job.id

        calls = []

        def fake_llm(
            prompt,
            system_instruction="",
            operation="",
            response_schema=None,
            model_override=None,
            thinking_level=None,
            temperature=0.2,
            allow_heuristic_fallback=True,
        ):
            self.assertFalse(allow_heuristic_fallback)
            calls.append({"operation": operation, "model": model_override, "prompt": prompt})
            if operation == "draft_extract_match":
                return (
                    {
                        "company_hook": "Moving clinical intake from nightly cron to streaming FastAPI workers",
                        "role_challenge": "Low-latency distributed ingestion",
                        "matched_experiences": [
                            {
                                "role_and_context": "Staff Software Engineer @ CloudVenture Labs (high-throughput API platform)",
                                "problem_or_constraint": "Nightly batch ETL bottleneck pushed query latency to 3.2s",
                                "owned_decision": "Replaced cron jobs with an event-driven FastAPI + Redis worker pool",
                                "concrete_outcome": "Cut p99 query latency from 3.2s to 650ms across 2.5M daily requests.",
                            }
                        ],
                    },
                    {
                        "model": model_override,
                        "provider": "vertex_gemini",
                        "latency_ms": 112.4,
                        "prompt_token_count": 420,
                        "candidates_token_count": 95,
                    },
                )
            return (
                {
                    "answer": "Your shift to streaming clinical intake matches what I built at CloudVenture Labs, where I cut query latency from 3.2s to 650ms across 2.5M daily requests.",
                    "bullet_points": ["CloudVenture Labs 3.2s -> 650ms latency cut"],
                    "confidence_rating": "High",
                },
                {
                    "model": model_override,
                    "provider": "vertex_gemini",
                    "latency_ms": 340.2,
                    "prompt_token_count": 310,
                    "candidates_token_count": 62,
                },
            )

        with patch.object(draft_pipeline, "_call_llm_json_with_telemetry", side_effect=fake_llm):
            # 1. Lightweight payload with job_id -> loads full JD from saved_job_db, cache miss
            res1 = self.client.post(
                "/api/ai/draft-answer",
                json={
                    "job_id": saved_job_id,
                    "question_label": "Why this company and why this role?",
                    "sibling_questions": ["Describe a hard technical trade-off."],
                    "max_chars": 400,
                    "job_url": f"{saved_url}/application",
                    "ats_domain": "jobs.ashbyhq.com",
                    "quality_mode": "balanced",
                },
            )
            self.assertEqual(res1.status_code, 200)
            body1 = res1.json()
            self.assertEqual(body1["telemetry"]["jd_source"], "saved_job_db")
            self.assertEqual(body1["telemetry"]["provider"], "vertex_gemini")
            self.assertEqual(body1["telemetry"]["jd_char_count"], len(saved_jd))
            self.assertFalse(body1["telemetry"]["match_cache_hit"])
            self.assertEqual(body1["telemetry"]["actual_extract_model"], ai_engine.EXTRACT_MODEL)
            self.assertEqual(body1["telemetry"]["actual_draft_model"], ai_engine.DRAFT_MODEL)
            self.assertEqual(body1["lint_warnings"], [])
            self.assertLessEqual(len(body1["answer"]), 400)

            # 2. Second request via /application URL without job_id -> matches saved_job_db & hits cache!
            res2 = self.client.post(
                "/api/ai/draft-answer",
                json={
                    "question_label": "Describe a hard technical trade-off.",
                    "sibling_questions": ["Why this company and why this role?"],
                    "job_url": f"{saved_url}/application?utm_source=linkedin",
                    "ats_domain": "jobs.ashbyhq.com",
                    "quality_mode": "pro",
                },
            )
            self.assertEqual(res2.status_code, 200)
            body2 = res2.json()
            self.assertEqual(body2["telemetry"]["jd_source"], "saved_job_db")
            self.assertTrue(body2["telemetry"]["match_cache_hit"])
            self.assertEqual(body2["telemetry"]["actual_draft_model"], ai_engine.PRO_MODEL)
            self.assertEqual(len(calls), 3)  # Step 1 was NOT called again

        # 3. Record feedback against trace_id & verify DB persistence
        fb = self.client.post(
            f"/api/logs/{body1['trace_id']}/feedback",
            json={"action": "edited", "edited_text": "Tweaked my answer slightly."},
        )
        self.assertEqual(fb.status_code, 200)
        with Session(engine) as session:
            row = session.get(DraftGenerationLog, body1["trace_id"])
            self.assertIsNotNone(row)
            self.assertEqual(row.provider, "vertex_gemini")
            self.assertEqual(row.jd_source, "saved_job_db")
            self.assertEqual(row.feedback_action, "edited")

    def test_thin_context_sets_company_hook_null_and_skips_extract(self):
        calls = []

        def fake_step2_only(prompt, operation="", model_override=None, **kwargs):
            calls.append(operation)
            return (
                {
                    "answer": "At CloudVenture Labs, I redesigned our API queue around Redis workers and cut tail latency by 75%.",
                    "bullet_points": ["Redis worker redesign"],
                    "confidence_rating": "High",
                },
                {
                    "model": model_override,
                    "provider": "vertex_gemini",
                    "latency_ms": 210.0,
                    "prompt_token_count": 280,
                    "candidates_token_count": 48,
                },
            )

        with patch.object(draft_pipeline, "_call_llm_json_with_telemetry", side_effect=fake_step2_only):
            res = self.client.post(
                "/api/ai/draft-answer",
                json={"question_label": "Tell us about a distributed system you built.", "jd_text": "Short text"},
            )
            self.assertEqual(res.status_code, 200)
            body = res.json()
            self.assertIsNone(body["company_hook"])
            self.assertIsNone(body["telemetry"]["actual_extract_model"])
            self.assertEqual(body["telemetry"]["actual_draft_model"], ai_engine.DRAFT_MODEL)
            self.assertEqual(calls, ["draft_ats_answer"])

    def test_vertex_failure_returns_502_without_heuristic_fallback(self):
        # Step 2 failure (thin context): returns 502 with non-null logged model strings
        res = self.client.post(
            "/api/ai/draft-answer",
            json={"question_label": "Why do you want to work here?"},
        )
        self.assertEqual(res.status_code, 502)
        body = res.json()
        self.assertEqual(body["provider"], "vertex_error")
        self.assertTrue(body["trace_id"])
        self.assertIn("Vertex AI", body["message"])
        self.assertIsNone(body["telemetry"]["actual_draft_model"])
        self.assertEqual(body["telemetry"]["attempted_draft_model"], ai_engine.DRAFT_MODEL)
        self.assertNotIn("answer", body)

        with Session(engine) as session:
            row = session.get(DraftGenerationLog, body["trace_id"])
            self.assertIsNotNone(row)
            self.assertEqual(row.provider, "vertex_error")
            self.assertIsNotNone(row.error_message)
            self.assertEqual(row.extract_model, "thin_context_skip")
            self.assertEqual(row.draft_model, ai_engine.DRAFT_MODEL)

    def test_step1_vertex_error_logs_non_null_models_and_returns_502(self):
        long_jd = "We build distributed clinical data pipelines in Python, FastAPI, and Postgres " * 4
        res = self.client.post(
            "/api/ai/draft-answer",
            json={"question_label": "Why this role?", "jd_text": long_jd},
        )
        self.assertEqual(res.status_code, 502)
        body = res.json()
        self.assertEqual(body["error_code"], "vertex_extract_failed")
        self.assertEqual(body["provider"], "vertex_error")
        self.assertEqual(body["telemetry"]["attempted_extract_model"], ai_engine.EXTRACT_MODEL)
        self.assertEqual(body["telemetry"]["attempted_draft_model"], "unattempted")

        with Session(engine) as session:
            row = session.get(DraftGenerationLog, body["trace_id"])
            self.assertIsNotNone(row)
            self.assertEqual(row.extract_model, ai_engine.EXTRACT_MODEL)
            self.assertEqual(row.draft_model, "unattempted")


if __name__ == "__main__":
    unittest.main()
