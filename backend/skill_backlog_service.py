"""Service helpers for the CLIFF Academy Skill Reading List (dropped & deferred skills)."""

import logging
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from urllib.parse import urlsplit

from sqlmodel import Session, select

from master_resume import resolve_resume_sections, synthesize_master_resume_text
from models import SavedSkillBacklog, UserProfile
from promote_service import rescore_tracked_jobs_deterministic
from resume_normalizer import flatten_skill_categories, normalize_skill_categories

logger = logging.getLogger("cliff.skill_backlog")


def _norm(value: Optional[str]) -> str:
    return " ".join((value or "").split()).strip()


def _safe_http_url(raw: Optional[str]) -> str:
    cleaned = (raw or "").strip()
    if not cleaned:
        return ""
    try:
        parts = urlsplit(cleaned)
        if parts.scheme.lower() in ("http", "https") and parts.netloc:
            return cleaned
    except Exception:
        return ""
    return ""


def _sanitize_links(raw_links: Optional[List[Dict[str, Any]]]) -> List[Dict[str, str]]:
    out: List[Dict[str, str]] = []
    seen: set[str] = set()
    for link in raw_links or []:
        if not isinstance(link, dict):
            continue
        url = _safe_http_url(link.get("url"))
        if not url or url in seen:
            continue
        seen.add(url)
        label = _norm(link.get("label")) or url
        out.append({"label": label[:100], "url": url})
    return out[:20]


def serialize_backlog_item(item: SavedSkillBacklog) -> Dict[str, Any]:
    return {
        "id": item.id,
        "skill": item.skill,
        "category": item.category or "",
        "status": item.status or "TO_READ",
        "drop_reason": item.drop_reason or "",
        "jd_excerpt": item.jd_excerpt or "",
        "notes": item.notes or "",
        "reference_links": list(item.reference_links or []),
        "seen_in_jobs": list(item.seen_in_jobs or []),
        "jobs_count": len(item.seen_in_jobs or []),
        "created_at": item.created_at.isoformat() if item.created_at else None,
        "updated_at": item.updated_at.isoformat() if item.updated_at else None,
    }


def upsert_skill_backlog(
    session: Session,
    *,
    skill: str,
    category: str = "",
    drop_reason: str = "",
    jd_excerpt: str = "",
    notes: str = "",
    reference_links: Optional[List[Dict[str, Any]]] = None,
    source_job: Optional[Dict[str, Any]] = None,
) -> tuple[SavedSkillBacklog, str]:
    """Idempotently creates or enriches a SavedSkillBacklog record by case-insensitive skill_key."""
    clean_skill = _norm(skill)
    skill_key = clean_skill.lower()
    now = datetime.now(timezone.utc)
    safe_links = _sanitize_links(reference_links)

    job_entry: Optional[Dict[str, Any]] = None
    if isinstance(source_job, dict) and (source_job.get("job_id") or source_job.get("title")):
        job_entry = {
            "job_id": source_job.get("job_id"),
            "title": _norm(source_job.get("title"))[:140],
            "company": _norm(source_job.get("company"))[:100],
            "url": _safe_http_url(source_job.get("url")),
            "saved_at": now.isoformat(),
        }

    existing = session.exec(select(SavedSkillBacklog).where(SavedSkillBacklog.skill_key == skill_key)).first()
    if existing:
        changed = False
        seen_jobs = [dict(j) for j in (existing.seen_in_jobs or []) if isinstance(j, dict)]
        if job_entry:
            already_linked = any(
                (j.get("job_id") is not None and j.get("job_id") == job_entry.get("job_id"))
                or (j.get("url") and j.get("url") == job_entry.get("url"))
                for j in seen_jobs
            )
            if not already_linked:
                seen_jobs.append(job_entry)
                existing.seen_in_jobs = seen_jobs
                changed = True
        if category and not existing.category:
            existing.category = _norm(category)[:80]
            changed = True
        if drop_reason and not existing.drop_reason:
            existing.drop_reason = _norm(drop_reason)[:200]
            changed = True
        if jd_excerpt and not existing.jd_excerpt:
            existing.jd_excerpt = _norm(jd_excerpt)[:600]
            changed = True
        if notes and not existing.notes:
            existing.notes = notes.strip()[:2000]
            changed = True
        if safe_links:
            merged_links = _sanitize_links([*(existing.reference_links or []), *safe_links])
            if merged_links != (existing.reference_links or []):
                existing.reference_links = merged_links
                changed = True
        if changed:
            existing.updated_at = now
            session.add(existing)
            session.commit()
            session.refresh(existing)
            logger.info("[SkillBacklog] state=updated id=%s skill=%r jobs=%s", existing.id, existing.skill, len(existing.seen_in_jobs or []))
            return existing, "updated"
        logger.info("[SkillBacklog] state=idempotent_hit id=%s skill=%r", existing.id, existing.skill)
        return existing, "unchanged"

    item = SavedSkillBacklog(
        skill=clean_skill[:80],
        skill_key=skill_key[:80],
        category=_norm(category)[:80],
        status="TO_READ",
        drop_reason=_norm(drop_reason)[:200],
        jd_excerpt=_norm(jd_excerpt)[:600],
        notes=(notes or "").strip()[:2000],
        reference_links=safe_links,
        seen_in_jobs=[job_entry] if job_entry else [],
        created_at=now,
        updated_at=now,
    )
    session.add(item)
    session.commit()
    session.refresh(item)
    logger.info("[SkillBacklog] state=created id=%s skill=%r", item.id, item.skill)
    return item, "created"


def graduate_backlog_skill_to_master(
    session: Session,
    profile: UserProfile,
    item: SavedSkillBacklog,
) -> Dict[str, Any]:
    """Adds a SavedSkillBacklog skill to Master Resume, marks LEARNED, and rescores jobs."""
    sections = resolve_resume_sections(profile)
    existing_lower = {_norm(s).lower() for s in (profile.skills or [])}
    added_to_master = False
    if item.skill_key not in existing_lower:
        cats = list(sections.get("skill_categories") or [])
        if not cats:
            cats = normalize_skill_categories(None, fallback_flat_skills=list(profile.skills or []), max_total_skills=80)
        cat_name = item.category or "Core Skills"
        target_cat = next((c for c in cats if _norm(c.get("category")).lower() == cat_name.lower()), None)
        if target_cat is None:
            target_cat = {"category": cat_name, "items": []}
            cats.append(target_cat)
        target_cat["items"] = list(target_cat.get("items") or []) + [item.skill]
        normalized_cats = normalize_skill_categories(cats, max_categories=max(6, len(cats)), max_total_skills=80)
        sections["skill_categories"] = normalized_cats
        profile.skills = flatten_skill_categories(normalized_cats, max_skills=80)
        profile.resume_sections = sections
        profile.master_resume_text = synthesize_master_resume_text(profile, sections)
        session.add(profile)
        added_to_master = True

    item.status = "LEARNED"
    item.updated_at = datetime.now(timezone.utc)
    session.add(item)
    rescored = rescore_tracked_jobs_deterministic(session, list(profile.skills or [])) if added_to_master else 0
    session.commit()
    session.refresh(item)
    logger.info(
        "[SkillBacklog] state=graduated id=%s skill=%r added=%s rescored=%s",
        item.id,
        item.skill,
        added_to_master,
        rescored,
    )
    return {
        "added_to_master": added_to_master,
        "rescored_jobs_count": rescored,
        "item": serialize_backlog_item(item),
    }
