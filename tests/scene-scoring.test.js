import test from "node:test";
import assert from "node:assert/strict";
import { normalizeCategoryScores, getAnalysisFrameBudget, classifyCategoryScores } from "../src/scene-scoring.js";

test("normalizes categories with different prompt counts", () => {
  const scores = new Map([["romantic", 0.18], ["other", 0.36]]);
  const counts = new Map([["romantic", 6], ["other", 12]]);
  const balanced = normalizeCategoryScores(scores, counts);
  assert.equal(balanced.get("romantic"), 0.5);
  assert.equal(balanced.get("other"), 0.5);
});

test("handles missing prompt counts and non-finite scores safely", () => {
  const balanced = normalizeCategoryScores(
    new Map([["fight", 0.2], ["sad", Number.NaN]]),
    new Map([["sad", 3]])
  );
  assert.equal(balanced.get("fight"), 0);
  assert.equal(balanced.get("sad"), 0);
});

test("Android 8 GB-class WebView tier receives the intended 40-frame long-video budget", () => {
  const budget = getAnalysisFrameBudget(30 * 60, 4, true);
  assert.equal(budget.frameLimit, 40);
  assert.equal(budget.frameCount, 40);
  assert.equal(budget.targetInterval, 45);
});

test("low-memory Android devices retain a conservative frame cap", () => {
  const budget = getAnalysisFrameBudget(30 * 60, 2, true);
  assert.equal(budget.frameLimit, 8);
  assert.equal(budget.frameCount, 8);
});

test("short videos still receive at least eight analysis samples", () => {
  const budget = getAnalysisFrameBudget(60, 4, true);
  assert.equal(budget.frameCount, 8);
});

test("invalid video durations are rejected before model work starts", () => {
  assert.throws(() => getAnalysisFrameBudget(0, 4, true), /positive finite number/);
  assert.throws(() => getAnalysisFrameBudget(Number.NaN, 4, true), /positive finite number/);
});

test("ambiguous category scores stay neutral instead of forcing a style", () => {
  assert.equal(classifyCategoryScores(new Map([["sad", 0.2], ["other", 0.19]])).category, "other");
});

test("clear category lead selects the matching style with bounded confidence", () => {
  const result = classifyCategoryScores(new Map([["fight", 0.42], ["sad", 0.1], ["other", 0.2]]));
  assert.equal(result.category, "fight");
  assert.equal(result.score, 0.42);
  assert.ok(result.margin > 0.015 && result.score <= 1);
});

test("non-finite category scores cannot win classification", () => {
  assert.equal(classifyCategoryScores(new Map([["comedy", Number.NaN], ["other", 0.4]])).category, "other");
});

test("style decision rejects a high style score that does not beat neutral by the required margin", () => {
  const result = classifyCategoryScores(new Map([["romantic", 0.3], ["other", 0.29]]));
  assert.equal(result.category, "other");
  assert.ok(result.margin < 0.015);
});

test("style decision supports explicit stricter thresholds", () => {
  const result = classifyCategoryScores(new Map([["comedy", 0.4], ["other", 0.2]]), { minimumScore: 0.45 });
  assert.equal(result.category, "other");
});

test("null, empty and string thresholds use safe defaults", () => {
  const scores = new Map([["fight", 0.3], ["other", 0.1]]);
  assert.equal(classifyCategoryScores(scores, { minimumScore: null }).category, "fight");
  assert.equal(classifyCategoryScores(scores, { minimumLead: "" }).category, "fight");
  assert.equal(classifyCategoryScores(scores, { minimumScore: "0.9" }).category, "fight");
});

test("numeric thresholds are clamped to the supported score range", () => {
  const scores = new Map([["fight", 0.3], ["other", 0.1]]);
  assert.equal(classifyCategoryScores(scores, { minimumScore: 1.5 }).category, "other");
  assert.equal(classifyCategoryScores(scores, { minimumLead: -1 }).category, "fight");
});
