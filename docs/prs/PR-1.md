```python:backend/app/services/ai_engine.py
import json
import uuid
import logging
from typing import Any
from fastapi import HTTPException
from .models import KeywordAnalysisResponse

logger = logging.getLogger("cliff.ai")

async def analyze_keywords(jd_text: str, resume_text: str, llm_client: Any) -> KeywordAnalysisResponse:
    """
    Analyzes the JD and Resume to identify keyword gaps.
    Includes input validation, robust error handling, and XSS-safe output preparation.
    """
    # 1. Input Validation
    if not jd_text or not jd_text.strip():
        raise HTTPException(status_code=422, detail="Job description cannot be empty.")
    if not resume_text or not resume_text.strip():
        raise HTTPException(status_code=422, detail="Resume text cannot be empty.")

    prompt = f"""
    You are an expert ATS optimization engine. Analyze the following JD and Resume.
    Return strictly valid JSON.
    
    JOB DESCRIPTION: {jd_text[:10000]}
    RESUME: {resume_text[:10000]}

    Return JSON:
    {{
      "analysis_id": "{uuid.uuid4()}",
      "keywords": [
        {{
          "keyword": "string",
          "match_score": 0.0,
          "jd_context": "string",
          "resume_context": "string",
          "ai_recommendation": "string",
          "category": "string"
        }}
      ]
    }}
    """

    try:
        response = await llm_client.generate_content(prompt)
        content = response.text.strip()
        
        # Strip markdown fences
        if content.startswith("```"):
            content = content.split("```")[1]
            if content.startswith("json"):
                content = content[4:]
            content = content.strip()

        data = json.loads(content)
        
        # 2. Basic XSS Sanitization for AI recommendations
        for kw in data.get("keywords", []):
            if "ai_recommendation" in kw:
                kw["ai_recommendation"] = kw["ai_recommendation"].replace("<", "&lt;").replace(">", "&gt;")
        
        return KeywordAnalysisResponse(**data)

    except json.JSONDecodeError as e:
        logger.error(f"LLM JSON decode error: {e}")
        raise HTTPException(status_code=422, detail="Failed to parse AI analysis response.")
    except Exception as e:
        logger.error(f"Unexpected error in analyze_keywords: {e}")
        raise HTTPException(status_code=500, detail="Internal AI processing error.")
```

```ini:backend/pytest.ini
[pytest]
# Ensure backend is in the path for absolute imports
pythonpath = backend
# Fixes async loop scope
asyncio_default_fixture_loop_scope = function
# Standard test discovery
testpaths = backend/tests
asyncio_mode = auto
```

```python:backend/tests/test_ai_engine.py
import pytest
from unittest.mock import AsyncMock
from fastapi import HTTPException
from app.services.ai_engine import analyze_keywords

@pytest.mark.asyncio
async def test_analyze_keywords_empty_input():
    """Verify that empty inputs raise 422 errors."""
    mock_llm = AsyncMock()
    with pytest.raises(HTTPException) as exc:
        await analyze_keywords("", "resume", mock_llm)
    assert exc.value.status_code == 422

@pytest.mark.asyncio
async def test_analyze_keywords_malformed_json():
    """Verify that malformed LLM output raises 422."""
    mock_llm = AsyncMock()
    mock_llm.generate_content.return_value = AsyncMock(text="not json")
    
    with pytest.raises(HTTPException) as exc:
        await analyze_keywords("jd", "resume", mock_llm)
    assert exc.value.status_code == 422

@pytest.mark.asyncio
async def test_analyze_keywords_xss_sanitization():
    """Verify that AI recommendations are sanitized."""
    mock_llm = AsyncMock()
    mock_llm.generate_content.return_value = AsyncMock(text='''{
        "analysis_id": "123",
        "keywords": [{"keyword": "k", "match_score": 0.5, "jd_context": "c", "resume_context": "r", "ai_recommendation": "<script>alert(1)</script>", "category": "t"}]
    }''')
    
    result = await analyze_keywords("jd", "resume", mock_llm)
    assert "&lt;script&gt;" in result.keywords[0].ai_recommendation
```