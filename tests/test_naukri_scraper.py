import asyncio
import json
import os
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient

TEST_DB_PATH = "./test_cliff_naukri.db"
os.environ["DATABASE_URL"] = os.getenv("DATABASE_URL", f"sqlite:///{TEST_DB_PATH}")

from database import create_db_and_tables
from main import app, _canonicalize_job_url
from scraper import (
    _clean_job_title,
    _extract_company_from_url_or_title,
    _validate_public_url,
    fetch_and_parse_url,
)


def _mock_httpx_response(url: str, html: str, status_code: int = 200) -> MagicMock:
    resp = MagicMock()
    resp.url = url
    resp.status_code = status_code
    resp.text = html
    resp.content = html.encode("utf-8")
    resp.raise_for_status = MagicMock()
    return resp


class NaukriScraperAndDedupTests(unittest.TestCase):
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

    def test_naukri_canonicalize_url_variants(self):
        expected = "https://www.naukri.com/job-listings-senior-backend-engineer-acme-bengaluru-3-to-6-years-123456789012"
        variants = [
            f"{expected}?src=jobsearchDesk&sid=1700000&xp=1&px=1",
            f"{expected}/#apply",
            "https://m.naukri.com/job-listings-senior-backend-engineer-acme-bengaluru-3-to-6-years-123456789012?src=simJobs",
            "http://naukri.com/job-listings-senior-backend-engineer-acme-bengaluru-3-to-6-years-123456789012/",
        ]
        for raw in variants:
            self.assertEqual(_canonicalize_job_url(raw), expected)

    def test_naukri_job_ingestion_and_url_dedup(self):
        base_url = "https://www.naukri.com/job-listings-staff-python-engineer-razorpay-bengaluru-5-to-9-years-998877665544"
        first_payload = {
            "title": "Staff Python Engineer",
            "company": "Razorpay",
            "location": "Bengaluru",
            "url": f"{base_url}?src=jobsearchDesk&sid=12345&xp=1",
            "raw_description": "Build distributed Python, FastAPI, PostgreSQL, and Kubernetes payment systems at scale.",
            "salary_range": "35-45 Lacs P.A.",
            "source": "Naukri",
        }
        res1 = self.client.post("/api/jobs", json=first_payload)
        self.assertEqual(res1.status_code, 200)
        job1 = res1.json()["job"]
        self.assertEqual(job1["url"], base_url)
        self.assertEqual(job1["company"], "Razorpay")

        second_payload = dict(first_payload)
        second_payload["url"] = (
            "https://m.naukri.com/job-listings-staff-python-engineer-razorpay-bengaluru-5-to-9-years-998877665544/"
        )
        res2 = self.client.post("/api/jobs", json=second_payload)
        self.assertEqual(res2.status_code, 200)
        self.assertEqual(res2.json()["job"]["id"], job1["id"])
        self.assertEqual(res2.json()["job"]["url"], base_url)

        self.client.delete(f"/api/jobs/{job1['id']}")

    def test_naukri_company_and_title_cleaners_exclude_platform_name(self):
        url = "https://www.naukri.com/job-listings-ml-engineer-flipkart-bengaluru-2-to-5-years-112233"
        raw_title = "ML Engineer - Flipkart - Bengaluru - 2 to 5 years | Naukri.com"
        company = _extract_company_from_url_or_title(url, raw_title, og_site_name="Naukri.com")
        self.assertEqual(company, "Flipkart")
        cleaned_title = _clean_job_title(raw_title, company)
        self.assertEqual(cleaned_title, "ML Engineer")

    def test_fetch_and_parse_naukri_json_ld(self):
        url = "https://www.naukri.com/job-listings-backend-engineer-swiggy-bengaluru-3-to-6-years-556677"
        ld_payload = {
            "@context": "https://schema.org",
            "@type": "JobPosting",
            "title": "Senior Backend Engineer",
            "hiringOrganization": {"@type": "Organization", "name": "Swiggy"},
            "jobLocation": [
                {
                    "@type": "Place",
                    "address": {
                        "@type": "PostalAddress",
                        "addressLocality": "Bengaluru",
                        "addressRegion": "Karnataka",
                        "addressCountry": "IN",
                    },
                }
            ],
            "description": (
                "<h2>Job Description</h2>"
                "<p>Design and scale high-throughput Go, Python, and Kafka microservices for real-time food delivery logistics.</p>"
                "<ul><li>3+ years building distributed backend systems</li><li>Strong PostgreSQL and Redis skills</li></ul>"
            ),
        }
        html = (
            "<!doctype html><html><head>"
            "<title>Senior Backend Engineer - Swiggy | Naukri.com</title>"
            "<meta property='og:site_name' content='Naukri.com'/>"
            f"<script type='application/ld+json'>{json.dumps(ld_payload)}</script>"
            "</head><body><div id='root'></div></body></html>"
        )
        mock_client = AsyncMock()
        mock_client.get.return_value = _mock_httpx_response(url, html, 200)

        with patch("scraper.httpx.AsyncClient") as mock_cls:
            mock_cls.return_value.__aenter__.return_value = mock_client
            parsed = asyncio.run(fetch_and_parse_url(url))

        self.assertEqual(parsed["title"], "Senior Backend Engineer")
        self.assertEqual(parsed["company"], "Swiggy")
        self.assertEqual(parsed["location"], "Bengaluru, Karnataka, IN")
        self.assertIn("high-throughput Go, Python, and Kafka", parsed["markdown_description"])

    def test_fetch_and_parse_naukri_dom_css_modules(self):
        url = "https://www.naukri.com/job-listings-data-engineer-cred-bengaluru-4-to-7-years-445566"
        html = (
            "<!doctype html><html><head>"
            "<title>Data Engineer - CRED | Naukri.com</title>"
            "<meta property='og:site_name' content='Naukri.com'/>"
            "</head><body>"
            "<h1 class='styles_jd-header-title__rZwM1'>Lead Data Engineer</h1>"
            "<div class='styles_jd-header-comp-name__MvqAI'><a href='/cred-jobs'>CRED</a></div>"
            "<span class='styles_jhc__location__W_pVs'><a href='/bengaluru'>Bengaluru</a></span>"
            "<div class='styles_JDC__dang-inner-html__h0K4t'>"
            "<p>Build petabyte-scale data pipelines using Apache Spark, Airflow, Python, and Snowflake for financial analytics and real-time fraud detection across millions of members.</p>"
            "</div></body></html>"
        )
        mock_client = AsyncMock()
        mock_client.get.return_value = _mock_httpx_response(url, html, 200)

        with patch("scraper.httpx.AsyncClient") as mock_cls:
            mock_cls.return_value.__aenter__.return_value = mock_client
            parsed = asyncio.run(fetch_and_parse_url(url))

        self.assertEqual(parsed["title"], "Lead Data Engineer")
        self.assertEqual(parsed["company"], "CRED")
        self.assertEqual(parsed["location"], "Bengaluru")
        self.assertIn("Apache Spark, Airflow, Python, and Snowflake", parsed["markdown_description"])

    def test_fetch_and_parse_naukri_spa_shell_raises_extension_hint(self):
        url = "https://www.naukri.com/job-listings-frontend-engineer-zepto-mumbai-2-to-4-years-334455"
        spa_shell = "<!doctype html><html><head><title>Naukri.com</title></head><body><div id='root'></div>" + (" " * 600) + "</body></html>"
        mock_client = AsyncMock()
        mock_client.get.return_value = _mock_httpx_response(url, spa_shell, 200)

        with patch("scraper.httpx.AsyncClient") as mock_cls:
            mock_cls.return_value.__aenter__.return_value = mock_client
            with self.assertRaises(RuntimeError) as ctx:
                asyncio.run(fetch_and_parse_url(url))

        self.assertIn("Chrome Extension", str(ctx.exception))

    def test_fetch_and_parse_naukri_403_block_raises_extension_hint(self):
        url = "https://www.naukri.com/job-listings-devops-engineer-zomato-gurugram-3-to-5-years-223344"
        mock_client = AsyncMock()
        mock_client.get.return_value = _mock_httpx_response(url, "Access Denied", 403)

        with patch("scraper.httpx.AsyncClient") as mock_cls:
            mock_cls.return_value.__aenter__.return_value = mock_client
            with self.assertRaises(RuntimeError) as ctx:
                asyncio.run(fetch_and_parse_url(url))

        self.assertIn("HTTP 403", str(ctx.exception))
        self.assertIn("Chrome Extension", str(ctx.exception))

    def test_ssrf_guard_blocks_private_and_metadata_targets(self):
        blocked_urls = [
            "http://127.0.0.1:8000/api/health",
            "http://localhost/admin",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/internal",
            "http://192.168.1.10/router",
            "file:///etc/passwd",
        ]
        for bad_url in blocked_urls:
            with self.assertRaises(ValueError, msg=f"Expected SSRF block for {bad_url}"):
                _validate_public_url(bad_url)

        res = self.client.post(
            "/api/jobs/from-url",
            json={"url": "http://169.254.169.254/latest/meta-data/", "auto_save": False},
        )
        self.assertEqual(res.status_code, 422)

    def test_naukri_idempotency_skips_llm_and_dedups_slug_drift(self):
        fake_intel = {
            "extracted_hard_skills": ["Python", "FastAPI"],
            "extracted_soft_skills": ["Ownership"],
            "experience_level_required": "Senior",
            "missing_skills": ["FastAPI"],
            "matched_skills": ["Python"],
            "summary": "Backend role.",
            "role_responsibilities": ["Build APIs"],
            "match_score": 78,
        }
        base_payload = {
            "title": "Senior Backend Engineer",
            "company": "PhonePe",
            "location": "Bengaluru",
            "url": "https://www.naukri.com/job-listings-senior-backend-engineer-phonepe-bengaluru-4-to-8-years-776655443322?src=jobsearchDesk",
            "raw_description": "Build reliable high-volume Python and FastAPI payment services.",
            "salary_range": "30-40 Lacs P.A.",
            "source": "Naukri",
        }
        with patch("main.parse_job_intelligence", return_value=fake_intel) as mock_llm:
            r1 = self.client.post("/api/jobs", json=base_payload)
            self.assertEqual(r1.status_code, 200)
            self.assertEqual(r1.json()["action"], "created")
            job_id = r1.json()["job"]["id"]

            # 1. Exact repeat with different tracking params -> unchanged, no second LLM call
            repeat_payload = {
                **base_payload,
                "url": "https://m.naukri.com/job-listings-senior-backend-engineer-phonepe-bengaluru-4-to-8-years-776655443322?src=simJobs",
            }
            r2 = self.client.post("/api/jobs", json=repeat_payload)
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(r2.json()["action"], "unchanged")
            self.assertEqual(r2.json()["job"]["id"], job_id)
            self.assertEqual(mock_llm.call_count, 1)

            # 2. Same Naukri numeric job ID with a drifted URL slug -> still matches the same Job row
            slug_drifted_payload = {
                **base_payload,
                "url": "https://www.naukri.com/job-listings-staff-backend-phonepe-bangalore-776655443322",
            }
            r3 = self.client.post("/api/jobs", json=slug_drifted_payload)
            self.assertEqual(r3.status_code, 200)
            self.assertEqual(r3.json()["action"], "unchanged")
            self.assertEqual(r3.json()["job"]["id"], job_id)
            self.assertEqual(mock_llm.call_count, 1)

            # 3. Genuine JD content change -> updates existing row and re-runs intelligence
            updated_payload = {
                **base_payload,
                "raw_description": "Build reliable high-volume Python, FastAPI, and Kafka payment services.",
            }
            r4 = self.client.post("/api/jobs", json=updated_payload)
            self.assertEqual(r4.status_code, 200)
            self.assertEqual(r4.json()["action"], "updated")
            self.assertEqual(r4.json()["job"]["id"], job_id)
            self.assertEqual(mock_llm.call_count, 2)

        self.client.delete(f"/api/jobs/{job_id}")

    def test_concurrent_insert_integrity_error_recovers_idempotently(self):
        from sqlalchemy.exc import IntegrityError

        url = "https://www.naukri.com/job-listings-platform-engineer-meesho-bengaluru-3-to-6-years-665544332211"
        payload = {
            "title": "Platform Engineer",
            "company": "Meesho",
            "location": "Bengaluru",
            "url": url,
            "raw_description": "Own Kubernetes clusters, Terraform modules, and CI/CD reliability.",
            "source": "Naukri",
        }
        r1 = self.client.post("/api/jobs", json=payload)
        self.assertEqual(r1.status_code, 200)
        job_id = r1.json()["job"]["id"]

        # Simulate a concurrent race: initial lookup misses, INSERT hits IntegrityError, recovery finds existing row
        from main import _find_existing_job_by_url as real_finder

        call_state = {"count": 0}

        def raced_finder(session, canonical_url):
            call_state["count"] += 1
            if call_state["count"] == 1:
                return None
            return real_finder(session, canonical_url)

        with patch("main._find_existing_job_by_url", side_effect=raced_finder):
            r2 = self.client.post("/api/jobs", json=payload)
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(r2.json()["action"], "unchanged")
            self.assertEqual(r2.json()["job"]["id"], job_id)

        self.client.delete(f"/api/jobs/{job_id}")

    def test_naukri_links_reviews_top_skills_and_url_sanitization(self):
        url = "https://www.naukri.com/job-listings-senior-fullstack-med-metrix-remote-5-to-20-years-887766554433"
        payload = {
            "title": "Senior Software Engineer - Fullstack",
            "company": "Med-metrix",
            "location": "Remote",
            "url": url,
            "raw_description": "Build fullstack TypeScript, Node.js, Angular, and AWS serverless healthcare apps.",
            "company_url": "https://www.med-metrix.com",
            "apply_url": "https://careers.med-metrix.com/apply/1234",
            "top_skills": ["TypeScript", "Node.js", "AWS", "Angular", "TypeScript"],
            "company_reviews": {
                "rating": "3.8",
                "review_count": "43 Reviews",
                "reviews_url": "https://www.ambitionbox.com/reviews/med-metrix-reviews",
                "legal_name": "MED-METRIX INTERNATIONAL (INDIA) PRIVATE LIMITED",
                "website_url": "https://www.med-metrix.com",
                "source": "AmbitionBox",
            },
            "source": "Naukri",
        }
        res = self.client.post("/api/jobs", json=payload)
        self.assertEqual(res.status_code, 200)
        job = res.json()["job"]
        job_id = job["id"]
        self.assertEqual(job["company_url"], "https://www.med-metrix.com")
        self.assertEqual(job["apply_url"], "https://careers.med-metrix.com/apply/1234")
        self.assertEqual(job["top_skills"], ["TypeScript", "Node.js", "AWS", "Angular"])
        self.assertEqual(job["company_reviews"]["rating"], "3.8")
        self.assertEqual(job["company_reviews"]["reviews_url"], "https://www.ambitionbox.com/reviews/med-metrix-reviews")

        # Negative security test: javascript: URLs must be stripped to empty
        unsafe_payload = {
            "title": "XSS Guard Role",
            "company": "Test Co",
            "location": "Remote",
            "url": "https://www.naukri.com/job-listings-xss-guard-testco-remote-111122223333",
            "raw_description": "Testing unsafe URL sanitization on Naukri ingestion.",
            "company_url": "javascript:alert(1)",
            "apply_url": "javascript:alert(2)",
            "company_reviews": {
                "rating": "4.0",
                "reviews_url": "javascript:alert(3)",
                "website_url": "data:text/html,<script>alert(4)</script>",
            },
            "source": "Naukri",
        }
        res_unsafe = self.client.post("/api/jobs", json=unsafe_payload)
        self.assertEqual(res_unsafe.status_code, 200)
        unsafe_job = res_unsafe.json()["job"]
        self.assertEqual(unsafe_job["company_url"], "")
        self.assertEqual(unsafe_job["apply_url"], "")
        self.assertNotIn("reviews_url", unsafe_job["company_reviews"])
        self.assertNotIn("website_url", unsafe_job["company_reviews"])

        self.client.delete(f"/api/jobs/{job_id}")
        self.client.delete(f"/api/jobs/{unsafe_job['id']}")


if __name__ == "__main__":
    unittest.main()
