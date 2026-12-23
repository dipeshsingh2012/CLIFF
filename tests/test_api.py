import os
import unittest
from unittest.mock import patch
from fastapi.testclient import TestClient

TEST_DB_PATH = "./test_cliff.db"
os.environ["DATABASE_URL"] = os.getenv("DATABASE_URL", f"sqlite:///{TEST_DB_PATH}")

from main import app
from database import create_db_and_tables

class APITestCase(unittest.TestCase):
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


    def test_api_health_check(self):
        response = self.client.get("/api/health")
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["status"], "ok")
        self.assertEqual(data["app"], "CLIFF Backend")

    def test_health_check_alias(self):
        response = self.client.get("/health")
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["status"], "ok")

    def test_signed_upload_url_endpoint_structure(self):
        response = self.client.post("/api/storage/signed-upload-url", json={"filename": "resume.pdf", "content_type": "application/pdf"})
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertIn("mode", data)
        if data["mode"] == "gcs":
            self.assertIn("signed_url", data)
            self.assertIn("object_name", data)
            self.assertIn("bucket_name", data)
        else:
            self.assertEqual(data["mode"], "local")

    def test_upload_status_not_found(self):
        response = self.client.get("/api/profile/upload-status/non-existent-uuid")
        self.assertEqual(response.status_code, 404)

    def test_delete_job_with_intelligence(self):
        # 1. Create a job
        job_payload = {
            "title": "Temporary Job for Deletion",
            "company": "Test Co",
            "url": "https://www.linkedin.com/jobs/view/9999999",
            "raw_description": "A test job to verify foreign key cascade deletion."
        }
        res_create = self.client.post("/api/jobs", json=job_payload)
        self.assertEqual(res_create.status_code, 200)
        job_id = res_create.json()["job"]["id"]

        # 2. Verify Job and JobIntelligence exist
        res_get = self.client.get(f"/api/jobs/{job_id}")
        self.assertEqual(res_get.status_code, 200)

        # 3. Delete the job
        res_delete = self.client.delete(f"/api/jobs/{job_id}")
        self.assertEqual(res_delete.status_code, 200)
        self.assertEqual(res_delete.json()["message"], "Job deleted successfully")

        # 4. Verify Job is gone
        res_after = self.client.get(f"/api/jobs/{job_id}")
        self.assertEqual(res_after.status_code, 404)

    def test_learning_roadmap_by_job_id(self):
        # 1. Create a job
        job_payload = {
            "title": "Cloud Architect",
            "company": "NextGen Cloud",
            "url": "https://www.linkedin.com/jobs/view/8888888",
            "raw_description": "Looking for Cloud Architect with Kubernetes, Terraform, and Go experience."
        }
        res_create = self.client.post("/api/jobs", json=job_payload)
        self.assertEqual(res_create.status_code, 200)
        job_id = res_create.json()["job"]["id"]

        # 2. Call learning-roadmap with only job_id
        res_roadmap = self.client.post("/api/ai/learning-roadmap", json={"job_id": job_id})
        self.assertEqual(res_roadmap.status_code, 200)
        roadmap = res_roadmap.json()
        self.assertIn("overview", roadmap)
        self.assertIn("key_topics", roadmap)
        self.assertTrue(len(roadmap["key_topics"]) > 0)

    def test_lms_track_quiz_and_graduation(self):
        # 1. Create a job with clear skill gaps
        job_payload = {
            "title": "Senior Distributed Systems Engineer",
            "company": "Fintech Global",
            "url": "https://www.linkedin.com/jobs/view/7777777",
            "raw_description": "We are seeking a Senior Distributed Systems Engineer skilled in Apache Kafka, Rust, and High-Throughput Event Streaming.",
            "company_industry": "Financial Services",
            "company_size": "5,001-10,000 employees",
            "seniority_level": "Senior"
        }
        res_create = self.client.post("/api/jobs", json=job_payload)
        self.assertEqual(res_create.status_code, 200)
        job_id = res_create.json()["job"]["id"]

        # 2. Generate LMS track for this job
        res_track = self.client.post(f"/api/lms/jobs/{job_id}/generate-track")
        self.assertEqual(res_track.status_code, 200)
        track_data = res_track.json()
        self.assertIn("modules", track_data)
        self.assertTrue(len(track_data["modules"]) > 0)
        module = track_data["modules"][0]
        module_id = module["id"]
        self.assertIn("reading_markdown", module)
        self.assertIn("quiz_questions", module)
        self.assertEqual(len(module["quiz_questions"]), 3)
        self.assertEqual(module["status"], "NOT_STARTED")

        # 3. Retrieve single module detail
        res_mod = self.client.get(f"/api/lms/modules/{module_id}")
        self.assertEqual(res_mod.status_code, 200)
        self.assertEqual(res_mod.json()["id"], module_id)

        # 4. Submit failing quiz answers (all wrong)
        wrong_answers = [-1, -1, -1]
        res_fail = self.client.post(f"/api/lms/modules/{module_id}/submit-quiz", json={"answers": wrong_answers})
        self.assertEqual(res_fail.status_code, 200)
        fail_data = res_fail.json()
        self.assertEqual(fail_data["score"], 0)
        self.assertFalse(fail_data["passed"])
        self.assertEqual(fail_data["status"], "IN_PROGRESS")

        # 5. Submit 100% correct answers
        correct_answers = [q["correct_index"] for q in module["quiz_questions"]]
        res_pass = self.client.post(f"/api/lms/modules/{module_id}/submit-quiz", json={"answers": correct_answers})
        self.assertEqual(res_pass.status_code, 200)
        pass_data = res_pass.json()
        self.assertEqual(pass_data["score"], 100)
        self.assertTrue(pass_data["passed"])
        self.assertEqual(pass_data["status"], "MASTERED")

        # 6. Graduate the skill into the user profile
        res_grad = self.client.post(f"/api/lms/modules/{module_id}/graduate")
        self.assertEqual(res_grad.status_code, 200)
        grad_data = res_grad.json()
        self.assertIn("graduated_skill", grad_data)
        self.assertIn(module["skill_gap"], grad_data["all_skills"])

        # 7. Check LMS modules list reflects mastered count
        res_list = self.client.get(f"/api/lms/jobs/{job_id}/modules")
        self.assertEqual(res_list.status_code, 200)
        self.assertGreaterEqual(res_list.json()["mastered_modules"], 1)

        # 8. Clean up / cascade delete job with learning modules
        res_del = self.client.delete(f"/api/jobs/{job_id}")
        self.assertEqual(res_del.status_code, 200)

    def test_jobs_from_url_validation(self):
        # Missing or invalid scheme
        res = self.client.post("/api/jobs/from-url", json={"url": "not-a-url"})
        self.assertEqual(res.status_code, 400)

    def test_jobs_from_url_success(self):
        from unittest.mock import patch, AsyncMock
        mock_scraped = {
            "url": "https://careers.google.com/jobs/results/12345",
            "title": "Staff Reliability Engineer",
            "company": "Google",
            "location": "Mountain View, CA",
            "markdown_description": "We are seeking a Staff Reliability Engineer to oversee large-scale distributed Kubernetes clusters.\n\nRequirements:\n- Python and Go\n- Distributed Systems\n- Kubernetes",
            "raw_title": "Staff Reliability Engineer - Google",
            "source": "URL Scraper"
        }
        with patch("main.fetch_and_parse_url", new=AsyncMock(return_value=mock_scraped)):
            res = self.client.post("/api/jobs/from-url", json={"url": "https://careers.google.com/jobs/results/12345", "auto_save": True})
            self.assertEqual(res.status_code, 200)
            data = res.json()
            self.assertTrue(data["success"])
            self.assertEqual(data["scraped"]["company"], "Google")
            self.assertEqual(data["scraped"]["title"], "Staff Reliability Engineer")
            self.assertIn("job", data)
            self.assertIsNotNone(data["job"])
            job_id = data["job"]["id"]

            # Verify proxy reader endpoint
            proxy_res = self.client.get("/api/proxy?url=https://careers.google.com/jobs/results/12345&mode=reader")
            self.assertEqual(proxy_res.status_code, 200)
            self.assertIn("Staff Reliability Engineer", proxy_res.text)
            self.assertIn("CLIFF Clean Reader", proxy_res.text)

            # Cleanup created job
            del_res = self.client.delete(f"/api/jobs/{job_id}")
            self.assertEqual(del_res.status_code, 200)

    def test_ashby_job_ingestion_and_application_url_dedup(self):
        base_url = "https://jobs.ashbyhq.com/The%20Agency%20Fund/278d859d-7b09-4d11-8fae-6fef45ab2b01"
        app_url = f"{base_url}/application?utm_source=linkedin"
        payload = {
            "title": "AI / ML Engineer",
            "company": "The Agency Fund",
            "location": "Remote",
            "url": base_url,
            "raw_description": "Build scalable Python and FastAPI pipelines for social impact organizations.",
            "source": "Ashby",
        }
        res1 = self.client.post("/api/jobs", json=payload)
        self.assertEqual(res1.status_code, 200)
        job_id = res1.json()["job"]["id"]
        self.assertEqual(res1.json()["job"]["source"], "Ashby")
        self.assertEqual(res1.json()["job"]["url"], base_url)

        # Ingesting from /application tab with query params must upsert the same Job row
        res2 = self.client.post("/api/jobs", json={**payload, "url": app_url})
        self.assertEqual(res2.status_code, 200)
        self.assertEqual(res2.json()["job"]["id"], job_id)
        self.assertEqual(res2.json()["job"]["url"], base_url)

        # Cleanup
        self.assertEqual(self.client.delete(f"/api/jobs/{job_id}").status_code, 200)

    def test_rippling_job_ingestion_and_url_dedup(self):
        base_url = "https://ats.rippling.com/forbes-advisor/jobs/6fc866b2-6fe1-4add-b45a-baef0ea1dba2"
        src_url = f"{base_url}?src=LinkedIn"
        apply_url = f"{base_url}/apply?src=LinkedIn"
        payload = {
            "title": "Senior Software Engineer",
            "company": "Forbes Advisor",
            "location": "Remote, US",
            "url": src_url,
            "raw_description": "Build scalable web platforms and APIs in Python and React for Forbes Advisor.",
            "source": "Rippling",
        }
        res1 = self.client.post("/api/jobs", json=payload)
        self.assertEqual(res1.status_code, 200)
        job_id = res1.json()["job"]["id"]
        self.assertEqual(res1.json()["job"]["source"], "Rippling")
        self.assertEqual(res1.json()["job"]["url"], base_url)

        # Ingesting from /apply route with tracking query params must upsert the same Job row
        res2 = self.client.post("/api/jobs", json={**payload, "url": apply_url})
        self.assertEqual(res2.status_code, 200)
        self.assertEqual(res2.json()["job"]["id"], job_id)
        self.assertEqual(res2.json()["job"]["url"], base_url)

        # Cleanup
        self.assertEqual(self.client.delete(f"/api/jobs/{job_id}").status_code, 200)

    def test_rippling_scraper_company_extraction(self):
        from backend.scraper import _extract_company_from_url_or_title

        url = "https://ats.rippling.com/forbes-advisor/jobs/6fc866b2-6fe1-4add-b45a-baef0ea1dba2?src=LinkedIn"
        company = _extract_company_from_url_or_title(
            url=url,
            title="Senior Software Engineer",
            og_site_name="Rippling",
        )
        self.assertEqual(company, "Forbes Advisor")

    def test_tailor_resume_keeps_current_designation_in_summary(self):
        from backend.ai_engine import tailor_resume

        with patch("backend.ai_engine._call_llm_json", return_value=None):
            result = tailor_resume(
                master_resume="Senior Backend Engineer building distributed Python APIs.",
                job_title="Principal Solutions Architect",
                company="Forbes Advisor",
                job_description="We need a Principal Solutions Architect with Python and FastAPI expertise.",
                matched_skills=["Python", "FastAPI"],
                missing_skills=["Terraform"],
                experience_blocks=[
                    {
                        "role": "Senior Backend Engineer",
                        "company": "Acme Corp",
                        "start_date": "Jan 2023",
                        "end_date": "Present",
                        "is_current": True,
                        "bullets": ["Build distributed Python and FastAPI microservices handling 10k RPS."],
                    }
                ],
            )
        summary = result.get("tailored_summary", "")
        self.assertIn("Senior Backend Engineer", summary)
        self.assertNotIn("Principal Solutions Architect", summary)

    def test_tailor_resume_forbids_metric_placeholders(self):
        from backend.ai_engine import tailor_resume

        captured = {}

        def _fake_llm(prompt, **_kwargs):
            captured["prompt"] = prompt
            return None

        with patch("backend.ai_engine._call_llm_json", side_effect=_fake_llm):
            result = tailor_resume(
                master_resume="Engineering Manager leading platform teams.",
                job_title="Engineering Manager",
                company="SyncVR Medical",
                job_description="Lead healthcare engineering teams.",
                matched_skills=["Engineering Management"],
                missing_skills=["Unity"],
                experience_blocks=[],
            )

        self.assertIn("ZERO PLACEHOLDERS & ZERO FORCED METRICS", captured.get("prompt", ""))
        all_bullets = [
            bullet
            for exp in result.get("tailored_experience", [])
            for bullet in (exp.get("bullets") or [])
        ]
        for bullet in all_bullets:
            self.assertNotIn("[X%]", bullet)
            self.assertNotIn("[X]", bullet)

    def test_resume_copilot_endpoint_happy_path_and_validation(self):
        # 1. Create a job and tailored resume
        job_res = self.client.post(
            "/api/jobs",
            json={
                "title": "Staff Platform Engineer",
                "company": "Forbes Advisor",
                "location": "Remote",
                "url": "https://ats.rippling.com/forbes-advisor/jobs/copilot-test-job",
                "raw_description": "Build scalable Python, FastAPI, and Kubernetes platform services.",
                "source": "Rippling",
            },
        )
        self.assertEqual(job_res.status_code, 200)
        job_id = job_res.json()["job"]["id"]

        with patch("backend.ai_engine._call_llm_json", return_value=None):
            tailor_res = self.client.post("/api/ai/tailor-resume", json={"job_id": job_id})
            self.assertEqual(tailor_res.status_code, 200)
            resume_id = tailor_res.json()["id"]

            # 2. Happy path: ask Co-Pilot to keep current designation in summary
            cp_res = self.client.post(
                f"/api/resumes/{resume_id}/copilot",
                json={
                    "messages": [{"role": "user", "content": "Keep my current title in the summary"}],
                    "focus_section": "summary",
                },
            )
            self.assertEqual(cp_res.status_code, 200)
            cp_data = cp_res.json()
            self.assertTrue(cp_data.get("assistant_message"))
            self.assertTrue(cp_data.get("suggested_summary"))
            self.assertNotIn("Staff Platform Engineer", cp_data["suggested_summary"])

            # 2b. Full-resume awareness: ask Co-Pilot to remove [X%] placeholders from current_experience
            cp_exp_res = self.client.post(
                f"/api/resumes/{resume_id}/copilot",
                json={
                    "messages": [{"role": "user", "content": "Remove the metric placeholders I dont have across all roles"}],
                    "focus_section": "general",
                    "current_experience": [
                        {
                            "role": "Engineering Manager",
                            "company": "Acme Tech",
                            "start_date": "Jan 2022",
                            "end_date": "Present",
                            "is_current": True,
                            "period": "Jan 2022 - Present",
                            "bullets": ["Lead hands-on platform architecture improving throughput by [X%]."],
                            "original_bullets": ["Led platform architecture."],
                            "skills_used": ["Python", "React"],
                        }
                    ],
                },
            )
            self.assertEqual(cp_exp_res.status_code, 200)
            cp_exp_data = cp_exp_res.json()
            self.assertTrue(cp_exp_data.get("suggested_experience"))
            updated_bullet = cp_exp_data["suggested_experience"][0]["bullets"][0]
            self.assertNotIn("[X%]", updated_bullet)
            self.assertEqual(cp_exp_data["suggested_experience"][0]["original_bullets"], ["Led platform architecture."])

        # 3. Negative validation: 404 for unknown resume_id
        not_found = self.client.post(
            "/api/resumes/999999/copilot",
            json={"messages": [{"role": "user", "content": "Hello copilot"}]},
        )
        self.assertEqual(not_found.status_code, 404)

        # 4. Negative validation: 422 for extra forbidden field
        bad_req = self.client.post(
            f"/api/resumes/{resume_id}/copilot",
            json={
                "messages": [{"role": "user", "content": "Hello copilot"}],
                "unexpected_field": True,
            },
        )
        self.assertEqual(bad_req.status_code, 422)

        # Cleanup
        self.assertEqual(self.client.delete(f"/api/jobs/{job_id}").status_code, 200)

    def test_cover_letter_persistence_lifecycle_and_validation(self):
        job_res = self.client.post(
            "/api/jobs",
            json={
                "title": "Engineering Manager",
                "company": "SyncVR Medical",
                "location": "India",
                "url": "https://www.linkedin.com/jobs/view/cover-letter-persist-test/",
                "raw_description": "Lead healthcare engineering teams building VR medical platforms.",
                "source": "LinkedIn",
            },
        )
        self.assertEqual(job_res.status_code, 200)
        job_id = job_res.json()["job"]["id"]

        # 1. Missing before generation -> 404
        self.assertEqual(self.client.get(f"/api/jobs/{job_id}/cover-letter").status_code, 404)

        mock_generated = {
            "subject_line": "Application: Engineering Manager - SyncVR Medical",
            "cover_letter": "Dear SyncVR Medical team,\n\nI lead healthcare engineering teams.",
            "recruiter_dm": "Hi! Excited about the Engineering Manager role at SyncVR Medical.",
            "key_hooks": ["Healthcare leadership", "AI integration"],
        }

        # 2. Generate & persist v1
        with patch("main.generate_cover_letter", return_value=mock_generated):
            gen_res = self.client.post(
                "/api/ai/cover-letter",
                json={"job_id": job_id, "tone": "Executive & Strategic"},
            )
        self.assertEqual(gen_res.status_code, 200)
        v1 = gen_res.json()
        self.assertEqual(v1["job_id"], job_id)
        self.assertEqual(v1["version"], 1)
        self.assertEqual(v1["tone"], "Executive & Strategic")
        self.assertEqual(v1["cover_letter"], mock_generated["cover_letter"])

        # 3. GET returns persisted v1
        get_res = self.client.get(f"/api/jobs/{job_id}/cover-letter")
        self.assertEqual(get_res.status_code, 200)
        self.assertEqual(get_res.json()["id"], v1["id"])
        self.assertEqual(get_res.json()["version"], 1)

        # 4. Regenerate increments to v2
        with patch("main.generate_cover_letter", return_value={**mock_generated, "cover_letter": "Updated v2 body"}):
            regen_res = self.client.post(
                "/api/ai/cover-letter",
                json={"job_id": job_id, "tone": "Confident & Professional"},
            )
        self.assertEqual(regen_res.status_code, 200)
        self.assertEqual(regen_res.json()["version"], 2)
        self.assertEqual(regen_res.json()["cover_letter"], "Updated v2 body")

        # 5. PUT inline edit increments to v3
        put_res = self.client.put(
            f"/api/jobs/{job_id}/cover-letter",
            json={"subject_line": "Custom Subject", "cover_letter": "Edited v3 body"},
        )
        self.assertEqual(put_res.status_code, 200)
        self.assertEqual(put_res.json()["version"], 3)
        self.assertEqual(put_res.json()["subject_line"], "Custom Subject")
        self.assertEqual(put_res.json()["cover_letter"], "Edited v3 body")

        # 6. Export DOCX & Print HTML (and 400/404 negative checks)
        docx_res = self.client.get(f"/api/jobs/{job_id}/cover-letter/export?format=docx")
        self.assertEqual(docx_res.status_code, 200)
        self.assertIn("wordprocessingml", docx_res.headers.get("content-type", ""))
        self.assertGreater(len(docx_res.content), 1000)

        html_res = self.client.get(f"/api/jobs/{job_id}/cover-letter/export?format=html")
        self.assertEqual(html_res.status_code, 200)
        self.assertIn("Edited v3 body", html_res.text)
        self.assertIn("window.print()", html_res.text)

        self.assertEqual(self.client.get(f"/api/jobs/{job_id}/cover-letter/export?format=pdf").status_code, 400)
        self.assertEqual(self.client.get("/api/jobs/999999/cover-letter/export?format=docx").status_code, 404)

        # 7. Negative validation: extra forbidden field -> 422; unknown job -> 404
        bad_put = self.client.put(
            f"/api/jobs/{job_id}/cover-letter",
            json={"cover_letter": "x", "unexpected_field": True},
        )
        self.assertEqual(bad_put.status_code, 422)
        self.assertEqual(self.client.put("/api/jobs/999999/cover-letter", json={"cover_letter": "x"}).status_code, 404)

        # 7. Cascade delete removes persisted cover letter
        self.assertEqual(self.client.delete(f"/api/jobs/{job_id}").status_code, 200)
        self.assertEqual(self.client.get(f"/api/jobs/{job_id}/cover-letter").status_code, 404)

if __name__ == "__main__":
    unittest.main()




