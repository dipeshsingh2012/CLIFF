/**
 * CLIFF Resume Data Contracts & Client Helpers.
 *
 * Synced with backend Pydantic v2 models (`backend/resume_schemas.py`).
 *
 * @typedef {Object} SocialLink
 * @property {string} label - Clean anchor label (e.g., "LinkedIn", "GitHub").
 * @property {string} url - Destination URL.
 *
 * @typedef {Object} SkillCategory
 * @property {string} category - Category label (e.g., "Cloud & Infrastructure").
 * @property {string[]} items - Canonical, deduplicated skill names.
 *
 * @typedef {Object} BulletItem
 * @property {string} text - Achievement bullet text.
 * @property {string[]} missing_metrics - Detected metric placeholders (e.g., "[X%]").
 *
 * @typedef {Object} ExperienceItem
 * @property {string} role
 * @property {string} [title]
 * @property {string} [company]
 * @property {string} [location]
 * @property {string} [start_date] - Standardized "MMM YYYY" or "YYYY".
 * @property {string} [end_date] - Standardized "MMM YYYY", "YYYY", or "Present".
 * @property {boolean} [is_current]
 * @property {string} [period]
 * @property {string[]} bullets
 * @property {BulletItem[]} [bullet_items]
 * @property {string[]} [original_bullets]
 * @property {string[]} [skills_used]
 *
 * @typedef {Object} EducationItem
 * @property {string} [school]
 * @property {string} [degree]
 * @property {string} [field]
 * @property {string} [start_date]
 * @property {string} [end_date]
 * @property {string} [location]
 * @property {string} [gpa]
 *
 * @typedef {Object} LintWarning
 * @property {string} id
 * @property {"high" | "medium" | "low"} severity
 * @property {"casing" | "tense" | "education" | "metrics" | "recency" | "skills" | "dates"} category
 * @property {string} message
 * @property {string} [location]
 *
 * @typedef {Object} ResumeData
 * @property {string} [tailored_summary]
 * @property {string} [summary]
 * @property {SkillCategory[]} [skill_categories]
 * @property {string[]} [skills]
 * @property {string[]} [highlighted_skills]
 * @property {ExperienceItem[]} [experience_blocks]
 * @property {ExperienceItem[]} [tailored_experience]
 * @property {EducationItem[]} [education]
 * @property {LintWarning[]} [lint_warnings]
 */

export const MAX_TOTAL_SKILLS = 40;
export const MAX_SKILL_CATEGORIES = 5;

export const METRIC_PLACEHOLDER_REGEX =
  /(\[(?:[$€£]?\s*[XN]\b[^\]]*|\d*\s*[%xX][^\]]*|insert\s+metric[^\]]*)\])/g;

/**
 * Splits a bullet string into plain-text and placeholder segments.
 * @param {string} text
 * @returns {Array<{ value: string, isPlaceholder: boolean, index: number }>}
 */
export function splitMetricPlaceholders(text) {
  const raw = String(text || "");
  if (!raw) return [];
  const parts = raw.split(METRIC_PLACEHOLDER_REGEX);
  let cursor = 0;
  return parts
    .filter((p) => p.length > 0)
    .map((part) => {
      const idx = cursor;
      cursor += part.length;
      const isPlaceholder =
        part.startsWith("[") &&
        part.endsWith("]") &&
        METRIC_PLACEHOLDER_REGEX.test(part);
      METRIC_PLACEHOLDER_REGEX.lastIndex = 0;
      return { value: part, isPlaceholder, index: idx };
    });
}

/**
 * Flattens categorized skills into a deduplicated flat list.
 * @param {SkillCategory[]} categories
 * @returns {string[]}
 */
export function flattenSkillCategories(categories) {
  const seen = new Set();
  const flat = [];
  for (const cat of categories || []) {
    for (const item of cat?.items || []) {
      const clean = String(item || "").trim();
      if (clean && !seen.has(clean.toLowerCase())) {
        seen.add(clean.toLowerCase());
        flat.push(clean);
      }
    }
  }
  return flat;
}

/**
 * Ensures a valid SkillCategory[] array from either categorized or flat skills.
 * @param {SkillCategory[] | undefined} skillCategories
 * @param {string[] | undefined} flatSkills
 * @returns {SkillCategory[]}
 */
export function ensureSkillCategories(skillCategories, flatSkills) {
  if (Array.isArray(skillCategories) && skillCategories.length > 0) {
    return skillCategories.map((c) => ({
      category: String(c?.category || "Core Skills"),
      items: Array.isArray(c?.items) ? c.items.filter(Boolean) : [],
    }));
  }
  const cleanFlat = (flatSkills || []).map((s) => String(s || "").trim()).filter(Boolean);
  if (cleanFlat.length === 0) return [];
  return [{ category: "Core Skills", items: cleanFlat }];
}

/**
 * Computes live non-blocking client issues (missing education years & metric placeholders)
 * merged with any server-returned lint_warnings using the actionable LintIssue schema.
 * @param {{ experience_blocks?: ExperienceItem[], tailored_experience?: ExperienceItem[], education?: EducationItem[], lint_warnings?: LintWarning[] }} data
 * @returns {LintWarning[]}
 */
