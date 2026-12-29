"""Regression tests for token-safe job skill matching in ai_engine.compute_skill_match."""

from unittest.mock import patch

from ai_engine import (
    compute_skill_match,
    extract_posting_listed_skills,
    merge_posting_skills,
    parse_job_intelligence,
)


def test_java_does_not_match_javascript():
    """Job #18 regression: Java must not falsely match JavaScript."""
    candidate_skills = ["JavaScript", "TypeScript", "React", "Node.js"]
    extracted_hard = ["React", "Vue.js", "Angular", "Node.js", "Python", "Java"]

    result = compute_skill_match(extracted_hard, [], candidate_skills)

    assert result["matched_skills"] == ["Node.js", "React"]
    assert "Java" in result["missing_skills"]
    assert "Java" not in result["matched_skills"]


def test_substring_false_positives_are_blocked():
    """Short skill names must never match unrelated superstrings."""
    candidate_skills = [
        "JavaScript",
        "MongoDB",
        "Django",
        "Google Cloud",
        "CSS3",
        "C++",
        "C#",
        "React",
        "NoSQL",
        "FastAPI",
    ]
    extracted_hard = ["Java", "Go", "C", "R", "SQL", "AI", "React Native"]

    result = compute_skill_match(extracted_hard, [], candidate_skills)

    assert result["matched_skills"] == []
    assert sorted(result["missing_skills"]) == sorted(extracted_hard)


def test_canonical_aliases_subtokens_versions_and_plurals_match():
    """Aliases, grouped parentheticals, versioned skills, and plurals still match accurately."""
    candidate_skills = [
        "React",
        "Node.js",
        "REST APIs",
        "WebSockets",
        "GCP",
        "Python",
        "AWS (Lambda, S3, SES, API Gateway, SQS, SNS)",
    ]
    extracted_hard = [
        "React.js",
        "NodeJS",
        "REST API",
        "WebSocket",
        "Google Cloud Platform",
        "Python 3.11",
        "AWS",
        "Lambda",
        "API Gateway",
        "Java",
    ]

    result = compute_skill_match(extracted_hard, ["Ownership"], candidate_skills)

    assert "Java" not in result["matched_skills"]
    assert "Java" in result["missing_skills"]
    assert sorted(result["matched_skills"]) == sorted([
        "React.js",
        "NodeJS",
        "REST API",
        "WebSocket",
        "Google Cloud Platform",
        "Python 3.11",
        "AWS",
        "Lambda",
        "API Gateway",
    ])
    assert 0 <= result["match_score"] <= 100


def test_parse_job_intelligence_uses_token_safe_matching():
    """parse_job_intelligence delegates matching to compute_skill_match."""
    mock_llm_response = {
        "extracted_hard_skills": ["React", "Node.js", "Java", "Python"],
        "extracted_soft_skills": ["Ownership", "Collaboration"],
        "experience_level_required": "Senior",
        "role_responsibilities": ["Build scalable services."],
        "summary": "Lead engineer role.",
        "salary_range": "",
        "workplace_type": "Remote",
    }

    with patch("ai_engine._call_llm_json", return_value=mock_llm_response):
        result = parse_job_intelligence(
            raw_description="Front-End: React. Back-End: Node.js, Python, Java.",
            title="Lead Engineer",
            company="Zealant",
            candidate_skills=["JavaScript", "React", "Node.js"],
        )

    assert result["matched_skills"] == ["Node.js", "React"]
    assert result["missing_skills"] == ["Java", "Python"]


def test_posting_listed_skills_past_4000_chars_are_merged_and_checked():
    """LinkedIn 'Skills:' line beyond 4,000 chars is extracted, deduplicated, and checked for gaps."""
    long_jd = (
        ("About the role.\n" * 350)
        + "\nSkills: ai-native development,rag (retrieval-augmented generation),"
        + "multi-agent systems,prompt engineering,agentic ai,node.js,ai architecture,llm orchestration\n"
        + "Set alert for similar jobs\nLinkedIn Corporation © 2026"
    )
    assert len(long_jd) > 4500

    posting = extract_posting_listed_skills(long_jd)
    assert "Node.js" in posting
    assert "prompt engineering" in posting
    assert "llm orchestration" in posting

    merged = merge_posting_skills(["React", "Node.js"], posting)
    assert merged.count("Node.js") == 1
    assert "prompt engineering" in merged

    mock_llm_response = {
        "extracted_hard_skills": ["React", "Node.js"],
        "extracted_soft_skills": ["Ownership"],
        "experience_level_required": "Senior",
        "role_responsibilities": ["Build AI systems."],
        "summary": "Lead role.",
        "salary_range": "",
        "workplace_type": "Remote",
    }
    with patch("ai_engine._call_llm_json", return_value=mock_llm_response):
        res = parse_job_intelligence(
            raw_description=long_jd,
            title="Lead Engineer",
            company="Zealant",
            candidate_skills=["React", "Node.js", "JavaScript"],
        )

    assert res["matched_skills"] == ["Node.js", "React"]
    assert "prompt engineering" in res["missing_skills"]
    assert "llm orchestration" in res["missing_skills"]
    assert "agentic ai" in res["missing_skills"]

