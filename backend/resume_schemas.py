"""CLIFF Resume Pydantic v2 Schemas.

Defines strict structured-output models passed to Vertex AI Gemini / LLM clients
and shared across resume normalization, linting, and API serialization.
"""

from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, ConfigDict, Field


class SocialLink(BaseModel):
    """A clean labeled hyperlink (e.g., label='LinkedIn', url='https://linkedin.com/in/...')."""

    model_config = ConfigDict(extra="ignore")
    label: str = Field(min_length=1, max_length=60)
    url: str = Field(min_length=1, max_length=500)


class SkillCategory(BaseModel):
    """A labeled group of canonical skills (e.g., 'Cloud & Infrastructure')."""

    model_config = ConfigDict(extra="ignore")
    category: str = Field(min_length=1, max_length=80)
    items: List[str] = Field(default_factory=list)


class BulletItem(BaseModel):
    """A single resume achievement bullet with optional unfilled metric placeholders."""

    model_config = ConfigDict(extra="ignore")
    text: str = Field(min_length=1, max_length=1200)
    missing_metrics: List[str] = Field(default_factory=list)


class ExperienceItem(BaseModel):
    """A structured work-experience role with standardized dates and bullet items."""

    model_config = ConfigDict(extra="ignore")
    role: str = Field(min_length=1, max_length=200)
    company: str = Field(default="", max_length=160)
    location: str = Field(default="", max_length=160)
    start_date: str = Field(default="", max_length=60)
    end_date: str = Field(default="", max_length=60)
    is_current: bool = Field(default=False)
    period: str = Field(default="", max_length=120)
    bullets: List[BulletItem] = Field(default_factory=list)
    original_bullets: List[str] = Field(default_factory=list)
    skills_used: List[str] = Field(default_factory=list)


class EducationItem(BaseModel):
    """A structured education entry."""

    model_config = ConfigDict(extra="ignore")
    school: str = Field(default="", max_length=200)
    degree: str = Field(default="", max_length=200)
    field: str = Field(default="", max_length=160)
    start_date: str = Field(default="", max_length=60)
    end_date: str = Field(default="", max_length=60)
    location: str = Field(default="", max_length=160)
    gpa: str = Field(default="", max_length=40)


class LintIssue(BaseModel):
    """An actionable pre-export resume quality or formatting issue."""

    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=120)
    severity: Literal["high", "suggestion"] = "suggestion"
    category_label: str = Field(min_length=1, max_length=40)
    category: Literal["casing", "tense", "education", "metrics", "recency", "skills", "dates"]
    message: str = Field(min_length=1, max_length=500)
    location: str = Field(default="", max_length=160)
    target_path: str = Field(default="", max_length=160)
    fix_type: Literal["auto_replace", "inline_input", "llm_condense", "metric_prompt"] = "metric_prompt"
    suggested_value: Optional[str] = Field(default=None, max_length=200)
    original_value: Optional[str] = Field(default=None, max_length=200)


# Backward-compatible alias
LintWarning = LintIssue


class ResumeSchema(BaseModel):
    """Strict structured output schema enforced on LLM tailored resume generation."""

    model_config = ConfigDict(extra="ignore")
    tailored_summary: str = Field(min_length=1, max_length=4000)
    skills: List[SkillCategory] = Field(default_factory=list)
    experience: List[ExperienceItem] = Field(default_factory=list)
    match_strategy_notes: str = Field(default="", max_length=4000)


class BaseResumeSchema(BaseModel):
    """Rich structural schema extracted from an original uploaded PDF/DOCX resume."""

    model_config = ConfigDict(extra="ignore")
    full_name: str = Field(default="", max_length=160)
    headline: Optional[str] = Field(default=None, max_length=240)
    email: str = Field(default="", max_length=160)
    phone: str = Field(default="", max_length=60)
    location: str = Field(default="", max_length=160)
    links: List[SocialLink] = Field(default_factory=list)
    summary: str = Field(default="", max_length=4000)
    skills: List[SkillCategory] = Field(default_factory=list)
    experience: List[ExperienceItem] = Field(default_factory=list)
    education: List[EducationItem] = Field(default_factory=list)
    projects: List[Dict[str, Any]] = Field(default_factory=list)
    certifications: List[Dict[str, Any]] = Field(default_factory=list)
    languages: List[str] = Field(default_factory=list)


class ResumeUpdateRequest(BaseModel):
    """Surgical delta update request applied on top of a stored structured resume."""

    model_config = ConfigDict(extra="forbid")
    added_experience: List[ExperienceItem] = Field(default_factory=list)
    updated_end_dates: Dict[str, str] = Field(default_factory=dict)
    added_skills: List[str] = Field(default_factory=list)
    headline: Optional[str] = Field(default=None, max_length=240)
    links: Optional[List[SocialLink]] = None
    summary: Optional[str] = Field(default=None, max_length=4000)
