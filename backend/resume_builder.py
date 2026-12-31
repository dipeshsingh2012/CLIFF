"""CLIFF Resume Builder Domain Service.

Handles deterministic ATS keyword scoring, per-job TailoredResume persistence,
inline edits, single-bullet AI refinement, and ATS-safe DOCX / Print-HTML export.
"""

from datetime import datetime, timezone
import html
import io
import logging
import re
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse

from docx import Document
from docx.shared import Inches, Pt, RGBColor
from sqlmodel import Session, select

from ai_engine import refine_resume_bullet
from models import Job, JobIntelligence, TailoredResume, UserProfile
from resume_normalizer import (
    flatten_skill_categories,
    lint_resume,
    normalize_experience_item,
    normalize_skill_categories,
    normalize_skill_match_tokens,
)

logger = logging.getLogger("cliff.resume")

MAX_SCORE = 100
MIN_SCORE = 0


def _collect_resume_corpus(
    tailored_summary: str,
    tailored_experience: List[Dict[str, Any]],
    highlighted_skills: List[str],
) -> str:
    """Flattens resume sections into a lowercased searchable string for ATS scoring."""
    parts: List[str] = [tailored_summary or ""]
    parts.extend(str(s) for s in (highlighted_skills or []))
    for exp in tailored_experience or []:
        if not isinstance(exp, dict):
            continue
        parts.append(str(exp.get("role", "")))
        parts.append(str(exp.get("company", "")))
        parts.extend(str(b) for b in (exp.get("bullets") or []))
    return " ".join(parts).lower()


def _keyword_present(corpus: str, keyword: str) -> bool:
    """Checks case-insensitive token/phrase presence with word-boundary safety."""
    term = keyword.strip().lower()
    if not term:
        return False
    escaped = re.escape(term)
    pattern = rf"(?<![a-z0-9]){escaped}(?![a-z0-9])"
    return bool(re.search(pattern, corpus))


