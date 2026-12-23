"""CLIFF Cover Letter Persistence Service.

Handles per-job CoverLetter upsert, retrieval, inline updates, and serialization.
"""

from datetime import datetime, timezone
import html
import io
import logging
from typing import Any, Dict, List, Optional

from docx import Document
from docx.shared import Inches, Pt, RGBColor
from sqlmodel import Session, select

from models import CoverLetter, UserProfile
from resume_builder import (
    collect_profile_links,
    format_ats_link_text,
    sanitize_export_filename,
)

logger = logging.getLogger("cliff.cover_letter")


def serialize_cover_letter(record: CoverLetter) -> Dict[str, Any]:
    """Serializes a CoverLetter SQLModel row into an API-ready dictionary."""
    return {
        "id": record.id,
        "job_id": record.job_id,
        "job_title": record.job_title or "",
        "company": record.company or "",
        "tone": record.tone or "Confident & Professional",
        "subject_line": record.subject_line or "",
        "cover_letter": record.cover_letter or "",
        "recruiter_dm": record.recruiter_dm or "",
        "key_hooks": list(record.key_hooks or []),
        "version": record.version,
        "created_at": record.created_at.isoformat() if record.created_at else None,
        "updated_at": record.updated_at.isoformat() if record.updated_at else None,
    }


def get_cover_letter_for_job(session: Session, job_id: int) -> Optional[CoverLetter]:
    """Fetches the persisted CoverLetter row for a job, or None if not found."""
    record = session.exec(select(CoverLetter).where(CoverLetter.job_id == job_id)).first()
    if not record:
        logger.info("[CoverLetter] state=not_found job_id=%s", job_id)
    return record


def upsert_cover_letter(
    session: Session,
    job_id: int,
    job_title: str,
    company: str,
    tone: str,
    generated: Dict[str, Any],
) -> CoverLetter:
    """Creates or updates the persisted CoverLetter for a job, incrementing version on update."""
    now = datetime.now(timezone.utc)
    existing = session.exec(select(CoverLetter).where(CoverLetter.job_id == job_id)).first()
    hooks = [str(h).strip() for h in (generated.get("key_hooks") or []) if str(h).strip()]

    if existing:
        existing.job_title = job_title or existing.job_title
        existing.company = company or existing.company
        existing.tone = tone or existing.tone
        existing.subject_line = str(generated.get("subject_line") or "")
        existing.cover_letter = str(generated.get("cover_letter") or "")
        existing.recruiter_dm = str(generated.get("recruiter_dm") or "")
        existing.key_hooks = hooks
        existing.version = (existing.version or 1) + 1
        existing.updated_at = now
        session.add(existing)
        session.commit()
        session.refresh(existing)
        logger.info(
            "[CoverLetter] state=updated job_id=%s cover_letter_id=%s version=%s tone=%s",
            job_id,
            existing.id,
            existing.version,
            existing.tone,
        )
        return existing

    record = CoverLetter(
        job_id=job_id,
        job_title=job_title or "",
        company=company or "",
        tone=tone or "Confident & Professional",
        subject_line=str(generated.get("subject_line") or ""),
        cover_letter=str(generated.get("cover_letter") or ""),
        recruiter_dm=str(generated.get("recruiter_dm") or ""),
        key_hooks=hooks,
        version=1,
        created_at=now,
        updated_at=now,
    )
    session.add(record)
    session.commit()
    session.refresh(record)
    logger.info(
        "[CoverLetter] state=created job_id=%s cover_letter_id=%s version=%s tone=%s",
        job_id,
        record.id,
        record.version,
        record.tone,
    )
    return record


def update_cover_letter_content(
    session: Session,
    record: CoverLetter,
    subject_line: Optional[str] = None,
    cover_letter: Optional[str] = None,
    recruiter_dm: Optional[str] = None,
    key_hooks: Optional[List[str]] = None,
    tone: Optional[str] = None,
) -> CoverLetter:
    """Applies partial inline edits to a persisted CoverLetter record."""
    if subject_line is not None:
        record.subject_line = subject_line
    if cover_letter is not None:
        record.cover_letter = cover_letter
    if recruiter_dm is not None:
        record.recruiter_dm = recruiter_dm
    if key_hooks is not None:
        record.key_hooks = [str(h).strip() for h in key_hooks if str(h).strip()]
    if tone is not None:
        record.tone = tone

    record.version = (record.version or 1) + 1
    record.updated_at = datetime.now(timezone.utc)
    session.add(record)
    session.commit()
    session.refresh(record)
    logger.info(
        "[CoverLetter] state=edited job_id=%s cover_letter_id=%s version=%s",
        record.job_id,
        record.id,
        record.version,
    )
    return record


