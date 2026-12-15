"""Offline-safe unit & integration tests for CLIFF Grounded Resume Builder."""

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


class ResumeBuilderTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        create_db_and_tables()
        cls.client = TestClient(app)

    def _create_sample_job(self, suffix: str) -> int:
        payload = {
            "title": "Senior Backend Engineer",
            "company": f"Acme Cloud {suffix}",
            "url": f"https://www.linkedin.com/jobs/view/resume-builder-{suffix}",
            "raw_description": (
                "We need a Senior Backend Engineer skilled in Python, FastAPI, PostgreSQL, "
                "Docker, Kubernetes, and AWS to build scalable microservices."
            ),
        }
        with patch("ai_engine._call_llm_json", return_value=None):
            res = self.client.post("/api/jobs", json=payload)
        self.assertEqual(res.status_code, 200)
        return res.json()["job"]["id"]

    def test_full_resume_lifecycle_persistence_edit_refine_export_and_cascade(self):
        job_id = self._create_sample_job("lifecycle")

        # 1. Not found before first generation
        res_missing = self.client.get(f"/api/jobs/{job_id}/tailored-resume")
        self.assertEqual(res_missing.status_code, 404)

        # 2. Generate grounded tailored resume (offline heuristic fallback)
        with patch("ai_engine._call_llm_json", return_value=None):
            res_gen = self.client.post("/api/ai/tailor-resume", json={"job_id": job_id})
        self.assertEqual(res_gen.status_code, 200)
        v1 = res_gen.json()
        resume_id = v1["id"]
        self.assertEqual(v1["version"], 1)
        self.assertIn("tailored_match_score", v1)
        self.assertGreater(len(v1["tailored_experience"]), 0)
        self.assertIn("original_bullets", v1["tailored_experience"][0])

        # 3. Persisted GET returns v1
        res_get = self.client.get(f"/api/jobs/{job_id}/tailored-resume")
        self.assertEqual(res_get.status_code, 200)
        self.assertEqual(res_get.json()["id"], resume_id)

        # 4. Regenerate increments version
        with patch("ai_engine._call_llm_json", return_value=None):
            res_v2 = self.client.post("/api/ai/tailor-resume", json={"job_id": job_id})
        self.assertEqual(res_v2.status_code, 200)
        self.assertEqual(res_v2.json()["version"], 2)

        # 5. Inline edit updates summary, adds Kubernetes/AWS, and lifts live ATS score
        edit_payload = {
            "tailored_summary": "Backend engineer expert in Python, FastAPI, PostgreSQL, Docker, Kubernetes, and AWS.",
            "highlighted_skills": ["Python", "FastAPI", "PostgreSQL", "Docker", "Kubernetes", "AWS"],
        }
        res_edit = self.client.put(f"/api/resumes/{resume_id}", json=edit_payload)
        self.assertEqual(res_edit.status_code, 200)
        edited = res_edit.json()
        self.assertIn("Kubernetes", edited["matched_keywords"])
        self.assertGreaterEqual(edited["tailored_match_score"], v1["tailored_match_score"])

        # 6. Per-bullet AI refinement (offline heuristic fallback)
        with patch("ai_engine._call_llm_json", return_value=None):
            res_refine = self.client.post(
                f"/api/resumes/{resume_id}/refine-bullet",
                json={"exp_index": 0, "bullet_index": 0, "instruction": "shorten"},
            )
        self.assertEqual(res_refine.status_code, 200)
        refined_data = res_refine.json()
        self.assertIn("refined_bullet", refined_data)
        self.assertEqual(refined_data["resume"]["id"], resume_id)

        # 7. Export DOCX returns valid Word document
        res_docx = self.client.get(f"/api/resumes/{resume_id}/export?format=docx")
        self.assertEqual(res_docx.status_code, 200)
        self.assertIn("attachment; filename=", res_docx.headers.get("content-disposition", ""))
        doc = Document(io.BytesIO(res_docx.content))
        full_doc_text = "\n".join(p.text for p in doc.paragraphs)
        self.assertIn("Kubernetes", full_doc_text)

        # 8. Export HTML escapes XSS payloads safely
        res_xss_edit = self.client.put(
            f"/api/resumes/{resume_id}",
            json={"tailored_summary": "<script>alert('xss')</script> Python FastAPI"},
        )
        self.assertEqual(res_xss_edit.status_code, 200)
        res_html = self.client.get(f"/api/resumes/{resume_id}/export?format=html")
        self.assertEqual(res_html.status_code, 200)
        self.assertNotIn("<script>alert('xss')</script>", res_html.text)
        self.assertIn("&lt;script&gt;", res_html.text)

        # 9. Cascade delete removes TailoredResume when Job is deleted
        res_del = self.client.delete(f"/api/jobs/{job_id}")
        self.assertEqual(res_del.status_code, 200)
        res_after_del = self.client.get(f"/api/jobs/{job_id}/tailored-resume")
        self.assertEqual(res_after_del.status_code, 404)

    def test_negative_validation_and_bounds(self):
        job_id = self._create_sample_job("negative")
        with patch("ai_engine._call_llm_json", return_value=None):
            res_gen = self.client.post("/api/ai/tailor-resume", json={"job_id": job_id})
        resume_id = res_gen.json()["id"]

        # Forbidden extra field rejected with 422
        res_extra = self.client.put(
            f"/api/resumes/{resume_id}",
            json={"tailored_summary": "Valid", "unexpected_field": "nope"},
        )
        self.assertEqual(res_extra.status_code, 422)

        # Out-of-bounds bullet index rejected with 400
        res_oob = self.client.post(
            f"/api/resumes/{resume_id}/refine-bullet",
            json={"exp_index": 99, "bullet_index": 0, "instruction": "shorten"},
        )
        self.assertEqual(res_oob.status_code, 400)

        # Unsupported export format rejected with 400
        res_fmt = self.client.get(f"/api/resumes/{resume_id}/export?format=exe")
        self.assertEqual(res_fmt.status_code, 400)

        # Non-existent resume returns 404
        res_404 = self.client.put("/api/resumes/999999", json={"tailored_summary": "Hi"})
        self.assertEqual(res_404.status_code, 404)

        self.client.delete(f"/api/jobs/{job_id}")


if __name__ == "__main__":
    unittest.main()
