from typing import List, Dict, Any
from pydantic import BaseModel, Field

class AIRecommendation(BaseModel):
    """Schema for AI-generated phrase recommendations."""
    phrase: str = Field(..., description="The recommended phrase or keyword.")
    confidence: float = Field(..., ge=0.0, le=1.0, description="Confidence score from 0 to 1.")
    reasoning: str = Field(..., description="Brief explanation of why this phrase was recommended.")

class AIEngine:
    """
    Service responsible for processing text and generating 
    AI-driven insights and recommendations.
    """

    async def get_phrase_recommendations(self, context_text: str) -> List[AIRecommendation]:
        """
        Analyzes context_text and returns a list of recommended phrases.
        In a production environment, this would call an LLM (e.g., OpenAI, Anthropic).
        """
        if not context_text or len(context_text.strip()) == 0:
            return []

        # Mock implementation of AI logic for testing purposes
        # This simulates the response structure of an LLM call
        return [
            AIRecommendation(
                phrase="Strategic Alignment",
                confidence=0.92,
                reasoning="Matches the core themes found in the provided context."
            ),
            AIRecommendation(
                phrase="Operational Excellence",
                confidence=0.85,
                reasoning="Commonly associated with the technical terminology used."
            )
        ]

    async def compare_jd_vs_resume(self, jd_text: str, resume_text: str) -> Dict[str, Any]:
        """
        Compares a Job Description against a Resume to find gaps and matches.
        """
        if not jd_text or not resume_text:
            raise ValueError("Both JD and Resume text must be provided.")

        # Mock comparison logic
        return {
            "match_score": 0.75,
            "missing_keywords": ["Kubernetes", "System Design"],
            "strengths": ["Python", "FastAPI"],
            "recommendations": ["Highlight cloud-native experience"]
        }
