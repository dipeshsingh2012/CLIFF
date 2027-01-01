import json
import uuid
from typing import Any, Dict, List
from .models import KeywordInsight, KeywordAnalysisResponse

async def analyze_keywords(jd_text: str, resume_text: str, llm_client: Any) -> KeywordAnalysisResponse:
    """
    Analyzes the JD and Resume to identify keyword gaps and provide context/recommendations.
    Uses an LLM to extract structured insights for each identified keyword.
    """
    prompt = f"""
    You are an expert ATS (Applicant Tracking System) optimization engine.
    Analyze the following Job Description and Resume to identify key skills, tools, and competencies.
    
    For each identified keyword, provide:
    1. 'keyword': The specific term.
    2. 'match_score': A float between 0.0 and 1.0 representing how well the resume matches the JD requirement.
    3. 'jd_context': A short excerpt from the JD that highlights this requirement.
    4. 'resume_context': A short excerpt from the resume that shows the current match, or "Not found in resume" if missing.
    5. 'ai_recommendation': A high-impact, professional bullet point or phrase that the user can add to their resume to naturally incorporate this keyword.
    6. 'category': The type of skill (e.g., 'Technical Skill', 'Soft Skill', 'Tool', 'Certification').

    Return the result strictly as a JSON object matching this structure:
    {{
      "analysis_id": "{uuid.uuid4()}",
      "keywords": [
        {{
          "keyword": "...",
          "match_score": 0.0,
          "jd_context": "...",
          "resume_context": "...",
          "ai_recommendation": "...",
          "category": "..."
        }}
      ]
    }}

    JOB DESCRIPTION:
    {jd_text}

    RESUME:
    {resume_text}
    """

    # Call the LLM client (e.g., Gemini or OpenAI)
    response = await llm_client.generate_content(prompt)
    
    # Extract JSON from response, handling potential markdown code blocks
    content = response.text
    if "
