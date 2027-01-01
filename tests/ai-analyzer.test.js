import test from "node:test";
import assert from "node:assert/strict";
import { getSamplingPlan } from "../src/ai-analyzer.js";

test("Android sampling caps long videos by reported memory tier", () => {
  const duration = 30 * 60;
  assert.equal(getSamplingPlan(duration, 2, true).frameCount, 10);
  assert.equal(getSamplingPlan(duration, 4, true).frameCount, 90);
  assert.equal(getSamplingPlan(duration, 6, true).frameCount, 120);
  assert.equal(getSamplingPlan(duration, 8, true).frameCount, 144);
});

test("Android WebView missing deviceMemory uses the conservative 4 GB tier", () => {
  const plan = getSamplingPlan(30 * 60, undefined, true);
  assert.equal(plan.memoryTier, 4);
  assert.equal(plan.frameCount, 90);
  assert.equal(plan.actualInterval, 20);
});

test("short videos use the target interval without exceeding the frame cap", () => {
  const plan = getSamplingPlan(60, 4, true);
  assert.equal(plan.frameCount, 8);
  assert.equal(plan.actualInterval, 7.5);
});

test("desktop sampling uses smaller device-memory-specific caps", () => {
  assert.equal(getSamplingPlan(30 * 60, 2, false).frameCount, 12);
  assert.equal(getSamplingPlan(30 * 60, 4, false).frameCount, 32);
  assert.equal(getSamplingPlan(30 * 60, 8, false).frameCount, 48);
});

test("invalid video durations are rejected before sampling", () => {
  assert.throws(() => getSamplingPlan(0, 4, true), /positive finite number/);
  assert.throws(() => getSamplingPlan(Number.NaN, 4, true), /positive finite number/);
});
