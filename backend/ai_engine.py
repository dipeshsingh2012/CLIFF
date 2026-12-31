"""CLIFF AI Engine.

Provides resilient intelligence extraction, resume tailoring, cover letter generation,
ATS answer synthesis, and job-anchored theoretical LMS module authoring.

Architecture:
- Primary Provider: Google Vertex AI Gemini (IAM / ADC keyless authentication; Gemini 3 Flash + Gemini 3.1 Pro).
- Safety Net: Deterministic domain-specific heuristics ensuring 100% service availability
  even under total network partition or upstream LLM rate-limiting.
"""

import os
import re
import json
import time
import logging
from typing import List, Dict, Any, Optional, Type
from dotenv import load_dotenv
from pydantic import BaseModel

from resume_normalizer import (
    canonicalize_and_dedupe_skills,
    canonicalize_skill,
    group_flat_skills_into_categories,
    is_present_date,
    normalize_resume_date,
    normalize_skill_match_tokens,
    normalize_tailored_resume,
)
from resume_schemas import ResumeSchema
from llm_telemetry import resolve_model_route, trace_llm_attempt

load_dotenv()

logger = logging.getLogger("cliff.ai")

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
GCP_PROJECT_ID = os.getenv("GCP_PROJECT_ID", "cliff-512020")
GCP_REGION = os.getenv("GCP_REGION", "global")
EXTRACT_MODEL = os.getenv("EXTRACT_MODEL") or os.getenv("GEMINI_MODEL") or "gemini-3-flash"
DRAFT_MODEL = os.getenv("DRAFT_MODEL") or os.getenv("GEMINI_MODEL") or "gemini-3-flash"
PRO_MODEL = os.getenv("PRO_MODEL") or os.getenv("GEMINI_PRO_MODEL") or "gemini-3.1-pro"
USE_VERTEX_AI = os.getenv("USE_VERTEX_AI", "true").lower() in ("true", "1", "yes")

_PRO_OPERATIONS = {
    "tailor_resume",
    "refine_resume_bullet",
    "generate_cover_letter",
    "generate_job_learning_module",
    "review_master_resume_ai",
}

BANNED_AI_PHRASES = (
    "i admire your mission",
    "i am thrilled to apply",
    "i was excited to see",
    "impactful",
    "at scale",
    "aligns directly",
    "delve",
    "testament",
    "fast-paced environment",
    "leveraged",
    "spearheaded",
    "passionate about",
    "cutting-edge",
)

HUMAN_TONE_RULES = (
    "STRICT HUMAN-TONE & ANTI-CLICHE RULES:\n"
    "- NEVER use any of these banned phrases (case-insensitive): "
    + ", ".join(f'"{p}"' for p in BANNED_AI_PHRASES)
    + ".\n"
    "- Specificity over flattery: pair 1 concrete detail from the JD with 1 specific technical decision or metric from the candidate's resume.\n"
    "- Write in a direct, peer-to-peer conversational tone—how a sharp engineer or operator explains their work over coffee.\n"
    "- Vary sentence length and avoid repetitive 'In my previous role, I...' openers.\n"
    "- NEVER invent metrics, employers, projects, or tools not explicitly present in the candidate's resume."
)

COMMON_HARD_SKILLS = [
    "Python", "JavaScript", "TypeScript", "Java", "C++", "C#", "Go", "Rust", "Ruby", "PHP", "Swift", "Kotlin", "Scala",
    "FastAPI", "Django", "Flask", "React", "Next.js", "Vue.js", "Angular", "Node.js", "Express", "Spring Boot",
    "HTML5", "CSS3", "Tailwind CSS", "Sass", "GraphQL", "REST APIs", "gRPC", "WebSockets",
    "SQL", "PostgreSQL", "MySQL", "SQLite", "MongoDB", "Redis", "Cassandra", "DynamoDB", "Elasticsearch",
    "Docker", "Kubernetes", "AWS", "Google Cloud", "GCP", "Azure", "Terraform", "CI/CD", "GitHub Actions", "Jenkins",
    "Linux", "Git", "Microservices", "System Design", "Distributed Systems", "Kafka", "RabbitMQ",
    "OpenAI API", "Google Gemini API", "LLMs", "RAG", "LangChain", "Vector Databases", "ChromaDB", "Pinecone",
    "Machine Learning", "Deep Learning", "PyTorch", "TensorFlow", "Pandas", "NumPy", "Scikit-Learn",
    "Agile", "Scrum", "Test-Driven Development", "TDD", "Unit Testing", "Jest", "Pytest", "Cypress"
]

COMMON_SOFT_SKILLS = [
    "Cross-functional Collaboration", "Communication", "Technical Leadership", "Mentorship",
    "Problem Solving", "Strategic Thinking", "Agile Execution", "Time Management",
    "Stakeholder Management", "Adaptability", "Ownership", "Critical Thinking"
]

_client = None


def get_genai_client():
    """Initializes and caches the Google GenAI client using Vertex AI or Developer API Key."""
    global _client
    if _client is not None:
        return _client

    from google import genai

    if USE_VERTEX_AI and GCP_PROJECT_ID:
        try:
            logger.info(f"[AI Engine] Initializing Vertex AI client (project={GCP_PROJECT_ID}, location={GCP_REGION})")
            _client = genai.Client(vertexai=True, project=GCP_PROJECT_ID, location=GCP_REGION)
            return _client
        except Exception as e:
            logger.warning(f"[AI Engine] Vertex AI client initialization failed: {e}")

    if GEMINI_API_KEY:
        try:
            logger.info("[AI Engine] Initializing Gemini Developer API Key client")
            _client = genai.Client(api_key=GEMINI_API_KEY)
            return _client
        except Exception as e:
            logger.warning(f"[AI Engine] Gemini API Key client initialization failed: {e}")

    return None


def _safe_parse_json(raw_text: str) -> Optional[dict]:
    """Resiliently parses and sanitizes JSON emitted by LLMs.
    
    Handles markdown code fences, trailing commas, and newline-separated properties.
    """
    if not raw_text or not raw_text.strip():
        return None
    text = raw_text.strip()

    # 1. Strip markdown fences if present
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text).strip()

    # 2. Direct parse attempt
    try:
        return json.loads(text)
    except Exception:
        pass

    # 3. Extract outermost JSON structure
    match = re.search(r"(\{[\s\S]*\}|\[[\s\S]*\])", text)
    if match:
        candidate = match.group(1).strip()
        try:
            return json.loads(candidate)
        except Exception:
            pass

        # 4. Strip trailing commas before closing braces/brackets
        no_trailing = re.sub(r",\s*([\]}])", r"\1", candidate)
        try:
            return json.loads(no_trailing)
        except Exception:
            pass

        # 5. Repair missing commas between newline-delimited properties
        repaired = re.sub(r"([0-9]|true|false|null|\"|\]|\})\s*\n\s*(\"|\{|\[)", r"\1,\n\2", no_trailing)
        try:
            return json.loads(repaired)
        except Exception as final_exc:
            logger.warning("[AI Engine] state=json_repair_failed error=%s snippet=%s", final_exc, text[:120])

    return None


# Vertex AI Gemini standard pricing (USD per 1M tokens: (input_<=200k, output_<=200k, input_>200k, output_>200k))
USD_TO_INR_RATE = float(os.getenv("USD_TO_INR_RATE", "86.0"))
_GEMINI_PRICING_PER_1M: Dict[str, tuple[float, float, float, float]] = {
    "gemini-3.1-pro": (2.00, 12.00, 4.00, 18.00),
    "gemini-3-pro": (2.00, 12.00, 4.00, 18.00),
    "gemini-3-flash": (0.50, 3.00, 0.50, 3.00),
    "gemini-2.5-pro": (1.25, 10.00, 2.50, 15.00),
    "gemini-2.5-flash-lite": (0.10, 0.40, 0.10, 0.40),
    "gemini-2.5-flash": (0.30, 2.50, 0.30, 2.50),
    "gemini-2.0-flash": (0.10, 0.40, 0.10, 0.40),
}


def estimate_token_cost_usd(model_name: str, prompt_tokens: int, output_tokens: int) -> float:
    """Estimates Vertex AI Gemini USD cost from model name and input/output token counts."""
    if not model_name or model_name == "heuristic":
        return 0.0
    m = model_name.lower().strip()
    rates = None
    for prefix, r in _GEMINI_PRICING_PER_1M.items():
        if prefix in m:
            rates = r
            break
    if rates is None:
        rates = (1.25, 10.00, 2.50, 15.00) if "pro" in m else (0.30, 2.50, 0.30, 2.50)
    in_rate, out_rate = (rates[2], rates[3]) if prompt_tokens > 200_000 else (rates[0], rates[1])
    cost = (max(0, int(prompt_tokens)) * in_rate + max(0, int(output_tokens)) * out_rate) / 1_000_000.0
    return round(cost, 6)


def _extract_usage_counts(response: Any) -> tuple[int, int]:
    """Safely extracts (prompt_token_count, candidates_token_count) from a GenAI response."""
    usage = getattr(response, "usage_metadata", None)
    if not usage:
        return 0, 0
    prompt_toks = int(getattr(usage, "prompt_token_count", 0) or 0)
    cand_toks = int(getattr(usage, "candidates_token_count", 0) or 0)
    return prompt_toks, cand_toks


def _call_llm_json_with_telemetry(
    prompt: str,
    system_instruction: str = "",
    operation: str = "ai_task",
    response_schema: Optional[Type[BaseModel]] = None,
    model_override: Optional[str] = None,
    thinking_level: Optional[str] = None,
    temperature: float = 0.2,
    allow_heuristic_fallback: bool = True,
) -> tuple[Optional[dict], Dict[str, Any]]:
    """Unified LLM execution gateway returning (parsed_json, telemetry_dict)."""
    requested_model = model_override or (
        PRO_MODEL if operation in _PRO_OPERATIONS and PRO_MODEL != DRAFT_MODEL else DRAFT_MODEL
    )
    telemetry: Dict[str, Any] = {
        "model": None,
        "requested_model": requested_model,
        "provider": "heuristic" if allow_heuristic_fallback else "vertex_error",
        "error": None,
        "latency_ms": 0.0,
        "prompt_token_count": 0,
        "candidates_token_count": 0,
    }
    client = get_genai_client()
    if not client:
        telemetry["error"] = (
            f"Vertex AI client unavailable (USE_VERTEX_AI={USE_VERTEX_AI}, "
            f"project={GCP_PROJECT_ID}, location={GCP_REGION})"
        )
        if allow_heuristic_fallback:
            logger.info("[AI Engine] provider=heuristic operation=%s state=fallback reason=no_client", operation)
        else:
            logger.error(
                "[AI Engine] provider=vertex_error operation=%s requested_model=%s error=%s",
                operation,
                requested_model,
                telemetry["error"],
            )
        return None, telemetry

    from google.genai import types
    if model_override:
        models_to_try = [model_override]
    else:
        routed_model, policy_fallbacks = resolve_model_route(operation, requested_model)
        default_chain = (
            [PRO_MODEL, DRAFT_MODEL]
            if operation in _PRO_OPERATIONS and PRO_MODEL != DRAFT_MODEL
            else [DRAFT_MODEL]
        )
        models_to_try = list(dict.fromkeys([routed_model, *policy_fallbacks, *default_chain]))

    last_error = "No response from Vertex AI Gemini"
    total_duration_ms = 0.0
    for attempt_idx, model_name in enumerate(models_to_try):
        start_time = time.perf_counter()
        try:
            with trace_llm_attempt(
                operation=operation,
                model_name=model_name,
                attempt_index=attempt_idx,
                prompt=prompt,
            ) as span:
                config_kwargs: Dict[str, Any] = {
                    "response_mime_type": "application/json",
                    "system_instruction": system_instruction or "You are CLIFF, an expert career intelligence AI. Return valid, well-formed JSON only.",
                    "temperature": temperature,
                }
                if response_schema is not None:
                    config_kwargs["response_schema"] = response_schema
                if thinking_level:
                    config_kwargs["thinking_config"] = types.ThinkingConfig(
                        thinking_level=thinking_level.upper()
                    )
                response = client.models.generate_content(
                    model=model_name,
                    contents=prompt,
                    config=types.GenerateContentConfig(**config_kwargs),
                )
                duration_ms = (time.perf_counter() - start_time) * 1000.0
                total_duration_ms += duration_ms
                prompt_toks, cand_toks = _extract_usage_counts(response)
                if response.text:
                    parsed = _safe_parse_json(response.text)
                    if parsed is not None:
                        if response_schema is not None:
                            try:
                                parsed = response_schema.model_validate(parsed).model_dump()
                            except Exception as val_exc:
                                logger.warning(
                                    "[AI Engine] provider=vertex_gemini model=%s operation=%s state=schema_validation_warning error=%s",
                                    model_name,
                                    operation,
                                    val_exc,
                                )
                        span.record_output(
                            output=response.text[:4000],
                            prompt_tokens=prompt_toks,
                            completion_tokens=cand_toks,
                            total_tokens=prompt_toks + cand_toks,
                        )
                        est_cost_usd = estimate_token_cost_usd(model_name, prompt_toks, cand_toks)
                        est_cost_inr = round(est_cost_usd * USD_TO_INR_RATE, 4)
                        telemetry = {
                            "model": model_name,
                            "requested_model": requested_model,
                            "provider": "vertex_gemini",
                            "error": None,
                            "latency_ms": round(duration_ms, 1),
                            "prompt_token_count": prompt_toks,
                            "candidates_token_count": cand_toks,
                            "estimated_cost_usd": est_cost_usd,
                            "estimated_cost_inr": est_cost_inr,
                            "trace_id": span.trace_id,
                        }
                        logger.info(
                            "[AI Engine] provider=vertex_gemini model=%s operation=%s duration_ms=%.1f prompt_tokens=%s cand_tokens=%s est_cost_inr=₹%.4f trace_id=%s",
                            model_name,
                            operation,
                            duration_ms,
                            prompt_toks,
                            cand_toks,
                            est_cost_inr,
                            span.trace_id,
                        )
                        return parsed, telemetry
                    last_error = f"JSON parse failed for model {model_name}"
                    span.status = "parse_error"
                    span.error_type = "JSONParseError"
                    span.error_message = last_error
                    logger.warning(
                        "[AI Engine] provider=vertex_gemini model=%s operation=%s state=json_parse_failed snippet=%s",
                        model_name,
                        operation,
                        response.text[:160],
                    )
                else:
                    last_error = f"Empty response text from model {model_name}"
                    span.status = "empty_response"
                    span.error_message = last_error
        except Exception as exc:
            duration_ms = (time.perf_counter() - start_time) * 1000.0
            total_duration_ms += duration_ms
            last_error = str(exc)
            logger.warning(
                "[AI Engine] provider=vertex_error model=%s operation=%s duration_ms=%.1f error=%s",
                model_name,
                operation,
                duration_ms,
                exc,
            )

    telemetry["latency_ms"] = round(total_duration_ms, 1)
    telemetry["error"] = last_error
    if allow_heuristic_fallback:
        logger.info("[AI Engine] provider=heuristic operation=%s state=fallback", operation)
    else:
        logger.error(
            "[AI Engine] provider=vertex_error operation=%s requested_model=%s duration_ms=%.1f error=%s",
            operation,
            requested_model,
            total_duration_ms,
            last_error,
        )
    return None, telemetry


