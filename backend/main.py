"""CLIFF Backend Service.

FastAPI application providing career intelligence, LinkedIn & ATS job tracking,
asynchronous resume ingestion (Cloud Storage & Vertex AI), and mini-LMS skill bridging.
"""

import io
import os
import re
import json
import uuid
import time
import base64
import logging
from urllib.parse import urlsplit, urlunsplit
from datetime import datetime, timedelta, timezone
from typing import List, Optional, Dict, Any, Literal
from contextlib import asynccontextmanager

import pypdf
import docx
from fastapi import FastAPI, Depends, HTTPException, UploadFile, File, BackgroundTasks, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select
from pydantic import BaseModel, ConfigDict, Field as PydanticField

from models import (
    UserProfile,
    Job,
    JobIntelligence,
    ResumeUploadTask,
    SavedSkillBacklog,
    JobLearningModule,
    TailoredResume,
    CoverLetter,
    JobMatchCache,
    DraftGenerationLog,
)
from cover_letter_service import (
    build_cover_letter_docx,
    build_cover_letter_print_html,
    cover_letter_export_filename,
    get_cover_letter_for_job,
    serialize_cover_letter,
    update_cover_letter_content,
    upsert_cover_letter,
)
from promote_service import (
    apply_promote_to_master,
    compute_tailored_vs_master_diff,
)
from skill_backlog_service import (
    _sanitize_links,
    graduate_backlog_skill_to_master,
    serialize_backlog_item,
    upsert_skill_backlog,
)
from database import engine, create_db_and_tables, get_session
from draft_pipeline import (
    DraftPipelineError,
    canonicalize_url_key,
    draft_grounded_answer,
    record_draft_feedback,
)
from job_search_planner import (
    JobSearchPlanRequest,
    JobSearchPlanResponse,
    JobSearchVertexError,
    RankDiscoveredJobsRequest,
    RankDiscoveredJobsResponse,
    plan_job_search,
    rank_discovered_jobs,
)
from resume_builder import (
    build_master_resume_copy,
    collect_profile_links,
    compute_resume_ats_score,
    upsert_tailored_resume,
    update_tailored_resume_content,
    merge_copilot_threads,
    refine_and_persist_bullet,
    serialize_tailored_resume,
    build_resume_docx,
    build_resume_print_html,
    sanitize_export_filename,
)
from scraper import (
    fetch_and_parse_url,
    rewrite_html_for_proxy,
    generate_reader_mode_html,
    BROWSER_HEADERS
)
from ai_engine import (
    parse_job_intelligence,
    tailor_resume,
    generate_cover_letter,
    generate_learning_roadmap,
    generate_job_learning_module,
    parse_resume_to_structured_profile,
    refine_master_bullet,
    synthesize_notes_to_master_resume,
    coach_master_resume_turn,
    copilot_tailored_resume_turn,
    review_master_resume_ai,
    analyze_skill_gap_opportunities,
)
from master_resume import (
    deduplicate_skills,
    resolve_resume_sections,
    synthesize_master_resume_text,
    serialize_master_resume,
    build_master_resume_docx,
    build_master_resume_print_html,
    master_export_filename,
    extract_style_exemplars,
    audit_master_resume_deterministic,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] [%(name)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S"
)
logger = logging.getLogger("cliff.backend")
logger.setLevel(logging.INFO)

GCS_RESUMES_BUCKET = os.getenv("GCS_RESUMES_BUCKET", "cliff-resumes-prod-b3e45c44")
SERVICE_ACCOUNT_EMAIL = os.getenv("SERVICE_ACCOUNT_EMAIL", "cliff-app-sa-prod@cliff-512020.iam.gserviceaccount.com")


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Lifecycle manager handling database schema initialization and initial seed data."""
    logger.info("[Lifespan] CLIFF Backend starting up. Initializing schema and seed checks...")
    create_db_and_tables()
    try:
        with Session(engine) as session:
            existing_jobs = session.exec(select(Job)).first()
            if not existing_jobs:
                logger.info("[Lifespan] No existing jobs found in database. Seeding initial portfolio roles...")
                seed_sample_jobs(session)
            else:
                total_jobs = len(session.exec(select(Job)).all())
                logger.info(f"[Lifespan] Existing jobs verified in database ({total_jobs} jobs present).")
    except Exception as e:
        logger.warning(f"[Lifespan] Sample job seeding check encountered note: {e}")
    logger.info("[Lifespan] CLIFF Backend startup complete. Ready to receive requests.")
    yield
    logger.info("[Lifespan] CLIFF Backend shutting down. Cleaning up connections...")


app = FastAPI(
    title="CLIFF API - Career Intelligence & Job Framework",
    version="1.0.0",
    description="Local-first Career Intelligence and Job Tracking Engine",
    lifespan=lifespan
)

@app.middleware("http")
async def log_requests_middleware(request: Request, call_next):
    """ASGI request/response logging middleware recording latency, status, and correlation IDs."""
    req_id = request.headers.get("x-request-id", f"req_{uuid.uuid4().hex[:8]}")
    request.state.request_id = req_id
    client_host = request.client.host if request.client else "unknown"
    method = request.method
    url_path = request.url.path
    query_str = f"?{request.url.query}" if request.url.query else ""
    content_length = request.headers.get("content-length", "0")

    start_time = time.perf_counter()
    logger.info(f"[{req_id}] >>> {method} {url_path}{query_str} (client={client_host}, content_length={content_length}B)")

    try:
        response = await call_next(request)
        duration_ms = (time.perf_counter() - start_time) * 1000.0
        response.headers["x-request-id"] = req_id
        response.headers["x-response-time-ms"] = f"{duration_ms:.2f}"

        status_code = response.status_code
        log_level = logger.warning if status_code >= 400 else logger.info
        log_level(f"[{req_id}] <<< {method} {url_path} -> {status_code} ({duration_ms:.1f}ms)")
        return response
    except Exception as exc:
        duration_ms = (time.perf_counter() - start_time) * 1000.0
        logger.error(f"[{req_id}] !!! {method} {url_path} EXCEPTION after {duration_ms:.1f}ms: {exc}", exc_info=True)
        raise exc


# CORS configuration allowing Chrome extensions, LinkedIn, and React frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "https://cliff-one-beryl.vercel.app",
        "https://www.linkedin.com",
        "https://linkedin.com",
        "http://localhost:8080",
        "http://127.0.0.1:8080",
        "http://localhost:3000",
    ],
    allow_origin_regex=r"https?://.*",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def seed_sample_jobs(session: Session):
    """Seeds realistic engineering roles if the jobs table is empty on startup."""
    start_time = time.perf_counter()
    profile = session.exec(select(UserProfile)).first()
    candidate_skills = profile.skills if profile else ["Python", "FastAPI", "React", "Docker", "PostgreSQL"]
    logger.info(f"[Lifespan Seed] Seeding sample jobs using candidate skills: {candidate_skills[:5]}...")

    sample_jobs = [
        {
            "title": "Senior AI Systems Engineer",
            "company": "Anthropic / Scale AI",
            "location": "San Francisco, CA (Hybrid)",
            "url": "https://www.linkedin.com/jobs/view/10001",
            "raw_description": """We are seeking a Senior AI Systems Engineer to build production-grade LLM inference infrastructure and RAG platforms.
Responsibilities:
- Build high-performance backend microservices with FastAPI and Python.
- Deploy scalable distributed pipelines on AWS using Kubernetes and Docker.
- Implement vector search architectures with Redis, PostgreSQL, and Pinecone.
- Collaborate with frontend engineers using React and TypeScript.
Requirements:
- 5+ years of experience with Python, FastAPI, Docker, and Kubernetes.
- Experience with LLM integrations (Gemini, OpenAI, LangChain) and vector embeddings.
- Strong knowledge of System Design, CI/CD, and PostgreSQL optimization.
Salary: $180,000 - $210,000 / year + equity.""",
            "status": "Applied",
            "source": "LinkedIn"
        },
        {
            "title": "Lead Full-Stack Platform Architect",
            "company": "Vercel / NextGen Tech",
            "location": "Remote (US)",
            "url": "https://www.linkedin.com/jobs/view/10002",
            "raw_description": """Join our platform team to architect next-generation developer workflows.
Responsibilities:
- Architect full-stack web applications using React, Next.js, and TypeScript.
- Design resilient REST and GraphQL APIs with Python or Node.js.
- Optimize web performance and browser automation workflows.
Requirements:
- Strong expertise in TypeScript, React, Tailwind CSS, GraphQL, and microservices.
- Familiarity with CI/CD, Docker, and cloud deployments (AWS/GCP).
- Proven track record of technical leadership and cross-functional mentorship.""",
            "status": "Interviewing",
            "source": "LinkedIn"
        },
        {
            "title": "Distributed Backend Engineer",
            "company": "Stripe",
            "location": "San Francisco, CA",
            "url": "https://www.linkedin.com/jobs/view/10003",
            "raw_description": """Stripe is looking for a Backend Engineer to scale our global financial settlement engine.
