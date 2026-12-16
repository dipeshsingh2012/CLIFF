"""Offline-safe unit tests for CLIFF Resume Normalizer, Schemas, Linter & Exporters."""

import io
import os
import unittest

os.environ["DATABASE_URL"] = os.getenv("DATABASE_URL", "sqlite:///./test_cliff.db")

from docx import Document

from master_resume import build_master_resume_docx, build_master_resume_print_html
from models import TailoredResume, UserProfile
from resume_builder import (
    build_resume_docx,
    build_resume_print_html,
    format_ats_link_text,
    normalize_href,
)
from resume_normalizer import (
    compute_total_experience_years,
    enforce_recency_bullet_budget,
    extract_missing_metrics,
    flatten_skill_categories,
    lint_resume,
    merge_skills_into_base_categories,
    normalize_numeric_ranges,
    normalize_resume_date,
    normalize_skill_categories,
    normalize_tailored_resume,
    sync_summary_experience_years,
)
from resume_schemas import LintIssue, ResumeSchema


class ResumeNormalizerTestCase(unittest.TestCase):
    def test_skill_alias_canonicalization_cross_category_dedupe_and_caps(self):
        raw_categories = [
            {
                "category": "Languages & Frameworks",
                "items": ["React.js", "React", "Golang", "Go Services", "Server-Side Rendering (SSR)", "SSR"],
            },
            {
                "category": "Cloud & Infrastructure",
                "items": ["AWS S3", "Amazon S3", "k8s", "Kubernetes", "react.js", "Go"],
            },
            {"category": "AI & Data", "items": ["LLM", "Large Language Models", "PyTorch"]},
            {"category": "Leadership & Delivery", "items": ["Technical Leadership", "Agile"]},
            {"category": "Databases & Storage", "items": ["Postgres", "PostgreSQL", "Redis"]},
            {"category": "Overflow Category", "items": ["Terraform", "Docker"]},
        ]
        normalized = normalize_skill_categories(raw_categories)
        # Capped at 5 categories
        self.assertEqual(len(normalized), 5)

        flat = flatten_skill_categories(normalized)
        # Canonicalized & globally deduplicated
        self.assertIn("React", flat)
        self.assertIn("Go", flat)
        self.assertIn("S3", flat)
        self.assertIn("SSR", flat)
        self.assertIn("Kubernetes", flat)
        self.assertIn("PostgreSQL", flat)
        self.assertIn("LLMs", flat)
        self.assertNotIn("React.js", flat)
        self.assertNotIn("Golang", flat)
        self.assertNotIn("Go Services", flat)
        self.assertNotIn("AWS S3", flat)
        self.assertEqual(len(flat), len({s.lower() for s in flat}))

        # Hard cap at 40 total skills
        many_skills = [{"category": "All", "items": [f"Skill{i}" for i in range(60)]}]
        capped = normalize_skill_categories(many_skills)
        self.assertEqual(len(flatten_skill_categories(capped)), 40)

    def test_date_standardization_mmm_yyyy(self):
        self.assertEqual(normalize_resume_date("27th July, 2026"), "Jul 2026")
        self.assertEqual(normalize_resume_date("July 27, 2026"), "Jul 2026")
        self.assertEqual(normalize_resume_date("2022-03"), "Mar 2022")
        self.assertEqual(normalize_resume_date("2022-03-15"), "Mar 2022")
        self.assertEqual(normalize_resume_date("09/2021"), "Sep 2021")
        self.assertEqual(normalize_resume_date("Sept 2023"), "Sep 2023")
        self.assertEqual(normalize_resume_date("current"), "Present")
        self.assertEqual(normalize_resume_date("Present"), "Present")
        self.assertEqual(normalize_resume_date("2019"), "2019")
        self.assertEqual(normalize_resume_date(""), "")

    def test_recency_bullet_budget_caps(self):
        eight_bullets = [f"Bullet {i}" for i in range(8)]

        # Current role -> max 6
        cur_trimmed, cur_cap = enforce_recency_bullet_budget(
            eight_bullets, "Present", is_current=True, reference_year=2026
        )
        self.assertEqual(cur_cap, 6)
        self.assertEqual(len(cur_trimmed), 6)

        # Ended 3 years ago (2023) -> max 6
        recent_trimmed, recent_cap = enforce_recency_bullet_budget(
            eight_bullets, "Jun 2023", is_current=False, reference_year=2026
        )
        self.assertEqual(recent_cap, 6)
        self.assertEqual(len(recent_trimmed), 6)

        # Ended 6 years ago (2020) -> max 3
        mid_trimmed, mid_cap = enforce_recency_bullet_budget(
            eight_bullets, "Dec 2020", is_current=False, reference_year=2026
        )
        self.assertEqual(mid_cap, 3)
        self.assertEqual(len(mid_trimmed), 3)

        # Ended 10 years ago (2016) -> max 2
        old_trimmed, old_cap = enforce_recency_bullet_budget(
            eight_bullets, "May 2016", is_current=False, reference_year=2026
        )
        self.assertEqual(old_cap, 2)
        self.assertEqual(len(old_trimmed), 2)

    def test_lint_resume_casing_tense_education_and_metrics(self):
        experience = [
            {
                "role": "Engineering Manager",
                "company": "HealthTech",
                "start_date": "Jan 2024",
                "end_date": "Present",
                "is_current": True,
                "bullets": [
                    "Lead platform architecture for FastAPI, PostgreSQL, and LLMs with 99.99% uptime.",
                    "Leads cross-functional HEalthcare teams to reduce costs by [$X] and latency by [X%].",
                    "Drove quarterly roadmap planning across 4 squads.",
                ],
            },
            {
                "role": "Senior Engineer",
                "company": "OldCorp",
                "start_date": "Jan 2019",
                "end_date": "Dec 2023",
                "is_current": False,
                "bullets": [
                    "Build microservices using PyTorch and GraphQL.",
                    "Architected event pipelines handling 2M events/day.",
                ],
            },
        ]
        education = [
            {"school": "State University", "degree": "B.S. Computer Science", "end_date": ""},
        ]

        warnings = lint_resume(experience, education=education, reference_year=2026)
        categories = {w["category"] for w in warnings}
        messages = " ".join(w["message"] for w in warnings)

        # Catches casing typo 'HEalthcare', ignores FastAPI / PostgreSQL / LLMs / PyTorch / GraphQL
        self.assertIn("casing", categories)
        self.assertIn("HEalthcare", messages)
        self.assertNotIn("FastAPI", messages)
        self.assertNotIn("PostgreSQL", messages)
        self.assertNotIn("PyTorch", messages)

        # Catches third-person 'Leads', past-tense 'Drove' in current role, present-tense 'Build' in past role
        self.assertIn("tense", categories)
        self.assertIn("Leads", messages)
        self.assertIn("Drove", messages)
        self.assertIn("Build", messages)

        # Catches missing metric placeholders & missing education graduation year
        self.assertIn("metrics", categories)
        self.assertIn("[$X]", messages)
        self.assertIn("[X%]", messages)
        self.assertIn("education", categories)
        self.assertIn("graduation year", messages)

        self.assertEqual(extract_missing_metrics("Cut latency by [X ms] saving [$X]."), ["[X ms]", "[$X]"])

    def test_pydantic_resume_schema_and_categorized_exports(self):
        schema_obj = ResumeSchema.model_validate({
            "tailored_summary": "Staff Engineer specializing in distributed backends.",
            "skills": [
                {"category": "Languages & Frameworks", "items": ["Python", "Golang", "Go Services"]},
                {"category": "Cloud & Infrastructure", "items": ["AWS S3", "Kubernetes"]},
            ],
            "experience": [
                {
                    "role": "Staff Engineer",
                    "company": "ScaleGrid",
                    "start_date": "15th March, 2022",
                    "end_date": "Present",
                    "is_current": True,
                    "bullets": [
                        {"text": "Lead distributed APIs cutting p99 latency by [X%].", "missing_metrics": ["[X%]"]},
                    ],
                    "original_bullets": ["Built distributed APIs."],
                }
            ],
            "match_strategy_notes": "Emphasize Go and Kubernetes production scale.",
        })
        normalized = normalize_tailored_resume(schema_obj.model_dump(), reference_year=2026)
        self.assertEqual(normalized["tailored_experience"][0]["start_date"], "Mar 2022")
        self.assertEqual(normalized["tailored_experience"][0]["end_date"], "Present")
        self.assertTrue(normalized["tailored_experience"][0]["is_current"])
        self.assertEqual(
            normalized["tailored_experience"][0]["bullet_items"][0]["missing_metrics"],
            ["[X%]"],
        )

        # Single-column DOCX & HTML exports render categorized skills cleanly without layout tables
        profile = UserProfile(full_name="Alex Rivera", email="alex@example.com", phone="555-0100")
        record = TailoredResume(
            id=1,
            job_title="Staff Engineer",
            company="ScaleGrid",
            tailored_summary=normalized["tailored_summary"],
            tailored_experience=normalized["tailored_experience"],
            highlighted_skills=normalized["highlighted_skills"],
            skill_categories=normalized["skill_categories"],
        )
        docx_bytes = build_resume_docx(profile, record)
        doc = Document(io.BytesIO(docx_bytes))
        self.assertEqual(len(doc.tables), 0)
        docx_text = "\n".join(p.text for p in doc.paragraphs)
        self.assertIn("Languages & Frameworks: Python, Go", docx_text)
        self.assertIn("Cloud & Infrastructure: S3, Kubernetes", docx_text)

        html_out = build_resume_print_html(profile, record)
        self.assertIn("<strong>Languages &amp; Frameworks:</strong> Python, Go", html_out)
        self.assertNotIn("<table", html_out.lower())

    def test_mentoring_routing_numeric_ranges_and_dynamic_experience_years(self):
        # 1. 'Mentoring' & leadership soft skills route strictly to Leadership & Delivery
        base_cats = [
            {"category": "Leadership & Delivery", "items": ["Engineering Management"]},
            {"category": "Frontend", "items": ["React"]},
            {"category": "Backend", "items": ["Go", "Python"]},
        ]
        merged_cats, _ = merge_skills_into_base_categories(
            base_cats,
            ["Mentoring", "Coaching", "Hiring", "Agile", "Scrum"],
        )
        cats_map = {c["category"]: c["items"] for c in merged_cats}
        for soft in ("Mentoring", "Coaching", "Hiring", "Agile", "Scrum"):
            self.assertIn(soft, cats_map["Leadership & Delivery"])
            self.assertNotIn(soft, cats_map["Backend"])
            self.assertNotIn(soft, cats_map["Frontend"])

        # 2. En-dash numeric range spacing normalization
        self.assertEqual(
            normalize_numeric_ranges("Reducing CLS by ~25– 30% and latency by ~20 – 30%."),
            "Reducing CLS by ~25–30% and latency by ~20–30%.",
        )

        # 3. Dynamic total experience years: Oct 2014 -> Present (Dec 2026) = 12+ years
        exp = [
            {"role": "EM", "company": "HCA Healthcare", "start_date": "Jul 2026", "end_date": "Present", "is_current": True},
            {"role": "Dev", "company": "Aricent", "start_date": "Oct 2014", "end_date": "Oct 2015", "is_current": False},
        ]
        self.assertEqual(compute_total_experience_years(exp, reference_date=(2026, 12)), 12)
        updated_summary = sync_summary_experience_years(
            "Engineering Manager with 11+ years of experience leading cloud native platforms.",
            exp,
            reference_date=(2026, 12),
        )
        self.assertIn("12+ years of experience", updated_summary)
        self.assertNotIn("11+ years", updated_summary)

    def test_lint_precision_tech_terms_and_page_budget_recency(self):
        # 1. Valid tech terms (JAMstack, WebRTC, InstaVC, GraphQL, PostgreSQL, FastAPI, DevOps, Socket.io) -> 0 casing warnings
        #    Shift-key typos (HEalthcare, ENgineering) -> flagged with actionable auto_replace LintIssue
        compact_exp = [
            {
                "role": "Senior Engineer",
                "company": "Peoplelink",
                "start_date": "Oct 2015",
                "end_date": "Oct 2016",
                "is_current": False,
                "bullets": [
                    "Built InstaVC with WebRTC, JAMstack, GraphQL, PostgreSQL, FastAPI, DevOps, JavaScript, TypeScript, and Socket.io serving 50k users.",
                    "Reduced p95 latency by 30% across 12 services.",
                    "Improved reliability to 99.9% uptime.",
                ],
            },
            {
                "role": "ENgineering Manager",
                "company": "HCA HEalthcare",
                "start_date": "Jul 2026",
                "end_date": "Present",
                "is_current": True,
                "bullets": ["Lead 4 squads delivering 99.99% uptime."],
            },
        ]
        issues = lint_resume(compact_exp, reference_year=2026)
        # Validate every issue conforms to strict Pydantic LintIssue schema
        for issue in issues:
            LintIssue.model_validate(issue)

        casing_issues = [i for i in issues if i["category"] == "casing"]
        flagged_tokens = {i["original_value"] for i in casing_issues}
        self.assertEqual(flagged_tokens, {"HEalthcare", "ENgineering"})
        hc_issue = next(i for i in casing_issues if i["original_value"] == "HEalthcare")
        self.assertEqual(hc_issue["category_label"], "Typo")
        self.assertEqual(hc_issue["fix_type"], "auto_replace")
        self.assertEqual(hc_issue["suggested_value"], "Healthcare")
        self.assertEqual(hc_issue["target_path"], "experience[1].company")

        # Compact resume (<=2 pages) must NOT nag with recency/length warnings on untouched historical roles
        self.assertEqual([i for i in issues if i["category"] == "recency"], [])

        # 2. Resume exceeding 2 pages (>960 words) triggers actionable Length / llm_condense warning
        filler_summary = " ".join(["architecture"] * 1000)
        long_issues = lint_resume(compact_exp, summary=filler_summary, reference_year=2026)
        length_issues = [i for i in long_issues if i["category"] == "recency"]
        self.assertEqual(len(length_issues), 1)
        self.assertEqual(length_issues[0]["category_label"], "Length")
        self.assertEqual(length_issues[0]["fix_type"], "llm_condense")
        self.assertEqual(length_issues[0]["target_path"], "experience[0].bullets")

    def test_ats_visible_links_schemeless_normalization_and_tailored_company_html(self):
        # 1. Scheme-less URLs normalize cleanly; unsafe schemes are rejected
        self.assertEqual(normalize_href("linkedin.com/in/jane-doe/"), "https://linkedin.com/in/jane-doe/")
        self.assertEqual(normalize_href("www.github.com/janedoe"), "https://www.github.com/janedoe")
        self.assertEqual(normalize_href("javascript:alert(1)"), "")
        self.assertEqual(format_ats_link_text("https://www.linkedin.com/in/jane-doe/"), "linkedin.com/in/jane-doe")
        self.assertEqual(format_ats_link_text("mailto:jane@example.com"), "jane@example.com")

        # 2. Master resume exports render visible ATS-parseable URLs even for scheme-less inputs
        profile = UserProfile(
            id=1,
            full_name="Jane Doe",
            email="jane@example.com",
            phone="555-0199",
            location="New York, NY",
            linkedin_url="linkedin.com/in/jane-doe/",
            github_url="",
            resume_sections={
                "links": [
                    {"label": "LinkedIn", "url": "linkedin.com/in/jane-doe/"},
                    {"label": "GitHub", "url": "www.github.com/janedoe"},
                    {"label": "Bad", "url": "javascript:alert(1)"},
                ],
                "summary": "Staff software engineer.",
                "education": [],
                "projects": [],
                "certifications": [],
                "languages": [],
            },
        )
        master_docx = Document(io.BytesIO(build_master_resume_docx(profile)))
        docx_xml_text = "".join(master_docx.element.body.itertext())
        self.assertIn("linkedin.com/in/jane-doe", docx_xml_text)
        self.assertIn("github.com/janedoe", docx_xml_text)
        self.assertNotIn("javascript:", docx_xml_text)

        master_html = build_master_resume_print_html(profile)
        self.assertIn('<div class="contact">New York, NY | jane@example.com | 555-0199</div>', master_html)
        self.assertIn('<a href="https://linkedin.com/in/jane-doe/"', master_html)
        self.assertIn(">linkedin.com/in/jane-doe</a>", master_html)
        self.assertIn(">github.com/janedoe</a>", master_html)
        self.assertNotIn("letter-spacing: -0.02em", master_html)
        self.assertNotIn("javascript:", master_html)

        # 3. Tailored resume Print-HTML includes company name and falls back to resume_sections.links
        profile_links_only = UserProfile(
            id=2,
            full_name="Jane Doe",
            email="jane@example.com",
            phone="555-0199",
            linkedin_url="",
            resume_sections={"links": [{"label": "LinkedIn", "url": "linkedin.com/in/jane-doe"}]},
        )
        record = TailoredResume(
            id=9,
            job_title="Staff Engineer",
            company="The Agency Fund",
            tailored_summary="Distributed systems leader.",
            tailored_experience=[
                {
                    "role": "Principal Engineer",
                    "company": "Acme Corp",
                    "period": "Jan 2023 – Present",
                    "bullets": ["Scaled inference pipeline 4x."],
                }
            ],
            highlighted_skills=["Python", "Kubernetes"],
        )
        tailored_html = build_resume_print_html(profile_links_only, record)
        self.assertIn("<strong>Acme Corp</strong>", tailored_html)
        self.assertIn('<a href="https://linkedin.com/in/jane-doe"', tailored_html)
        self.assertIn(">linkedin.com/in/jane-doe</a>", tailored_html)


if __name__ == "__main__":
    unittest.main()