def compute_resume_ats_score(
    tailored_summary: str,
    tailored_experience: List[Dict[str, Any]],
    highlighted_skills: List[str],
    target_hard_skills: List[str],
    target_soft_skills: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Computes a deterministic 0-100 ATS keyword match score aligned with JobIntelligence hard skills."""
    corpus = _collect_resume_corpus(tailored_summary, tailored_experience, highlighted_skills)
    hard = [s.strip() for s in (target_hard_skills or []) if str(s).strip()]
    soft = [s.strip() for s in (target_soft_skills or []) if str(s).strip()]

    # Track hard skills (matching Job Detail & Keyword Insertion 1-to-1); only use soft skills if no hard skills exist.
    active_targets = hard if hard else soft
    seen: set[str] = set()
    unique_terms: List[str] = []
    for skill in active_targets:
        key = skill.lower()
        if key not in seen:
            seen.add(key)
            unique_terms.append(skill)

    if not unique_terms:
        score = min(MAX_SCORE, max(MIN_SCORE, 60 + min(30, len(highlighted_skills or []) * 3)))
        return {"score": score, "matched_keywords": list(highlighted_skills or [])[:12], "missing_keywords": []}

    skill_tokens: set[str] = set()
    for sk in highlighted_skills or []:
        skill_tokens.update(normalize_skill_match_tokens(sk))

    matched: List[str] = []
    missing: List[str] = []
    for term in unique_terms:
        term_tokens = normalize_skill_match_tokens(term)
        if (term_tokens and (term_tokens & skill_tokens)) or _keyword_present(corpus, term):
            matched.append(term)
        else:
            missing.append(term)

    raw_score = round((len(matched) / len(unique_terms)) * 100) if unique_terms else 0
    clamped = max(MIN_SCORE, min(MAX_SCORE, int(raw_score)))
    return {"score": clamped, "matched_keywords": matched, "missing_keywords": missing}


def build_master_resume_copy(
    profile: UserProfile,
    profile_sections: Dict[str, Any],
    matched_skills: List[str],
    missing_skills: List[str],
) -> Dict[str, Any]:
    """Builds an exact, untruncated copy of the Master Resume for per-job interactive tailoring."""
    copied_experience: List[Dict[str, Any]] = []
    for block in profile.experience_blocks or []:
        if not isinstance(block, dict):
            continue
        bullets = [str(b).strip() for b in (block.get("bullets") or []) if str(b).strip()]
        copied_block = dict(block)
        copied_block["bullets"] = bullets
        copied_block["original_bullets"] = list(bullets)
        copied_experience.append(normalize_experience_item(copied_block, enforce_budget=False))

    categories = normalize_skill_categories(
        profile_sections.get("skill_categories") or None,
        fallback_flat_skills=list(profile.skills or []),
        max_total_skills=80,
    )
    highlighted = flatten_skill_categories(categories, max_skills=80) if categories else list(profile.skills or [])
    summary = str(profile_sections.get("summary") or "").strip()

    notes_parts: List[str] = []
    if matched_skills:
        notes_parts.append(f"Matched skills already present: {', '.join(matched_skills[:6])}.")
    if missing_skills:
        notes_parts.append(
            f"Use Keyword Insertion to truthfully weave relevant gaps ({', '.join(missing_skills[:5])}) into your existing roles."
        )

    return {
        "tailored_summary": summary,
        "tailored_experience": copied_experience,
        "skill_categories": categories,
        "highlighted_skills": highlighted,
        "match_strategy_notes": " ".join(notes_parts),
    }


def _resolve_job_targets(
    session: Session,
    job_id: Optional[int],
) -> Tuple[Optional[Job], Optional[JobIntelligence], List[str], List[str]]:
    """Loads Job and JobIntelligence skill targets for ATS scoring."""
    if not job_id:
        return None, None, [], []
    job = session.get(Job, job_id)
    intel = session.exec(select(JobIntelligence).where(JobIntelligence.job_id == job_id)).first()
    hard = list(intel.extracted_hard_skills or []) if intel else []
    soft = list(intel.extracted_soft_skills or []) if intel else []
    return job, intel, hard, soft


def serialize_tailored_resume(
    record: TailoredResume,
    education: Optional[List[Dict[str, Any]]] = None,
    projects: Optional[List[Dict[str, Any]]] = None,
    profile_links: Optional[List[Dict[str, str]]] = None,
    job_title: str = "",
    job_description: str = "",
) -> Dict[str, Any]:
    """Serializes a TailoredResume SQLModel row into an API-ready dictionary."""
    categories = normalize_skill_categories(
        record.skill_categories or None,
        fallback_flat_skills=record.highlighted_skills or [],
        max_total_skills=80,
    )
    flat_skills = flatten_skill_categories(categories, max_skills=80) if categories else list(record.highlighted_skills or [])
    normalized_exp = [
        normalize_experience_item(exp, enforce_budget=False)
        for exp in (record.tailored_experience or [])
        if isinstance(exp, dict)
    ]
    warnings = lint_resume(
        normalized_exp,
        education=education,
        skill_categories=categories,
        summary=record.tailored_summary or "",
        projects=projects,
        job_title=job_title or record.job_title or "",
        job_description=job_description,
    )
    return {
        "id": record.id,
        "job_id": record.job_id,
        "job_title": record.job_title,
        "company": record.company,
        "tailored_summary": record.tailored_summary,
        "tailored_experience": normalized_exp,
        "highlighted_skills": flat_skills,
        "skill_categories": categories,
        "projects": list(projects or []),
        "profile_links": list(profile_links or []),
        "match_strategy_notes": record.match_strategy_notes,
        "baseline_match_score": record.baseline_match_score,
        "tailored_match_score": record.tailored_match_score,
        "matched_keywords": record.matched_keywords or [],
        "missing_keywords": record.missing_keywords or [],
        "copilot_threads": dict(record.copilot_threads or {}),
        "lint_warnings": warnings,
        "version": record.version,
        "created_at": record.created_at.isoformat() if record.created_at else None,
        "updated_at": record.updated_at.isoformat() if record.updated_at else None,
    }


def upsert_tailored_resume(
    session: Session,
    job_id: Optional[int],
    job_title: str,
    company: str,
    generated: Dict[str, Any],
    baseline_score: int,
    target_hard_skills: List[str],
    target_soft_skills: List[str],
) -> TailoredResume:
    """Persists or updates a TailoredResume for a job and computes its live ATS score."""
    summary = str(generated.get("tailored_summary") or "")
    experience = list(generated.get("tailored_experience") or [])
    categories = normalize_skill_categories(
        generated.get("skill_categories") or None,
        fallback_flat_skills=generated.get("highlighted_skills") or [],
        max_total_skills=80,
    )
    skills = flatten_skill_categories(categories, max_skills=80)
    notes = str(generated.get("match_strategy_notes") or "")

    ats = compute_resume_ats_score(summary, experience, skills, target_hard_skills, target_soft_skills)
    now = datetime.now(timezone.utc)

    existing = (
        session.exec(select(TailoredResume).where(TailoredResume.job_id == job_id)).first()
        if job_id is not None
        else None
    )
    if existing:
        existing.job_title = job_title
        existing.company = company
        existing.tailored_summary = summary
        existing.tailored_experience = experience
        existing.highlighted_skills = skills
        existing.skill_categories = categories
        existing.match_strategy_notes = notes
        existing.baseline_match_score = max(MIN_SCORE, min(MAX_SCORE, int(baseline_score)))
        existing.tailored_match_score = ats["score"]
        existing.matched_keywords = ats["matched_keywords"]
        existing.missing_keywords = ats["missing_keywords"]
        existing.version = (existing.version or 1) + 1
        existing.updated_at = now
        session.add(existing)
        session.commit()
        session.refresh(existing)
        logger.info(
            "[ResumeBuilder] state=updated resume_id=%s job_id=%s version=%s ats=%s",
            existing.id,
            job_id,
            existing.version,
            existing.tailored_match_score,
        )
        return existing

    record = TailoredResume(
        job_id=job_id,
        job_title=job_title,
        company=company,
        tailored_summary=summary,
        tailored_experience=experience,
        highlighted_skills=skills,
        skill_categories=categories,
        match_strategy_notes=notes,
        baseline_match_score=max(MIN_SCORE, min(MAX_SCORE, int(baseline_score))),
        tailored_match_score=ats["score"],
        matched_keywords=ats["matched_keywords"],
        missing_keywords=ats["missing_keywords"],
        version=1,
        created_at=now,
        updated_at=now,
    )
    session.add(record)
    session.commit()
    session.refresh(record)
    logger.info(
        "[ResumeBuilder] state=created resume_id=%s job_id=%s ats=%s",
        record.id,
        job_id,
        record.tailored_match_score,
    )
    return record


def update_tailored_resume_content(
    session: Session,
    record: TailoredResume,
    tailored_summary: Optional[str] = None,
    tailored_experience: Optional[List[Dict[str, Any]]] = None,
    highlighted_skills: Optional[List[str]] = None,
    skill_categories: Optional[List[Dict[str, Any]]] = None,
    match_strategy_notes: Optional[str] = None,
) -> TailoredResume:
    """Applies inline user edits and recomputes live ATS keyword match scores."""
    if tailored_summary is not None:
        record.tailored_summary = tailored_summary
    if tailored_experience is not None:
        record.tailored_experience = [
            normalize_experience_item(exp, enforce_budget=False)
            for exp in tailored_experience
            if isinstance(exp, dict)
        ]
    if skill_categories is not None:
        normalized_cats = normalize_skill_categories(skill_categories, max_total_skills=80)
        record.skill_categories = normalized_cats
        record.highlighted_skills = flatten_skill_categories(normalized_cats, max_skills=80)
    elif highlighted_skills is not None:
        normalized_cats = normalize_skill_categories(
            None, fallback_flat_skills=highlighted_skills, max_total_skills=80
        )
        record.skill_categories = normalized_cats
        record.highlighted_skills = flatten_skill_categories(normalized_cats, max_skills=80)
    if match_strategy_notes is not None:
        record.match_strategy_notes = match_strategy_notes

    _, _, hard, soft = _resolve_job_targets(session, record.job_id)
    ats = compute_resume_ats_score(
        record.tailored_summary,
        record.tailored_experience or [],
        record.highlighted_skills or [],
        hard,
        soft,
    )
    record.tailored_match_score = ats["score"]
    record.matched_keywords = ats["matched_keywords"]
    record.missing_keywords = ats["missing_keywords"]
    record.updated_at = datetime.now(timezone.utc)

    session.add(record)
    session.commit()
    session.refresh(record)
    logger.info(
        "[ResumeBuilder] state=edited resume_id=%s job_id=%s ats=%s",
        record.id,
        record.job_id,
        record.tailored_match_score,
    )
    return record


MAX_COPILOT_THREADS = 100
MAX_MESSAGES_PER_THREAD = 60


def _sanitize_copilot_thread(raw: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Normalizes a single Co-Pilot thread payload; returns None if empty or reset."""
    if not isinstance(raw, dict) or raw.get("reset"):
        return None
    messages = [m for m in (raw.get("messages") or []) if isinstance(m, dict)][-MAX_MESSAGES_PER_THREAD:]
    live_summary = str(raw.get("liveSummary") or "")
    suggested_exp = [e for e in (raw.get("suggestedExperience") or []) if isinstance(e, dict)]
    suggested_skills = [str(s) for s in (raw.get("suggestedSkills") or []) if str(s).strip()]
    skills_to_remove = [str(s) for s in (raw.get("skillsToRemove") or []) if str(s).strip()]
    dismissed_ids = [str(s).strip() for s in (raw.get("dismissedIds") or []) if str(s).strip()][:100]
    live_draft = raw.get("liveDraft") if isinstance(raw.get("liveDraft"), dict) else None
    if (
        not messages
        and not live_summary
        and not suggested_exp
        and not suggested_skills
        and not skills_to_remove
        and not dismissed_ids
        and not live_draft
    ):
        return None
    return {
        "targetSection": str(raw.get("targetSection") or "general"),
        "messages": messages,
        "liveDraft": live_draft,
        "liveSummary": live_summary,
        "suggestedExperience": suggested_exp,
        "suggestedSkills": suggested_skills,
        "skillsToRemove": skills_to_remove,
        "dismissedIds": dismissed_ids,
        "questions": [str(q) for q in (raw.get("questions") or []) if str(q).strip()][:5],
        "updated_at": str(raw.get("updated_at") or datetime.now(timezone.utc).isoformat()),
    }


def merge_copilot_threads(
    session: Session,
    record: TailoredResume,
    incoming_threads: Dict[str, Any],
) -> Dict[str, Any]:
    """Merge-upserts Co-Pilot conversation threads onto a TailoredResume record."""
    merged = dict(record.copilot_threads or {})
    for raw_key, raw_val in (incoming_threads or {}).items():
        clean_key = str(raw_key or "").strip().lower()[:160]
        if not clean_key:
            continue
        cleaned = _sanitize_copilot_thread(raw_val)
        if cleaned is None:
            merged.pop(clean_key, None)
        elif len(merged) < MAX_COPILOT_THREADS or clean_key in merged:
            merged[clean_key] = cleaned
    record.copilot_threads = merged
    record.updated_at = datetime.now(timezone.utc)
    session.add(record)
    session.commit()
    session.refresh(record)
    logger.info(
        "[ResumeBuilder] state=copilot_threads_saved resume_id=%s job_id=%s incoming=%s total_threads=%s",
        record.id,
        record.job_id,
        len(incoming_threads or {}),
        len(merged),
    )
    return dict(record.copilot_threads or {})


def refine_and_persist_bullet(
    session: Session,
    record: TailoredResume,
    exp_index: int,
    bullet_index: int,
    instruction: str,
) -> Dict[str, Any]:
    """Refines a single bullet on a persisted TailoredResume and updates its live ATS score."""
    experiences = [dict(e) for e in (record.tailored_experience or [])]
    if exp_index < 0 or exp_index >= len(experiences):
        raise ValueError(f"exp_index {exp_index} out of range")
    bullets = list(experiences[exp_index].get("bullets") or [])
    if bullet_index < 0 or bullet_index >= len(bullets):
        raise ValueError(f"bullet_index {bullet_index} out of range")

    original_bullet = str(bullets[bullet_index])
    job, intel, hard, soft = _resolve_job_targets(session, record.job_id)
    matched = list(intel.matched_skills or []) if intel else list(record.highlighted_skills or [])
    missing = list(intel.missing_skills or []) if intel else list(record.missing_keywords or [])

    refined_result = refine_resume_bullet(
        bullet=original_bullet,
        instruction=instruction,
        job_title=record.job_title or (job.title if job else "Target Role"),
        company=record.company or (job.company if job else "Company"),
        job_description=job.raw_description if job else "",
        matched_skills=matched,
        missing_skills=missing,
    )
    refined_text = refined_result["refined_bullet"]
    bullets[bullet_index] = refined_text
    experiences[exp_index]["bullets"] = bullets

    updated = update_tailored_resume_content(
        session=session,
        record=record,
        tailored_experience=experiences,
    )
    logger.info(
        "[ResumeBuilder] state=bullet_refined resume_id=%s exp_index=%s bullet_index=%s ats=%s",
        updated.id,
        exp_index,
        bullet_index,
        updated.tailored_match_score,
    )
    return {
        "resume": serialize_tailored_resume(updated),
        "original_bullet": original_bullet,
        "refined_bullet": refined_text,
        "rationale": refined_result.get("rationale", ""),
    }


def sanitize_export_filename(full_name: str, company: str, ext: str) -> str:
    """Produces a safe ASCII filename for Content-Disposition headers."""
    raw = f"{full_name or 'Resume'}_{company or 'Tailored'}_Resume"
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "_", raw).strip("_") or "Tailored_Resume"
    return f"{cleaned[:80]}.{ext}"