def _call_llm_json(
    prompt: str,
    system_instruction: str = "",
    operation: str = "ai_task",
    response_schema: Optional[Type[BaseModel]] = None,
) -> Optional[dict]:
    """Unified LLM execution gateway returning parsed JSON or None for heuristic fallback."""
    parsed, _ = _call_llm_json_with_telemetry(
        prompt=prompt,
        system_instruction=system_instruction,
        operation=operation,
        response_schema=response_schema,
    )
    return parsed


def _heuristic_skill_extraction(text: str) -> Dict[str, Any]:
    """Fallback parser extracting skills, seniority level, workplace type, and duties via regex."""
    text_lower = text.lower()
    found_hard = []
    for skill in COMMON_HARD_SKILLS:
        pattern = r'\b' + re.escape(skill.lower()) + r'\b'
        if re.search(pattern, text_lower):
            found_hard.append(skill)

    found_soft = []
    for skill in COMMON_SOFT_SKILLS:
        pattern = r'\b' + re.escape(skill.lower()) + r'\b'
        if re.search(pattern, text_lower):
            found_soft.append(skill)
    if not found_soft:
        if "lead" in text_lower or "mentor" in text_lower:
            found_soft.append("Technical Leadership")
        if "team" in text_lower or "cross-functional" in text_lower:
            found_soft.append("Cross-functional Collaboration")
        if "solve" in text_lower or "architect" in text_lower:
            found_soft.append("Problem Solving")

    # Determine experience level
    level = "Mid-Senior"
    if re.search(r'\b(entry|junior|intern|associate|0-2|1-2 years)\b', text_lower):
        level = "Entry / Junior"
    elif re.search(r'\b(staff|principal|director|head of|vp|architect)\b', text_lower):
        level = "Staff / Principal"
    elif re.search(r'\b(senior|sr\.|5\+|6\+|7\+|8\+ years)\b', text_lower):
        level = "Senior"
    elif re.search(r'\b(mid|3-5|2-4 years)\b', text_lower):
        level = "Mid-Level"

    # Responsibilities extraction
    responsibilities = []
    for line in text.split("\n"):
        cleaned = line.strip(" -•*>\t")
        if 25 < len(cleaned) < 180:
            if any(cleaned.lower().startswith(w) for w in ["build", "design", "develop", "lead", "architect", "collaborate", "create", "drive", "manage", "maintain", "scale"]):
                responsibilities.append(cleaned)
                if len(responsibilities) >= 4:
                    break

    if not responsibilities:
        responsibilities = [
            "Architect and maintain high-performance software and scalable systems.",
            "Collaborate with cross-functional engineering, product, and design teams.",
            "Write robust, testable, and maintainable code adhering to industry best practices."
        ]

    first_few_sentences = [s.strip() for s in text.replace("\n", " ").split(".") if len(s.strip()) > 30]
    summary = ". ".join(first_few_sentences[:2]) + "." if first_few_sentences else "Exciting engineering role focusing on high-impact scalable services."

    # Salary extraction
    salary = ""
    salary_match = re.search(r'(\$\d{2,3}(?:,\d{3})*(?:\s*-\s*\$\d{2,3}(?:,\d{3})*)?(?:\s*(?:k|usd|per year|\/yr))?)', text, re.IGNORECASE)
    if salary_match:
        salary = salary_match.group(1)

    # Workplace type
    workplace = ""
    if re.search(r'\b(remote|work from home|wfh|100% remote|anywhere|distributed)\b', text_lower):
        workplace = "Remote"
    elif re.search(r'\b(hybrid|flexible schedule|days? in office|in-office \d days?)\b', text_lower):
        workplace = "Hybrid"
    elif re.search(r'\b(on-site|onsite|in-office|in office)\b', text_lower):
        workplace = "On-site"

    return {
        "extracted_hard_skills": sorted(list(set(found_hard))),
        "extracted_soft_skills": sorted(list(set(found_soft))),
        "experience_level_required": level,
        "role_responsibilities": responsibilities,
        "summary": summary,
        "salary_range": salary,
        "workplace_type": workplace
    }


MAX_JD_PROMPT_CHARS = 16000

_LINKEDIN_CHROME_CUTOFF_RE = re.compile(
    r"(?im)^(?:set alert for similar jobs|job search (?:faster|smarter) with premium|more jobs|see more jobs like this|looking for talent\??|linkedin corporation\s*©|select language)$"
)


def _strip_jd_chrome(raw_description: str) -> str:
    """Strips trailing LinkedIn page chrome (upsells, related jobs, footer) before LLM prompts."""
    if not raw_description:
        return ""
    match = _LINKEDIN_CHROME_CUTOFF_RE.search(raw_description)
    return raw_description[:match.start()].strip() if match else raw_description.strip()


def extract_posting_listed_skills(raw_description: str) -> List[str]:
    """Deterministically extracts LinkedIn's explicit 'Skills: a, b, c' line from a job description."""
    if not raw_description:
        return []
    match = re.search(r"(?im)^skills:\s*(.+)$", raw_description)
    if not match or "," not in match.group(1):
        return []
    skills: List[str] = []
    seen: set[str] = set()
    for part in match.group(1).split(","):
        cleaned = re.sub(r"\s+", " ", part.strip())
        if not cleaned or len(cleaned) > 80:
            continue
        canon = canonicalize_skill(cleaned) or cleaned
        key = canon.lower()
        if key not in seen:
            seen.add(key)
            skills.append(canon)
    return skills


def merge_posting_skills(extracted_hard: List[str], posting_skills: List[str]) -> List[str]:
    """Merges explicit posting skills into extracted_hard without token-level duplicates."""
    merged = list(extracted_hard or [])
    existing_tokens: set[str] = set()
    for skill in merged:
        existing_tokens.update(normalize_skill_match_tokens(skill))
    for skill in posting_skills or []:
        tokens = normalize_skill_match_tokens(skill)
        if tokens and not (tokens & existing_tokens):
            merged.append(skill)
            existing_tokens.update(tokens)
    return merged


