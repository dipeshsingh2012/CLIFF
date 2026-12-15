"""CLIFF Non-Destructive Resume Rebase & Base-Preserving Delta Update Engine.

Extracts rich structural baselines (headline, clickable link labels, exact skill
categories, and baseline experience) from original PDF/DOCX resumes, diffs
against current DB state, and replays newer DB additions as surgical patches
without destroying original formatting.
"""

import io
import json
import logging
import re
from typing import Any, Dict, List, Optional, Tuple

import docx
import pypdf

from ai_engine import _call_llm_json
from resume_normalizer import (
    canonicalize_and_dedupe_skills,
    canonicalize_skill,
    fix_casing_typos,
    flatten_skill_categories,
    is_present_date,
    lint_resume,
    merge_skills_into_base_categories,
    normalize_bullet_voice,
    normalize_experience_item,
    normalize_numeric_ranges,
    normalize_resume_date,
    sync_summary_experience_years,
    transition_bullet_to_past_tense,
)
from resume_schemas import BaseResumeSchema

logger = logging.getLogger("cliff.resume_rebase")

_SECTION_STOP_HEADINGS = {
    "SUMMARY", "PROFESSIONAL SUMMARY", "PROFILE", "SKILLS", "CORE SKILLS",
    "TECHNICAL SKILLS", "EXPERIENCE", "WORK EXPERIENCE", "PROFESSIONAL EXPERIENCE",
    "PROJECTS", "EDUCATION", "CERTIFICATIONS", "LANGUAGES",
}

_DATE_RANGE_RE = re.compile(
    r"((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}|\b(?:19|20)\d{2}(?:[-/]\d{1,2})?)"
    r"\s*[-–—to]+\s*"
    r"(Present|Current|Now|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}|\b(?:19|20)\d{2}(?:[-/]\d{1,2})?)",
    flags=re.IGNORECASE,
)


def _infer_link_label(url: str) -> str:
    """Produces a clean anchor label (e.g., 'LinkedIn', 'GitHub') from a URL."""
    low = url.lower()
    if "linkedin.com" in low:
        return "LinkedIn"
    if "github.com" in low:
        return "GitHub"
    if "gitlab.com" in low:
        return "GitLab"
    if low.startswith("mailto:"):
        return "Email"
    return "Portfolio"


def _dedupe_links(links: List[Dict[str, str]]) -> List[Dict[str, str]]:
    """Deduplicates SocialLink dicts by normalized URL."""
    seen: set[str] = set()
    cleaned: List[Dict[str, str]] = []
    for item in links or []:
        url = str(item.get("url") or "").strip()
        if not url:
            continue
        if not re.match(r"^(https?://|mailto:)", url, flags=re.IGNORECASE):
            continue
        key = url.rstrip("/").lower()
        if key not in seen:
            seen.add(key)
            label = str(item.get("label") or "").strip() or _infer_link_label(url)
            cleaned.append({"label": label, "url": url})
    return cleaned


def extract_document_with_links(filename: str, content: bytes) -> Tuple[str, List[Dict[str, str]]]:
    """Extracts plain text AND embedded hyperlinks from PDF, DOCX, or TXT files."""
    lower = (filename or "").lower()
    links: List[Dict[str, str]] = []
    text = ""

    if lower.endswith(".pdf"):
        reader = pypdf.PdfReader(io.BytesIO(content))
        pages_text: List[str] = []
        for page in reader.pages:
            page_txt = page.extract_text() or ""
            if page_txt:
                pages_text.append(page_txt)
            annots = page.get("/Annots") or []
            for annot_ref in annots:
                try:
                    annot = annot_ref.get_object()
                    action = annot.get("/A")
                    if action and "/URI" in action:
                        uri = str(action["/URI"]).strip()
                        links.append({"label": _infer_link_label(uri), "url": uri})
                except Exception:
                    continue
        text = "\n".join(pages_text)
    elif lower.endswith(".docx") or lower.endswith(".doc"):
        doc = docx.Document(io.BytesIO(content))
        paragraphs = [p.text for p in doc.paragraphs if p.text.strip()]
        for table in doc.tables:
            for row in table.rows:
                row_text = " | ".join(c.text.strip() for c in row.cells if c.text.strip())
                if row_text:
                    paragraphs.append(row_text)
        text = "\n".join(paragraphs)
        for rel in doc.part.rels.values():
            if "hyperlink" in str(rel.reltype).lower() and getattr(rel, "target_ref", None):
                uri = str(rel.target_ref).strip()
                links.append({"label": _infer_link_label(uri), "url": uri})
    else:
        text = content.decode("utf-8", errors="replace")

    # Also capture explicit LinkedIn/GitHub URLs written in plain text
    for m in re.findall(r"https?://[^\s|,)>]+", text):
        links.append({"label": _infer_link_label(m), "url": m.rstrip(".")})

    return text.strip(), _dedupe_links(links)


