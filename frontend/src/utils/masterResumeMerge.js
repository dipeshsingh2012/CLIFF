/**
 * Pure helpers for assimilating AI Coach experience drafts into existing Master Resume roles
 * without overwriting or creating duplicate company cards.
 */

function normalizeCompanyKey(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function findMatchingExperienceIndex(blocks, draftBlock) {
  if (!Array.isArray(blocks) || !blocks.length || !draftBlock) return -1;
  const targetComp = normalizeCompanyKey(draftBlock.company);
  if (!targetComp) return -1;

  // 1. Exact normalized match
  const exactIdx = blocks.findIndex((b) => normalizeCompanyKey(b?.company) === targetComp);
  if (exactIdx !== -1) return exactIdx;

  // 2. Token-prefix / substring match (e.g. "hca" <-> "hca healthcare", "cimpress" <-> "cimpress vistaprint")
  if (targetComp.length >= 3) {
    const fuzzyIdx = blocks.findIndex((b) => {
      const existing = normalizeCompanyKey(b?.company);
      if (!existing) return false;
      return existing.includes(targetComp) || targetComp.includes(existing);
    });
    if (fuzzyIdx !== -1) return fuzzyIdx;
  }

  return -1;
}

export function assimilateExperienceDraft(blocks, draftBlock) {
  const list = Array.isArray(blocks) ? blocks : [];
  if (!draftBlock || typeof draftBlock !== "object") {
    return { blocks: list, mode: "noop", matchedCompany: "", addedBulletsCount: 0 };
  }

  const incomingBullets = (draftBlock.bullets || [])
    .map((b) => String(b || "").trim())
    .filter(Boolean);

  const matchIdx = findMatchingExperienceIndex(list, draftBlock);
  if (matchIdx === -1) {
    return {
      blocks: [{ ...draftBlock, bullets: incomingBullets }, ...list],
      mode: "added",
      matchedCompany: String(draftBlock.company || draftBlock.role || "").trim(),
      addedBulletsCount: incomingBullets.length,
    };
  }

  const existing = list[matchIdx] || {};
  const existingBullets = Array.isArray(existing.bullets) ? existing.bullets : [];
  const existingLower = new Set(existingBullets.map((b) => String(b || "").trim().toLowerCase()));
  const newBullets = incomingBullets.filter((b) => !existingLower.has(b.toLowerCase()));

  const existingSkills = Array.isArray(existing.skills_used) ? existing.skills_used : [];
  const incomingSkills = Array.isArray(draftBlock.skills_used) ? draftBlock.skills_used : [];
  const skillLower = new Set(existingSkills.map((s) => String(s || "").trim().toLowerCase()));
  const mergedSkills = [
    ...existingSkills,
    ...incomingSkills.filter((s) => s && !skillLower.has(String(s).trim().toLowerCase())),
  ];

  const updatedBlock = {
    ...existing,
    bullets: [...existingBullets, ...newBullets],
    ...(mergedSkills.length > 0 ? { skills_used: mergedSkills } : {}),
  };

  const nextBlocks = list.map((b, idx) => (idx === matchIdx ? updatedBlock : b));
  return {
    blocks: nextBlocks,
    mode: "assimilated",
    matchedCompany: String(existing.company || draftBlock.company || "").trim(),
    addedBulletsCount: newBullets.length,
  };
}
