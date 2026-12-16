"""CLIFF Master Resume Domain Service.

Handles bootstrapping structured master resume sections from existing plain text,
deduplicating skills, synthesizing canonical ATS plain text, computing deterministic
resume health checks, and exporting ATS-safe DOCX / Print-HTML documents.
"""

import html
import io
import logging
import re
from typing import Any, Dict, List, Optional

from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.opc.constants import RELATIONSHIP_TYPE
from docx.shared import Inches, Pt, RGBColor

from models import UserProfile
from resume_builder import (
    _build_contact_line,
    format_ats_link_text,
    normalize_href,
    sanitize_export_filename,
)
from resume_normalizer import (
    canonicalize_and_dedupe_skills,
    flatten_skill_categories,
    lint_resume,
    normalize_experience_item,
    normalize_resume_date,
    normalize_skill_categories,
)

logger = logging.getLogger("cliff.master_resume")

DEFAULT_ACCENT_HEX = "0F5C6E"


def _normalize_hex_color(raw: Optional[str], fallback: str = DEFAULT_ACCENT_HEX) -> str:
    """Validates a 6-digit hex color string (without '#') and falls back to executive teal."""
    cleaned = str(raw or "").strip().lstrip("#").upper()
    return cleaned if re.fullmatch(r"[0-9A-F]{6}", cleaned) else fallback


def _hex_to_rgb(hex_color: str) -> RGBColor:
    """Converts a 6-digit hex string to a python-docx RGBColor."""
    h = _normalize_hex_color(hex_color)
    return RGBColor(int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))

ACTION_VERBS = {
    "architected", "built", "created", "delivered", "designed", "developed",
    "drove", "engineered", "established", "implemented", "improved", "increased",
    "launched", "led", "mentored", "migrated", "optimized", "reduced",
    "scaled", "shipped", "spearheaded", "streamlined",
}


def deduplicate_skills(skills: List[str]) -> List[str]:
    """Canonicalizes aliases and deduplicates skills case-insensitively while preserving order."""
    return canonicalize_and_dedupe_skills(skills or [])


def _extract_section_lines(raw_text: str, heading: str) -> List[str]:
    """Extracts lines under a plain-text section heading until the next ALL-CAPS heading."""
    if not raw_text:
        return []
    lines = raw_text.splitlines()
    captured: List[str] = []
    active = False
    target = heading.upper()
    stop_headings = {"SUMMARY", "PROFESSIONAL SUMMARY", "CORE SKILLS", "SKILLS", "EXPERIENCE", "WORK EXPERIENCE", "PROJECTS", "EDUCATION", "CERTIFICATIONS"}
    for line in lines:
        stripped = line.strip()
        upper = stripped.upper().rstrip(":")
        if upper == target:
            active = True
            continue
        if active:
            if upper in stop_headings and upper != target:
                break
            if stripped:
                captured.append(stripped)
    return captured


def _bootstrap_sections_from_text(master_resume_text: str) -> Dict[str, Any]:
    """Deterministically extracts initial summary and education from raw master resume text."""
    summary_lines = _extract_section_lines(master_resume_text, "SUMMARY") or _extract_section_lines(
        master_resume_text, "PROFESSIONAL SUMMARY"
    )
    summary = " ".join(summary_lines).strip()

    edu_lines = _extract_section_lines(master_resume_text, "EDUCATION")
    education: List[Dict[str, Any]] = []
    for line in edu_lines[:4]:
        parts = [p.strip() for p in line.split("|")]
        degree = parts[0] if len(parts) > 0 else line
        school = parts[1] if len(parts) > 1 else ""
        dates = parts[2] if len(parts) > 2 else ""
        start_date, end_date = "", ""
        if "-" in dates or "–" in dates:
            date_parts = re.split(r"[-–]", dates, maxsplit=1)
            start_date = date_parts[0].strip()
            end_date = date_parts[1].strip() if len(date_parts) > 1 else ""
        else:
            end_date = dates
        education.append({
            "school": school,
            "degree": degree,
            "field": "",
            "start_date": start_date,
            "end_date": end_date,
            "location": "",
            "gpa": "",
        })

    return {
        "summary": summary,
        "education": education,
        "projects": [],
        "certifications": [],
    }


def _is_safe_href(url: str) -> bool:
    """Allows only http://, https://, or mailto: URIs for export hyperlinks."""
    return bool(re.match(r"^(https?://|mailto:)", str(url or "").strip(), flags=re.IGNORECASE))


def _default_links_from_profile(profile: UserProfile) -> List[Dict[str, str]]:
    """Derives clean labeled SocialLink items from legacy UserProfile URL columns."""
    links: List[Dict[str, str]] = []
    for label, url in (
        ("LinkedIn", profile.linkedin_url),
        ("GitHub", profile.github_url),
        ("Portfolio", profile.portfolio_url),
    ):
        normalized = normalize_href(url or "")
        if normalized:
            links.append({"label": label, "url": normalized})
    return links