def _extract_block_lines(lines: List[str], targets: set[str]) -> List[str]:
    """Extracts lines under one of the target ALL-CAPS section headings."""
    captured: List[str] = []
    active = False
    for line in lines:
        upper = line.strip().upper().rstrip(":")
        if upper in targets:
            active = True
            continue
        if active:
            if upper in _SECTION_STOP_HEADINGS and upper not in targets:
                break
            if line.strip():
                captured.append(line.strip())
    return captured


def _parse_categorized_skill_lines(skill_lines: List[str]) -> List[Dict[str, Any]]:
    """Parses 'Category: skill1, skill2' lines preserving parenthetical groups and wrapped lines."""
    merged_lines: List[str] = []
    for line in skill_lines:
        clean = line.lstrip("•-* ").strip()
        if not clean:
            continue
        if ":" in clean or not merged_lines:
            merged_lines.append(clean)
        else:
            merged_lines[-1] = f"{merged_lines[-1]} {clean}"

    categories: List[Dict[str, Any]] = []
    seen_global: set[str] = set()
    for line in merged_lines:
        if ":" not in line:
            continue
        cat_name, raw_items = line.split(":", 1)
        cat_name = cat_name.strip()
        items: List[str] = []
        # Split commas outside parentheses so 'AWS (Lambda, S3, SES)' stays intact
        for raw in re.split(r"(?:,(?![^()]*\))|[•|])", raw_items):
            canon = canonicalize_skill(raw)
            if canon and canon.lower() not in seen_global:
                seen_global.add(canon.lower())
                items.append(canon)
        if cat_name and items:
            categories.append({"category": cat_name, "items": items})
    return categories


def _parse_experience_lines(exp_lines: List[str]) -> List[Dict[str, Any]]:
    """Deterministically parses single- or two-line role headers and verbatim bullets."""
    roles: List[Dict[str, Any]] = []
    current: Optional[Dict[str, Any]] = None
    pending_role_line: Optional[str] = None
    bullet_re = re.compile(r"^[•\-\*\u2022\u25E6\u2043]\s*(.+)$")

    for idx, line in enumerate(exp_lines):
        bm = bullet_re.match(line)
        if bm and current is not None:
            pending_role_line = None
            current["bullets"].append(bm.group(1).strip())
            continue

        dm = _DATE_RANGE_RE.search(line)
        if dm:
            if current is not None:
                roles.append(normalize_experience_item(current, enforce_budget=False))
            start_raw, end_raw = dm.group(1).strip(), dm.group(2).strip()
            header_text = line[: dm.start()].strip(" |—–-,")
            parts = [p.strip() for p in re.split(r"\s*[|—–]\s*", header_text) if p.strip()]
            if pending_role_line and len(parts) == 1:
                role, company, loc = pending_role_line, parts[0], ""
            else:
                role = parts[0] if parts else (pending_role_line or "Role")
                company = parts[1] if len(parts) > 1 else ""
                loc = parts[2] if len(parts) > 2 else ""
            pending_role_line = None
            current = {
                "role": role,
                "company": company,
                "location": loc,
                "start_date": start_raw,
                "end_date": end_raw,
                "is_current": is_present_date(end_raw),
                "bullets": [],
            }
            continue

        # Lookahead: if next line has a date range, this line is Line 1 (role title) of a two-line header
        next_has_date = (idx + 1 < len(exp_lines)) and bool(_DATE_RANGE_RE.search(exp_lines[idx + 1]))
        if next_has_date and not bullet_re.match(line):
            pending_role_line = line.strip()
            continue

        if current is not None and not line.isupper():
            if current["bullets"]:
                current["bullets"][-1] = f"{current['bullets'][-1]} {line.strip()}"
            else:
                current["bullets"].append(line.strip())

    if current is not None:
        roles.append(normalize_experience_item(current, enforce_budget=False))
    return roles


