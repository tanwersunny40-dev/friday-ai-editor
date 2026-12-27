import test from "node:test";
import assert from "node:assert/strict";
import { applyLearnedCorrections, rememberCorrection } from "../src/learning.js";

function sampleScene() {
  return {
    time: 20,
    category: "sad",
    score: 0.31,
    predictions: [
      {category:"romantic",score:0.12},
      {category:"sad",score:0.31},
      {category:"fight",score:0.08},
      {category:"comedy",score:0.11},
      {category:"other",score:0.2}
    ]
  };
}

test("stores only a compact category-score example when a user corrects a scene", () => {
  const memory = rememberCorrection([], sampleScene(), "romantic", null);
  assert.equal(memory.length, 1);
  assert.equal(memory[0].category, "romantic");
  assert.equal(memory[0].vector.sad, 0.31);
  assert.equal(memory[0].vector.romantic, 0.12);
});

test("reuses a close correction on a later matching score pattern", () => {
  const original = sampleScene();
  const memory = [{category:"romantic",vector:{
    romantic:0.12,sad:0.31,fight:0.08,comedy:0.11,other:0.2
  }}];
  const result = applyLearnedCorrections({scenes:[original]}, memory);
  assert.equal(result.scenes[0].category, "romantic");
  assert.equal(result.scenes[0].learnedOverride, true);
});

test("does not apply a correction to a dissimilar score pattern", () => {
  const original = sampleScene();
  const memory = [{category:"romantic",vector:{
    romantic:0.8,sad:0.02,fight:0.02,comedy:0.02,other:0.02
  }}];
  applyLearnedCorrections({scenes:[original]}, memory);
  assert.equal(original.category, "sad");
  assert.equal(original.learnedOverride, undefined);
});
