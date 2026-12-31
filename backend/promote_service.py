"""Selective propagation from per-job TailoredResume back into the Master Resume."""

import logging
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from sqlmodel import Session, select

from ai_engine import compute_skill_match
from master_resume import resolve_resume_sections, synthesize_master_resume_text
from models import Job, JobIntelligence, TailoredResume, UserProfile
from resume_normalizer import (
    flatten_skill_categories,
    normalize_skill_categories,
    normalize_skill_match_tokens,
)

logger = logging.getLogger("cliff.promote")


def _norm_text(value: Any) -> str:
    return " ".join(str(value or "").split()).strip()


def _norm_company(value: Any) -> str:
    raw = re.sub(r"[^a-z0-9\s]", " ", str(value or "").lower())
    raw = re.sub(r"\b(?:inc|llc|ltd|limited|corp|corporation|pvt|private|india|co)\b", " ", raw)
    return " ".join(raw.split())


def _find_master_role_index(master_blocks: List[Dict[str, Any]], tailored_role: Dict[str, Any]) -> Optional[int]:
    t_comp = _norm_company(tailored_role.get("company"))
    t_role = _norm_text(tailored_role.get("role")).lower()
    for idx, block in enumerate(master_blocks):
        if _norm_company(block.get("company")) == t_comp and _norm_text(block.get("role")).lower() == t_role:
            return idx
    if t_comp:
        for idx, block in enumerate(master_blocks):
            if _norm_company(block.get("company")) == t_comp:
                return idx
    return None


def _skill_in_master(skill: str, master_tokens: set[str], master_exact: set[str]) -> bool:
    low = _norm_text(skill).lower()
    if not low or low in master_exact:
        return True
    toks = normalize_skill_match_tokens(skill)
    return bool(toks and toks.issubset(master_tokens))


def rescore_tracked_jobs_deterministic(session: Session, candidate_skills: List[str]) -> int:
    """Deterministically rescores all tracked jobs against updated candidate_skills."""
    jobs = session.exec(select(Job)).all()
    rescored = 0
    for job in jobs:
        intel = session.exec(select(JobIntelligence).where(JobIntelligence.job_id == job.id)).first()
        if not intel:
            continue
        match = compute_skill_match(
            extracted_hard=list(intel.extracted_hard_skills or []),
            extracted_soft=list(intel.extracted_soft_skills or []),
            candidate_skills=candidate_skills,
        )
        job.match_score = max(0, min(100, int(match["match_score"])))
        intel.matched_skills = list(match["matched_skills"])
        intel.missing_skills = list(match["missing_skills"])
        session.add(job)
        session.add(intel)
        rescored += 1
    logger.info("[Promote] state=rescored_jobs count=%s skills=%s", rescored, len(candidate_skills))
    return rescored


def compute_tailored_vs_master_diff(profile: UserProfile, record: TailoredResume) -> Dict[str, Any]:
    """Computes summary, bullet, and skill diffs between a TailoredResume and Master Resume."""
    sections = resolve_resume_sections(profile)
    master_summary = _norm_text(sections.get("summary") or "")
    tailored_summary = _norm_text(record.tailored_summary or "")
    summary_diff = {
        "has_change": bool(tailored_summary and tailored_summary != master_summary),
        "master": str(sections.get("summary") or ""),
        "tailored": str(record.tailored_summary or ""),
    }

    master_blocks = [dict(b) for b in (profile.experience_blocks or []) if isinstance(b, dict)]
    bullet_diffs: List[Dict[str, Any]] = []
    for t_idx, t_role in enumerate(record.tailored_experience or []):
        if not isinstance(t_role, dict):
            continue
        m_idx = _find_master_role_index(master_blocks, t_role)
        if m_idx is None:
            continue
        m_bullets = [str(b).strip() for b in (master_blocks[m_idx].get("bullets") or []) if str(b).strip()]
        m_norm_set = {_norm_text(b).lower() for b in m_bullets}
        t_bullets = [str(b).strip() for b in (t_role.get("bullets") or []) if str(b).strip()]
        changes: List[Dict[str, Any]] = []
        for b_idx, tb in enumerate(t_bullets):
            if _norm_text(tb).lower() in m_norm_set:
                continue
            has_same_slot = b_idx < len(m_bullets)
            changes.append({
                "tailored_bullet_index": b_idx,
                "master_bullet_index": b_idx if has_same_slot else None,
                "change_type": "modified" if has_same_slot else "added",
                "master_text": m_bullets[b_idx] if has_same_slot else "",
                "tailored_text": tb,
            })
        if changes:
            bullet_diffs.append({
                "role": str(t_role.get("role") or master_blocks[m_idx].get("role") or ""),
                "company": str(t_role.get("company") or master_blocks[m_idx].get("company") or ""),
                "master_exp_index": m_idx,
                "tailored_exp_index": t_idx,
                "changes": changes,
            })

    master_skills = list(profile.skills or [])
    master_exact = {_norm_text(s).lower() for s in master_skills}
    master_tokens: set[str] = set()
    for s in master_skills:
        master_tokens.update(normalize_skill_match_tokens(s))

    new_skills: List[Dict[str, str]] = []
    seen_new: set[str] = set()
    cats = list(record.skill_categories or [])
    if cats:
        for cat in cats:
            cat_name = str(cat.get("category") or "Core Skills").strip()
            for item in (cat.get("items") or []):
                clean = _norm_text(item)
                if clean and clean.lower() not in seen_new and not _skill_in_master(clean, master_tokens, master_exact):
                    seen_new.add(clean.lower())
                    new_skills.append({"skill": clean, "category": cat_name})
    else:
        for item in (record.highlighted_skills or []):
            clean = _norm_text(item)
            if clean and clean.lower() not in seen_new and not _skill_in_master(clean, master_tokens, master_exact):
                seen_new.add(clean.lower())
                new_skills.append({"skill": clean, "category": "Core Skills"})

    return {
        "resume_id": record.id,
        "summary_diff": summary_diff,
        "bullet_diffs": bullet_diffs,
        "new_skills": new_skills,
    }