def resolve_resume_sections(profile: UserProfile) -> Dict[str, Any]:
    """Returns normalized resume_sections, bootstrapping from master_resume_text if empty."""
    stored = profile.resume_sections if isinstance(profile.resume_sections, dict) else {}
    has_content = any(
        bool(stored.get(k))
        for k in ("summary", "headline", "links", "education", "projects", "certifications", "skill_categories")
    )
    base = stored if has_content else _bootstrap_sections_from_text(profile.master_resume_text or "")
    raw_cats = base.get("skill_categories") or None
    cat_cap = max(5, len(raw_cats)) if isinstance(raw_cats, list) else 5
    skill_categories = normalize_skill_categories(
        raw_cats,
        fallback_flat_skills=list(profile.skills or []),
        max_categories=cat_cap,
    )
    raw_links = base.get("links") if isinstance(base.get("links"), list) else []
    links: List[Dict[str, str]] = []
    for item in raw_links:
        if not isinstance(item, dict):
            continue
        normalized = normalize_href(item.get("url") or "")
        if normalized:
            links.append({"label": str(item.get("label") or "Link").strip(), "url": normalized})
    if not links:
        links = _default_links_from_profile(profile)
    return {
        "headline": str(base.get("headline") or "").strip(),
        "accent_color": f"#{_normalize_hex_color(base.get('accent_color'))}",
        "links": links,
        "summary": str(base.get("summary") or "").strip(),
        "skill_categories": skill_categories,
        "education": list(base.get("education") or []),
        "projects": list(base.get("projects") or []),
        "certifications": list(base.get("certifications") or []),
        "languages": list(base.get("languages") or []),
    }


def format_period(start_date: str = "", end_date: str = "", fallback: str = "") -> str:
    """Formats start/end dates into a clean standardized `MMM YYYY` ATS period label."""
    s = normalize_resume_date(str(start_date or "").strip())
    e = normalize_resume_date(str(end_date or "").strip())
    if s and e:
        return f"{s} – {e}"
    return s or e or str(fallback or "").strip()


def synthesize_master_resume_text(
    profile: UserProfile,
    sections: Dict[str, Any],
) -> str:
    """Synthesizes clean canonical ATS plain-text master resume from structured fields."""
    lines: List[str] = [str(profile.full_name or "Candidate").upper()]
    if sections.get("headline"):
        lines.append(str(sections["headline"]).strip())
    contact = _build_contact_line(profile)
    if contact:
        lines.append(contact)

    summary = str(sections.get("summary") or "").strip()
    if summary:
        lines.extend(["", "SUMMARY", summary])

    skill_categories = sections.get("skill_categories") or []
    if skill_categories:
        lines.extend(["", "CORE SKILLS"])
        for cat in skill_categories:
            lines.append(f"- {cat['category']}: {', '.join(cat['items'])}")
    elif profile.skills:
        lines.extend(["", "CORE SKILLS", ", ".join(profile.skills)])

    if profile.experience_blocks:
        lines.extend(["", "EXPERIENCE"])
        for exp in profile.experience_blocks:
            if not isinstance(exp, dict):
                continue
            role = str(exp.get("role") or exp.get("title") or "Role").strip()
            company = str(exp.get("company") or "").strip()
            period = format_period(exp.get("start_date", ""), exp.get("end_date", ""), exp.get("period", ""))
            header_parts = [p for p in (role, company, period) if p]
            lines.append(" | ".join(header_parts))
            for b in exp.get("bullets") or []:
                bt = str(b or "").strip()
                if bt:
                    lines.append(f"- {bt}")
            lines.append("")

    projects = sections.get("projects") or []
    if projects:
        lines.extend(["PROJECTS"])
        for proj in projects:
            if not isinstance(proj, dict):
                continue
            header_parts = [
                str(proj.get("name") or "Project").strip(),
                str(proj.get("role") or "").strip(),
                str(proj.get("period") or "").strip(),
            ]
            lines.append(" | ".join(p for p in header_parts if p))
            for b in proj.get("bullets") or []:
                bt = str(b or "").strip()
                if bt:
                    lines.append(f"- {bt}")
            lines.append("")

    education = sections.get("education") or []
    if education:
        lines.extend(["EDUCATION"])
        for edu in education:
            if not isinstance(edu, dict):
                continue
            period = format_period(edu.get("start_date", ""), edu.get("end_date", ""))
            deg = " ".join(p for p in (str(edu.get("degree") or "").strip(), str(edu.get("field") or "").strip()) if p)
            parts = [p for p in (deg, str(edu.get("school") or "").strip(), period) if p]
            if parts:
                lines.append(" | ".join(parts))

    certs = sections.get("certifications") or []
    if certs:
        lines.extend(["", "CERTIFICATIONS"])
        for cert in certs:
            if not isinstance(cert, dict):
                continue
            parts = [str(cert.get(k) or "").strip() for k in ("name", "issuer", "year")]
            joined = " | ".join(p for p in parts if p)
            if joined:
                lines.append(f"- {joined}")

    languages = [str(l).strip() for l in (sections.get("languages") or []) if str(l).strip()]
    if languages:
        lines.extend(["", "LANGUAGES", " • ".join(languages)])

    return "\n".join(lines).strip()


