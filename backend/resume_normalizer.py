"""CLIFF Deterministic Resume Post-Processing, Normalization & Linting.

Enforces skill alias canonicalization and cross-category deduplication,
strict `MMM YYYY` / `Present` date standardization, recency-based bullet
budgeting, metric placeholder extraction, and pre-export resume linting.
"""

from datetime import datetime, timezone
import logging
import re
from typing import Any, Dict, List, Optional, Tuple

logger = logging.getLogger("cliff.resume_normalizer")

MAX_SKILL_CATEGORIES = 5
MAX_TOTAL_SKILLS = 40

SKILL_ALIASES: Dict[str, str] = {
    "react.js": "React",
    "reactjs": "React",
    "react 18": "React",
    "react 19": "React",
    "golang": "Go",
    "go lang": "Go",
    "go services": "Go",
    "aws s3": "S3",
    "amazon s3": "S3",
    "server-side rendering (ssr)": "SSR",
    "server-side rendering": "SSR",
    "server side rendering": "SSR",
    "node": "Node.js",
    "nodejs": "Node.js",
    "node.js": "Node.js",
    "next": "Next.js",
    "nextjs": "Next.js",
    "vue": "Vue.js",
    "vuejs": "Vue.js",
    "ts": "TypeScript",
    "js": "JavaScript",
    "postgres": "PostgreSQL",
    "postgresql db": "PostgreSQL",
    "k8s": "Kubernetes",
    "gcp": "GCP",
    "google cloud": "GCP",
    "google cloud platform": "GCP",
    "amazon web services": "AWS",
    "graphql api": "GraphQL",
    "graphql apis": "GraphQL",
    "rest": "REST APIs",
    "rest api": "REST APIs",
    "restful apis": "REST APIs",
    "restful api": "REST APIs",
    "tailwind": "Tailwind CSS",
    "tailwindcss": "Tailwind CSS",
    "ci/cd pipelines": "CI/CD",
    "scikit learn": "Scikit-Learn",
    "sklearn": "Scikit-Learn",
    "llm": "LLMs",
    "large language models": "LLMs",
    "mongo": "MongoDB",
    "py": "Python",
    "html": "HTML5",
    "css": "CSS3",
    "gemini api": "Google Gemini API",
    "openai": "OpenAI API",
    "github actions ci/cd": "GitHub Actions",
}

_CATEGORY_KEYWORDS: List[Tuple[str, Tuple[str, ...]]] = [
    (
        "Leadership & Delivery",
        (
            "leadership", "management", "mentor", "mentoring", "mentorship", "coaching",
            "agile", "scrum", "stakeholder", "strategy", "strategic", "roadmap", "hiring",
            "cross-functional", "ownership", "communication", "delivery", "product",
            "architecture", "system design", "tdd", "test-driven", "okr", "okrs",
        ),
    ),
    (
        "AI & Data",
        (
            "ai", "ml", "llm", "rag", "langchain", "pytorch", "tensorflow", "scikit",
            "pandas", "numpy", "vector", "pinecone", "chroma", "qdrant", "gemini",
            "openai", "kafka", "etl", "spark", "airflow", "analytics", "machine learning",
            "deep learning", "nlp", "data",
        ),
    ),
    (
        "Cloud & Infrastructure",
        (
            "aws", "s3", "ec2", "ecs", "lambda", "rds", "google cloud", "azure",
            "docker", "kubernetes", "terraform", "ci/cd", "github actions", "jenkins",
            "linux", "devops", "microservices", "distributed", "nginx", "cloudflare",
            "vercel", "observability", "prometheus", "grafana", "datadog",
        ),
    ),
    (
        "Databases & Storage",
        (
            "sql", "postgresql", "mysql", "sqlite", "mongodb", "redis", "cassandra",
            "dynamodb", "elasticsearch", "bigquery", "snowflake", "sqlalchemy", "prisma",
        ),
    ),
    (
        "Languages & Frameworks",
        (
            "python", "typescript", "javascript", "go", "java", "rust", "c++", "c#",
            "ruby", "php", "swift", "kotlin", "scala", "react", "next.js", "vue.js",
            "angular", "node.js", "express", "fastapi", "django", "flask", "spring",
            "tailwind", "html", "css", "graphql", "rest", "grpc", "websocket", "ssr",
            "vite", "webpack", "redux", "jest", "pytest", "cypress", "git",
        ),
    ),
]

_MONTH_NAMES = {
    "jan": 1, "january": 1, "feb": 2, "february": 2, "mar": 3, "march": 3,
    "apr": 4, "april": 4, "may": 5, "jun": 6, "june": 6,
    "jul": 7, "july": 7, "aug": 8, "august": 8, "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10, "nov": 11, "november": 11, "dec": 12, "december": 12,
}
_MONTH_ABBR = [
    "", "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
]

_METRIC_PLACEHOLDER_RE = re.compile(
    r"\[(?:[\$€£]?\s*[XN]\b[^\]]*|\d*\s*[%xX][^\]]*|insert\s+metric[^\]]*)\]"
)

_CASING_ALLOWLIST = {
    "FastAPI", "PostgreSQL", "GraphQL", "PyTorch", "TensorFlow", "ChromaDB",
    "TypeScript", "JavaScript", "GitHub", "LinkedIn", "OpenAI", "MySQL",
    "NoSQL", "MongoDB", "WebSockets", "DevOps", "MLOps", "FinOps", "SaaS",
    "PaaS", "IaaS", "APIs", "LLMs", "SDKs", "CLIs", "URLs", "SLAs", "SLOs",
    "KPIs", "OKRs", "EHRs", "HLDs", "LLDs", "iOS", "gRPC", "macOS", "PyTest",
    "NextJS", "NodeJS", "PowerBI", "BigQuery", "CloudRun", "PubSub", "DataFlow",
    "LangChain", "LangGraph", "SQLModel", "SQLAlchemy", "TailwindCSS",
    "VertexAI", "DynamoDB", "GitLab", "BitBucket", "CloudWatch", "OpenTelemetry",
    "Datadog", "k8s", "OAuth", "gVisor", "eBPF", "vLLM", "Phi3",
    "JAMstack", "WebRTC", "InstaVC", "Socket.io", "OpenSearch", "CloudFront",
    "CloudFormation", "CodeBuild", "CodePipeline", "EventBridge", "StepFunctions",
}

PAGE_BUDGET_WORD_THRESHOLD = 960  # ~2 pages at 480 words/page