export function mergeLiveLintWarnings(data) {
  const live = [];
  const seenIds = new Set();

  const expList = data?.experience_blocks || data?.tailored_experience || [];
  expList.forEach((exp, expIdx) => {
    (exp?.bullets || []).forEach((bullet, bIdx) => {
      const segs = splitMetricPlaceholders(bullet).filter((s) => s.isPlaceholder);
      if (segs.length > 0) {
        const id = `metrics-placeholder-${expIdx}-${bIdx}`;
        seenIds.add(id);
        live.push({
          id,
          severity: "high",
          category_label: "Missing Metric",
          category: "metrics",
          message: `Fill in ${segs.map((s) => s.value).join(", ")} in Experience #${expIdx + 1}, Bullet #${bIdx + 1}.`,
          location: `Experience #${expIdx + 1}, Bullet #${bIdx + 1}`,
          target_path: `experience[${expIdx}].bullets[${bIdx}]`,
          fix_type: "metric_prompt",
          suggested_value: segs[0].value,
          original_value: segs[0].value,
        });
      }
    });
  });

  (data?.education || []).forEach((edu, eIdx) => {
    const hasYear = Boolean(String(edu?.end_date || edu?.year || "").trim());
    if (!hasYear && (edu?.school || edu?.degree)) {
      const id = `edu-missing-year-${eIdx}`;
      seenIds.add(id);
      live.push({
        id,
        severity: "suggestion",
        category_label: "Education",
        category: "education",
        message: `'${edu.school || edu.degree}' is missing a graduation year.`,
        location: `Education #${eIdx + 1}`,
        target_path: `education[${eIdx}].end_date`,
        fix_type: "inline_input",
        suggested_value: null,
        original_value: null,
      });
    }
  });

  for (const w of data?.lint_warnings || []) {
    if (!w?.id || seenIds.has(w.id)) continue;
    if (w.category === "metrics" || w.category === "education") continue;
    seenIds.add(w.id);
    live.push({
      category_label: w.category_label || "Suggestion",
      fix_type: w.fix_type || "metric_prompt",
      target_path: w.target_path || "",
      suggested_value: w.suggested_value ?? null,
      original_value: w.original_value ?? null,
      ...w,
    });
  }

  return live;
}

/**
 * Applies a 1-click LintIssue fix directly onto a Master or Tailored resume draft object.
 * @param {Record<string, any>} draft
 * @param {Record<string, any>} issue
 * @param {string} [inputValue]
 * @returns {Record<string, any> | null}
 */
export function applyLintIssueFix(draft, issue, inputValue = "") {
  if (!draft || !issue?.target_path) return null;
  const path = issue.target_path;
  const expKey = Array.isArray(draft.experience_blocks) ? "experience_blocks" : "tailored_experience";
  const summaryKey = draft.summary !== undefined ? "summary" : "tailored_summary";

  const replaceToken = (text) => {
    const orig = issue.original_value;
    const repl = issue.suggested_value;
    if (!orig || !repl) return text;
    return String(text || "").replace(orig, repl);
  };

  if (path === "summary") {
    return { ...draft, [summaryKey]: replaceToken(draft[summaryKey]) };
  }

  const eduMatch = path.match(/^education\[(\d+)\]\.(\w+)$/);
  if (eduMatch && Array.isArray(draft.education)) {
    const idx = Number(eduMatch[1]);
    const field = eduMatch[2];
    const val = String(inputValue || issue.suggested_value || "").trim();
    if (!val) return null;
    const nextEdu = draft.education.map((e, i) => (i === idx ? { ...e, [field]: val } : e));
    return { ...draft, education: nextEdu };
  }

  const expBulletMatch = path.match(/^experience\[(\d+)\]\.bullets\[(\d+)\]$/);
  if (expBulletMatch && Array.isArray(draft[expKey])) {
    const expIdx = Number(expBulletMatch[1]);
    const bIdx = Number(expBulletMatch[2]);
    const nextExp = draft[expKey].map((exp, i) => {
      if (i !== expIdx) return exp;
      const bullets = [...(exp.bullets || [])];
      if (bIdx < 0 || bIdx >= bullets.length) return exp;
      bullets[bIdx] = replaceToken(bullets[bIdx]);
      return { ...exp, bullets };
    });
    return { ...draft, [expKey]: nextExp };
  }

  const expFieldMatch = path.match(/^experience\[(\d+)\]\.(company|role)$/);
  if (expFieldMatch && Array.isArray(draft[expKey])) {
    const expIdx = Number(expFieldMatch[1]);
    const field = expFieldMatch[2];
    const nextExp = draft[expKey].map((exp, i) => {
      if (i !== expIdx) return exp;
      const updated = replaceToken(exp[field]);
      return field === "role" ? { ...exp, role: updated, title: updated } : { ...exp, [field]: updated };
    });
    return { ...draft, [expKey]: nextExp };
  }

  const expCondenseMatch = path.match(/^experience\[(\d+)\]\.bullets$/);
  if (expCondenseMatch && issue.fix_type === "llm_condense" && Array.isArray(draft[expKey])) {
    const expIdx = Number(expCondenseMatch[1]);
    const cap = Math.max(1, Number(issue.suggested_value) || 3);
    const nextExp = draft[expKey].map((exp, i) =>
      i === expIdx ? { ...exp, bullets: (exp.bullets || []).slice(0, cap) } : exp
    );
    return { ...draft, [expKey]: nextExp };
  }

  return null;
}
