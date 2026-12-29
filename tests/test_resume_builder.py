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

    def test_master_resume_copy_hard_only_keywords_add_deselect_and_copilot(self):
        """Covers all tailored resume page actions: full copy, hard-only ATS, >40 skills, toggle add/remove, presets, copilot."""
        from sqlmodel import Session, select
        from database import engine
        from models import UserProfile

        # Populate Master Resume with 6 roles and 42 skills to test zero truncation + 60-skill cap
        master_experiences = [
            {
                "role": f"Role {i}",
                "company": f"Company {i}",
                "start_date": f"Jan {2020 + i}",
                "end_date": "Present" if i == 5 else f"Dec {2020 + i}",
                "is_current": i == 5,
                "bullets": [f"Built scalable service {i}-{b}." for b in range(4)],
            }
            for i in range(6)
        ]
        forty_two_skills = ["Python", "FastAPI"] + [f"Skill-{i}" for i in range(40)]
        with Session(engine) as s:
            prof = s.exec(select(UserProfile)).first()
            orig_exp = list(prof.experience_blocks or [])
            orig_skills = list(prof.skills or [])
            orig_sections = dict(prof.resume_sections or {})
            prof.experience_blocks = master_experiences
            prof.skills = forty_two_skills
            prof.resume_sections = {
                "summary": "Engineering Manager with 12+ years of experience.",
                "skill_categories": [
                    {"category": "Backend", "items": forty_two_skills[:22]},
                    {"category": "Cloud", "items": forty_two_skills[22:]},
                ],
            }
            s.add(prof)
            s.commit()

        job_id = None
        try:
            mock_intel = {
                "extracted_hard_skills": ["Python", "FastAPI", "Kubernetes", "GraphQL", "Docker"],
                "extracted_soft_skills": ["Business Acumen", "Agility", "Comfort with Ambiguity"],
                "experience_level_required": "Senior",
                "role_responsibilities": ["Build backend systems."],
                "summary": "Backend role.",
                "salary_range": "",
                "workplace_type": "Remote",
            }
            with patch("ai_engine._call_llm_json", return_value=mock_intel):
                res_job = self.client.post(
                    "/api/jobs",
                    json={
                        "title": "Lead Backend Engineer",
                        "company": "TestCorp",
                        "url": "https://www.linkedin.com/jobs/view/tailored-actions-test",
                        "raw_description": "Python, FastAPI, Kubernetes, GraphQL, Docker.",
                    },
                )
            self.assertEqual(res_job.status_code, 200)
            job_id = res_job.json()["job"]["id"]

            # 1. Build Tailored Resume -> exact untruncated copy of Master Resume (all 6 roles, 24 bullets)
            res_gen = self.client.post("/api/ai/tailor-resume", json={"job_id": job_id})
            self.assertEqual(res_gen.status_code, 200)
            draft = res_gen.json()
            resume_id = draft["id"]
            self.assertEqual(len(draft["tailored_experience"]), 6)
            self.assertEqual(sum(len(e["bullets"]) for e in draft["tailored_experience"]), 24)
            # Hard-only ATS: soft skills must NOT appear in missing_keywords
            self.assertNotIn("Business Acumen", draft["missing_keywords"])
            self.assertNotIn("Agility", draft["missing_keywords"])
            self.assertEqual(set(draft["matched_keywords"]), {"Python", "FastAPI"})
            self.assertEqual(set(draft["missing_keywords"]), {"Kubernetes", "GraphQL", "Docker"})
            # All 42 skills preserved (>40 cap)
            self.assertEqual(len(draft["highlighted_skills"]), 42)

            # 2. Add uncovered keywords (Kubernetes, GraphQL) to Backend category -> score lifts
            cats = draft["skill_categories"]
            cats[0]["items"].extend(["Kubernetes", "GraphQL"])
            res_add = self.client.put(f"/api/resumes/{resume_id}", json={"skill_categories": cats})
            self.assertEqual(res_add.status_code, 200)
            added = res_add.json()
            self.assertEqual(len(added["highlighted_skills"]), 44)
            self.assertIn("Kubernetes", added["matched_keywords"])
            self.assertIn("GraphQL", added["matched_keywords"])
            self.assertEqual(added["missing_keywords"], ["Docker"])
            self.assertGreater(added["tailored_match_score"], draft["tailored_match_score"])

            # 3. Deselect GraphQL -> removed from skills and returns to missing_keywords
            cats_removed = [
                {**c, "items": [s for s in c["items"] if s != "GraphQL"]}
                for c in added["skill_categories"]
            ]
            res_deselect = self.client.put(f"/api/resumes/{resume_id}", json={"skill_categories": cats_removed})
            self.assertEqual(res_deselect.status_code, 200)
            deselected = res_deselect.json()
            self.assertIn("GraphQL", deselected["missing_keywords"])
            self.assertLess(deselected["tailored_match_score"], added["tailored_match_score"])

            # 4. Per-bullet refine presets (shorten, quantify, ats_keywords, leadership)
            for preset in ("shorten", "quantify", "ats_keywords", "leadership"):
                with patch("ai_engine._call_llm_json", return_value=None):
                    res_ref = self.client.post(
                        f"/api/resumes/{resume_id}/refine-bullet",
                        json={"exp_index": 0, "bullet_index": 0, "instruction": preset},
                    )
                self.assertEqual(res_ref.status_code, 200)
                self.assertTrue(res_ref.json().get("refined_bullet"))

            # 5. Co-Pilot turn endpoint returns structured suggestions AND never drops untouched roles
            mock_copilot = {
                "assistant_message": "Updated Role 0 and added Docker to Backend skills.",
                "suggested_summary": None,
                "suggested_experience": [
                    {
                        "role": "Role 0",
                        "company": "Company 0",
                        "bullets": ["Built Docker-containerized scalable service 0-0."],
                    }
                ],
                "suggested_skills": ["Docker"],
                "follow_up_questions": ["Want to mention container orchestration in Role 5?"],
            }
            with patch(
                "ai_engine._call_llm_json_with_telemetry",
                return_value=(mock_copilot, {"model": "gemini-2.5-flash", "provider": "vertex"}),
            ):
                res_cp = self.client.post(
                    f"/api/resumes/{resume_id}/copilot",
                    json={"messages": [{"role": "user", "content": "Add Docker"}], "focus_section": "skills"},
                )
            self.assertEqual(res_cp.status_code, 200)
            cp_data = res_cp.json()
            self.assertEqual(cp_data["suggested_skills"], ["Docker"])
            self.assertEqual(cp_data["model_name"], "gemini-2.5-flash")
            # All 6 roles must be preserved even though LLM only returned 1 edited role
            self.assertEqual(len(cp_data["suggested_experience"]), 6)
            self.assertEqual(
                cp_data["suggested_experience"][0]["bullets"],
                ["Built Docker-containerized scalable service 0-0."],
            )
            self.assertEqual(cp_data["suggested_experience"][5]["company"], "Company 5")
        finally:
            if job_id is not None:
                self.client.delete(f"/api/jobs/{job_id}")
            with Session(engine) as s:
                prof = s.exec(select(UserProfile)).first()
                prof.experience_blocks = orig_exp
                prof.skills = orig_skills
                prof.resume_sections = orig_sections
                s.add(prof)
                s.commit()

    def test_audit_upgrades_unbacked_skills_timeline_persona_and_projects(self):
        """Verifies all 4 audit upgrades: unbacked skills, timeline boundary/overlap, EM-vs-IC persona, projects in exports."""
        from resume_normalizer import lint_resume
        from resume_builder import build_resume_docx, build_resume_print_html
        from models import TailoredResume, UserProfile

        exp = [
            {
                "role": "Engineering Manager",
                "company": "HCA Healthcare",
                "start_date": "Jul 2026",
                "end_date": "Present",
                "is_current": True,
                "bullets": ["Lead four engineering teams building Kafka ETL pipelines."],
            },
            {
                "role": "Engineering Manager",
                "company": "OptymEdge",
                "start_date": "Jun 2025",
                "end_date": "Jul 2026",
                "is_current": False,
                "bullets": ["Led 3 engineering teams delivering React healthcare platforms."],
            },
        ]
        skills = [{"category": "AI & Backend", "items": ["React", "Kafka", "Python", "LLMs"]}]

        # 1. Without projects: Python & LLMs flagged as unbacked; Jul 2026 boundary flagged; EM-vs-IC flagged
        warnings = lint_resume(
            exp,
            skill_categories=skills,
            summary="Engineering Manager with 12+ years leading engineering teams.",
            projects=[],
            job_title="Lead Engineer - Multi-Agent Systems",
            job_description="Operate as a Team of One with rapid prototyping and hands-on coding.",
        )
        ids = {w["id"] for w in warnings}
        self.assertIn("unbacked-skills", ids)
        unbacked_msg = next(w["message"] for w in warnings if w["id"] == "unbacked-skills")
        self.assertIn("Python", unbacked_msg)
        self.assertIn("LLMs", unbacked_msg)
        # Same-month boundary (Jul 2026 -> Jul 2026) should NOT trigger a warning
        self.assertNotIn("timeline-boundary-0-1", ids)
        self.assertNotIn("timeline-overlap-0-1", ids)
        self.assertIn("persona-em-vs-ic", ids)

        # 2. Adding a real project backing Python & LLMs clears the unbacked-skills warning
        projects = [
            {
                "name": "CLIFF Career Platform",
                "url": "https://github.com/example/cliff",
                "bullets": ["Built a Python FastAPI backend orchestrating LLMs via Vertex AI."],
            }
        ]
        warnings_with_proj = lint_resume(
            exp,
            skill_categories=skills,
            summary="Engineering Manager.",
            projects=projects,
            job_title="Engineering Manager",
            job_description="Manage engineering teams and direct reports.",
        )
        ids_with_proj = {w["id"] for w in warnings_with_proj}
        self.assertNotIn("unbacked-skills", ids_with_proj)
        self.assertNotIn("persona-em-vs-ic", ids_with_proj)

        # 3. DOCX and HTML exports include Selected Projects and GitHub URL
        profile = UserProfile(
            full_name="Test Candidate",
            email="test@example.com",
            phone="555-0100",
            github_url="https://github.com/example",
            resume_sections={"projects": projects},
        )
        rec = TailoredResume(
            id=99,
            job_id=1,
            job_title="Lead Engineer",
            company="Zealant",
            tailored_summary="Summary.",
            tailored_experience=exp,
            highlighted_skills=["Python", "LLMs"],
            skill_categories=skills,
        )
        docx_bytes = build_resume_docx(profile, rec)
        doc = Document(io.BytesIO(docx_bytes))
        docx_text = "\n".join(p.text for p in doc.paragraphs)
        self.assertIn("Selected Projects", docx_text)
        self.assertIn("CLIFF Career Platform", docx_text)

        html_out = build_resume_print_html(profile, rec)
        self.assertIn("Selected Projects", html_out)
        self.assertIn("CLIFF Career Platform", html_out)
        self.assertIn("github.com/example/cliff", html_out)


if __name__ == "__main__":
    unittest.main()