_SAFE_SCHEME_RE = re.compile(r"^(https?://|mailto:)", flags=re.IGNORECASE)
_UNSAFE_SCHEME_RE = re.compile(r"^[a-z][a-z0-9+.-]*:", flags=re.IGNORECASE)


def normalize_href(url: str) -> str:
    """Normalizes a profile URL to a safe http(s):// or mailto: href, or returns '' if invalid."""
    raw = str(url or "").strip()
    if not raw or any(ch.isspace() for ch in raw):
        return ""
    if _SAFE_SCHEME_RE.match(raw):
        return raw
    if _UNSAFE_SCHEME_RE.match(raw):
        return ""
    candidate = f"https://{raw.lstrip('/')}"
    parsed = urlparse(candidate)
    if parsed.netloc and "." in parsed.netloc:
        return candidate
    return ""


def format_ats_link_text(url: str) -> str:
    """Formats a normalized URL as concise, ATS-parseable visible text (e.g. linkedin.com/in/handle)."""
    normalized = normalize_href(url)
    if not normalized:
        return ""
    if normalized.lower().startswith("mailto:"):
        return normalized[7:].strip()
    parsed = urlparse(normalized)
    host = re.sub(r"^www\.", "", (parsed.netloc or "").lower())
    path = (parsed.path or "").rstrip("/")
    return f"{host}{path}" if host else normalized