def apply_promote_to_master(
    session: Session,
    profile: UserProfile,
    record: TailoredResume,
    *,
    promote_summary: bool,
    promoted_bullets: List[Dict[str, Any]],
    promoted_skills: List[Dict[str, str]],
) -> Dict[str, Any]:
    """Applies selected TailoredResume improvements onto UserProfile Master Resume."""
    sections = resolve_resume_sections(profile)
    master_blocks = [dict(b) for b in (profile.experience_blocks or []) if isinstance(b, dict)]
    tailored_blocks = [dict(b) for b in (record.tailored_experience or []) if isinstance(b, dict)]

    did_summary = False
    if promote_summary and _norm_text(record.tailored_summary):
        sections["summary"] = str(record.tailored_summary).strip()
        did_summary = True

    bullets_applied = 0
    for item in promoted_bullets:
        m_idx = item["master_exp_index"]
        t_idx = item["tailored_exp_index"]
        tb_idx = item["tailored_bullet_index"]
        mb_idx = item.get("master_bullet_index")
        mode = item.get("mode", "replace")
        if not (0 <= m_idx < len(master_blocks) and 0 <= t_idx < len(tailored_blocks)):
            continue
        t_bullets = list(tailored_blocks[t_idx].get("bullets") or [])
        if not (0 <= tb_idx < len(t_bullets)):
            continue
        new_text = str(t_bullets[tb_idx]).strip()
        if not new_text:
            continue
        m_bullets = list(master_blocks[m_idx].get("bullets") or [])
        if mode == "replace" and isinstance(mb_idx, int) and 0 <= mb_idx < len(m_bullets):
            m_bullets[mb_idx] = new_text
        elif _norm_text(new_text).lower() not in {_norm_text(b).lower() for b in m_bullets}:
            m_bullets.append(new_text)
        master_blocks[m_idx]["bullets"] = m_bullets
        tailored_blocks[t_idx]["original_bullets"] = list(m_bullets)
        bullets_applied += 1

    skills_applied = 0
    if promoted_skills:
        existing_cats = list(sections.get("skill_categories") or [])
        if not existing_cats:
            existing_cats = normalize_skill_categories(None, fallback_flat_skills=list(profile.skills or []), max_total_skills=80)
        existing_flat_lower = {_norm_text(s).lower() for s in (profile.skills or [])}
        cat_map = {str(c.get("category") or "").strip().lower(): c for c in existing_cats}
        for sk in promoted_skills:
            clean = _norm_text(sk.get("skill"))
            cat_name = _norm_text(sk.get("category")) or "Core Skills"
            if not clean or clean.lower() in existing_flat_lower:
                continue
            target_cat = cat_map.get(cat_name.lower())
            if target_cat is None:
                target_cat = {"category": cat_name, "items": []}
                existing_cats.append(target_cat)
                cat_map[cat_name.lower()] = target_cat
            target_cat["items"] = list(target_cat.get("items") or []) + [clean]
            existing_flat_lower.add(clean.lower())
            skills_applied += 1
        normalized_cats = normalize_skill_categories(existing_cats, max_categories=max(6, len(existing_cats)), max_total_skills=80)
        sections["skill_categories"] = normalized_cats
        profile.skills = flatten_skill_categories(normalized_cats, max_skills=80)

    profile.experience_blocks = master_blocks
    profile.resume_sections = sections
    profile.master_resume_text = synthesize_master_resume_text(profile, sections)
    record.tailored_experience = tailored_blocks
    record.updated_at = datetime.now(timezone.utc)
    session.add(profile)
    session.add(record)

    rescored = rescore_tracked_jobs_deterministic(session, list(profile.skills or [])) if skills_applied > 0 else 0
    session.commit()
    session.refresh(profile)
    session.refresh(record)
    logger.info(
        "[Promote] state=applied resume_id=%s summary=%s bullets=%s skills=%s rescored=%s",
        record.id,
        did_summary,
        bullets_applied,
        skills_applied,
        rescored,
    )
    return {
        "promoted_summary": did_summary,
        "promoted_bullets_count": bullets_applied,
        "promoted_skills_count": skills_applied,
        "rescored_jobs_count": rescored,
    }
