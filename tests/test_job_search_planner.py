"""Offline-safe unit & API tests for Multi-Site AI Job Discovery (planner & ranker)."""

import os
import unittest
from unittest.mock import patch

os.environ["DATABASE_URL"] = "sqlite:///./test_job_search_planner.db"
os.environ["USE_VERTEX_AI"] = "false"
os.environ["GEMINI_API_KEY"] = ""

from fastapi.testclient import TestClient  # noqa: E402
from sqlmodel import Session  # noqa: E402

from database import create_db_and_tables, engine  # noqa: E402
from main import app  # noqa: E402
from models import Job  # noqa: E402


class JobSearchPlannerTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        create_db_and_tables()
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls):
        engine.dispose()
        if os.path.exists("./test_job_search_planner.db"):
            os.remove("./test_job_search_planner.db")

    def test_plan_job_search_all_six_sites_healthcare_industry_split(self):
        mock_llm_out = {
            "intent_summary": "Targeting Data Analyst roles at Healthcare & Pharma companies in Bengaluru.",
            "parsed_criteria": {
                "keywords": ["Data Analyst"],
                "location": "Bengaluru",
                "experience_min_years": 2,
                "experience_max_years": 5,
                "work_modes": ["hybrid"],
                "freshness_days": 7,
                "industries": ["Medical Services / Hospital", "Pharmaceutical & Life Sciences"],
                "departments": [],
                "company_types": [],
                "exclude_terms": [],
            },
            "site_overrides": [
                {
                    "site": "naukri",
                    "keywords": ["Data Analyst"],
                    "dom_filters": [
                        {
                            "group": "Industry",
                            "labels": ["Medical Services / Hospital", "Pharmaceutical & Life Sciences"],
                        }
                    ],
                    "notes": "Filtered by Industry rather than Department.",
                }
            ],
        }
        mock_telemetry = {
            "provider": "vertex_ai",
            "model": "gemini-3-flash",
            "requested_model": "gemini-3-flash",
            "error": None,
        }
        with patch("job_search_planner._call_llm_json_with_telemetry", return_value=(mock_llm_out, mock_telemetry)):
            res = self.client.post(
                "/api/ai/plan-job-search",
                json={
                    "query": "Data analyst roles in healthcare or pharma in Bengaluru, 2-5 yrs, hybrid, last 7 days",
                    "sites": ["naukri", "linkedin", "indeed", "foundit", "wellfound", "instahyre"],
                    "use_profile_context": True,
                },
            )
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertEqual(body["provider"], "vertex_ai")
        self.assertEqual(len(body["site_plans"]), 6)

        by_site = {p["site"]: p for p in body["site_plans"]}
        self.assertIn("https://www.naukri.com/data-analyst-jobs-in-bengaluru", by_site["naukri"]["search_url"])
        self.assertIn("jobAge=7", by_site["naukri"]["search_url"])
        self.assertIn("wfhType=3", by_site["naukri"]["search_url"])
        self.assertEqual(by_site["naukri"]["dom_filters"][0]["group"], "Industry")
        self.assertTrue(by_site["linkedin"]["search_url"].startswith("https://www.linkedin.com/jobs/search/?"))
        self.assertTrue(by_site["indeed"]["search_url"].startswith("https://in.indeed.com/jobs?"))
        self.assertTrue(by_site["foundit"]["search_url"].startswith("https://www.foundit.in/srp/results?"))
        self.assertTrue(by_site["wellfound"]["search_url"].startswith("https://wellfound.com/role/"))
        self.assertTrue(by_site["instahyre"]["search_url"].startswith("https://www.instahyre.com/search-jobs/?"))

    def test_plan_job_search_returns_503_vertex_error_without_silent_fallback(self):
        err_telemetry = {
            "provider": "vertex_error",
            "model": None,
            "requested_model": "gemini-3-flash",
            "error": "Vertex AI unavailable",
        }
        with patch("job_search_planner._call_llm_json_with_telemetry", return_value=(None, err_telemetry)):
            res = self.client.post(
                "/api/ai/plan-job-search",
                json={"query": "Clinical research coordinator in Pune", "sites": ["naukri"]},
            )
        self.assertEqual(res.status_code, 503)
        body = res.json()
        self.assertEqual(body["provider"], "vertex_error")
        self.assertEqual(body["error"], "vertex_error")

    def test_rank_discovered_jobs_sorts_and_flags_already_tracked(self):
        tracked_url = "https://www.naukri.com/job-listings-healthcare-analyst-apollo-12345"
        with Session(engine) as session:
            existing = Job(
                title="Healthcare Analyst",
                company="Apollo",
                location="Bengaluru",
                url=tracked_url,
                raw_description="Healthcare SQL analytics",
            )
            session.add(existing)
            session.commit()

        mock_rank = {
            "rankings": [
                {"index": 0, "relevance_score": 88, "recommended": True, "fit_reason": "Hospital analytics role."},
                {"index": 1, "relevance_score": 95, "recommended": True, "fit_reason": "Exact pharma ops match."},
                {"index": 2, "relevance_score": 25, "recommended": False, "fit_reason": "Generic outbound sales."},
            ]
        }
        mock_telemetry = {
            "provider": "vertex_ai",
            "model": "gemini-3-flash",
            "requested_model": "gemini-3-flash",
            "error": None,
        }
        cards = [
            {
                "url": f"{tracked_url}?src=jobsearchDesk",
                "site": "naukri",
                "title": "Healthcare Analyst",
                "company": "Apollo",
            },
            {
                "url": "https://www.linkedin.com/jobs/view/999888777/",
                "site": "linkedin",
                "title": "Pharma Operations Analyst",
                "company": "Cipla",
            },
            {
                "url": "https://in.indeed.com/viewjob?jk=abc123",
                "site": "indeed",
                "title": "Telesales Executive",
                "company": "Generic BPO",
            },
        ]
        with patch("job_search_planner._call_llm_json_with_telemetry", return_value=(mock_rank, mock_telemetry)):
            res = self.client.post(
                "/api/ai/rank-discovered-jobs",
                json={"query": "Healthcare analytics or pharma ops", "cards": cards},
            )
        self.assertEqual(res.status_code, 200, res.text)
        ranked = res.json()["ranked_jobs"]
        self.assertEqual([r["relevance_score"] for r in ranked], [95, 88, 25])
        tracked_item = next(r for r in ranked if "apollo-12345" in r["url"])
        self.assertTrue(tracked_item["already_tracked"])
        self.assertFalse(ranked[0]["already_tracked"])

    def test_validation_rejects_extra_fields_invalid_site_and_unsafe_urls(self):
        # Extra forbidden field
        res_extra = self.client.post(
            "/api/ai/plan-job-search",
            json={"query": "Healthcare analyst", "sites": ["naukri"], "unexpected": True},
        )
        self.assertEqual(res_extra.status_code, 422)

        # Invalid site enum
        res_site = self.client.post(
            "/api/ai/plan-job-search",
            json={"query": "Healthcare analyst", "sites": ["unknown_board"]},
        )
        self.assertEqual(res_site.status_code, 422)

        # Query too short
        res_short = self.client.post(
            "/api/ai/plan-job-search",
            json={"query": "hi", "sites": ["naukri"]},
        )
        self.assertEqual(res_short.status_code, 422)

        # Non-http(s) card URL
        res_js_url = self.client.post(
            "/api/ai/rank-discovered-jobs",
            json={
                "query": "Healthcare analyst",
                "cards": [
                    {
                        "url": "javascript:alert(1)",
                        "site": "naukri",
                        "title": "Bad Card",
                    }
                ],
            },
        )
        self.assertEqual(res_js_url.status_code, 422)


if __name__ == "__main__":
    unittest.main()
