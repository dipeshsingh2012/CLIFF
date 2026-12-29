"""Regression tests for assimilation-aware Master Resume Coach."""

import unittest
from unittest.mock import patch

import ai_engine


class MasterCoachAssimilationTest(unittest.TestCase):
    def test_prompt_includes_existing_experience_and_assimilate_rules(self):
        captured = {}

        def fake_llm(prompt, operation="", **kwargs):
            captured["prompt"] = prompt
            return (
                {
                    "assistant_message": "Drafted 1 concise PowerBI bullet to assimilate into HCA Healthcare.",
                    "merge_mode": "assimilate",
                    "follow_up_questions": [],
                    "draft_summary": "",
                    "updated_draft": {
                        "role": "Engineering Manager",
                        "company": "HCA Healthcare",
                        "start_date": "Jul 2026",
                        "end_date": "Present",
                        "bullets": [
                            "Delivered PowerBI dashboards for Orthopedic and Spine service lines supporting value-based care."
                        ],
                    },
                    "suggested_skills": ["PowerBI"],
                    "is_ready_to_merge": True,
                },
                {"model": "gemini-2.5-flash", "provider": "vertex"},
            )

        existing_exp = [
            {
                "role": "Engineering Manager",
                "company": "HCA Healthcare",
                "start_date": "Jul 2026",
                "end_date": "Present",
                "bullets": [
                    "Lead four engineering teams (10+ engineers) delivering critical healthcare technology solutions."
                ],
            }
        ]

        with patch.object(ai_engine, "_call_llm_json_with_telemetry", side_effect=fake_llm):
            res = ai_engine.coach_master_resume_turn(
                messages=[
                    {"role": "user", "content": "in hca, i worked on ortho and spine powerbi dashboard for value based care"},
                    {"role": "user", "content": "i dont have metrics"},
                ],
                target_section="experience",
                existing_skills=["React", "Node.js"],
                existing_experience=existing_exp,
            )

        self.assertIn("HCA Healthcare", captured["prompt"])
        self.assertIn("Lead four engineering teams", captured["prompt"])
        self.assertIn("ONLY 1–2 concise", captured["prompt"])
        self.assertIn("ZERO brackets", captured["prompt"])
        self.assertEqual(res["merge_mode"], "assimilate")
        self.assertEqual(res["updated_draft"]["company"], "HCA Healthcare")
        self.assertEqual(len(res["updated_draft"]["bullets"]), 1)
        self.assertEqual(res["model_name"], "gemini-2.5-flash")

    def test_summary_rewrite_preserved_even_when_experience_tab_selected(self):
        def fake_llm(prompt, operation="", **kwargs):
            return (
                {
                    "assistant_message": "Drafted an executive summary based on your top 3 roles.",
                    "merge_mode": "new",
                    "follow_up_questions": [],
                    "draft_summary": "Engineering Manager with 12+ years leading healthcare and e-commerce platforms across HCA Healthcare, OptymEdge, and Cimpress.",
                    "updated_draft": {"role": "", "company": "", "bullets": []},
                    "suggested_skills": [],
                    "is_ready_to_merge": True,
                },
                {"model": "gemini-2.5-flash", "provider": "vertex"},
            )

        with patch.object(ai_engine, "_call_llm_json_with_telemetry", side_effect=fake_llm):
            res = ai_engine.coach_master_resume_turn(
                messages=[{"role": "user", "content": "rephrase the summary based on the top 3 latest companies"}],
                target_section="experience",
                existing_summary="Old summary text.",
            )

        self.assertEqual(res["target_section"], "summary")
        self.assertIn("HCA Healthcare", res["draft_summary"])
        self.assertIsNone(res["updated_draft"])
        self.assertEqual(res["model_name"], "gemini-2.5-flash")

    def test_polish_summary_uses_summary_prose_rule_not_single_bullet(self):
        captured = {}

        def fake_llm(prompt, operation="", **kwargs):
            captured["prompt"] = prompt
            return (
                {
                    "refined_bullet": "Engineering Manager with 12+ years leading healthcare and cloud-native platforms. Proven track record delivering scalable AI and analytics solutions.",
                    "refined_bullets": [],
                    "rationale": "Tightened executive prose while preserving domain scope.",
                },
                {"model": "gemini-2.5-flash", "provider": "vertex"},
            )

        with patch.object(ai_engine, "_call_llm_json_with_telemetry", side_effect=fake_llm):
            res = ai_engine.refine_master_bullet(
                bullet="Engineering Manager with 12+ years experience in healthcare and e-commerce.",
                instruction="polish_summary",
                skills=["React", "Node.js", "AWS"],
            )

        self.assertIn("2-3 sentence executive professional summary", captured["prompt"])
        self.assertNotIn("Output a single concise bullet (15-28 words", captured["prompt"])
        self.assertEqual(res["model_name"], "gemini-2.5-flash")
        self.assertIn("Engineering Manager", res["refined_bullet"])


if __name__ == "__main__":
    unittest.main()