def _heuristic_parse_base_resume(
    raw_text: str,
    extracted_links: Optional[List[Dict[str, str]]] = None,
) -> Dict[str, Any]:
    """Deterministic offline parser preserving headline, link labels, skill categories, and roles."""
    lines = [ln.strip() for ln in (raw_text or "").splitlines() if ln.strip()]
    full_name = lines[0] if lines else ""
    headline = ""
    if len(lines) > 1 and "@" not in lines[1] and lines[1].upper().rstrip(":") not in _SECTION_STOP_HEADINGS:
        if "|" in lines[1] or len(lines[1].split()) >= 3:
            headline = lines[1]

    email_m = re.search(r"[\w.\-+]+@[\w.\-]+\.\w+", raw_text)
    phone_m = re.search(r"(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}", raw_text)

    summary_lines = _extract_block_lines(lines, {"SUMMARY", "PROFESSIONAL SUMMARY", "PROFILE"})
    skill_lines = _extract_block_lines(lines, {"SKILLS", "CORE SKILLS", "TECHNICAL SKILLS"})
    exp_lines = _extract_block_lines(lines, {"EXPERIENCE", "WORK EXPERIENCE", "PROFESSIONAL EXPERIENCE"})
    edu_lines = _extract_block_lines(lines, {"EDUCATION"})
    lang_lines = _extract_block_lines(lines, {"LANGUAGES"})

    skill_categories = _parse_categorized_skill_lines(skill_lines)
    experience = _parse_experience_lines(exp_lines)

    education: List[Dict[str, Any]] = []
    for line in edu_lines[:4]:
        parts = [p.strip() for p in re.split(r"\s*[|—–]\s*", line) if p.strip()]
        year_m = re.search(r"\b((?:19|20)\d{2})\b", line)
        education.append({
            "degree": parts[0] if parts else line,
            "school": parts[1] if len(parts) > 1 else "",
            "field": "",
            "start_date": "",
            "end_date": year_m.group(1) if year_m else "",
            "location": "",
            "gpa": "",
        })

    return {
        "full_name": full_name,
        "headline": headline or None,
        "email": email_m.group(0) if email_m else "",
        "phone": phone_m.group(0) if phone_m else "",
        "location": "",
        "links": _dedupe_links(extracted_links or []),
        "summary": " ".join(summary_lines).strip(),
        "skills": skill_categories,
        "experience": experience,
        "education": education,
        "projects": [],
        "certifications": [],
        "languages": [
            x.strip()
            for ln in lang_lines
            for x in re.split(r"[•,|/]", ln)
            if x.strip()
        ],
    }


