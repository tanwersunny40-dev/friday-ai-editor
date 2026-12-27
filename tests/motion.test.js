import test from "node:test";
import assert from "node:assert/strict";
import { estimateFrameMotion } from "../src/motion.js";

test("motion estimate reports no change for identical nearby frames", () => {
  const result = estimateFrameMotion([10, 80, 200], [10, 80, 200], 1);
  assert.equal(result.comparable, true);
  assert.equal(result.score, 0);
  assert.equal(result.level, "low");
});

test("motion estimate detects a strong visual change between nearby frames", () => {
  const result = estimateFrameMotion([0, 0, 0, 0], [255, 255, 255, 255], 1.25);
  assert.equal(result.comparable, true);
  assert.equal(result.score, 1);
  assert.equal(result.level, "high");
});

test("motion estimate refuses distant or incompatible samples", () => {
  assert.equal(estimateFrameMotion([1, 2], [1, 2], 15).comparable, false);
  assert.equal(estimateFrameMotion([1, 2], [1], 1).comparable, false);
  assert.equal(estimateFrameMotion(null, [1, 2], 1).comparable, false);
});
