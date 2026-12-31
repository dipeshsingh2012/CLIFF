import unittest

from ai_engine import _merge_suggested_experience


SAMPLE_ROLES = [
    {
        "role": "Engineering Manager",
        "company": "HCA Healthcare",
        "start_date": "Jan 2023",
        "end_date": "Present",
        "is_current": True,
        "period": "Jan 2023 - Present",
        "bullets": ["Led clinical data ingestion pipelines."],
    },
    {
        "role": "Lead Engineer",
        "company": "Cimpress / Vistaprint",
        "start_date": "Jan 2020",
        "end_date": "Dec 2022",
        "is_current": False,
        "period": "Jan 2020 - Dec 2022",
        "bullets": ["Built AWS Lambda services for order fulfillment."],
    },
    {
        "role": "Senior Software Engineer",
        "company": "Infosys",
        "start_date": "Jun 2017",
        "end_date": "Dec 2019",
        "is_current": False,
        "period": "Jun 2017 - Dec 2019",
        "bullets": ["Developed backend Java APIs."],
    },
]


class CopilotDeltaMergeTests(unittest.TestCase):
    def test_single_role_delta_by_role_index_preserves_other_roles(self):
        delta = [
            {
                "role_index": 1,
                "role": "Lead Engineer",
                "company": "Cimpress / Vistaprint",
                "bullets": [
                    "Built AWS Lambda services for order fulfillment.",
                    "Monitored and debugged Lambda workflows using AWS CloudWatch.",
                ],
            }
        ]
        merged = _merge_suggested_experience(delta, SAMPLE_ROLES)
        self.assertEqual(len(merged), 3)
        self.assertEqual(merged[0]["bullets"], SAMPLE_ROLES[0]["bullets"])
        self.assertEqual(len(merged[1]["bullets"]), 2)
        self.assertIn("AWS CloudWatch", merged[1]["bullets"][1])
        self.assertNotIn("role_index", merged[1])
        self.assertEqual(merged[1]["period"], "Jan 2020 - Dec 2022")
        self.assertEqual(merged[2]["bullets"], SAMPLE_ROLES[2]["bullets"])

    def test_fuzzy_company_name_match_without_role_index(self):
        delta = [
            {
                "role": "Engineering Manager",
                "company": "HCA Healthcare Inc.",
                "bullets": ["Led HL7 v2 clinical data ingestion pipelines."],
            }
        ]
        merged = _merge_suggested_experience(delta, SAMPLE_ROLES)
        self.assertEqual(len(merged), 3)
        self.assertIn("HL7 v2", merged[0]["bullets"][0])
        self.assertEqual(merged[0]["company"], "HCA Healthcare")
        self.assertEqual(merged[1]["bullets"], SAMPLE_ROLES[1]["bullets"])

    def test_unmatched_delta_never_overwrites_role_zero(self):
        delta = [
            {
                "role": "Principal Architect",
                "company": "Nonexistent Company",
                "bullets": ["Fabricated bullet that must not touch role 0."],
            }
        ]
        merged = _merge_suggested_experience(delta, SAMPLE_ROLES)
        self.assertEqual(merged, [])

    def test_full_array_response_remains_backward_compatible(self):
        full = [
            {**SAMPLE_ROLES[0], "bullets": ["Updated HCA bullet."]},
            dict(SAMPLE_ROLES[1]),
            dict(SAMPLE_ROLES[2]),
        ]
        merged = _merge_suggested_experience(full, SAMPLE_ROLES)
        self.assertEqual(len(merged), 3)
        self.assertEqual(merged[0]["bullets"], ["Updated HCA bullet."])
        self.assertEqual(merged[1]["bullets"], SAMPLE_ROLES[1]["bullets"])
        self.assertEqual(merged[2]["bullets"], SAMPLE_ROLES[2]["bullets"])


if __name__ == "__main__":
    unittest.main()
