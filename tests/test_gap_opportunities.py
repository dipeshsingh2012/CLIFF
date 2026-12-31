"""Offline-safe unit tests for grounded Master Resume skill-gap opportunity analysis."""

from unittest.mock import patch

from ai_engine import analyze_skill_gap_opportunities


def test_grounded_opportunities_keep_valid_indices_and_drop_hallucinated_ones():
    """Out-of-bounds LLM indices are dropped and demoted to genuine_gaps."""
    experiences = [
        {
            "role": "Engineering Manager",
            "company": "Acme",
            "bullets": ["Built AWS API Gateway endpoints for partner webhooks."],
        }
    ]
    projects = [
        {
            "name": "Internal Analytics Tool",
            "bullets": ["Instrumented React UI telemetry events."],
        }
    ]
    mock_llm = {
        "opportunities": [
            {
                "skill": "API integrations",
                "confidence": "high",
                "target_type": "experience",
                "target_index": 0,
                "target_label": "Engineering Manager @ Acme",
                "existing_bullet_index": 0,
                "existing_text": "Built AWS API Gateway endpoints for partner webhooks.",
                "proposed_angle": "Name partner webhook API integrations explicitly.",
                "clarifying_question": "Which partner APIs did you integrate?",
            },
            {
                "skill": "Java",
                "confidence": "medium",
                "target_type": "experience",
                "target_index": 99,  # hallucinated index -> must be dropped
                "target_label": "Invented Role",
                "existing_bullet_index": 0,
                "existing_text": "",
                "proposed_angle": "Invented",
                "clarifying_question": "",
            },
        ],
        "genuine_gaps": [
            {"skill": "Vue.js", "reason": "No Vue.js work in Master Resume."}
        ],
    }

    with patch("ai_engine._call_llm_json_with_telemetry", return_value=(mock_llm, {"model": "mock"})):
        res = analyze_skill_gap_opportunities(
            job_title="Lead Engineer",
            company="Zealant",
            raw_description="Need API integrations, Java, Vue.js",
            missing_skills=["API integrations", "Java", "Vue.js"],
            profile_summary="Engineering leader.",
            experience_blocks=experiences,
            project_blocks=projects,
            candidate_skills=["React", "Node.js", "AWS"],
        )

    assert len(res["opportunities"]) == 1
    assert res["opportunities"][0]["skill"] == "API integrations"
    assert res["opportunities"][0]["target_index"] == 0
    assert res["opportunities"][0]["existing_bullet_index"] == 0
    genuine_names = {g["skill"] for g in res["genuine_gaps"]}
    assert genuine_names == {"Java", "Vue.js"}


def test_empty_master_resume_returns_only_genuine_gaps_without_llm_call():
    """Never calls LLM or invents anchors when Master Resume has no content."""
    with patch("ai_engine._call_llm_json_with_telemetry") as mock_call:
        res = analyze_skill_gap_opportunities(
            job_title="Lead Engineer",
            company="Zealant",
            raw_description="Need Python and LLMs",
            missing_skills=["Python", "LLMs"],
            profile_summary="",
            experience_blocks=[],
            project_blocks=[],
            candidate_skills=[],
        )

    mock_call.assert_not_called()
    assert res["opportunities"] == []
    assert {g["skill"] for g in res["genuine_gaps"]} == {"Python", "LLMs"}


def test_copilot_endpoint_preserves_job_intelligence_missing_skills():
    """Skills surfaced from JobIntelligence.missing_skills are allowed in copilot suggested_skills."""
    import os
    import uuid
    os.environ.setdefault("DATABASE_URL", "sqlite:///./test_cliff.db")

    from fastapi.testclient import TestClient
    from sqlmodel import Session
    from database import engine, create_db_and_tables
    from main import app
    from models import Job, JobIntelligence, TailoredResume

    create_db_and_tables()
    with Session(engine) as session:
        job = Job(
            title="Staff Platform Engineer",
            company="Acme Corp",
            url=f"https://example.com/jobs/copilot-gap-sync-{uuid.uuid4().hex[:8]}",
            raw_description="Looking for MLOps, Feature Flags, and Observability.",
            status="Saved",
        )
        session.add(job)
        session.commit()
        session.refresh(job)

        intel = JobIntelligence(
            job_id=job.id,
            extracted_hard_skills=["MLOps", "Feature Flags", "Observability"],
            missing_skills=["MLOps", "Feature Flags"],
            matched_skills=["Observability"],
        )
        resume = TailoredResume(
            job_id=job.id,
            job_title=job.title,
            company=job.company,
            tailored_summary="Engineering Manager.",
            tailored_experience=[
                {"role": "Engineering Manager", "company": "PrevCo", "bullets": ["Built pipelines."]}
            ],
            highlighted_skills=["Observability"],
            missing_keywords=[],  # intentionally empty vs JobIntelligence.missing_skills
        )
        session.add(intel)
        session.add(resume)
        session.commit()
        session.refresh(resume)
        resume_id = resume.id

    mock_llm = {
        "assistant_message": "Wove MLOps and Feature Flags into your PrevCo role.",
        "suggested_summary": None,
        "suggested_experience": [
            {
                "role": "Engineering Manager",
                "company": "PrevCo",
                "bullets": ["Built MLOps pipelines with Feature Flags."],
            }
        ],
        "suggested_skills": ["MLOps", "Feature Flags"],
        "follow_up_questions": [],
    }

    client = TestClient(app)
    with patch("ai_engine._call_llm_json_with_telemetry", return_value=(mock_llm, {"model": "mock"})):
        resp = client.post(
            f"/api/resumes/{resume_id}/copilot",
            json={
                "messages": [{"role": "user", "content": "Insert MLOps and Feature Flags."}],
                "focus_section": "general",
            },
        )
    assert resp.status_code == 200
    body = resp.json()
    assert set(body["suggested_skills"]) == {"MLOps", "Feature Flags"}