def collect_profile_links(profile: Optional[UserProfile]) -> List[Dict[str, str]]:
    """Collects deduplicated, normalized links from resume_sections.links and UserProfile URL columns."""
    if not profile:
        return []
    sections = profile.resume_sections if isinstance(profile.resume_sections, dict) else {}
    raw_items: List[Tuple[str, str]] = []
    for item in sections.get("links") or []:
        if isinstance(item, dict):
            raw_items.append((str(item.get("label") or "Link").strip(), str(item.get("url") or "").strip()))
    for label, url in (
        ("LinkedIn", profile.linkedin_url),
        ("GitHub", profile.github_url),
        ("Portfolio", profile.portfolio_url),
    ):
        if str(url or "").strip():
            raw_items.append((label, str(url).strip()))

    seen: set[str] = set()
    links: List[Dict[str, str]] = []
    for label, raw_url in raw_items:
        normalized = normalize_href(raw_url)
        if not normalized:
            continue
        key = format_ats_link_text(normalized).lower()
        if key in seen:
            continue
        seen.add(key)
        links.append({"label": label or "Link", "url": normalized})
    return links


def _build_contact_line(profile: Optional[UserProfile]) -> str:
    """Assembles a single-line ATS-safe contact header from UserProfile."""
    if not profile:
        return ""
    plain_items = [
        str(x).strip()
        for x in (profile.location, profile.email, profile.phone)
        if str(x or "").strip()
    ]
    link_items = [format_ats_link_text(l["url"]) for l in collect_profile_links(profile)]
    return "  |  ".join(x for x in (plain_items + link_items) if x)


