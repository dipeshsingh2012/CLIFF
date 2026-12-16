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
    """Computes a deterministic 0-100 ATS keyword match score and keyword breakdown."""
    corpus = _collect_resume_corpus(tailored_summary, tailored_experience, highlighted_skills)
    hard = [s.strip() for s in (target_hard_skills or []) if str(s).strip()]
    soft = [s.strip() for s in (target_soft_skills or []) if str(s).strip()]

    # Deduplicate preserving order (hard skills weighted 2x vs soft skills 1x)
    seen: set[str] = set()
    weighted_terms: List[Tuple[str, int]] = []
    for skill in hard:
        key = skill.lower()
        if key not in seen:
            seen.add(key)
            weighted_terms.append((skill, 2))
    for skill in soft:
        key = skill.lower()
        if key not in seen:
            seen.add(key)
            weighted_terms.append((skill, 1))

    if not weighted_terms:
        score = min(MAX_SCORE, max(MIN_SCORE, 60 + min(30, len(highlighted_skills or []) * 3)))
        return {"score": score, "matched_keywords": list(highlighted_skills or [])[:12], "missing_keywords": []}

    matched: List[str] = []
    missing: List[str] = []
    earned = 0
    total = 0
    for term, weight in weighted_terms:
        total += weight
        if _keyword_present(corpus, term):
            matched.append(term)
            earned += weight
        else:
            missing.append(term)

    raw_score = round((earned / total) * 100) if total else 0
    clamped = max(MIN_SCORE, min(MAX_SCORE, int(raw_score)))
    return {"score": clamped, "matched_keywords": matched, "missing_keywords": missing}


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
) -> Dict[str, Any]:
    """Serializes a TailoredResume SQLModel row into an API-ready dictionary."""
    categories = normalize_skill_categories(
        record.skill_categories or None,
        fallback_flat_skills=record.highlighted_skills or [],
    )
    flat_skills = flatten_skill_categories(categories) if categories else list(record.highlighted_skills or [])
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
        "match_strategy_notes": record.match_strategy_notes,
        "baseline_match_score": record.baseline_match_score,
        "tailored_match_score": record.tailored_match_score,
        "matched_keywords": record.matched_keywords or [],
        "missing_keywords": record.missing_keywords or [],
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
    )
    skills = flatten_skill_categories(categories)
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
        normalized_cats = normalize_skill_categories(skill_categories)
        record.skill_categories = normalized_cats
        record.highlighted_skills = flatten_skill_categories(normalized_cats)
    elif highlighted_skills is not None:
        normalized_cats = normalize_skill_categories(None, fallback_flat_skills=highlighted_skills)
        record.skill_categories = normalized_cats
        record.highlighted_skills = flatten_skill_categories(normalized_cats)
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
                bp = doc.add_paragraph()
                bp.paragraph_format.left_indent = Inches(0.24)
                bp.paragraph_format.first_line_indent = Inches(-0.14)
                bp.paragraph_format.space_after = Pt(2)
                m_run = bp.add_run("• ")
                m_run.bold = True
                m_run.font.size = Pt(9.5)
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
</body>
</html>"""
