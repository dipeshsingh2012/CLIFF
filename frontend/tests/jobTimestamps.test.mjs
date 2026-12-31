import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeUtcIso,
  formatRelativeTimestamp,
  formatCalendarDate,
  getJobTimestamps,
} from "../src/utils/jobTimestamps.js";

const NOW_MS = Date.parse("2026-12-29T16:00:00Z");

test("normalizeUtcIso appends Z to naive UTC ISO timestamps from SQLite", () => {
  assert.equal(normalizeUtcIso("2026-12-29T14:30:00"), "2026-12-29T14:30:00Z");
  assert.equal(normalizeUtcIso("2026-12-29T14:30:00Z"), "2026-12-29T14:30:00Z");
  assert.equal(normalizeUtcIso("2026-12-29T14:30:00+00:00"), "2026-12-29T14:30:00+00:00");
  assert.equal(normalizeUtcIso(""), null);
  assert.equal(normalizeUtcIso(null), null);
});

test("formatRelativeTimestamp formats recent intervals and falls back to short dates", () => {
  assert.equal(formatRelativeTimestamp("2026-12-29T15:59:30Z", NOW_MS, "en-US"), "Just now");
  assert.equal(formatRelativeTimestamp("2026-12-29T15:45:00Z", NOW_MS, "en-US"), "15m ago");
  assert.equal(formatRelativeTimestamp("2026-12-29T14:00:00", NOW_MS, "en-US"), "2h ago");
  assert.equal(formatRelativeTimestamp("2026-12-26T16:00:00Z", NOW_MS, "en-US"), "3d ago");
  assert.equal(formatRelativeTimestamp("2026-12-10T12:00:00Z", NOW_MS, "en-US"), "Dec 10");
  assert.equal(formatRelativeTimestamp("2025-11-05T12:00:00Z", NOW_MS, "en-US"), "Nov 5, 2025");
  assert.equal(formatRelativeTimestamp("not-a-date", NOW_MS, "en-US"), null);
});

test("formatCalendarDate formats YYYY-MM-DD without UTC timezone drift", () => {
  const sameYear = formatCalendarDate("2026-12-28", NOW_MS, "en-US");
  assert.equal(sameYear?.label, "Dec 28");
  assert.equal(sameYear?.full, "Dec 28, 2026");
  assert.equal(sameYear?.iso, "2026-12-28");

  const priorYear = formatCalendarDate("2025-07-04", NOW_MS, "en-US");
  assert.equal(priorYear?.label, "Jul 4, 2025");
  assert.equal(priorYear?.full, "Jul 4, 2025");
  assert.equal(priorYear?.iso, "2025-07-04");

  assert.equal(formatCalendarDate("2026-02-30", NOW_MS, "en-US"), null);
});

test("getJobTimestamps returns both added and applied metadata when present", () => {
  const result = getJobTimestamps(
    {
      created_at: "2026-12-29T13:00:00",
      applied_date: "2026-12-29",
    },
    NOW_MS,
    "en-US"
  );

  assert.equal(result.added?.label, "3h ago");
  assert.equal(result.added?.iso, "2026-12-29T13:00:00Z");
  assert.ok(result.added?.full.includes("2026"));

  assert.equal(result.applied?.label, "Dec 29");
  assert.equal(result.applied?.full, "Dec 29, 2026");
  assert.equal(result.applied?.iso, "2026-12-29");
});

test("getJobTimestamps gracefully handles missing timestamps", () => {
  const result = getJobTimestamps({ title: "Staff Engineer" }, NOW_MS, "en-US");
  assert.equal(result.added, null);
  assert.equal(result.applied, null);
});
