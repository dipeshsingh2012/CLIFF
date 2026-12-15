"""Offline-safe unit & integration tests for CLIFF Standalone Master Resume Builder."""

import io
import os
import unittest
from unittest.mock import patch

from docx import Document
from fastapi.testclient import TestClient

TEST_DB_PATH = "./test_cliff.db"
os.environ["DATABASE_URL"] = os.getenv("DATABASE_URL", f"sqlite:///{TEST_DB_PATH}")

from database import create_db_and_tables  # noqa: E402
from main import app  # noqa: E402


class MasterResumeBuilderTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        create_db_and_tables()
        cls.client = TestClient(app)

    def test_get_save_synthesize_and_export_master_resume(self):
        # 1. GET bootstraps summary & education from existing profile
        res_get = self.client.get("/api/master-resume")
        self.assertEqual(res_get.status_code, 200)
        initial = res_get.json()
        self.assertIn("health", initial)
        self.assertIn("experience_blocks", initial)

        # 2. PUT updates all structured sections, deduplicates skills, and synthesizes plain text
        payload = {
            "full_name": "Jordan <script>alert(1)</script> Lee",
            "email": "jordan@example.com",
            "phone": "555-0100",
            "location": "Austin, TX",
            "summary": "Staff Distributed Systems Engineer with 8+ years building resilient Python and Go backends.",
            "skills": ["Python", "python", "Go", "Kafka", "PostgreSQL", "Kubernetes"],
            "experience_blocks": [
                {
                    "role": "Staff Software Engineer",
                    "company": "ScaleGrid",
                    "location": "Austin, TX",
                    "start_date": "2022-01",
                    "end_date": "Present",
                    "skills_used": ["Python", "Kafka"],
                    "bullets": [
                        "Architected event-driven ingestion pipeline processing 4M events/day with 99.99% uptime.",
                        "Reduced p99 API latency by 45% via PostgreSQL indexing and Redis caching.",
                    ],
                }
            ],
            "projects": [
                {
                    "name": "CLIFF Engine",
                    "role": "Creator",
                    "url": "https://github.com/jordan/cliff",
                    "period": "2026",
                    "tech_stack": ["FastAPI", "React"],
                    "bullets": ["Built local-first ATS intelligence workbench used by 500+ engineers."],
                }
            ],
            "education": [
                {
                    "school": "UT Austin",
                    "degree": "B.S. Computer Science",
                    "field": "Systems",
                    "start_date": "2014",
                    "end_date": "2018",
                    "location": "Austin, TX",
                    "gpa": "3.9",
                }
            ],
            "certifications": [
                {"name": "AWS Solutions Architect", "issuer": "Amazon", "year": "2025"}
            ],
            "sync_plain_text": True,
        }
        res_put = self.client.put("/api/master-resume", json=payload)
        self.assertEqual(res_put.status_code, 200)
        saved = res_put.json()
        self.assertEqual(saved["skills"], ["Python", "Go", "Kafka", "PostgreSQL", "Kubernetes"])
        self.assertEqual(saved["health"]["score"], 100)
        self.assertIn("Staff Software Engineer | ScaleGrid", saved["master_resume_text"])
        self.assertIn("CLIFF Engine", saved["master_resume_text"])
        self.assertIn("AWS Solutions Architect", saved["master_resume_text"])

        # 3. Export DOCX is valid python-docx binary containing updated content
        res_docx = self.client.get("/api/master-resume/export?format=docx")
        self.assertEqual(res_docx.status_code, 200)
        self.assertIn("Master_Resume.docx", res_docx.headers.get("content-disposition", ""))
        doc = Document(io.BytesIO(res_docx.content))
        full_text = "\n".join(p.text for p in doc.paragraphs)
        self.assertIn("ScaleGrid", full_text)
        self.assertIn("CLIFF Engine", full_text)
        self.assertIn("AWS Solutions Architect", full_text)

        # 4. Export HTML escapes XSS payloads safely
        res_html = self.client.get("/api/master-resume/export?format=html")
        self.assertEqual(res_html.status_code, 200)
        self.assertNotIn("<script>alert(1)</script>", res_html.text)
        self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", res_html.text)

    def test_refine_bullet_and_intake_notes_offline_fallbacks(self):
        with patch("ai_engine._call_llm_json", return_value=None):
            res_ref = self.client.post(
                "/api/master-resume/refine-bullet",
                json={
                    "bullet": "Built a distributed task scheduler in Python and Redis handling 50k jobs per minute across multiple regions reliably.",
                    "instruction": "shorten",
                    "role": "Senior Engineer",
                    "company": "Acme",
                },
            )
        self.assertEqual(res_ref.status_code, 200)
        self.assertTrue(res_ref.json()["refined_bullet"])

        with patch("ai_engine._call_llm_json", return_value=None):
            res_intake = self.client.post(
                "/api/master-resume/intake-notes",
                json={
                    "notes": "Led Kubernetes migration for payments API in Python and FastAPI\nCut cloud costs by 30% using autoscaling",
                    "target_section": "experience",
                },
            )
        self.assertEqual(res_intake.status_code, 200)
        body = res_intake.json()
        self.assertEqual(body["target_section"], "experience")
        self.assertGreaterEqual(len(body["draft_block"]["bullets"]), 2)
        self.assertIn("Python", body["suggested_skills"])

    def test_sync_from_text_and_negative_validation(self):
        with patch("ai_engine._call_llm_json", return_value=None):
            res_sync = self.client.post(
                "/api/master-resume/sync-from-text",
                json={
                    "raw_text": (
                        "JORDAN LEE\nSUMMARY\nExperienced Python, Docker, and React engineer.\n"
                        "EXPERIENCE\nSenior Engineer | TechCorp | 2021 - Present\n- Built REST APIs with FastAPI and PostgreSQL.\n"
                    )
                },
            )
        self.assertEqual(res_sync.status_code, 200)
        self.assertIn("Docker", res_sync.json()["skills"])

        # Negative: invalid export format -> 400
        self.assertEqual(self.client.get("/api/master-resume/export?format=pdf").status_code, 400)

        # Negative: raw text too short -> 400
        self.assertEqual(
            self.client.post("/api/master-resume/sync-from-text", json={"raw_text": "short"}).status_code,
            400,
        )

        # Negative: extra forbidden fields -> 422
        self.assertEqual(
            self.client.put("/api/master-resume", json={"summary": "Hi", "is_admin": True}).status_code,
            422,
        )
        self.assertEqual(
            self.client.post(
                "/api/master-resume/refine-bullet",
                json={"bullet": "x", "instruction": "shorten"},
            ).status_code,
            422,
        )
        self.assertEqual(
            self.client.post(
                "/api/master-resume/intake-notes",
                json={"notes": "too short", "target_section": "experience"},
            ).status_code,
            422,
        )

    def test_conversational_coach_and_paragraph_splitting(self):
        dense_paragraph = (
            "Led four engineering teams (10+ professionals) in developing critical healthcare technology solutions. "
            "Drove initiatives to reduce faxing and EHR footprints for payers, optimizing longitudinal patient data to minimize rejections. "
            "Engineered Kafka-based live ETL pipelines across the hospital network powering predictive ML models for sepsis and NEWS2/SOFA. "
            "Additionally, developed clinician-facing analytics solutions to support value-based care."
        )

        # 1. Refine-bullet with split_bullets decomposes dense paragraph into crisp individual bullets
        with patch("ai_engine._call_llm_json", return_value=None):
            res_split = self.client.post(
                "/api/master-resume/refine-bullet",
                json={
                    "bullet": dense_paragraph,
                    "instruction": "split_bullets",
                    "role": "Engineering Manager",
                    "company": "HealthTech",
                },
            )
        self.assertEqual(res_split.status_code, 200)
        split_body = res_split.json()
        self.assertGreaterEqual(len(split_body["refined_bullets"]), 3)

        # 2. Conversational coach splits paragraph & asks targeted follow-up questions
        with patch("ai_engine._call_llm_json", return_value=None):
            res_turn1 = self.client.post(
                "/api/master-resume/coach-chat",
                json={
                    "messages": [{"role": "user", "content": dense_paragraph}],
                    "target_section": "experience",
                },
            )
        self.assertEqual(res_turn1.status_code, 200)
        t1 = res_turn1.json()
        self.assertGreaterEqual(len(t1["updated_draft"]["bullets"]), 3)
        self.assertGreaterEqual(len(t1["follow_up_questions"]), 1)
        self.assertTrue(t1["assistant_message"])

        # 3. Negative validation on coach-chat -> 422
        self.assertEqual(
            self.client.post("/api/master-resume/coach-chat", json={"messages": []}).status_code,
            422,
        )
        self.assertEqual(
            self.client.post(
                "/api/master-resume/coach-chat",
                json={"messages": [{"role": "system", "content": "hack"}]},
            ).status_code,
            422,
        )
        self.assertEqual(
            self.client.post(
                "/api/master-resume/coach-chat",
                json={"messages": [{"role": "user", "content": "hello world"}], "extra_bad": 1},
            ).status_code,
            422,
        )

    def test_master_resume_review_timeline_and_autofixes(self):
        # Two roles both marked 'Present', plus a skill missing from Core Skills
        payload = {
            "summary": "Experienced engineering leader building cloud backends.",
            "skills": ["Python", "PostgreSQL"],
            "experience_blocks": [
                {
                    "role": "Engineering Manager",
                    "company": "HealthTech AI",
                    "start_date": "2024-06",
                    "end_date": "Present",
                    "skills_used": ["Kafka", "Python"],
                    "bullets": ["Led 4 healthcare engineering teams delivering ML clinical pipelines."],
                },
                {
                    "role": "Staff Software Engineer",
                    "company": "CloudVenture Labs",
                    "start_date": "2021-03",
                    "end_date": "Present",
                    "skills_used": ["PostgreSQL"],
                    "bullets": ["Architected FastAPI microservices serving 2.5M requests/day."],
                },
            ],
        }
        with patch("ai_engine._call_llm_json", return_value=None):
            res = self.client.post("/api/master-resume/review", json=payload)
        self.assertEqual(res.status_code, 200)
        body = res.json()
        issues_by_id = {i["id"]: i for i in body["issues"]}
        self.assertIn("timeline-present-1", issues_by_id)
        fix = issues_by_id["timeline-present-1"]["auto_fix"]
        self.assertEqual(fix["type"], "update_experience_field")
        self.assertEqual(fix["exp_index"], 1)
        self.assertEqual(fix["field"], "end_date")
        self.assertEqual(fix["value"], "2024-06")

        self.assertIn("skills-missing-from-matrix", issues_by_id)
        self.assertIn("Kafka", issues_by_id["skills-missing-from-matrix"]["auto_fix"]["skills"])

        # Negative: extra forbidden field -> 422
        self.assertEqual(
            self.client.post("/api/master-resume/review", json={"unexpected": True}).status_code,
            422,
        )


if __name__ == "__main__":
    unittest.main()