Responsibilities:
- Architect high-throughput distributed systems in Python, Go, and SQL.
- Optimize database transactions and queueing with Kafka and Redis.
Requirements:
- Experience building financial or payment systems at scale.
- Deep expertise in PostgreSQL, Kafka, Redis, Docker, and distributed consensus.""",
            "status": "Saved",
            "source": "LinkedIn"
        }
    ]

    for item in sample_jobs:
        intel = parse_job_intelligence(
            raw_description=item["raw_description"],
            title=item["title"],
            company=item["company"],
            candidate_skills=candidate_skills
        )
        job = Job(
            title=item["title"],
            company=item["company"],
            location=item["location"],
            url=item["url"],
            raw_description=item["raw_description"],
            status=item["status"],
            match_score=intel["match_score"],
            salary_range=intel.get("salary_range", ""),
            source=item["source"],
            workplace_type=item.get("workplace_type", "Remote"),
            employment_type="Full-time",
            seniority_level="Mid-Senior level",
            is_easy_apply=item.get("is_easy_apply", True),
            applicant_count=item.get("applicant_count", "45 applicants"),
            posted_date=item.get("posted_date", "Posted 2d ago"),
            hiring_manager=item.get("hiring_manager", {})
        )
        session.add(job)
        session.commit()
        session.refresh(job)

        job_intel = JobIntelligence(
            job_id=job.id,
            extracted_hard_skills=intel.get("extracted_hard_skills", []),
            extracted_soft_skills=intel.get("extracted_soft_skills", []),
            experience_level_required=intel.get("experience_level_required", "Mid-Senior"),
            missing_skills=intel.get("missing_skills", []),
            matched_skills=intel.get("matched_skills", []),
            summary=intel.get("summary", ""),
            role_responsibilities=intel.get("role_responsibilities", [])
        )
        session.add(job_intel)
        session.commit()
        logger.info(f"[Lifespan Seed] Seeded '{job.title}' @ '{job.company}' -> Job ID={job.id} (match_score={job.match_score}%, matched={len(job_intel.matched_skills)}, missing={len(job_intel.missing_skills)})")
    seed_duration = (time.perf_counter() - start_time) * 1000.0
    logger.info(f"[Lifespan] Sample jobs seeded successfully ({len(sample_jobs)} jobs created in {seed_duration:.1f}ms).")


# --- Request / Response Schemas ---

class JobCreatePayload(BaseModel):
    title: str
    company: str
    location: Optional[str] = "Remote"
    url: str
    raw_description: str
    status: Optional[str] = "Saved"
    salary_range: Optional[str] = ""
    source: Optional[str] = "LinkedIn"
    notes: Optional[str] = ""
    workplace_type: Optional[str] = ""
    employment_type: Optional[str] = ""
    seniority_level: Optional[str] = ""
    is_easy_apply: Optional[bool] = False
    applicant_count: Optional[str] = ""
    posted_date: Optional[str] = ""
    company_logo: Optional[str] = ""
    company_url: Optional[str] = ""
    company_size: Optional[str] = ""
    company_industry: Optional[str] = ""
    hiring_manager: Optional[Dict[str, Any]] = None
    apply_url: Optional[str] = ""
    top_skills: Optional[List[str]] = None
    company_reviews: Optional[Dict[str, Any]] = None


class UrlIngestPayload(BaseModel):
    url: str
    auto_save: Optional[bool] = True


class StatusUpdatePayload(BaseModel):
    status: str
    notes: Optional[str] = None
    applied_date: Optional[str] = None


class ProfileUpdatePayload(BaseModel):
    full_name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    linkedin_url: Optional[str] = None
    github_url: Optional[str] = None
    portfolio_url: Optional[str] = None
    location: Optional[str] = None
    master_resume_text: Optional[str] = None
    skills: Optional[List[str]] = None
    experience_blocks: Optional[List[Dict[str, Any]]] = None
    standard_answers: Optional[Dict[str, str]] = None


class ParseJobPayload(BaseModel):
    raw_description: str
    title: Optional[str] = ""
    company: Optional[str] = ""


class TailorResumePayload(BaseModel):
    job_id: Optional[int] = None
    job_title: Optional[str] = ""
    company: Optional[str] = ""
    job_description: Optional[str] = ""


class SkillCategoryPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    category: str = PydanticField(min_length=1, max_length=80)
    items: List[str] = PydanticField(default_factory=list)


class BulletItemPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = PydanticField(default="", max_length=1200)
    missing_metrics: List[str] = PydanticField(default_factory=list)


class TailoredExperienceItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: str = PydanticField(min_length=1, max_length=200)
    title: Optional[str] = PydanticField(default="", max_length=200)
    company: Optional[str] = PydanticField(default="", max_length=160)
    location: Optional[str] = PydanticField(default="", max_length=160)
    start_date: Optional[str] = PydanticField(default="", max_length=60)
    end_date: Optional[str] = PydanticField(default="", max_length=60)
    is_current: Optional[bool] = False
    period: Optional[str] = PydanticField(default="", max_length=120)
    bullets: List[str] = PydanticField(default_factory=list)
    bullet_items: List[BulletItemPayload] = PydanticField(default_factory=list)
    original_bullets: List[str] = PydanticField(default_factory=list)
    skills_used: List[str] = PydanticField(default_factory=list)


class TailoredResumeUpdatePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tailored_summary: Optional[str] = PydanticField(default=None, max_length=4000)
    tailored_experience: Optional[List[TailoredExperienceItem]] = None
    highlighted_skills: Optional[List[str]] = None
    skill_categories: Optional[List[SkillCategoryPayload]] = None
    match_strategy_notes: Optional[str] = PydanticField(default=None, max_length=4000)


class RefineBulletPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    exp_index: int = PydanticField(ge=0)
    bullet_index: int = PydanticField(ge=0)
    instruction: str = PydanticField(min_length=2, max_length=300)


class MasterExperienceBlockPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Optional[str] = PydanticField(default="", max_length=200)
    title: Optional[str] = PydanticField(default="", max_length=200)
    company: Optional[str] = PydanticField(default="", max_length=160)
    location: Optional[str] = PydanticField(default="", max_length=160)
    start_date: Optional[str] = PydanticField(default="", max_length=60)
    end_date: Optional[str] = PydanticField(default="", max_length=60)
    is_current: Optional[bool] = False
    period: Optional[str] = PydanticField(default="", max_length=120)
    skills_used: List[str] = PydanticField(default_factory=list)
    bullets: List[str] = PydanticField(default_factory=list)
    bullet_items: List[BulletItemPayload] = PydanticField(default_factory=list)


class MasterProjectBlockPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Optional[str] = PydanticField(default="", max_length=200)
    role: Optional[str] = PydanticField(default="", max_length=160)
    url: Optional[str] = PydanticField(default="", max_length=300)
    period: Optional[str] = PydanticField(default="", max_length=120)
    tech_stack: List[str] = PydanticField(default_factory=list)
    bullets: List[str] = PydanticField(default_factory=list)


class MasterEducationBlockPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    school: Optional[str] = PydanticField(default="", max_length=200)
    degree: Optional[str] = PydanticField(default="", max_length=200)
    field: Optional[str] = PydanticField(default="", max_length=160)
    start_date: Optional[str] = PydanticField(default="", max_length=60)
    end_date: Optional[str] = PydanticField(default="", max_length=60)
    location: Optional[str] = PydanticField(default="", max_length=160)
    gpa: Optional[str] = PydanticField(default="", max_length=40)


class MasterCertificationPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Optional[str] = PydanticField(default="", max_length=200)
    issuer: Optional[str] = PydanticField(default="", max_length=160)
    year: Optional[str] = PydanticField(default="", max_length=40)


class SocialLinkPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: str = PydanticField(min_length=1, max_length=60)
    url: str = PydanticField(min_length=1, max_length=500)


class MasterResumeUpdatePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    full_name: Optional[str] = PydanticField(default=None, max_length=160)
    headline: Optional[str] = PydanticField(default=None, max_length=240)
    email: Optional[str] = PydanticField(default=None, max_length=160)
    phone: Optional[str] = PydanticField(default=None, max_length=60)
    location: Optional[str] = PydanticField(default=None, max_length=160)
    linkedin_url: Optional[str] = PydanticField(default=None, max_length=300)
    github_url: Optional[str] = PydanticField(default=None, max_length=300)
    portfolio_url: Optional[str] = PydanticField(default=None, max_length=300)
    links: Optional[List[SocialLinkPayload]] = None
    summary: Optional[str] = PydanticField(default=None, max_length=4000)
    skills: Optional[List[str]] = None
    skill_categories: Optional[List[SkillCategoryPayload]] = None
    experience_blocks: Optional[List[MasterExperienceBlockPayload]] = None
    projects: Optional[List[MasterProjectBlockPayload]] = None
    education: Optional[List[MasterEducationBlockPayload]] = None
    certifications: Optional[List[MasterCertificationPayload]] = None
    languages: Optional[List[str]] = None
    sync_plain_text: bool = True


class MasterRefineBulletPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    bullet: str = PydanticField(min_length=3, max_length=3000)
    instruction: str = PydanticField(min_length=2, max_length=300)
    role: str = PydanticField(default="", max_length=200)
    company: str = PydanticField(default="", max_length=160)
    skills: List[str] = PydanticField(default_factory=list)


class MasterIntakeNotesPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    notes: str = PydanticField(min_length=10, max_length=6000)
    target_section: Literal["experience", "project", "summary"] = "experience"


class MasterSyncTextPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    raw_text: Optional[str] = PydanticField(default=None, max_length=30000)


class MasterCoachMessagePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Literal["user", "assistant"]
    content: str = PydanticField(min_length=1, max_length=20000)


class MasterCoachChatPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    messages: List[MasterCoachMessagePayload] = PydanticField(min_length=1, max_length=40)
    target_section: Literal["experience", "project", "summary"] = "experience"
    current_draft: Optional[Dict[str, Any]] = None


class ResumeCopilotPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    messages: List[MasterCoachMessagePayload] = PydanticField(min_length=1, max_length=40)
    focus_section: Literal["general", "summary", "experience", "skills"] = "general"
    mode: Literal["discuss", "draft"] = "draft"
    current_summary: Optional[str] = PydanticField(default=None, max_length=4000)
    current_experience: Optional[List[TailoredExperienceItem]] = None
    current_skills: Optional[List[str]] = None


class CopilotThreadsUpdatePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    threads: Dict[str, Dict[str, Any]] = PydanticField(default_factory=dict)


class MasterReviewPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    summary: Optional[str] = PydanticField(default=None, max_length=4000)
    skills: Optional[List[str]] = None
    skill_categories: Optional[List[SkillCategoryPayload]] = None
    experience_blocks: Optional[List[MasterExperienceBlockPayload]] = None


class CoverLetterPayload(BaseModel):
    job_id: Optional[int] = None
    job_title: Optional[str] = ""
    company: Optional[str] = ""
    job_description: Optional[str] = ""
    tone: Optional[str] = "Confident & Professional"
    hiring_manager: Optional[Dict[str, Any]] = None


class CoverLetterUpdatePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    subject_line: Optional[str] = PydanticField(default=None, max_length=500)
    cover_letter: Optional[str] = PydanticField(default=None, max_length=20000)
    recruiter_dm: Optional[str] = PydanticField(default=None, max_length=5000)
    key_hooks: Optional[List[str]] = PydanticField(default=None, max_length=20)
    tone: Optional[str] = PydanticField(default=None, max_length=120)


class DraftAnswerPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    job_id: Optional[int] = PydanticField(default=None, ge=1)
    question: Optional[str] = PydanticField(default=None, max_length=2000)
    question_label: Optional[str] = PydanticField(default=None, max_length=2000)
    job_context: Optional[str] = PydanticField(default="", max_length=6000)
    sibling_questions: List[str] = PydanticField(default_factory=list, max_length=25)
    max_chars: Optional[int] = PydanticField(default=None, ge=20, le=10000)
    jd_text: Optional[str] = PydanticField(default="", max_length=20000)
    company_name: Optional[str] = PydanticField(default="", max_length=300)
    job_url: Optional[str] = PydanticField(default="", max_length=1000)
    ats_domain: Optional[str] = PydanticField(default="", max_length=200)
    quality_mode: Literal["balanced", "pro"] = "balanced"
    used_stories: List[str] = PydanticField(default_factory=list, max_length=12)
    jd_source: Optional[str] = PydanticField(default="unspecified", max_length=40)


class DraftFeedbackPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["regenerate", "edited", "accepted"]
    edited_text: Optional[str] = PydanticField(default=None, max_length=8000)


class LearningRoadmapPayload(BaseModel):
    job_id: Optional[int] = None
    missing_skills: Optional[List[str]] = None
    job_title: Optional[str] = "Software Engineer"


class GapOpportunityRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    skills: Optional[List[str]] = PydanticField(default=None, max_length=40)


class QuizSubmissionPayload(BaseModel):
    answers: List[int]


class SignedUploadUrlRequest(BaseModel):
    filename: str
    content_type: Optional[str] = "application/pdf"


class ProcessUploadedResumePayload(BaseModel):
    object_name: str
    bucket_name: Optional[str] = None
    task_id: Optional[str] = None


class PubSubMessage(BaseModel):
    data: Optional[str] = None
    attributes: Optional[Dict[str, Any]] = None
    messageId: Optional[str] = None


class PubSubPushPayload(BaseModel):
    message: PubSubMessage
    subscription: Optional[str] = None


# --- Shared Helpers ---

def format_job(job: Job) -> dict:
    """Serializes a Job entity into a structured API response dictionary."""
    return {
        "id": job.id,
        "title": job.title,
        "company": job.company,
        "location": job.location,
        "url": job.url,
        "raw_description": job.raw_description,
        "status": job.status,
        "match_score": job.match_score,
        "salary_range": job.salary_range or "",
        "source": job.source or "LinkedIn",
        "notes": job.notes or "",
        "applied_date": job.applied_date,
        "created_at": job.created_at.isoformat() if job.created_at else None,
        "workplace_type": job.workplace_type or "",
        "employment_type": job.employment_type or "",
        "seniority_level": job.seniority_level or "",
        "is_easy_apply": bool(job.is_easy_apply),
        "applicant_count": job.applicant_count or "",
        "posted_date": job.posted_date or "",
        "company_logo": job.company_logo or "",
        "company_url": job.company_url or "",
        "company_size": job.company_size or "",
        "company_industry": job.company_industry or "",
        "hiring_manager": job.hiring_manager or {},
        "apply_url": job.apply_url or "",
        "top_skills": job.top_skills or [],
        "company_reviews": job.company_reviews or {},
    }


def extract_text_from_file(filename: str, content: bytes) -> str:
    """Extracts plain text from PDF, DOCX, or text files."""
    filename_lower = filename.lower()
    text = ""
    if filename_lower.endswith(".pdf"):
        reader = pypdf.PdfReader(io.BytesIO(content))
        pages_text = [p.extract_text() for p in reader.pages if p.extract_text()]
        text = "\n".join(pages_text)
    elif filename_lower.endswith(".docx") or filename_lower.endswith(".doc"):
        doc = docx.Document(io.BytesIO(content))
        paragraphs = [p.text for p in doc.paragraphs if p.text.strip()]
        for table in doc.tables:
            for row in table.rows:
                row_text = " | ".join([cell.text.strip() for cell in row.cells if cell.text.strip()])
                if row_text:
                    paragraphs.append(row_text)
        text = "\n".join(paragraphs)
    else:
        text = content.decode("utf-8", errors="replace")
    return text.strip()


def _commit_parsed_profile_and_rescore(session: Session, parsed_profile: Dict[str, Any], raw_text: str) -> int:
    """Single-source-of-truth helper: Updates UserProfile and re-scores all saved jobs."""
    profile = session.exec(select(UserProfile)).first()
    if not profile:
        profile = UserProfile(
            full_name=parsed_profile.get("full_name") or "Candidate",
            email=parsed_profile.get("email") or "",
            phone=parsed_profile.get("phone") or ""
        )
        session.add(profile)

    if parsed_profile.get("full_name") and parsed_profile["full_name"] != "Candidate":
        profile.full_name = parsed_profile["full_name"]
    if parsed_profile.get("email"):
        profile.email = parsed_profile["email"]
    if parsed_profile.get("phone"):
        profile.phone = parsed_profile["phone"]
    if parsed_profile.get("location"):
        profile.location = parsed_profile["location"]
    # Replace social URLs cleanly from parsed resume (avoid carrying stale values forward)
    profile.linkedin_url = parsed_profile.get("linkedin_url") or ""
    profile.github_url = parsed_profile.get("github_url") or ""
    profile.portfolio_url = parsed_profile.get("portfolio_url") or ""

    profile.master_resume_text = raw_text

    # Merge skills
    existing_skills = profile.skills or []
    new_skills = parsed_profile.get("skills", [])
    profile.skills = sorted(list(set(existing_skills + new_skills)))
    logger.info(f"[Profile Commit] Merging skills: {len(existing_skills)} existing + {len(new_skills)} parsed -> {len(profile.skills)} total unique skills.")

    if parsed_profile.get("experience_blocks"):
        profile.experience_blocks = parsed_profile["experience_blocks"]
        logger.info(f"[Profile Commit] Updated experience blocks: {len(profile.experience_blocks)} blocks.")

    # Merge standard answers
    current_std = profile.standard_answers or {}
    new_std = parsed_profile.get("standard_answers", {})
    for k, v in new_std.items():
        if not current_std.get(k) and v:
            current_std[k] = v
    profile.standard_answers = current_std

    session.add(profile)
    session.commit()
    session.refresh(profile)
    logger.info(f"[Profile Commit] Master profile updated in database: '{profile.full_name}' ({profile.email})")

    # Re-calculate match scores across saved jobs
    jobs = session.exec(select(Job)).all()
    rescored_count = 0
    rescore_start = time.perf_counter()
    logger.info(f"[Profile Rescore] Initiating synchronous re-scoring across {len(jobs)} jobs in pipeline...")
    for job in jobs:
        intel = session.exec(select(JobIntelligence).where(JobIntelligence.job_id == job.id)).first()
        if intel:
            parsed = parse_job_intelligence(
                raw_description=job.raw_description,
                title=job.title,
                company=job.company,
                candidate_skills=profile.skills
            )
            old_score = job.match_score
            job.match_score = parsed["match_score"]
            intel.matched_skills = parsed["matched_skills"]
            intel.missing_skills = parsed["missing_skills"]
            session.add(job)
            session.add(intel)
            rescored_count += 1
            logger.debug(f"[Profile Rescore] Job ID={job.id} ('{job.title}'): {old_score}% -> {job.match_score}%")
    session.commit()
    rescore_duration = (time.perf_counter() - rescore_start) * 1000.0
    logger.info(f"[Profile Rescore] Completed pipeline re-scoring: {rescored_count} jobs updated in {rescore_duration:.1f}ms.")
    return rescored_count


def _rescore_jobs_background(candidate_skills: List[str]):
    """Background task recalculating job match scores without blocking HTTP response."""
    bg_start = time.perf_counter()
    logger.info(f"[Profile Background] Commencing asynchronous job re-scoring with {len(candidate_skills)} skills...")
    try:
        with Session(engine) as bg_session:
            jobs = bg_session.exec(select(Job)).all()
            for job in jobs:
                intel = bg_session.exec(select(JobIntelligence).where(JobIntelligence.job_id == job.id)).first()
                if intel:
                    parsed = parse_job_intelligence(
                        raw_description=job.raw_description,
                        title=job.title,
                        company=job.company,
                        candidate_skills=candidate_skills
                    )
                    job.match_score = parsed["match_score"]
                    intel.matched_skills = parsed["matched_skills"]
                    intel.missing_skills = parsed["missing_skills"]
                    bg_session.add(job)
                    bg_session.add(intel)
            bg_session.commit()
            duration_ms = (time.perf_counter() - bg_start) * 1000.0
            logger.info(f"[Profile Background] Background job re-scoring completed for {len(jobs)} jobs in {duration_ms:.1f}ms.")
    except Exception as e:
        logger.warning(f"[Profile Background] Background job re-scoring failed: {e}", exc_info=True)


# --- 1. System & Profile Endpoints ---

@app.get("/health")
@app.get("/api/health")
def health_check():
    """Liveness probe reporting backend availability."""
    logger.debug("[Health Check] Probe received: reporting operational status.")
    return {"status": "ok", "app": "CLIFF Backend", "timestamp": datetime.now(timezone.utc).isoformat()}


@app.get("/api/profile")
def get_user_profile(session: Session = Depends(get_session)):
    """Retrieves the candidate's master profile and skills matrix."""
    profile = session.exec(select(UserProfile)).first()
    if not profile:
        logger.warning("[Profile] Profile requested but UserProfile table is empty.")
        raise HTTPException(status_code=404, detail="User profile not initialized")
    logger.info(f"[Profile] Fetched candidate profile: '{profile.full_name}' ({len(profile.skills or [])} skills, {len(profile.experience_blocks or [])} experiences)")
    return profile


@app.put("/api/profile")
def update_user_profile(
    payload: ProfileUpdatePayload,
    background_tasks: BackgroundTasks,
    session: Session = Depends(get_session)
):
    """Updates candidate profile fields and schedules asynchronous pipeline re-scoring."""
    profile = session.exec(select(UserProfile)).first()
    if not profile:
        logger.info("[Profile] No profile existed during update; creating empty candidate profile.")
        profile = UserProfile(full_name="", email="", phone="")
        session.add(profile)

    update_data = payload.model_dump(exclude_unset=True)
    logger.info(f"[Profile Update] Updating candidate fields: {list(update_data.keys())} for '{profile.full_name}'")
    for key, value in update_data.items():
        setattr(profile, key, value)

    session.add(profile)
    session.commit()
    session.refresh(profile)

    if profile.skills:
        logger.info(f"[Profile Update] Scheduling background re-scoring task for {len(profile.skills)} skills.")
        background_tasks.add_task(_rescore_jobs_background, profile.skills)

    logger.info(f"[Profile Update] Profile updated successfully: '{profile.full_name}' ({len(profile.skills or [])} skills)")
    return profile


@app.post("/api/profile/upload-resume")
async def upload_and_parse_resume(
    file: UploadFile = File(...),
    session: Session = Depends(get_session)
):
    """Multipart upload endpoint: parses resume text, updates profile, and re-scores jobs."""
    start_time = time.perf_counter()
    logger.info(f"[Resume Ingest] Ingesting multipart file: '{file.filename}' (content_type={file.content_type})")
    content = await file.read()
    content_len = len(content)
    if content_len == 0:
        logger.warning(f"[Resume Ingest] Rejected empty file upload: '{file.filename}'")
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")

    logger.info(f"[Resume Ingest] Read {content_len} bytes from '{file.filename}'. Extracting document text...")
    try:
        raw_text = extract_text_from_file(file.filename, content)
    except Exception as e:
        logger.error(f"[Resume Ingest] Error extracting text from {file.filename}: {e}", exc_info=True)
        raise HTTPException(status_code=400, detail=f"Failed to read file: {str(e)}")

    raw_text_len = len(raw_text)
    logger.info(f"[Resume Ingest] Extracted {raw_text_len} characters of raw text from '{file.filename}'.")
    if raw_text_len < 20:
        logger.warning(f"[Resume Ingest] Insufficient text extracted ({raw_text_len} chars) from '{file.filename}'")
        raise HTTPException(status_code=400, detail="Could not extract readable text from document.")

    parse_start = time.perf_counter()
    parsed_profile = parse_resume_to_structured_profile(raw_text)
    parse_duration = (time.perf_counter() - parse_start) * 1000.0
    logger.info(f"[Resume Ingest] Structured profile parsed in {parse_duration:.1f}ms: name='{parsed_profile.get('full_name')}', skills_count={len(parsed_profile.get('skills', []))}")

    commit_start = time.perf_counter()
    rescored_count = _commit_parsed_profile_and_rescore(session, parsed_profile, raw_text)
    commit_duration = (time.perf_counter() - commit_start) * 1000.0

    profile = session.exec(select(UserProfile)).first()
    total_duration = (time.perf_counter() - start_time) * 1000.0
    logger.info(f"[Resume Ingest] Upload processing complete in {total_duration:.1f}ms (commit={commit_duration:.1f}ms). Profile updated, {rescored_count} jobs rescored.")

    return {
        "status": "success",
        "message": f"Resume parsed successfully! Extracted {len(profile.skills)} skills and {len(profile.experience_blocks or [])} experience blocks.",
        "profile": profile,
        "rescored_jobs_count": rescored_count,
        "raw_text_length": len(raw_text)
    }


