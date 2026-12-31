"""Unit tests for DB-persisted Co-Pilot chat threads on TailoredResume."""

import os
import tempfile
import unittest

_TMP_DB = tempfile.NamedTemporaryFile(prefix="cliff_copilot_threads_", suffix=".db", delete=False)
_TMP_DB.close()
os.environ["DATABASE_URL"] = f"sqlite:///{_TMP_DB.name}"

from fastapi.testclient import TestClient  # noqa: E402
from sqlmodel import Session  # noqa: E402

import main  # noqa: E402
from database import create_db_and_tables, engine  # noqa: E402
from models import Job, TailoredResume  # noqa: E402


class CopilotThreadsApiTests(unittest.TestCase):
    """Verifies merge-upsert persistence, reset semantics, and strict schema validation."""

    @classmethod
    def setUpClass(cls):
        create_db_and_tables()
        cls.client = TestClient(main.app)
        with Session(engine) as session:
            job = Job(
                title="Senior Software Engineer",
                company="Med-metrix",
                url="https://example.com/jobs/copilot-threads-test",
                raw_description="Build Node.js and HL7 v2 healthcare services on AWS.",
            )
            session.add(job)
            session.commit()
            session.refresh(job)
            cls.job_id = job.id

            resume = TailoredResume(
                job_id=job.id,
                job_title=job.title,
                company=job.company,
                tailored_summary="Engineering Manager with AWS experience.",
                tailored_experience=[],
                highlighted_skills=["AWS"],
            )
            session.add(resume)
            session.commit()
            session.refresh(resume)
            cls.resume_id = resume.id

    @classmethod
    def tearDownClass(cls):
        try:
            os.unlink(_TMP_DB.name)
        except OSError:
            pass

    def test_merge_upsert_and_read_back(self):
        first = self.client.put(
            f"/api/resumes/{self.resume_id}/copilot-threads",
            json={
                "threads": {
                    "keyword:hl7 v2": {
                        "targetSection": "general",
                        "messages": [{"id": "u_1", "role": "user", "content": "We processed HL7 v2 feeds."}],
                        "suggestedSkills": ["HL7 v2"],
                    }
                }
            },
        )
        self.assertEqual(first.status_code, 200, first.text)
        self.assertIn("keyword:hl7 v2", first.json()["copilot_threads"])

        second = self.client.put(
            f"/api/resumes/{self.resume_id}/copilot-threads",
            json={
                "threads": {
                    "quality:unbacked-skills": {
                        "targetSection": "experience",
                        "messages": [{"id": "u_2", "role": "user", "content": "Back up CloudWatch."}],
                    }
                }
            },
        )
        self.assertEqual(second.status_code, 200, second.text)
        threads = second.json()["copilot_threads"]
        self.assertIn("keyword:hl7 v2", threads)
        self.assertIn("quality:unbacked-skills", threads)

        fetched = self.client.get(f"/api/jobs/{self.job_id}/tailored-resume")
        self.assertEqual(fetched.status_code, 200, fetched.text)
        self.assertIn("keyword:hl7 v2", fetched.json()["copilot_threads"])
        self.assertIn("quality:unbacked-skills", fetched.json()["copilot_threads"])

        cleared = self.client.put(
            f"/api/resumes/{self.resume_id}/copilot-threads",
            json={"threads": {"quality:unbacked-skills": {"reset": True}}},
        )
        self.assertEqual(cleared.status_code, 200, cleared.text)
        remaining = cleared.json()["copilot_threads"]
        self.assertIn("keyword:hl7 v2", remaining)
        self.assertNotIn("quality:unbacked-skills", remaining)

    def test_extra_forbid_validation(self):
        bad = self.client.put(
            f"/api/resumes/{self.resume_id}/copilot-threads",
            json={"threads": {}, "unexpected_field": True},
        )
        self.assertEqual(bad.status_code, 422)

    def test_bullets_take_precedence_over_stale_bullet_items(self):
        """Regression: edited bullets must never be silently overwritten by stale bullet_items on save."""
        from resume_normalizer import normalize_experience_item

        item = normalize_experience_item(
            {
                "role": "Engineering Manager",
                "company": "HCA Healthcare",
                "bullets": ["Processed HL7 v2 clinical feeds via Kafka pipelines."],
                "bullet_items": [{"text": "Old stale bullet without HL7.", "missing_metrics": []}],
            },
            enforce_budget=False,
        )
        self.assertEqual(item["bullets"], ["Processed HL7 v2 clinical feeds via Kafka pipelines."])
        self.assertEqual(item["bullet_items"][0]["text"], "Processed HL7 v2 clinical feeds via Kafka pipelines.")

    def test_unbacked_skills_avoids_stem_and_word_order_false_positives(self):
        """Regression: Engineering Management, Code & Design Reviews, Stakeholder Management match real evidence."""
        from resume_normalizer import lint_resume

        warnings = lint_resume(
            experience_blocks=[
                {
                    "role": "Engineering Manager",
                    "company": "HCA Healthcare",
                    "bullets": [
                        "Manage stakeholder engagement with clinical teams.",
                        "Lead a team of data and ML engineers while staying hands-on with design and code reviews.",
                    ],
                }
            ],
            skill_categories=[
                {
                    "category": "Core",
                    "items": [
                        "Engineering Management",
                        "Code & Design Reviews",
                        "Stakeholder Management",
                        "Data Engineering",
                        "Terraform",
                    ],
                }
            ],
            summary="Engineering Manager leading platform delivery.",
        )
        unbacked = [w for w in warnings if w.get("id") == "unbacked-skills"]
        self.assertEqual(len(unbacked), 1)
        msg = unbacked[0]["message"]
        self.assertIn("Terraform", msg)
        self.assertNotIn("Engineering Management", msg)
        self.assertNotIn("Code & Design Reviews", msg)
        self.assertNotIn("Stakeholder Management", msg)
        self.assertNotIn("Data Engineering", msg)


if __name__ == "__main__":
    unittest.main()
