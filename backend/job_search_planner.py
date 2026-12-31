"""CLIFF Multi-Site AI Job Search Planner & Discovered Card Ranker.

Translates natural-language job discovery prompts into site-specific search URLs
and on-page DOM filter plans across Naukri, LinkedIn, Indeed, Foundit, Wellfound,
and Instahyre, and ranks discovered job cards against user intent and profile.
"""

from __future__ import annotations

import json
import logging
import re
import time
from typing import Any, Callable, Dict, List, Literal, Optional
from urllib.parse import quote, quote_plus, urlencode

from pydantic import BaseModel, ConfigDict, Field, field_validator

from ai_engine import _call_llm_json_with_telemetry

logger = logging.getLogger("cliff.job_search")

SupportedSite = Literal["naukri", "linkedin", "indeed", "foundit", "wellfound", "instahyre"]
WorkMode = Literal["remote", "hybrid", "onsite"]

SITE_LABELS: Dict[str, str] = {
    "naukri": "Naukri",
    "linkedin": "LinkedIn",
    "indeed": "Indeed",
    "foundit": "Foundit",
    "wellfound": "Wellfound",
    "instahyre": "Instahyre",
}

SITE_TAXONOMY_HINTS: Dict[str, str] = {
    "naukri": (
        "Naukri splits Healthcare & domain roles across TWO separate left-rail filters: "
        "Department (e.g. 'Healthcare & Life Sciences', 'Engineering - Software & QA', "
        "'Data Science & Analytics', 'Product Management', 'Operations') and Industry "
        "(e.g. 'Medical Services / Hospital', 'Pharmaceutical & Life Sciences', "
        "'Biotechnology', 'Medical Devices & Equipment', 'IT Services & Consulting'). "
        "For tech/analytics/ops/product roles AT healthcare companies, put the role in keywords "
        "and target healthcare in Industry (NOT Department). For clinical/medical/pharma roles, "
        "target Department 'Healthcare & Life Sciences' plus specific role keywords."
    ),
    "linkedin": (
        "LinkedIn uses keywords + location + Experience Level + Remote/Hybrid/On-site + "
        "Date Posted + Industry filters. Keep keywords concise (2-4 terms) so results stay broad."
    ),
    "indeed": "Indeed uses concise role/skill query (q), location (l), freshness (fromage), and Remote filter.",
    "foundit": "Foundit (Monster India) uses role keywords, location, experience range, and freshness.",
    "wellfound": "Wellfound focuses on startup tech, product, data, and operations roles.",
    "instahyre": "Instahyre focuses on India tech, product, data, and business roles.",
}


class JobSearchVertexError(RuntimeError):
    """Raised when Vertex AI fails during job search planning or ranking."""

    def __init__(self, detail: str, requested_model: Optional[str] = None):
        super().__init__(detail)
        self.detail = detail
        self.requested_model = requested_model


class JobSearchPlanRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: str = Field(..., min_length=3, max_length=500)
    sites: List[SupportedSite] = Field(default_factory=lambda: ["naukri", "linkedin"], min_length=1, max_length=6)
    use_profile_context: bool = True
    available_filters: Optional[Dict[str, Dict[str, List[str]]]] = None

    @field_validator("query")
    @classmethod
    def _strip_query(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 3:
            raise ValueError("Query must contain at least 3 non-whitespace characters.")
        return cleaned

    @field_validator("available_filters")
    @classmethod
    def _bound_available_filters(
        cls, value: Optional[Dict[str, Dict[str, List[str]]]]
    ) -> Optional[Dict[str, Dict[str, List[str]]]]:
        if value is None:
            return None
        bounded: Dict[str, Dict[str, List[str]]] = {}
        for site, groups in list(value.items())[:6]:
            if site not in SITE_LABELS or not isinstance(groups, dict):
                continue
            bounded[site] = {
                str(grp)[:80]: [str(lbl)[:80] for lbl in labels[:60]]
                for grp, labels in list(groups.items())[:15]
                if isinstance(labels, list)
            }
        return bounded


class SiteDomFilter(BaseModel):
    model_config = ConfigDict(extra="forbid")

    group: str = Field(..., min_length=1, max_length=80)
    labels: List[str] = Field(default_factory=list, max_length=10)


class ParsedSearchCriteria(BaseModel):
    model_config = ConfigDict(extra="forbid")

    keywords: List[str] = Field(default_factory=list, max_length=6)
    location: str = Field(default="", max_length=120)
    experience_min_years: Optional[int] = Field(default=None, ge=0, le=40)
    experience_max_years: Optional[int] = Field(default=None, ge=0, le=40)
    work_modes: List[WorkMode] = Field(default_factory=list, max_length=3)
    freshness_days: Optional[int] = Field(default=None, ge=1, le=60)
    industries: List[str] = Field(default_factory=list, max_length=6)
    departments: List[str] = Field(default_factory=list, max_length=6)
    company_types: List[str] = Field(default_factory=list, max_length=4)
    exclude_terms: List[str] = Field(default_factory=list, max_length=6)


class _LlmSiteOverride(BaseModel):
    site: str
    keywords: List[str] = Field(default_factory=list)
    dom_filters: List[SiteDomFilter] = Field(default_factory=list)
    notes: str = ""


class _LlmSearchPlanOutput(BaseModel):
    intent_summary: str
    parsed_criteria: ParsedSearchCriteria
    site_overrides: List[_LlmSiteOverride] = Field(default_factory=list)


class SiteSearchPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")

    site: SupportedSite
    label: str
    search_url: str
    dom_filters: List[SiteDomFilter] = Field(default_factory=list)
    notes: str = ""


class JobSearchPlanResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    intent_summary: str
    parsed_criteria: ParsedSearchCriteria
    site_plans: List[SiteSearchPlan]
    provider: str
    model: str


class DiscoveredJobCard(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str = Field(..., min_length=10, max_length=1000)
    site: SupportedSite
    title: str = Field(..., min_length=1, max_length=250)
    company: str = Field(default="", max_length=200)
    location: str = Field(default="", max_length=160)
    experience: str = Field(default="", max_length=80)
    salary: str = Field(default="", max_length=100)
    posted: str = Field(default="", max_length=80)
    skills: List[str] = Field(default_factory=list, max_length=20)
    snippet: str = Field(default="", max_length=600)

    @field_validator("url")
    @classmethod
    def _validate_http_url(cls, value: str) -> str:
        cleaned = value.strip()
        if not (cleaned.startswith("https://") or cleaned.startswith("http://")):
            raise ValueError("Job card URL must start with http:// or https://")
        return cleaned


class RankDiscoveredJobsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: str = Field(..., min_length=3, max_length=500)
    use_profile_context: bool = True
    cards: List[DiscoveredJobCard] = Field(..., min_length=1, max_length=25)


class _LlmRankedItem(BaseModel):
    index: int
    relevance_score: int = Field(..., ge=0, le=100)
    recommended: bool
    fit_reason: str = Field(..., max_length=220)


class _LlmRankOutput(BaseModel):
    rankings: List[_LlmRankedItem] = Field(default_factory=list)


class RankedDiscoveredJob(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str
    canonical_url: str
    relevance_score: int = Field(..., ge=0, le=100)
    recommended: bool
    already_tracked: bool
    fit_reason: str


class RankDiscoveredJobsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ranked_jobs: List[RankedDiscoveredJob]
    provider: str
    model: str


def _slugify_path(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (value or "").lower()).strip("-")
    return slug or "jobs"


def _join_keywords(keywords: List[str], limit: int = 3) -> str:
    cleaned = [k.strip() for k in keywords if k and k.strip()]
    return " ".join(cleaned[:limit]) or "jobs"


def _build_naukri_url(criteria: ParsedSearchCriteria, keywords: List[str]) -> str:
    kw_slug = _slugify_path(_join_keywords(keywords, limit=3))
    loc_slug = _slugify_path(criteria.location) if criteria.location.strip() else ""
    path = f"/{kw_slug}-jobs-in-{loc_slug}" if loc_slug else f"/{kw_slug}-jobs"
    params: Dict[str, Any] = {}
    if criteria.experience_min_years is not None:
        params["experience"] = criteria.experience_min_years
    if criteria.freshness_days is not None:
        for bucket in (1, 3, 7, 15, 30):
            if criteria.freshness_days <= bucket:
                params["jobAge"] = bucket
                break
    wfh_map = {"onsite": "0", "remote": "2", "hybrid": "3"}
    if criteria.work_modes:
        codes = [wfh_map[m] for m in criteria.work_modes if m in wfh_map]
        if codes:
            params["wfhType"] = codes[0]
    query_str = urlencode(params)
    return f"https://www.naukri.com{path}" + (f"?{query_str}" if query_str else "")


def _build_linkedin_url(criteria: ParsedSearchCriteria, keywords: List[str]) -> str:
    params: Dict[str, str] = {"keywords": _join_keywords(keywords, limit=4)}
    if criteria.location.strip():
        params["location"] = criteria.location.strip()
    if criteria.freshness_days is not None:
        params["f_TPR"] = f"r{criteria.freshness_days * 86400}"
    wt_map = {"onsite": "1", "remote": "2", "hybrid": "3"}
    if criteria.work_modes:
        wt_vals = [wt_map[m] for m in criteria.work_modes if m in wt_map]
        if wt_vals:
            params["f_WT"] = ",".join(wt_vals)
    return f"https://www.linkedin.com/jobs/search/?{urlencode(params)}"


def _build_indeed_url(criteria: ParsedSearchCriteria, keywords: List[str]) -> str:
    params: Dict[str, Any] = {"q": _join_keywords(keywords, limit=4)}
    if criteria.location.strip():
        params["l"] = criteria.location.strip()
    if criteria.freshness_days is not None:
        params["fromage"] = min(criteria.freshness_days, 30)
    if "remote" in criteria.work_modes:
        params["sc"] = "0kf:attr(DSQF7);"
    return f"https://in.indeed.com/jobs?{urlencode(params)}"


def _build_foundit_url(criteria: ParsedSearchCriteria, keywords: List[str]) -> str:
    params: Dict[str, Any] = {"query": _join_keywords(keywords, limit=4)}
    if criteria.location.strip():
        params["locations"] = criteria.location.strip()
    if criteria.experience_min_years is not None:
        hi = criteria.experience_max_years or (criteria.experience_min_years + 3)
        params["experienceRanges"] = f"{criteria.experience_min_years}~{hi}"
    if criteria.freshness_days is not None:
        params["jobFreshness"] = min(criteria.freshness_days, 30)
    return f"https://www.foundit.in/srp/results?{urlencode(params)}"


def _build_wellfound_url(criteria: ParsedSearchCriteria, keywords: List[str]) -> str:
    role_slug = _slugify_path(_join_keywords(keywords, limit=2))
    if criteria.location.strip():
        loc_slug = _slugify_path(criteria.location)
        return f"https://wellfound.com/role/l/{quote(role_slug)}/{quote(loc_slug)}"
    return f"https://wellfound.com/role/{quote(role_slug)}"


def _build_instahyre_url(criteria: ParsedSearchCriteria, keywords: List[str]) -> str:
    params: Dict[str, Any] = {"skills": _join_keywords(keywords, limit=3)}
    if criteria.location.strip():
        params["location"] = criteria.location.strip()
    if criteria.experience_min_years is not None:
        params["experience"] = criteria.experience_min_years
    return f"https://www.instahyre.com/search-jobs/?{urlencode(params, quote_via=quote_plus)}"


URL_BUILDERS: Dict[str, Callable[[ParsedSearchCriteria, List[str]], str]] = {
    "naukri": _build_naukri_url,
    "linkedin": _build_linkedin_url,
    "indeed": _build_indeed_url,
    "foundit": _build_foundit_url,
    "wellfound": _build_wellfound_url,
    "instahyre": _build_instahyre_url,
}


def _default_dom_filters(site: str, criteria: ParsedSearchCriteria) -> List[SiteDomFilter]:
    filters: List[SiteDomFilter] = []
    if site == "naukri":
        if criteria.industries:
            filters.append(SiteDomFilter(group="Industry", labels=criteria.industries[:4]))
        if criteria.departments:
            filters.append(SiteDomFilter(group="Department", labels=criteria.departments[:3]))
        if criteria.company_types:
            filters.append(SiteDomFilter(group="Company type", labels=criteria.company_types[:3]))
    elif site == "linkedin":
        if criteria.industries:
            filters.append(SiteDomFilter(group="Industry", labels=criteria.industries[:3]))
    elif site == "foundit":
        if criteria.industries:
            filters.append(SiteDomFilter(group="Industry", labels=criteria.industries[:3]))
    return filters


def _summarize_profile(profile: Optional[Dict[str, Any]]) -> str:
    if not profile:
        return "No candidate profile context provided."
    skills = ", ".join((profile.get("skills") or [])[:20])
    return (
        f"Candidate Name: {profile.get('name') or 'Unknown'}\n"
        f"Location: {profile.get('location') or 'Unspecified'}\n"
        f"Skills: {skills or 'None listed'}\n"
        f"Summary: {(profile.get('summary') or '')[:300]}"
    )


def plan_job_search(
    payload: JobSearchPlanRequest,
    profile_context: Optional[Dict[str, Any]] = None,
    request_id: str = "-",
) -> JobSearchPlanResponse:
    """Uses Vertex AI Gemini to translate natural language into multi-site search plans."""
    t0 = time.perf_counter()
    unique_sites: List[SupportedSite] = list(dict.fromkeys(payload.sites))
    taxonomy_block = "\n".join(f"- {s}: {SITE_TAXONOMY_HINTS[s]}" for s in unique_sites)
    live_filters_block = (
        json.dumps(payload.available_filters, ensure_ascii=False)
        if payload.available_filters
        else "None"
    )
    system_instruction = (
        "You are CLIFF's Job Search Planner. Convert a user's natural-language job search request "
        "into clean, high-precision structured search criteria and per-site filter overrides.\n"
        "RULES:\n"
        "- Never dump long sentences into keywords; keep keywords to 1-3 crisp role/skill phrases.\n"
        "- Separate domain/industry from functional role (e.g. 'healthcare data analyst' -> "
        "keywords: ['Data Analyst'], industries: ['Medical Services / Hospital', 'Pharmaceutical & Life Sciences']).\n"
        "- If the user asks for clinical/medical roles (nurse, doctor, clinical research, pharmacovigilance, "
        "medical coding), put the exact clinical role in keywords AND include 'Healthcare & Life Sciences' in departments.\n"
        "- If live on-page filter labels are provided, choose exact matching labels from them.\n"
        "- Only fill location/experience/freshness when explicitly asked or clearly implied by profile.\n"
        f"SITE TAXONOMY:\n{taxonomy_block}"
    )
    prompt = (
        f"USER REQUEST: {payload.query}\n"
        f"TARGET SITES: {', '.join(unique_sites)}\n"
        f"CANDIDATE PROFILE CONTEXT:\n{_summarize_profile(profile_context if payload.use_profile_context else None)}\n"
        f"LIVE ON-PAGE FILTER LABELS (optional): {live_filters_block}"
    )

    logger.info(
        "[JobSearchPlan] state=planning request_id=%s sites=%s use_profile=%s query_len=%s",
        request_id,
        unique_sites,
        payload.use_profile_context,
        len(payload.query),
    )
    parsed_raw, telemetry = _call_llm_json_with_telemetry(
        prompt=prompt,
        system_instruction=system_instruction,
        operation="plan_job_search",
        response_schema=_LlmSearchPlanOutput,
        temperature=0.1,
        allow_heuristic_fallback=False,
    )
    if not parsed_raw:
        err_msg = telemetry.get("error") or "Vertex AI returned empty search plan"
        logger.error(
            "[JobSearchPlan] state=vertex_error request_id=%s requested_model=%s error=%s",
            request_id,
            telemetry.get("requested_model"),
            err_msg,
        )
        raise JobSearchVertexError(err_msg, requested_model=telemetry.get("requested_model"))

    llm_out = _LlmSearchPlanOutput.model_validate(parsed_raw)
    overrides_by_site = {ov.site.lower(): ov for ov in llm_out.site_overrides}
    site_plans: List[SiteSearchPlan] = []
    for site in unique_sites:
        override = overrides_by_site.get(site)
        site_keywords = (override.keywords if override and override.keywords else llm_out.parsed_criteria.keywords)
        dom_filters = (
            override.dom_filters
            if override and override.dom_filters
            else _default_dom_filters(site, llm_out.parsed_criteria)
        )
        search_url = URL_BUILDERS[site](llm_out.parsed_criteria, site_keywords)
        site_plans.append(
            SiteSearchPlan(
                site=site,
                label=SITE_LABELS[site],
                search_url=search_url,
                dom_filters=dom_filters,
                notes=(override.notes if override else "").strip()[:240],
            )
        )

    duration_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    logger.info(
        "[JobSearchPlan] state=completed request_id=%s sites=%s duration_ms=%.1f model=%s",
        request_id,
        unique_sites,
        duration_ms,
        telemetry.get("model"),
    )
    return JobSearchPlanResponse(
        intent_summary=llm_out.intent_summary.strip()[:300],
        parsed_criteria=llm_out.parsed_criteria,
        site_plans=site_plans,
        provider=telemetry.get("provider") or "vertex_ai",
        model=telemetry.get("model") or telemetry.get("requested_model") or "unknown",
    )


def rank_discovered_jobs(
    payload: RankDiscoveredJobsRequest,
    canonicalize_url: Callable[[str], str],
    existing_canonical_urls: set[str],
    profile_context: Optional[Dict[str, Any]] = None,
    request_id: str = "-",
) -> RankDiscoveredJobsResponse:
    """Scores and ranks discovered job cards against natural-language intent and profile."""
    t0 = time.perf_counter()
    compact_cards = [
        {
            "index": idx,
            "site": card.site,
            "title": card.title,
            "company": card.company,
            "location": card.location,
            "experience": card.experience,
            "salary": card.salary,
            "posted": card.posted,
            "skills": card.skills[:10],
            "snippet": card.snippet[:260],
        }
        for idx, card in enumerate(payload.cards)
    ]
    system_instruction = (
        "You are CLIFF's Job Discovery Ranker. Score each discovered job card (0-100) "
        "strictly against the user's natural-language search intent and optional candidate profile. "
        "Penalize domain mismatches (e.g. generic BPO/sales/RCM when user asked for analytics/clinical/engineering). "
        "Return one ranking item per input index with a concise, factual 1-sentence fit_reason."
    )
    prompt = (
        f"USER SEARCH INTENT: {payload.query}\n"
        f"CANDIDATE PROFILE:\n{_summarize_profile(profile_context if payload.use_profile_context else None)}\n"
        f"DISCOVERED JOB CARDS:\n{json.dumps(compact_cards, ensure_ascii=False)}"
    )

    logger.info(
        "[JobSearchRank] state=ranking request_id=%s card_count=%s use_profile=%s",
        request_id,
        len(payload.cards),
        payload.use_profile_context,
    )
    parsed_raw, telemetry = _call_llm_json_with_telemetry(
        prompt=prompt,
        system_instruction=system_instruction,
        operation="rank_discovered_jobs",
        response_schema=_LlmRankOutput,
        temperature=0.1,
        allow_heuristic_fallback=False,
    )
    if not parsed_raw:
        err_msg = telemetry.get("error") or "Vertex AI returned empty ranking"
        logger.error(
            "[JobSearchRank] state=vertex_error request_id=%s requested_model=%s error=%s",
            request_id,
            telemetry.get("requested_model"),
            err_msg,
        )
        raise JobSearchVertexError(err_msg, requested_model=telemetry.get("requested_model"))

    llm_out = _LlmRankOutput.model_validate(parsed_raw)
    by_idx = {item.index: item for item in llm_out.rankings}
    ranked_jobs: List[RankedDiscoveredJob] = []
    for idx, card in enumerate(payload.cards):
        canon = canonicalize_url(card.url)
        item = by_idx.get(idx)
        score = max(0, min(100, int(item.relevance_score))) if item else 50
        ranked_jobs.append(
            RankedDiscoveredJob(
                url=card.url,
                canonical_url=canon,
                relevance_score=score,
                recommended=bool(item.recommended) if item else score >= 70,
                already_tracked=canon in existing_canonical_urls,
                fit_reason=(item.fit_reason.strip() if item else "Matches search query.")[:220],
            )
        )

    ranked_jobs.sort(key=lambda r: r.relevance_score, reverse=True)
    duration_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    logger.info(
        "[JobSearchRank] state=completed request_id=%s card_count=%s duration_ms=%.1f model=%s",
        request_id,
        len(ranked_jobs),
        duration_ms,
        telemetry.get("model"),
    )
    return RankDiscoveredJobsResponse(
        ranked_jobs=ranked_jobs,
        provider=telemetry.get("provider") or "vertex_ai",
        model=telemetry.get("model") or telemetry.get("requested_model") or "unknown",
    )