@app.post("/api/storage/signed-upload-url")
def get_signed_upload_url(
    payload: SignedUploadUrlRequest,
    session: Session = Depends(get_session)
):
    """Generates a Google Cloud Storage v4 signed PUT URL for direct browser uploads."""
    start_time = time.perf_counter()
    bucket_name = GCS_RESUMES_BUCKET
    task_id = str(uuid.uuid4())
    logger.info(f"[Storage Signed URL] Request received for filename='{payload.filename}', content_type='{payload.content_type}', task_id={task_id}")

    if not bucket_name:
        logger.info("[Storage Signed URL] GCS_RESUMES_BUCKET not configured; returning local fallback mode.")
        return {
            "mode": "local",
            "task_id": task_id,
            "message": "GCS bucket not configured; using direct local API multipart upload."
        }

    try:
        from google.cloud import storage
        import google.auth
        import google.auth.transport.requests

        credentials, project = google.auth.default()
        gcp_project = os.getenv("GCP_PROJECT_ID", project or "cliff-512020")
        client = storage.Client(credentials=credentials, project=gcp_project)
        bucket = client.bucket(bucket_name)

        ext = payload.filename.split(".")[-1].lower() if "." in payload.filename else "pdf"
        safe_filename = re.sub(r'[^a-zA-Z0-9_\.-]', '_', payload.filename)
        object_name = f"resumes/{task_id}_{safe_filename}"
        blob = bucket.blob(object_name)

        # Resolve MIME type
        content_type = payload.content_type
        if not content_type or content_type == "application/octet-stream":
            if ext == "pdf":
                content_type = "application/pdf"
            elif ext == "docx":
                content_type = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            elif ext == "doc":
                content_type = "application/msword"
            elif ext in ["txt", "md"]:
                content_type = "text/plain"
            else:
                content_type = "application/pdf"

        sign_kwargs = {
            "version": "v4",
            "expiration": timedelta(minutes=15),
            "method": "PUT",
        }

        sa_email = SERVICE_ACCOUNT_EMAIL or getattr(credentials, "service_account_email", None)
        if not (hasattr(credentials, "signer") and credentials.signer):
            if not credentials.valid:
                auth_req = google.auth.transport.requests.Request()
                credentials.refresh(auth_req)
            if sa_email:
                sign_kwargs["service_account_email"] = sa_email
                sign_kwargs["access_token"] = credentials.token

        signed_url = blob.generate_signed_url(**sign_kwargs)

        # Record tracking task
        try:
            task = ResumeUploadTask(
                task_id=task_id,
                filename=payload.filename,
                object_name=object_name,
                bucket_name=bucket_name,
                status="PENDING",
                stage_message="Signed upload URL ready. Awaiting browser upload..."
            )
            session.add(task)
            session.commit()
            logger.debug(f"[Storage Signed URL] Persisted ResumeUploadTask record {task_id}")
        except Exception as te:
            logger.warning(f"[Storage Signed URL] Could not persist tracking task {task_id}: {te}")

        duration_ms = (time.perf_counter() - start_time) * 1000.0
        logger.info(f"[Storage Signed URL] Generated signed PUT URL in {duration_ms:.1f}ms: task_id={task_id}, bucket={bucket_name}, object={object_name}")
        return {
            "mode": "gcs",
            "task_id": task_id,
            "signed_url": signed_url,
            "object_name": object_name,
            "bucket_name": bucket_name,
            "content_type": content_type,
            "expires_in_seconds": 900
        }
    except Exception as e:
        logger.warning(f"[Storage Signed URL] GCS signed URL generation failed ({e}), falling back to local mode.")
        return {
            "mode": "local",
            "task_id": task_id,
            "error": str(e),
            "message": "Falling back to local multipart upload."
        }


@app.get("/api/profile/upload-status/{task_id}")
def get_resume_upload_status(task_id: str, session: Session = Depends(get_session)):
    """Status polling endpoint for frontend to check asynchronous resume parsing progress."""
    task = session.exec(select(ResumeUploadTask).where(ResumeUploadTask.task_id == task_id)).first()
    if not task:
        logger.warning(f"[Storage Status] Task ID '{task_id}' not found.")
        raise HTTPException(status_code=404, detail=f"Task {task_id} not found.")

    logger.info(f"[Storage Status] Polled task {task_id}: status='{task.status}', message='{task.stage_message}'")
    res = {
        "task_id": task.task_id,
        "filename": task.filename,
        "status": task.status,
        "stage_message": task.stage_message,
        "error_message": task.error_message,
        "result_summary": task.result_summary,
        "rescored_jobs_count": task.rescored_jobs_count,
        "updated_at": task.updated_at.isoformat() if task.updated_at else None
    }
    if task.status == "COMPLETED":
        profile = session.exec(select(UserProfile)).first()
        res["profile"] = profile

    return res


@app.post("/api/internal/events/resume-uploaded")
async def handle_resume_uploaded_event(
    payload: PubSubPushPayload,
    session: Session = Depends(get_session)
):
    """Event-driven Pub/Sub push webhook triggered when a resume lands in Google Cloud Storage."""
    event_start = time.perf_counter()
    task = None
    try:
        if not payload.message or not payload.message.data:
            logger.warning("[Pub/Sub Event] Ignored empty push message.")
            return {"status": "ignored", "reason": "Empty message data"}

        raw_json_str = base64.b64decode(payload.message.data).decode("utf-8")
        data = json.loads(raw_json_str)
        bucket_name = data.get("bucket") or GCS_RESUMES_BUCKET
        object_name = data.get("name")
        logger.info(f"[Pub/Sub Event] Processing GCS storage event: {bucket_name}/{object_name}")

        if not object_name or not object_name.startswith("resumes/"):
            logger.info(f"[Pub/Sub Event] Ignored non-resume object: {object_name}")
            return {"status": "ignored", "reason": "Not a resume object"}

        filename_part = object_name.split("/")[-1]
        task_id = filename_part.split("_")[0] if "_" in filename_part else None

        if task_id:
            task = session.exec(select(ResumeUploadTask).where(ResumeUploadTask.task_id == task_id)).first()

        if task:
            task.status = "PROCESSING"
            task.stage_message = "Document landed in GCS. Running text extraction & AI analysis..."
            task.updated_at = datetime.now(timezone.utc)
            session.add(task)
            session.commit()
            logger.info(f"[Pub/Sub Event] Task {task_id} transitioned to PROCESSING.")

        # Download from GCS
        from google.cloud import storage
        client = storage.Client()
        bucket = client.bucket(bucket_name)
        blob = bucket.blob(object_name)

        if not blob.exists():
            logger.error(f"[Pub/Sub Event] GCS object '{object_name}' not found in bucket '{bucket_name}'")
            if task:
                task.status = "FAILED"
                task.error_message = f"Object '{object_name}' not found in GCS"
                task.updated_at = datetime.now(timezone.utc)
                session.add(task)
                session.commit()
            return {"status": "error", "reason": "Blob not found"}

        content = blob.download_as_bytes()
        logger.info(f"[Pub/Sub Event] Downloaded {len(content)} bytes from GCS. Extracting text...")
        raw_text = extract_text_from_file(filename_part, content)

        if len(raw_text) < 20:
            logger.warning(f"[Pub/Sub Event] Readable text insufficient ({len(raw_text)} chars).")
            if task:
                task.status = "FAILED"
                task.error_message = "Could not extract readable text from document."
                task.updated_at = datetime.now(timezone.utc)
                session.add(task)
                session.commit()
            return {"status": "error", "reason": "No readable text"}

        parsed_profile = parse_resume_to_structured_profile(raw_text)
        rescored_count = _commit_parsed_profile_and_rescore(session, parsed_profile, raw_text)

        if task:
            task.status = "COMPLETED"
            task.stage_message = f"Decomposition complete! Extracted {len(parsed_profile.get('skills', []))} skills. Re-scored {rescored_count} jobs."
            task.result_summary = f"Extracted {len(parsed_profile.get('skills', []))} skills and {len(parsed_profile.get('experience_blocks', []))} experience blocks."
            task.rescored_jobs_count = rescored_count
            task.updated_at = datetime.now(timezone.utc)
            session.add(task)
            session.commit()

        total_ms = (time.perf_counter() - event_start) * 1000.0
        logger.info(f"[Pub/Sub Event] Processed {object_name} successfully in {total_ms:.1f}ms. {rescored_count} jobs rescored.")
        return {"status": "success", "task_id": task_id, "rescored_jobs_count": rescored_count}

    except Exception as e:
        logger.error(f"[Pub/Sub Event] Processing error: {e}", exc_info=True)
        if task:
            task.status = "FAILED"
            task.error_message = str(e)
            task.updated_at = datetime.now(timezone.utc)
            session.add(task)
            session.commit()
        return {"status": "error", "detail": str(e)}


@app.post("/api/profile/process-uploaded-resume")
async def process_uploaded_resume(
    payload: ProcessUploadedResumePayload,
    session: Session = Depends(get_session)
):
    """Direct synchronous processor for GCS uploads (fallback if Pub/Sub push notification is delayed)."""
    start_time = time.perf_counter()
    bucket_name = payload.bucket_name or GCS_RESUMES_BUCKET
    if not bucket_name:
        logger.warning("[Storage Process] GCS bucket name missing from payload and environment.")
        raise HTTPException(status_code=400, detail="GCS bucket name not provided or configured.")

    task = None
    if payload.task_id:
        task = session.exec(select(ResumeUploadTask).where(ResumeUploadTask.task_id == payload.task_id)).first()

    logger.info(f"[Storage Process] Downloading '{payload.object_name}' from bucket '{bucket_name}' (task_id={payload.task_id})...")
    try:
        from google.cloud import storage
        client = storage.Client()
        bucket = client.bucket(bucket_name)
        blob = bucket.blob(payload.object_name)

        if not blob.exists():
            logger.error(f"[Storage Process] GCS object '{payload.object_name}' not found in bucket '{bucket_name}'")
            raise HTTPException(status_code=404, detail=f"Object '{payload.object_name}' not found in bucket '{bucket_name}'.")

        content = blob.download_as_bytes()
        filename = payload.object_name.split("/")[-1]
        logger.info(f"[Storage Process] Downloaded {len(content)} bytes for '{filename}'. Extracting text...")
    except Exception as e:
        logger.error(f"[Storage Process] GCS download error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Failed to retrieve file from GCS: {str(e)}")

    try:
        raw_text = extract_text_from_file(filename, content)
    except Exception as e:
        logger.error(f"[Storage Process] Text extraction error: {e}", exc_info=True)
        raise HTTPException(status_code=400, detail=f"Failed to read file: {str(e)}")

    if len(raw_text) < 20:
        logger.warning(f"[Storage Process] Insufficient text extracted ({len(raw_text)} chars).")
        raise HTTPException(status_code=400, detail="Could not extract readable text from document.")

    parsed_profile = parse_resume_to_structured_profile(raw_text)
    rescored_count = _commit_parsed_profile_and_rescore(session, parsed_profile, raw_text)

    profile = session.exec(select(UserProfile)).first()

    if task:
        task.status = "COMPLETED"
        task.stage_message = f"Decomposition complete! Extracted {len(profile.skills)} skills."
        task.result_summary = f"Extracted {len(profile.skills)} skills and {len(profile.experience_blocks or [])} experience blocks."
        task.rescored_jobs_count = rescored_count
        task.updated_at = datetime.now(timezone.utc)
        session.add(task)
        session.commit()

    duration_ms = (time.perf_counter() - start_time) * 1000.0
    logger.info(f"[Storage Process] Storage resume processing completed in {duration_ms:.1f}ms: profile updated with {len(profile.skills)} skills, {rescored_count} jobs rescored.")
    return {
        "status": "success",
        "message": f"Resume parsed from Cloud Storage! Extracted {len(profile.skills)} skills and {len(profile.experience_blocks or [])} experience blocks.",
        "profile": profile,
        "rescored_jobs_count": rescored_count,
        "object_name": payload.object_name,
        "task_id": payload.task_id,
        "raw_text_length": len(raw_text)
    }


# --- 2. Job Pipeline Endpoints ---

@app.post("/api/jobs/from-url")
async def ingest_job_from_url(payload: UrlIngestPayload, request: Request, session: Session = Depends(get_session)):
    """Fetches any job URL, parses out main content, extracts AI job intelligence, and optionally saves to pipeline."""
    req_id = getattr(request.state, "request_id", "-")
    target_url = payload.url.strip()
    if not target_url or not (target_url.startswith("http://") or target_url.startswith("https://")):
        logger.warning("[Jobs Ingest from URL] state=rejected request_id=%s url=%r reason=invalid_scheme", req_id, target_url)
        raise HTTPException(status_code=400, detail="Invalid URL. Must begin with http:// or https://")

    start_time = time.perf_counter()
    canonical_url = _canonicalize_job_url(target_url)
    logger.info(
        "[Jobs Ingest from URL] state=received request_id=%s auto_save=%s raw_url=%s canonical_url=%s",
        req_id,
        payload.auto_save,
        target_url,
        canonical_url,
    )

    scrape_start = time.perf_counter()
    try:
        scraped = await fetch_and_parse_url(target_url)
    except Exception as e:
        logger.exception("[Jobs Ingest from URL] state=scrape_failed request_id=%s url=%s error=%s", req_id, target_url, e)
        raise HTTPException(status_code=422, detail=f"Failed to fetch and parse URL: {str(e)}")
    scrape_ms = (time.perf_counter() - scrape_start) * 1000.0
    desc_preview = _norm_field(scraped["markdown_description"])[:140]
    logger.info(
        "[Jobs Ingest from URL] state=scraped request_id=%s scrape_ms=%.1f title=%r company=%r location=%r desc_len=%s desc_preview=%r",
        req_id,
        scrape_ms,
        scraped["title"],
        scraped["company"],
        scraped.get("location", ""),
        len(scraped["markdown_description"]),
        desc_preview,
    )

    # Auto-save or update database
    existing_job, match_kind = _find_existing_job_with_kind(session, canonical_url)
    changed_fields = (
        _get_changed_ingest_fields(
            existing_job,
            title=scraped["title"],
            company=scraped["company"],
            location=scraped.get("location") or existing_job.location,
            raw_description=scraped["markdown_description"],
        )
        if existing_job
        else []
    )
    logger.info(
        "[Jobs Ingest from URL] state=lookup request_id=%s match=%s existing_job_id=%s changed_fields=%s",
        req_id,
        match_kind,
        existing_job.id if existing_job else None,
        changed_fields,
    )
    if existing_job:
        existing_intel = session.exec(select(JobIntelligence).where(JobIntelligence.job_id == existing_job.id)).first()
        if existing_intel and not changed_fields:
            duration_ms = (time.perf_counter() - start_time) * 1000.0
            logger.info(
                "[Jobs Ingest from URL] state=idempotent_hit request_id=%s job_id=%s url=%s score=%s%% skipped_llm=true duration_ms=%.1f",
                req_id,
                existing_job.id,
                canonical_url,
                existing_job.match_score,
                duration_ms,
            )
            return {
                "success": True,
                "action": "unchanged",
                "scraped": scraped,
                "intelligence": _serialize_existing_intelligence(existing_intel, existing_job.match_score),
                "job": format_job(existing_job),
            }

    profile = session.exec(select(UserProfile)).first()
    candidate_skills = profile.skills if profile else []
    ai_start = time.perf_counter()
    intel_data = parse_job_intelligence(
        raw_description=scraped["markdown_description"],
        title=scraped["title"],
        company=scraped["company"],
        candidate_skills=candidate_skills
    )
    ai_ms = (time.perf_counter() - ai_start) * 1000.0
    logger.info(
        "[Jobs Ingest from URL] state=ai_parsed request_id=%s ai_ms=%.1f candidate_skills=%s score=%s%% level=%r hard_skills=%s matched=%s missing=%s summary_preview=%r",
        req_id,
        ai_ms,
        len(candidate_skills),
        intel_data.get("match_score"),
        intel_data.get("experience_level_required"),
        intel_data.get("extracted_hard_skills", []),
        intel_data.get("matched_skills", []),
        intel_data.get("missing_skills", []),
        _norm_field(intel_data.get("summary", ""))[:120],
    )

    if not payload.auto_save:
        duration_ms = (time.perf_counter() - start_time) * 1000.0
        logger.info(f"[Jobs Ingest from URL] Preview extraction completed (auto_save=False) in {duration_ms:.1f}ms: match_score={intel_data.get('match_score')}%")
        return {
            "success": True,
            "scraped": scraped,
            "intelligence": intel_data,
            "job": None
        }

    if existing_job:
        old_score = existing_job.match_score
        existing_job.title = scraped["title"]
        existing_job.company = scraped["company"]
        existing_job.location = scraped.get("location") or existing_job.location
        existing_job.raw_description = scraped["markdown_description"]
        existing_job.match_score = intel_data["match_score"]
        if intel_data.get("salary_range"):
            existing_job.salary_range = intel_data["salary_range"]
        if intel_data.get("workplace_type"):
            existing_job.workplace_type = intel_data["workplace_type"]
        session.add(existing_job)
        session.commit()
        session.refresh(existing_job)

        existing_intel = session.exec(select(JobIntelligence).where(JobIntelligence.job_id == existing_job.id)).first()
        if existing_intel:
            existing_intel.extracted_hard_skills = intel_data.get("extracted_hard_skills", [])
            existing_intel.extracted_soft_skills = intel_data.get("extracted_soft_skills", [])
            existing_intel.experience_level_required = intel_data.get("experience_level_required", "Mid-Senior")
            existing_intel.missing_skills = intel_data.get("missing_skills", [])
            existing_intel.matched_skills = intel_data.get("matched_skills", [])
            existing_intel.summary = intel_data.get("summary", "")
            existing_intel.role_responsibilities = intel_data.get("role_responsibilities", [])
            session.add(existing_intel)
        else:
            new_intel = JobIntelligence(
                job_id=existing_job.id,
                extracted_hard_skills=intel_data.get("extracted_hard_skills", []),
                extracted_soft_skills=intel_data.get("extracted_soft_skills", []),
                experience_level_required=intel_data.get("experience_level_required", "Mid-Senior"),
                missing_skills=intel_data.get("missing_skills", []),
                matched_skills=intel_data.get("matched_skills", []),
                summary=intel_data.get("summary", ""),
                role_responsibilities=intel_data.get("role_responsibilities", [])
            )
            session.add(new_intel)
        session.commit()
        target_job = existing_job
        action = "updated"
        logger.info(f"[Jobs Ingest from URL] Updated existing Job ID={existing_job.id} (match_score: {old_score}% -> {existing_job.match_score}%)")
    else:
        new_job = Job(
            title=scraped["title"],
            company=scraped["company"],
            location=scraped.get("location", "Remote"),
            url=canonical_url,
            raw_description=scraped["markdown_description"],
            status="Saved",
            match_score=intel_data["match_score"],
            salary_range=intel_data.get("salary_range", ""),
            workplace_type=intel_data.get("workplace_type", ""),
            source="URL Scraper"
        )
        session.add(new_job)
        try:
            session.commit()
            session.refresh(new_job)
        except IntegrityError:
            session.rollback()
            raced_job = _find_existing_job_by_url(session, canonical_url)
            if not raced_job:
                raise
            raced_intel = session.exec(select(JobIntelligence).where(JobIntelligence.job_id == raced_job.id)).first()
            logger.warning(
                "[Jobs Ingest from URL] state=concurrent_insert_dedup url=%s job_id=%s",
                canonical_url,
                raced_job.id,
            )
            return {
                "success": True,
                "action": "unchanged",
                "scraped": scraped,
                "intelligence": (
                    _serialize_existing_intelligence(raced_intel, raced_job.match_score)
                    if raced_intel
                    else intel_data
                ),
                "job": format_job(raced_job),
            }

        intelligence = JobIntelligence(
            job_id=new_job.id,
            extracted_hard_skills=intel_data.get("extracted_hard_skills", []),
            extracted_soft_skills=intel_data.get("extracted_soft_skills", []),
            experience_level_required=intel_data.get("experience_level_required", "Mid-Senior"),
            missing_skills=intel_data.get("missing_skills", []),
            matched_skills=intel_data.get("matched_skills", []),
            summary=intel_data.get("summary", ""),
            role_responsibilities=intel_data.get("role_responsibilities", [])
        )
        session.add(intelligence)
        session.commit()
        session.refresh(intelligence)
        target_job = new_job
        action = "created"
        logger.info(f"[Jobs Ingest from URL] Created new Job ID={new_job.id} (match_score: {new_job.match_score}%)")

    duration_ms = (time.perf_counter() - start_time) * 1000.0
    logger.info(f"[Jobs Ingest from URL] Ingest pipeline completed: {action} Job ID={target_job.id} ('{target_job.title}' @ '{target_job.company}') in {duration_ms:.1f}ms")

    return {
        "success": True,
        "action": action,
        "scraped": scraped,
        "intelligence": intel_data,
        "job": format_job(target_job)
    }


