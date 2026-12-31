import test from "node:test";
import assert from "node:assert/strict";
import { formatDurationMs } from "../src/utils/formatDuration.js";

test("formatDurationMs handles empty and invalid inputs", () => {
  assert.equal(formatDurationMs(null), "");
  assert.equal(formatDurationMs(undefined), "");
  assert.equal(formatDurationMs(""), "");
  assert.equal(formatDurationMs(-5), "");
  assert.equal(formatDurationMs(Number.NaN), "");
});

test("formatDurationMs formats milliseconds, seconds, and minutes", () => {
  assert.equal(formatDurationMs(0), "0ms");
  assert.equal(formatDurationMs(420.4), "420ms");
  assert.equal(formatDurationMs(999), "999ms");
  assert.equal(formatDurationMs(1000), "1.0s");
  assert.equal(formatDurationMs(2450), "2.5s");
  assert.equal(formatDurationMs(60000), "1m");
  assert.equal(formatDurationMs(72400), "1m 12s");
});
