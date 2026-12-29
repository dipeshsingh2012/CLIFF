import test from "node:test";
import assert from "node:assert/strict";
import {
  findMatchingExperienceIndex,
  assimilateExperienceDraft,
} from "../src/utils/masterResumeMerge.js";

const EXISTING_BLOCKS = [
  {
    role: "Engineering Manager",
    company: "HCA Healthcare",
    start_date: "Jul 2026",
    end_date: "Present",
    location: "Hyderabad",
    bullets: [
      "Lead four engineering teams (10+ engineers) delivering critical healthcare technology solutions.",
      "Develop clinician-facing analytics solutions that directly enable value-based care initiatives.",
    ],
    skills_used: ["Kafka", "AWS"],
  },
  {
    role: "Engineering Manager",
    company: "OptymEdge (Emmes Group)",
    start_date: "Jun 2025",
    end_date: "Jul 2026",
    bullets: ["Led 3 engineering teams delivering clinical imaging platforms."],
  },
];

test("findMatchingExperienceIndex matches shorthand HCA to HCA Healthcare", () => {
  assert.equal(findMatchingExperienceIndex(EXISTING_BLOCKS, { company: "HCA" }), 0);
  assert.equal(findMatchingExperienceIndex(EXISTING_BLOCKS, { company: "HCA Healthcare" }), 0);
  assert.equal(findMatchingExperienceIndex(EXISTING_BLOCKS, { company: "OptymEdge" }), 1);
  assert.equal(findMatchingExperienceIndex(EXISTING_BLOCKS, { company: "Stripe" }), -1);
});

test("assimilateExperienceDraft appends new bullets into existing HCA role without overwriting or duplicating", () => {
  const result = assimilateExperienceDraft(EXISTING_BLOCKS, {
    role: "",
    company: "HCA",
    bullets: [
      "Delivered PowerBI dashboards for Orthopedic and Spine service lines supporting value-based care.",
      "Lead four engineering teams (10+ engineers) delivering critical healthcare technology solutions.",
    ],
    skills_used: ["PowerBI", "AWS"],
  });

  assert.equal(result.mode, "assimilated");
  assert.equal(result.matchedCompany, "HCA Healthcare");
  assert.equal(result.addedBulletsCount, 1);
  assert.equal(result.blocks.length, 2);
  assert.equal(result.blocks[0].role, "Engineering Manager");
  assert.equal(result.blocks[0].start_date, "Jul 2026");
  assert.equal(result.blocks[0].bullets.length, 3);
  assert.equal(
    result.blocks[0].bullets[2],
    "Delivered PowerBI dashboards for Orthopedic and Spine service lines supporting value-based care."
  );
  assert.deepEqual(result.blocks[0].skills_used, ["Kafka", "AWS", "PowerBI"]);
});

test("assimilateExperienceDraft prepends a brand-new role when company does not match existing blocks", () => {
  const result = assimilateExperienceDraft(EXISTING_BLOCKS, {
    role: "Principal Engineer",
    company: "Stripe",
    bullets: ["Built real-time ledger reconciliation pipeline."],
  });

  assert.equal(result.mode, "added");
  assert.equal(result.matchedCompany, "Stripe");
  assert.equal(result.blocks.length, 3);
  assert.equal(result.blocks[0].company, "Stripe");
});