def compute_master_resume_health(
    profile: UserProfile,
    sections: Dict[str, Any],
) -> Dict[str, Any]:
    """Computes deterministic ATS readiness & resume completeness metrics."""
    bullets: List[str] = []
    for exp in profile.experience_blocks or []:
        if isinstance(exp, dict):
            bullets.extend(str(b).strip() for b in (exp.get("bullets") or []) if str(b).strip())
    for proj in sections.get("projects") or []:
        if isinstance(proj, dict):
            bullets.extend(str(b).strip() for b in (proj.get("bullets") or []) if str(b).strip())

    quantified = sum(1 for b in bullets if re.search(r"\d+%|\$\d|\d+\+|\d+[xX]|\b\d{2,}\b", b))
    strong_verbs = sum(1 for b in bullets if b.split() and b.split()[0].lower().rstrip(".,:") in ACTION_VERBS)

    plain = synthesize_master_resume_text(profile, sections)
    word_count = len(plain.split())
    estimated_pages = max(1, round(word_count / 480)) if word_count else 1

    checks = [
        {"id": "contact", "label": "Contact header complete", "passed": bool(profile.full_name and profile.email)},
        {"id": "summary", "label": "Professional summary (80+ chars)", "passed": len(sections.get("summary") or "") >= 80},
        {"id": "experience", "label": "At least 1 experience role", "passed": len(profile.experience_blocks or []) >= 1},
        {"id": "bullets", "label": "Quantified impact bullets", "passed": quantified >= 2},
        {"id": "skills", "label": "Core skills matrix (5+ skills)", "passed": len(profile.skills or []) >= 5},
        {"id": "education", "label": "Education or certifications listed", "passed": bool(sections.get("education") or sections.get("certifications"))},
    ]
    score = round((sum(1 for c in checks if c["passed"]) / len(checks)) * 100)
    return {
        "score": score,
        "word_count": word_count,
        "estimated_pages": estimated_pages,
        "bullet_count": len(bullets),
        "quantified_bullets": quantified,
        "strong_verb_bullets": strong_verbs,
        "checks": checks,
    }


def _normalize_experience_block(exp: Dict[str, Any]) -> Dict[str, Any]:
    """Normalizes an experience block with standardized MMM YYYY dates, is_current, and bullet_items."""
    return normalize_experience_item(exp, enforce_budget=False)


def serialize_master_resume(profile: UserProfile) -> Dict[str, Any]:
    """Serializes UserProfile into the Master Resume Builder API payload."""
    sections = resolve_resume_sections(profile)
    normalized_exp = [
        _normalize_experience_block(e)
        for e in (profile.experience_blocks or [])
        if isinstance(e, dict)
    ]
    categories = sections.get("skill_categories") or []
    flat_skills = list(profile.skills or []) or flatten_skill_categories(categories)
    warnings = lint_resume(
        normalized_exp,
        education=sections["education"],
        skill_categories=categories,
        summary=sections["summary"],
    )
    return {
        "full_name": profile.full_name or "",
        "email": profile.email or "",
        "phone": profile.phone or "",
        "location": profile.location or "",
        "linkedin_url": profile.linkedin_url or "",
        "github_url": profile.github_url or "",
        "portfolio_url": profile.portfolio_url or "",
        "headline": sections["headline"],
        "accent_color": sections["accent_color"],
        "links": sections["links"],
        "summary": sections["summary"],
        "skills": flat_skills,
        "skill_categories": categories,
        "experience_blocks": normalized_exp,
        "projects": sections["projects"],
        "education": sections["education"],
        "certifications": sections["certifications"],
        "languages": sections["languages"],
        "has_base_snapshot": bool(profile.base_snapshot),
        "master_resume_text": profile.master_resume_text or "",
        "health": compute_master_resume_health(profile, sections),
        "lint_warnings": warnings,
    }


def _add_docx_hyperlink(paragraph, label: str, url: str) -> None:
    """Appends a real clickable OOXML w:hyperlink run with ATS-visible link text."""
    safe_url = normalize_href(url)
    if not safe_url:
        run = paragraph.add_run(label)
        run.font.size = Pt(9.5)
        return
    r_id = paragraph.part.relate_to(safe_url, RELATIONSHIP_TYPE.HYPERLINK, is_external=True)
    hyperlink = OxmlElement("w:hyperlink")
    hyperlink.set(qn("r:id"), r_id)
    new_run = OxmlElement("w:r")
    r_pr = OxmlElement("w:rPr")
    r_fonts = OxmlElement("w:rFonts")
    r_fonts.set(qn("w:ascii"), "Calibri")
    r_fonts.set(qn("w:hAnsi"), "Calibri")
    r_pr.append(r_fonts)
    color = OxmlElement("w:color")
    color.set(qn("w:val"), "1C1917")
    r_pr.append(color)
    sz = OxmlElement("w:sz")
    sz.set(qn("w:val"), "19")
    r_pr.append(sz)
    new_run.append(r_pr)
    text_el = OxmlElement("w:t")
    text_el.text = label
    new_run.append(text_el)
    hyperlink.append(new_run)
    paragraph._p.append(hyperlink)


