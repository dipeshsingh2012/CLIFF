from pydantic import BaseModel, Field
from typing import List

class KeywordInsight(BaseModel):
    """Represents a single keyword analysis with contextual insights."""
    keyword: str = Field(..., description="The specific keyword or skill identified")
    match_score: float = Field(..., ge=0.0, le=1.0, description="Match score from 0.0 to 1.0")
    jd_context: str = Field(..., description="The specific snippet or requirement from the Job Description")
    resume_context: str = Field(..., description="The matching snippet from the resume or 'Not found in resume'")
    ai_recommendation: str = Field(..., description="A ready-to-use bullet point or phrase for the resume")
    category: str = Field(..., description="The category of the keyword (e.g., Technical Skill, Soft Skill, Tool)")

class KeywordAnalysisResponse(BaseModel):
    """The complete payload returned for keyword analysis."""
    analysis_id: str
    keywords: List[KeywordInsight]
