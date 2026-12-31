import { MAX_SKILL_CATEGORIES, MAX_TOTAL_SKILLS, flattenSkillCategories } from "../types/resume.js";

/**
 * Pure state-transition helpers for Tailored Resume skill & keyword actions.
 */

const CATEGORY_HINTS = [
  { cat: /front/i, kw: /\b(react|vue|angular|front-?end|html|css|typescript|javascript|ui|ux|next\.?js|tailwind|redux|ssr)\b/i },
  { cat: /back/i, kw: /\b(python|java\b|node|go\b|golang|api|graphql|rest|fastapi|django|flask|express|spring|microservice|websocket|workflow|agent|llm|prompt|ai)\b/i },
  { cat: /data|db|search|storage/i, kw: /\b(sql|postgres|mongo|redis|dynamo|elastic|data pipeline|analytics|etl|kafka|rag|retrieval|vector|bigquery|snowflake)\b/i },
  { cat: /cloud|devops|infra/i, kw: /\b(aws|gcp|azure|docker|kubernetes|k8s|terraform|ci\/cd|monitoring|telemetry|instrumentation|observability|serverless|lambda|cdk)\b/i },
];

function pickTargetCategoryIndex(categories, keyword) {
  if (!categories.length) return -1;
  for (const rule of CATEGORY_HINTS) {
    if (!rule.kw.test(keyword)) continue;
    const matchIdx = categories.findIndex((c) => rule.cat.test(String(c.category || "")));
    if (matchIdx !== -1) return matchIdx;
  }
  return 0;
}

export function toggleKeywordInCategories(categories, keyword) {
  const clean = String(keyword || "").trim();
  if (!clean) return categories;
  const lower = clean.toLowerCase();
  const next = (categories || []).map((cat) => ({
    ...cat,
    items: Array.isArray(cat.items) ? [...cat.items] : [],
  }));
  const alreadyPresent = next.some((cat) =>
    cat.items.some((item) => String(item || "").trim().toLowerCase() === lower)
  );
  if (alreadyPresent) {
    return next.map((cat) => ({
      ...cat,
      items: cat.items.filter((item) => String(item || "").trim().toLowerCase() !== lower),
    }));
  }
  if (next.length === 0) {
    return [{ category: "Core Skills", items: [clean] }];
  }
  const targetIdx = pickTargetCategoryIndex(next, clean);
  next[targetIdx >= 0 ? targetIdx : 0].items.push(clean);
  return next;
}

/**
 * Idempotently adds a keyword into the best-matching skill category without ever toggling it off.
 */
export function addKeywordToCategories(categories, keyword) {
  const clean = String(keyword || "").trim();
  if (!clean) return categories;
  const lower = clean.toLowerCase();
  const next = (categories || []).map((cat) => ({
    ...cat,
    items: Array.isArray(cat.items) ? [...cat.items] : [],
  }));
  const alreadyPresent = next.some((cat) =>
    cat.items.some((item) => String(item || "").trim().toLowerCase() === lower)
  );
  if (alreadyPresent) return next;
  if (next.length === 0) {
    return [{ category: "Core Skills", items: [clean] }];
  }
  const targetIdx = pickTargetCategoryIndex(next, clean);
  next[targetIdx >= 0 ? targetIdx : 0].items.push(clean);
  return next;
}

/**
 * Builds a searchable index over a tailored resume's skills, categories, summary, and experience.
 */
export function buildResumeSkillIndex(tailoredResume) {
  if (!tailoredResume) return { exactSet: new Set(), corpus: "", experienceCorpus: "" };
  const exactSet = new Set();
  const parts = [tailoredResume.tailored_summary || ""];
  const experienceParts = [tailoredResume.tailored_summary || ""];

  const recordSkill = (raw) => {
    const clean = String(raw || "").trim();
    if (!clean) return;
    exactSet.add(clean.toLowerCase());
    parts.push(clean);
  };

  for (const kw of tailoredResume.matched_keywords || []) recordSkill(kw);
  for (const sk of tailoredResume.highlighted_skills || []) recordSkill(sk);
  for (const cat of tailoredResume.skill_categories || []) {
    for (const item of cat?.items || []) recordSkill(item);
  }
  for (const exp of tailoredResume.tailored_experience || []) {
    if (exp?.role) {
      parts.push(exp.role);
      experienceParts.push(exp.role);
    }
    for (const sk of exp?.skills_used || []) recordSkill(sk);
    for (const b of exp?.bullets || []) {
      if (b) {
        parts.push(b);
        experienceParts.push(b);
      }
    }
  }
  return {
    exactSet,
    corpus: parts.join("\n").toLowerCase(),
    experienceCorpus: experienceParts.join("\n").toLowerCase(),
  };
}

/**
 * Returns true if a skill is already covered in the tailored resume (exact or word-bounded in skills/bullets).
 */
export function isSkillCoveredInResume(skill, resumeIndex) {
  const clean = String(skill || "").trim().toLowerCase();
  if (!clean) return false;
  if (resumeIndex?.exactSet?.has(clean)) return true;
  if (!resumeIndex?.corpus) return false;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "i").test(resumeIndex.corpus);
}