def _add_docx_heading(doc: Document, title: str, accent_rgb: RGBColor) -> None:
    """Adds a styled Title Case ATS section heading to a python-docx document."""
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(10)
    p.paragraph_format.space_after = Pt(3)
    run = p.add_run(title)
    run.bold = True
    run.font.size = Pt(11.5)
    run.font.color.rgb = accent_rgb


def _add_docx_bullet(doc: Document, text: str) -> None:
    """Adds a bulleted paragraph with an explicit visible '•' marker and clean hanging indent."""
    bp = doc.add_paragraph()
    bp.paragraph_format.left_indent = Inches(0.24)
    bp.paragraph_format.first_line_indent = Inches(-0.14)
    bp.paragraph_format.space_after = Pt(2)
    marker = bp.add_run("• ")
    marker.bold = True
    marker.font.size = Pt(9.5)
    body = bp.add_run(str(text).strip().lstrip("•-* "))
    body.font.size = Pt(9.5)


def build_master_resume_docx(profile: UserProfile) -> bytes:
    """Generates an ATS-safe single-column DOCX from the candidate's Master Resume."""
    sections = resolve_resume_sections(profile)
    accent_hex = _normalize_hex_color(sections.get("accent_color"))
    accent_rgb = _hex_to_rgb(accent_hex)
    charcoal_rgb = RGBColor(0x1C, 0x19, 0x17)

    doc = Document()
    normal_style = doc.styles["Normal"]
    normal_style.font.name = "Calibri"
    normal_style.font.size = Pt(10)
    normal_style.font.color.rgb = charcoal_rgb

    for sec in doc.sections:
        sec.top_margin = Inches(0.55)
        sec.bottom_margin = Inches(0.55)
        sec.left_margin = Inches(0.65)
        sec.right_margin = Inches(0.65)

    name_p = doc.add_paragraph()
    name_p.paragraph_format.space_after = Pt(2)
    name_run = name_p.add_run(profile.full_name or "Candidate Resume")
    name_run.bold = True
    name_run.font.size = Pt(18)
    name_run.font.color.rgb = accent_rgb

    if sections.get("headline"):
        hp = doc.add_paragraph()
        hp.paragraph_format.space_after = Pt(3)
        h_run = hp.add_run(sections["headline"])
        h_run.bold = True
        h_run.font.size = Pt(10.5)
        h_run.font.color.rgb = charcoal_rgb

    contact_parts = [
        str(x).strip()
        for x in (profile.location, profile.email, profile.phone)
        if str(x or "").strip()
    ]
    links = [
        {"label": l.get("label", "Link"), "url": normalize_href(l.get("url", ""))}
        for l in (sections.get("links") or [])
        if normalize_href(l.get("url", ""))
    ]
    if contact_parts:
        cp = doc.add_paragraph()
        cp.paragraph_format.space_after = Pt(2 if links else 8)
        for idx, item in enumerate(contact_parts):
            if idx > 0:
                sep = cp.add_run(" | ")
                sep.font.size = Pt(9.5)
                sep.font.color.rgb = RGBColor(0x57, 0x53, 0x4E)
            r = cp.add_run(item)
            r.font.size = Pt(9.5)
            r.font.color.rgb = charcoal_rgb
    if links:
        lp = doc.add_paragraph()
        lp.paragraph_format.space_after = Pt(8)
        for idx, link in enumerate(links):
            if idx > 0:
                sep = lp.add_run(" | ")
                sep.font.size = Pt(9.5)
                sep.font.color.rgb = RGBColor(0x57, 0x53, 0x4E)
            display_text = format_ats_link_text(link["url"]) or link["label"]
            _add_docx_hyperlink(lp, display_text, link["url"])

    if sections["summary"]:
        _add_docx_heading(doc, "Professional Summary", accent_rgb)
        sp = doc.add_paragraph(sections["summary"])
        sp.paragraph_format.space_after = Pt(4)
        for run in sp.runs:
            run.font.size = Pt(10)

    skill_categories = sections.get("skill_categories") or []
    if skill_categories:
        _add_docx_heading(doc, "Core Skills", accent_rgb)
        for cat in skill_categories:
            sk = doc.add_paragraph()
            sk.paragraph_format.space_after = Pt(2)
            cat_run = sk.add_run(f"{cat['category']}: ")
            cat_run.bold = True
            cat_run.font.size = Pt(9.5)
            items_run = sk.add_run(", ".join(cat["items"]))
            items_run.font.size = Pt(9.5)
    elif profile.skills:
        _add_docx_heading(doc, "Core Skills", accent_rgb)
        sk = doc.add_paragraph(", ".join(profile.skills))
        sk.paragraph_format.space_after = Pt(4)
        for run in sk.runs:
            run.font.size = Pt(10)

    if profile.experience_blocks:
        _add_docx_heading(doc, "Professional Experience", accent_rgb)
        for exp in profile.experience_blocks:
            if not isinstance(exp, dict):
                continue
            title = str(exp.get("role") or exp.get("title") or "Role").strip()
            company = str(exp.get("company") or "").strip()
            period = format_period(exp.get("start_date", ""), exp.get("end_date", ""), exp.get("period", ""))

            # Line 1: Bold Role Title in accent color
            rp = doc.add_paragraph()
            rp.paragraph_format.space_before = Pt(5)
            rp.paragraph_format.space_after = Pt(1)
            rr = rp.add_run(title)
            rr.bold = True
            rr.font.size = Pt(10.5)
            rr.font.color.rgb = accent_rgb

            # Line 2: Bold Company | Italic Date Range
            if company or period:
                cp2 = doc.add_paragraph()
                cp2.paragraph_format.space_before = Pt(0)
                cp2.paragraph_format.space_after = Pt(2)
                if company:
                    cr = cp2.add_run(company)
                    cr.bold = True
                    cr.font.size = Pt(9.5)
                if company and period:
                    sr = cp2.add_run(" | ")
                    sr.font.size = Pt(9.5)
                    sr.font.color.rgb = RGBColor(0x57, 0x53, 0x4E)
                if period:
                    pr = cp2.add_run(period)
                    pr.italic = True
                    pr.font.size = Pt(9.5)
                    pr.font.color.rgb = RGBColor(0x57, 0x53, 0x4E)

            for b in exp.get("bullets") or []:
                if str(b or "").strip():
                    _add_docx_bullet(doc, str(b))

    if sections["projects"]:
        _add_docx_heading(doc, "Projects", accent_rgb)
        for proj in sections["projects"]:
            if not isinstance(proj, dict):
                continue
            pp = doc.add_paragraph()
            pp.paragraph_format.space_before = Pt(4)
            pp.paragraph_format.space_after = Pt(2)
            pr = pp.add_run(str(proj.get("name") or "Project"))
            pr.bold = True
            pr.font.size = Pt(10)
            pr.font.color.rgb = accent_rgb
            for b in proj.get("bullets") or []:
                if str(b or "").strip():
                    _add_docx_bullet(doc, str(b))

    if sections["education"]:
        _add_docx_heading(doc, "Education", accent_rgb)
        for edu in sections["education"]:
            if not isinstance(edu, dict):
                continue
            period = format_period(edu.get("start_date", ""), edu.get("end_date", ""))
            parts = [p for p in (str(edu.get("degree") or "").strip(), str(edu.get("field") or "").strip(), str(edu.get("school") or "").strip(), period) if p]
            if parts:
                ep = doc.add_paragraph(" | ".join(parts))
                ep.paragraph_format.space_after = Pt(2)
                for run in ep.runs:
                    run.font.size = Pt(9.5)

    if sections["certifications"]:
        _add_docx_heading(doc, "Certifications", accent_rgb)
        for cert in sections["certifications"]:
            if not isinstance(cert, dict):
                continue
            parts = [str(cert.get(k) or "").strip() for k in ("name", "issuer", "year")]
            if any(parts):
                _add_docx_bullet(doc, " | ".join(p for p in parts if p))

    languages = [str(l).strip() for l in (sections.get("languages") or []) if str(l).strip()]
    if languages:
        _add_docx_heading(doc, "Languages", accent_rgb)
        lp = doc.add_paragraph(" • ".join(languages))
        lp.paragraph_format.space_after = Pt(2)
        for run in lp.runs:
            run.font.size = Pt(9.5)

    buf = io.BytesIO()
    doc.save(buf)
    logger.info("[MasterResume] state=exported_docx profile_id=%s bytes=%s", profile.id, buf.tell())
    return buf.getvalue()