def parse_initial_resume(
    raw_text: str,
    extracted_links: Optional[List[Dict[str, str]]] = None,
) -> Dict[str, Any]:
    """Parses an original uploaded PDF/DOCX into a rich structural BaseResumeSchema dict."""
    links_json = json.dumps(extracted_links or [])
    prompt = f"""
You are a precision Resume Structure Extractor.
Extract the EXACT structure, headline tagline, clean link labels, categorized skills, and work history from this original resume.

RULES:
1. Preserve the exact `headline` tagline below the candidate's name if present (e.g., "Engineering Manager | Full Stack & AI Enthusiast").
2. Preserve clean link anchor labels in `links` (e.g., {{"label": "LinkedIn", "url": "..."}}).
3. Preserve the EXACT original `SkillCategory` names and groupings from the document—NEVER flatten them into an alphabetical list.
4. Standardize `start_date` and `end_date` to `MMM YYYY` or `Present`, and set `is_current: true` if `end_date == "Present"`.
5. Keep all experience bullets verbatim.

Embedded Hyperlinks Extracted from Document:
{links_json}

Original Resume Text:
\"\"\"{raw_text[:14000]}\"\"\"
"""
    heuristic = _heuristic_parse_base_resume(raw_text, extracted_links)
    result = _call_llm_json(
        prompt,
        system_instruction="Extract exact resume structure into BaseResumeSchema JSON without flattening skill categories.",
        operation="parse_initial_resume",
        response_schema=BaseResumeSchema,
    )
    if result and isinstance(result, dict):
        merged_links = _dedupe_links((result.get("links") or []) + (extracted_links or []))
        result["links"] = merged_links

        # Anchor verbatim bullets from heuristic parser to prevent LLM phrasing drift on untouched roles
        heuristic_by_key = {
            _role_identity_key(e): e
            for e in (heuristic.get("experience") or [])
            if _role_identity_key(e)
        }
        anchored_exp: List[Dict[str, Any]] = []
        for raw_e in result.get("experience") or []:
            if not isinstance(raw_e, dict):
                continue
            norm_e = normalize_experience_item(raw_e, enforce_budget=False)
            h_match = heuristic_by_key.get(_role_identity_key(norm_e))
            if h_match and h_match.get("bullets"):
                norm_e["bullets"] = list(h_match["bullets"])
                norm_e["bullet_items"] = list(h_match["bullet_items"])
            anchored_exp.append(norm_e)
        result["experience"] = anchored_exp or heuristic["experience"]

        # Preserve any base SkillCategory buckets or Languages the LLM may have dropped
        existing_cat_keys = {str(c.get("category") or "").strip().lower() for c in (result.get("skills") or []) if isinstance(c, dict)}
        result_skills = list(result.get("skills") or [])
        for h_cat in heuristic.get("skills") or []:
            if h_cat["category"].lower() not in existing_cat_keys:
                result_skills.append(h_cat)
                existing_cat_keys.add(h_cat["category"].lower())
        result["skills"] = result_skills
        if not result.get("languages") and heuristic.get("languages"):
            result["languages"] = heuristic["languages"]
        if not result.get("headline") and heuristic.get("headline"):
            result["headline"] = heuristic["headline"]

        logger.info(
            "[ResumeRebase] state=parsed_base provider=llm categories=%s roles=%s links=%s languages=%s",
            len(result.get("skills") or []),
            len(result.get("experience") or []),
            len(merged_links),
            len(result.get("languages") or []),
        )
        return result

    logger.info(
        "[ResumeRebase] state=parsed_base provider=heuristic categories=%s roles=%s links=%s languages=%s",
        len(heuristic.get("skills") or []),
        len(heuristic.get("experience") or []),
        len(heuristic.get("links") or []),
        len(heuristic.get("languages") or []),
    )
    return heuristic


def _role_identity_key(exp: Dict[str, Any]) -> str:
    """Computes a normalized company-based identity key for matching roles across versions."""
    company = re.sub(r"[^a-z0-9]+", "", str(exp.get("company") or "").lower())
    role = re.sub(r"[^a-z0-9]+", "", str(exp.get("role") or exp.get("title") or "").lower())
    return company or role


def diff_db_against_base(
    current_db_resume: Dict[str, Any],
    base_resume: Dict[str, Any],
) -> Dict[str, Any]:
    """Identifies newer DB roles, updated historical end dates, and new skills not in base_resume."""
    base_roles = [e for e in (base_resume.get("experience") or []) if isinstance(e, dict)]
    base_by_key = {_role_identity_key(e): e for e in base_roles if _role_identity_key(e)}
    base_skills_lower = {s.lower() for s in flatten_skill_categories(base_resume.get("skills") or [])}

    added_experience: List[Dict[str, Any]] = []
    updated_end_dates: Dict[str, str] = {}
    added_skills: List[str] = []

    for db_exp in current_db_resume.get("experience_blocks") or []:
        if not isinstance(db_exp, dict):
            continue
        key = _role_identity_key(db_exp)
        if not key:
            continue
        if key not in base_by_key:
            added_experience.append(db_exp)
        else:
            base_end = normalize_resume_date(str(base_by_key[key].get("end_date") or ""))
            db_end = normalize_resume_date(str(db_exp.get("end_date") or ""))
            if is_present_date(base_end) and db_end and not is_present_date(db_end):
                updated_end_dates[key] = db_end
        for s in db_exp.get("skills_used") or []:
            if str(s).strip() and str(s).strip().lower() not in base_skills_lower:
                added_skills.append(str(s).strip())

    for s in current_db_resume.get("skills") or []:
        if str(s).strip() and str(s).strip().lower() not in base_skills_lower:
            added_skills.append(str(s).strip())

    return {
        "added_experience": added_experience,
        "updated_end_dates": updated_end_dates,
        "added_skills": canonicalize_and_dedupe_skills(added_skills),
    }


