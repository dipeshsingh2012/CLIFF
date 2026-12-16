"""Offline-safe unit & integration tests for Non-Destructive Resume Rebase & Delta Updates."""

import io
import os
import unittest
from unittest.mock import patch

os.environ["DATABASE_URL"] = os.getenv("DATABASE_URL", "sqlite:///./test_cliff.db")

from docx import Document  # noqa: E402
from docx.opc.constants import RELATIONSHIP_TYPE  # noqa: E402
from docx.oxml import OxmlElement  # noqa: E402
from docx.oxml.ns import qn  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from database import create_db_and_tables  # noqa: E402
from main import app  # noqa: E402
from resume_normalizer import transition_bullet_to_past_tense  # noqa: E402


def _build_original_base_docx() -> bytes:
    """Creates a realistic original formatted DOCX with headline, clickable LinkedIn link, 6 skill categories, and OptymEdge."""
    doc = Document()
    doc.add_paragraph("Dipesh Singh")
    doc.add_paragraph("Engineering Manager | Full Stack & AI Enthusiast")

    contact_p = doc.add_paragraph("Nashville, TN | dipesh@example.com | (555) 123-4567 | ")
    r_id = contact_p.part.relate_to(
        "https://linkedin.com/in/dipesh-singh",
        RELATIONSHIP_TYPE.HYPERLINK,
        is_external=True,
    )
    hl = OxmlElement("w:hyperlink")
    hl.set(qn("r:id"), r_id)
    run_el = OxmlElement("w:r")
    t_el = OxmlElement("w:t")
    t_el.text = "LinkedIn"
    run_el.append(t_el)
    hl.append(run_el)
    contact_p._p.append(hl)

    doc.add_paragraph("SUMMARY")
    doc.add_paragraph("Engineering leader with 10+ years building scalable full-stack platforms.")

    doc.add_paragraph("SKILLS")
    doc.add_paragraph("Leadership & Delivery: Technical Leadership, Agile, Mentorship")
    doc.add_paragraph("Frontend: React.js, TypeScript, Next.js")
    doc.add_paragraph("Backend: Go, Python, FastAPI, Node.js, GraphQL")
    doc.add_paragraph("Databases & Search: PostgreSQL, Redis, Elasticsearch")
    doc.add_paragraph("Cloud & DevOps: AWS (Lambda, S3, SES, API Gateway, SQS, SNS), Serverless Framework, Terraform")
    doc.add_paragraph("Collaboration & Design: Figma, Miro")

    doc.add_paragraph("EXPERIENCE")
    doc.add_paragraph("Senior Engineering Manager")
    doc.add_paragraph("OptymEdge (Emmes Group) | Jun 2025 – Present")
    doc.add_paragraph("• Lead 3 engineering teams (7 engineers) delivering core capabilities for clinical imaging and clinical trial platforms.")
    doc.add_paragraph("• Own end-to-end delivery across multiple workstreams, aligning execution with business priorities.")
    doc.add_paragraph("• Define architecture patterns, APIs, and operational guardrails for cloud-native services.")
    doc.add_paragraph("• Partner closely with Data Science, Product, UX, and Clinical stakeholders.")
    doc.add_paragraph("• Drive people growth and org health through structured one-on-ones.")

    doc.add_paragraph("EDUCATION")
    doc.add_paragraph("B.Tech / B.E. | National Institute of Technology (NIT), Agartala")

    doc.add_paragraph("LANGUAGES")
    doc.add_paragraph("Manipuri • Bengali • English • Hindi")

    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


class ResumeRebaseTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        create_db_and_tables()
        cls.client = TestClient(app)

    def test_non_destructive_rebase_preserves_newer_db_role_and_restores_base_format(self):
        # 1. Seed DB with newer HCA Healthcare role (with verbose date, 3rd-person verb, casing typo, alias skills)
        #    and updated end_date on OptymEdge
        db_payload = {
            "full_name": "Dipesh Singh",
            "email": "dipesh@example.com",
            "phone": "(555) 123-4567",
            "location": "Hyderabad, India",
            "summary": "Engineering leader driving clinical AI platforms.",
            "skills": [
                "Golang", "Go Services", "React", "GraphQL APIs",
                "AWS Lambda", "AWS", "AWS API Gateway", "S3", "AWS SES",
                "Google Cloud", "PyTorch", "LLMs", "RAG",
            ],
            "experience_blocks": [
                {
                    "role": "Engineering Manager",
                    "company": "HCA HEalthcare",
                    "location": "Hyderabad, India",
                    "start_date": "27th July, 2026",
                    "end_date": "Present",
                    "skills_used": ["Golang", "PyTorch", "LLMs", "RAG", "Google Cloud"],
                    "bullets": [
                        "Leads four HEalthcare engineering teams delivering clinical AI platforms.",
                    ],
                },
                {
                    "role": "Senior Engineering Manager",
                    "company": "OptymEdge (Emmes Group)",
                    "location": "Remote",
                    "start_date": "Jun 2025",
                    "end_date": "27th July, 2026",
                    "skills_used": ["Go", "React"],
                    "bullets": ["Led clinical imaging squads."],
                },
            ],
            "sync_plain_text": True,
        }
        res_save = self.client.put("/api/master-resume", json=db_payload)
        self.assertEqual(res_save.status_code, 200)

        # 2. Upload original formatted DOCX simulating an LLM that tries to paraphrase OptymEdge and drop Languages/Collaboration
        drifting_llm_response = {
            "full_name": "Dipesh Singh",
            "headline": "Engineering Manager | Full Stack & AI Enthusiast",
            "email": "dipesh@example.com",
            "phone": "(555) 123-4567",
            "location": "Bengaluru, India",
            "links": [{"label": "LinkedIn", "url": "https://linkedin.com/in/dipesh-singh"}],
            "summary": "Engineering leader with 10+ years building scalable full-stack platforms.",
            "skills": [
                {"category": "Leadership & Delivery", "items": ["Technical Leadership", "Agile", "Mentorship"]},
                {"category": "Frontend", "items": ["React.js", "TypeScript", "Next.js"]},
                {"category": "Backend", "items": ["Go", "Python", "FastAPI", "Node.js", "GraphQL"]},
                {"category": "Databases & Search", "items": ["PostgreSQL", "Redis", "Elasticsearch"]},
                {"category": "Cloud & DevOps", "items": ["AWS (Lambda, S3, SES, API Gateway, SQS, SNS)", "Serverless Framework", "Terraform"]},
            ],
            "experience": [
                {
                    "role": "Senior Engineering Manager",
                    "company": "OptymEdge (Emmes Group)",
                    "start_date": "Jun 2025",
                    "end_date": "Present",
                    "is_current": True,
                    "bullets": [
                        {"text": "Lead 3 engineering teams (7 engineers) in delivering essential capabilities for clinical imaging.", "missing_metrics": []},
                    ],
                }
            ],
            "education": [{"degree": "B.Tech / B.E.", "school": "National Institute of Technology (NIT), Agartala", "end_date": ""}],
            "languages": [],
        }
        original_docx = _build_original_base_docx()
        with patch("resume_rebase._call_llm_json", return_value=drifting_llm_response):
            res_rebase = self.client.post(
                "/api/master-resume/rebase-from-file",
                files={
                    "file": (
                        "Resume_Dipesh_Singh.docx",
                        original_docx,
                        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    )
                },
            )
        self.assertEqual(res_rebase.status_code, 200)
        body = res_rebase.json()
        rebased = body["resume"]
        summary = body["merge_summary"]

        # Bug 5: Newer DB location ('Hyderabad, India') preserved over old PDF's 'Bengaluru, India'
        self.assertEqual(rebased["location"], "Hyderabad, India")

        # Bug 4: Languages & Collaboration & Design retained even when LLM dropped them
        self.assertEqual(rebased["languages"], ["Manipuri", "Bengali", "English", "Hindi"])
        self.assertTrue(rebased["has_base_snapshot"])
        self.assertEqual(rebased["headline"], "Engineering Manager | Full Stack & AI Enthusiast")
        self.assertTrue(
            any(l["label"] == "LinkedIn" and "linkedin.com/in/dipesh-singh" in l["url"] for l in rebased["links"])
        )
        cats_by_name = {c["category"]: c["items"] for c in rebased["skill_categories"]}
        for expected_cat in (
            "Leadership & Delivery",
            "Frontend",
            "Backend",
            "Databases & Search",
            "Cloud & DevOps",
            "Collaboration & Design",
            "AI & Data",
        ):
            self.assertIn(expected_cat, cats_by_name)

        # Bug 3: Parenthetical sub-token dedupe, GraphQL APIs dedupe, and Google Cloud -> GCP in Cloud & DevOps
        cloud_items = cats_by_name["Cloud & DevOps"]
        backend_items = cats_by_name["Backend"]
        self.assertIn("GCP", cloud_items)
        self.assertNotIn("GCP", backend_items)
        self.assertNotIn("Google Cloud", backend_items)
        for dup in ("AWS Lambda", "AWS", "AWS API Gateway", "S3", "AWS SES"):
            self.assertNotIn(dup, cloud_items)
        self.assertNotIn("GraphQL APIs", backend_items)
        self.assertIn("GraphQL", backend_items)

        # Bug 5: HCA HEalthcare auto-fixed to HCA Healthcare; date normalized; 3rd-person 'Leads' -> 'Lead'
        roles = rebased["experience_blocks"]
        self.assertEqual(roles[0]["company"], "HCA Healthcare")
        self.assertEqual(roles[0]["start_date"], "Jul 2026")
        self.assertEqual(roles[0]["end_date"], "Present")
        self.assertTrue(roles[0]["is_current"])
        self.assertEqual(
            roles[0]["bullets"][0],
            "Lead four Healthcare engineering teams delivering clinical AI platforms.",
        )
        self.assertIn("Engineering Manager @ HCA Healthcare", summary["preserved_roles"])

        # Bug 6: Verbatim OptymEdge bullets anchored (no 'in delivering essential capabilities' drift) & shifted to past tense
        optym = next(r for r in roles if "OptymEdge" in r["company"])
        self.assertEqual(optym["end_date"], "Jul 2026")
        self.assertFalse(optym["is_current"])
        self.assertIn("delivering core capabilities", optym["bullets"][0])
        self.assertNotIn("in delivering essential capabilities", optym["bullets"][0])
        optym_starts = [b.split()[0] for b in optym["bullets"]]
        self.assertEqual(optym_starts, ["Led", "Owned", "Defined", "Partnered", "Drove"])

        # Bug 1 & 2 & 4: DOCX & Print-HTML export have visible '• ' bullets, Title Case headings, 2-line headers, Languages
        res_docx = self.client.get("/api/master-resume/export?format=docx")
        self.assertEqual(res_docx.status_code, 200)
        exported_doc = Document(io.BytesIO(res_docx.content))
        paragraphs = [p.text for p in exported_doc.paragraphs if p.text.strip()]
        exported_text = "\n".join(paragraphs)
        self.assertIn("Professional Summary", paragraphs)
        self.assertIn("Core Skills", paragraphs)
        self.assertIn("Professional Experience", paragraphs)
        self.assertIn("Languages", paragraphs)
        self.assertNotIn("PROFESSIONAL SUMMARY", paragraphs)
        # Two-line experience header: Role on line 1, Company | Period on line 2
        self.assertIn("Engineering Manager", paragraphs)
        self.assertIn("HCA Healthcare | Jul 2026 – Present", paragraphs)
        # Visible '• ' bullet prefix on experience bullets
        self.assertTrue(any(p.startswith("• Led 3 engineering teams") for p in paragraphs))
        self.assertIn("Manipuri • Bengali • English • Hindi", exported_text)
        # ATS-visible LinkedIn URL in DOCX XML text stream + clickable OOXML hyperlink
        docx_xml_text = "".join(exported_doc.element.body.itertext())
        self.assertIn("linkedin.com/in/dipesh-singh", docx_xml_text)
        self.assertTrue(
            any(
                "hyperlink" in str(rel.reltype).lower() and "linkedin.com/in/dipesh-singh" in str(rel.target_ref)
                for rel in exported_doc.part.rels.values()
            )
        )

        res_html = self.client.get("/api/master-resume/export?format=html")
        self.assertEqual(res_html.status_code, 200)
        self.assertIn("Engineering Manager | Full Stack &amp; AI Enthusiast", res_html.text)
        self.assertIn('<a href="https://linkedin.com/in/dipesh-singh"', res_html.text)
        self.assertIn(">linkedin.com/in/dipesh-singh</a>", res_html.text)
        self.assertIn("<h2>Languages</h2>", res_html.text)
        self.assertIn("Manipuri &bull; Bengali &bull; English &bull; Hindi", res_html.text)

    def test_past_tense_transition_and_negative_validation(self):
        self.assertEqual(transition_bullet_to_past_tense("Lead platform squads."), "Led platform squads.")
        self.assertEqual(transition_bullet_to_past_tense("Own roadmap."), "Owned roadmap.")
        self.assertEqual(transition_bullet_to_past_tense("Define SLAs."), "Defined SLAs.")
        self.assertEqual(transition_bullet_to_past_tense("Partner with product."), "Partnered with product.")
        self.assertEqual(transition_bullet_to_past_tense("Drive reliability."), "Drove reliability.")

        # Negative: unsupported file extension -> 400
        res_bad_ext = self.client.post(
            "/api/master-resume/rebase-from-file",
            files={"file": ("malware.exe", b"MZ...", "application/octet-stream")},
        )
        self.assertEqual(res_bad_ext.status_code, 400)

        # Negative: unknown profile ID on /resume/{id}/rebase-from-file -> 404
        res_404 = self.client.post(
            "/resume/999999/rebase-from-file",
            files={"file": ("resume.txt", b"Sample resume text with enough length.", "text/plain")},
        )
        self.assertEqual(res_404.status_code, 404)


if __name__ == "__main__":
    unittest.main()
