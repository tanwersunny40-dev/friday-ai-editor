import test from "node:test";
import assert from "node:assert/strict";
import { normalizeCategoryScores } from "../src/scene-scoring.js";

test("normalizes categories with different prompt counts", () => {
  const scores = new Map([["romantic", 0.18], ["other", 0.36]]);
  const counts = new Map([["romantic", 6], ["other", 12]]);
  const balanced = normalizeCategoryScores(scores, counts);
  assert.equal(balanced.get("romantic"), 0.18);
  assert.equal(balanced.get("other"), 0.18);
});

test("handles missing prompt counts without producing invalid numbers", () => {
  const balanced = normalizeCategoryScores(new Map([["fight", 0.2]]), new Map());
  assert.equal(balanced.get("fight"), 0);
});
