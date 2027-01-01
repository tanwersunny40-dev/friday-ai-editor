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


test("invalid and out-of-range samples are ignored instead of producing broken clips", () => {
  const result = {
    scenes: [
      scene(5, "romantic"),
      scene(20, "romantic"),
      scene(Number.NaN, "romantic"),
      scene(90, "romantic"),
      { ...scene(15, "romantic"), segmentStart: 40, segmentEnd: 10 }
    ],
    framesAnalyzed: 20,
    ranking: []
  };
  const selected = chooseStyleClips(result, 8, 30, "romantic");
  assert.ok(selected.clips.every((clip) =>
    Number.isFinite(clip.start) && Number.isFinite(clip.duration) &&
    clip.start >= 0 && clip.start + clip.duration <= 30
  ));
  assert.ok(selected.selectedSourceDuration > 0);
  assert.ok(selected.coverage > 0);
});

test("selected clips never overlap and report honest duration coverage", () => {
  const result = {
    scenes: [scene(5, "sad"), scene(5.5, "sad"), scene(20, "sad"), scene(35, "sad")],
    framesAnalyzed: 40,
    ranking: []
  };
  const selected = chooseStyleClips(result, 20, 45, "sad");
  for (let i = 1; i < selected.clips.length; i++) {
    assert.ok(selected.clips[i].start >=
      selected.clips[i - 1].start + selected.clips[i - 1].duration - 0.001);
  }
  assert.equal(
    selected.selectedSourceDuration,
    selected.clips.reduce((sum, clip) => sum + clip.duration, 0)
  );
  assert.ok(selected.coverage <= 1);
});

test("unknown style and invalid duration fail with actionable messages", () => {
  assert.throws(() => chooseStyleClips({ scenes: [] }, 10, 0, "sad"), /Video duration is invalid/);
  assert.throws(() => chooseStyleClips({ scenes: [] }, 10, 30, "thriller"), /Unknown editing style/);
});
