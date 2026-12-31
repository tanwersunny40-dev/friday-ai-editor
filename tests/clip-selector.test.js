import test from "node:test";
import assert from "node:assert/strict";
import { chooseStyleClips } from "../src/clip-selector.js";

function scene(time, category, score = 0.8, extra = {}) {
  return {
    time, category, score,
    segmentStart: Math.max(0, time - 4),
    segmentEnd: time + 4,
    predictions: [{ category, score }, { category: "other", score: 0.05 }],
    ...extra
  };
}

test("selected style never silently falls back to another category", () => {
  const result = { scenes: [scene(5, "sad"), scene(15, "sad")], ranking: [{category:"sad"}] };
  assert.throws(() => chooseStyleClips(result, 12, 30, "romantic"), /No clear romantic moments/);
});

test("selected style returns only matching clips and a notice", () => {
  const result = {
    scenes: [scene(5, "romantic"), scene(15, "fight"), scene(25, "romantic"), scene(35, "romantic")],
    framesAnalyzed: 40,
    ranking: []
  };
  const selected = chooseStyleClips(result, 12, 45, "romantic");
  assert.ok(selected.clips.length > 0);
  assert.ok(selected.clips.every((clip) => clip.category === "romantic"));
  assert.equal(typeof selected.outputNotice, "string");
});

test("mixed mode only uses detected styles and reports missing categories", () => {
  const result = {
    scenes: [scene(5, "romantic"), scene(15, "sad"), scene(25, "romantic"), scene(35, "sad")],
    framesAnalyzed: 40,
    ranking: []
  };
  const selected = chooseStyleClips(result, 18, 45, "mixed");
  assert.ok(selected.clips.every((clip) => ["romantic", "sad"].includes(clip.category)));
  assert.match(selected.outputNotice, /No reliable fight, comedy moments/);
});

test("invalid or empty scenes fail clearly", () => {
  assert.throws(() => chooseStyleClips({ scenes: [], ranking: [] }, 10, 30, "fight"), /No clear fight moments/);
});

test("rejects invalid duration and unsupported style instead of producing broken clips", () => {
  const result = { scenes: [scene(5, "romantic")] };
  assert.throws(() => chooseStyleClips(result, 10, 0, "romantic"), /Video duration is invalid/);
  assert.throws(() => chooseStyleClips(result, NaN, 30, "romantic"), /Requested output duration/);
  assert.throws(() => chooseStyleClips(result, 10, 30, "action"), /Unknown editing style/);
});

test("ignores malformed and out-of-range scene timestamps", () => {
  const result = {
    scenes: [
      scene(5, "romantic"),
      scene(15, "romantic"),
      scene(25, "romantic"),
      scene(500, "romantic"),
      { time: NaN, category: "romantic", score: 1 },
      { time: 12, category: "unknown", score: 1 }
    ],
    ranking: []
  };
  const selected = chooseStyleClips(result, 8, 30, "romantic");
  assert.ok(selected.clips.length > 0);
  assert.ok(selected.clips.every((clip) => Number.isFinite(clip.start) &&
    Number.isFinite(clip.duration) && clip.start >= 0 && clip.start + clip.duration <= 30));
});

test("does not exceed the requested source-time budget", () => {
  const result = {
    scenes: [scene(5, "fight"), scene(15, "fight"), scene(25, "fight"), scene(35, "fight")],
    framesAnalyzed: 40,
    ranking: []
  };
  const selected = chooseStyleClips(result, 7, 45, "fight");
  const total = selected.clips.reduce((sum, clip) => sum + clip.duration, 0);
  assert.ok(total <= 7 + 1e-9);
});