/**
 * Returns true if a skill is explicitly backed in tailored_summary or tailored_experience bullets.
 */
export function isSkillBackedInExperience(skill, resumeIndex) {
  const clean = String(skill || "").trim().toLowerCase();
  if (!clean || !resumeIndex?.experienceCorpus) return false;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "i").test(resumeIndex.experienceCorpus);
}

/**
 * Strips unknown keys from tailored_experience items to satisfy backend TailoredExperienceItem(extra="forbid").
 */
export function sanitizeTailoredExperienceForApi(experienceList) {
  if (!Array.isArray(experienceList)) return [];
  return experienceList
    .filter((exp) => exp && typeof exp === "object")
    .map((exp) => ({
      role: String(exp.role || exp.title || "Experience").trim() || "Experience",
      title: String(exp.title || exp.role || "").trim(),
      company: String(exp.company || "").trim(),
      location: String(exp.location || "").trim(),
      start_date: String(exp.start_date || "").trim(),
      end_date: String(exp.end_date || "").trim(),
      is_current: Boolean(exp.is_current),
      period: String(exp.period || "").trim(),
      bullets: Array.isArray(exp.bullets) ? exp.bullets.map((b) => String(b || "")).filter(Boolean) : [],
      bullet_items: [],
      original_bullets: Array.isArray(exp.original_bullets) ? exp.original_bullets.map(String) : [],
      skills_used: Array.isArray(exp.skills_used) ? exp.skills_used.map(String) : [],
    }));
}

export function addSkillsToCategory(categories, catIdx, rawInput, maxTotalSkills = MAX_TOTAL_SKILLS) {
  const parts = String(rawInput || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length || catIdx < 0 || catIdx >= (categories || []).length) {
    return { categories, addedCount: 0, movedCount: 0, hitCap: false, dupCount: 0 };
  }

  const next = categories.map((c) => ({
    ...c,
    items: Array.isArray(c.items) ? [...c.items] : [],
  }));
  const targetItemsLower = new Set(next[catIdx].items.map((s) => String(s || "").trim().toLowerCase()));
  let totalSkills = flattenSkillCategories(next).length;
  let addedCount = 0;
  let movedCount = 0;
  let hitCap = false;
  let dupCount = 0;

  for (const part of parts) {
    const key = part.toLowerCase();
    if (targetItemsLower.has(key)) {
      dupCount += 1;
      continue;
    }

    // Check if skill exists in another category — if so, move it to catIdx
    let movedFromOther = false;
    let movedLabel = part;
    for (let i = 0; i < next.length; i += 1) {
      if (i === catIdx) continue;
      const foundIdx = next[i].items.findIndex((s) => String(s || "").trim().toLowerCase() === key);
      if (foundIdx !== -1) {
        movedLabel = next[i].items[foundIdx];
        next[i].items.splice(foundIdx, 1);
        movedFromOther = true;
        break;
      }
    }

    if (movedFromOther) {
      next[catIdx].items.push(movedLabel);
      targetItemsLower.add(key);
      movedCount += 1;
      continue;
    }

    if (totalSkills >= maxTotalSkills) {
      hitCap = true;
      break;
    }

    next[catIdx].items.push(part);
    targetItemsLower.add(key);
    totalSkills += 1;
    addedCount += 1;
  }

  if (addedCount === 0 && movedCount === 0) {
    return { categories, addedCount: 0, movedCount: 0, hitCap, dupCount };
  }

  return { categories: next, addedCount, movedCount, hitCap, dupCount };
}

export function moveSkillChip(categories, catIdx, itemIdx, dir) {
  const items = [...(categories[catIdx]?.items || [])];
  const target = itemIdx + dir;
  if (target < 0 || target >= items.length) return categories;
  [items[itemIdx], items[target]] = [items[target], items[itemIdx]];
  return categories.map((c, i) => (i === catIdx ? { ...c, items } : c));
}

export function deleteSkillChip(categories, catIdx, itemIdx) {
  return categories.map((c, i) =>
    i === catIdx ? { ...c, items: (c.items || []).filter((_, j) => j !== itemIdx) } : c
  );
}

export function editSkillChip(categories, catIdx, itemIdx, nextValue) {
  const cleaned = String(nextValue || "").trim();
  if (!cleaned) return categories;
  return categories.map((c, i) => {
    if (i !== catIdx) return c;
    const items = [...(c.items || [])];
    if (itemIdx < 0 || itemIdx >= items.length) return c;
    items[itemIdx] = cleaned;
    return { ...c, items };
  });
}

export function addSkillCategory(categories, rawName, maxCategories = MAX_SKILL_CATEGORIES) {
  const label = String(rawName || "").trim();
  if (!label || (categories || []).length >= maxCategories) return categories;
  if ((categories || []).some((c) => c.category.toLowerCase() === label.toLowerCase())) {
    return categories;
  }
  return [...(categories || []), { category: label, items: [] }];
}

export function moveSkillCategory(categories, catIdx, dir) {
  const target = catIdx + dir;
  if (target < 0 || target >= (categories || []).length) return categories;
  const next = [...categories];
  [next[catIdx], next[target]] = [next[target], next[catIdx]];
  return next;
}
