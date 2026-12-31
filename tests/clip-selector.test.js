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


test("normal mode can select general highlights from any detected scene category", () => {
  const result = {
    scenes: [scene(5, "other"), scene(15, "fight"), scene(25, "other"), scene(35, "romantic")],
    framesAnalyzed: 40,
    ranking: []
  };
  const selected = chooseStyleClips(result, 16, 45, "normal");
  assert.ok(selected.clips.length > 0);
  assert.ok(selected.clips.every((clip) => ["other", "fight", "romantic"].includes(clip.category)));
  assert.match(selected.outputNotice, /Normal video highlight mode/);
});


test("selected clips never start before their detected sample window", () => {
  const result = {
    scenes: [scene(101, "romantic", 0.9, { segmentStart: 100, segmentEnd: 120 })],
    framesAnalyzed: 20,
    ranking: []
  };
  const selected = chooseStyleClips(result, 24, 200, "romantic");
  assert.ok(selected.clips.length > 0);
  for (const clip of selected.clips) {
    assert.ok(clip.start >= 100, "clip starts before its detected sample window");
    assert.ok(clip.start + clip.duration <= 120, "clip ends after its detected sample window");
  }
});


test("malformed scenes are ignored and valid scene windows are clamped", () => {
  const result = {
    scenes: [
      scene(5, "romantic", 0.9, { segmentStart: -20, segmentEnd: 999 }),
      scene(8, "sad", 0.8, { segmentStart: 8, segmentEnd: 8 }),
      { time: NaN, category: "romantic", score: 0.99, segmentStart: 0, segmentEnd: 20 },
      { time: 12, category: "unknown", score: 1, segmentStart: 10, segmentEnd: 14 }
    ],
    framesAnalyzed: 20,
    ranking: []
  };
  const selected = chooseStyleClips(result, 24, 20, "romantic");
  assert.ok(selected.clips.length > 0);
  assert.ok(selected.clips.every((clip) => clip.start >= 0 && clip.start + clip.duration <= 20));
});

test("invalid duration and unknown style fail with actionable errors", () => {
  assert.throws(() => chooseStyleClips({ scenes: [] }, 10, NaN, "fight"), /Video duration must be a positive finite number/);
  assert.throws(() => chooseStyleClips({ scenes: [] }, 10, 30, "thriller"), /Unknown editing style/);
  assert.throws(() => chooseStyleClips({ scenes: [] }, 0, 30, "fight"), /Requested output duration must be greater than zero/);
});

test("non-finite and out-of-range prediction scores cannot recover a scene", () => {
  const result = {
    scenes: [scene(10, "other", 0.2, {
      predictions: [
        { category: "romantic", score: 9 },
        { category: "other", score: 0.1 }
      ]
    })],
    framesAnalyzed: 10,
    ranking: []
  };
  assert.throws(() => chooseStyleClips(result, 10, 30, "romantic"), /No clear romantic moments/);
});