@app.get("/api/proxy")
async def proxy_url(url: str, mode: Optional[str] = "live"):
    """In-app browser proxy endpoint.
    
    In 'live' mode: fetches external page, removes framing protection headers (X-Frame-Options/CSP),
    injects <base href="...">, and renders inside CLIFF's integrated browser.
    In 'reader' mode: extracts clean typography-optimized reader layout.
    """
    target_url = url.strip()
    if not target_url or not (target_url.startswith("http://") or target_url.startswith("https://")):
        logger.warning(f"[Proxy] Invalid URL format rejected: '{target_url}'")
        raise HTTPException(status_code=400, detail="Invalid URL format")

    proxy_start = time.perf_counter()
    logger.info(f"[Proxy] Incoming proxy request: url='{target_url}', mode='{mode}'")

    if mode == "reader":
        try:
            scraped = await fetch_and_parse_url(target_url)
            html = generate_reader_mode_html(
                title=scraped["title"],
                company=scraped["company"],
                location=scraped["location"],
                markdown_body=scraped["markdown_description"],
                source_url=target_url
            )
            duration_ms = (time.perf_counter() - proxy_start) * 1000.0
            logger.info(f"[Proxy] Reader mode served for '{target_url}' ({len(html)} bytes in {duration_ms:.1f}ms)")
            return HTMLResponse(content=html, status_code=200)
        except Exception as e:
            logger.warning(f"[Proxy] Reader mode generation failed for {target_url}: {e}")
            return HTMLResponse(
                content=f"<html><body style='font-family:sans-serif;padding:32px;background:#FAF8F5;'><h3>Reader Mode Unavailable</h3><p>{str(e)}</p><p><a href='{target_url}' target='_blank'>Open original external page ↗</a></p></body></html>",
                status_code=200
            )

    # Live proxy mode
    try:
        import httpx
        from scraper import BROWSER_HEADERS
        async with httpx.AsyncClient(headers=BROWSER_HEADERS, follow_redirects=True, timeout=15.0) as client:
            resp = await client.get(target_url)
            resp.raise_for_status()
            final_url = str(resp.url)
            modified_html = rewrite_html_for_proxy(resp.text, final_url)
            headers = {
                "Content-Type": "text/html; charset=utf-8",
                "Cache-Control": "no-cache"
            }
            duration_ms = (time.perf_counter() - proxy_start) * 1000.0
            logger.info(f"[Proxy] Live proxy served for '{final_url}' ({len(modified_html)} bytes in {duration_ms:.1f}ms)")
            return HTMLResponse(content=modified_html, status_code=200, headers=headers)
    except Exception as e:
        logger.warning(f"[Proxy] Live proxy failed for {target_url} ({e}); falling back to reader mode.")
        try:
            scraped = await fetch_and_parse_url(target_url)
            html = generate_reader_mode_html(
                title=scraped["title"],
                company=scraped["company"],
                location=scraped["location"],
                markdown_body=scraped["markdown_description"],
                source_url=target_url
            )
            duration_ms = (time.perf_counter() - proxy_start) * 1000.0
            logger.info(f"[Proxy] Fallback reader mode served for '{target_url}' in {duration_ms:.1f}ms")
            return HTMLResponse(content=html, status_code=200)
        except Exception as e2:
            logger.error(f"[Proxy] Fallback reader mode also failed for {target_url}: {e2}", exc_info=True)
            return HTMLResponse(
                content=f"<html><body style='font-family:sans-serif;padding:32px;background:#FAF8F5;color:#292524;'><h3>CLIFF Integrated Browser</h3><p>Unable to embed <code>{target_url}</code> directly ({str(e)}).</p><p><a href='{target_url}' target='_blank' style='display:inline-block;padding:8px 16px;background:#C25E38;color:#fff;border-radius:6px;text-decoration:none;'>Open Directly in New Tab ↗</a></p></body></html>",
                status_code=200
            )


def _canonicalize_job_url(raw_url: str) -> str:
    """Normalizes incoming job URLs so ATS sub-routes (e.g. Ashby /application, Rippling /apply) deduplicate."""
    cleaned = (raw_url or "").strip()
    try:
        parts = urlsplit(cleaned)
        host = (parts.hostname or "").lower()
        if host.endswith("ashbyhq.com"):
            path = re.sub(r"/application/?$", "", parts.path, flags=re.IGNORECASE).rstrip("/")
            return urlunsplit((parts.scheme, parts.netloc, path, "", ""))
        if host == "ats.rippling.com":
            path = re.sub(r"/(?:application|apply)/?$", "", parts.path, flags=re.IGNORECASE).rstrip("/")
            return urlunsplit((parts.scheme, parts.netloc, path, "", ""))
        if host == "naukri.com" or host.endswith(".naukri.com"):
            path = parts.path.rstrip("/")
            return urlunsplit(("https", "www.naukri.com", path, "", ""))
    except Exception as exc:
        logger.warning("[Jobs Ingest] URL canonicalization fallback for url=%s error=%s", cleaned, exc)
    return cleaned


def _extract_naukri_job_id(canonical_url: str) -> Optional[str]:
    """Extracts the trailing numeric Naukri job ID from a canonical Naukri URL."""
    parts = urlsplit(canonical_url)
    host = (parts.hostname or "").lower()
    if host != "www.naukri.com" and host != "naukri.com" and not host.endswith(".naukri.com"):
        return None
    match = re.search(r"-(\d{8,})$", parts.path.rstrip("/"))
    return match.group(1) if match else None


def _find_existing_job_with_kind(session: Session, canonical_url: str) -> tuple[Optional[Job], str]:
    """Finds an existing Job by canonical URL or Naukri job ID, returning (job, match_kind)."""
    existing = session.exec(select(Job).where(Job.url == canonical_url)).first()
    if existing:
        return existing, "exact_url"
    naukri_id = _extract_naukri_job_id(canonical_url)
    if naukri_id:
        by_id = session.exec(
            select(Job).where(Job.url.like(f"https://www.naukri.com/%-{naukri_id}"))
        ).first()
        if by_id:
            return by_id, f"naukri_job_id:{naukri_id}"
    return None, "none"


def _find_existing_job_by_url(session: Session, canonical_url: str) -> Optional[Job]:
    """Finds an existing Job by canonical URL, falling back to Naukri job-ID matching across slug changes."""
    job, _ = _find_existing_job_with_kind(session, canonical_url)
    return job


def _norm_field(value: Optional[str]) -> str:
    return " ".join((value or "").split()).strip()


def _sanitize_http_url(raw: Optional[str]) -> str:
    """Allows only http:// or https:// URLs with a valid hostname; drops unsafe schemes."""
    cleaned = (raw or "").strip()
    if not cleaned:
        return ""
    try:
        parsed = urlsplit(cleaned)
        if parsed.scheme.lower() in ("http", "https") and parsed.netloc:
            return cleaned
    except Exception:
        return ""
    return ""


def _sanitize_top_skills(raw: Optional[List[str]]) -> List[str]:
    """Deduplicates and trims top skills listed on the job posting."""
    seen = set()
    cleaned: List[str] = []
    for item in raw or []:
        text = _norm_field(str(item))
        if not text or len(text) > 60:
            continue
        key = text.lower()
        if key not in seen:
            seen.add(key)
            cleaned.append(text)
        if len(cleaned) >= 25:
            break
    return cleaned