def compute_skill_match(
    extracted_hard: List[str],
    extracted_soft: List[str],
    candidate_skills: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Matches extracted JD hard skills against candidate skills using canonical token intersection."""
    candidate_tokens: set[str] = set()
    for skill in candidate_skills or []:
        candidate_tokens.update(normalize_skill_match_tokens(skill))

    matched_skills: List[str] = []
    missing_skills: List[str] = []
    for req in extracted_hard or []:
        req_tokens = normalize_skill_match_tokens(req)
        if req_tokens and (req_tokens & candidate_tokens):
            matched_skills.append(req)
        else:
            missing_skills.append(req)

    if extracted_hard or extracted_soft:
        hard_match_ratio = len(matched_skills) / max(len(extracted_hard), 1)
        base_score = int(hard_match_ratio * 80)
        soft_bonus = min(20, len(extracted_soft) * 5)
        match_score = min(98, max(25, base_score + soft_bonus))
    else:
        match_score = 75

    return {
        "matched_skills": sorted(list(set(matched_skills))),
        "missing_skills": sorted(list(set(missing_skills))),
        "match_score": match_score,
    }


def parse_job_intelligence(raw_description: str, title: str = "", company: str = "", candidate_skills: Optional[List[str]] = None) -> Dict[str, Any]:
    """Extracts required skills, experience level, summary, and computes match score against candidate skills."""
    if candidate_skills is None:
        candidate_skills = []

    posting_skills = extract_posting_listed_skills(raw_description)
    cleaned_jd = _strip_jd_chrome(raw_description)

    prompt = f"""
Analyze this job description for position "{title}" at "{company}".
Job Description:
\"\"\"{cleaned_jd[:MAX_JD_PROMPT_CHARS]}\"\"\"

User's Profile Skills:
{json.dumps(candidate_skills)}

Return a strict JSON object with:
{{
  "extracted_hard_skills": ["list", "of", "technologies", "tools", "languages"],
  "extracted_soft_skills": ["list", "of", "soft", "skills"],
  "experience_level_required": "Entry / Junior" | "Mid-Level" | "Senior" | "Staff / Principal",
  "role_responsibilities": ["3-5 clear bullet points of core duties"],
  "summary": "Concise 2-sentence summary of the role and mission",
  "salary_range": "e.g. $150,000 - $180,000 or empty string if not listed",
  "workplace_type": "Remote" | "Hybrid" | "On-site" | ""
}}
"""
    result = _call_llm_json(prompt, operation="parse_job_intelligence")
    if not result:
        result = _heuristic_skill_extraction(cleaned_jd or raw_description)
    else:
        if not result.get("workplace_type"):
            heuristic_data = _heuristic_skill_extraction(cleaned_jd or raw_description)
            result["workplace_type"] = heuristic_data.get("workplace_type", "")

    extracted_hard = merge_posting_skills(result.get("extracted_hard_skills", []), posting_skills)
    result["extracted_hard_skills"] = extracted_hard
    extracted_soft = result.get("extracted_soft_skills", [])
    match_result = compute_skill_match(extracted_hard, extracted_soft, candidate_skills)
    result.update(match_result)

    logger.info(
        "[AI Engine] state=skill_match_computed title=%s posting_skills=%d matched=%d missing=%d score=%d",
        title,
        len(posting_skills),
        len(result["matched_skills"]),
        len(result["missing_skills"]),
        result["match_score"],
    )
    return result


def _validate_gap_opportunity_item(
    item: Dict[str, Any],
    experience_blocks: List[Dict[str, Any]],
    project_blocks: List[Dict[str, Any]],
    profile_summary: str,
) -> Optional[Dict[str, Any]]:
    """Validates one LLM-proposed gap insertion against actual Master Resume indices."""
    skill = str(item.get("skill") or "").strip()
    target_type = str(item.get("target_type") or "").strip().lower()
    if not skill or target_type not in ("experience", "project", "summary", "skills"):
        return None

    target_index = item.get("target_index")
    bullet_index = item.get("existing_bullet_index")
    target_label = str(item.get("target_label") or "").strip()

    if target_type in ("experience", "project"):
        blocks = experience_blocks if target_type == "experience" else project_blocks
        if not isinstance(target_index, int) or not (0 <= target_index < len(blocks)):
            return None
        block = blocks[target_index]
        bullets = block.get("bullets") or []
        if not isinstance(bullet_index, int) or not (0 <= bullet_index < len(bullets)):
            bullet_index = None
        if not target_label:
            role = block.get("role") or block.get("title") or block.get("name") or f"{target_type.title()} #{target_index + 1}"
            company = block.get("company") or ""
            target_label = f"{role} @ {company}".strip(" @") if company else str(role)
    elif target_type == "summary":
        if not profile_summary.strip():
            return None
        target_index = None
        bullet_index = None
        target_label = target_label or "Executive Summary"
    else:
        target_index = None
        bullet_index = None
        target_label = target_label or "Core Skills Matrix"

    confidence = str(item.get("confidence") or "medium").strip().lower()
    if confidence not in ("high", "medium"):
        confidence = "medium"

    return {
        "skill": skill,
        "confidence": confidence,
        "target_type": target_type,
        "target_index": target_index,
        "target_label": target_label,
        "existing_bullet_index": bullet_index,
        "existing_text": str(item.get("existing_text") or "").strip()[:320],
        "proposed_angle": str(item.get("proposed_angle") or "").strip()[:400],
        "clarifying_question": str(item.get("clarifying_question") or "").strip()[:280],
    }


def analyze_skill_gap_opportunities(
    job_title: str,
    company: str,
    raw_description: str,
    missing_skills: List[str],
    profile_summary: str,
    experience_blocks: List[Dict[str, Any]],
    project_blocks: List[Dict[str, Any]],
    candidate_skills: List[str],
) -> Dict[str, Any]:
    """Finds truthful places in the existing Master Resume to surface job skill gaps without inventing projects."""
    analyzed_gaps = [str(s).strip() for s in (missing_skills or []) if str(s).strip()]
    if not analyzed_gaps:
        return {"analyzed_gaps": [], "opportunities": [], "genuine_gaps": []}

    if not (experience_blocks or project_blocks or (profile_summary or "").strip()):
        return {
            "analyzed_gaps": analyzed_gaps,
            "opportunities": [],
            "genuine_gaps": [
                {
                    "skill": s,
                    "reason": "Populate your Master Resume first so CLIFF can find truthful anchors.",
                }
                for s in analyzed_gaps
            ],
        }

    indexed_exp = [
        {
            "index": idx,
            "role": b.get("role") or b.get("title") or "",
            "company": b.get("company") or "",
            "bullets": list(b.get("bullets") or []),
        }
        for idx, b in enumerate(experience_blocks)
    ]
    indexed_proj = [
        {
            "index": idx,
            "name": b.get("name") or b.get("title") or "",
            "bullets": list(b.get("bullets") or []),
        }
        for idx, b in enumerate(project_blocks)
    ]

    prompt = f"""You are a truthful career coach auditing a candidate's Master Resume against missing JD skills for "{job_title}" at "{company}".

STRICT NON-FABRICATION RULES:
1. NEVER invent new projects, new employers, new roles, or fake metrics.
2. ONLY propose an opportunity when an EXISTING role, project, bullet, or summary in the Master Resume clearly reflects adjacent or underlying work where the missing skill/keyword can be truthfully surfaced or clarified.
3. If a missing skill (e.g., a language/framework the candidate has no evidence of, like Java or Vue.js) has NO truthful anchor in the Master Resume, put it in "genuine_gaps" instead.
4. Every opportunity MUST reference an exact valid index from experience_blocks or project_blocks (or target_type "summary"/"skills").

Missing JD Skills to Evaluate:
{json.dumps(analyzed_gaps)}

Candidate Master Resume:
- Summary: {json.dumps(profile_summary or "")}
- Existing Skills: {json.dumps(candidate_skills or [])}
- experience_blocks: {json.dumps(indexed_exp)}
- project_blocks: {json.dumps(indexed_proj)}

Job Description Excerpt:
\"\"\"{_strip_jd_chrome(raw_description or "")[:MAX_JD_PROMPT_CHARS]}\"\"\"

Return strict JSON:
{{
  "opportunities": [
    {{
      "skill": "exact skill from Missing JD Skills",
      "confidence": "high" | "medium",
      "target_type": "experience" | "project" | "summary" | "skills",
      "target_index": 0,
      "target_label": "Role @ Company or Project Name",
      "existing_bullet_index": 0,
      "existing_text": "short verbatim quote from that existing bullet or summary",
      "proposed_angle": "1 sentence explaining how to truthfully weave this keyword into the existing work",
      "clarifying_question": "1 concrete question to confirm truthfulness with the user interactively"
    }}
  ],
  "genuine_gaps": [
    {{
      "skill": "exact skill from Missing JD Skills",
      "reason": "Brief reason why no truthful anchor exists in the Master Resume"
    }}
  ]
}}
"""
    parsed, telemetry = _call_llm_json_with_telemetry(
        prompt,
        operation="analyze_skill_gap_opportunities",
        allow_heuristic_fallback=False,
    )
    if not parsed or not isinstance(parsed, dict):
        err = telemetry.get("error") or "Vertex AI gap opportunity analysis failed"
        logger.error("[AI Engine] state=gap_opportunities_failed title=%s error=%s", job_title, err)
        raise RuntimeError(err)

    valid_opportunities: List[Dict[str, Any]] = []
    covered_skills: set[str] = set()
    for raw_item in parsed.get("opportunities") or []:
        if not isinstance(raw_item, dict):
            continue
        validated = _validate_gap_opportunity_item(
            raw_item, experience_blocks, project_blocks, profile_summary or ""
        )
        if validated and validated["skill"].lower() not in covered_skills:
            valid_opportunities.append(validated)
            covered_skills.add(validated["skill"].lower())

    genuine_gaps: List[Dict[str, str]] = []
    for raw_gap in parsed.get("genuine_gaps") or []:
        if not isinstance(raw_gap, dict):
            continue
        skill = str(raw_gap.get("skill") or "").strip()
        if skill and skill.lower() not in covered_skills:
            genuine_gaps.append({
                "skill": skill,
                "reason": str(raw_gap.get("reason") or "No truthful anchor found in Master Resume.").strip()[:240],
            })
            covered_skills.add(skill.lower())

    for skill in analyzed_gaps:
        if skill.lower() not in covered_skills:
            genuine_gaps.append({
                "skill": skill,
                "reason": "No truthful anchor found in Master Resume; bridge via Mini-LMS instead.",
            })
            covered_skills.add(skill.lower())

    logger.info(
        "[AI Engine] state=gap_opportunities_analyzed title=%s opportunities=%d genuine_gaps=%d model=%s",
        job_title,
        len(valid_opportunities),
        len(genuine_gaps),
        telemetry.get("model"),
    )
    return {
        "analyzed_gaps": analyzed_gaps,
        "opportunities": valid_opportunities,
        "genuine_gaps": genuine_gaps,
    }


def _build_grounded_fallback_experience(
    experience_blocks: Optional[List[Dict[str, Any]]],
    matched_skills: List[str],
    job_title: str,
) -> List[Dict[str, Any]]:
    """Builds a strictly grounded fallback experience list from real UserProfile blocks."""
    if experience_blocks:
        tailored_blocks: List[Dict[str, Any]] = []
        for block in experience_blocks[:5]:
            role = str(block.get("role") or block.get("title") or "Experience").strip()
            company = str(block.get("company") or "").strip()
            start_date = normalize_resume_date(str(block.get("start_date") or ""))
            end_date = normalize_resume_date(str(block.get("end_date") or ""))
            period = str(block.get("period") or block.get("dates") or "").strip()
            raw_bullets = [str(b).strip() for b in (block.get("bullets") or []) if str(b).strip()]
            header = f"{role} at {company}" if company and company.lower() not in role.lower() else role
            tailored_blocks.append({
                "role": header,
                "company": company,
                "location": str(block.get("location") or "").strip(),
                "start_date": start_date,
                "end_date": end_date,
                "is_current": is_present_date(end_date),
                "period": period,
                "bullets": list(raw_bullets),
                "original_bullets": list(raw_bullets),
                "skills_used": list(block.get("skills_used") or []),
            })
        if tailored_blocks:
            return tailored_blocks

    primary = matched_skills[0] if matched_skills else "core engineering technologies"
    return [
        {
            "role": f"Relevant Experience ({job_title or 'Target Role'})",
            "company": "",
            "location": "",
            "start_date": "",
            "end_date": "Present",
            "is_current": True,
            "period": "Present",
            "bullets": [
                f"Deliver production initiatives with {primary} aligned to {job_title or 'role'} engineering goals.",
            ],
            "original_bullets": [],
            "skills_used": matched_skills[:5],
        }
    ]


def _extract_current_designation(experience_blocks: Optional[List[Dict[str, Any]]]) -> str:
    """Resolves the candidate's actual current role title from ground-truth experience blocks."""
    if not experience_blocks:
        return ""
    valid_blocks = [
        b
        for b in experience_blocks
        if isinstance(b, dict)
        and str(b.get("role") or "").strip()
        and not str(b.get("role") or "").strip().lower().startswith("relevant experience")
    ]
    if not valid_blocks:
        return ""
    chosen = next(
        (
            b
            for b in valid_blocks
            if b.get("is_current") is True
            or "present" in str(b.get("end_date") or b.get("period") or "").lower()
        ),
        valid_blocks[0],
    )
    raw_role = str(chosen.get("role") or "").strip()
    return raw_role.split(" @ ")[0].split(" at ")[0].strip()


def tailor_resume(
    master_resume: str,
    job_title: str,
    company: str,
    job_description: str,
    matched_skills: List[str],
    missing_skills: List[str],
    experience_blocks: Optional[List[Dict[str, Any]]] = None,
    education: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Tailors candidate achievements with Pydantic-enforced structured outputs and normalization."""
    blocks_json = json.dumps(experience_blocks[:8], ensure_ascii=False) if experience_blocks else "[]"
    current_designation = _extract_current_designation(experience_blocks)
    designation_guidance = (
        f"Candidate's actual current designation is \"{current_designation}\"."
        if current_designation
        else "Anchor on the candidate's actual most recent designation from their experience blocks."
    )
    prompt = f"""
You are an elite Career Strategist and Executive Resume Writer.
Tailor the candidate's resume specifically for "{job_title}" at "{company}".

STRICT FACTUAL GROUNDING & QUALITY RULES (NON-NEGOTIABLE):
1. NEVER invent employers, job titles, employment dates, degrees, or fabricated metrics/numbers.
2. ACTION + CONTEXT + REAL OUTCOME: Write crisp, natural bullets using Action Verb + Technical/Business Context + Concrete Outcome. Preserve exact numbers and scale that already exist in the candidate's source experience; when a bullet has no number in the raw input, describe concrete architectural, operational, or business impact naturally without forcing metrics.
3. ZERO PLACEHOLDERS & ZERO FORCED METRICS: NEVER insert bracketed placeholders like `[X%]`, `[X]`, `[X ms]`, `[$X]`, or `[X teams]` into bullets, and NEVER tack on artificial metric clauses where no numbers exist in the source resume. Leave `missing_metrics` as an empty list `[]`.
4. VERB TENSE & VOICE:
   - If `is_current` is true (`end_date == "Present"`), start bullets with implied first-person PRESENT tense (`Lead`, `Drive`, `Architect`, `Build`).
   - If `is_current` is false, start bullets with PAST tense (`Led`, `Drove`, `Architected`, `Built`).
   - NEVER use third-person `-s` forms (`Leads`, `Drives`, `Architects`).
5. RECENCY BULLET BUDGET:
   - Current roles or roles ended within the last 5 years: 4–6 bullets.
   - Roles ended 5–8 years ago: 2–3 bullets.
   - Roles ended >8 years ago: 1–2 concise summary bullets.
6. DATES: Format every `start_date` and `end_date` strictly as `MMM YYYY` (e.g., `Jul 2026`) or `Present`.
7. CATEGORIZED SKILLS: Return 4–5 clean `SkillCategory` groups (e.g., `Leadership & Delivery`, `Cloud & Infrastructure`, `AI & Data`, `Languages & Frameworks`), max 35–40 canonical skills total, ZERO duplicates or synonyms across categories.
8. Preserve each role's verbatim original bullets in `original_bullets` for side-by-side diffing. Do NOT claim missing skills the candidate does not possess.
9. EXECUTIVE SUMMARY DESIGNATION GROUNDING: {designation_guidance} Anchor `tailored_summary` on the candidate's ACTUAL current designation/identity. NEVER adopt, copy, or claim the target JD's exact job title ("{job_title}") as the candidate's current title unless they already hold that exact title. Align to "{company}" through truthful domain scope, matched skills, and proven outcomes instead.

Job Description Context:
\"\"\"{job_description[:12000]}\"\"\"

Matched Skills to Highlight: {json.dumps(matched_skills)}
Missing Skills to Bridge Honestly (for interview strategy only, do not fabricate on resume): {json.dumps(missing_skills)}

Structured Candidate Experience Blocks (Ground Truth):
{blocks_json}

Full Master Resume:
\"\"\"{master_resume[:16000]}\"\"\"
"""
    result = _call_llm_json(
        prompt,
        system_instruction="You are CLIFF, an executive ATS resume architect. Return strict ResumeSchema JSON only.",
        operation="tailor_resume",
        response_schema=ResumeSchema,
    )
    if result and isinstance(result, dict):
        return normalize_tailored_resume(
            result,
            experience_blocks=experience_blocks,
            fallback_skills=matched_skills,
            education=education,
        )

    canonical_matched = canonicalize_and_dedupe_skills(matched_skills) or ["Python", "SQL", "System Design"]
    skills_str = ", ".join(canonical_matched[:6])
    identity = current_designation or "Experienced professional"
    fallback_raw = {
        "tailored_summary": (
            f"{identity} with hands-on expertise in {skills_str}. "
            f"Proven track record delivering measurable technical and business outcomes relevant to {company}'s engineering priorities."
        ),
        "experience": _build_grounded_fallback_experience(
            experience_blocks, canonical_matched, job_title
        ),
        "skills": group_flat_skills_into_categories(canonical_matched[:14]),
        "match_strategy_notes": (
            f"Highlight hands-on work with {', '.join(canonical_matched[:3])}. "
            f"Prepare concrete examples showing how you ramp quickly on {missing_skills[0] if missing_skills else 'new tooling'}."
        ),
    }
    return normalize_tailored_resume(
        fallback_raw,
        experience_blocks=experience_blocks,
        fallback_skills=canonical_matched,
        education=education,
    )


_BULLET_PRESET_PROMPTS: Dict[str, str] = {
    "shorten": "Tighten this bullet to under 22 words using Action + Context + Concrete Outcome, preserving any existing numbers without inventing new ones.",
    "quantify": "Highlight concrete scope, scale, or measurable outcomes already supported by the source bullet; never fabricate numbers and never insert [X%] or [X] placeholders.",
    "ats_keywords": "Naturally incorporate relevant matched ATS keywords from the job description where truthful to the bullet.",
    "leadership": "Elevate ownership, cross-functional influence, and architectural/business impact cleanly without fabricating numbers or inserting [X%] placeholders.",
}


def refine_resume_bullet(
    bullet: str,
    instruction: str,
    job_title: str,
    company: str,
    job_description: str,
    matched_skills: List[str],
    missing_skills: List[str],
) -> Dict[str, Any]:
    """Refines a single resume bullet per a preset or custom instruction without fabricating facts."""
    directive = _BULLET_PRESET_PROMPTS.get(instruction.strip().lower(), instruction.strip())
    prompt = f"""
You are a precision Executive Resume Editor.
Rewrite ONLY the single resume bullet below for the role "{job_title}" at "{company}".

Instruction: {directive}

STRICT GROUNDING RULES:
- Do NOT invent new numbers, percentages, employers, or skills not supported by the original bullet or candidate's matched skills.
- Output a single concise resume bullet (no leading bullet character or markdown).
{HUMAN_TONE_RULES}

Matched Candidate Skills: {json.dumps(matched_skills[:15])}
Job Context Excerpt:
\"\"\"{job_description[:3000]}\"\"\"

Original Bullet:
\"\"\"{bullet}\"\"\"

Return strict JSON:
{{
  "refined_bullet": "The rewritten single resume bullet",
  "rationale": "One short sentence explaining the improvement"
}}
"""
    result = _call_llm_json(prompt, operation="refine_resume_bullet")
    if result and isinstance(result, dict) and str(result.get("refined_bullet", "")).strip():
        return {
            "refined_bullet": str(result["refined_bullet"]).strip().lstrip("•-* "),
            "rationale": str(result.get("rationale") or "Refined bullet for clarity and role alignment.").strip(),
        }

    # Deterministic offline heuristic fallback
    cleaned = bullet.strip().lstrip("•-* ")
    key = instruction.strip().lower()
    if key == "shorten":
        words = cleaned.split()
        refined = " ".join(words[:20]).rstrip(",;:") + ("." if not cleaned.endswith(".") else "")
        rationale = "Condensed bullet to improve scannability."
    elif key == "ats_keywords" and matched_skills:
        top_kw = next((kw for kw in matched_skills if kw.lower() not in cleaned.lower()), None)
        refined = f"{cleaned.rstrip('.')} leveraging {top_kw}." if top_kw else cleaned
        rationale = f"Aligned bullet with matched ATS keyword ({top_kw})." if top_kw else "Bullet already covers key matched terms."
    elif key == "leadership":
        refined = f"Led and drove {cleaned[0].lower() + cleaned[1:]}" if len(cleaned) > 1 and not cleaned.lower().startswith("led ") else cleaned
        rationale = "Strengthened ownership framing."
    else:
        refined = cleaned
        rationale = "Preserved factual bullet (offline heuristic mode)."
    return {"refined_bullet": refined, "rationale": rationale}


_MASTER_BULLET_PRESETS = {
    "shorten": "Condense to one crisp, scannable line (14-20 words) using Action + Context + Quantified Impact.",
    "quantify": "Restructure into Action + Context + Quantified Impact; insert bracketed placeholders ([X%], [X ms], [$X]) where metrics are missing rather than fabricating numbers.",
    "impact": "Sharpen business and technical impact, removing filler words and passive voice (use [X%] placeholders if metrics are absent).",
    "leadership": "Elevate technical ownership, cross-functional influence, and mentoring using Action + Context + Quantified Impact (never third-person -s verbs).",
    "split_bullets": "Split this dense paragraph into 2-5 separate, crisp resume bullets (one distinct initiative per bullet) matching the candidate's existing bullet length and voice.",
    "polish_summary": "Rewrite into a crisp 2-3 sentence executive professional summary grounded strictly in the input.",
}


def _split_text_into_bullets(text: str, max_bullets: int = 6) -> List[str]:
    """Deterministically splits multi-sentence or multi-line notes into separate crisp bullets."""
    chunks: List[str] = []
    for raw_line in text.splitlines():
        line = raw_line.strip().lstrip("•-* ")
        if not line:
            continue
        # Split long multi-sentence paragraphs on sentence boundaries (avoiding e.g./i.e. abbreviations)
        if len(line.split()) > 32:
            sentences = re.split(r"(?<!\be\.g)(?<!\bi\.e)(?<!\bDr)(?<!\bMr)(?<!\bMs)\.\s+(?=[A-Z])", line)
            for s in sentences:
                s_clean = re.sub(r"^(Additionally|Also|Furthermore|Moreover),?\s+", "", s.strip(), flags=re.IGNORECASE)
                if len(s_clean) >= 12:
                    s_clean = s_clean[0].upper() + s_clean[1:]
                    chunks.append(s_clean if s_clean.endswith(".") else f"{s_clean}.")
        else:
            chunks.append(line if line.endswith(".") else f"{line}.")
    return chunks[:max_bullets] or [text.strip()]


def refine_master_bullet(
    bullet: str,
    instruction: str,
    role: str = "",
    company: str = "",
    skills: Optional[List[str]] = None,
    style_exemplars: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Refines or splits a master resume bullet/summary while mirroring the candidate's existing style."""
    key = instruction.strip().lower()
    directive = _MASTER_BULLET_PRESETS.get(key, instruction.strip())
    role_ctx = f"{role} at {company}".strip(" at") or "Candidate Master Resume"
    exemplars = style_exemplars or {}
    sample_bullets = exemplars.get("sample_bullets") or []
    target_words = exemplars.get("avg_bullet_words") or 20
    is_summary = key == "polish_summary"
    is_split = key == "split_bullets" or (not is_summary and len(bullet.split()) > 42)

    if is_summary:
        style_block = (
            "Write in polished, executive prose (first-person implied, no 'I'/'my', no bullet points, no markdown). "
            "Preserve the candidate's true seniority, core domains, and measurable achievements from the input."
        )
        split_note = (
            "Output a cohesive 2-3 sentence executive professional summary (45-80 words) in `refined_bullet`. "
            "Do NOT shorten it into a single 15-word bullet."
        )
    else:
        style_block = (
            f"EXISTING RESUME STYLE EXEMPLARS (mirror this exact voice, tense, formatting, and ~{target_words}-word bullet length):\n"
            + "\n".join(f"- {b}" for b in sample_bullets[:5])
            if sample_bullets
            else f"Target crisp single-line resume bullets (~{target_words} words each, strong past-tense action verbs)."
        )
        split_note = (
            "The input covers multiple initiatives. Decompose it into 2-5 separate crisp bullets in `refined_bullets` (each ~15-28 words, one achievement per bullet). Never return a single multi-sentence paragraph."
            if is_split
            else "Output a single concise bullet (15-28 words, no leading bullet character or markdown)."
        )

    prompt = f"""
You are a precision Executive Resume Editor.
Rewrite the text below for the candidate's Master Resume ({role_ctx}).

Instruction: {directive}
Formatting Rule: {split_note}

{style_block}

STRICT GROUNDING RULES:
- Mirror the candidate's existing resume style, tense, and density.
- Do NOT invent metrics, percentages, employers, titles, or tools not supported by the original text or candidate skills.
- Return plain text only (no leading bullet character or markdown).

Candidate Skills: {json.dumps((skills or [])[:20])}
Original Text:
\"\"\"{bullet}\"\"\"

Return strict JSON:
{{
  "refined_bullet": "Primary rewritten text (full 2-3 sentence summary if polish_summary, or first bullet if split)",
  "refined_bullets": ["Bullet 1", "Bullet 2"],
  "rationale": "One short sentence explaining the improvement"
}}
"""
    result, telemetry = _call_llm_json_with_telemetry(prompt, operation="refine_master_bullet")
    if result and isinstance(result, dict):
        raw_list = [str(b).strip().lstrip("•-* ") for b in (result.get("refined_bullets") or []) if str(b).strip()]
        primary = str(result.get("refined_bullet") or (raw_list[0] if raw_list else "")).strip().lstrip("•-* ")
        if primary:
            bullets_out = raw_list if (is_split and len(raw_list) > 1) else [primary]
            return {
                "refined_bullet": primary,
                "refined_bullets": bullets_out,
                "rationale": str(result.get("rationale") or "Refined to match your resume style.").strip(),
                "model_name": telemetry.get("model") or "heuristic",
            }

    logger.warning(
        "[AI Engine] state=refine_master_bullet_fallback instruction=%s error=%s",
        key,
        telemetry.get("error"),
    )
    cleaned = bullet.strip().lstrip("•-* ")
    if is_split:
        parts = _split_text_into_bullets(cleaned, max_bullets=5)
        return {
            "refined_bullet": parts[0],
            "refined_bullets": parts,
            "rationale": f"Split dense paragraph into {len(parts)} crisp, scannable bullets (offline heuristic).",
            "model_name": "heuristic",
        }
    if key == "shorten":
        words = cleaned.split()
        refined = " ".join(words[:20]).rstrip(",;:") + ("." if words and not cleaned.endswith(".") else "")
        rationale = "Condensed bullet to match concise resume length."
    elif key == "leadership":
        refined = f"Led and delivered {cleaned[0].lower() + cleaned[1:]}" if len(cleaned) > 1 and not cleaned.lower().startswith("led ") else cleaned
        rationale = "Strengthened ownership framing (offline heuristic)."
    elif key in {"quantify", "impact"}:
        refined = cleaned[0].upper() + cleaned[1:] if len(cleaned) > 1 else cleaned
        if refined and not refined.endswith("."):
            refined += "."
        rationale = "Normalized impact phrasing (offline heuristic)."
    else:
        refined = cleaned
        rationale = telemetry.get("error") or "Preserved factual text (offline heuristic mode)."
    return {
        "refined_bullet": refined,
        "refined_bullets": [refined],
        "rationale": rationale,
        "model_name": "heuristic",
    }


def _heuristic_coach_turn(
    messages: List[Dict[str, str]],
    target_section: str,
    current_draft: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    """Deterministic offline conversational fallback: splits notes into crisp bullets & asks missing-detail questions."""
    user_texts = [str(m.get("content") or "").strip() for m in messages if m.get("role") == "user" and str(m.get("content") or "").strip()]
    combined = "\n".join(user_texts)
    bullets = _split_text_into_bullets(combined, max_bullets=5)
    extracted = _heuristic_skill_extraction(combined)
    suggested = list(extracted.get("extracted_hard_skills") or [])[:10]

    questions: List[str] = []
    has_dates = bool(re.search(r"\b(20\d{2}|19\d{2}|present|current)\b", combined, re.IGNORECASE))
    has_metrics = bool(re.search(r"\d+%|\$\d|\d+x\b|\b\d+\s*(ms|s|sec|min|hrs|hours|hospitals|users|teams|engineers|k|m)\b", combined, re.IGNORECASE))
    draft = dict(current_draft) if isinstance(current_draft, dict) else {}

    if target_section == "summary":
        summary = " ".join(bullets[:3])
        if not has_metrics:
            questions.append("What headline metric or years-of-experience scope best anchors your summary?")
        questions.append("Which target seniority or domain (e.g., Staff Engineer, Engineering Manager, Healthcare AI) should this emphasize?")
        return {
            "assistant_message": "I drafted an updated Professional Summary from what you shared. Answer any question below to sharpen it further, or merge it anytime.",
            "follow_up_questions": questions[:3],
            "target_section": "summary",
            "updated_draft": None,
            "draft_summary": summary,
            "suggested_skills": suggested,
            "is_ready_to_merge": len(summary) >= 80,
        }

    if target_section == "experience":
        if not draft.get("company"):
            questions.append("What was your exact job title, company name, and date range for this role?")
        elif not has_dates:
            questions.append("What start and end dates should we list for this role?")
        if not has_metrics:
            questions.append("Can you share concrete impact numbers (e.g., % reduction in rejections/faxing, pipeline throughput, or # of hospitals/users served)?")
        if len(suggested) < 3:
            questions.append("Which core technologies, cloud platforms, or ML frameworks should we highlight?")
        updated_block = {
            "role": draft.get("role") or "Engineering Leader / Senior Engineer",
            "company": draft.get("company") or "",
            "location": draft.get("location") or "",
            "start_date": draft.get("start_date") or "",
            "end_date": draft.get("end_date") or "Present",
            "skills_used": suggested[:8],
            "bullets": bullets,
        }
    else:
        if not draft.get("name"):
            questions.append("What is the project name, timeframe, and link (if public)?")
        if not has_metrics:
            questions.append("What measurable outcome or adoption did this project achieve?")
        updated_block = {
            "name": draft.get("name") or (bullets[0][:50] if bullets else "New Project"),
            "role": draft.get("role") or "Lead Engineer",
            "url": draft.get("url") or "",
            "period": draft.get("period") or "Present",
            "tech_stack": suggested[:8],
            "bullets": bullets,
        }

    return {
        "assistant_message": f"I structured your update into {len(bullets)} concise bullets matching standard resume formatting. Want to add a few more specifics before merging?",
        "follow_up_questions": questions[:3],
        "target_section": target_section,
        "updated_draft": updated_block,
        "draft_summary": "",
        "suggested_skills": suggested,
        "is_ready_to_merge": len(bullets) >= 2 and has_metrics and has_dates,
    }


def _format_benchmark_section(exemplars: Dict[str, Any]) -> str:
    """Formats the candidate's strongest existing role as a depth & style benchmark."""
    bench = exemplars.get("benchmark_role")
    if isinstance(bench, dict) and bench.get("bullets"):
        header = f"{bench.get('role') or 'Senior Role'} at {bench.get('company') or 'Prior Company'}"
        bullets_str = "\n".join(f"- {b}" for b in bench["bullets"][:7])
        return (
            f"BENCHMARK EXISTING ROLE ({header}) — MATCH THIS ARCHITECTURAL DEPTH, EXECUTIVE TONE, AND SPECIFICITY:\n"
            f"{bullets_str}"
        )
    sample_bullets = exemplars.get("sample_bullets") or []
    target_words = exemplars.get("avg_bullet_words") or 20
    if sample_bullets:
        return (
            f"CANDIDATE'S EXISTING RESUME BULLETS (strictly mirror this voice, tense, and ~{target_words}-word length):\n"
            + "\n".join(f"- {b}" for b in sample_bullets[:6])
        )
    return f"Format bullets crisply (~{target_words} words each, starting with strong implied first-person action verbs)."


_EXECUTIVE_GRAMMAR_AND_DEPTH_RULES = """
DEPTH & EXECUTIVE EXPANSION RULES (for Senior / EM / Director roles):
- Expand brief user notes into 5–7 comprehensive, executive-grade bullets matching the benchmark role's depth across:
  1. Team scope & org leadership (squad count, headcount, delivery ownership).
  2. System architecture & technical governance (HLDs/LLDs, scalability, security/regulatory compliance such as HIPAA).
  3. Core platform/pipeline engineering with concrete tech stack and throughput/latency framing.
  4. Cross-functional stakeholder alignment (Clinical, Data Science, Product, UX) and business/clinical outcomes.
  5. People growth & engineering excellence (OKRs, design/code reviews, mentoring).

STRICT GRAMMAR & STYLE RULES:
- BAN participial comma splices (NEVER write "<Verb> X, powering Y" or "<Verb> X, enabling Y"; write "<Verb> X to power Y" or "<Verb> X that powers Y").
- ELIMINATE passive or wordy filler ("more efficient and rapid", "responsible for", "helped with").
- Insert explicit bracketed metric placeholders ([X%], [X ms], [$X], [X]) whenever quantitative scale is missing from the raw notes—never fabricate numbers.
- Use implied first-person active verbs (present tense `Lead`/`Drive`/`Architect` for current roles; past tense `Led`/`Drove`/`Architected` for past roles; NEVER third-person `-s` forms like `Leads`).
"""


def coach_master_resume_turn(
    messages: List[Dict[str, str]],
    target_section: str = "experience",
    current_draft: Optional[Dict[str, Any]] = None,
    existing_skills: Optional[List[str]] = None,
    style_exemplars: Optional[Dict[str, Any]] = None,
    existing_experience: Optional[List[Dict[str, Any]]] = None,
    existing_summary: str = "",
) -> Dict[str, Any]:
    """Runs one conversational AI Resume Coach turn: updates live style-matched draft & asks targeted follow-up questions."""
    exemplars = style_exemplars or {}
    style_section = _format_benchmark_section(exemplars)
    transcript = "\n".join(f"{m['role'].upper()}: {m['content']}" for m in messages[-16:])
    existing_exp_summary = [
        {
            "index": idx,
            "role": str(b.get("role") or b.get("title") or "").strip(),
            "company": str(b.get("company") or "").strip(),
            "start_date": str(b.get("start_date") or "").strip(),
            "end_date": str(b.get("end_date") or "").strip(),
            "bullets": [str(x).strip() for x in (b.get("bullets") or []) if str(x).strip()],
        }
        for idx, b in enumerate(existing_experience or [])
        if isinstance(b, dict)
    ]

    prompt = f"""
You are CLIFF's Executive Resume Coach conversing with a candidate to update their Master Resume.
Target section: "{target_section}" (experience, project, or summary).

{style_section}

{_EXECUTIVE_GRAMMAR_AND_DEPTH_RULES}

EXISTING MASTER RESUME SUMMARY:
{existing_summary or "(none yet)"}

EXISTING MASTER RESUME EXPERIENCE (READ CAREFULLY BEFORE DRAFTING):
{json.dumps(existing_exp_summary, indent=2)}

CONVERSATION & FORMATTING RULES:
1. ASSIMILATION VS NEW ROLE (CRITICAL):
   - First check EXISTING MASTER RESUME EXPERIENCE above. If the user mentions an employer already on their resume (including shorthand like "HCA" matching "HCA Healthcare"), you are ASSIMILATING into that existing role:
     * Set `"merge_mode": "assimilate"`.
     * Copy that existing role's exact `role`, `company`, `start_date`, `end_date` into `updated_draft`.
     * Read its existing bullets so you DO NOT repeat or overwrite what is already covered.
     * Draft ONLY 1–2 concise, high-signal NEW bullets for the specific work the user just described (do NOT pad to 5–7 bullets).
   - Only set `"merge_mode": "new"` and draft 4–6 bullets when the user is adding a brand-new employer/role not in EXISTING MASTER RESUME EXPERIENCE.
2. STRICT GROUNDING & METRICS:
   - Never invent numbers, percentages, employers, titles, or dates.
   - If the user says they do NOT have metrics (e.g. "i dont have metrics", "no numbers"), NEVER output `[X]`, `[Y]`, `[X%]`, or any bracketed placeholders — write clean, grounded qualitative architecture/delivery bullets with ZERO brackets.
   - Only ask 1–2 concise follow-up questions if concrete technical details (scope, stack, architecture, outcome) are genuinely missing; do NOT keep nagging for metrics once declined.
3. Preserve confirmed details from earlier turns and `current_draft` while applying the user's latest feedback.

Existing Profile Skills: {json.dumps((existing_skills or [])[:25])}
Current Live Draft JSON: {json.dumps(current_draft or {})}

Conversation Transcript:
\"\"\"{transcript}\"\"\"

Return strict JSON:
{{
  "assistant_message": "Warm, concise 1-2 sentence coaching reply acknowledging what you updated (and whether it will assimilate into an existing role) and inviting the user to merge or refine.",
  "merge_mode": "assimilate or new",
  "follow_up_questions": [
    "Optional specific question 1 (omit metric questions if user said no metrics)"
  ],
  "draft_summary": "2-3 sentence executive summary if target_section=='summary' OR if the user asked to write/rephrase their summary, else empty string",
  "updated_draft": {{
    "role": "Exact Role Title (copy existing title if assimilating)",
    "company": "Exact Company Name (copy existing company if assimilating)",
    "name": "Project Name (for project)",
    "location": "Location if provided else empty",
    "start_date": "Start date if provided else empty",
    "end_date": "End date or Present if provided else empty",
    "period": "Period string (for project)",
    "url": "URL if provided else empty",
    "skills_used": ["skill1", "skill2"],
    "tech_stack": ["tech1", "tech2"],
    "bullets": ["1-2 crisp new bullets when assimilating into an existing role; 4-6 only for a brand-new role"]
  }},
  "suggested_skills": ["New technical/domain skills mentioned by the user"],
  "is_ready_to_merge": true
}}
"""
    result, telemetry = _call_llm_json_with_telemetry(prompt, operation="coach_master_resume_turn")
    if result and isinstance(result, dict):
        raw_draft = result.get("updated_draft")
        draft_summary = str(result.get("draft_summary") or result.get("suggested_summary") or "").strip()
        if isinstance(raw_draft, dict) and isinstance(raw_draft.get("bullets"), list):
            raw_draft["bullets"] = [str(b).strip().lstrip("•-* ") for b in raw_draft["bullets"] if str(b).strip()]
        has_meaningful_block = isinstance(raw_draft, dict) and bool(
            raw_draft.get("bullets") or raw_draft.get("role") or raw_draft.get("name")
        )
        effective_target = target_section
        if draft_summary and (target_section == "summary" or not has_meaningful_block):
            effective_target = "summary"
            draft_block = None
        else:
            draft_block = raw_draft if has_meaningful_block else None

        questions = [str(q).strip() for q in (result.get("follow_up_questions") or []) if str(q).strip()][:3]
        skills = [str(s).strip() for s in (result.get("suggested_skills") or []) if str(s).strip()][:15]
        msg = str(result.get("assistant_message") or "Updated your draft based on what you shared.").strip()
        merge_mode = str(result.get("merge_mode") or "new").strip().lower()
        if merge_mode not in ("assimilate", "new"):
            merge_mode = "new"
        if draft_summary or draft_block is not None:
            return {
                "assistant_message": msg,
                "merge_mode": merge_mode,
                "follow_up_questions": questions,
                "target_section": effective_target,
                "updated_draft": draft_block,
                "draft_summary": draft_summary,
                "suggested_skills": skills,
                "is_ready_to_merge": bool(result.get("is_ready_to_merge", len(questions) == 0)),
                "model_name": telemetry.get("model") or "heuristic",
            }
    fallback = _heuristic_coach_turn(messages, target_section, current_draft)
    fallback["model_name"] = "heuristic"
    return fallback


def _strip_metric_placeholders_from_experience(
    current_experience: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Removes bracketed [X%]/[$X] metric placeholders from experience bullets without fabricating numbers."""
    cleaned: List[Dict[str, Any]] = []
    for exp in current_experience or []:
        if not isinstance(exp, dict):
            continue
        bullets = []
        for raw_b in exp.get("bullets") or []:
            text = re.sub(r"\s*(?:by|of|to|for|with|across|over|under)?\s*\[[^\]]*X[^\]]*\]\s*", " ", str(raw_b))
            text = re.sub(r"\s{2,}", " ", text).strip().rstrip(",")
            if text and not text.endswith("."):
                text += "."
            if text:
                bullets.append(text)
        cleaned.append({**exp, "bullets": bullets})
    return cleaned


def _norm_company_key(name: Any) -> str:
    """Normalizes company names for delta matching (strips legal suffixes and punctuation)."""
    raw = re.sub(r"[^a-z0-9\s]", " ", str(name or "").lower())
    raw = re.sub(r"\b(?:inc|llc|ltd|limited|corp|corporation|pvt|private|india|co)\b", " ", raw)
    return " ".join(raw.split())


def _merge_suggested_experience(
    raw_suggested: Any,
    current_experience: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Patches Co-Pilot delta (or full) suggested_experience onto current_experience without dropping untouched roles."""
    if not isinstance(raw_suggested, list) or not raw_suggested:
        return []
    merged: List[Dict[str, Any]] = [
        dict(e) for e in (current_experience or []) if isinstance(e, dict)
    ]
    is_full_array = len(raw_suggested) == len(merged) and len(merged) > 0

    def _find_target_index(item: Dict[str, Any], fallback_idx: int) -> Optional[int]:
        comp = str(item.get("company") or "").strip().lower()
        comp_norm = _norm_company_key(comp)
        role = str(item.get("role") or "").strip().lower()

        # 1. Explicit role_index (verified compatible with company when provided)
        raw_idx = item.get("role_index")
        if isinstance(raw_idx, int) and 0 <= raw_idx < len(merged):
            ex_comp_norm = _norm_company_key(merged[raw_idx].get("company"))
            if not comp_norm or not ex_comp_norm or comp_norm == ex_comp_norm or comp_norm in ex_comp_norm or ex_comp_norm in comp_norm:
                return raw_idx

        # 2. Exact (company, role) or exact company
        if comp:
            for i, existing in enumerate(merged):
                ex_comp = str(existing.get("company") or "").strip().lower()
                ex_role = str(existing.get("role") or "").strip().lower()
                if ex_comp == comp and (not role or ex_role == role):
                    return i
            for i, existing in enumerate(merged):
                if str(existing.get("company") or "").strip().lower() == comp:
                    return i

        # 3. Fuzzy normalized company match (e.g. "HCA Healthcare Inc." -> "HCA Healthcare")
        if comp_norm:
            fuzzy_hits = [
                i for i, existing in enumerate(merged)
                if _norm_company_key(existing.get("company")) == comp_norm
                or (len(comp_norm) >= 4 and (comp_norm in _norm_company_key(existing.get("company")) or _norm_company_key(existing.get("company")) in comp_norm))
            ]
            if len(fuzzy_hits) == 1:
                return fuzzy_hits[0]
            if len(fuzzy_hits) > 1 and role:
                for i in fuzzy_hits:
                    if str(merged[i].get("role") or "").strip().lower() == role:
                        return i
                return fuzzy_hits[0]

        # 4. Unique exact role title match
        if role:
            role_hits = [
                i for i, existing in enumerate(merged)
                if str(existing.get("role") or "").strip().lower() == role
            ]
            if len(role_hits) == 1:
                return role_hits[0]

        # 5. Positional fallback ONLY when AI returned a full-length array (never overwrite role 0 on delta!)
        if is_full_array and 0 <= fallback_idx < len(merged):
            return fallback_idx
        return None

    updated_any = False
    matched_count = 0
    for idx, item in enumerate(raw_suggested):
        if not isinstance(item, dict):
            continue
        bullets = [str(b).strip().lstrip("•-* ") for b in (item.get("bullets") or []) if str(b).strip()]
        if not bullets:
            continue
        target_idx = _find_target_index(item, idx)
        if target_idx is None and merged:
            logger.warning(
                "[AI Engine] state=copilot_delta_unmatched role=%r company=%r role_index=%r",
                item.get("role"),
                item.get("company"),
                item.get("role_index"),
            )
            continue
        base = merged[target_idx] if target_idx is not None else {}
        patched = {
            **base,
            "role": str(item.get("role") or base.get("role") or "").strip() or "Experience",
            "company": str(base.get("company") or item.get("company") or "").strip(),
            "location": str(item.get("location") or base.get("location") or "").strip(),
            "start_date": str(item.get("start_date") or base.get("start_date") or "").strip(),
            "end_date": str(item.get("end_date") or base.get("end_date") or "").strip(),
            "is_current": bool(item.get("is_current", base.get("is_current", False))),
            "period": str(item.get("period") or base.get("period") or "").strip(),
            "bullets": bullets,
            "original_bullets": list(base.get("original_bullets") or item.get("original_bullets") or []),
            "skills_used": list(item.get("skills_used") or base.get("skills_used") or []),
        }
        patched.pop("role_index", None)
        patched.pop("bullet_items", None)
        if target_idx is not None:
            merged[target_idx] = patched
        else:
            merged.append(patched)
        updated_any = True
        matched_count += 1

    if updated_any:
        logger.info(
            "[AI Engine] state=copilot_delta_merged returned_roles=%s matched_roles=%s total_roles=%s",
            len(raw_suggested),
            matched_count,
            len(merged),
        )
    return merged if updated_any else []


def _heuristic_tailored_copilot_turn(
    messages: List[Dict[str, str]],
    focus_section: str,
    current_designation: str,
    job_title: str,
    company: str,
    current_summary: str,
    current_experience: List[Dict[str, Any]],
    matched_skills: List[str],
    missing_keywords: List[str],
) -> Dict[str, Any]:
    """Offline fallback for Job Studio Resume Co-Pilot when Vertex AI is unavailable."""
    last_user = next(
        (str(m.get("content") or "").strip() for m in reversed(messages) if m.get("role") == "user"),
        "",
    ).lower()
    identity = current_designation or "Experienced Engineer"
    top_skills = ", ".join(canonicalize_and_dedupe_skills(matched_skills)[:5]) or "core domain technologies"
    wants_summary = focus_section == "summary" or any(
        k in last_user for k in ("summary", "title", "designation", "headline", "tighten")
    )
    wants_exp = focus_section in ("experience", "general") or any(
        k in last_user for k in ("metric", "placeholder", "hands-on", "hands on", "bullet", "experience", "project", "entire resume")
    )
    suggested_summary = ""
    if wants_summary:
        suggested_summary = (
            f"{identity} with hands-on expertise in {top_skills}. "
            f"Delivering measurable production impact aligned with {company}'s engineering and delivery goals."
        )
    suggested_experience: List[Dict[str, Any]] = []
    if wants_exp and current_experience and any(k in last_user for k in ("metric", "placeholder", "remember", "don't have", "dont have")):
        suggested_experience = _strip_metric_placeholders_from_experience(current_experience)
    gap_hint = f" Missing keywords to address honestly: {', '.join(missing_keywords[:4])}." if missing_keywords else ""
    if suggested_experience:
        assistant_msg = (
            f"Removed the unverified metric placeholders across your {len(suggested_experience)} tailored experience blocks "
            f"without fabricating numbers. Review the updated roles below and click Apply to Draft."
        )
    elif suggested_summary:
        assistant_msg = (
            f"Anchored your positioning on your actual current designation ({identity}) rather than copying "
            f"'{job_title}'.{gap_hint} Review the suggested update below and click Apply to Draft."
        )
    else:
        assistant_msg = f"Focus on framing your {identity} outcomes around {top_skills} for {company}.{gap_hint}"
    return {
        "assistant_message": assistant_msg,
        "suggested_summary": suggested_summary or None,
        "draft_summary": suggested_summary,
        "suggested_experience": suggested_experience or None,
        "suggested_skills": [],
        "follow_up_questions": [
            "Want me to remove [X%] metric placeholders across all roles?",
            "Want me to emphasize hands-on architecture & coding on specific roles?",
        ],
    }


def _build_master_experience_extras(
    current_experience: List[Dict[str, Any]],
    experience_blocks: Optional[List[Dict[str, Any]]],
) -> List[Dict[str, Any]]:
    """Returns only Master Resume bullets/roles not already present in current_experience (zero duplication)."""
    current_bullet_set = {
        " ".join(str(b or "").split()).strip().lower()
        for e in (current_experience or [])
        if isinstance(e, dict)
        for b in (e.get("bullets") or [])
        if str(b or "").strip()
    }
    extras: List[Dict[str, Any]] = []
    for e in (experience_blocks or []):
        if not isinstance(e, dict):
            continue
        extra_bullets = [
            str(b).strip()
            for b in (e.get("bullets") or [])
            if str(b or "").strip() and " ".join(str(b).split()).strip().lower() not in current_bullet_set
        ]
        if extra_bullets:
            extras.append({
                "role": e.get("role", ""),
                "company": e.get("company", ""),
                "period": e.get("period", ""),
                "additional_master_bullets": extra_bullets,
            })
    return extras


def copilot_tailored_resume_turn(
    messages: List[Dict[str, str]],
    focus_section: str,
    job_title: str,
    company: str,
    job_description: str,
    current_summary: str,
    current_experience: List[Dict[str, Any]],
    highlighted_skills: List[str],
    missing_keywords: List[str],
    profile_skills: List[str],
    experience_blocks: Optional[List[Dict[str, Any]]] = None,
    master_sections: Optional[Dict[str, Any]] = None,
    mode: str = "draft",
) -> Dict[str, Any]:
    """Multi-turn job-aware Resume Studio Co-Pilot supporting compact Discuss mode and full-context Draft mode."""
    current_designation = _extract_current_designation(experience_blocks or current_experience)
    transcript = "\n".join(
        f"{'USER' if m.get('role') == 'user' else 'CO-PILOT'}: {str(m.get('content') or '').strip()}"
        for m in (messages or [])
    )

    if mode == "discuss":
        discuss_prompt = f"""
You are CLIFF's Career Co-Pilot in lightweight DISCUSSION mode for "{job_title}" at "{company}".
Answer the user's conceptual questions, clarify domain/technical terms from the JD, or help them think through whether they have truthful experience to cover a missing keyword.
Do NOT fabricate experience and do NOT return resume JSON edits yet (the user will switch to Draft mode when ready to edit).

Target Job Description:
\"\"\"{job_description}\"\"\"

Conversation:
{transcript}

Return STRICT JSON:
{{
  "assistant_message": "Clear, concise, practical answer or coaching response (2-5 sentences).",
  "follow_up_questions": ["1-2 concise follow-up questions to help the candidate reflect on their real experience"]
}}
"""
        result, telemetry = _call_llm_json_with_telemetry(discuss_prompt, operation="copilot_discuss_turn")
        if result and isinstance(result, dict) and str(result.get("assistant_message") or "").strip():
            prompt_toks = int(telemetry.get("prompt_token_count") or 0)
            output_toks = int(telemetry.get("candidates_token_count") or 0)
            return {
                "assistant_message": str(result["assistant_message"]).strip(),
                "suggested_summary": None,
                "draft_summary": "",
                "suggested_experience": None,
                "suggested_skills": [],
                "follow_up_questions": [str(q).strip() for q in (result.get("follow_up_questions") or []) if str(q).strip()][:3],
                "model_name": telemetry.get("model") or "heuristic",
                "trace_id": telemetry.get("trace_id") or "",
                "token_usage": {
                    "prompt_tokens": prompt_toks,
                    "output_tokens": output_toks,
                    "total_tokens": prompt_toks + output_toks,
                    "prompt_chars": len(discuss_prompt),
                    "estimated_cost_usd": float(telemetry.get("estimated_cost_usd") or 0.0),
                    "estimated_cost_inr": float(telemetry.get("estimated_cost_inr") or 0.0),
                    "mode": "discuss",
                },
            }

    compact_current_exp = [
        {
            "role_index": idx,
            "role": e.get("role", ""),
            "company": e.get("company", ""),
            "start_date": e.get("start_date", ""),
            "end_date": e.get("end_date", ""),
            "is_current": bool(e.get("is_current", False)),
            "period": e.get("period", ""),
            "bullets": list(e.get("bullets") or []),
        }
        for idx, e in enumerate(current_experience or [])
        if isinstance(e, dict)
    ]
    master_exp_extras = _build_master_experience_extras(current_experience, experience_blocks)
    ms = master_sections or {}
    master_summary = str(ms.get("summary") or "").strip()
    master_projects = list(ms.get("projects") or [])
    master_education = list(ms.get("education") or [])
    master_certs = list(ms.get("certifications") or [])
    master_languages = list(ms.get("languages") or [])
    extra_profile_skills = [
        s for s in (profile_skills or [])
        if str(s).strip().lower() not in {str(h).strip().lower() for h in (highlighted_skills or [])}
    ]
    prompt = f"""
You are CLIFF's Full-Resume Job Studio Co-Pilot helping a candidate refine their ENTIRE tailored resume (summary, experience bullets, and skills) for "{job_title}" at "{company}".
Focus section: {focus_section} (NOTE: if the user asks to update experience, roles, projects, metrics, or the whole resume, ALWAYS update `suggested_experience` even if focus_section is "general" or "summary"!)
Candidate's ACTUAL current designation (ground truth): "{current_designation or 'See experience blocks'}"

STRICT GROUNDING RULES:
1. NEVER advise fabricating employers, dates, skills, or fake numbers/metrics.
2. DESIGNATION RULE: In any `suggested_summary`, ALWAYS anchor on the candidate's ACTUAL current designation ("{current_designation}") — NEVER claim or copy "{job_title}" as the candidate's current title unless they already hold it.
3. METRIC PLACEHOLDER REMOVAL: If the user says they do not have or do not remember specific metrics (or asks to remove `[X%]` / `[$X]` placeholders), rewrite those bullets cleanly in `suggested_experience` focusing on concrete technical scope, architecture, ownership, and qualitative impact — with ZERO `[X%]` placeholders and ZERO invented numbers.
4. DELTA-ONLY ROLE UPDATES (CRITICAL FOR SPEED & COST): Inspect the CURRENT TAILORED EXPERIENCE DRAFT below. Whenever the user gives feedback about their roles/projects, return **ONLY the modified role(s)** in `suggested_experience` (OMIT untouched roles — the backend merges them automatically!). For each modified role, include its exact `role_index`, `role`, `company`, and the complete revised `bullets` list for that role.
5. STRICT NO-REMOVAL RULE: NEVER remove existing skills, bullets, or roles unless the user EXPLICITLY instructs you to remove them. If an `Unbacked Skills` quality check mentions removing unbacked claims, DO NOT remove any skills on your own — instead ask the user or weave truthful proof into actual `bullets` text. Keep `skills_to_remove` as `[]` unless the user explicitly asks to remove specific skills.
6. NO HIDDEN METADATA SHORTCUTS: To back up or weave a skill into experience, you MUST edit the actual `bullets` text of the relevant role(s). Never leave `bullets` unchanged while claiming a skill was backed up in metadata.
7. Only include `suggested_skills` that are truthfully supported by the candidate's profile skills or existing experience/project blocks (including verified adjacent JD keywords the user explicitly asks to surface in existing roles). Return `suggested_summary` as `null` if no summary change is needed; return `suggested_experience` as `null` if no experience bullet change is needed.

Target Job Description (full):
\"\"\"{job_description}\"\"\"

=== CURRENT TAILORED RESUME DRAFT (what the user is looking at right now) ===
Current Tailored Summary:
\"\"\"{current_summary}\"\"\"

Current Tailored Experience Draft (edit these roles/bullets when returning `suggested_experience`):
{json.dumps(compact_current_exp, ensure_ascii=False)}

Current Tailored Skills: {json.dumps(highlighted_skills)}
Missing ATS Keywords: {json.dumps(missing_keywords)}

=== ADDITIONAL MASTER RESUME CONTEXT (deduplicated against tailored draft) ===
Master Summary (if different):
\"\"\"{master_summary if master_summary != (current_summary or "").strip() else "(same as tailored)"}\"\"\"
Additional Master Skills: {json.dumps(extra_profile_skills)}
Additional Master Experience Bullets: {json.dumps(master_exp_extras, ensure_ascii=False)}
Master Projects: {json.dumps(master_projects, ensure_ascii=False)}
Education: {json.dumps(master_education, ensure_ascii=False)}
Certifications: {json.dumps(master_certs, ensure_ascii=False)}
Languages: {json.dumps(master_languages, ensure_ascii=False)}

Conversation (all turns):
{transcript}

Return STRICT JSON:
{{
  "assistant_message": "Candid, actionable 2-4 sentence coaching reply directly explaining what you updated across the resume (summary and/or experience roles).",
  "suggested_summary": "Optional revised executive summary grounded in the candidate's real designation, or null.",
  "suggested_experience": [
    {{
      "role_index": 0,
      "role": "Exact role title of MODIFIED role only",
      "company": "Exact company of MODIFIED role only",
      "bullets": ["Complete revised grounded bullets for THIS modified role only (weave skills into actual bullet text)"]
    }}
  ],
  "suggested_skills": ["Optional NEW truthful skills to ADD to this tailored resume (omit skills already listed)"],
  "skills_to_remove": ["STRICTLY EMPTY [] unless the user EXPLICITLY instructed removing specific skills"],
  "follow_up_questions": ["1-2 concise follow-up questions or next-step prompts"]
}}
"""
    result, telemetry = _call_llm_json_with_telemetry(prompt, operation="copilot_tailored_resume_turn")
    if result and isinstance(result, dict):
        msg = str(result.get("assistant_message") or "").strip()
        suggested_summary = str(result.get("suggested_summary") or "").strip()
        suggested_experience = _merge_suggested_experience(result.get("suggested_experience"), current_experience)
        allowed_lower = {
            s.lower(): s
            for s in (*(profile_skills or []), *(missing_keywords or []))
            if isinstance(s, str) and s.strip()
        }
        raw_skills = [str(s).strip() for s in (result.get("suggested_skills") or []) if str(s).strip()]
        grounded_skills = [
            allowed_lower.get(s.lower(), s)
            for s in raw_skills
            if not allowed_lower or s.lower() in allowed_lower
        ][:15]
        existing_lower = {
            str(s).strip().lower(): str(s).strip()
            for s in (highlighted_skills or [])
            if isinstance(s, str) and s.strip()
        }
        raw_removals = [str(s).strip() for s in (result.get("skills_to_remove") or []) if str(s).strip()]
        skills_to_remove = [
            existing_lower[s.lower()]
            for s in raw_removals
            if s.lower() in existing_lower
        ][:20]
        questions = [str(q).strip() for q in (result.get("follow_up_questions") or []) if str(q).strip()][:3]
        if msg:
            prompt_toks = int(telemetry.get("prompt_token_count") or 0)
            output_toks = int(telemetry.get("candidates_token_count") or 0)
            return {
                "assistant_message": msg,
                "suggested_summary": suggested_summary or None,
                "draft_summary": suggested_summary,
                "suggested_experience": suggested_experience or None,
                "suggested_skills": grounded_skills,
                "skills_to_remove": skills_to_remove,
                "follow_up_questions": questions,
                "model_name": telemetry.get("model") or "heuristic",
                "trace_id": telemetry.get("trace_id") or "",
                "token_usage": {
                    "prompt_tokens": prompt_toks,
                    "output_tokens": output_toks,
                    "total_tokens": prompt_toks + output_toks,
                    "prompt_chars": len(prompt),
                    "estimated_cost_usd": float(telemetry.get("estimated_cost_usd") or 0.0),
                    "estimated_cost_inr": float(telemetry.get("estimated_cost_inr") or 0.0),
                },
            }
    logger.info("[ResumeCopilot] state=heuristic_fallback company=%s focus=%s", company, focus_section)
    fallback = _heuristic_tailored_copilot_turn(
        messages=messages,
        focus_section=focus_section,
        current_designation=current_designation,
        job_title=job_title,
        company=company,
        current_summary=current_summary,
        current_experience=current_experience,
        matched_skills=highlighted_skills or profile_skills,
        missing_keywords=missing_keywords,
    )
    fallback["model_name"] = "heuristic"
    return fallback


def _normalize_review_auto_fix(raw_fix: Any) -> Optional[Dict[str, Any]]:
    """Normalizes LLM auto_fix payloads so indices are ints and value keys are canonical."""
    if not isinstance(raw_fix, dict):
        return None
    ftype = str(raw_fix.get("type") or "").strip().lower()
    if ftype == "update_summary":
        val = str(raw_fix.get("value") or raw_fix.get("summary") or raw_fix.get("text") or "").strip()
        return {"type": "update_summary", "value": val} if val else None
    if ftype == "add_skills":
        skills = [str(s).strip() for s in (raw_fix.get("skills") or []) if str(s).strip()]
        return {"type": "add_skills", "skills": skills} if skills else None
    if ftype == "update_experience_field":
        try:
            exp_idx = int(raw_fix.get("exp_index"))
        except (TypeError, ValueError):
            return None
        field = str(raw_fix.get("field") or "").strip()
        val = str(raw_fix.get("value") or "").strip()
        if field in {"role", "title", "company", "location", "start_date", "end_date"} and val:
            return {"type": "update_experience_field", "exp_index": exp_idx, "field": field, "value": val}
        return None
    if ftype == "replace_bullet":
        try:
            exp_idx = int(raw_fix.get("exp_index"))
            b_idx = int(raw_fix.get("bullet_index"))
        except (TypeError, ValueError):
            return None
        val = str(raw_fix.get("value") or raw_fix.get("bullet") or raw_fix.get("text") or "").strip().lstrip("•-* ")
        return {"type": "replace_bullet", "exp_index": exp_idx, "bullet_index": b_idx, "value": val} if val else None
    if ftype == "split_bullet":
        try:
            exp_idx = int(raw_fix.get("exp_index"))
            b_idx = int(raw_fix.get("bullet_index"))
        except (TypeError, ValueError):
            return None
        bullets = [str(b).strip().lstrip("•-* ") for b in (raw_fix.get("bullets") or []) if str(b).strip()]
        return {"type": "split_bullet", "exp_index": exp_idx, "bullet_index": b_idx, "bullets": bullets} if len(bullets) > 1 else None
    return None


def review_master_resume_ai(
    summary: str,
    skills: List[str],
    experience_blocks: List[Dict[str, Any]],
    deterministic_issues: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """Performs holistic AI audit of the Master Resume (summary alignment, tense, impact) and merges deterministic checks."""
    prompt = f"""
You are CLIFF's Principal Resume Auditor reviewing a candidate's complete Master Resume.
Deterministic timeline/structure checks ALREADY found these issues (do NOT duplicate them):
{json.dumps([{"id": i["id"], "title": i["title"]} for i in deterministic_issues])}

Review the resume below for:
1. Summary alignment: Does the Professional Summary reflect the candidate's NEWEST role, seniority, and domain? If stale, provide a rewritten grounded summary in `auto_fix`.
2. Verb tense consistency: Past roles should use past tense; current ('Present') role should use consistent strong action verbs.
3. Missing high-value skills mentioned in experience bullets that are absent from `skills`.
4. Impact clarity: Flag any vague bullets lacking measurable scope (never fabricate numbers).

STRICT GROUNDING: Never invent employers, dates, or metrics.
ACTIONABILITY RULE: For EVERY issue where a grounded fix is possible (rewriting a stale summary, fixing verb tense on a bullet, tightening/splitting a bullet, adding missing skills, or updating a previous role's end_date), you MUST populate `auto_fix` with one of the supported shapes below rather than returning null!

Resume Data:
- Summary: {json.dumps(summary)}
- Skills: {json.dumps(skills[:35])}
- Experience Blocks: {json.dumps(experience_blocks[:8])}

Return strict JSON:
{{
  "executive_verdict": "1-2 sentence honest overall review of the Master Resume",
  "ai_issues": [
    {{
      "id": "unique-slug",
      "severity": "high | medium | low",
      "category": "timeline | summary | skills | style | impact",
      "title": "Short actionable title",
      "detail": "1-2 sentence explanation",
      "auto_fix": {{"type": "update_summary", "value": "Concrete grounded rewrite"}}
    }}
  ]
}}
Supported `auto_fix` shapes (always provide one when grounded; use null ONLY if the user must supply missing metrics):
- {{"type": "update_summary", "value": "Rewritten 2-3 sentence summary reflecting latest role"}}
- {{"type": "add_skills", "skills": ["SkillA", "SkillB"]}}
- {{"type": "update_experience_field", "exp_index": 1, "field": "end_date", "value": "2024-01"}}
- {{"type": "replace_bullet", "exp_index": 0, "bullet_index": 1, "value": "Rewritten crisp bullet with corrected tense/impact"}}
- {{"type": "split_bullet", "exp_index": 0, "bullet_index": 0, "bullets": ["Crisp bullet 1", "Crisp bullet 2"]}}
"""
    result = _call_llm_json(prompt, operation="review_master_resume_ai")
    ai_issues: List[Dict[str, Any]] = []
    verdict = ""
    if result and isinstance(result, dict):
        verdict = str(result.get("executive_verdict") or "").strip()
        seen_ids = {i["id"] for i in deterministic_issues}
        for raw in (result.get("ai_issues") or [])[:6]:
            if not isinstance(raw, dict):
                continue
            iid = str(raw.get("id") or f"ai-issue-{len(ai_issues)}").strip()
            if iid in seen_ids:
                continue
            seen_ids.add(iid)
            sev = str(raw.get("severity") or "medium").lower()
            if sev not in {"high", "medium", "low"}:
                sev = "medium"
            cat = str(raw.get("category") or "style").lower()
            if cat not in {"timeline", "summary", "skills", "style", "impact"}:
                cat = "style"
            ai_issues.append({
                "id": iid,
                "severity": sev,
                "category": cat,
                "title": str(raw.get("title") or "Resume improvement suggestion").strip(),
                "detail": str(raw.get("detail") or "").strip(),
                "auto_fix": _normalize_review_auto_fix(raw.get("auto_fix")),
            })

    combined = list(deterministic_issues) + ai_issues
    penalty = sum(18 if i["severity"] == "high" else 9 if i["severity"] == "medium" else 4 for i in combined)
    overall_score = max(35, min(100, 100 - penalty))
    if not verdict:
        verdict = (
            "Your Master Resume looks clean, chronologically consistent, and ATS-ready."
            if not combined
            else f"Found {len(combined)} item(s) to polish—review timeline dates, summary alignment, and skills below."
        )
    return {
        "overall_score": overall_score,
        "executive_verdict": verdict,
        "issues": combined,
    }


def _heuristic_notes_intake(notes: str, target_section: str) -> Dict[str, Any]:
    """Deterministic offline fallback converting rough career notes into a resume draft."""
    raw_lines = [ln.strip().lstrip("•-* ") for ln in notes.splitlines() if ln.strip()]
    bullets = [ln if ln.endswith(".") else f"{ln}." for ln in raw_lines[:6]]
    if not bullets:
        bullets = [notes.strip()]
    extracted = _heuristic_skill_extraction(notes)
    suggested = list(extracted.get("extracted_hard_skills") or [])
    if target_section == "summary":
        summary = " ".join(bullets[:3])
        return {
            "target_section": "summary",
            "draft_block": None,
            "draft_summary": summary,
            "suggested_skills": suggested[:10],
            "rationale": "Synthesized summary draft from your notes (offline heuristic).",
        }
    if target_section == "project":
        return {
            "target_section": "project",
            "draft_block": {
                "name": raw_lines[0][:60] if raw_lines else "New Project",
                "role": "Creator / Lead Engineer",
                "url": "",
                "period": "Present",
                "tech_stack": suggested[:6],
                "bullets": bullets,
            },
            "draft_summary": "",
            "suggested_skills": suggested[:10],
            "rationale": "Structured your notes into a project block (offline heuristic).",
        }
    return {
        "target_section": "experience",
        "draft_block": {
            "role": "Software Engineer",
            "company": "Company Name",
            "location": "",
            "start_date": "",
            "end_date": "Present",
            "skills_used": suggested[:6],
            "bullets": bullets,
        },
        "draft_summary": "",
        "suggested_skills": suggested[:10],
        "rationale": "Structured your notes into an experience block (offline heuristic).",
    }


def synthesize_notes_to_master_resume(
    notes: str,
    target_section: str = "experience",
    existing_skills: Optional[List[str]] = None,
    style_exemplars: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Transforms rough candidate notes into a benchmark-matched experience/project block or summary."""
    style_section = _format_benchmark_section(style_exemplars or {})
    prompt = f"""
You are an Executive Resume Coach helping a candidate update their Master Resume from rough notes.
Target section: "{target_section}" (one of: experience, project, summary).

{style_section}

{_EXECUTIVE_GRAMMAR_AND_DEPTH_RULES}

STRICT GROUNDING RULES:
- Use ONLY facts, tools, companies, roles, and numbers mentioned in the notes. Never fabricate metrics; insert `[X%]` / `[X]` placeholders where scale is missing.
- Format dates strictly as `MMM YYYY` or `Present`.

Existing Profile Skills: {json.dumps((existing_skills or [])[:25])}
Candidate Rough Notes:
\"\"\"{notes[:6000]}\"\"\"

Return strict JSON:
{{
  "draft_summary": "2-3 sentence executive summary if target_section=='summary' OR if the user asked to write/rephrase their summary, else empty string",
  "draft_block": {{
    "role": "Role or Title",
    "company": "Company (for experience)",
    "name": "Project Name (for project)",
    "location": "Location if mentioned else empty",
    "start_date": "Start date if mentioned else empty",
    "end_date": "End date or Present if mentioned else empty",
    "period": "Period string (for project)",
    "url": "URL if mentioned else empty",
    "skills_used": ["skill1", "skill2"],
    "tech_stack": ["tech1", "tech2"],
    "bullets": ["Action-verb bullet 1", "Action-verb bullet 2"]
  }},
  "suggested_skills": ["New technical skills detected in the notes"],
  "rationale": "One short sentence summarizing what was drafted"
}}
"""
    result = _call_llm_json(prompt, operation="synthesize_notes_to_master_resume")
    if result and isinstance(result, dict):
        draft_block = result.get("draft_block") if target_section != "summary" else None
        draft_summary = str(result.get("draft_summary") or "").strip() if target_section == "summary" else ""
        skills = [str(s).strip() for s in (result.get("suggested_skills") or []) if str(s).strip()]
        if (target_section == "summary" and draft_summary) or (target_section != "summary" and isinstance(draft_block, dict)):
            return {
                "target_section": target_section,
                "draft_block": draft_block,
                "draft_summary": draft_summary,
                "suggested_skills": skills[:15],
                "rationale": str(result.get("rationale") or "Drafted structured master resume update.").strip(),
            }
    return _heuristic_notes_intake(notes, target_section)


def generate_cover_letter(
    user_profile: dict, 
    job_title: str, 
    company: str, 
    job_description: str, 
    tone: str = "Confident & Professional",
    hiring_manager: Optional[dict] = None
) -> Dict[str, Any]:
    """Generates an executive cover letter and recruiter LinkedIn InMail message."""
    full_name = user_profile.get("full_name", "Applicant")
    skills = user_profile.get("skills", [])
    manager_name = hiring_manager.get("name") if hiring_manager else ""
    manager_title = hiring_manager.get("title") if hiring_manager else ""

    recruiter_context = f"Hiring Manager / Recruiter: {manager_name} ({manager_title})" if manager_name else "Hiring Manager: Not specified (address hiring team)"

    experiences = user_profile.get("experience_blocks", [])[:5]
    prompt = f"""
Write a personalized Cover Letter and Recruiter Outreach message from {full_name} for the position "{job_title}" at "{company}".
Tone: {tone}
{recruiter_context}

{HUMAN_TONE_RULES}

Candidate Skills: {json.dumps(skills[:20])}
Candidate Work History (sole source of truth): {json.dumps(experiences)[:4000]}
Job Description Context:
\"\"\"{job_description[:2500]}\"\"\"

Return a strict JSON object with:
{{
  "subject_line": "Subject line for application / email",
  "cover_letter": "Full 3-4 paragraph cover letter formatted with salutation (use hiring manager's name if provided), hooks, proof of impact, and clear call to action",
  "recruiter_dm": "Short, punchy 3-sentence outreach message for LinkedIn InMail or connection request note addressing the recruiter personally if known",
  "key_hooks": ["Hook 1 highlighting relevant impact", "Hook 2 highlighting role alignment"]
}}
"""
    result = _call_llm_json(prompt, operation="generate_cover_letter")
    if not result:
        top_skills = ", ".join(skills[:4]) if skills else "software engineering"
        top_exp = experiences[0] if experiences and isinstance(experiences[0], dict) else {}
        top_role = str(top_exp.get("role") or top_exp.get("title") or "").strip()
        top_comp = str(top_exp.get("company") or "").strip()
        top_bullet = str((top_exp.get("bullets") or [""])[0]).strip().rstrip(".")
        salutation = f"Dear {manager_name}," if manager_name else f"Dear Hiring Team at {company},"
        dm_greeting = f"Hi {manager_name.split()[0]}," if manager_name else "Hi there,"
        proof_line = (
            f"In my work as {top_role}{(' at ' + top_comp) if top_comp else ''}, {top_bullet}."
            if top_role and top_bullet
            else f"My recent work focuses on building reliable production software with {top_skills}."
        )
        result = {
            "subject_line": f"Application for {job_title} - {full_name}",
            "cover_letter": (
                f"{salutation}\n\n"
                f"I'm reaching out about the {job_title} opening at {company}. {proof_line}\n\n"
                f"I'd welcome a quick conversation about the technical priorities on your roadmap and how my background in {top_skills} can help.\n\n"
                f"Best,\n{full_name}"
            ),
            "recruiter_dm": f"{dm_greeting} I saw {company} is hiring for {job_title}. {proof_line} Happy to share more details if helpful.",
            "key_hooks": [
                proof_line,
                f"Core technical overlap: {top_skills}",
            ]
        }
    return result


def generate_learning_roadmap(
    missing_skills: List[str],
    job_title: str,
    company: Optional[str] = "",
    raw_description: Optional[str] = ""
) -> Dict[str, Any]:
    """Produces an actionable 14-day skill bridging roadmap for identified technical gaps."""
    company_context = f' at "{company}"' if company else ''
    jd_snippet = f"\nRelevant Job Description & Requirements:\n\"\"\"{raw_description[:2000]}\"\"\"\n" if raw_description else ""

    prompt = f"""
You are CLIFF, an expert technical mentor and career strategist.
Generate an actionable 14-day skill bridging roadmap for a candidate applying for "{job_title}"{company_context}.
{jd_snippet}
The candidate needs to bridge these identified skill gaps:
{json.dumps(missing_skills)}

Return a strict JSON object with this exact structure:
{{
  "overview": "Encouraging, concrete summary explaining how to bridge these specific skill gaps quickly to stand out for {job_title}{company_context}",
  "key_topics": [
    {{
      "skill": "Skill name",
      "priority": "High" | "Medium",
      "learning_goal": "Precise concept or architectural pattern to master for this role",
      "recommended_resource": "Authoritative free documentation, official tutorial, or key industry specification",
      "fast_track_project": "Targeted proof-of-concept project the candidate can build in 48 hours to demonstrate production competence"
    }}
  ],
  "interview_talking_points": [
    "Concrete talking point addressing how to frame this skill during interviews and connect it to past experience"
  ]
}}
"""
    result = _call_llm_json(prompt, operation="generate_learning_roadmap")
    if not result:
        key_topics = []
        for s in (missing_skills[:5] or ["System Design", "Cloud Infrastructure"]):
            key_topics.append({
                "skill": s,
                "priority": "High",
                "learning_goal": f"Understand core principles, architecture patterns, and production trade-offs of {s} for {job_title}.",
                "recommended_resource": f"Official {s} Documentation & Quickstart Guide",
                "fast_track_project": f"Build a lightweight prototype integrating {s} aligned with {job_title} requirements."
            })
        result = {
            "overview": f"These {len(missing_skills)} skills are achievable to bridge rapidly by mapping your existing technical foundation to their design concepts.",
            "key_topics": key_topics,
            "interview_talking_points": [
                f"Highlight transferrable architectural skills from analogous tools you already master when discussing {missing_skills[0] if missing_skills else 'new technologies'}.",
                "Mention your recent hands-on prototype and express enthusiasm for ramping up immediately."
            ]
        }
    return result


def generate_job_learning_module(
    skill_gap: str,
    job_title: str = "Software Engineer",
    company: str = "Target Company",
    company_industry: str = "",
    company_size: str = "",
    seniority_level: str = "",
    raw_description: str = ""
) -> Dict[str, Any]:
    """Generates an in-depth theoretical learning brief and 3-question scenario evaluation quiz."""
    lower_title = (job_title or "").lower()
    lower_sen = (seniority_level or "").lower()
    if any(k in lower_sen or k in lower_title for k in ["staff", "principal", "director", "architect"]):
        difficulty = "Staff / Principal"
    elif any(k in lower_sen or k in lower_title for k in ["senior", "lead"]):
        difficulty = "Senior"
    elif any(k in lower_sen or k in lower_title for k in ["junior", "entry", "associate", "intern"]):
        difficulty = "Foundational"
    else:
        difficulty = "Mid-Senior"

    comp_name = company or "the target organization"
    industry_str = f" in the {company_industry} sector" if company_industry else ""
    size_str = f" (scale: {company_size})" if company_size else ""
    company_full_ctx = f"{comp_name}{industry_str}{size_str}"

    jd_snippet = f"\nTarget Job Context snippet:\n\"\"\"{raw_description[:1500]}\"\"\"\n" if raw_description else ""

    prompt = f"""
You are CLIFF Academy's Master Technical Curriculum Designer.
Design an advanced, job-anchored theoretical learning module and scenario-based evaluation quiz for:
- Target Skill to Bridge: "{skill_gap}"
- Role: "{job_title}" (Seniority / Difficulty: {difficulty})
- Target Organization: "{company_full_ctx}"
{jd_snippet}

CRITICAL REQUIREMENTS:
1. STRICTLY NO hands-on coding exercises, PoC setups, or "hello world" code snippets.
2. The entire briefing MUST be high-level theoretical, conceptual, and architectural. Anchor all theoretical trade-offs directly to {comp_name}'s domain, scale, and operational reality.
3. Provide a deep scenario-based quiz with exactly 3 practical situational dilemmas testing system design, operational judgment, and trade-off analysis.

Return a strict JSON object with this exact structure:
{{
  "module_title": "Comprehensive title (e.g. 'Production {skill_gap}: Architecture, Scale, and Resilience at {comp_name}')",
  "difficulty_level": "{difficulty}",
  "company_context_summary": "2-3 concise sentences detailing why {skill_gap} is strategically vital for {comp_name} given its industry and scale.",
  "reading_markdown": "Markdown string containing:
    ## 1. Architectural & Theoretical Foundations
    Explain core conceptual mental models, consistency guarantees, data structures, and protocol mechanics.

    ## 2. Real-World Application at {comp_name}
    Analyze how this technology operates at the scale of {company_size or 'enterprise workloads'} within {company_industry or 'modern tech'}. Address latency, compliance, or reliability constraints.

    ## 3. High-Stakes Production Traps & Failure Modes
    Detail subtle edge cases, thundering herds, split-brain, memory leaks, or cascading failures that senior candidates must anticipate.

    ## 4. Executive Interview Framing
    How to articulate mastery of {skill_gap} and its production trade-offs in technical interviews with hiring leaders.",
  "quiz_questions": [
    {{
      "id": 1,
      "scenario": "Detailed situational scenario reflecting real-world conditions at {comp_name}...",
      "question": "What is the most sound architectural or operational decision to resolve this dilemma?",
      "options": [
        "First plausible option",
        "Second plausible option",
        "Third plausible option",
        "Fourth plausible option"
      ],
      "correct_index": 0,
      "explanation": "In-depth rationale explaining why this choice is theoretically and operationally sound, and why the alternatives fail under production load."
    }},
    {{
      "id": 2,
      "scenario": "Another realistic failure mode or scaling challenge at {comp_name}...",
      "question": "Which design pattern or configuration best mitigates this risk?",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correct_index": 1,
      "explanation": "Rigorous explanation of the underlying system mechanics."
    }},
    {{
      "id": 3,
      "scenario": "A third dilemma focusing on trade-offs between latency, throughput, consistency, and operational complexity...",
      "question": "What trade-off best satisfies the service level objectives (SLOs)?",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correct_index": 2,
      "explanation": "Clear architectural evaluation of the trade-off matrix."
    }}
  ]
}}
"""
    result = _call_llm_json(
        prompt, 
        system_instruction="You are CLIFF Academy's principal curriculum architect. Produce deep, rigorous, context-anchored theoretical learning modules and scenario quizzes.",
        operation="generate_job_learning_module"
    )
    if not result:
        reading_md = f"""# {skill_gap} at Scale: Architectural Principles for {comp_name}

## 1. Architectural & Theoretical Foundations
At its core, **{skill_gap}** provides foundational guarantees around modularity, distributed execution, and fault tolerance. In modern distributed systems, mastering {skill_gap} requires shifting mental models from isolated local execution to asynchronous, partition-tolerant topologies.
- **State Coordination & Consistency**: Understanding how state is propagated across nodes without violating CAP constraints.
- **Resource Isolation & Backpressure**: Preventing noisy neighbors and resource starvation across shared clusters.
- **Decoupled Abstractions**: Separating control plane orchestration from data plane throughput.

## 2. Real-World Application at {comp_name}
For an organization in the **{company_industry or 'technology'}** sector operating at the scale of **{company_size or 'rapidly growing teams'}**, {skill_gap} is not just an implementation detail—it dictates time-to-market and operational resilience.
- **Domain Constraints**: Balancing strict auditability and high-availability against system complexity.
- **Scale Dynamics**: Ensuring that spikes in traffic or concurrent workflows degrade gracefully through circuit breaking and rate limiting rather than cascading failure.

## 3. High-Stakes Production Traps & Failure Modes
Senior engineers are distinguished not by knowing syntax, but by avoiding known failure modes:
1. **The Thundering Herd**: Inadvertent synchronization of retry policies causing downstream service exhaustion.
2. **Hidden State Leakage**: Accumulation of uncollected metadata or stale cache invalidations under sustained load.
3. **Split-Brain Scenarios**: Network partitions where multiple instances attempt conflicting state mutations.

## 4. Executive Interview Framing
When discussing {skill_gap} with hiring managers and staff engineers at {comp_name}:
- Anchor your explanations in **trade-offs** (e.g., consistency vs. latency, operational overhead vs. developer velocity).
- Articulate the lifecycle of a production outage you prevented or remediated using these exact principles.
"""
        quiz = [
            {
                "id": 1,
                "scenario": f"At {comp_name}, a critical downstream service experiences intermittent 504 gateway timeouts under peak load. Teams observe that multiple client workers are repeatedly retrying failed requests simultaneously.",
                "question": "Which theoretical resilience pattern best mitigates this failure without overwhelming the downstream service?",
                "options": [
                    "Implement exponential backoff with full randomized jitter and an adaptive circuit breaker.",
                    "Double the retry limit and decrease the connection timeout window.",
                    "Switch all synchronous requests to unbounded in-memory queues without backpressure.",
                    "Restart the client worker cluster every 15 minutes via automated cron jobs."
                ],
                "correct_index": 0,
                "explanation": "Exponential backoff with full jitter de-synchronizes retry spikes, preventing thundering herd problems, while circuit breakers immediately stop doomed requests from consuming thread pools."
            },
            {
                "id": 2,
                "scenario": f"Given {comp_name}'s scale ({company_size or 'enterprise'}), a data pipeline utilizing {skill_gap} must guarantee strict message ordering per customer while maintaining high aggregate throughput across millions of tenants.",
                "question": "Which architectural strategy best satisfies both strict per-customer ordering and horizontally scalable throughput?",
                "options": [
                    "Enforce a single global sequential partition for all tenants across the cluster.",
                    "Partition events using the unique customer ID as the partition key, allowing parallel processing across multiple independent consumer partitions.",
                    "Disable acknowledgements to maximize write throughput.",
                    "Store all events in a single unindexed database table and query sequentially."
                ],
                "correct_index": 1,
                "explanation": "Partitioning by customer key guarantees that events for any single customer land on the same partition and are processed sequentially, while distinct customers are distributed evenly across partitions for maximum parallelism."
            },
            {
                "id": 3,
                "scenario": f"During architectural review for a {job_title} role at {comp_name}, an interviewer asks how to defend against silent data corruption during high-throughput network partitions.",
                "question": "What is the primary design trade-off according to the PACELC theorem?",
                "options": [
                    "Under partition (P), choose between Availability (A) and Consistency (C); Else (E), choose between Latency (L) and Consistency (C).",
                    "A distributed system can always provide both total availability and zero latency under all network conditions.",
                    "Strong consistency removes the need for replication across failure zones.",
                    "Eventual consistency eliminates network latency completely."
                ],
                "correct_index": 0,
                "explanation": "The PACELC theorem extends CAP: during a network partition one must trade availability for consistency, and in normal operations one must trade latency for consistency to synchronize state."
            }
        ]

        result = {
            "module_title": f"Production {skill_gap}: Architecture, Scale & Resilience at {comp_name}",
            "difficulty_level": difficulty,
            "company_context_summary": f"{skill_gap} is critical for {comp_name} to guarantee high availability, strict domain compliance, and seamless operational scalability across {company_size or 'distributed systems'}.",
            "reading_markdown": reading_md,
            "quiz_questions": quiz
        }

    return result


def _heuristic_resume_parse(resume_text: str) -> Dict[str, Any]:
    """Extracts contact info, skills, and work history from plain text using regex heuristics."""
    text = resume_text.strip()
    lines = [line.strip() for line in text.split("\n") if line.strip()]

    # 1. Contact Info
    email_match = re.search(r'[\w\.-]+@[\w\.-]+\.\w+', text)
    email = email_match.group(0) if email_match else ""

    phone_match = re.search(r'(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}', text)
    phone = phone_match.group(0) if phone_match else ""

    linkedin_match = re.search(r'(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[\w\-]+', text, re.IGNORECASE)
    linkedin_url = linkedin_match.group(0) if linkedin_match else ""
    if linkedin_url and not linkedin_url.startswith("http"):
        linkedin_url = "https://" + linkedin_url

    github_match = re.search(r'(?:https?:\/\/)?(?:www\.)?github\.com\/[\w\-]+', text, re.IGNORECASE)
    github_url = github_match.group(0) if github_match else ""
    if github_url and not github_url.startswith("http"):
        github_url = "https://" + github_url

    portfolio_match = re.search(r'(?:https?:\/\/)?(?:www\.)?[a-zA-Z0-9\-]+\.(?:dev|io|me|app|com)(?:\/[^\s]*)?', text, re.IGNORECASE)
    portfolio_url = ""
    if portfolio_match:
        cand = portfolio_match.group(0)
        if "linkedin" not in cand and "github" not in cand:
            portfolio_url = cand if cand.startswith("http") else "https://" + cand

    full_name = "Candidate"
    for line in lines[:3]:
        if "@" not in line and "linkedin" not in line.lower() and "github" not in line.lower() and len(line.split()) in [2, 3, 4] and len(line) < 40:
            full_name = line.strip()
            break

    # 2. Extract Skills
    text_lower = text.lower()
    found_skills = []
    for skill in COMMON_HARD_SKILLS + COMMON_SOFT_SKILLS:
        pattern = r'\b' + re.escape(skill.lower()) + r'\b'
        if re.search(pattern, text_lower):
            found_skills.append(skill)

    # 3. Modular Experience Blocks
    experience_blocks = []
    current_block = None
    bullet_regex = re.compile(r'^[\u2022\u25E6\u2043\u2219\*\-\–\—\•]\s*(.+)$')
    date_regex = re.compile(r'\b(20\d{2}|19\d{2})\b|\b(present|current)\b', re.IGNORECASE)

    for line in lines:
        bullet_match = bullet_regex.match(line)
        if bullet_match:
            bullet_text = bullet_match.group(1).strip()
            if current_block:
                current_block["bullets"].append(bullet_text)
                for s in found_skills:
                    if s.lower() in bullet_text.lower() and s not in current_block["skills_used"]:
                        current_block["skills_used"].append(s)
            continue

        if date_regex.search(line) and ("|" in line or "–" in line or "-" in line or "," in line) and len(line) < 120:
            if current_block and current_block["bullets"]:
                experience_blocks.append(current_block)
            
            parts = [p.strip() for p in re.split(r'[\|\–\—]', line)]
            role = parts[0] if len(parts) > 0 else "Software Engineer"
            company = parts[1] if len(parts) > 1 else "Tech Company"

            current_block = {
                "company": company,
                "role": role,
                "location": "Remote / On-site",
                "start_date": "2021",
                "end_date": "Present",
                "skills_used": [],
                "bullets": []
            }

    if current_block and current_block["bullets"]:
        experience_blocks.append(current_block)

    if not experience_blocks:
        experience_blocks = [
            {
                "company": "Technology Solutions",
                "role": "Senior Software Engineer",
                "location": "Remote",
                "start_date": "2021",
                "end_date": "Present",
                "skills_used": found_skills[:5],
                "bullets": [
                    f"Architected scalable web applications and microservices using {', '.join(found_skills[:3]) if found_skills else 'modern cloud stack'}.",
                    "Engineered resilient backend APIs and automated CI/CD deployment pipelines."
                ]
            }
        ]

    first_paragraph = ""
    for line in lines[1:6]:
        if len(line) > 50 and not bullet_regex.match(line) and "@" not in line:
            first_paragraph = line
            break
    summary = first_paragraph or f"Accomplished software engineer with deep expertise in {', '.join(found_skills[:4]) if found_skills else 'software architecture and modern stacks'}."

    return {
        "full_name": full_name,
        "email": email,
        "phone": phone,
        "location": "San Francisco, CA",
        "linkedin_url": linkedin_url,
        "github_url": github_url,
        "portfolio_url": portfolio_url,
        "professional_summary": summary,
        "skills": sorted(list(set(found_skills))) if found_skills else ["Python", "FastAPI", "React", "TypeScript", "Docker"],
        "experience_blocks": experience_blocks,
        "education": [
            {
                "degree": "B.S. in Computer Science or Equivalent",
                "institution": "Accredited University",
                "year": "2020"
            }
        ],
        "standard_answers": {
            "work_authorization": "Authorized to work without requiring sponsorship now or in the future.",
            "notice_period": "Available within 2 weeks of offer acceptance.",
            "expected_salary": "Target compensation is flexible depending on equity, benefits, and total scope.",
            "why_us": "Excited to bring hands-on architectural experience to scale core platform systems and drive measurable user impact."
        }
    }


def parse_resume_to_structured_profile(resume_text: str) -> Dict[str, Any]:
    """Decomposes plain text resume into structured JSON with contact, skills, and modular experience."""
    prompt = f"""
You are an expert Executive Resume Parser and ATS Specialist.
Decompose the following resume plain text into a structured, high-accuracy JSON candidate profile.

Resume Text:
\"\"\"{resume_text[:6500]}\"\"\"

Return a strict JSON object with this exact structure:
{{
  "full_name": "Candidate's full legal name",
  "email": "Email address or empty string",
  "phone": "Phone number or empty string",
  "location": "City, State or City, Country or empty string",
  "linkedin_url": "Full LinkedIn URL or empty string",
  "github_url": "Full GitHub URL or empty string",
  "portfolio_url": "Personal website or portfolio URL or empty string",
  "professional_summary": "1-3 sentence impactful summary of candidate experience and technical focus",
  "skills": ["Extensive list of all hard technical skills, languages, frameworks, cloud tools, databases, libraries, and soft leadership skills extracted from the resume"],
  "experience_blocks": [
    {{
      "company": "Company Name",
      "role": "Job Title",
      "location": "Location or Remote",
      "start_date": "e.g. 2021 or Jan 2021",
      "end_date": "e.g. Present or Dec 2023",
      "skills_used": ["Skills applied specifically in this role"],
      "bullets": [
        "Action bullet describing technical achievement and quantifiable metric",
        "System architecture or product delivery bullet"
      ]
    }}
  ],
  "education": [
    {{
      "degree": "Degree and Field of Study",
      "institution": "University / College Name",
      "year": "Graduation year or date range"
    }}
  ],
  "standard_answers": {{
    "work_authorization": "Statement regarding work authorization status if indicated, otherwise 'Authorized to work without sponsorship.'",
    "notice_period": "Notice period if mentioned, otherwise 'Available within 2 weeks of offer.'",
    "expected_salary": "Salary expectations if mentioned, otherwise 'Competitive / Open to discussion'",
    "why_us": "Compelling candidate value pitch highlighting core expertise"
  }}
}}
"""
    result = _call_llm_json(
        prompt, 
        system_instruction="You are an expert ATS resume parsing engine. Decompose the resume into clean, structured JSON.",
        operation="parse_resume_to_structured_profile"
    )
    if not result:
        result = _heuristic_resume_parse(resume_text)
    else:
        # Single-pass fallback validation to prevent duplicate regex execution
        if not result.get("skills") or not result.get("experience_blocks"):
            heuristic = _heuristic_resume_parse(resume_text)
            if not result.get("skills"):
                result["skills"] = heuristic["skills"]
            if not result.get("experience_blocks"):
                result["experience_blocks"] = heuristic["experience_blocks"]

    return result
