"""CLIFF Two-Step Grounded ATS Answer Pipeline (Extract -> Draft) & Observability.

Step 1 (EXTRACT_MODEL): Maps the saved job's JD against the candidate's full parsed
resume into {company_hook, role_challenge, matched_experiences[]}, cached per
(user_id, job_id, resume_fingerprint) or (user_id, job_url_hash, resume_fingerprint).

Step 2 (DRAFT_MODEL, or PRO_MODEL when quality_mode="pro"): Drafts 3-4 cohesive,
human-register sentences grounded strictly in matched resume facts, answering all
parts of question_label, avoiding stories used in sibling_questions, and respecting
max_chars.

Never falls back silently to heuristic string templates on Vertex AI errors.
"""

from datetime import datetime, timezone
import hashlib
import json
import logging
import re
from typing import Any, Dict, List, Optional, Tuple
import uuid

from pydantic import BaseModel, Field as PydanticField
from sqlmodel import Session, select

from ai_engine import (
    BANNED_AI_PHRASES,
    DRAFT_MODEL,
    EXTRACT_MODEL,
    HUMAN_TONE_RULES,
    PRO_MODEL,
    _call_llm_json_with_telemetry,
)
from models import DraftGenerationLog, JobMatchCache, UserProfile

logger = logging.getLogger("cliff.draft_pipeline")

THIN_JD_MIN_CHARS = 150
MAX_JD_PROMPT_CHARS = 12000
MAX_RESUME_PROMPT_CHARS = 16000
STEP1_SCHEMA_VERSION = "v2_cause_decision_consequence"

FEW_SHOT_EXAMPLES = """
FEW-SHOT STYLE CALIBRATION:
[REJECTED - Generic AI Flattery]:
"I am thrilled to apply for this role because I admire your mission of transforming healthcare. In my previous role, I leveraged cutting-edge distributed systems at scale and spearheaded an impactful platform migration, which aligns directly with your fast-paced environment."

[ACCEPTED - Specific, Peer-to-Peer Human]:
"Your team's shift from nightly ETL jobs to streaming clinical intake caught my eye—that's the exact bottleneck I ran into at ScaleGrid. There, I replaced a brittle cron pipeline with an event-driven FastAPI + Redis worker pool, cutting p99 ingestion latency from 3.2s to 650ms across 2.5M daily requests. I'd like to bring that same reliability discipline to your intake pipeline."

[REJECTED - Raw Bullet Paste & Prompt Echo]:
"Concrete technical scope at Acme connects directly to my Staff Engineer role. Built multi-region PostgreSQL replication; reduced failover time 80%; mentored 6 engineers."

[ACCEPTED - Natural First-Person Prose]:
"When our primary Postgres cluster hit a regional outage at CloudVenture, I redesigned our replication topology for automated multi-region failover. That work cut recovery time by 80% and let our on-call rotation actually sleep through maintenance windows. Along the way, I mentored six engineers on failure-mode testing so the whole team could own database reliability."
""".strip()


