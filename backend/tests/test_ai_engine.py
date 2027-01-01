import pytest
from unittest.mock import AsyncMock
from app.services.ai_engine import AIEngine, AIRecommendation

@pytest.mark.asyncio
async def test_get_phrase_recommendations_success():
    """Test successful recommendation generation."""
    engine = AIEngine()
    context = "Looking for a senior developer with experience in distributed systems."
    
    results = await engine.get_phrase_recommendations(context)
    
    assert isinstance(results, list)
    assert len(results) > 0
    assert isinstance(results[0], AIRecommendation)
    assert results[0].confidence <= 1.0
    assert results[0].confidence >= 0.0

@pytest.mark.asyncio
async def test_get_phrase_recommendations_empty_input():
    """Test that empty input returns an empty list without error."""
    engine = AIEngine()
    
    results = await engine.get_phrase_recommendations("")
    assert results == []
    
    results_whitespace = await engine.get_phrase_recommendations("   ")
    assert results_whitespace == []

@pytest.mark.asyncio
async def test_compare_jd_vs_resume_success():
    """Test the JD vs Resume comparison logic."""
    engine = AIEngine()
    jd = "Required: Python, FastAPI, PostgreSQL"
    resume = "Experienced in Python and FastAPI."
    
    result = await engine.compare_jd_vs_resume(jd, resume)
    
    assert "match_score" in result
    assert isinstance(result["match_score"], float)
    assert isinstance(result["missing_keywords"], list)
    assert isinstance(result["strengths"], list)

@pytest.mark.asyncio
async def test_compare_jd_vs_resume_invalid_input():
    """Test that invalid input raises a ValueError."""
    engine = AIEngine()
    
    with pytest.raises(ValueError, match="Both JD and Resume text must be provided."):
        await engine.compare_jd_vs_resume("", "Some resume text")
