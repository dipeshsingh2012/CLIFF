import pytest
from unittest.mock import AsyncMock, patch
from backend.ai_engine import analyze_keywords
from backend.models import KeywordAnalysisResponse

@pytest.mark.asyncio
async def test_analyze_keywords_structure():
    """
    Test that the AI engine returns the correct schema with the new contextual fields.
    """
    # Mocking the LLM response structure
    mock_response_data = {
        "analysis_id": "test-id",
        "keywords": [
            {
                "keyword": "Python",
                "match_score": 0.5,
                "jd_context": "Must know Python.",
                "resume_context": "Used Python for scripts.",
                "ai_recommendation": "Leveraged Python to automate workflows.",
                "category": "Technical Skill"
            },
            {
                "keyword": "Docker",
                "match_score": 0.0,
                "jd_context": "Containerization with Docker.",
                "resume_context": "Not found in resume",
                "ai_recommendation": "Implemented containerized environments using Docker.",
                "category": "Tool"
            }
        ]
    }

    # Mocking the LLM client
    mock_llm_client = AsyncMock()
    mock_llm_client.generate_content.return_value = AsyncMock(text=json.dumps(mock_response_data))

    result = await analyze_keywords("JD text", "Resume text", mock_llm_client)
    
    assert isinstance(result, KeywordAnalysisResponse)
    assert len(result.keywords) == 2
    assert result.keywords[0].keyword == "Python"
    assert result.keywords[0].jd_context == "Must know Python."
    assert result.keywords[1].resume_context == "Not found in resume"
    assert result.keywords[1].ai_recommendation == "Implemented containerized environments using Docker."

@pytest.mark.asyncio
async def test_analyze_keywords_parsing_error():
    """
    Test that the engine raises a ValueError when the LLM returns invalid JSON.
    """
    mock_llm_client = AsyncMock()
    mock_llm_client.generate_content.return_value = AsyncMock(text="invalid json content")

    with pytest.raises(ValueError, match="Failed to parse LLM response"):
        await analyze_keywords("JD text", "Resume text", mock_llm_client)
