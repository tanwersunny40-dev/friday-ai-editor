import test from "node:test";
import assert from "node:assert/strict";
import { areAdjacentSamples } from "../src/ai-analyzer.js";

test("temporal continuity accepts only nearby samples", () => {
  assert.equal(areAdjacentSamples({time: 10}, {time: 20}, 10), true);
  assert.equal(areAdjacentSamples({time: 10}, {time: 27}, 10), false);
  assert.equal(areAdjacentSamples({time: 20}, {time: 10}, 10), false);
  assert.equal(areAdjacentSamples({time: 10}, {time: 11}, 0), false);
  assert.equal(areAdjacentSamples({time: NaN}, {time: 11}, 10), false);
});