def cover_letter_export_filename(full_name: str, company: str, ext: str) -> str:
    """Builds a safe CoverLetter_<Name>_<Company>.<ext> export filename."""
    base = sanitize_export_filename(full_name or "Candidate", company or "Company", ext)
    return base.replace("Resume_", "CoverLetter_", 1) if base.startswith("Resume_") else f"CoverLetter_{base}"


def build_cover_letter_docx(profile: Optional[UserProfile], record: CoverLetter) -> bytes:
    """Generates an ATS-safe single-column DOCX cover letter matching the resume styling."""
    doc = Document()
    for section in doc.sections:
        section.top_margin = Inches(0.75)
        section.bottom_margin = Inches(0.75)
        section.left_margin = Inches(0.8)
        section.right_margin = Inches(0.8)

    accent_rgb = RGBColor(0x0F, 0x5C, 0x6E)
    full_name = (profile.full_name if profile else "Candidate").strip() or "Candidate"

    name_p = doc.add_paragraph()
    name_p.paragraph_format.space_after = Pt(2)
    name_run = name_p.add_run(full_name)
    name_run.bold = True
    name_run.font.size = Pt(18)
    name_run.font.color.rgb = accent_rgb

    contact_parts = [
        str(x).strip()
        for x in (
            profile.location if profile else "",
            profile.email if profile else "",
            profile.phone if profile else "",
        )
        if str(x or "").strip()
    ]
    link_parts = [format_ats_link_text(l["url"]) for l in collect_profile_links(profile)]
    if contact_parts:
        cp = doc.add_paragraph(" | ".join(contact_parts))
        cp.paragraph_format.space_after = Pt(2)
        for run in cp.runs:
            run.font.size = Pt(9.5)
    if link_parts:
        lp = doc.add_paragraph(" | ".join(link_parts))
        lp.paragraph_format.space_after = Pt(10)
        for run in lp.runs:
            run.font.size = Pt(9.5)

    if record.subject_line:
        sp = doc.add_paragraph()
        sp.paragraph_format.space_before = Pt(6)
        sp.paragraph_format.space_after = Pt(10)
        s_run = sp.add_run(record.subject_line.strip())
        s_run.bold = True
        s_run.font.size = Pt(11)
        s_run.font.color.rgb = accent_rgb

    paragraphs = [p.strip() for p in (record.cover_letter or "").split("\n\n") if p.strip()]
    for para in paragraphs:
        bp = doc.add_paragraph(para)
        bp.paragraph_format.space_after = Pt(8)
        for run in bp.runs:
            run.font.size = Pt(10.5)

    buffer = io.BytesIO()
    doc.save(buffer)
    logger.info("[CoverLetter] state=exported_docx job_id=%s bytes=%s", record.job_id, buffer.tell())
    return buffer.getvalue()


def build_cover_letter_print_html(profile: Optional[UserProfile], record: CoverLetter) -> str:
    """Generates an HTML-escaped print template for Save-as-PDF matching the resume exporter."""
    esc = html.escape
    full_name = esc(profile.full_name if profile else "Candidate")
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
    subject_html = f'<div class="subject">{esc(record.subject_line)}</div>' if record.subject_line else ""
    body_paragraphs = "".join(
        f'<p>{esc(p).replace(chr(10), "<br/>")}</p>'
        for p in (record.cover_letter or "").split("\n\n")
        if p.strip()
    )

    logger.info("[CoverLetter] state=exported_html job_id=%s", record.job_id)
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>{full_name} - Cover Letter ({esc(record.company or "Application")})</title>
<style>
  @page {{ size: letter; margin: 0.75in 0.8in; }}
  * {{ box-sizing: border-box; }}
  body {{ font-family: Arial, Helvetica, "Liberation Sans", sans-serif; color: #1c1917; margin: 0 auto; max-width: 8.5in; padding: 24px 32px; line-height: 1.55; font-size: 10.5pt; }}
  .toolbar {{ display: flex; justify-content: flex-end; gap: 8px; margin-bottom: 16px; }}
  .print-btn {{ background: #0f5c6e; color: #fff; border: none; border-radius: 6px; padding: 8px 14px; font-weight: 600; cursor: pointer; font-size: 12px; }}
  header {{ padding-bottom: 10px; margin-bottom: 16px; border-bottom: 1px solid #d6d3d1; }}
  h1 {{ margin: 0 0 4px 0; font-size: 20pt; color: #0f5c6e; }}
  .contact, .contact-links {{ font-size: 9.5pt; color: #1c1917; margin-top: 2px; }}
  .contact a, .contact-links a {{ color: #1c1917; text-decoration: none; }}
  .subject {{ font-size: 11pt; font-weight: 700; color: #0f5c6e; margin-bottom: 14px; }}
  p {{ margin: 0 0 11px 0; }}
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
  {subject_html}
  <main>{body_paragraphs}</main>
</body>
</html>"""