def build_resume_docx(profile: Optional[UserProfile], record: TailoredResume) -> bytes:
    """Generates an ATS-safe single-column DOCX resume using python-docx."""
    doc = Document()
    normal_style = doc.styles["Normal"]
    normal_style.font.name = "Calibri"
    normal_style.font.size = Pt(10)
    normal_style.font.color.rgb = RGBColor(0x1C, 0x19, 0x17)
    accent_rgb = RGBColor(0x0F, 0x5C, 0x6E)
    for section in doc.sections:
        section.top_margin = Inches(0.55)
        section.bottom_margin = Inches(0.55)
        section.left_margin = Inches(0.65)
        section.right_margin = Inches(0.65)

    name_p = doc.add_paragraph()
    name_p.paragraph_format.space_after = Pt(2)
    name_run = name_p.add_run(profile.full_name if profile else "Candidate Resume")
    name_run.bold = True
    name_run.font.size = Pt(18)
    name_run.font.color.rgb = accent_rgb

    contact_line = _build_contact_line(profile)
    if contact_line:
        contact_p = doc.add_paragraph(contact_line)
        contact_p.paragraph_format.space_after = Pt(8)
        for run in contact_p.runs:
            run.font.size = Pt(9)
            run.font.color.rgb = RGBColor(0x57, 0x53, 0x4E)

    def _add_section_heading(title: str) -> None:
        p = doc.add_paragraph()
        p.paragraph_format.space_before = Pt(9)
        p.paragraph_format.space_after = Pt(3)
        run = p.add_run(title)
        run.bold = True
        run.font.size = Pt(11.5)
        run.font.color.rgb = accent_rgb

    if record.tailored_summary:
        _add_section_heading("Professional Summary")
        sp = doc.add_paragraph(record.tailored_summary)
        sp.paragraph_format.space_after = Pt(4)
        for run in sp.runs:
            run.font.size = Pt(10)

    categories = normalize_skill_categories(
        record.skill_categories or None,
        fallback_flat_skills=record.highlighted_skills or [],
        max_total_skills=80,
    )
    if categories:
        _add_section_heading("Core Skills")
        for cat in categories:
            sk_p = doc.add_paragraph()
            sk_p.paragraph_format.space_after = Pt(2)
            cat_run = sk_p.add_run(f"{cat['category']}: ")
            cat_run.bold = True
            cat_run.font.size = Pt(9.5)
            items_run = sk_p.add_run(", ".join(cat["items"]))
            items_run.font.size = Pt(9.5)
    elif record.highlighted_skills:
        _add_section_heading("Core Skills")
        sk_p = doc.add_paragraph(", ".join(record.highlighted_skills))
        sk_p.paragraph_format.space_after = Pt(4)
        for run in sk_p.runs:
            run.font.size = Pt(10)

    if record.tailored_experience:
        _add_section_heading("Professional Experience")
        for exp in record.tailored_experience:
            if not isinstance(exp, dict):
                continue
            role = str(exp.get("role") or "Experience").strip()
            company = str(exp.get("company") or "").strip()
            period = str(exp.get("period") or "").strip()
            role_p = doc.add_paragraph()
            role_p.paragraph_format.space_before = Pt(5)
            role_p.paragraph_format.space_after = Pt(1)
            role_run = role_p.add_run(role)
            role_run.bold = True
            role_run.font.size = Pt(10.5)
            role_run.font.color.rgb = accent_rgb
            if company or period:
                sub_p = doc.add_paragraph()
                sub_p.paragraph_format.space_before = Pt(0)
                sub_p.paragraph_format.space_after = Pt(2)
                if company:
                    c_run = sub_p.add_run(company)
                    c_run.bold = True
                    c_run.font.size = Pt(9.5)
                if company and period:
                    sep = sub_p.add_run(" | ")
                    sep.font.size = Pt(9.5)
                    sep.font.color.rgb = RGBColor(0x57, 0x53, 0x4E)
                if period:
                    per_run = sub_p.add_run(period)
                    per_run.italic = True
                    per_run.font.size = Pt(9.5)
                    per_run.font.color.rgb = RGBColor(0x57, 0x53, 0x4E)

            for bullet in exp.get("bullets") or []:
                text_b = str(bullet or "").strip().lstrip("•-* ")
                if not text_b:
                    continue
                bp = doc.add_paragraph(style="List Bullet")
                bp.paragraph_format.space_before = Pt(0)
                bp.paragraph_format.space_after = Pt(2)
                b_run = bp.add_run(text_b)
                b_run.font.size = Pt(9.5)

    projects = list((profile.resume_sections or {}).get("projects") or []) if profile else []
    valid_projects = [p for p in projects if isinstance(p, dict) and str(p.get("name") or p.get("title") or "").strip()]
    if valid_projects:
        _add_section_heading("Selected Projects")
        for proj in valid_projects:
            p_name = str(proj.get("name") or proj.get("title") or "").strip()
            p_url = str(proj.get("url") or proj.get("link") or "").strip()
            p_head = doc.add_paragraph()
            p_head.paragraph_format.space_before = Pt(4)
            p_head.paragraph_format.space_after = Pt(1)
            nr = p_head.add_run(p_name)
            nr.bold = True
            nr.font.size = Pt(10)
            nr.font.color.rgb = accent_rgb
            if p_url:
                ur = p_head.add_run(f"  |  {format_ats_link_text(p_url)}")
                ur.font.size = Pt(9)
                ur.font.color.rgb = RGBColor(0x57, 0x53, 0x4E)
            desc = str(proj.get("description") or "").strip()
            if desc:
                dp = doc.add_paragraph(desc)
                dp.paragraph_format.space_after = Pt(2)
                for run in dp.runs:
                    run.font.size = Pt(9.5)
            for bullet in proj.get("bullets") or []:
                text_b = str(bullet or "").strip().lstrip("•-* ")
                if not text_b:
                    continue
                bp = doc.add_paragraph(style="List Bullet")
                bp.paragraph_format.space_before = Pt(0)
                bp.paragraph_format.space_after = Pt(2)
                b_run = bp.add_run(text_b)
                b_run.font.size = Pt(9.5)

    buffer = io.BytesIO()
    doc.save(buffer)
    logger.info("[ResumeBuilder] state=exported_docx resume_id=%s bytes=%s", record.id, buffer.tell())
    return buffer.getvalue()


