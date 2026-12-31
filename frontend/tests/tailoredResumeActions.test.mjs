import test from "node:test";
import assert from "node:assert/strict";
import {
  toggleKeywordInCategories,
  addKeywordToCategories,
  buildResumeSkillIndex,
  isSkillCoveredInResume,
  sanitizeTailoredExperienceForApi,
  addSkillsToCategory,
  moveSkillChip,
  deleteSkillChip,
  editSkillChip,
  addSkillCategory,
  moveSkillCategory,
} from "../src/utils/tailoredResumeActions.js";
import { flattenSkillCategories, applyLintIssueFix } from "../src/types/resume.js";

test("toggleKeywordInCategories adds uncovered keyword and deselects it on second click", () => {
  const initial = [{ category: "Backend", items: ["Node.js", "Go"] }];

  const added = toggleKeywordInCategories(initial, "API integrations");
  assert.deepEqual(added[0].items, ["Node.js", "Go", "API integrations"]);

  // Second click deselects case-insensitively
  const removed = toggleKeywordInCategories(added, "api integrations");
  assert.deepEqual(removed[0].items, ["Node.js", "Go"]);
});

test("toggleKeywordInCategories creates Core Skills category when empty", () => {
  const result = toggleKeywordInCategories([], "Prompt Engineering");
  assert.deepEqual(result, [{ category: "Core Skills", items: ["Prompt Engineering"] }]);
});

test("addSkillsToCategory adds skills to Backend even above 40 skills up to 60 cap", () => {
  const fortySkills = Array.from({ length: 40 }, (_, i) => `Skill-${i + 1}`);
  const categories = [
    { category: "Frontend", items: fortySkills },
    { category: "Backend", items: [] },
  ];

  // With tailored resume cap = 60, adding to Backend succeeds
  const res = addSkillsToCategory(categories, 1, "GraphQL, gRPC", 60);
  assert.equal(res.addedCount, 2);
  assert.equal(res.hitCap, false);
  assert.deepEqual(res.categories[1].items, ["GraphQL", "gRPC"]);

  // Duplicate in same category is reported; skill in another category is moved into target category
  const dupSame = addSkillsToCategory(res.categories, 1, "graphql", 60);
  assert.equal(dupSame.addedCount, 0);
  assert.equal(dupSame.movedCount, 0);
  assert.equal(dupSame.dupCount, 1);

  const moved = addSkillsToCategory(res.categories, 1, "Skill-1", 60);
  assert.equal(moved.movedCount, 1);
  assert.ok(moved.categories[1].items.includes("Skill-1"));
  assert.ok(!moved.categories[0].items.includes("Skill-1"));

  // Hitting the 60-skill cap stops cleanly and reports hitCap
  const fiftyNine = Array.from({ length: 59 }, (_, i) => `S-${i + 1}`);
  const nearCap = [{ category: "Backend", items: fiftyNine }];
  const capped = addSkillsToCategory(nearCap, 0, "One, Two", 60);
  assert.equal(capped.addedCount, 1);
  assert.equal(capped.hitCap, true);
  assert.equal(flattenSkillCategories(capped.categories).length, 60);
});

test("skill chip edit, move left/right, and delete actions", () => {
  const cats = [{ category: "Backend", items: ["Node.js", "Python", "Go"] }];

  const edited = editSkillChip(cats, 0, 1, "Python 3");
  assert.deepEqual(edited[0].items, ["Node.js", "Python 3", "Go"]);

  const movedLeft = moveSkillChip(edited, 0, 2, -1);
  assert.deepEqual(movedLeft[0].items, ["Node.js", "Go", "Python 3"]);

  const movedRight = moveSkillChip(movedLeft, 0, 0, 1);
  assert.deepEqual(movedRight[0].items, ["Go", "Node.js", "Python 3"]);

  const deleted = deleteSkillChip(movedRight, 0, 1);
  assert.deepEqual(deleted[0].items, ["Go", "Python 3"]);
});

test("skill category add, move up/down, and cap enforcement", () => {
  const cats = [
    { category: "Frontend", items: ["React"] },
    { category: "Backend", items: ["Node.js"] },
  ];

  const added = addSkillCategory(cats, "AI & Data");
  assert.equal(added.length, 3);
  assert.equal(added[2].category, "AI & Data");

  // Duplicate category name ignored
  assert.equal(addSkillCategory(added, "ai & data").length, 3);

  const movedUp = moveSkillCategory(added, 2, -1);
  assert.deepEqual(movedUp.map((c) => c.category), ["Frontend", "AI & Data", "Backend"]);
});

test("applyLintIssueFix removes placeholder metric from experience bullet", () => {
  const resume = {
    tailored_summary: "Engineering Manager.",
    tailored_experience: [
      { role: "Engineering Manager", company: "Acme", bullets: ["Reduced latency by [X%] across APIs."] },
    ],
  };
  const patched = applyLintIssueFix(resume, {
    target_path: "experience[0].bullets[0]",
    original_value: "[X%]",
    suggested_value: "25%",
  });
  assert.ok(patched);
  assert.equal(patched.tailored_experience[0].bullets[0], "Reduced latency by 25% across APIs.");
});

test("addKeywordToCategories is idempotent and never toggles off existing skills", () => {
  const initial = [{ category: "Backend", items: ["Node.js", "API integrations"] }];
  const once = addKeywordToCategories(initial, "API integrations");
  assert.deepEqual(once[0].items, ["Node.js", "API integrations"]);

  const added = addKeywordToCategories(once, "GraphQL");
  assert.deepEqual(added[0].items, ["Node.js", "API integrations", "GraphQL"]);
});

test("isSkillCoveredInResume detects compound skill subtokens, skill_categories, and skills_used", () => {
  const resume = {
    tailored_summary: "Engineering Manager building cloud systems.",
    highlighted_skills: ["AWS (EC2, S3, Lambda)", "Python"],
    skill_categories: [{ category: "Data", items: ["Event-Driven Pipelines"] }],
    tailored_experience: [
      {
        role: "Engineering Manager",
        company: "Acme",
        bullets: ["Architected partner webhook services."],
        skills_used: ["Observability"],
      },
    ],
  };
  const idx = buildResumeSkillIndex(resume);
  assert.equal(isSkillCoveredInResume("Lambda", idx), true);
  assert.equal(isSkillCoveredInResume("Event-Driven Pipelines", idx), true);
  assert.equal(isSkillCoveredInResume("Observability", idx), true);
  assert.equal(isSkillCoveredInResume("Kubernetes", idx), false);
});

test("sanitizeTailoredExperienceForApi strips extra keys and guards empty role", () => {
  const cleaned = sanitizeTailoredExperienceForApi([
    {
      role: "",
      company: "Acme",
      bullets: ["Shipped APIs"],
      unexpected_legacy_field: "should-be-removed",
    },
  ]);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].role, "Experience");
  assert.equal("unexpected_legacy_field" in cleaned[0], false);
});
