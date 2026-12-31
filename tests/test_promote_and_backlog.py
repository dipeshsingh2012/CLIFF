import os
import unittest
from fastapi.testclient import TestClient
from sqlmodel import Session

TEST_DB_PATH = "./test_cliff_promote_backlog.db"
os.environ["DATABASE_URL"] = os.getenv("DATABASE_URL", f"sqlite:///{TEST_DB_PATH}")

from database import create_db_and_tables, engine
from main import app
from models import Job, JobIntelligence, TailoredResume, UserProfile


class PromoteAndSkillBacklogTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        create_db_and_tables()
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls):
        if os.path.exists(TEST_DB_PATH):
            try:
                os.remove(TEST_DB_PATH)
            except OSError:
                pass

    def test_promote_to_master_diff_and_selective_propagation(self):
        with Session(engine) as s:
            profile = s.get(UserProfile, 1)
            profile.full_name = "Test Engineer"
            profile.skills = ["Python", "AWS"]
            profile.experience_blocks = [
                {
                    "role": "Engineering Manager",
                    "company": "HCA Healthcare",
                    "period": "2023 - Present",
                    "bullets": ["Built clinical analytics pipelines."],
                }
            ]
            profile.resume_sections = {
                "summary": "Engineering Manager building cloud systems.",
                "skill_categories": [{"category": "Cloud", "items": ["Python", "AWS"]}],
            }
            s.add(profile)

            job = Job(
                title="Staff Engineer",
                company="Med-metrix",
                location="Remote",
                url="https://www.naukri.com/job-listings-promote-test-1122334455",
                raw_description="Needs Python, AWS, HL7 v2, and CloudWatch.",
                match_score=50,
            )
            s.add(job)
            s.commit()
            s.refresh(job)

            intel = JobIntelligence(
                job_id=job.id,
                extracted_hard_skills=["Python", "AWS", "HL7 v2"],
                matched_skills=["Python", "AWS"],
                missing_skills=["HL7 v2"],
            )
            s.add(intel)

            tr = TailoredResume(
                job_id=job.id,
                job_title=job.title,
                company=job.company,
                tailored_summary="Hands-on Engineering Manager focused on healthcare.",
                tailored_experience=[
                    {
                        "role": "Engineering Manager",
                        "company": "HCA Healthcare",
                        "period": "2023 - Present",
                        "bullets": [
                            "Built clinical analytics pipelines with HL7 v2 ingestion.",
                            "Monitored AWS Lambda services with AWS CloudWatch.",
                        ],
                    }
                ],
                highlighted_skills=["Python", "AWS", "HL7 v2"],
                skill_categories=[{"category": "Cloud", "items": ["Python", "AWS", "HL7 v2"]}],
            )
            s.add(tr)
            s.commit()
            s.refresh(tr)
            resume_id, job_id = tr.id, job.id

        diff_res = self.client.get(f"/api/resumes/{resume_id}/master-diff")
        self.assertEqual(diff_res.status_code, 200)
        diff = diff_res.json()
        self.assertTrue(diff["summary_diff"]["has_change"])
        self.assertEqual(len(diff["bullet_diffs"]), 1)
        self.assertEqual(len(diff["bullet_diffs"][0]["changes"]), 2)
        self.assertEqual(diff["new_skills"][0]["skill"], "HL7 v2")

        # Promote only the modified bullet + HL7 v2 skill (leave summary unchecked)
        promo_res = self.client.post(
            f"/api/resumes/{resume_id}/promote-to-master",
            json={
                "promote_summary": False,
                "promoted_bullets": [
                    {
                        "master_exp_index": 0,
                        "master_bullet_index": 0,
                        "tailored_exp_index": 0,
                        "tailored_bullet_index": 0,
                        "mode": "replace",
                    }
                ],
                "promoted_skills": [{"skill": "HL7 v2", "category": "Cloud"}],
            },
        )
        self.assertEqual(promo_res.status_code, 200)
        promo = promo_res.json()
        self.assertFalse(promo["promoted_summary"])
        self.assertEqual(promo["promoted_bullets_count"], 1)
        self.assertEqual(promo["promoted_skills_count"], 1)
        self.assertGreaterEqual(promo["rescored_jobs_count"], 1)

        # Negative validation: extra="forbid" must return 422
        bad = self.client.post(
            f"/api/resumes/{resume_id}/promote-to-master",
            json={"promote_summary": False, "unexpected_field": True},
        )
        self.assertEqual(bad.status_code, 422)

        self.client.delete(f"/api/jobs/{job_id}")

    def test_skill_backlog_idempotency_sanitization_and_graduation(self):
        r1 = self.client.post(
            "/api/skill-backlog",
            json={
                "skill": "X12 270/271",
                "category": "Healthcare EDI",
                "drop_reason": "Genuine gap",
                "notes": "Read eligibility transaction spec",
                "reference_links": [
                    {"label": "Spec", "url": "https://x12.org/examples"},
                    {"label": "Evil", "url": "javascript:alert(1)"},
                ],
                "source_job": {"job_id": 101, "title": "Staff SWE", "company": "Med-metrix", "url": "https://www.naukri.com/job-101"},
            },
        )
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.json()["action"], "created")
        item = r1.json()["item"]
        item_id = item["id"]
        self.assertEqual(len(item["reference_links"]), 1)
        self.assertEqual(item["reference_links"][0]["url"], "https://x12.org/examples")

        # Case-insensitive duplicate from a second job merges seen_in_jobs
        r2 = self.client.post(
            "/api/skill-backlog",
            json={
                "skill": "x12 270/271",
                "source_job": {"job_id": 102, "title": "Lead SWE", "company": "Optum", "url": "https://www.naukri.com/job-102"},
            },
        )
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(r2.json()["action"], "updated")
        self.assertEqual(r2.json()["item"]["id"], item_id)
        self.assertEqual(r2.json()["item"]["jobs_count"], 2)

        # Update status + graduate to Master Resume
        upd = self.client.put(f"/api/skill-backlog/{item_id}", json={"status": "LEARNING"})
        self.assertEqual(upd.status_code, 200)
        self.assertEqual(upd.json()["item"]["status"], "LEARNING")

        grad = self.client.post(f"/api/skill-backlog/{item_id}/graduate")
        self.assertEqual(grad.status_code, 200)
        self.assertEqual(grad.json()["item"]["status"], "LEARNED")

        # 404 on missing id + 422 on forbidden field
        self.assertEqual(self.client.delete("/api/skill-backlog/999999").status_code, 404)
        self.assertEqual(
            self.client.post("/api/skill-backlog", json={"skill": "Kafka", "extra_bad": 1}).status_code,
            422,
        )
        self.assertEqual(self.client.delete(f"/api/skill-backlog/{item_id}").status_code, 200)


if __name__ == "__main__":
    unittest.main()