def _sanitize_company_reviews(raw: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Sanitizes company rating/review metadata and validates embedded URLs."""
    if not isinstance(raw, dict):
        return {}
    out: Dict[str, Any] = {}
    for key in ("rating", "review_count", "legal_name", "source"):
        val = _norm_field(str(raw.get(key) or ""))
        if val:
            out[key] = val[:160]
    for url_key in ("reviews_url", "website_url"):
        safe_url = _sanitize_http_url(raw.get(url_key))
        if safe_url:
            out[url_key] = safe_url
    return out


def _get_changed_ingest_fields(
    existing_job: Job,
    *,
    title: str,
    company: str,
    location: Optional[str],
    raw_description: str,
    salary_range: Optional[str] = None,
    workplace_type: Optional[str] = None,
    company_url: Optional[str] = None,
    apply_url: Optional[str] = None,
    top_skills: Optional[List[str]] = None,
    company_reviews: Optional[Dict[str, Any]] = None,
) -> List[str]:
    """Returns the list of core job fields that changed relative to the stored Job record."""
    changed: List[str] = []
    if _norm_field(existing_job.title) != _norm_field(title):
        changed.append("title")
    if _norm_field(existing_job.company) != _norm_field(company):
        changed.append("company")
    if _norm_field(existing_job.raw_description) != _norm_field(raw_description):
        changed.append("raw_description")
    if location and _norm_field(existing_job.location) != _norm_field(location):
        changed.append("location")
    if salary_range and _norm_field(existing_job.salary_range) != _norm_field(salary_range):
        changed.append("salary_range")
    if workplace_type and _norm_field(existing_job.workplace_type) != _norm_field(workplace_type):
        changed.append("workplace_type")
    if company_url and _norm_field(existing_job.company_url) != _norm_field(company_url):
        changed.append("company_url")
    if apply_url and _norm_field(existing_job.apply_url) != _norm_field(apply_url):
        changed.append("apply_url")
    if top_skills and (existing_job.top_skills or []) != top_skills:
        changed.append("top_skills")
    if company_reviews and (existing_job.company_reviews or {}) != company_reviews:
        changed.append("company_reviews")
    return changed


def _is_job_ingest_unchanged(
    existing_job: Job,
    *,
    title: str,
    company: str,
    location: Optional[str],
    raw_description: str,
    salary_range: Optional[str] = None,
    workplace_type: Optional[str] = None,
) -> bool:
    """Returns True when an incoming ingest carries the same core job content as the stored record."""
    return not _get_changed_ingest_fields(
        existing_job,
        title=title,
        company=company,
        location=location,
        raw_description=raw_description,
        salary_range=salary_range,
        workplace_type=workplace_type,
    )


def _serialize_existing_intelligence(intel: JobIntelligence, match_score: int) -> Dict[str, Any]:
    """Serializes stored JobIntelligence into the same response shape as parse_job_intelligence."""
    return {
        "extracted_hard_skills": intel.extracted_hard_skills or [],
        "extracted_soft_skills": intel.extracted_soft_skills or [],
        "experience_level_required": intel.experience_level_required or "Mid-Senior",
        "missing_skills": intel.missing_skills or [],
        "matched_skills": intel.matched_skills or [],
        "summary": intel.summary or "",
        "role_responsibilities": intel.role_responsibilities or [],
        "match_score": match_score,
    }


@app.post("/api/jobs")
def create_or_ingest_job(payload: JobCreatePayload, request: Request, session: Session = Depends(get_session)):
    """Ingests or updates a job application, extracting skills and calculating match scores."""
    start_time = time.perf_counter()
    req_id = getattr(request.state, "request_id", "-")
    raw_url = payload.url
    canonical_url = _canonicalize_job_url(raw_url)
    payload.url = canonical_url
    safe_company_url = _sanitize_http_url(payload.company_url)
    safe_apply_url = _sanitize_http_url(payload.apply_url)
    safe_top_skills = _sanitize_top_skills(payload.top_skills)
    safe_company_reviews = _sanitize_company_reviews(payload.company_reviews)
    desc_preview = _norm_field(payload.raw_description)[:140]
    logger.info(
        "[Jobs Ingest] state=received request_id=%s source=%s title=%r company=%r location=%r salary=%r workplace=%r posted=%r top_skills=%s has_apply_url=%s has_reviews=%s desc_len=%s desc_preview=%r raw_url=%s canonical_url=%s",
        req_id,
        payload.source,
        payload.title,
        payload.company,
        payload.location,
        payload.salary_range,
        payload.workplace_type,
        payload.posted_date,
        len(safe_top_skills),
        bool(safe_apply_url),
        bool(safe_company_reviews),
        len(payload.raw_description or ""),
        desc_preview,
        raw_url,
        canonical_url,
    )

    existing_job = _find_existing_job_by_url(session, canonical_url)
    match_kind = "none"
    if existing_job:
        match_kind = "exact_url" if existing_job.url == canonical_url else f"naukri_job_id:{_extract_naukri_job_id(canonical_url)}"
    changed_fields = (
        _get_changed_ingest_fields(
            existing_job,
            title=payload.title,
            company=payload.company,
            location=payload.location,
            raw_description=payload.raw_description,
            salary_range=payload.salary_range,
            workplace_type=payload.workplace_type,
            company_url=safe_company_url,
            apply_url=safe_apply_url,
            top_skills=safe_top_skills,
            company_reviews=safe_company_reviews,
        )
        if existing_job
        else []
    )
    logger.info(
        "[Jobs Ingest] state=lookup request_id=%s match=%s existing_job_id=%s changed_fields=%s",
        req_id,
        match_kind,
        existing_job.id if existing_job else None,
        changed_fields,
    )
    if existing_job:
        existing_intel = session.exec(select(JobIntelligence).where(JobIntelligence.job_id == existing_job.id)).first()
        if existing_intel and not changed_fields:
            duration_ms = (time.perf_counter() - start_time) * 1000.0
            logger.info(
                "[Jobs Ingest] state=idempotent_hit request_id=%s job_id=%s url=%s score=%s%% skipped_llm=true duration_ms=%.1f",
                req_id,
                existing_job.id,
                canonical_url,
                existing_job.match_score,
                duration_ms,
            )
            return {
                "job": format_job(existing_job),
                "intelligence": _serialize_existing_intelligence(existing_intel, existing_job.match_score),
                "action": "unchanged",
            }

    profile = session.exec(select(UserProfile)).first()
    candidate_skills = profile.skills if profile else []
    ai_start = time.perf_counter()
    intel_data = parse_job_intelligence(
        raw_description=payload.raw_description,
        title=payload.title,
        company=payload.company,
        candidate_skills=candidate_skills
    )
    ai_ms = (time.perf_counter() - ai_start) * 1000.0
    logger.info(
        "[Jobs Ingest] state=ai_parsed request_id=%s ai_ms=%.1f candidate_skills=%s score=%s%% level=%r hard_skills=%s matched=%s missing=%s resp_count=%s summary_preview=%r",
        req_id,
        ai_ms,
        len(candidate_skills),
        intel_data.get("match_score"),
        intel_data.get("experience_level_required"),
        intel_data.get("extracted_hard_skills", []),
        intel_data.get("matched_skills", []),
        intel_data.get("missing_skills", []),
        len(intel_data.get("role_responsibilities", [])),
        _norm_field(intel_data.get("summary", ""))[:120],
    )

    if existing_job:
        old_score = existing_job.match_score
        existing_job.title = payload.title
        existing_job.company = payload.company
        existing_job.location = payload.location or existing_job.location
        existing_job.raw_description = payload.raw_description
        existing_job.match_score = intel_data["match_score"]
        if payload.salary_range:
            existing_job.salary_range = payload.salary_range
        elif intel_data.get("salary_range"):
            existing_job.salary_range = intel_data["salary_range"]
        
        if payload.workplace_type:
            existing_job.workplace_type = payload.workplace_type
        elif not existing_job.workplace_type and intel_data.get("workplace_type"):
            existing_job.workplace_type = intel_data["workplace_type"]

        if payload.employment_type: existing_job.employment_type = payload.employment_type
        if payload.seniority_level: existing_job.seniority_level = payload.seniority_level
        if payload.is_easy_apply is not None: existing_job.is_easy_apply = payload.is_easy_apply
        if payload.applicant_count: existing_job.applicant_count = payload.applicant_count
        if payload.posted_date: existing_job.posted_date = payload.posted_date
        if payload.company_logo: existing_job.company_logo = payload.company_logo
        if safe_company_url: existing_job.company_url = safe_company_url
        if payload.company_size: existing_job.company_size = payload.company_size
        if payload.company_industry: existing_job.company_industry = payload.company_industry
        if payload.hiring_manager: existing_job.hiring_manager = payload.hiring_manager
        if safe_apply_url: existing_job.apply_url = safe_apply_url
        if safe_top_skills: existing_job.top_skills = safe_top_skills
        if safe_company_reviews: existing_job.company_reviews = safe_company_reviews

        session.add(existing_job)
        session.commit()
        session.refresh(existing_job)

        existing_intel = session.exec(select(JobIntelligence).where(JobIntelligence.job_id == existing_job.id)).first()
        if existing_intel:
            existing_intel.extracted_hard_skills = intel_data.get("extracted_hard_skills", [])
            existing_intel.extracted_soft_skills = intel_data.get("extracted_soft_skills", [])
            existing_intel.experience_level_required = intel_data.get("experience_level_required", "Mid-Senior")
            existing_intel.missing_skills = intel_data.get("missing_skills", [])
            existing_intel.matched_skills = intel_data.get("matched_skills", [])
            existing_intel.summary = intel_data.get("summary", "")
            existing_intel.role_responsibilities = intel_data.get("role_responsibilities", [])
            session.add(existing_intel)
        else:
            new_intel = JobIntelligence(
                job_id=existing_job.id,
                extracted_hard_skills=intel_data.get("extracted_hard_skills", []),
                extracted_soft_skills=intel_data.get("extracted_soft_skills", []),
                experience_level_required=intel_data.get("experience_level_required", "Mid-Senior"),
                missing_skills=intel_data.get("missing_skills", []),
                matched_skills=intel_data.get("matched_skills", []),
                summary=intel_data.get("summary", ""),
                role_responsibilities=intel_data.get("role_responsibilities", [])
            )
            session.add(new_intel)
        session.commit()

        duration_ms = (time.perf_counter() - start_time) * 1000.0
        logger.info(f"[Jobs Ingest] Updated existing Job ID={existing_job.id} (match_score: {old_score}% -> {existing_job.match_score}%) in {duration_ms:.1f}ms")
        return {"job": format_job(existing_job), "intelligence": intel_data, "action": "updated"}

    # Create new job
    job = Job(
        title=payload.title,
        company=payload.company,
        location=payload.location or "Remote",
        url=payload.url,
        raw_description=payload.raw_description,
        status=payload.status or "Saved",
        match_score=intel_data["match_score"],
        salary_range=payload.salary_range or intel_data.get("salary_range", ""),
        source=payload.source or "LinkedIn",
        notes=payload.notes or "",
        workplace_type=payload.workplace_type or intel_data.get("workplace_type", ""),
        employment_type=payload.employment_type or "",
        seniority_level=payload.seniority_level or "",
        is_easy_apply=bool(payload.is_easy_apply),
        applicant_count=payload.applicant_count or "",
        posted_date=payload.posted_date or "",
        company_logo=payload.company_logo or "",
        company_url=safe_company_url,
        company_size=payload.company_size or "",
        company_industry=payload.company_industry or "",
        hiring_manager=payload.hiring_manager or {},
        apply_url=safe_apply_url,
        top_skills=safe_top_skills,
        company_reviews=safe_company_reviews,
    )
    session.add(job)
    try:
        session.commit()
        session.refresh(job)
    except IntegrityError:
        session.rollback()
        raced_job = _find_existing_job_by_url(session, canonical_url)
        if not raced_job:
            raise
        raced_intel = session.exec(select(JobIntelligence).where(JobIntelligence.job_id == raced_job.id)).first()
        logger.warning(
            "[Jobs Ingest] state=concurrent_insert_dedup url=%s job_id=%s",
            canonical_url,
            raced_job.id,
        )
        return {
            "job": format_job(raced_job),
            "intelligence": (
                _serialize_existing_intelligence(raced_intel, raced_job.match_score)
                if raced_intel
                else intel_data
            ),
            "action": "unchanged",
        }

    intelligence = JobIntelligence(
        job_id=job.id,
        extracted_hard_skills=intel_data.get("extracted_hard_skills", []),
        extracted_soft_skills=intel_data.get("extracted_soft_skills", []),
        experience_level_required=intel_data.get("experience_level_required", "Mid-Senior"),
        missing_skills=intel_data.get("missing_skills", []),
        matched_skills=intel_data.get("matched_skills", []),
        summary=intel_data.get("summary", ""),
        role_responsibilities=intel_data.get("role_responsibilities", [])
    )
    session.add(intelligence)
    session.commit()
    session.refresh(intelligence)

    duration_ms = (time.perf_counter() - start_time) * 1000.0
    logger.info(f"[Jobs Ingest] Created new Job ID={job.id} in {duration_ms:.1f}ms (score={job.match_score}%, matched={len(intelligence.matched_skills)}, missing={len(intelligence.missing_skills)})")
    return {"job": format_job(job), "intelligence": intel_data, "action": "created"}


def _serialize_tailored_status(record: Optional[TailoredResume]) -> Optional[Dict[str, Any]]:
    """Returns lightweight per-job tailoring progress for Pipeline cards and Job Detail views."""
    if not record:
        return None
    return {
        "resume_id": record.id,
        "version": record.version or 1,
        "tailored_match_score": record.tailored_match_score or 0,
        "matched_keywords": list(record.matched_keywords or []),
        "missing_keywords": list(record.missing_keywords or []),
        "updated_at": record.updated_at.isoformat() if record.updated_at else None,
    }


@app.get("/api/jobs")
def get_jobs(status: Optional[str] = None, session: Session = Depends(get_session)):
    """Retrieves all tracked jobs, optionally filtered by status, hydrated with intelligence and tailoring state."""
    start_time = time.perf_counter()
    query = select(Job)
    if status:
        query = query.where(Job.status == status)

    jobs = session.exec(query.order_by(Job.created_at.desc())).all()
    job_ids = [j.id for j in jobs if j.id is not None]
    tailored_by_job: Dict[int, TailoredResume] = {}
    if job_ids:
        for tr in session.exec(select(TailoredResume).where(TailoredResume.job_id.in_(job_ids))).all():
            if tr.job_id is not None:
                tailored_by_job[tr.job_id] = tr

    results = []
    for job in jobs:
        intel = session.exec(select(JobIntelligence).where(JobIntelligence.job_id == job.id)).first()
        item = format_job(job)
        item["intelligence"] = intel.model_dump() if intel else None
        item["tailored_status"] = _serialize_tailored_status(tailored_by_job.get(job.id))
        results.append(item)

    duration_ms = (time.perf_counter() - start_time) * 1000.0
    logger.info(f"[Jobs Query] Returning {len(results)} jobs (filter={repr(status)}) in {duration_ms:.1f}ms")
    return results


@app.get("/api/jobs/active-urls")
def get_active_job_urls(session: Session = Depends(get_session)):
    """Returns active job URLs for browser extension background synchronization."""
    active_statuses = ["Saved", "Applied", "Interviewing"]
    jobs = session.exec(select(Job).where(Job.status.in_(active_statuses))).all()
    logger.info(f"[Jobs Sync] Returning {len(jobs)} active job URLs for browser extension.")
    return [{"id": j.id, "url": j.url, "company": j.company, "title": j.title, "status": j.status} for j in jobs]


@app.get("/api/jobs/{job_id}")
def get_job_detail(job_id: int, session: Session = Depends(get_session)):
    """Fetches full job metadata, intelligence breakdown, and tailoring state by ID."""
    job = session.get(Job, job_id)
    if not job:
        logger.warning(f"[Job Detail] Job ID={job_id} not found.")
        raise HTTPException(status_code=404, detail=f"Job {job_id} not found")
    intel = session.exec(select(JobIntelligence).where(JobIntelligence.job_id == job.id)).first()
    tr = session.exec(select(TailoredResume).where(TailoredResume.job_id == job.id)).first()
    res = format_job(job)
    res["intelligence"] = intel.model_dump() if intel else None
    res["tailored_status"] = _serialize_tailored_status(tr)
    logger.info(f"[Job Detail] Retrieved Job ID={job_id} ('{job.title}' @ '{job.company}', status='{job.status}', match_score={job.match_score}%)")
    return res


@app.post("/api/jobs/{job_id}/gap-opportunities")
def get_job_gap_opportunities(
    job_id: int,
    payload: Optional[GapOpportunityRequest] = None,
    session: Session = Depends(get_session),
):
    """Analyzes a job's missing skills against the existing Master Resume without inventing projects."""
    start_time = time.perf_counter()
    job = session.get(Job, job_id)
    if not job:
        logger.warning("[Gap Opportunities] state=not_found job_id=%s", job_id)
        raise HTTPException(status_code=404, detail=f"Job {job_id} not found")

    intel = session.exec(select(JobIntelligence).where(JobIntelligence.job_id == job.id)).first()
    profile = session.exec(select(UserProfile)).first()

    target_skills = (
        payload.skills
        if payload and payload.skills is not None
        else list((intel.missing_skills or []) if intel else [])
    )
    sections = resolve_resume_sections(profile) if profile else {}
    summary = str(sections.get("summary") or "")
    projects = list(sections.get("projects") or [])
    experiences = list((profile.experience_blocks or []) if profile else [])
    candidate_skills = list((profile.skills or []) if profile else [])

    logger.info(
        "[Gap Opportunities] state=analyzing job_id=%s gaps=%d experiences=%d projects=%d",
        job_id,
        len(target_skills),
        len(experiences),
        len(projects),
    )
    try:
        analysis = analyze_skill_gap_opportunities(
            job_title=job.title,
            company=job.company,
            raw_description=job.raw_description or "",
            missing_skills=target_skills,
            profile_summary=summary,
            experience_blocks=experiences,
            project_blocks=projects,
            candidate_skills=candidate_skills,
        )
    except RuntimeError as exc:
        logger.error("[Gap Opportunities] state=vertex_error job_id=%s error=%s", job_id, exc)
        raise HTTPException(status_code=502, detail=f"Gap opportunity analysis failed: {exc}")

    duration_ms = round((time.perf_counter() - start_time) * 1000.0, 1)
    logger.info("[Gap Opportunities] state=completed job_id=%s duration_ms=%.1f", job_id, duration_ms)
    return {"job_id": job.id, "duration_ms": duration_ms, **analysis}


@app.put("/api/jobs/{job_id}/status")
def update_job_status(job_id: int, payload: StatusUpdatePayload, session: Session = Depends(get_session)):
    """Transitions a job status (e.g. Saved -> Applied -> Interviewing)."""
    job = session.get(Job, job_id)
    if not job:
        logger.warning(f"[Job Status] Cannot update non-existent Job ID={job_id}")
        raise HTTPException(status_code=404, detail=f"Job {job_id} not found")

    old_status = job.status
    job.status = payload.status
    if payload.notes is not None:
        job.notes = payload.notes
    if payload.applied_date:
        job.applied_date = payload.applied_date
    elif payload.status == "Applied" and not job.applied_date:
        job.applied_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")

    session.add(job)
    session.commit()
    session.refresh(job)
    logger.info(f"[Job Status] Job ID={job_id} ('{job.title}' @ '{job.company}') status transitioned: {old_status} -> {job.status}")
    return job.model_dump()


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: int, session: Session = Depends(get_session)):
    """Deletes a job and cascades deletion across learning modules and intelligence."""
    job = session.get(Job, job_id)
    if not job:
        logger.warning(f"[Job Delete] Cannot delete non-existent Job ID={job_id}")
        raise HTTPException(status_code=404, detail=f"Job {job_id} not found")

    title = job.title
    company = job.company

    # 1. Cascade delete child records
    modules = session.exec(select(JobLearningModule).where(JobLearningModule.job_id == job.id)).all()
    for m in modules:
        session.delete(m)

    intels = session.exec(select(JobIntelligence).where(JobIntelligence.job_id == job.id)).all()
    for intel in intels:
        session.delete(intel)

    tailored_resumes = session.exec(select(TailoredResume).where(TailoredResume.job_id == job.id)).all()
    for tr in tailored_resumes:
        session.delete(tr)

    cover_letters = session.exec(select(CoverLetter).where(CoverLetter.job_id == job.id)).all()
    for cl in cover_letters:
        session.delete(cl)
    session.flush()

    # 2. Delete parent job
    session.delete(job)
    session.commit()
    logger.info(
        "[Job Delete] Deleted Job ID=%s ('%s' @ '%s'): cascaded %s intelligence, %s LMS modules, %s tailored resumes, %s cover letters.",
        job_id,
        title,
        company,
        len(intels),
        len(modules),
        len(tailored_resumes),
        len(cover_letters),
    )
    return {"message": "Job deleted successfully", "id": job_id}


# --- 3. AI Studio Endpoints ---

@app.post("/api/ai/parse-job")
def api_parse_job(payload: ParseJobPayload, session: Session = Depends(get_session)):
    """Parses arbitrary job description text without persisting it."""
    start_time = time.perf_counter()
    profile = session.exec(select(UserProfile)).first()
    skills = profile.skills if profile else []
    logger.info(f"[AI Parse Job] Parsing ad-hoc job description: title='{payload.title}', company='{payload.company}', desc_len={len(payload.raw_description)} chars, candidate_skills={len(skills)}")
    result = parse_job_intelligence(
        raw_description=payload.raw_description,
        title=payload.title or "",
        company=payload.company or "",
        candidate_skills=skills
    )
    duration_ms = round((time.perf_counter() - start_time) * 1000.0, 1)
    logger.info(f"[AI Parse Job] Completed in {duration_ms:.1f}ms: score={result.get('match_score')}%, hard_skills={len(result.get('extracted_hard_skills', []))}, matched={len(result.get('matched_skills', []))}")
    return {**result, "duration_ms": duration_ms}


def _build_profile_search_context(session: Session) -> Optional[Dict[str, Any]]:
    profile = session.exec(select(UserProfile)).first()
    if not profile:
        return None
    sections = profile.resume_sections if isinstance(profile.resume_sections, dict) else {}
    summary = str(sections.get("summary") or profile.master_resume_text or "")[:300]
    return {
        "name": profile.full_name,
        "location": profile.location,
        "skills": profile.skills or [],
        "summary": summary,
    }


@app.post("/api/ai/plan-job-search", response_model=JobSearchPlanResponse)
def api_plan_job_search(
    payload: JobSearchPlanRequest,
    request: Request,
    session: Session = Depends(get_session),
):
    """Translates natural-language job discovery prompts into multi-site search plans."""
    req_id = getattr(request.state, "request_id", "-")
    profile_ctx = _build_profile_search_context(session) if payload.use_profile_context else None
    try:
        return plan_job_search(payload, profile_context=profile_ctx, request_id=req_id)
    except JobSearchVertexError as exc:
        return JSONResponse(
            status_code=503,
            content={
                "error": "vertex_error",
                "provider": "vertex_error",
                "requested_model": exc.requested_model,
                "detail": exc.detail,
            },
        )


@app.post("/api/ai/rank-discovered-jobs", response_model=RankDiscoveredJobsResponse)
def api_rank_discovered_jobs(
    payload: RankDiscoveredJobsRequest,
    request: Request,
    session: Session = Depends(get_session),
):
    """Ranks discovered job cards against user intent and marks already-tracked URLs."""
    req_id = getattr(request.state, "request_id", "-")
    profile_ctx = _build_profile_search_context(session) if payload.use_profile_context else None
    existing_urls = {
        _canonicalize_job_url(url)
        for url in session.exec(select(Job.url)).all()
        if url
    }
    try:
        return rank_discovered_jobs(
            payload,
            canonicalize_url=_canonicalize_job_url,
            existing_canonical_urls=existing_urls,
            profile_context=profile_ctx,
            request_id=req_id,
        )
    except JobSearchVertexError as exc:
        return JSONResponse(
            status_code=503,
            content={
                "error": "vertex_error",
                "provider": "vertex_error",
                "requested_model": exc.requested_model,
                "detail": exc.detail,
            },
        )