class DraftPipelineError(Exception):
    """Raised when Vertex AI generation fails so callers surface an explicit error."""

    def __init__(
        self,
        message: str,
        *,
        trace_id: str,
        error_code: str = "vertex_ai_error",
        provider: str = "vertex_error",
        telemetry: Optional[Dict[str, Any]] = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.trace_id = trace_id
        self.error_code = error_code
        self.provider = provider
        self.telemetry = telemetry or {}


class MatchedExperienceItem(BaseModel):
    role_and_context: str = PydanticField(default="")
    problem_or_constraint: str = PydanticField(default="")
    owned_decision: str = PydanticField(default="")
    concrete_outcome: str = PydanticField(default="")


class Step1MatchSchema(BaseModel):
    company_hook: Optional[str] = PydanticField(default=None)
    role_challenge: str = PydanticField(default="")
    matched_experiences: List[MatchedExperienceItem] = PydanticField(default_factory=list)


class Step2DraftSchema(BaseModel):
    answer: str
    bullet_points: List[str] = PydanticField(default_factory=list)
    confidence_rating: str = PydanticField(default="High")


def _sha256(text: str) -> str:
    return hashlib.sha256((text or "").encode("utf-8")).hexdigest()


def canonicalize_url_key(job_url: str) -> str:
    """Normalizes a job URL by stripping query/fragment, trailing slash, and /application."""
    cleaned = str(job_url or "").strip().split("?")[0].split("#")[0].rstrip("/").lower()
    cleaned = re.sub(r"/application$", "", cleaned)
    return cleaned


def build_full_resume_grounding(profile: UserProfile) -> Tuple[str, int, str]:
    """Builds the sole-source-of-truth resume context, its char count, and a cache fingerprint."""
    sections = profile.resume_sections if isinstance(profile.resume_sections, dict) else {}
    payload = {
        "full_name": profile.full_name or "",
        "headline": sections.get("headline") or "",
        "summary": sections.get("summary") or "",
        "skills": list(profile.skills or []),
        "experience_blocks": list(profile.experience_blocks or []),
        "projects": list(sections.get("projects") or []),
        "education": list(sections.get("education") or []),
        "certifications": list(sections.get("certifications") or []),
        "standard_answers": dict(profile.standard_answers or {}),
    }
    serialized = json.dumps(payload, sort_keys=True, ensure_ascii=False)
    master_text = str(profile.master_resume_text or "").strip()
    has_structured = bool(payload["experience_blocks"] or payload["projects"] or payload["education"])
    grounding_text = serialized if has_structured else (master_text or serialized)
    fingerprint = _sha256(f"{STEP1_SCHEMA_VERSION}|{serialized}|{master_text[:2000]}")
    return grounding_text, len(grounding_text), fingerprint


def lint_banned_phrases(text: str) -> List[str]:
    """Observational telemetry linter detecting any prohibited AI clichés."""
    low = str(text or "").lower()
    warnings: List[str] = []
    for phrase in BANNED_AI_PHRASES:
        if re.search(rf"(?<![a-z0-9]){re.escape(phrase)}(?![a-z0-9])", low):
            warnings.append(f"Banned phrase detected: '{phrase}'")
    return warnings


def enforce_max_chars(text: str, max_chars: Optional[int]) -> str:
    """Trims drafted prose cleanly at a sentence or word boundary if it exceeds max_chars."""
    cleaned = str(text or "").strip()
    if not max_chars or max_chars <= 0 or len(cleaned) <= max_chars:
        return cleaned
    window = cleaned[:max_chars].rstrip()
    last_period = max(window.rfind(". "), window.rfind("! "), window.rfind("? "))
    if last_period >= int(max_chars * 0.55):
        return window[: last_period + 1].strip()
    last_space = window.rfind(" ")
    if last_space >= int(max_chars * 0.6):
        return window[:last_space].rstrip(" ,;:-") + "."
    return window


def _find_cached_match(
    session: Session,
    user_id: int,
    job_id: Optional[int],
    url_hash: str,
    resume_fingerprint: str,
) -> Optional[JobMatchCache]:
    """Looks up cached Step-1 extraction by (user_id, job_id) first, then URL hash."""
    if job_id is not None:
        by_id = session.exec(
            select(JobMatchCache).where(
                JobMatchCache.user_id == user_id,
                JobMatchCache.job_id == job_id,
                JobMatchCache.resume_fingerprint == resume_fingerprint,
            )
        ).first()
        if by_id:
            return by_id
    if url_hash:
        return session.exec(
            select(JobMatchCache).where(
                JobMatchCache.user_id == user_id,
                JobMatchCache.job_url_hash == url_hash,
                JobMatchCache.resume_fingerprint == resume_fingerprint,
            )
        ).first()
    return None


def extract_or_load_job_match(
    session: Session,
    profile: UserProfile,
    job_id: Optional[int],
    job_url: str,
    jd_text: str,
    company_name: str,
    role_title: str,
    resume_grounding: str,
    resume_fingerprint: str,
) -> Tuple[Optional[Dict[str, Any]], bool, Dict[str, Any]]:
    """Step 1: Returns (extracted_match | None, cache_hit, telemetry) via EXTRACT_MODEL."""
    user_id = profile.id or 1
    canonical_url = canonicalize_url_key(job_url)
    url_hash = _sha256(canonical_url) if canonical_url else ""

    cached = _find_cached_match(session, user_id, job_id, url_hash, resume_fingerprint)
    if cached:
        logger.info(
            "[DraftPipeline] step=extract state=cache_hit user_id=%s job_id=%s url=%s",
            user_id,
            job_id,
            canonical_url,
        )
        return (
            {
                "company_hook": cached.company_hook,
                "role_challenge": cached.role_challenge,
                "matched_experiences": list(cached.matched_experiences or []),
            },
            True,
            {
                "model": cached.extract_model or EXTRACT_MODEL,
                "provider": "vertex_gemini",
                "latency_ms": 0.0,
                "prompt_token_count": 0,
                "candidates_token_count": 0,
            },
        )

    if len(jd_text.strip()) < THIN_JD_MIN_CHARS:
        logger.info(
            "[DraftPipeline] step=extract state=thin_context_skip user_id=%s jd_chars=%s",
            user_id,
            len(jd_text.strip()),
        )
        return (
            {"company_hook": None, "role_challenge": role_title or "", "matched_experiences": []},
            False,
            {
                "model": None,
                "provider": "thin_context_skip",
                "latency_ms": 0.0,
                "prompt_token_count": 0,
                "candidates_token_count": 0,
            },
        )

    if len(jd_text) > MAX_JD_PROMPT_CHARS or len(resume_grounding) > MAX_RESUME_PROMPT_CHARS:
        logger.warning(
            "[DraftPipeline] step=extract state=context_truncated jd_chars=%s resume_chars=%s",
            len(jd_text),
            len(resume_grounding),
        )

    prompt = (
        f"Company: {company_name or 'Unknown'}\n"
        f"Role Title: {role_title or 'Unknown'}\n"
        f"Job Description:\n\"\"\"{jd_text[:MAX_JD_PROMPT_CHARS]}\"\"\"\n\n"
        f"Candidate Complete Resume (SOLE SOURCE OF TRUTH — NEVER INVENT FACTS):\n"
        f"\"\"\"{resume_grounding[:MAX_RESUME_PROMPT_CHARS]}\"\"\"\n\n"
        "Extract the single sharpest technical/product hook from the JD, the core role challenge, "
        "and the top 2-3 matching experiences from the candidate's resume using Cause -> Decision -> Consequence:\n"
        "- role_and_context: Company/system and operating environment (e.g., field sites, clinical workflows, distributed teams).\n"
        "- problem_or_constraint: The specific technical or operational bottleneck described in the resume.\n"
        "- owned_decision: The specific architectural, product, or leadership decision the candidate owned "
        "(and what inadequate approach it replaced, if stated in the resume).\n"
        "- concrete_outcome: The direct operational or user impact verified in the resume.\n"
        "STRICT GROUNDING: Do NOT infer or invent implementation details (specific protocols, algorithms, tools, or metrics) "
        "unless explicitly written in the candidate's resume."
    )
    parsed, telemetry = _call_llm_json_with_telemetry(
        prompt=prompt,
        system_instruction=(
            "You are a precision resume-to-JD matcher. Output strict JSON matching the schema. "
            "Never infer or invent protocols, algorithms, metrics, employers, projects, or tools absent from the candidate resume."
        ),
        operation="draft_extract_match",
        response_schema=Step1MatchSchema,
        model_override=EXTRACT_MODEL,
        temperature=0.1,
        allow_heuristic_fallback=False,
    )
    if not isinstance(parsed, dict):
        return None, False, telemetry

    if job_id is not None or url_hash:
        cache_row = JobMatchCache(
            user_id=user_id,
            job_id=job_id,
            job_url_hash=url_hash,
            job_url=canonical_url,
            resume_fingerprint=resume_fingerprint,
            company_hook=parsed.get("company_hook"),
            role_challenge=str(parsed.get("role_challenge") or ""),
            matched_experiences=list(parsed.get("matched_experiences") or []),
            extract_model=str(telemetry.get("model") or EXTRACT_MODEL),
        )
        session.add(cache_row)
        session.commit()
    return parsed, False, telemetry


def _build_step2_prompt(
    question_label: str,
    company_name: str,
    role_title: str,
    extracted: Dict[str, Any],
    siblings: List[str],
    stories_used: List[str],
    max_chars: Optional[int],
    standard_answers: Dict[str, Any],
    is_thin_context: bool,
    resume_grounding: str,
) -> str:
    """Constructs the Step 2 drafting prompt with human writing rules and strict grounding."""
    char_rule = (
        f"STRICT LENGTH LIMIT: Stay strictly under {max_chars} characters."
        if max_chars
        else "Write 3-4 complete, cohesive sentences in a single natural paragraph."
    )
    thin_block = (
        "THIN-CONTEXT MODE: No full job description was available (`company_hook` is null). "
        "Write a genuine, resume-anchored answer grounded strictly in the candidate's real projects "
        "and metrics below. Do NOT fabricate company praise, guess product details, or echo prompt wording.\n"
        f"Candidate Complete Resume (SOLE SOURCE OF TRUTH):\n\"\"\"{resume_grounding[:MAX_RESUME_PROMPT_CHARS]}\"\"\"\n"
        if is_thin_context
        else f"Matched Resume Anchors (SOLE SOURCE OF TRUTH):\n{json.dumps(extracted, ensure_ascii=False)}\n"
    )
    return (
        f"Target Question (answer ALL parts thoroughly): \"{question_label}\"\n"
        f"Company: {company_name or 'Not specified'}\n"
        f"Role Title: {role_title or 'Not specified'}\n"
        f"{char_rule}\n\n"
        f"{thin_block}\n"
        f"Other Sibling Questions on This Form (avoid repeating the same project/story across boxes):\n"
        f"{json.dumps(siblings[:8], ensure_ascii=False)}\n"
        f"Stories Already Used in Earlier Boxes: {json.dumps(stories_used[:6], ensure_ascii=False)}\n"
        f"Candidate Standard Preferences: {json.dumps(standard_answers, ensure_ascii=False)}\n\n"
        "ADDITIONAL WRITING CONSTRAINTS:\n"
        "- Rewrite resume facts naturally in first-person prose; NEVER paste unedited resume bullet fragments.\n"
        "- NEVER echo meta-phrases from instructions (e.g. 'concrete technical scope', 'matched resume anchors').\n"
        "- ZERO UNVERIFIED TECH INJECTION: NEVER invent metrics, employers, projects, or tools, and NEVER embellish a resume item "
        "with unstated technical jargon (e.g., if the resume says 'resumable file transfer service', do NOT invent 'S3 multipart' or 'checksums' unless written in the resume).\n"
        "- NARRATIVE ARC (ENGINEER VOICE): Structure technical/behavioral answers as: "
        "(1) Concrete context & bottleneck -> (2) Specific decision owned -> (3) Direct operational result for users/teams.\n"
        "- TWO-PART QUESTION BALANCE: When the question asks BOTH why the candidate wants to join the organization AND what interests them about the specific role, address both explicitly:\n"
        "  * Organization angle: Connect 1 concrete detail about what the organization builds, funds, or solves (from the JD) to the candidate's domain motivation—without generic flattery.\n"
        "  * Role angle: Connect 1-2 concrete role details (scope, reporting structure, technical ownership, or operating setup) to the candidate's specific leadership/engineering track record.\n"
        "- BAN CORPORATE PARTICIPIAL ENDINGS & ABSTRACT FILLER: Never end sentences or paragraphs with vague wrap-up clauses like "
        "'which streamlined the overall process', 'which directly contributed to', 'driving operational excellence', "
        "'enhancing overall efficiency', 'navigating complex technical and operational challenges', or 'solving difficult problems.' "
        "End on the concrete user or system behavior verified in the resume (e.g., high-stakes clinical workflows, regulatory compliance, latency/reliability targets, or distributed cross-timezone delivery).\n"
        "- INTERNAL TIGHTEN PASS: Before outputting JSON, tighten the draft silently—cut redundant filler words and output only the final crisp paragraph respecting the length limit.\n\n"
        f"{FEW_SHOT_EXAMPLES}\n\n"
        "Return strict JSON with keys: answer, bullet_points, confidence_rating ('High' or 'Medium')."
    )


def _persist_log_row(
    session: Session,
    *,
    trace_id: str,
    user_id: int,
    job_id: Optional[int],
    job_url: str,
    ats_domain: str,
    jd_source: str,
    provider: str,
    error_message: Optional[str],
    question_label: str,
    jd_char_count: int,
    resume_char_count: int,
    sibling_questions_count: int,
    cache_hit: bool,
    step1_extracted: Dict[str, Any],
    drafted_text: str,
    lint_warnings: List[str],
    extract_model: Optional[str],
    draft_model: Optional[str],
    extract_latency_ms: float,
    draft_latency_ms: float,
    prompt_token_count: int,
    candidates_token_count: int,
) -> Optional[DraftGenerationLog]:
    try:
        row = DraftGenerationLog(
            trace_id=trace_id,
            user_id=user_id,
            job_id=job_id,
            job_url=job_url[:500],
            ats_domain=ats_domain[:120],
            jd_source=jd_source[:40],
            provider=provider[:40],
            error_message=error_message[:2000] if error_message else None,
            question_label=question_label[:1000],
            jd_char_count=jd_char_count,
            resume_char_count=resume_char_count,
            sibling_questions_count=sibling_questions_count,
            match_cache_hit=cache_hit,
            step1_extracted=step1_extracted,
            drafted_text=drafted_text,
            lint_warnings=lint_warnings,
            extract_model=extract_model if extract_model is not None else "unattempted",
            draft_model=draft_model if draft_model is not None else "unattempted",
            extract_latency_ms=extract_latency_ms,
            draft_latency_ms=draft_latency_ms,
            prompt_token_count=prompt_token_count,
            candidates_token_count=candidates_token_count,
        )
        session.add(row)
        session.commit()
        return row
    except Exception as exc:
        logger.exception(
            "[DraftPipeline] state=log_persist_failed trace_id=%s error=%s",
            trace_id,
            exc,
        )
        session.rollback()
        return None


def draft_grounded_answer(
    session: Session,
    profile: UserProfile,
    question_label: str,
    jd_text: str = "",
    company_name: str = "",
    role_title: str = "",
    job_id: Optional[int] = None,
    job_url: str = "",
    ats_domain: str = "",
    sibling_questions: Optional[List[str]] = None,
    max_chars: Optional[int] = None,
    quality_mode: str = "balanced",
    used_stories: Optional[List[str]] = None,
    jd_source: str = "missing",
) -> Dict[str, Any]:
    """Executes Extract -> Draft -> Lint -> Log pipeline; raises DraftPipelineError on Vertex failure."""
    trace_id = uuid.uuid4().hex
    siblings = [str(s).strip() for s in (sibling_questions or []) if str(s).strip() and str(s).strip() != question_label.strip()]
    stories_used = [str(s).strip() for s in (used_stories or []) if str(s).strip()]
    resume_grounding, resume_chars, resume_fp = build_full_resume_grounding(profile)
    is_thin_context = len(jd_text.strip()) < THIN_JD_MIN_CHARS

    extracted, cache_hit, s1_tel = extract_or_load_job_match(
        session=session,
        profile=profile,
        job_id=job_id,
        job_url=job_url,
        jd_text=jd_text,
        company_name=company_name,
        role_title=role_title,
        resume_grounding=resume_grounding,
        resume_fingerprint=resume_fp,
    )
    if extracted is None:
        err_msg = str(s1_tel.get("error") or "Vertex AI Step 1 extraction failed")
        s1_ms = float(s1_tel.get("latency_ms", 0.0))
        attempted_extract_model = str(s1_tel.get("requested_model") or EXTRACT_MODEL)
        _persist_log_row(
            session,
            trace_id=trace_id,
            user_id=profile.id or 1,
            job_id=job_id,
            job_url=job_url,
            ats_domain=ats_domain,
            jd_source=jd_source,
            provider="vertex_error",
            error_message=err_msg,
            question_label=question_label,
            jd_char_count=len(jd_text or ""),
            resume_char_count=resume_chars,
            sibling_questions_count=len(siblings),
            cache_hit=False,
            step1_extracted={},
            drafted_text="",
            lint_warnings=[],
            extract_model=attempted_extract_model,
            draft_model="unattempted",
            extract_latency_ms=s1_ms,
            draft_latency_ms=0.0,
            prompt_token_count=0,
            candidates_token_count=0,
        )
        logger.error(
            "[DraftPipeline] state=failed step=extract provider=vertex_error trace_id=%s jd_source=%s jd_chars=%s resume_chars=%s extract_ms=%.1f error=%s",
            trace_id,
            jd_source,
            len(jd_text or ""),
            resume_chars,
            s1_ms,
            err_msg,
        )
        raise DraftPipelineError(
            f"Vertex AI extraction failed: {err_msg}",
            trace_id=trace_id,
            error_code="vertex_extract_failed",
            telemetry={
                "provider": "vertex_error",
                "jd_source": jd_source,
                "jd_char_count": len(jd_text or ""),
                "resume_char_count": resume_chars,
                "match_cache_hit": False,
                "actual_extract_model": None,
                "actual_draft_model": None,
                "attempted_extract_model": attempted_extract_model,
                "attempted_draft_model": "unattempted",
                "extract_latency_ms": s1_ms,
                "draft_latency_ms": 0.0,
                "error": err_msg,
            },
        )

    requested_draft_model = PRO_MODEL if str(quality_mode or "").lower() == "pro" else DRAFT_MODEL
    prompt = _build_step2_prompt(
        question_label=question_label,
        company_name=company_name,
        role_title=role_title,
        extracted=extracted,
        siblings=siblings,
        stories_used=stories_used,
        max_chars=max_chars,
        standard_answers=profile.standard_answers or {},
        is_thin_context=is_thin_context,
        resume_grounding=resume_grounding,
    )

    s2_parsed, s2_tel = _call_llm_json_with_telemetry(
        prompt=prompt,
        system_instruction=(
            "You write authentic, first-person job application answers for a real candidate. "
            + HUMAN_TONE_RULES
        ),
        operation="draft_ats_answer",
        response_schema=Step2DraftSchema,
        model_override=requested_draft_model,
        temperature=0.35,
        allow_heuristic_fallback=False,
    )
    actual_extract_model = s1_tel.get("model")
    actual_draft_model = s2_tel.get("model")
    s1_ms = float(s1_tel.get("latency_ms", 0.0))
    s2_ms = float(s2_tel.get("latency_ms", 0.0))
    total_prompt_tokens = int(s1_tel.get("prompt_token_count", 0)) + int(s2_tel.get("prompt_token_count", 0))
    total_cand_tokens = int(s1_tel.get("candidates_token_count", 0)) + int(s2_tel.get("candidates_token_count", 0))

    if not isinstance(s2_parsed, dict) or not str(s2_parsed.get("answer") or "").strip():
        err_msg = str(s2_tel.get("error") or "Vertex AI Step 2 drafting returned empty answer")
        logged_extract_model = str(actual_extract_model or ("thin_context_skip" if is_thin_context else EXTRACT_MODEL))
        attempted_draft_model = str(s2_tel.get("requested_model") or requested_draft_model)
        _persist_log_row(
            session,
            trace_id=trace_id,
            user_id=profile.id or 1,
            job_id=job_id,
            job_url=job_url,
            ats_domain=ats_domain,
            jd_source=jd_source,
            provider="vertex_error",
            error_message=err_msg,
            question_label=question_label,
            jd_char_count=len(jd_text or ""),
            resume_char_count=resume_chars,
            sibling_questions_count=len(siblings),
            cache_hit=cache_hit,
            step1_extracted=extracted,
            drafted_text="",
            lint_warnings=[],
            extract_model=logged_extract_model,
            draft_model=attempted_draft_model,
            extract_latency_ms=s1_ms,
            draft_latency_ms=s2_ms,
            prompt_token_count=total_prompt_tokens,
            candidates_token_count=total_cand_tokens,
        )
        logger.error(
            "[DraftPipeline] state=failed step=draft provider=vertex_error trace_id=%s jd_source=%s cache_hit=%s actual_extract_model=%s draft_ms=%.1f error=%s",
            trace_id,
            jd_source,
            cache_hit,
            actual_extract_model,
            s2_ms,
            err_msg,
        )
        raise DraftPipelineError(
            f"Vertex AI draft failed: {err_msg}",
            trace_id=trace_id,
            error_code="vertex_draft_failed",
            telemetry={
                "provider": "vertex_error",
                "jd_source": jd_source,
                "jd_char_count": len(jd_text or ""),
                "resume_char_count": resume_chars,
                "match_cache_hit": cache_hit,
                "actual_extract_model": actual_extract_model,
                "actual_draft_model": None,
                "attempted_extract_model": logged_extract_model,
                "attempted_draft_model": attempted_draft_model,
                "extract_latency_ms": s1_ms,
                "draft_latency_ms": s2_ms,
                "prompt_token_count": total_prompt_tokens,
                "candidates_token_count": total_cand_tokens,
                "error": err_msg,
            },
        )

    final_answer = enforce_max_chars(str(s2_parsed.get("answer") or ""), max_chars)
    lint_warnings = lint_banned_phrases(final_answer)

    _persist_log_row(
        session,
        trace_id=trace_id,
        user_id=profile.id or 1,
        job_id=job_id,
        job_url=job_url,
        ats_domain=ats_domain,
        jd_source=jd_source,
        provider="vertex_gemini",
        error_message=None,
        question_label=question_label,
        jd_char_count=len(jd_text or ""),
        resume_char_count=resume_chars,
        sibling_questions_count=len(siblings),
        cache_hit=cache_hit,
        step1_extracted=extracted,
        drafted_text=final_answer,
        lint_warnings=lint_warnings,
        extract_model=str(actual_extract_model or "thin_context_skip"),
        draft_model=str(actual_draft_model or requested_draft_model),
        extract_latency_ms=s1_ms,
        draft_latency_ms=s2_ms,
        prompt_token_count=total_prompt_tokens,
        candidates_token_count=total_cand_tokens,
    )

    logger.info(
        "[DraftPipeline] state=completed trace_id=%s provider=vertex_gemini jd_source=%s jd_chars=%s resume_chars=%s cache_hit=%s actual_extract_model=%s actual_draft_model=%s extract_ms=%.1f draft_ms=%.1f prompt_tokens=%s cand_tokens=%s lint_warnings=%s step1=%s",
        trace_id,
        jd_source,
        len(jd_text or ""),
        resume_chars,
        cache_hit,
        actual_extract_model,
        actual_draft_model,
        s1_ms,
        s2_ms,
        total_prompt_tokens,
        total_cand_tokens,
        len(lint_warnings),
        json.dumps(extracted, ensure_ascii=False)[:400],
    )
    return {
        "answer": final_answer,
        "bullet_points": list(s2_parsed.get("bullet_points") or []),
        "confidence_rating": str(s2_parsed.get("confidence_rating") or "High"),
        "trace_id": trace_id,
        "job_id": job_id,
        "company_hook": extracted.get("company_hook"),
        "matched_experiences": list(extracted.get("matched_experiences") or []),
        "lint_warnings": lint_warnings,
        "telemetry": {
            "provider": "vertex_gemini",
            "actual_extract_model": actual_extract_model,
            "actual_draft_model": actual_draft_model,
            "extract_model": actual_extract_model,
            "draft_model": actual_draft_model,
            "extract_latency_ms": s1_ms,
            "draft_latency_ms": s2_ms,
            "match_cache_hit": cache_hit,
            "prompt_token_count": total_prompt_tokens,
            "candidates_token_count": total_cand_tokens,
            "jd_char_count": len(jd_text or ""),
            "resume_char_count": resume_chars,
            "sibling_questions_count": len(siblings),
            "jd_source": jd_source,
            "jd_truncated": len(jd_text or "") > MAX_JD_PROMPT_CHARS,
            "resume_truncated": resume_chars > MAX_RESUME_PROMPT_CHARS,
        },
    }


def record_draft_feedback(
    session: Session,
    trace_id: str,
    action: str,
    edited_text: Optional[str] = None,
) -> bool:
    """Records user feedback ('regenerate' | 'edited' | 'accepted') on a DraftGenerationLog."""
    row = session.get(DraftGenerationLog, trace_id)
    if not row:
        return False
    row.feedback_action = action
    if edited_text is not None:
        row.feedback_edited_text = edited_text[:8000]
    row.updated_at = datetime.now(timezone.utc)
    session.add(row)
    session.commit()
    logger.info("[DraftPipeline] state=feedback_recorded trace_id=%s action=%s", trace_id, action)
    return True