_PRESENT_TO_PAST: Dict[str, str] = {
    "architect": "Architected", "automate": "Automated", "build": "Built",
    "collaborate": "Collaborated", "coordinate": "Coordinated", "create": "Created",
    "cut": "Cut", "decrease": "Decreased", "define": "Defined", "deliver": "Delivered",
    "design": "Designed", "develop": "Developed", "direct": "Directed",
    "drive": "Drove", "engineer": "Engineered", "establish": "Established",
    "execute": "Executed", "expand": "Expanded", "grow": "Grew",
    "implement": "Implemented", "improve": "Improved", "increase": "Increased",
    "launch": "Launched", "lead": "Led", "maintain": "Maintained",
    "manage": "Managed", "mentor": "Mentored", "migrate": "Migrated",
    "optimize": "Optimized", "oversee": "Oversaw", "own": "Owned",
    "partner": "Partnered", "pioneer": "Pioneered", "reduce": "Reduced",
    "refactor": "Refactored", "run": "Ran", "scale": "Scaled",
    "ship": "Shipped", "spearhead": "Spearheaded", "streamline": "Streamlined",
    "support": "Supported", "transform": "Transformed", "write": "Wrote",
}
_PAST_TO_PRESENT: Dict[str, str] = {
    past.lower(): pres.capitalize() for pres, past in _PRESENT_TO_PAST.items() if past.lower() != pres
}
_THIRD_PERSON_TO_BASE: Dict[str, str] = {
    "architects": "Architect", "automates": "Automate", "builds": "Build",
    "collaborates": "Collaborate", "coordinates": "Coordinate", "creates": "Create",
    "decreases": "Decrease", "defines": "Define", "delivers": "Deliver", "designs": "Design",
    "develops": "Develop", "directs": "Direct", "drives": "Drive",
    "engineers": "Engineer", "establishes": "Establish", "executes": "Execute",
    "expands": "Expand", "grows": "Grow", "implements": "Implement",
    "improves": "Improve", "increases": "Increase", "launches": "Launch",
    "leads": "Lead", "maintains": "Maintain", "manages": "Manage",
    "mentors": "Mentor", "migrates": "Migrate", "optimizes": "Optimize",
    "oversees": "Oversee", "owns": "Own", "partners": "Partner",
    "reduces": "Reduce", "runs": "Run", "scales": "Scale",
    "ships": "Ship", "spearheads": "Spearhead", "streamlines": "Streamline",
    "supports": "Support", "transforms": "Transform", "writes": "Write",
}


_LEADERSHIP_VERBS = {
    "lead", "led", "drive", "drove", "own", "owned", "spearhead", "spearheaded",
    "direct", "directed", "manage", "managed", "architect", "architected",
    "oversee", "oversaw", "mentor", "mentored", "define", "defined",
}

_BASE_CATEGORY_HINTS: List[Tuple[Tuple[str, ...], Tuple[str, ...]]] = [
    (
        ("leadership", "delivery", "management", "agile"),
        (
            "leadership", "management", "mentor", "mentoring", "mentorship", "coaching",
            "agile", "scrum", "stakeholder", "roadmap", "hiring", "delivery", "strategy",
            "cross-functional", "okr", "okrs", "kpi", "people management",
            "career development", "code & design reviews", "quarterly planning",
        ),
    ),
    (
        ("frontend", "front-end", "ui", "web"),
        ("react", "next.js", "vue.js", "angular", "typescript", "javascript", "html", "css", "tailwind", "ssr", "vite", "webpack", "redux", "cypress", "jest", "sass", "accessibility"),
    ),
    (
        ("cloud", "devops", "infra", "platform"),
        ("aws", "gcp", "google cloud", "s3", "ec2", "ecs", "lambda", "rds", "ses", "sqs", "sns", "api gateway", "cdk", "azure", "docker", "kubernetes", "terraform", "serverless", "ci/cd", "github actions", "jenkins", "linux", "nginx", "cloudflare", "vercel", "prometheus", "grafana", "datadog"),
    ),
    (
        ("backend", "back-end", "api", "service"),
        ("python", "go", "java", "node.js", "express", "express.js", "fastapi", "django", "flask", "spring", "ruby", "rust", "c#", "c++", "graphql", "rest", "grpc", "microservices", "websocket", "websockets", "kafka", "rabbitmq"),
    ),
    (
        ("database", "search", "storage", "data"),
        ("sql", "postgresql", "mysql", "sqlite", "mongodb", "redis", "cassandra", "dynamodb", "elasticsearch", "bigquery", "snowflake", "sqlalchemy", "prisma", "opensearch"),
    ),
    (
        ("collaboration", "design", "tool", "product"),
        ("figma", "jira", "confluence", "git", "github", "gitlab", "storybook", "miro", "linear", "notion", "slack", "design"),
    ),
    (
        ("ai", "ml", "machine learning", "llm"),
        ("ai", "ml", "llm", "rag", "langchain", "pytorch", "tensorflow", "scikit", "pandas", "numpy", "vector", "pinecone", "chroma", "qdrant", "gemini", "openai", "nlp", "etl", "spark", "airflow"),
    ),
]


def transition_bullet_to_past_tense(text: str) -> str:
    """Shifts a leading present-tense or third-person verb to past tense while preserving rest of bullet."""
    raw = str(text or "").strip()
    if not raw:
        return raw
    match = re.match(r"^([A-Za-z]+)(.*)$", raw, flags=re.DOTALL)
    if not match:
        return raw
    first_word, rest = match.group(1), match.group(2)
    low = first_word.lower()
    if low in _THIRD_PERSON_TO_BASE:
        base = _THIRD_PERSON_TO_BASE[low].lower()
        past = _PRESENT_TO_PAST.get(base)
        if past:
            return f"{past}{rest}"
    if low in _PRESENT_TO_PAST:
        return f"{_PRESENT_TO_PAST[low]}{rest}"
    return raw


def normalize_bullet_voice(text: str, is_current: bool) -> str:
    """Converts third-person '-s' leading verbs into implied first-person active voice."""
    raw = str(text or "").strip()
    if not raw:
        return raw
    match = re.match(r"^([A-Za-z]+)(.*)$", raw, flags=re.DOTALL)
    if not match:
        return raw
    first_word, rest = match.group(1), match.group(2)
    low = first_word.lower()
    if low in _THIRD_PERSON_TO_BASE:
        base = _THIRD_PERSON_TO_BASE[low]
        replacement = base if is_current else _PRESENT_TO_PAST.get(base.lower(), base)
        return f"{replacement}{rest}"
    return raw


def _has_keyword_boundary(text: str, keyword: str) -> bool:
    """Checks case-insensitive keyword match with word-boundary safety (prevents 'go' matching 'google')."""
    escaped = re.escape(keyword.lower())
    return bool(re.search(rf"(?<![a-z0-9]){escaped}(?![a-z0-9])", text.lower()))