@app.post("/api/ai/tailor-resume")
def api_tailor_resume(payload: TailorResumePayload, session: Session = Depends(get_session)):
    """Synthesizes grounded STAR bullets, computes live ATS lift, and persists per-job version."""
    start_time = time.perf_counter()
    profile = session.exec(select(UserProfile)).first()
    if not profile:
        logger.warning("[AI Tailor Resume] User profile not found.")
        raise HTTPException(status_code=404, detail="Profile not found")

    title = payload.job_title
    company = payload.company
    description = payload.job_description
    matched_skills: List[str] = []
    missing_skills: List[str] = []
    target_hard: List[str] = []
    target_soft: List[str] = []
    baseline_score = 0

    if payload.job_id:
        job = session.get(Job, payload.job_id)
        if job:
            title = title or job.title
            company = company or job.company
            description = description or job.raw_description
            baseline_score = job.match_score or 0
            intel = session.exec(select(JobIntelligence).where(JobIntelligence.job_id == job.id)).first()
            if intel:
                matched_skills = list(intel.matched_skills or [])
                missing_skills = list(intel.missing_skills or [])
                target_hard = list(intel.extracted_hard_skills or [])
                target_soft = list(intel.extracted_soft_skills or [])

    logger.info(
        "[AI Tailor Resume] Building tailored resume copy for '%s' @ '%s' (job_id=%s, blocks=%s)",
        title,
        company,
        payload.job_id,
        len(profile.experience_blocks or []),
    )
    profile_sections = resolve_resume_sections(profile)
    if profile.experience_blocks:
        generated = build_master_resume_copy(
            profile=profile,
            profile_sections=profile_sections,
            matched_skills=matched_skills,
            missing_skills=missing_skills,
        )
    else:
        generated = tailor_resume(
            master_resume=profile.master_resume_text,
            job_title=title or "Software Engineer",
            company=company or "Company",
            job_description=description or "",
            matched_skills=matched_skills,
            missing_skills=missing_skills,
            experience_blocks=profile.experience_blocks or [],
            education=profile_sections.get("education") or [],
        )

    if payload.job_id:
        saved = upsert_tailored_resume(
            session=session,
            job_id=payload.job_id,
            job_title=title or "Software Engineer",
            company=company or "Company",
            generated=generated,
            baseline_score=baseline_score,
            target_hard_skills=target_hard,
            target_soft_skills=target_soft,
        )
        response_data = serialize_tailored_resume(
            saved,
            education=profile_sections.get("education") or [],
            projects=profile_sections.get("projects") or [],
            profile_links=collect_profile_links(profile),
            job_title=title or "",
            job_description=description or "",
        )
    else:
        ats = compute_resume_ats_score(
            str(generated.get("tailored_summary") or ""),
            list(generated.get("tailored_experience") or []),
            list(generated.get("highlighted_skills") or []),
            target_hard,
            target_soft,
        )
        response_data = {
            **generated,
            "baseline_match_score": baseline_score,
            "tailored_match_score": ats["score"],
            "matched_keywords": ats["matched_keywords"],
            "missing_keywords": ats["missing_keywords"],
        }

    duration_ms = round((time.perf_counter() - start_time) * 1000.0, 1)
    logger.info(
        "[AI Tailor Resume] Completed in %.1fms (job_id=%s, ats=%s)",
        duration_ms,
        payload.job_id,
        response_data.get("tailored_match_score"),
    )
    return {**response_data, "duration_ms": duration_ms}


@app.get("/api/jobs/{job_id}/tailored-resume")
def get_job_tailored_resume(job_id: int, session: Session = Depends(get_session)):
    """Fetches the persisted TailoredResume for a tracked job."""
    record = session.exec(select(TailoredResume).where(TailoredResume.job_id == job_id)).first()
    if not record:
        raise HTTPException(status_code=404, detail=f"No tailored resume found for job {job_id}")
    profile = session.exec(select(UserProfile)).first()
    sections = resolve_resume_sections(profile) if profile else {}
    job = session.get(Job, job_id)
    return serialize_tailored_resume(
        record,
        education=sections.get("education"),
        projects=sections.get("projects"),
        profile_links=collect_profile_links(profile),
        job_title=job.title if job else (record.job_title or ""),
        job_description=job.raw_description if job else "",
    )


@app.put("/api/resumes/{resume_id}")
def update_tailored_resume_endpoint(
    resume_id: int,
    payload: TailoredResumeUpdatePayload,
    session: Session = Depends(get_session),
):
    """Saves inline edits to a tailored resume and recomputes its live ATS match score."""
    record = session.get(TailoredResume, resume_id)
    if not record:
        raise HTTPException(status_code=404, detail=f"Tailored resume {resume_id} not found")
    experience_dicts = (
        [item.model_dump() for item in payload.tailored_experience]
        if payload.tailored_experience is not None
        else None
    )
    skill_categories_dicts = (
        [cat.model_dump() for cat in payload.skill_categories]
        if payload.skill_categories is not None
        else None
    )
    updated = update_tailored_resume_content(
        session=session,
        record=record,
        tailored_summary=payload.tailored_summary,
        tailored_experience=experience_dicts,
        highlighted_skills=payload.highlighted_skills,
        skill_categories=skill_categories_dicts,
        match_strategy_notes=payload.match_strategy_notes,
    )
    profile = session.exec(select(UserProfile)).first()
    sections = resolve_resume_sections(profile) if profile else {}
    job = session.get(Job, updated.job_id) if updated.job_id else None
    return serialize_tailored_resume(
        updated,
        education=sections.get("education"),
        projects=sections.get("projects"),
        profile_links=collect_profile_links(profile),
        job_title=job.title if job else (updated.job_title or ""),
        job_description=job.raw_description if job else "",
    )


@app.post("/api/resumes/{resume_id}/refine-bullet")
def refine_resume_bullet_endpoint(
    resume_id: int,
    payload: RefineBulletPayload,
    session: Session = Depends(get_session),
):
    """Refines a single resume bullet with AI, persists it, and recalculates ATS score."""
    record = session.get(TailoredResume, resume_id)
    if not record:
        raise HTTPException(status_code=404, detail=f"Tailored resume {resume_id} not found")
    try:
        return refine_and_persist_bullet(
            session=session,
            record=record,
            exp_index=payload.exp_index,
            bullet_index=payload.bullet_index,
            instruction=payload.instruction,
        )
    except ValueError as exc:
        logger.warning("[ResumeBuilder] state=invalid_bullet_index resume_id=%s error=%s", resume_id, exc)
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/resumes/{resume_id}/copilot")
def api_tailored_resume_copilot(
    resume_id: int,
    payload: ResumeCopilotPayload,
    session: Session = Depends(get_session),
):
    """Multi-turn job-aware Resume Studio Co-Pilot grounded in the target JD and candidate profile."""
    start_time = time.perf_counter()
    record = session.get(TailoredResume, resume_id)
    if not record:
        logger.warning("[ResumeCopilot] state=not_found resume_id=%s", resume_id)
        raise HTTPException(status_code=404, detail=f"Tailored resume {resume_id} not found")
    job = session.get(Job, record.job_id) if record.job_id else None
    intel = (
        session.exec(select(JobIntelligence).where(JobIntelligence.job_id == record.job_id)).first()
        if record.job_id
        else None
    )
    profile = _get_or_init_profile(session)
    exp_list = (
        [e.model_dump() for e in payload.current_experience]
        if payload.current_experience is not None
        else list(record.tailored_experience or [])
    )
    merged_missing_keywords: List[str] = []
    seen_missing: set[str] = set()
    for kw in (
        *(record.missing_keywords or []),
        *((intel.missing_skills or []) if intel else []),
        *((intel.extracted_hard_skills or []) if intel else []),
    ):
        clean_kw = str(kw or "").strip()
        if clean_kw and clean_kw.lower() not in seen_missing:
            seen_missing.add(clean_kw.lower())
            merged_missing_keywords.append(clean_kw)
    result = copilot_tailored_resume_turn(
        messages=[m.model_dump() for m in payload.messages],
        focus_section=payload.focus_section,
        job_title=job.title if job else record.job_title,
        company=job.company if job else record.company,
        job_description=job.raw_description if job else "",
        current_summary=payload.current_summary if payload.current_summary is not None else (record.tailored_summary or ""),
        current_experience=exp_list,
        highlighted_skills=payload.current_skills if payload.current_skills is not None else list(record.highlighted_skills or []),
        missing_keywords=merged_missing_keywords,
        profile_skills=list(profile.skills or []),
        experience_blocks=list(profile.experience_blocks or []),
        master_sections=resolve_resume_sections(profile),
        mode=payload.mode,
    )
    duration_ms = round((time.perf_counter() - start_time) * 1000.0, 1)
    tok = result.get("token_usage") or {}
    logger.info(
        "[ResumeCopilot] state=completed resume_id=%s job_id=%s mode=%s focus=%s turns=%s duration_ms=%.1f prompt_tokens=%s output_tokens=%s est_cost_inr=₹%.4f prompt_chars=%s has_summary=%s exp_blocks=%s skills=%s",
        resume_id,
        record.job_id,
        payload.mode,
        payload.focus_section,
        len(payload.messages),
        duration_ms,
        tok.get("prompt_tokens", 0),
        tok.get("output_tokens", 0),
        float(tok.get("estimated_cost_inr") or 0.0),
        tok.get("prompt_chars", 0),
        bool(result.get("suggested_summary")),
        len(result.get("suggested_experience") or []),
        len(result.get("suggested_skills") or []),
    )
    return {**result, "duration_ms": duration_ms}


@app.put("/api/resumes/{resume_id}/copilot-threads")
def api_update_resume_copilot_threads(
    resume_id: int,
    payload: CopilotThreadsUpdatePayload,
    session: Session = Depends(get_session),
):
    """Merge-upserts persisted Co-Pilot chat threads (Keyword & Quality Check) for a tailored resume."""
    record = session.get(TailoredResume, resume_id)
    if not record:
        logger.warning("[ResumeCopilot] state=threads_not_found resume_id=%s", resume_id)
        raise HTTPException(status_code=404, detail=f"Tailored resume {resume_id} not found")
    merged = merge_copilot_threads(session, record, payload.threads)
    return {"resume_id": resume_id, "copilot_threads": merged}


@app.get("/api/resumes/{resume_id}/export")
def export_tailored_resume(
    resume_id: int,
    format: str = "docx",
    session: Session = Depends(get_session),
):
    """Exports a persisted TailoredResume as an ATS-safe DOCX or printable HTML (for PDF)."""
    fmt = (format or "docx").strip().lower()
    if fmt not in {"docx", "html"}:
        raise HTTPException(status_code=400, detail="Unsupported export format. Use 'docx' or 'html'.")
    record = session.get(TailoredResume, resume_id)
    if not record:
        raise HTTPException(status_code=404, detail=f"Tailored resume {resume_id} not found")
    profile = session.exec(select(UserProfile)).first()

    if fmt == "docx":
        docx_bytes = build_resume_docx(profile, record)
        filename = sanitize_export_filename(profile.full_name if profile else "Candidate", record.company, "docx")
        return Response(
            content=docx_bytes,
            media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )

    html_doc = build_resume_print_html(profile, record)
    return HTMLResponse(content=html_doc, status_code=200)


# ──────────────────────────────────────────────────────────────────────
# MASTER RESUME BUILDER ENDPOINTS
# ──────────────────────────────────────────────────────────────────────

def _get_or_init_profile(session: Session) -> UserProfile:
    """Returns the primary UserProfile, creating an empty record if absent."""
    profile = session.exec(select(UserProfile)).first()
    if not profile:
        profile = UserProfile(full_name="", email="", phone="")
        session.add(profile)
        session.commit()
        session.refresh(profile)
    return profile


@app.get("/api/master-resume")
def get_master_resume(session: Session = Depends(get_session)):
    """Returns the structured Master Resume document assembled from UserProfile."""
    profile = _get_or_init_profile(session)
    logger.info("[MasterResume] state=loaded profile_id=%s", profile.id)
    return serialize_master_resume(profile)


@app.put("/api/master-resume")
def save_master_resume(
    payload: MasterResumeUpdatePayload,
    background_tasks: BackgroundTasks,
    session: Session = Depends(get_session),
):
    """Updates structured Master Resume sections on UserProfile, syncs plain text, and rescores jobs."""
    profile = _get_or_init_profile(session)
    for field in ("full_name", "email", "phone", "location", "linkedin_url", "github_url", "portfolio_url"):
        val = getattr(payload, field)
        if val is not None:
            setattr(profile, field, val.strip())

    sections = resolve_resume_sections(profile)
    if payload.skill_categories is not None:
        from resume_normalizer import flatten_skill_categories, normalize_skill_categories
        raw_cats = [c.model_dump() for c in payload.skill_categories]
        normalized_cats = normalize_skill_categories(
            raw_cats, max_categories=max(5, len(raw_cats)), max_total_skills=80
        )
        sections["skill_categories"] = normalized_cats
        profile.skills = flatten_skill_categories(normalized_cats, max_skills=80)
    elif payload.skills is not None:
        from resume_normalizer import normalize_skill_categories
        profile.skills = deduplicate_skills(payload.skills)
        sections["skill_categories"] = normalize_skill_categories(
            None, fallback_flat_skills=profile.skills, max_total_skills=80
        )
    if payload.experience_blocks is not None:
        profile.experience_blocks = [b.model_dump() for b in payload.experience_blocks]

    if payload.headline is not None:
        sections["headline"] = payload.headline.strip()
    if payload.links is not None:
        sections["links"] = [l.model_dump() for l in payload.links]
    if payload.languages is not None:
        sections["languages"] = [str(lang).strip() for lang in payload.languages if str(lang).strip()]
    if payload.summary is not None:
        sections["summary"] = payload.summary.strip()
    if payload.projects is not None:
        sections["projects"] = [p.model_dump() for p in payload.projects]
    if payload.education is not None:
        sections["education"] = [e.model_dump() for e in payload.education]
    if payload.certifications is not None:
        sections["certifications"] = [c.model_dump() for c in payload.certifications]
    profile.resume_sections = sections

    if payload.sync_plain_text:
        profile.master_resume_text = synthesize_master_resume_text(profile, sections)

    session.add(profile)
    session.commit()
    session.refresh(profile)
    if profile.skills:
        background_tasks.add_task(_rescore_jobs_background, profile.skills)
    logger.info(
        "[MasterResume] state=saved profile_id=%s roles=%s skills=%s synced_text=%s",
        profile.id,
        len(profile.experience_blocks or []),
        len(profile.skills or []),
        payload.sync_plain_text,
    )
    return serialize_master_resume(profile)


@app.post("/api/master-resume/refine-bullet")
def api_refine_master_bullet(
    payload: MasterRefineBulletPayload,
    session: Session = Depends(get_session),
):
    """Refines or splits a master resume bullet/summary mirroring the candidate's existing style."""
    profile = _get_or_init_profile(session)
    skills = payload.skills or list(profile.skills or [])
    exemplars = extract_style_exemplars(profile)
    result = refine_master_bullet(
        bullet=payload.bullet,
        instruction=payload.instruction,
        role=payload.role,
        company=payload.company,
        skills=skills,
        style_exemplars=exemplars,
    )
    logger.info(
        "[MasterResume] state=bullet_refined instruction=%s split_count=%s",
        payload.instruction[:40],
        len(result.get("refined_bullets") or []),
    )
    return {"original_bullet": payload.bullet, **result}


@app.post("/api/master-resume/coach-chat")
def api_coach_master_resume(
    payload: MasterCoachChatPayload,
    session: Session = Depends(get_session),
):
    """Multi-turn conversational AI Resume Coach: drafts style-matched bullets and asks follow-up questions."""
    start_time = time.perf_counter()
    profile = _get_or_init_profile(session)
    sections = resolve_resume_sections(profile)
    exemplars = extract_style_exemplars(profile)
    result = coach_master_resume_turn(
        messages=[m.model_dump() for m in payload.messages],
        target_section=payload.target_section,
        current_draft=payload.current_draft,
        existing_skills=list(profile.skills or []),
        style_exemplars=exemplars,
        existing_experience=list(profile.experience_blocks or []),
        existing_summary=str(sections.get("summary") or ""),
    )
    duration_ms = round((time.perf_counter() - start_time) * 1000.0, 1)
    bullets_count = len((result.get("updated_draft") or {}).get("bullets") or [])
    logger.info(
        "[MasterResume] state=coach_turn turns=%s target=%s duration_ms=%.1f bullets=%s questions=%s",
        len(payload.messages),
        payload.target_section,
        duration_ms,
        bullets_count,
        len(result.get("follow_up_questions") or []),
    )
    return {**result, "duration_ms": duration_ms}


@app.post("/api/master-resume/review")
def api_review_master_resume(
    payload: MasterReviewPayload,
    session: Session = Depends(get_session),
):
    """Audits the full Master Resume for timeline/date overlaps, summary alignment, skills, and style."""
    start_time = time.perf_counter()
    profile = _get_or_init_profile(session)
    sections = resolve_resume_sections(profile)
    summary = payload.summary if payload.summary is not None else sections.get("summary", "")
    skills = payload.skills if payload.skills is not None else list(profile.skills or [])
    exp_blocks = (
        [b.model_dump() for b in payload.experience_blocks]
        if payload.experience_blocks is not None
        else list(profile.experience_blocks or [])
    )

    det_issues = audit_master_resume_deterministic(exp_blocks, skills, summary)
    review = review_master_resume_ai(
        summary=summary,
        skills=skills,
        experience_blocks=exp_blocks,
        deterministic_issues=det_issues,
    )
    duration_ms = round((time.perf_counter() - start_time) * 1000.0, 1)
    logger.info(
        "[MasterResume] state=reviewed profile_id=%s score=%s issues=%s duration_ms=%.1f",
        profile.id,
        review["overall_score"],
        len(review["issues"]),
        duration_ms,
    )
    return {**review, "duration_ms": duration_ms}