def apply_resume_update(
    stored_resume: Dict[str, Any],
    update_payload: Dict[str, Any],
    reference_year: Optional[int] = None,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """Surgically applies delta updates on top of stored_resume without destroying base formatting."""
    merged = {
        "full_name": stored_resume.get("full_name") or "",
        "headline": update_payload.get("headline") if update_payload.get("headline") is not None else stored_resume.get("headline"),
        "email": stored_resume.get("email") or "",
        "phone": stored_resume.get("phone") or "",
        "location": stored_resume.get("location") or "",
        "links": list(update_payload.get("links") if update_payload.get("links") is not None else (stored_resume.get("links") or [])),
        "summary": update_payload.get("summary") if update_payload.get("summary") is not None else (stored_resume.get("summary") or ""),
        "education": list(stored_resume.get("education") or []),
        "projects": list(stored_resume.get("projects") or []),
        "certifications": list(stored_resume.get("certifications") or []),
        "languages": list(stored_resume.get("languages") or []),
    }

    added_exp_raw = update_payload.get("added_experience") or []
    updated_end_dates: Dict[str, str] = update_payload.get("updated_end_dates") or {}

    new_roles: List[Dict[str, Any]] = []
    has_new_present_role = False
    newest_start_date = ""
    preserved_role_labels: List[str] = []
    merged_role_keys: List[str] = []

    for exp in added_exp_raw:
        norm = normalize_experience_item(exp, reference_year=reference_year, enforce_budget=False)
        norm["role"] = fix_casing_typos(norm["role"])
        norm["title"] = norm["role"]
        norm["company"] = fix_casing_typos(norm["company"])
        norm["bullets"] = [
            fix_casing_typos(normalize_bullet_voice(b, norm["is_current"]))
            for b in norm["bullets"]
        ]
        norm["bullet_items"] = [
            {"text": b, "missing_metrics": bi["missing_metrics"]}
            for b, bi in zip(norm["bullets"], norm["bullet_items"])
        ]
        if norm["is_current"]:
            has_new_present_role = True
            newest_start_date = newest_start_date or norm["start_date"]
        new_roles.append(norm)
        label = f"{norm['role']} @ {norm['company']}" if norm["company"] else norm["role"]
        preserved_role_labels.append(label)
        merged_role_keys.append(_role_identity_key(norm))

    base_roles: List[Dict[str, Any]] = []
    transitioned_roles: List[str] = []
    for raw_base_exp in stored_resume.get("experience") or []:
        norm_base = normalize_experience_item(raw_base_exp, reference_year=reference_year, enforce_budget=False)
        key = _role_identity_key(norm_base)
        explicit_end = updated_end_dates.get(key)
        if norm_base["is_current"] and (has_new_present_role or explicit_end):
            new_end = normalize_resume_date(explicit_end or newest_start_date)
            if new_end and not is_present_date(new_end):
                norm_base["end_date"] = new_end
            norm_base["is_current"] = False
            norm_base["period"] = f"{norm_base['start_date']} – {norm_base['end_date']}".strip(" –")
            norm_base["bullets"] = [transition_bullet_to_past_tense(b) for b in norm_base["bullets"]]
            norm_base["bullet_items"] = [
                {"text": b, "missing_metrics": bi["missing_metrics"]}
                for b, bi in zip(norm_base["bullets"], norm_base["bullet_items"])
            ]
            transitioned_roles.append(norm_base["company"] or norm_base["role"])
        base_roles.append(norm_base)

    merged["experience"] = new_roles + base_roles
    merged["summary"] = normalize_numeric_ranges(
        sync_summary_experience_years(merged["summary"], merged["experience"])
    )

    merged_categories, newly_added_skills = merge_skills_into_base_categories(
        stored_resume.get("skills") or [],
        update_payload.get("added_skills") or [],
    )
    merged["skill_categories"] = merged_categories
    merged["skills"] = flatten_skill_categories(merged_categories)
    merged["lint_warnings"] = lint_resume(
        merged["experience"],
        education=merged["education"],
        skill_categories=merged_categories,
        summary=merged["summary"],
        reference_year=reference_year,
    )

    merge_summary = {
        "restored_categories_count": len(stored_resume.get("skills") or []),
        "restored_headline": bool(merged["headline"]),
        "restored_links_count": len(merged["links"]),
        "preserved_roles": preserved_role_labels,
        "transitioned_roles": transitioned_roles,
        "added_skills": newly_added_skills,
        "merged_role_keys": merged_role_keys,
    }
    logger.info(
        "[ResumeRebase] state=merged restored_cats=%s preserved_roles=%s transitioned=%s added_skills=%s",
        merge_summary["restored_categories_count"],
        len(preserved_role_labels),
        len(transitioned_roles),
        len(newly_added_skills),
    )
    return merged, merge_summary