def _extract_skill_subtokens(skill: str) -> set[str]:
    """Expands parenthetical grouped skills (e.g. 'AWS (Lambda, S3, SES)') into atomic dedupe keys."""
    canon = canonicalize_skill(skill)
    tokens: set[str] = set()
    if not canon:
        return tokens
    tokens.add(canon.lower())
    m = re.match(r"^([^(]+?)\s*\(([^)]+)\)$", canon)
    if m:
        prefix = m.group(1).strip()
        prefix_canon = canonicalize_skill(prefix)
        if prefix_canon:
            tokens.add(prefix_canon.lower())
        for part in re.split(r"[,;/]", m.group(2)):
            item = part.strip()
            if not item:
                continue
            item_canon = canonicalize_skill(item)
            if item_canon:
                tokens.add(item_canon.lower())
            if prefix_canon:
                combined = canonicalize_skill(f"{prefix_canon} {item}")
                if combined:
                    tokens.add(combined.lower())
                tokens.add(f"{prefix_canon.lower()} {item.lower()}")
    return tokens


_NON_PLURAL_SKILL_SUFFIXES = (
    "ss", "js", "css", "aws", "k8s", "postgres", "redis",
    "ios", "macos", "devops", "mlops", "finops", "saas", "paas", "iaas",
)


def _strip_skill_version(token: str) -> str:
    """Strips trailing numeric version qualifiers (e.g. 'python 3.11' -> 'python')."""
    return re.sub(r"\s+v?\d+(?:\.\d+)*$", "", token).strip()


def normalize_skill_match_tokens(skill: str) -> set[str]:
    """Produces normalized, word-safe matching keys for a skill without substring collisions."""
    raw = re.sub(r"\s+", " ", str(skill or "").strip())
    if not raw:
        return set()

    parts = [p.strip() for p in re.split(r"\s+/\s+", raw) if p.strip()] or [raw]
    tokens: set[str] = set()
    for part in parts:
        for tok in _extract_skill_subtokens(part):
            tokens.add(tok)
            versionless = _strip_skill_version(tok)
            if versionless and versionless != tok:
                canon_v = canonicalize_skill(versionless).lower()
                tokens.add(versionless)
                if canon_v:
                    tokens.add(canon_v)

    expanded: set[str] = set(tokens)
    for tok in tokens:
        if len(tok) >= 4 and tok.endswith("s") and not tok.endswith(_NON_PLURAL_SKILL_SUFFIXES):
            singular = tok[:-1]
            expanded.add(singular)
            canon_s = canonicalize_skill(singular).lower()
            if canon_s:
                expanded.add(canon_s)
    return expanded


def normalize_numeric_ranges(text: str) -> str:
    """Removes stray spaces around en-dashes in numeric ranges (e.g., '~25– 30%' -> '~25–30%')."""
    if not text:
        return text
    return re.sub(
        r"(\d)\s*[–—]\s*(\d)",
        r"\1–\2",
        text,
    )


def _parse_year_month(date_str: str) -> Optional[Tuple[int, int]]:
    """Extracts `(year, month)` from a normalized date string (defaults month to 1 if year-only)."""
    norm = normalize_resume_date(date_str)
    if not norm or is_present_date(norm):
        return None
    m_named = re.match(r"^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+((?:19|20)\d{2})$", norm)
    if m_named:
        return int(m_named.group(2)), _MONTH_NAMES[m_named.group(1).lower()]
    m_yr = re.match(r"^((?:19|20)\d{2})$", norm)
    if m_yr:
        return int(m_yr.group(1)), 1
    return None