@app.post("/api/master-resume/intake-notes")
def api_intake_master_notes(
    payload: MasterIntakeNotesPayload,
    session: Session = Depends(get_session),
):
    """Transforms rough career/project notes into a structured master resume draft block."""
    profile = _get_or_init_profile(session)
    exemplars = extract_style_exemplars(profile)
    result = synthesize_notes_to_master_resume(
        notes=payload.notes,
        target_section=payload.target_section,
        existing_skills=list(profile.skills or []),
        style_exemplars=exemplars,
    )
    logger.info(
        "[MasterResume] state=notes_synthesized target=%s suggested_skills=%s",
        payload.target_section,
        len(result.get("suggested_skills") or []),
    )
    return result


@app.post("/api/master-resume/sync-from-text")
def api_sync_master_from_text(
    payload: MasterSyncTextPayload,
    background_tasks: BackgroundTasks,
    session: Session = Depends(get_session),
):
    """Parses raw master resume text into structured blocks and persists to UserProfile."""
    profile = _get_or_init_profile(session)
    source_text = (payload.raw_text or profile.master_resume_text or "").strip()
    if len(source_text) < 20:
        raise HTTPException(status_code=400, detail="Master resume text is too short to parse.")

    parsed = parse_resume_to_structured_profile(source_text)
    if parsed.get("experience_blocks"):
        profile.experience_blocks = parsed["experience_blocks"]
    if parsed.get("skills"):
        profile.skills = deduplicate_skills(list(profile.skills or []) + list(parsed["skills"]))
    if payload.raw_text:
        profile.master_resume_text = source_text

    # Re-resolve summary/education from text and sync categorized skills
    sections = resolve_resume_sections(profile)
    if profile.skills:
        from resume_normalizer import normalize_skill_categories
        sections["skill_categories"] = normalize_skill_categories(None, fallback_flat_skills=profile.skills)
    profile.resume_sections = sections
    session.add(profile)
    session.commit()
    session.refresh(profile)
    if profile.skills:
        background_tasks.add_task(_rescore_jobs_background, profile.skills)
    logger.info(
        "[MasterResume] state=synced_from_text profile_id=%s roles=%s skills=%s",
        profile.id,
        len(profile.experience_blocks or []),
        len(profile.skills or []),
    )
    return serialize_master_resume(profile)


@app.get("/api/master-resume/export")
def export_master_resume(
    format: str = "docx",
    session: Session = Depends(get_session),
):
    """Exports the candidate's Master Resume as an ATS-safe DOCX or printable HTML (for PDF)."""
    fmt = (format or "docx").strip().lower()
    if fmt not in {"docx", "html"}:
        raise HTTPException(status_code=400, detail="Unsupported export format. Use 'docx' or 'html'.")
    profile = _get_or_init_profile(session)
    if fmt == "docx":
        docx_bytes = build_master_resume_docx(profile)
        filename = master_export_filename(profile, "docx")
        return Response(
            content=docx_bytes,
            media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )
    return HTMLResponse(content=build_master_resume_print_html(profile), status_code=200)


_ALLOWED_REBASE_EXTENSIONS = (".pdf", ".docx", ".doc", ".txt")
_MAX_REBASE_UPLOAD_BYTES = 10 * 1024 * 1024  # 10 MB


async def _execute_rebase_from_file(
    profile: UserProfile,
    file: UploadFile,
    background_tasks: BackgroundTasks,
    session: Session,
) -> Dict[str, Any]:
    """Non-destructively rebases a profile from an original PDF/DOCX while preserving newer DB deltas."""
    filename = (file.filename or "").strip()
    if not filename.lower().endswith(_ALLOWED_REBASE_EXTENSIONS):
        raise HTTPException(status_code=400, detail="Unsupported file type. Upload a PDF, DOCX, or TXT resume.")
    content = await file.read()
    if not content or len(content) > _MAX_REBASE_UPLOAD_BYTES:
        raise HTTPException(status_code=400, detail="File is empty or exceeds the 10 MB size limit.")

    from resume_rebase import (
        apply_resume_update,
        diff_db_against_base,
        extract_document_with_links,
        parse_initial_resume,
    )

    raw_text, extracted_links = extract_document_with_links(filename, content)
    if len(raw_text) < 20:
        raise HTTPException(status_code=400, detail="Could not extract enough text from the uploaded resume.")

    base_resume = parse_initial_resume(raw_text, extracted_links=extracted_links)
    current_db = serialize_master_resume(profile)
    deltas = diff_db_against_base(current_db, base_resume)
    merged, merge_summary = apply_resume_update(base_resume, deltas)

    profile.base_snapshot = base_resume
    # Preserve newer non-empty DB contact metadata (e.g., updated city/phone/email);
    # only fill from base_resume when missing in DB.
    if not (profile.full_name or "").strip() and merged.get("full_name"):
        profile.full_name = merged["full_name"]
    if not (profile.email or "").strip() and merged.get("email"):
        profile.email = merged["email"]
    if not (profile.phone or "").strip() and merged.get("phone"):
        profile.phone = merged["phone"]
    if not (profile.location or "").strip() and merged.get("location"):
        profile.location = merged["location"]

    # Replace social URLs cleanly from merged links so stale URLs do not linger
    profile.linkedin_url = ""
    profile.github_url = ""
    profile.portfolio_url = ""
    for link in merged.get("links") or []:
        lbl = str(link.get("label") or "").lower()
        if "linkedin" in lbl:
            profile.linkedin_url = link["url"]
        elif "github" in lbl:
            profile.github_url = link["url"]
        elif "portfolio" in lbl:
            profile.portfolio_url = link["url"]

    profile.skills = merged["skills"]
    profile.experience_blocks = merged["experience"]
    sections = resolve_resume_sections(profile)
    sections.update({
        "headline": merged.get("headline") or "",
        "links": merged.get("links") or [],
        "summary": merged.get("summary") or sections.get("summary") or "",
        "skill_categories": merged.get("skill_categories") or [],
        "education": merged.get("education") or sections.get("education") or [],
        "projects": merged.get("projects") or sections.get("projects") or [],
        "certifications": merged.get("certifications") or sections.get("certifications") or [],
        "languages": merged.get("languages") or [],
    })
    profile.resume_sections = sections
    profile.master_resume_text = synthesize_master_resume_text(profile, sections)

    session.add(profile)
    session.commit()
    session.refresh(profile)
    if profile.skills:
        background_tasks.add_task(_rescore_jobs_background, profile.skills)
    logger.info(
        "[MasterResume] state=rebased_from_file profile_id=%s filename=%s preserved_roles=%s restored_cats=%s",
        profile.id,
        filename,
        len(merge_summary["preserved_roles"]),
        merge_summary["restored_categories_count"],
    )
    return {
        "resume": serialize_master_resume(profile),
        "merge_summary": merge_summary,
    }


@app.post("/api/master-resume/rebase-from-file")
async def rebase_master_resume_from_file(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    session: Session = Depends(get_session),
):
    """Non-destructively rebases the Master Resume from an uploaded original PDF/DOCX."""
    profile = _get_or_init_profile(session)
    return await _execute_rebase_from_file(profile, file, background_tasks, session)


@app.post("/resume/{resume_id}/rebase-from-file")
async def rebase_resume_by_id_from_file(
    resume_id: int,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    session: Session = Depends(get_session),
):
    """Non-destructively rebases a UserProfile by ID from an uploaded original PDF/DOCX."""
    profile = session.get(UserProfile, resume_id)
    if not profile:
        raise HTTPException(status_code=404, detail=f"Resume profile {resume_id} not found")
    return await _execute_rebase_from_file(profile, file, background_tasks, session)


@app.post("/api/ai/cover-letter")
def api_cover_letter(payload: CoverLetterPayload, session: Session = Depends(get_session)):
    """Generates an executive cover letter and recruiter outreach message."""
    start_time = time.perf_counter()
    profile = session.exec(select(UserProfile)).first()
    if not profile:
        logger.warning("[AI Cover Letter] User profile not found.")
        raise HTTPException(status_code=404, detail="Profile not found")

    title = payload.job_title
    company = payload.company
    description = payload.job_description
    hiring_manager = payload.hiring_manager

    matched_job = None
    if payload.job_id:
        matched_job = session.get(Job, payload.job_id)
        if matched_job:
            title = title or matched_job.title
            company = company or matched_job.company
            description = description or matched_job.raw_description
            if not hiring_manager and matched_job.hiring_manager:
                hiring_manager = matched_job.hiring_manager

    resolved_tone = payload.tone or "Confident & Professional"
    logger.info(f"[AI Cover Letter] Generating cover letter for '{title}' @ '{company}' (candidate='{profile.full_name}', tone='{resolved_tone}', hm={bool(hiring_manager)})")
    result = generate_cover_letter(
        user_profile=profile.model_dump(),
        job_title=title or "Software Engineer",
        company=company or "Company",
        job_description=description or "",
        tone=resolved_tone,
        hiring_manager=hiring_manager
    )
    duration_ms = round((time.perf_counter() - start_time) * 1000.0, 1)
    letter_words = len(result.get("cover_letter", "").split())
    email_words = len(result.get("recruiter_dm", "").split())
    logger.info(f"[AI Cover Letter] Completed in {duration_ms:.1f}ms: cover_letter={letter_words} words, recruiter_dm={email_words} words.")

    if matched_job:
        saved = upsert_cover_letter(
            session=session,
            job_id=matched_job.id,
            job_title=title or matched_job.title,
            company=company or matched_job.company,
            tone=resolved_tone,
            generated=result,
        )
        return {**serialize_cover_letter(saved), "duration_ms": duration_ms}
    return {**result, "duration_ms": duration_ms}


@app.get("/api/jobs/{job_id}/cover-letter")
def get_job_cover_letter(job_id: int, session: Session = Depends(get_session)):
    """Fetches the persisted CoverLetter for a tracked job."""
    record = get_cover_letter_for_job(session, job_id)
    if not record:
        raise HTTPException(status_code=404, detail=f"No cover letter found for job {job_id}")
    return serialize_cover_letter(record)


@app.put("/api/jobs/{job_id}/cover-letter")
def update_job_cover_letter(
    job_id: int,
    payload: CoverLetterUpdatePayload,
    session: Session = Depends(get_session),
):
    """Saves inline edits to a persisted CoverLetter."""
    record = get_cover_letter_for_job(session, job_id)
    if not record:
        raise HTTPException(status_code=404, detail=f"No cover letter found for job {job_id}")
    updated = update_cover_letter_content(
        session=session,
        record=record,
        subject_line=payload.subject_line,
        cover_letter=payload.cover_letter,
        recruiter_dm=payload.recruiter_dm,
        key_hooks=payload.key_hooks,
        tone=payload.tone,
    )
    return serialize_cover_letter(updated)


@app.get("/api/jobs/{job_id}/cover-letter/export")
def export_job_cover_letter(
    job_id: int,
    format: str = "docx",
    session: Session = Depends(get_session),
):
    """Exports a persisted CoverLetter as an ATS-safe DOCX or printable HTML (for PDF)."""
    fmt = (format or "docx").strip().lower()
    if fmt not in {"docx", "html"}:
        raise HTTPException(status_code=400, detail="Unsupported export format. Use 'docx' or 'html'.")
    record = get_cover_letter_for_job(session, job_id)
    if not record:
        raise HTTPException(status_code=404, detail=f"No cover letter found for job {job_id}")
    profile = session.exec(select(UserProfile)).first()

    if fmt == "docx":
        docx_bytes = build_cover_letter_docx(profile, record)
        filename = cover_letter_export_filename(profile.full_name if profile else "Candidate", record.company, "docx")
        return Response(
            content=docx_bytes,
            media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )

    html_doc = build_cover_letter_print_html(profile, record)
    return HTMLResponse(content=html_doc, status_code=200)


def _resolve_saved_job(session: Session, job_id: Optional[int], job_url: str) -> Optional[Job]:
    """Resolves a saved Job DB record by job_id first, then exact or canonical URL match."""
    if job_id is not None:
        by_id = session.get(Job, job_id)
        if by_id:
            return by_id
    if not job_url:
        return None
    norm_url = _canonicalize_job_url(job_url)
    for candidate_url in (job_url, norm_url):
        if not candidate_url:
            continue
        exact = session.exec(select(Job).where(Job.url == candidate_url)).first()
        if exact:
            return exact
    target_key = canonicalize_url_key(job_url)
    if not target_key:
        return None
    for row in session.exec(select(Job)).all():
        if canonicalize_url_key(row.url) == target_key:
            return row
    return None


@app.post("/api/ai/draft-answer")
def api_draft_answer(payload: DraftAnswerPayload, session: Session = Depends(get_session)):
    """Drafts grounded, cliché-free ATS application answers via Extract -> Draft Gemini chain."""
    start_time = time.perf_counter()
    profile = session.exec(select(UserProfile)).first()
    if not profile:
        logger.warning("[AI Draft Answer] User profile not found.")
        raise HTTPException(status_code=404, detail="Profile not found")

    question_label = (payload.question_label or payload.question or "").strip()
    if not question_label:
        raise HTTPException(status_code=422, detail="Either 'question' or 'question_label' is required.")

    company_name = (payload.company_name or "").strip()
    role_title = ""
    job_url = (payload.job_url or "").strip()
    scraped_jd = (payload.jd_text or "").strip()

    # Primary source of truth: Saved Job DB record (by job_id or matching job_url)
    tracked = _resolve_saved_job(session, payload.job_id, job_url)
    resolved_job_id = tracked.id if tracked else payload.job_id
    if tracked and (tracked.raw_description or "").strip():
        jd_text = tracked.raw_description.strip()
        company_name = (tracked.company or "").strip() or company_name
        role_title = (tracked.title or "").strip()
        jd_source = "saved_job_db"
    elif scraped_jd:
        jd_text = scraped_jd
        if tracked:
            company_name = (tracked.company or "").strip() or company_name
            role_title = (tracked.title or "").strip()
        jd_source = "dom_scrape"
    elif payload.job_context and len(payload.job_context.strip()) > 160:
        jd_text = payload.job_context.strip()
        jd_source = "dom_scrape"
    else:
        jd_text = ""
        if tracked:
            company_name = (tracked.company or "").strip() or company_name
            role_title = (tracked.title or "").strip()
        jd_source = "missing"

    try:
        result = draft_grounded_answer(
            session=session,
            profile=profile,
            question_label=question_label,
            jd_text=jd_text,
            company_name=company_name,
            role_title=role_title,
            job_id=resolved_job_id,
            job_url=job_url or (tracked.url if tracked else ""),
            ats_domain=(payload.ats_domain or "").strip(),
            sibling_questions=payload.sibling_questions,
            max_chars=payload.max_chars,
            quality_mode=payload.quality_mode,
            used_stories=payload.used_stories,
            jd_source=jd_source,
        )
    except DraftPipelineError as exc:
        duration_ms = (time.perf_counter() - start_time) * 1000.0
        logger.error(
            "[AI Draft Answer] state=vertex_error trace_id=%s duration_ms=%.1f jd_source=%s error=%s",
            exc.trace_id,
            duration_ms,
            jd_source,
            exc.message,
        )
        return JSONResponse(
            status_code=502,
            content={
                "error_code": exc.error_code,
                "provider": exc.provider,
                "message": exc.message,
                "trace_id": exc.trace_id,
                "telemetry": exc.telemetry,
            },
        )

    duration_ms = round((time.perf_counter() - start_time) * 1000.0, 1)
    logger.info(
        "[AI Draft Answer] trace_id=%s duration_ms=%.1f jd_source=%s jd_chars=%s quality=%s",
        result.get("trace_id"),
        duration_ms,
        jd_source,
        len(jd_text),
        payload.quality_mode,
    )
    return {**result, "duration_ms": duration_ms}


@app.post("/api/logs/{trace_id}/feedback")
def api_draft_feedback(
    trace_id: str,
    payload: DraftFeedbackPayload,
    session: Session = Depends(get_session),
):
    """Records user feedback (regenerate, edited, accepted) on a drafted ATS answer."""
    ok = record_draft_feedback(
        session=session,
        trace_id=trace_id.strip(),
        action=payload.action,
        edited_text=payload.edited_text,
    )
    if not ok:
        raise HTTPException(status_code=404, detail=f"Trace '{trace_id}' not found")
    return {"status": "recorded", "trace_id": trace_id.strip(), "action": payload.action}