def build_resume_print_html(profile: Optional[UserProfile], record: TailoredResume) -> str:
    """Generates an HTML-escaped single-column ATS print template for Save-as-PDF."""
    esc = html.escape
    full_name = esc(profile.full_name if profile else "Candidate Resume")
    plain_contact = [
        esc(str(x).strip())
        for x in (
            profile.location if profile else "",
            profile.email if profile else "",
            profile.phone if profile else "",
        )
        if str(x or "").strip()
    ]
    link_anchors = [
        f'<a href="{esc(l["url"])}" target="_blank" rel="noopener noreferrer">{esc(format_ats_link_text(l["url"]))}</a>'
        for l in collect_profile_links(profile)
    ]
    contact_html = " | ".join(plain_contact)
    links_html = " | ".join(link_anchors)
    summary = esc(record.tailored_summary or "")
    categories = normalize_skill_categories(
        record.skill_categories or None,
        fallback_flat_skills=record.highlighted_skills or [],
        max_total_skills=80,
    )
    if categories:
        skills_html = "".join(
            f'<p class="skill-row"><strong>{esc(cat["category"])}:</strong> {esc(", ".join(cat["items"]))}</p>'
            for cat in categories
        )
    elif record.highlighted_skills:
        skills_html = f'<p>{esc(", ".join(record.highlighted_skills or []))}</p>'
    else:
        skills_html = ""

    exp_blocks: List[str] = []
    for exp in record.tailored_experience or []:
        if not isinstance(exp, dict):
            continue
        role = esc(str(exp.get("role") or "Experience"))
        company = esc(str(exp.get("company") or "").strip())
        period = esc(str(exp.get("period") or "").strip())
        bullets_html = "".join(
            f"<li>{esc(str(b))}</li>" for b in (exp.get("bullets") or []) if str(b).strip()
        )
        sub_parts: List[str] = []
        if company:
            sub_parts.append(f"<strong>{company}</strong>")
        if period:
            sub_parts.append(f'<span class="period">{period}</span>')
        subline = f'<div class="subline">{" | ".join(sub_parts)}</div>' if sub_parts else ""
        exp_blocks.append(
            f'<div class="role-block"><h3>{role}</h3>{subline}'
            f"<ul>{bullets_html}</ul></div>"
        )

    raw_projects = list((profile.resume_sections or {}).get("projects") or []) if profile else []
    project_blocks: List[str] = []
    for proj in raw_projects:
        if not isinstance(proj, dict):
            continue
        p_name = esc(str(proj.get("name") or proj.get("title") or "").strip())
        if not p_name:
            continue
        p_url = str(proj.get("url") or proj.get("link") or "").strip()
        url_html = (
            f' <span class="period">| <a href="{esc(p_url)}" target="_blank" rel="noopener noreferrer">{esc(format_ats_link_text(p_url))}</a></span>'
            if p_url
            else ""
        )
        desc = esc(str(proj.get("description") or "").strip())
        desc_html = f"<p>{desc}</p>" if desc else ""
        p_bullets = "".join(
            f"<li>{esc(str(b))}</li>" for b in (proj.get("bullets") or []) if str(b).strip()
        )
        project_blocks.append(
            f'<div class="role-block"><h3>{p_name}{url_html}</h3>{desc_html}'
            f'{"<ul>" + p_bullets + "</ul>" if p_bullets else ""}</div>'
        )

    logger.info("[ResumeBuilder] state=exported_html resume_id=%s", record.id)
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>{full_name} - Tailored Resume</title>
<style>
  @page {{ size: letter; margin: 0.5in 0.6in; }}
  * {{ box-sizing: border-box; }}
  body {{ font-family: Arial, Helvetica, "Liberation Sans", sans-serif; color: #1c1917; margin: 0 auto; max-width: 8.5in; padding: 24px 32px; line-height: 1.4; font-size: 10.5pt; }}
  .toolbar {{ display: flex; justify-content: flex-end; gap: 8px; margin-bottom: 16px; }}
  .print-btn {{ background: #0f5c6e; color: #fff; border: none; border-radius: 6px; padding: 8px 14px; font-weight: 600; cursor: pointer; font-size: 12px; }}
  header {{ padding-bottom: 8px; margin-bottom: 12px; }}
  h1 {{ margin: 0 0 4px 0; font-size: 20pt; letter-spacing: normal; color: #0f5c6e; }}
  .contact {{ font-size: 9.5pt; color: #1c1917; }}
  .contact-links {{ font-size: 9.5pt; color: #1c1917; margin-top: 2px; }}
  .contact a, .contact-links a {{ color: #1c1917; text-decoration: none; }}
  .contact a:hover, .contact-links a:hover {{ text-decoration: underline; }}
  h2 {{ font-size: 11.5pt; font-weight: 700; color: #0f5c6e; padding-bottom: 2px; margin: 14px 0 6px 0; }}
  .role-block {{ margin-bottom: 10px; page-break-inside: avoid; }}
  h3 {{ margin: 0; font-size: 10.5pt; font-weight: 700; color: #0f5c6e; }}
  .subline {{ font-size: 9.5pt; color: #44403c; margin-top: 1px; }}
  .period {{ font-size: 9.5pt; color: #57534e; font-style: italic; white-space: nowrap; }}
  ul {{ margin: 4px 0 0 0; padding-left: 18px; }}
  li {{ margin-bottom: 3px; }}
  p {{ margin: 0 0 6px 0; }}
  @media print {{ .toolbar {{ display: none; }} body {{ padding: 0; max-width: none; }} }}
</style>
</head>
<body>
  <div class="toolbar">
    <button class="print-btn" onclick="window.print()">Print / Save as PDF</button>
  </div>
  <header>
    <h1>{full_name}</h1>
    {('<div class="contact">' + contact_html + '</div>') if contact_html else ""}
    {('<div class="contact-links">' + links_html + '</div>') if links_html else ""}
  </header>
  {"<section><h2>Professional Summary</h2><p>" + summary + "</p></section>" if summary else ""}
  {"<section><h2>Core Skills</h2>" + skills_html + "</section>" if skills_html else ""}
  {"<section><h2>Professional Experience</h2>" + "".join(exp_blocks) + "</section>" if exp_blocks else ""}
  {"<section><h2>Selected Projects</h2>" + "".join(project_blocks) + "</section>" if project_blocks else ""}
</body>
</html>"""