def compute_total_experience_years(
    experience: List[Dict[str, Any]],
    reference_date: Optional[Tuple[int, int]] = None,
) -> int:
    """Calculates total career span in full years from earliest start_date to latest end_date."""
    now = datetime.now(timezone.utc)
    ref_ym = reference_date if reference_date is not None else (now.year, now.month)
    earliest: Optional[Tuple[int, int]] = None
    latest: Optional[Tuple[int, int]] = None

    for exp in experience or []:
        if not isinstance(exp, dict):
            continue
        start_ym = _parse_year_month(str(exp.get("start_date") or ""))
        if start_ym and (earliest is None or start_ym < earliest):
            earliest = start_ym
        raw_end = str(exp.get("end_date") or "")
        end_ym = ref_ym if (bool(exp.get("is_current")) or is_present_date(raw_end)) else _parse_year_month(raw_end)
        if end_ym and (latest is None or end_ym > latest):
            latest = end_ym

    if earliest is None or latest is None or latest < earliest:
        return 0
    total_months = (latest[0] - earliest[0]) * 12 + (latest[1] - earliest[1])
    return max(0, total_months // 12)


def sync_summary_experience_years(
    summary: str,
    experience: List[Dict[str, Any]],
    reference_date: Optional[Tuple[int, int]] = None,
) -> str:
    """Updates outdated 'X+ years' claims in Professional Summary when career span exceeds X."""
    if not summary:
        return summary
    computed = compute_total_experience_years(experience, reference_date=reference_date)
    if computed <= 0:
        return summary

    def _upgrade(match: re.Match) -> str:
        stated = int(match.group(1))
        if computed > stated:
            return f"{computed}{match.group(2)}"
        return match.group(0)

    return re.sub(r"\b(\d{1,2})(\+\s+years?\b)", _upgrade, summary, flags=re.IGNORECASE)


def fix_casing_typos(text: str) -> str:
    """Auto-corrects mid-word uppercase anomalies (e.g. 'HEalthcare' -> 'Healthcare') while preserving tech terms."""
    if not text:
        return text

    def _replace(match: re.Match) -> str:
        tok = match.group(0)
        if tok in _CASING_ALLOWLIST or tok.isupper() or tok.islower():
            return tok
        if re.match(r"^[A-Z]{2,}[a-z]{3,}$", tok):
            return tok[0].upper() + tok[1:].lower()
        if re.search(r"[a-z][A-Z]{2,}", tok):
            return tok[0] + tok[1:].lower()
        return tok

    return re.sub(r"\b[A-Za-z][A-Za-z0-9]*\b", _replace, text)


def _match_skill_to_existing_category(skill: str, category_names: List[str]) -> Optional[str]:
    """Finds the best matching existing base category name for a skill using word-boundary matching."""
    skill_low = skill.lower()
    for cat_tokens, skill_keywords in _BASE_CATEGORY_HINTS:
        if any(_has_keyword_boundary(skill_low, kw) for kw in skill_keywords):
            for name in category_names:
                name_low = name.lower()
                if any(tok in name_low for tok in cat_tokens):
                    return name
    return None


def merge_skills_into_base_categories(
    base_categories: List[Dict[str, Any]],
    new_skills: List[str],
    new_category_threshold: int = 3,
) -> Tuple[List[Dict[str, Any]], List[str]]:
    """Routes new skills into existing base SkillCategory buckets with parenthetical sub-token dedupe.

    Creates a new category (e.g., 'AI & Data') only when `new_category_threshold`
    or more new skills do not fit any existing base category.
    """
    categories: List[Dict[str, Any]] = []
    seen_global: set[str] = set()
    for entry in base_categories or []:
        if not isinstance(entry, dict):
            continue
        name = re.sub(r"\s+", " ", str(entry.get("category") or "").strip())
        if not name:
            continue
        cleaned_items: List[str] = []
        for raw in entry.get("items") or []:
            canon = canonicalize_skill(raw)
            if not canon or canon.lower() in seen_global:
                continue
            seen_global.update(_extract_skill_subtokens(canon))
            cleaned_items.append(canon)
        if cleaned_items:
            categories.append({"category": name, "items": cleaned_items})

    if not categories:
        grouped = group_flat_skills_into_categories(new_skills or [])
        return grouped, flatten_skill_categories(grouped)

    cat_names = [c["category"] for c in categories]
    cat_lookup = {c["category"]: c for c in categories}
    unmatched: List[str] = []
    added: List[str] = []

    for raw in new_skills or []:
        canon = canonicalize_skill(raw)
        if not canon or canon.lower() in seen_global:
            continue
        seen_global.update(_extract_skill_subtokens(canon))
        target = _match_skill_to_existing_category(canon, cat_names)
        if target:
            cat_lookup[target]["items"].append(canon)
            added.append(canon)
        else:
            unmatched.append(canon)

    if len(unmatched) >= new_category_threshold:
        ai_hits = sum(1 for s in unmatched if any(_has_keyword_boundary(s, k) for k in ("ai", "ml", "llm", "llms", "rag", "kafka", "etl", "data", "pytorch", "vector", "nlp", "spark")))
        new_label = "AI & Data" if ai_hits >= 1 else "Additional Technologies"
        categories.append({"category": new_label, "items": unmatched})
        added.extend(unmatched)
    elif unmatched:
        fallback_cat = next((c for c in categories if "back" in c["category"].lower() or "lang" in c["category"].lower()), categories[-1])
        fallback_cat["items"].extend(unmatched)
        added.extend(unmatched)

    return categories, added


def canonicalize_skill(raw: str) -> str:
    """Maps a raw skill string to its canonical display name."""
    cleaned = re.sub(r"\s+", " ", str(raw or "").strip())
    if not cleaned:
        return ""
    return SKILL_ALIASES.get(cleaned.lower(), cleaned)


def canonicalize_and_dedupe_skills(
    skills: List[str],
    max_skills: int = MAX_TOTAL_SKILLS,
) -> List[str]:
    """Canonicalizes aliases and deduplicates a flat skill list case-insensitively."""
    seen: set[str] = set()
    result: List[str] = []
    for raw in skills or []:
        canon = canonicalize_skill(raw)
        if not canon:
            continue
        key = canon.lower()
        if key not in seen:
            seen.add(key)
            result.append(canon)
            if len(result) >= max_skills:
                break
    return result


def _infer_skill_category(skill: str) -> str:
    """Assigns a deterministic category label for a canonical skill."""
    low = skill.lower()
    for category, keywords in _CATEGORY_KEYWORDS:
        if any(_has_keyword_boundary(low, kw) for kw in keywords):
            return category
    return "Languages & Frameworks"


def group_flat_skills_into_categories(
    skills: List[str],
    max_categories: int = MAX_SKILL_CATEGORIES,
    max_total_skills: int = MAX_TOTAL_SKILLS,
) -> List[Dict[str, Any]]:
    """Deterministically groups a flat skill list into categorized skill buckets."""
    canonical = canonicalize_and_dedupe_skills(skills, max_skills=max_total_skills)
    buckets: Dict[str, List[str]] = {}
    for skill in canonical:
        cat = _infer_skill_category(skill)
        buckets.setdefault(cat, []).append(skill)
    order = [c for c, _ in _CATEGORY_KEYWORDS]
    categories = [
        {"category": cat, "items": buckets[cat]}
        for cat in order
        if buckets.get(cat)
    ]
    return categories[:max_categories]


def normalize_skill_categories(
    raw_categories: Optional[List[Dict[str, Any]]],
    fallback_flat_skills: Optional[List[str]] = None,
    max_categories: int = MAX_SKILL_CATEGORIES,
    max_total_skills: int = MAX_TOTAL_SKILLS,
) -> List[Dict[str, Any]]:
    """Canonicalizes aliases and deduplicates skills globally across all categories."""
    if not raw_categories:
        return group_flat_skills_into_categories(
            fallback_flat_skills or [],
            max_categories=max_categories,
            max_total_skills=max_total_skills,
        )

    seen_global: set[str] = set()
    cat_order: List[str] = []
    cat_map: Dict[str, List[str]] = {}
    total = 0

    for entry in raw_categories:
        if not isinstance(entry, dict):
            continue
        cat_name = re.sub(r"\s+", " ", str(entry.get("category") or "").strip())
        if not cat_name:
            continue
        items = entry.get("items") or []
        if isinstance(items, str):
            items = [x.strip() for x in items.split(",") if x.strip()]
        for raw_skill in items:
            if total >= max_total_skills:
                break
            canon = canonicalize_skill(raw_skill)
            if not canon:
                continue
            key = canon.lower()
            if key in seen_global:
                continue
            seen_global.update(_extract_skill_subtokens(canon))
            if cat_name not in cat_map:
                if len(cat_order) >= max_categories:
                    target_cat = cat_order[-1]
                else:
                    cat_order.append(cat_name)
                    cat_map[cat_name] = []
                    target_cat = cat_name
            else:
                target_cat = cat_name
            cat_map[target_cat].append(canon)
            total += 1

    result = [{"category": c, "items": cat_map[c]} for c in cat_order if cat_map.get(c)]
    if not result and fallback_flat_skills:
        return group_flat_skills_into_categories(
            fallback_flat_skills,
            max_categories=max_categories,
            max_total_skills=max_total_skills,
        )
    return result


def flatten_skill_categories(
    categories: Optional[List[Dict[str, Any]]],
    max_skills: int = MAX_TOTAL_SKILLS,
) -> List[str]:
    """Flattens categorized skills into a canonical deduplicated flat list."""
    flat: List[str] = []
    for cat in categories or []:
        if isinstance(cat, dict):
            flat.extend(cat.get("items") or [])
    return canonicalize_and_dedupe_skills(flat, max_skills=max_skills)


def is_present_date(raw: str) -> bool:
    """Returns True if a date string represents an ongoing/current role."""
    text = str(raw or "").strip().lower()
    return text in {"present", "current", "now", "ongoing"} or any(
        tok in text for tok in ("present", "current")
    )


def normalize_resume_date(raw: str) -> str:
    """Standardizes dates to strict `MMM YYYY`, `Present`, or `YYYY` (when month absent)."""
    text = str(raw or "").strip()
    if not text:
        return ""
    if is_present_date(text):
        return "Present"

    cleaned = re.sub(r"(\d{1,2})(?:st|nd|rd|th)\b", r"\1", text, flags=re.IGNORECASE)
    cleaned = cleaned.replace(",", " ").strip()

    # ISO YYYY-MM or YYYY-MM-DD or YYYY/MM
    m_iso = re.search(r"\b((?:19|20)\d{2})[-/](\d{1,2})(?:[-/]\d{1,2})?\b", cleaned)
    if m_iso:
        year, month = int(m_iso.group(1)), int(m_iso.group(2))
        if 1 <= month <= 12:
            return f"{_MONTH_ABBR[month]} {year}"

    # MM/YYYY or MM-YYYY
    m_slash = re.search(r"\b(\d{1,2})[-/]((?:19|20)\d{2})\b", cleaned)
    if m_slash:
        month, year = int(m_slash.group(1)), int(m_slash.group(2))
        if 1 <= month <= 12:
            return f"{_MONTH_ABBR[month]} {year}"

    # Month name + optional day + year (e.g., "July 27 2026", "Jul. 2026", "27 July 2026")
    m_named = re.search(
        r"\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|"
        r"jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
        r"\.?\s+(?:\d{1,2}\s+)?((?:19|20)\d{2})\b",
        cleaned,
        flags=re.IGNORECASE,
    )
    if m_named:
        month = _MONTH_NAMES[m_named.group(1).lower()]
        return f"{_MONTH_ABBR[month]} {m_named.group(2)}"

    # Year-only fallback (do not fabricate a month)
    m_yr = re.search(r"\b((?:19|20)\d{2})\b", cleaned)
    if m_yr:
        return m_yr.group(1)

    logger.warning("[ResumeNormalizer] state=unparsed_date raw=%s", raw[:40])
    return text


def _extract_year(date_str: str) -> Optional[int]:
    """Extracts a 4-digit year from a normalized date string."""
    m = re.search(r"\b((?:19|20)\d{2})\b", str(date_str or ""))
    return int(m.group(1)) if m else None


def extract_missing_metrics(text: str) -> List[str]:
    """Extracts bracketed metric placeholders (e.g., `[X%]`, `[$X]`, `[X ms]`) from a bullet."""
    found = _METRIC_PLACEHOLDER_RE.findall(str(text or ""))
    seen: set[str] = set()
    unique: List[str] = []
    for tok in found:
        if tok not in seen:
            seen.add(tok)
            unique.append(tok)
    return unique


def max_bullets_for_role(
    end_date: str,
    is_current: bool,
    reference_year: Optional[int] = None,
) -> int:
    """Computes the recency-based maximum bullet budget for a role."""
    if is_current or is_present_date(end_date):
        return 6
    end_year = _extract_year(end_date)
    if end_year is None:
        return 6
    ref_year = reference_year if reference_year is not None else datetime.now(timezone.utc).year
    age = max(0, ref_year - end_year)
    if age <= 5:
        return 6
    if age <= 8:
        return 3
    return 2


def enforce_recency_bullet_budget(
    bullets: List[Any],
    end_date: str,
    is_current: bool,
    reference_year: Optional[int] = None,
) -> Tuple[List[Any], int]:
    """Trims a role's bullets to its recency budget and returns `(trimmed, cap)`."""
    cap = max_bullets_for_role(end_date, is_current, reference_year=reference_year)
    if len(bullets) > cap:
        logger.info(
            "[ResumeNormalizer] state=recency_trimmed original=%s cap=%s end_date=%s",
            len(bullets),
            cap,
            end_date,
        )
        return bullets[:cap], cap
    return bullets, cap


def _parse_period_into_dates(period: str) -> Tuple[str, str]:
    """Splits a period string like '2021 - Present' into `(start_date, end_date)`."""
    raw = str(period or "").strip()
    if not raw:
        return "", ""
    parts = re.split(r"\s*[-–—]\s*", raw, maxsplit=1)
    if len(parts) == 2:
        return parts[0].strip(), parts[1].strip()
    return raw, ""


def _format_standard_period(start_date: str, end_date: str) -> str:
    """Formats normalized start/end dates into a clean single-line ATS period."""
    if start_date and end_date:
        return f"{start_date} – {end_date}"
    return start_date or end_date


def _normalize_bullet_entry(raw_bullet: Any) -> Optional[Dict[str, Any]]:
    """Normalizes a string or BulletItem dict into `{'text': str, 'missing_metrics': list}`."""
    if isinstance(raw_bullet, dict):
        text = str(raw_bullet.get("text") or "").strip().lstrip("•-* ")
        explicit = [str(m).strip() for m in (raw_bullet.get("missing_metrics") or []) if str(m).strip()]
    else:
        text = str(raw_bullet or "").strip().lstrip("•-* ")
        explicit = []
    text = normalize_numeric_ranges(text)
    if not text:
        return None
    detected = extract_missing_metrics(text)
    merged = list(dict.fromkeys(detected + [m for m in explicit if m in text]))
    return {"text": text, "missing_metrics": merged}


def normalize_experience_item(
    raw_exp: Dict[str, Any],
    src_block: Optional[Dict[str, Any]] = None,
    reference_year: Optional[int] = None,
    enforce_budget: bool = True,
) -> Dict[str, Any]:
    """Normalizes a single experience item with standardized dates, is_current, and BulletItems."""
    src = src_block if isinstance(src_block, dict) else {}
    raw_start = str(raw_exp.get("start_date") or src.get("start_date") or "").strip()
    raw_end = str(raw_exp.get("end_date") or src.get("end_date") or "").strip()
    raw_period = str(raw_exp.get("period") or src.get("period") or "").strip()
    if (not raw_start and not raw_end) and raw_period:
        raw_start, raw_end = _parse_period_into_dates(raw_period)

    start_date = normalize_resume_date(raw_start)
    end_date = normalize_resume_date(raw_end)
    is_current = bool(raw_exp.get("is_current")) or is_present_date(end_date)
    if is_current and not end_date:
        end_date = "Present"

    raw_bullets = raw_exp.get("bullets") or raw_exp.get("bullet_items") or []
    bullet_items = [b for b in (_normalize_bullet_entry(item) for item in raw_bullets) if b is not None]
    if enforce_budget:
        bullet_items, _ = enforce_recency_bullet_budget(
            bullet_items, end_date, is_current, reference_year=reference_year
        )

    orig = raw_exp.get("original_bullets")
    if not isinstance(orig, list) or not orig:
        orig = [str(b).strip() for b in (src.get("bullets") or []) if str(b).strip()]

    role = str(raw_exp.get("role") or raw_exp.get("title") or src.get("role") or "Role").strip()
    company = str(raw_exp.get("company") or src.get("company") or "").strip()
    skills_used = canonicalize_and_dedupe_skills(raw_exp.get("skills_used") or src.get("skills_used") or [])

    return {
        "role": role,
        "title": role,
        "company": company,
        "location": str(raw_exp.get("location") or src.get("location") or "").strip(),
        "start_date": start_date,
        "end_date": end_date,
        "is_current": is_current,
        "period": _format_standard_period(start_date, end_date) or raw_period,
        "bullets": [b["text"] for b in bullet_items],
        "bullet_items": bullet_items,
        "original_bullets": orig,
        "skills_used": skills_used,
    }


def _check_casing_anomalies(
    text: str,
    location: str,
    prefix: str,
    target_path: str = "",
) -> List[Dict[str, Any]]:
    """Detects accidental Shift-key double-cap typos (e.g., 'HEalthcare', 'ENgineering') without flagging CamelCase tech terms."""
    warnings: List[Dict[str, Any]] = []
    tokens = re.findall(r"\b[A-Za-z][A-Za-z0-9]*\b", text or "")
    flagged: set[str] = set()
    for tok in tokens:
        if tok in _CASING_ALLOWLIST or tok.isupper() or tok.islower():
            continue
        # High-precision Shift-key slip-up: 2+ leading uppercase letters bleeding into 3+ lowercase letters
        if re.match(r"^[A-Z]{2,}[a-z]{3,}$", tok) and tok not in flagged:
            flagged.add(tok)
            fixed = tok[0].upper() + tok[1:].lower()
            warnings.append({
                "id": f"casing-{prefix}-{tok.lower()}",
                "severity": "high",
                "category_label": "Typo",
                "category": "casing",
                "message": f"Possible capitalization typo '{tok}' in {location}.",
                "location": location,
                "target_path": target_path,
                "fix_type": "auto_replace",
                "suggested_value": fixed,
                "original_value": tok,
            })
    return warnings


def _check_bullet_tense(
    bullet_text: str,
    is_current: bool,
    location: str,
    prefix: str,
    target_path: str = "",
) -> Optional[Dict[str, Any]]:
    """Verifies implied first-person verb tense matches current vs. past role status."""
    words = re.findall(r"[A-Za-z]+", bullet_text or "")
    if not words:
        return None
    first = words[0].lower()
    if first in _THIRD_PERSON_TO_BASE:
        suggested = _THIRD_PERSON_TO_BASE[first] if is_current else _PRESENT_TO_PAST.get(_THIRD_PERSON_TO_BASE[first].lower(), "Led")
        return {
            "id": f"tense-3p-{prefix}",
            "severity": "high",
            "category_label": "Grammar",
            "category": "tense",
            "message": f"Replace third-person '{words[0]}' with '{suggested}' in {location}.",
            "location": location,
            "target_path": target_path,
            "fix_type": "auto_replace",
            "suggested_value": suggested,
            "original_value": words[0],
        }
    if is_current and first in _PAST_TO_PRESENT:
        suggested = _PAST_TO_PRESENT[first]
        return {
            "id": f"tense-cur-{prefix}",
            "severity": "suggestion",
            "category_label": "Grammar",
            "category": "tense",
            "message": f"Current role uses past tense '{words[0]}' in {location}; prefer '{suggested}'.",
            "location": location,
            "target_path": target_path,
            "fix_type": "auto_replace",
            "suggested_value": suggested,
            "original_value": words[0],
        }
    if (not is_current) and first in _PRESENT_TO_PAST:
        suggested = _PRESENT_TO_PAST[first]
        return {
            "id": f"tense-past-{prefix}",
            "severity": "high",
            "category_label": "Grammar",
            "category": "tense",
            "message": f"Past role uses present tense '{words[0]}' in {location}; use '{suggested}'.",
            "location": location,
            "target_path": target_path,
            "fix_type": "auto_replace",
            "suggested_value": suggested,
            "original_value": words[0],
        }
    return None


def _estimate_resume_word_count(
    summary: str,
    experience_blocks: List[Dict[str, Any]],
    skill_categories: Optional[List[Dict[str, Any]]],
    education: Optional[List[Dict[str, Any]]],
) -> int:
    """Estimates total document word count to gate recency length warnings at >2 pages."""
    parts: List[str] = [summary or ""]
    for cat in skill_categories or []:
        if isinstance(cat, dict):
            parts.append(str(cat.get("category") or ""))
            parts.extend(str(s) for s in (cat.get("items") or []))
    for exp in experience_blocks or []:
        if isinstance(exp, dict):
            parts.extend([str(exp.get("role") or ""), str(exp.get("company") or "")])
            for b in exp.get("bullets") or []:
                parts.append(b.get("text", "") if isinstance(b, dict) else str(b or ""))
    for edu in education or []:
        if isinstance(edu, dict):
            parts.extend([str(edu.get("degree") or ""), str(edu.get("school") or "")])
    return len(" ".join(parts).split())


def _parse_year_month(raw_date: str) -> Optional[Tuple[int, int]]:
    """Parses 'MMM YYYY' or 'YYYY' into (year, month) for timeline comparison."""
    cleaned = str(raw_date or "").strip().lower()
    if not cleaned or is_present_date(cleaned):
        return None
    m = re.match(r"^([a-z]+)\s+(\d{4})$", cleaned)
    if m and m.group(1) in _MONTH_NAMES:
        return (int(m.group(2)), _MONTH_NAMES[m.group(1)])
    y = re.match(r"^(\d{4})$", cleaned)
    if y:
        return (int(y.group(1)), 1)
    return None


def _check_timeline_overlaps(experience_blocks: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Detects true multi-month overlapping dates between adjacent roles (same-month transitions allowed)."""
    warnings: List[Dict[str, Any]] = []
    parsed_roles: List[Tuple[int, str, Optional[Tuple[int, int]], Optional[Tuple[int, int]], str, str]] = []
    for idx, exp in enumerate(experience_blocks or []):
        if not isinstance(exp, dict):
            continue
        start_str = normalize_resume_date(str(exp.get("start_date") or ""))
        end_str = normalize_resume_date(str(exp.get("end_date") or ""))
        label = str(exp.get("company") or exp.get("role") or f"Role #{idx + 1}").strip()
        parsed_roles.append((idx, label, _parse_year_month(start_str), _parse_year_month(end_str), start_str, end_str))

    for i in range(len(parsed_roles) - 1):
        newer_idx, newer_label, newer_start, _, newer_start_str, _ = parsed_roles[i]
        older_idx, older_label, _, older_end, _, older_end_str = parsed_roles[i + 1]
        if not newer_start or not older_end:
            continue
        if older_end > newer_start:
            warnings.append({
                "id": f"timeline-overlap-{newer_idx}-{older_idx}",
                "severity": "warning",
                "category_label": "Timeline Overlap",
                "category": "timeline",
                "message": f"{older_label} (ended {older_end_str}) overlaps with {newer_label} (started {newer_start_str}). Verify dates.",
                "location": f"Experience #{newer_idx + 1} / #{older_idx + 1}",
                "target_path": f"experience[{older_idx}].end_date",
                "fix_type": "metric_prompt",
                "suggested_value": None,
                "original_value": older_end_str,
            })
    return warnings


_CONCEPT_STOPWORDS = frozenset({"and", "or", "of", "for", "with", "in", "on", "to", "the", "a", "an", "&"})


def _stem_word(word: str) -> str:
    """Light suffix stemmer for multi-word leadership/conceptual skill matching."""
    w = word.lower()
    for suffix in ("ation", "ment", "ing", "ers", "er", "es", "s"):
        if len(w) > len(suffix) + 3 and w.endswith(suffix):
            return w[: -len(suffix)]
    return w


def _is_skill_backed_in_corpus(skill: str, corpus: str, corpus_stems: set[str]) -> bool:
    """Returns True if skill is backed via exact token boundary or multi-word stem coverage."""
    tokens = normalize_skill_match_tokens(skill)
    if any(_has_keyword_boundary(corpus, tok) for tok in tokens):
        return True
    # For multi-word conceptual/compound phrases (e.g., "Engineering Management", "Code & Design Reviews"),
    # match when all content words' stems appear in the evidence corpus.
    words = [w for w in re.findall(r"[a-z0-9]+", str(skill or "").lower()) if w not in _CONCEPT_STOPWORDS]
    if len(words) >= 2 and all(len(w) >= 3 and not any(ch.isdigit() for ch in w) for w in words):
        stems = [_stem_word(w) for w in words]
        if all(st in corpus_stems for st in stems):
            return True
    return False


def _check_unbacked_skills(
    skill_categories: Optional[List[Dict[str, Any]]],
    experience_blocks: List[Dict[str, Any]],
    projects: Optional[List[Dict[str, Any]]] = None,
    summary: str = "",
) -> List[Dict[str, Any]]:
    """Flags skills in Core Skills that have zero supporting mention in Summary, Experience, or Projects."""
    skills = flatten_skill_categories(skill_categories, max_skills=60)
    if not skills:
        return []
    evidence_parts: List[str] = [str(summary or "")]
    for exp in experience_blocks or []:
        if not isinstance(exp, dict):
            continue
        evidence_parts.append(str(exp.get("role") or ""))
        for b in exp.get("bullets") or []:
            evidence_parts.append(b.get("text", "") if isinstance(b, dict) else str(b or ""))
    for proj in projects or []:
        if not isinstance(proj, dict):
            continue
        evidence_parts.extend([str(proj.get("name") or ""), str(proj.get("description") or "")])
        for b in proj.get("bullets") or []:
            evidence_parts.append(b.get("text", "") if isinstance(b, dict) else str(b or ""))

    corpus = " ".join(evidence_parts).strip().lower()
    if not corpus:
        return []

    corpus_stems = {_stem_word(w) for w in re.findall(r"[a-z0-9]+", corpus) if len(w) >= 3}
    unbacked = [skill for skill in skills if not _is_skill_backed_in_corpus(skill, corpus, corpus_stems)]

    if not unbacked:
        return []
    preview = ", ".join(unbacked[:8])
    extra = f" (+{len(unbacked) - 8} more)" if len(unbacked) > 8 else ""
    return [{
        "id": "unbacked-skills",
        "severity": "warning",
        "category_label": "Unbacked Skills",
        "category": "unbacked_skills",
        "message": f"{len(unbacked)} skill(s) in Core Skills have no proof in Experience or Projects: {preview}{extra}. Back them up in a bullet/project or remove unbacked claims.",
        "location": "Core Skills",
        "target_path": "skill_categories",
        "fix_type": "metric_prompt",
        "suggested_value": None,
        "original_value": None,
    }]


def _check_persona_mismatch(
    experience_blocks: List[Dict[str, Any]],
    summary: str,
    job_title: str,
    job_description: str,
) -> List[Dict[str, Any]]:
    """Flags EM headcount framing when the target JD asks for a hands-on IC / 'Team of One' builder."""
    jd_text = f"{job_title or ''} {job_description or ''}".lower()
    if not jd_text.strip():
        return []
    ic_signals = ("team of one", "hands-on", "individual contributor", "zero to one", "0-to-1", "rapid prototyping", "founding engineer", "lead engineer")
    em_jd_signals = ("people manager", "direct reports", "manage engineering teams", "engineering manager")
    is_ic_jd = any(s in jd_text for s in ic_signals) and not any(s in jd_text for s in em_jd_signals)
    if not is_ic_jd:
        return []

    recent_text = " ".join([
        summary or "",
        *[
            f"{e.get('role', '')} {' '.join(str(b) for b in (e.get('bullets') or []))}"
            for e in (experience_blocks or [])[:2]
            if isinstance(e, dict)
        ],
    ]).lower()
    em_resume_signals = ("engineering manager", "engineering teams", "direct reports", "people management", "led 3 engineering", "lead four engineering")
    if not any(s in recent_text for s in em_resume_signals):
        return []

    return [{
        "id": "persona-em-vs-ic",
        "severity": "warning",
        "category_label": "Role Framing",
        "category": "persona_mismatch",
        "message": "JD targets a hands-on IC / 'Team of One' builder while your recent framing emphasizes Engineering Manager headcount leadership. Foreground hands-on architecture, prototyping, and solo builds.",
        "location": "Summary & Recent Roles",
        "target_path": "summary",
        "fix_type": "metric_prompt",
        "suggested_value": None,
        "original_value": None,
    }]


def lint_resume(
    experience_blocks: List[Dict[str, Any]],
    education: Optional[List[Dict[str, Any]]] = None,
    skill_categories: Optional[List[Dict[str, Any]]] = None,
    summary: str = "",
    reference_year: Optional[int] = None,
    projects: Optional[List[Dict[str, Any]]] = None,
    job_title: str = "",
    job_description: str = "",
) -> List[Dict[str, Any]]:
    """Runs high-precision, page-budget-aware pre-export checks returning actionable LintIssues."""
    warnings: List[Dict[str, Any]] = []
    if summary:
        warnings.extend(_check_casing_anomalies(summary, "Summary", "summary", target_path="summary"))

    total_words = _estimate_resume_word_count(summary, experience_blocks or [], skill_categories, education)
    exceeds_two_pages = total_words > PAGE_BUDGET_WORD_THRESHOLD

    for idx, exp in enumerate(experience_blocks or []):
        if not isinstance(exp, dict):
            continue
        end_date = normalize_resume_date(str(exp.get("end_date") or ""))
        is_current = bool(exp.get("is_current")) or is_present_date(end_date)
        company_str = str(exp.get("company") or "").strip()
        role_str = str(exp.get("role") or "").strip()
        if company_str:
            warnings.extend(
                _check_casing_anomalies(company_str, f"Experience #{idx + 1}", f"exp-co-{idx}", target_path=f"experience[{idx}].company")
            )
        if role_str:
            warnings.extend(
                _check_casing_anomalies(role_str, f"Experience #{idx + 1}", f"exp-role-{idx}", target_path=f"experience[{idx}].role")
            )

        raw_bullets = exp.get("bullets") or []
        cap = max_bullets_for_role(end_date, is_current, reference_year=reference_year)
        if exceeds_two_pages and len(raw_bullets) > cap:
            label = company_str or role_str or f"Role #{idx + 1}"
            warnings.append({
                "id": f"recency-budget-{idx}",
                "severity": "suggestion",
                "category_label": "Length",
                "category": "recency",
                "message": f"Resume exceeds 2 pages; consider trimming {label} from {len(raw_bullets)} to {cap} bullets.",
                "location": f"Experience #{idx + 1}",
                "target_path": f"experience[{idx}].bullets",
                "fix_type": "llm_condense",
                "suggested_value": str(cap),
                "original_value": None,
            })

        for b_idx, bullet in enumerate(raw_bullets):
            text = bullet.get("text", "") if isinstance(bullet, dict) else str(bullet or "")
            loc = f"Experience #{idx + 1}, Bullet #{b_idx + 1}"
            b_path = f"experience[{idx}].bullets[{b_idx}]"
            warnings.extend(_check_casing_anomalies(text, loc, f"exp-{idx}-{b_idx}", target_path=b_path))
            tense_w = _check_bullet_tense(text, is_current, loc, f"exp-{idx}-{b_idx}", target_path=b_path)
            if tense_w:
                warnings.append(tense_w)
            placeholders = extract_missing_metrics(text)
            if placeholders:
                warnings.append({
                    "id": f"metrics-placeholder-{idx}-{b_idx}",
                    "severity": "high",
                    "category_label": "Missing Metric",
                    "category": "metrics",
                    "message": f"Fill in {', '.join(placeholders)} in {loc} before exporting.",
                    "location": loc,
                    "target_path": b_path,
                    "fix_type": "metric_prompt",
                    "suggested_value": placeholders[0],
                    "original_value": placeholders[0],
                })
            else:
                words = re.findall(r"[A-Za-z]+", text)
                first_w = words[0].lower() if words else ""
                has_number = bool(re.search(r"\d", text))
                if first_w in _LEADERSHIP_VERBS and not has_number and len(words) >= 6:
                    warnings.append({
                        "id": f"metrics-unquantified-{idx}-{b_idx}",
                        "severity": "suggestion",
                        "category_label": "Missing Metric",
                        "category": "metrics",
                        "message": f"Add a quantified outcome (e.g., [X%] or team/scale) to {loc}.",
                        "location": loc,
                        "target_path": b_path,
                        "fix_type": "metric_prompt",
                        "suggested_value": "[X%]",
                        "original_value": None,
                    })

    for e_idx, edu in enumerate(education or []):
        if not isinstance(edu, dict):
            continue
        grad_year = str(edu.get("end_date") or edu.get("year") or "").strip()
        if not grad_year:
            school = str(edu.get("school") or edu.get("degree") or f"Education #{e_idx + 1}").strip()
            warnings.append({
                "id": f"edu-missing-year-{e_idx}",
                "severity": "suggestion",
                "category_label": "Education",
                "category": "education",
                "message": f"'{school}' is missing a graduation year.",
                "location": f"Education #{e_idx + 1}",
                "target_path": f"education[{e_idx}].end_date",
                "fix_type": "inline_input",
                "suggested_value": None,
                "original_value": None,
            })

    total_skills = len(flatten_skill_categories(skill_categories))
    if total_skills > MAX_TOTAL_SKILLS:
        warnings.append({
            "id": "skills-cap-exceeded",
            "severity": "suggestion",
            "category_label": "Skills",
            "category": "skills",
            "message": f"Skills list has {total_skills} items (recommended max {MAX_TOTAL_SKILLS}).",
            "location": "Core Skills",
            "target_path": "skill_categories",
            "fix_type": "metric_prompt",
            "suggested_value": str(MAX_TOTAL_SKILLS),
            "original_value": None,
        })

    warnings.extend(
        _check_unbacked_skills(skill_categories, experience_blocks or [], projects=projects, summary=summary or "")
    )
    warnings.extend(_check_timeline_overlaps(experience_blocks or []))
    warnings.extend(_check_persona_mismatch(experience_blocks or [], summary or "", job_title, job_description))

    return warnings


def normalize_tailored_resume(
    raw_data: Dict[str, Any],
    experience_blocks: Optional[List[Dict[str, Any]]] = None,
    fallback_skills: Optional[List[str]] = None,
    education: Optional[List[Dict[str, Any]]] = None,
    reference_year: Optional[int] = None,
) -> Dict[str, Any]:
    """Post-processes LLM/heuristic tailored resume output into a canonical, linted payload."""
    source_blocks = experience_blocks or []
    raw_cats = raw_data.get("skill_categories") or raw_data.get("skills")
    if isinstance(raw_cats, list) and raw_cats and isinstance(raw_cats[0], str):
        flat_input = raw_cats
        raw_cats = None
    else:
        flat_input = raw_data.get("highlighted_skills") or fallback_skills or []

    skill_categories = normalize_skill_categories(raw_cats, fallback_flat_skills=flat_input)
    highlighted_skills = flatten_skill_categories(skill_categories)

    raw_exp = raw_data.get("tailored_experience") or raw_data.get("experience") or []
    normalized_exp: List[Dict[str, Any]] = []
    for idx, item in enumerate(raw_exp if isinstance(raw_exp, list) else []):
        if not isinstance(item, dict):
            continue
        src = source_blocks[idx] if idx < len(source_blocks) and isinstance(source_blocks[idx], dict) else {}
        normalized_exp.append(
            normalize_experience_item(item, src_block=src, reference_year=reference_year, enforce_budget=True)
        )

    summary = str(raw_data.get("tailored_summary") or raw_data.get("summary") or "").strip()
    notes = str(raw_data.get("match_strategy_notes") or "").strip()
    warnings = lint_resume(
        normalized_exp,
        education=education,
        skill_categories=skill_categories,
        summary=summary,
        reference_year=reference_year,
    )
    logger.info(
        "[ResumeNormalizer] state=normalized categories=%s skills=%s roles=%s warnings=%s",
        len(skill_categories),
        len(highlighted_skills),
        len(normalized_exp),
        len(warnings),
    )
    return {
        "tailored_summary": summary,
        "tailored_experience": normalized_exp,
        "highlighted_skills": highlighted_skills,
        "skill_categories": skill_categories,
        "match_strategy_notes": notes,
        "lint_warnings": warnings,
    }