@app.post("/api/ai/learning-roadmap")
def api_learning_roadmap(payload: LearningRoadmapPayload, session: Session = Depends(get_session)):
    """Constructs a 14-day technical bridging roadmap for identified skill gaps."""
    start_time = time.perf_counter()
    job_title = payload.job_title or "Software Engineer"
    company = ""
    raw_description = ""
    missing_skills = payload.missing_skills or []

    if payload.job_id:
        job = session.get(Job, payload.job_id)
        if not job:
            logger.warning(f"[AI Roadmap] Job with ID {payload.job_id} not found.")
            raise HTTPException(status_code=404, detail=f"Job with ID {payload.job_id} not found")
        job_title = job.title or job_title
        company = job.company or ""
        raw_description = job.raw_description or ""

        if not missing_skills:
            intel = session.exec(select(JobIntelligence).where(JobIntelligence.job_id == job.id)).first()
            if intel and intel.missing_skills:
                missing_skills = intel.missing_skills
            elif intel and intel.extracted_hard_skills:
                profile = session.exec(select(UserProfile)).first()
                user_skills = profile.skills if profile else []
                missing_skills = [s for s in intel.extracted_hard_skills if s not in user_skills]
    elif not missing_skills:
        logger.warning("[AI Roadmap] Bad request: neither job_id nor missing_skills provided.")
        raise HTTPException(status_code=400, detail="Either 'job_id' or 'missing_skills' must be provided.")

    if not missing_skills:
        missing_skills = ["System Design", "Cloud Infrastructure"]

    logger.info(f"[AI Roadmap] Synthesizing 14-day roadmap for '{job_title}' @ '{company}' targeting gaps: {missing_skills}")
    result = generate_learning_roadmap(
        missing_skills=missing_skills,
        job_title=job_title,
        company=company,
        raw_description=raw_description
    )
    duration_ms = round((time.perf_counter() - start_time) * 1000.0, 1)
    topics_count = len(result.get("key_topics", []))
    logger.info(f"[AI Roadmap] Completed in {duration_ms:.1f}ms: generated {topics_count} topic modules.")
    return {**result, "duration_ms": duration_ms}


# --- 4. CLIFF Academy / Mini-LMS Endpoints ---

@app.post("/api/lms/jobs/{job_id}/generate-track")
def generate_lms_track(job_id: int, session: Session = Depends(get_session)):
    """Generates context-aware theoretical modules and scenario quizzes for a job's skill gaps."""
    start_time = time.perf_counter()
    logger.info(f"[LMS Track] Synthesizing learning track for Job ID={job_id}...")
    job = session.get(Job, job_id)
    if not job:
        logger.warning(f"[LMS Track] Job ID={job_id} not found.")
        raise HTTPException(status_code=404, detail=f"Job {job_id} not found")

    intel = session.exec(select(JobIntelligence).where(JobIntelligence.job_id == job.id)).first()
    gaps = []
    if intel and intel.missing_skills:
        gaps = intel.missing_skills
    elif intel and intel.extracted_hard_skills:
        profile = session.exec(select(UserProfile)).first()
        user_skills = profile.skills if profile else []
        gaps = [s for s in intel.extracted_hard_skills if s not in user_skills]

    if not gaps:
        gaps = ["System Design", "Cloud Architecture"]

    target_gaps = gaps[:5]
    logger.info(f"[LMS Track] Target gaps for '{job.title}' @ '{job.company}': {target_gaps}")

    existing_modules = session.exec(select(JobLearningModule).where(JobLearningModule.job_id == job.id)).all()
    existing_skill_map = {m.skill_gap.lower(): m for m in existing_modules}

    new_created_count = 0
    for skill in target_gaps:
        if skill.lower() in existing_skill_map:
            logger.debug(f"[LMS Track] Module for skill '{skill}' already exists for Job ID={job.id}. Skipping generation.")
            continue

        logger.info(f"[LMS Track] Generating module for gap '{skill}'...")
        module_data = generate_job_learning_module(
            skill_gap=skill,
            job_title=job.title or "Software Engineer",
            company=job.company or "Target Company",
            company_industry=job.company_industry or "",
            company_size=job.company_size or "",
            seniority_level=job.seniority_level or "",
            raw_description=job.raw_description or ""
        )

        mod = JobLearningModule(
            job_id=job.id,
            skill_gap=skill,
            module_title=module_data.get("module_title", f"Production {skill} for {job.company}"),
            difficulty_level=module_data.get("difficulty_level", "Mid-Senior"),
            company_context_summary=module_data.get("company_context_summary", ""),
            reading_markdown=module_data.get("reading_markdown", ""),
            quiz_questions=module_data.get("quiz_questions", []),
            status="NOT_STARTED"
        )
        session.add(mod)
        session.commit()
        session.refresh(mod)
        new_created_count += 1
        logger.info(f"[LMS Track] Created JobLearningModule ID={mod.id} ('{mod.module_title}', questions={len(mod.quiz_questions or [])})")

    modules = session.exec(select(JobLearningModule).where(JobLearningModule.job_id == job.id)).all()
    mastered_count = sum(1 for m in modules if m.status == "MASTERED")
    duration_ms = round((time.perf_counter() - start_time) * 1000.0, 1)
    logger.info(f"[LMS Track] Track synthesis complete in {duration_ms:.1f}ms: total_modules={len(modules)} ({new_created_count} newly created, {mastered_count} mastered)")
    return {
        "job_id": job.id,
        "company": job.company,
        "role": job.title,
        "total_modules": len(modules),
        "mastered_modules": mastered_count,
        "modules": [m.model_dump() for m in modules],
        "duration_ms": duration_ms,
    }


@app.get("/api/lms/jobs/{job_id}/modules")
def get_lms_modules(job_id: int, session: Session = Depends(get_session)):
    """Lists all LMS learning modules associated with a specific job."""
    job = session.get(Job, job_id)
    if not job:
        logger.warning(f"[LMS Modules] Job ID={job_id} not found.")
        raise HTTPException(status_code=404, detail=f"Job {job_id} not found")

    modules = session.exec(select(JobLearningModule).where(JobLearningModule.job_id == job.id)).all()
    mastered_count = sum(1 for m in modules if m.status == "MASTERED")
    logger.info(f"[LMS Modules] Retrieved {len(modules)} learning modules for Job ID={job_id} ({mastered_count} mastered)")
    return {
        "job_id": job.id,
        "company": job.company,
        "role": job.title,
        "total_modules": len(modules),
        "mastered_modules": mastered_count,
        "modules": [m.model_dump() for m in modules]
    }


@app.get("/api/lms/modules/{module_id}")
def get_lms_module(module_id: int, session: Session = Depends(get_session)):
    """Retrieves full theoretical reading text and quiz questions for a module."""
    mod = session.get(JobLearningModule, module_id)
    if not mod:
        logger.warning(f"[LMS Module] Module ID={module_id} not found.")
        raise HTTPException(status_code=404, detail=f"Module {module_id} not found")
    logger.info(f"[LMS Module] Retrieved Module ID={module_id}: title='{mod.module_title}', skill='{mod.skill_gap}', status='{mod.status}', questions={len(mod.quiz_questions or [])}")
    return mod.model_dump()


@app.post("/api/lms/modules/{module_id}/submit-quiz")
def submit_lms_quiz(module_id: int, payload: QuizSubmissionPayload, session: Session = Depends(get_session)):
    """Evaluates candidate answers against situational dilemmas and returns detailed rationales."""
    start_time = time.perf_counter()
    mod = session.get(JobLearningModule, module_id)
    if not mod:
        logger.warning(f"[LMS Quiz] Module ID={module_id} not found.")
        raise HTTPException(status_code=404, detail=f"Module {module_id} not found")

    questions = mod.quiz_questions or []
    if not questions:
        logger.warning(f"[LMS Quiz] Module ID={module_id} contains no quiz questions.")
        raise HTTPException(status_code=400, detail="Module has no quiz questions")

    correct_count = 0
    detailed_results = []
    user_answers = payload.answers or []

    for i, q in enumerate(questions):
        user_choice = user_answers[i] if i < len(user_answers) else -1
        is_correct = (user_choice == q.get("correct_index"))
        if is_correct:
            correct_count += 1
        detailed_results.append({
            "question_id": q.get("id", i + 1),
            "scenario": q.get("scenario", ""),
            "question": q.get("question", ""),
            "user_choice": user_choice,
            "correct_index": q.get("correct_index"),
            "is_correct": is_correct,
            "explanation": q.get("explanation", "")
        })

    score = int(round((correct_count / len(questions)) * 100))
    passed = score >= 80

    mod.attempts_count += 1
    if mod.best_score is None or score > mod.best_score:
        mod.best_score = score

    old_status = mod.status
    if passed:
        mod.status = "MASTERED"
        mod.completed_at = datetime.now(timezone.utc)
    elif mod.status != "MASTERED":
        mod.status = "IN_PROGRESS"

    mod.updated_at = datetime.now(timezone.utc)
    session.add(mod)
    session.commit()
    session.refresh(mod)

    duration_ms = (time.perf_counter() - start_time) * 1000.0
    logger.info(f"[LMS Quiz] Module {module_id} ('{mod.skill_gap}') quiz evaluated in {duration_ms:.1f}ms: score={score}% ({correct_count}/{len(questions)}), passed={passed}, status={old_status}->{mod.status}, attempt={mod.attempts_count}, best={mod.best_score}%")
    return {
        "module_id": mod.id,
        "score": score,
        "passed": passed,
        "status": mod.status,
        "best_score": mod.best_score,
        "attempts_count": mod.attempts_count,
        "detailed_results": detailed_results
    }


@app.post("/api/lms/modules/{module_id}/graduate")
def graduate_lms_skill(module_id: int, background_tasks: BackgroundTasks, session: Session = Depends(get_session)):
    """Graduates a mastered skill gap into the Master Candidate Profile and re-scores pipeline."""
    start_time = time.perf_counter()
    mod = session.get(JobLearningModule, module_id)
    if not mod:
        logger.warning(f"[LMS Graduate] Module ID={module_id} not found.")
        raise HTTPException(status_code=404, detail=f"Module {module_id} not found")

    profile = session.exec(select(UserProfile)).first()
    if not profile:
        logger.warning("[LMS Graduate] Candidate profile not found.")
        raise HTTPException(status_code=404, detail="User profile not found")

    skill_to_add = mod.skill_gap.strip()
    current_skills = list(profile.skills or [])
    newly_added = False
    if not any(s.lower() == skill_to_add.lower() for s in current_skills):
        current_skills.append(skill_to_add)
        profile.skills = current_skills
        session.add(profile)
        newly_added = True

    mod.graduated_to_profile = True
    mod.updated_at = datetime.now(timezone.utc)
    session.add(mod)
    session.commit()
    session.refresh(profile)

    background_tasks.add_task(_rescore_jobs_background, profile.skills)
    duration_ms = (time.perf_counter() - start_time) * 1000.0
    logger.info(f"[LMS Graduate] Skill '{skill_to_add}' graduated to profile in {duration_ms:.1f}ms (newly_added={newly_added}). Total candidate skills now: {len(profile.skills)}. Pipeline re-scoring queued.")

    return {
        "message": f"Successfully graduated '{skill_to_add}' to your Master Profile! Job re-scoring running in background.",
        "graduated_skill": skill_to_add,
        "all_skills": profile.skills
    }


# --- 5. Promote to Master & Skill Reading List Endpoints ---

class PromotedBulletItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    master_exp_index: int
    tailored_exp_index: int
    tailored_bullet_index: int
    master_bullet_index: Optional[int] = None
    mode: Literal["replace", "append"] = "replace"


class PromotedSkillItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    skill: str = PydanticField(min_length=1, max_length=80)
    category: Optional[str] = "Core Skills"


class PromoteToMasterPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    promote_summary: bool = False
    promoted_bullets: List[PromotedBulletItem] = []
    promoted_skills: List[PromotedSkillItem] = []


class SkillBacklogReferenceLink(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: Optional[str] = ""
    url: str = PydanticField(min_length=1, max_length=500)


class SkillBacklogSourceJob(BaseModel):
    model_config = ConfigDict(extra="forbid")
    job_id: Optional[int] = None
    title: Optional[str] = ""
    company: Optional[str] = ""
    url: Optional[str] = ""


class SkillBacklogCreatePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    skill: str = PydanticField(min_length=1, max_length=80)
    category: Optional[str] = ""
    drop_reason: Optional[str] = ""
    jd_excerpt: Optional[str] = ""
    notes: Optional[str] = ""
    reference_links: Optional[List[SkillBacklogReferenceLink]] = None
    source_job: Optional[SkillBacklogSourceJob] = None


class SkillBacklogUpdatePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Optional[Literal["TO_READ", "LEARNING", "LEARNED"]] = None
    category: Optional[str] = None
    drop_reason: Optional[str] = None
    notes: Optional[str] = None
    reference_links: Optional[List[SkillBacklogReferenceLink]] = None


@app.get("/api/resumes/{resume_id}/master-diff")
def api_get_tailored_master_diff(resume_id: int, session: Session = Depends(get_session)):
    """Computes selective diff between a TailoredResume and the Master Resume."""
    record = session.get(TailoredResume, resume_id)
    if not record:
        raise HTTPException(status_code=404, detail=f"Tailored resume {resume_id} not found")
    profile = _get_or_init_profile(session)
    return compute_tailored_vs_master_diff(profile, record)


@app.post("/api/resumes/{resume_id}/promote-to-master")
def api_promote_tailored_to_master(
    resume_id: int,
    payload: PromoteToMasterPayload,
    session: Session = Depends(get_session),
):
    """Selectively propagates improved tailored summary, bullets, and skills to Master Resume."""
    record = session.get(TailoredResume, resume_id)
    if not record:
        raise HTTPException(status_code=404, detail=f"Tailored resume {resume_id} not found")
    profile = _get_or_init_profile(session)
    outcome = apply_promote_to_master(
        session=session,
        profile=profile,
        record=record,
        promote_summary=payload.promote_summary,
        promoted_bullets=[b.model_dump() for b in payload.promoted_bullets],
        promoted_skills=[s.model_dump() for s in payload.promoted_skills],
    )
    sections = resolve_resume_sections(profile)
    job = session.get(Job, record.job_id) if record.job_id else None
    serialized = serialize_tailored_resume(
        record,
        education=sections.get("education"),
        projects=sections.get("projects"),
        profile_links=collect_profile_links(profile),
        job_title=job.title if job else record.job_title,
        job_description=job.raw_description if job else "",
    )
    return {**outcome, "resume": serialized}


@app.get("/api/skill-backlog")
def api_list_skill_backlog(
    status: Optional[str] = None,
    session: Session = Depends(get_session),
):
    """Lists saved dropped/deferred skills for the CLIFF Academy Reading List."""
    stmt = select(SavedSkillBacklog)
    if status and status.upper() in {"TO_READ", "LEARNING", "LEARNED"}:
        stmt = stmt.where(SavedSkillBacklog.status == status.upper())
    items = session.exec(stmt).all()
    items.sort(
        key=lambda r: (len(r.seen_in_jobs or []), r.updated_at or datetime.min.replace(tzinfo=timezone.utc)),
        reverse=True,
    )
    return {"items": [serialize_backlog_item(i) for i in items], "total": len(items)}


@app.post("/api/skill-backlog")
def api_save_skill_backlog(
    payload: SkillBacklogCreatePayload,
    session: Session = Depends(get_session),
):
    """Idempotently saves a dropped or deferred skill with job provenance and study metadata."""
    item, action = upsert_skill_backlog(
        session=session,
        skill=payload.skill,
        category=payload.category or "",
        drop_reason=payload.drop_reason or "",
        jd_excerpt=payload.jd_excerpt or "",
        notes=payload.notes or "",
        reference_links=[l.model_dump() for l in (payload.reference_links or [])],
        source_job=payload.source_job.model_dump() if payload.source_job else None,
    )
    return {"action": action, "item": serialize_backlog_item(item)}


@app.put("/api/skill-backlog/{item_id}")
def api_update_skill_backlog(
    item_id: int,
    payload: SkillBacklogUpdatePayload,
    session: Session = Depends(get_session),
):
    """Updates status, notes, category, or reference links on a saved skill backlog entry."""
    item = session.get(SavedSkillBacklog, item_id)
    if not item:
        raise HTTPException(status_code=404, detail=f"Saved skill {item_id} not found")
    if payload.status is not None:
        item.status = payload.status
    if payload.category is not None:
        item.category = payload.category.strip()[:80]
    if payload.drop_reason is not None:
        item.drop_reason = payload.drop_reason.strip()[:200]
    if payload.notes is not None:
        item.notes = payload.notes.strip()[:2000]
    if payload.reference_links is not None:
        item.reference_links = _sanitize_links([l.model_dump() for l in payload.reference_links])
    item.updated_at = datetime.now(timezone.utc)
    session.add(item)
    session.commit()
    session.refresh(item)
    return {"item": serialize_backlog_item(item)}


@app.delete("/api/skill-backlog/{item_id}")
def api_delete_skill_backlog(item_id: int, session: Session = Depends(get_session)):
    """Removes a skill entry from the Reading List."""
    item = session.get(SavedSkillBacklog, item_id)
    if not item:
        raise HTTPException(status_code=404, detail=f"Saved skill {item_id} not found")
    session.delete(item)
    session.commit()
    return {"deleted": True, "id": item_id}


@app.post("/api/skill-backlog/{item_id}/graduate")
def api_graduate_skill_backlog(item_id: int, session: Session = Depends(get_session)):
    """Graduates a learned backlog skill into the Master Resume and rescores tracked jobs."""
    item = session.get(SavedSkillBacklog, item_id)
    if not item:
        raise HTTPException(status_code=404, detail=f"Saved skill {item_id} not found")
    profile = _get_or_init_profile(session)
    return graduate_backlog_skill_to_master(session, profile, item)