def build_master_resume_print_html(profile: UserProfile) -> str:
    """Generates an HTML-escaped single-column ATS print template for Save-as-PDF."""
    esc = html.escape
    sections = resolve_resume_sections(profile)
    accent_css = f"#{_normalize_hex_color(sections.get('accent_color'))}"
    full_name = esc(profile.full_name or "Candidate Resume")
    headline = esc(sections.get("headline") or "")
    contact_primary = [
        esc(str(x).strip())
        for x in (profile.location, profile.email, profile.phone)
        if str(x or "").strip()
    ]
    link_anchors: List[str] = []
    for item in sections.get("links") or []:
        href = normalize_href(item.get("url", ""))
        if not href:
            continue
        display_text = format_ats_link_text(href) or str(item.get("label") or "Link")
        link_anchors.append(
            f'<a href="{esc(href)}" target="_blank" rel="noopener noreferrer">{esc(display_text)}</a>'
        )
    contact_html = " | ".join(contact_primary)
    links_html = " | ".join(link_anchors)
    summary = esc(sections["summary"])
    skill_categories = sections.get("skill_categories") or []
    if skill_categories:
        skills_html = "".join(
            f'<p class="skill-row"><strong>{esc(cat["category"])}:</strong> {esc(", ".join(cat["items"]))}</p>'
            for cat in skill_categories
        )
    elif profile.skills:
        skills_html = f'<p>{esc(", ".join(profile.skills or []))}</p>'
    else:
        skills_html = ""

    exp_html: List[str] = []
    for exp in profile.experience_blocks or []:
        if not isinstance(exp, dict):
            continue
        role = esc(str(exp.get("role") or exp.get("title") or "Role"))
        company = esc(str(exp.get("company") or ""))
        period = esc(format_period(exp.get("start_date", ""), exp.get("end_date", ""), exp.get("period", "")))
        bullets = "".join(f"<li>{esc(str(b))}</li>" for b in (exp.get("bullets") or []) if str(b).strip())
        sub_parts = []
        if company:
            sub_parts.append(f"<strong>{company}</strong>")
        if period:
            sub_parts.append(f'<span class="period">{period}</span>')
        subline = f'<div class="subline">{" | ".join(sub_parts)}</div>' if sub_parts else ""
        exp_html.append(f'<div class="block"><h3>{role}</h3>{subline}<ul>{bullets}</ul></div>')

    proj_html: List[str] = []
    for proj in sections["projects"]:
        if not isinstance(proj, dict):
            continue
        name = esc(str(proj.get("name") or "Project"))
        period = esc(str(proj.get("period") or ""))
        bullets = "".join(f"<li>{esc(str(b))}</li>" for b in (proj.get("bullets") or []) if str(b).strip())
        period_span = f'<span class="period">{period}</span>' if period else ""
        proj_html.append(f'<div class="block"><div class="row"><h3>{name}</h3>{period_span}</div><ul>{bullets}</ul></div>')

    edu_html = "".join(
        f'<p><strong>{esc(str(e.get("degree") or ""))}</strong>'
        f'{(" in " + esc(str(e.get("field") or ""))) if e.get("field") else ""}'
        f'{(" — " + esc(str(e.get("school") or ""))) if e.get("school") else ""}'
        f'{(" (" + esc(format_period(e.get("start_date", ""), e.get("end_date", ""))) + ")") if (e.get("start_date") or e.get("end_date")) else ""}</p>'
        for e in sections["education"] if isinstance(e, dict)
    )
    cert_html = "".join(
        f'<li>{esc(" | ".join(p for p in [str(c.get("name") or "").strip(), str(c.get("issuer") or "").strip(), str(c.get("year") or "").strip()] if p))}</li>'
        for c in sections["certifications"] if isinstance(c, dict)
    )
    languages = [esc(str(l).strip()) for l in (sections.get("languages") or []) if str(l).strip()]
    lang_html = " &bull; ".join(languages)

    logger.info("[MasterResume] state=exported_html profile_id=%s", profile.id)
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8" /><title>{full_name} - Master Resume</title>
<style>
  @page {{ size: letter; margin: 0.5in 0.6in; }}
  * {{ box-sizing: border-box; }}
  body {{ font-family: Arial, Helvetica, "Liberation Sans", sans-serif; color: #1c1917; margin: 0 auto; max-width: 8.5in; padding: 24px 32px; line-height: 1.4; font-size: 10.5pt; }}
  .toolbar {{ display: flex; justify-content: flex-end; margin-bottom: 16px; }}
  .print-btn {{ background: {accent_css}; color: #fff; border: none; border-radius: 6px; padding: 8px 14px; font-weight: 600; cursor: pointer; font-size: 12px; }}
  header {{ padding-bottom: 8px; margin-bottom: 12px; }}
  h1 {{ margin: 0 0 3px 0; font-size: 20pt; letter-spacing: normal; color: {accent_css}; }}
  .contact {{ font-size: 9.5pt; color: #1c1917; }}
  .contact-links {{ font-size: 9.5pt; color: #1c1917; margin-top: 2px; }}
  .contact a, .contact-links a {{ color: #1c1917; text-decoration: none; }}
  .contact a:hover, .contact-links a:hover {{ text-decoration: underline; }}
  .headline {{ font-size: 10.5pt; color: #1c1917; font-weight: 700; margin: 0 0 3px 0; }}
  h2 {{ font-size: 11.5pt; font-weight: 700; color: {accent_css}; padding-bottom: 2px; margin: 14px 0 6px 0; }}
  .block {{ margin-bottom: 10px; page-break-inside: avoid; }}
  .row {{ display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }}
  h3 {{ margin: 0; font-size: 10.5pt; font-weight: 700; color: {accent_css}; }}
  .subline {{ font-size: 9.5pt; color: #44403c; margin-top: 1px; }}
  .period {{ font-size: 9.5pt; color: #57534e; font-style: italic; white-space: nowrap; }}
  ul {{ margin: 4px 0 0 0; padding-left: 18px; }}
  li {{ margin-bottom: 3px; }}
  p {{ margin: 0 0 6px 0; }}
  @media print {{ .toolbar {{ display: none; }} body {{ padding: 0; max-width: none; }} }}
</style></head><body>
  <div class="toolbar"><button class="print-btn" onclick="window.print()">Print / Save as PDF</button></div>
  <header><h1>{full_name}</h1>{('<p class="headline">' + headline + '</p>') if headline else ''}{('<div class="contact">' + contact_html + '</div>') if contact_html else ''}{('<div class="contact-links">' + links_html + '</div>') if links_html else ''}</header>
  {"<section><h2>Professional Summary</h2><p>" + summary + "</p></section>" if summary else ""}
  {"<section><h2>Core Skills</h2>" + skills_html + "</section>" if skills_html else ""}
  {"<section><h2>Professional Experience</h2>" + "".join(exp_html) + "</section>" if exp_html else ""}
  {"<section><h2>Projects</h2>" + "".join(proj_html) + "</section>" if proj_html else ""}
  {"<section><h2>Education</h2>" + edu_html + "</section>" if edu_html else ""}
  {"<section><h2>Certifications</h2><ul>" + cert_html + "</ul></section>" if cert_html else ""}
  {"<section><h2>Languages</h2><p>" + lang_html + "</p></section>" if lang_html else ""}
</body></html>"""


def master_export_filename(profile: UserProfile, ext: str) -> str:
    """Returns a safe ASCII filename for Master Resume exports."""
    return sanitize_export_filename(profile.full_name or "Candidate", "Master", ext)


def extract_style_exemplars(profile: UserProfile, max_bullets: int = 6) -> Dict[str, Any]:
    """Samples representative bullets and formatting stats from the candidate's existing resume."""
    bullets: List[str] = []
    for exp in profile.experience_blocks or []:
        if not isinstance(exp, dict):
            continue
        for b in exp.get("bullets") or []:
            text = str(b or "").strip().lstrip("•-* ")
            if len(text) >= 20:
                bullets.append(text)
                if len(bullets) >= max_bullets:
                    break
        if len(bullets) >= max_bullets:
            break

    if not bullets and profile.master_resume_text:
        for line in profile.master_resume_text.splitlines():
            stripped = line.strip()
            if stripped.startswith(("-", "•", "*")):
                cleaned = stripped.lstrip("•-* ").strip()
                if len(cleaned) >= 20:
                    bullets.append(cleaned)
                    if len(bullets) >= max_bullets:
                        break

    avg_words = round(sum(len(b.split()) for b in bullets) / len(bullets)) if bullets else 20
    sections = resolve_resume_sections(profile)
    # Identify the candidate's strongest existing role (most bullets) as a depth benchmark
    benchmark_role: Optional[Dict[str, Any]] = None
    best_count = 0
    for exp in profile.experience_blocks or []:
        if not isinstance(exp, dict):
            continue
        clean_b = [str(b or "").strip().lstrip("•-* ") for b in (exp.get("bullets") or []) if str(b or "").strip()]
        if len(clean_b) > best_count:
            best_count = len(clean_b)
            benchmark_role = {
                "role": str(exp.get("role") or exp.get("title") or "").strip(),
                "company": str(exp.get("company") or "").strip(),
                "bullets": clean_b[:8],
            }
    return {
        "sample_bullets": bullets,
        "avg_bullet_words": max(14, min(28, avg_words)),
        "sample_summary": sections.get("summary", "")[:400],
        "benchmark_role": benchmark_role,
    }


_MONTH_MAP = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "sept": 9, "oct": 10, "nov": 11, "dec": 12,
}


def _parse_date_sort_key(raw: str) -> Optional[int]:
    """Parses YYYY-MM, Mon YYYY, YYYY, or Present into an integer YYYYMM sort key."""
    text = str(raw or "").strip().lower()
    if not text:
        return None
    if any(tok in text for tok in ("present", "current", "now")):
        return 999912
    m_iso = re.search(r"\b((?:19|20)\d{2})[-/](\d{1,2})\b", text)
    if m_iso:
        return int(m_iso.group(1)) * 100 + min(12, max(1, int(m_iso.group(2))))
    m_mon = re.search(r"\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+((?:19|20)\d{2})\b", text)
    if m_mon:
        return int(m_mon.group(2)) * 100 + _MONTH_MAP[m_mon.group(1)]
    m_yr = re.search(r"\b((?:19|20)\d{2})\b", text)
    if m_yr:
        return int(m_yr.group(1)) * 100 + 6
    return None


def _is_present_label(raw: str) -> bool:
    """Returns True if an end_date string represents a current/ongoing role."""
    text = str(raw or "").strip().lower()
    return any(tok in text for tok in ("present", "current", "now"))


def audit_master_resume_deterministic(
    experience_blocks: List[Dict[str, Any]],
    skills: List[str],
    summary: str,
) -> List[Dict[str, Any]]:
    """Runs deterministic timeline, chronology, metadata, skills-sync, and bullet-density checks."""
    issues: List[Dict[str, Any]] = []
    blocks = [b for b in (experience_blocks or []) if isinstance(b, dict)]

    # 1. Multiple roles marked "Present"
    present_indices = [i for i, b in enumerate(blocks) if _is_present_label(b.get("end_date", ""))]
    if len(present_indices) > 1:
        top_idx = present_indices[0]
        top_start = str(blocks[top_idx].get("start_date") or "").strip()
        for prev_idx in present_indices[1:]:
            prev_role = blocks[prev_idx].get("role") or f"Role #{prev_idx + 1}"
            prev_company = blocks[prev_idx].get("company") or "previous company"
            auto_fix = (
                {"type": "update_experience_field", "exp_index": prev_idx, "field": "end_date", "value": top_start}
                if top_start
                else {
                    "type": "prompt_experience_field",
                    "exp_index": prev_idx,
                    "field": "end_date",
                    "placeholder": "End date (e.g. 2024-06)",
                }
            )
            detail = (
                f"Both Role #{top_idx + 1} and Role #{prev_idx + 1} ({prev_role} @ {prev_company}) list 'Present'. "
                + (
                    f"Update Role #{prev_idx + 1}'s end date to '{top_start}' to match when your new role started."
                    if top_start
                    else f"Enter the end date for Role #{prev_idx + 1} below to close the overlap."
                )
            )
            issues.append({
                "id": f"timeline-present-{prev_idx}",
                "severity": "high",
                "category": "timeline",
                "title": f"Previous role ({prev_company}) still marked 'Present'",
                "detail": detail,
                "auto_fix": auto_fix,
            })

    # 2. Reverse-chronological ordering check
    sortable = []
    for idx, b in enumerate(blocks):
        end_k = _parse_date_sort_key(b.get("end_date", ""))
        start_k = _parse_date_sort_key(b.get("start_date", ""))
        key = (end_k if end_k is not None else (start_k or 0), start_k or 0)
        sortable.append((idx, key))
    if len(sortable) > 1:
        desired_order = [idx for idx, _ in sorted(sortable, key=lambda x: x[1], reverse=True)]
        if desired_order != list(range(len(blocks))):
            issues.append({
                "id": "timeline-order",
                "severity": "medium",
                "category": "timeline",
                "title": "Experience roles are out of reverse-chronological order",
                "detail": "ATS parsers and recruiters expect your newest role at the top, followed by prior roles in descending date order.",
                "auto_fix": {"type": "reorder_experience", "order": desired_order},
            })

    # 3. Missing header metadata & overly dense bullets
    for idx, b in enumerate(blocks):
        missing_fields = [f for f in ("role", "company", "start_date") if not str(b.get(f) or "").strip()]
        if missing_fields:
            first_missing = missing_fields[0]
            issues.append({
                "id": f"meta-missing-{idx}",
                "severity": "medium",
                "category": "timeline",
                "title": f"Role #{idx + 1} is missing {', '.join(missing_fields)}",
                "detail": "Complete role title, company name, and start date so timeline checks and ATS parsers read your work history accurately.",
                "auto_fix": {
                    "type": "prompt_experience_field",
                    "exp_index": idx,
                    "field": first_missing,
                    "placeholder": f"Enter {first_missing.replace('_', ' ')}",
                },
            })
        for b_idx, bullet in enumerate(b.get("bullets") or []):
            text_b = str(bullet or "").strip()
            words = text_b.split()
            if len(words) > 40:
                sentences = re.split(r"(?<!\be\.g)(?<!\bi\.e)\.\s+(?=[A-Z])", text_b)
                split_parts = [
                    (re.sub(r"^(Additionally|Also|Furthermore),?\s+", "", s.strip(), flags=re.IGNORECASE).rstrip(".") + ".")
                    for s in sentences
                    if len(s.strip()) >= 12
                ]
                issues.append({
                    "id": f"style-dense-{idx}-{b_idx}",
                    "severity": "medium",
                    "category": "style",
                    "title": f"Role #{idx + 1}, Bullet #{b_idx + 1} is too dense ({len(words)} words)",
                    "detail": "Multi-sentence paragraphs hurt recruiter scannability. Click Apply Fix to split this into crisp individual bullets.",
                    "auto_fix": (
                        {"type": "split_bullet", "exp_index": idx, "bullet_index": b_idx, "bullets": split_parts}
                        if len(split_parts) > 1
                        else None
                    ),
                })

    # 4. Skills used in experience blocks missing from Core Skills matrix
    skill_lower = {str(s).strip().lower() for s in (skills or []) if str(s).strip()}
    missing_skills: List[str] = []
    seen_missing: set[str] = set()
    for b in blocks:
        for s in b.get("skills_used") or []:
            clean = str(s or "").strip()
            if clean and clean.lower() not in skill_lower and clean.lower() not in seen_missing:
                seen_missing.add(clean.lower())
                missing_skills.append(clean)
    if missing_skills:
        issues.append({
            "id": "skills-missing-from-matrix",
            "severity": "low",
            "category": "skills",
            "title": f"{len(missing_skills)} skill(s) from your roles aren't in Core Skills",
            "detail": f"Add {', '.join(missing_skills[:8])} to your Master Skills Matrix so job match scoring includes your newest work.",
            "auto_fix": {"type": "add_skills", "skills": missing_skills[:12]},
        })

    if len(str(summary or "").strip()) < 60:
        issues.append({
            "id": "summary-short",
            "severity": "low",
            "category": "summary",
            "title": "Professional Summary is missing or brief",
            "detail": "Add a 2–3 sentence summary anchored on your latest role and measurable scope.",
            "auto_fix": None,
        })

    return issues
