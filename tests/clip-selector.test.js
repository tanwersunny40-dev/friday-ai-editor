import test from "node:test";
import assert from "node:assert/strict";
import { chooseStyleClips, getExpressionSupport } from "../src/clip-selector.js";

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


test("long continuous matching scene can supply multiple distinct portions", () => {
  const scenes = [];
  for (let time = 4; time <= 84; time += 8) scenes.push(scene(time, "romantic"));
  const selected = chooseStyleClips({ scenes, framesAnalyzed: scenes.length }, 45, 90, "romantic");
  const total = selected.clips.reduce((sum, clip) => sum + clip.duration, 0);
  assert.ok(total >= 44, `expected near-complete coverage, got ${total}`);
  assert.ok(selected.clips.length >= 5, "should use multiple moments from the long scene");
  for (let i = 1; i < selected.clips.length; i++) {
    assert.ok(selected.clips[i].start >= selected.clips[i - 1].start + selected.clips[i - 1].duration);
  }
});

test("borderline matching predictions are retained without mixing unrelated categories", () => {
  const scenes = Array.from({ length: 12 }, (_, index) => ({
    ...scene(index * 5 + 3, "other", 0.18),
    predictions: [
      { category: "romantic", score: 0.22 },
      { category: "other", score: 0.20 },
      { category: "fight", score: 0.10 }
    ]
  }));
  const selected = chooseStyleClips({ scenes, framesAnalyzed: scenes.length }, 25, 65, "romantic");
  assert.ok(selected.clips.length > 0);
  assert.ok(selected.clips.every((clip) => clip.category === "romantic"));
});

test("insufficient evidence reports a duration shortfall rather than duplicating footage", () => {
  const scenes = [scene(5, "fight"), scene(15, "fight")];
  const selected = chooseStyleClips({ scenes, framesAnalyzed: 2 }, 40, 30, "fight");
  assert.ok(selected.clips.length > 0);
  assert.ok(selected.selectedDuration < 40);
  assert.match(selected.outputNotice, /not enough to safely fill/);
});

test("neutral sampled frames keep separate matching moments as separate runs", () => {
  const scenes = [
    scene(5, "romantic", 0.8, { segmentStart: 0, segmentEnd: 10 }),
    scene(15, "other", 0.8, { segmentStart: 10, segmentEnd: 20 }),
    scene(25, "romantic", 0.8, { segmentStart: 20, segmentEnd: 30 })
  ];
  const selected = chooseStyleClips({ scenes, framesAnalyzed: 3 }, 18, 30, "romantic");
  assert.ok(selected.clips.length >= 2, "separated moments should not be merged into one continuous run");
  assert.ok(selected.clips[0].start + selected.clips[0].duration <= selected.clips[1].start);
});


test("malformed scene bounds are clamped inside the source duration", () => {
  const scenes = [
    scene(95, "fight", 0.9, { segmentStart: 90, segmentEnd: 140 }),
    scene(105, "fight", 0.9, { segmentStart: 100, segmentEnd: 160 })
  ];
  const selected = chooseStyleClips({ scenes, ranking: [] }, 10, 100, "fight");
  assert.ok(selected.clips.every((clip) => clip.start >= 0 && clip.start + clip.duration <= 100));
});

test("invalid durations and unsupported styles fail before clip selection", () => {
  assert.throws(() => chooseStyleClips({ scenes: [] }, 10, 0, "fight"), /Video duration must be a positive finite number/);
  assert.throws(() => chooseStyleClips({ scenes: [] }, NaN, 30, "fight"), /Requested output duration must be a positive finite number/);
  assert.throws(() => chooseStyleClips({ scenes: [] }, 10, 30, "unknown"), /supported Friday editing style/);
});


test("mixed mode fairly includes every available style before repeating a category", () => {
  const scenes = [
    scene(5, "romantic", 0.95),
    scene(25, "sad", 0.72),
    scene(45, "fight", 0.68),
    scene(65, "comedy", 0.64)
  ];
  const selected = chooseStyleClips({ scenes, ranking: [] }, 30, 75, "mixed");
  const included = new Set(selected.clips.map((clip) => clip.category));
  assert.deepEqual([...included].sort(), ["comedy", "fight", "romantic", "sad"]);
});


test("selected clips carry a normalized face focus when face boxes are available", () => {
  const focused = scene(5, "romantic", 0.9, {
    faceSignals: {
      available: true, width: 320, height: 180,
      faces: [{ x: 220, y: 40, width: 50, height: 70 }]
    }
  });
  const selected = chooseStyleClips({
    scenes: [focused, scene(15, "romantic", 0.9)], ranking: []
  }, 8, 20, "romantic");
  const faceClip = selected.clips.find((clip) => clip.faceFocus);
  assert.ok(faceClip);
  assert.ok(faceClip.faceFocus.x > 0.7);
  assert.ok(faceClip.faceFocus.x <= 0.85);
  assert.equal(faceClip.faceFocus.faceCount, 1);
});

test("clips without supported face detection keep a neutral crop focus", () => {
  const selected = chooseStyleClips({
    scenes: [scene(5, "romantic"), scene(15, "romantic")], ranking: []
  }, 8, 20, "romantic");
  assert.ok(selected.clips.every((clip) => clip.faceFocus === null));
});


test("single-style selection spreads clips across independent matching moments", () => {
  const scenes = [
    scene(5, "romantic", 0.96, { segmentStart: 0, segmentEnd: 8 }),
    scene(15, "romantic", 0.96, { segmentStart: 10, segmentEnd: 18 }),
    scene(35, "romantic", 0.78, { segmentStart: 30, segmentEnd: 38 }),
    scene(45, "romantic", 0.78, { segmentStart: 40, segmentEnd: 48 }),
    scene(65, "romantic", 0.74, { segmentStart: 60, segmentEnd: 68 })
  ];
  const selected = chooseStyleClips({ scenes, ranking: [] }, 20, 75, "romantic");
  const early = selected.clips.filter((clip) => clip.start < 20).length;
  const later = selected.clips.filter((clip) => clip.start >= 30).length;
  assert.ok(early > 0 && later > 0, "selection should not be monopolized by the highest-scoring run");
  assert.ok(selected.clips.every((clip) => clip.category === "romantic"));
});
test("smile cues provide only a small comedy ranking boost", () => {
  assert.equal(getExpressionSupport({ expressionSignals: { available: true, meanSmileProbability: 0.95, smilingFaceCount: 2 } }, "sad"), 0);
  assert.equal(getExpressionSupport({ expressionSignals: { available: false, meanSmileProbability: 0.95, smilingFaceCount: 2 } }, "comedy"), 0);
  assert.ok(getExpressionSupport({ expressionSignals: { available: true, meanSmileProbability: 0.95, smilingFaceCount: 2 } }, "comedy") <= 0.025);
  assert.equal(getExpressionSupport({ expressionSignals: { available: true, meanSmileProbability: 0.2, smilingFaceCount: 0 } }, "comedy"), 0);
});


test("sparse long-video frame differences do not boost fight clip scores", () => {
  const base = [
    scene(5, "fight", 0.6, { segmentStart: 0, segmentEnd: 10, frameDifference: 0 }),
    scene(15, "fight", 0.6, { segmentStart: 10, segmentEnd: 20, frameDifference: 0 })
  ];
  const sparseMotion = base.map((item) => ({ ...item, frameDifference: 1, motionEvidenceValid: false }));
  const closeMotion = base.map((item) => ({ ...item, frameDifference: 1, motionEvidenceValid: true }));
  const plain = chooseStyleClips({ scenes: base, ranking: [] }, 8, 20, "fight");
  const sparse = chooseStyleClips({ scenes: sparseMotion, ranking: [] }, 8, 20, "fight");
  const close = chooseStyleClips({ scenes: closeMotion, ranking: [] }, 8, 20, "fight");
  assert.equal(sparse.clips[0].score, plain.clips[0].score);
  assert.ok(close.clips[0].score > plain.clips[0].score);
});


test("split moments are ranked by local evidence instead of inheriting the whole-scene average", () => {
  const scenes = Array.from({ length: 12 }, (_, index) => {
    const time = 2 + index * 2;
    const score = index >= 7 && index <= 9 ? 0.96 : 0.28;
    return scene(time, "fight", score, {
      segmentStart: time - 1,
      segmentEnd: time + 1,
      promptSupport: { fight: score },
      motionEvidenceValid: true,
      frameDifference: index >= 7 && index <= 9 ? 0.9 : 0.05
    });
  });
  const selected = chooseStyleClips({ scenes, ranking: [] }, 12, 26, "fight");
  const scores = selected.clips.map((clip) => clip.score);
  assert.ok(Math.max(...scores) > Math.min(...scores) + 0.08,
    "strong local fight moments should rank above weaker portions of the same continuous run");
});


test("prediction-only scenes retain their local style scores when long runs are split", () => {
  const scenes = Array.from({ length: 12 }, (_, index) => {
    const time = 2 + index * 2;
    const score = index >= 7 && index <= 9 ? 0.96 : 0.28;
    return {
      time,
      segmentStart: time - 1,
      segmentEnd: time + 1,
      predictions: [
        { category: "fight", score },
        { category: "other", score: 0.05 }
      ],
      promptSupport: { fight: score },
      motionEvidenceValid: true,
      frameDifference: index >= 7 && index <= 9 ? 0.9 : 0.05
    };
  });
  const selected = chooseStyleClips({ scenes, ranking: [] }, 12, 26, "fight");
  const scores = selected.clips.map((clip) => clip.score);
  assert.ok(Math.max(...scores) > Math.min(...scores) + 0.08,
    "prediction-only local samples must not collapse to a zero score");
});

test("prediction ranking overrides a stale primary category label", () => {
  const result = {
    scenes: [{
      time: 7, segmentStart: 4, segmentEnd: 10, category: "sad", score: 0.8,
      predictions: [
        { category: "sad", score: 0.19 },
        { category: "comedy", score: 0.42 },
        { category: "other", score: 0.20 }
      ]
    }]
  };
  assert.throws(() => chooseStyleClips(result, 4, 12, "sad"), /No clear sad moments/);
  const comedy = chooseStyleClips(result, 4, 12, "comedy");
  assert.equal(comedy.clips[0].category, "comedy");
});


test("clip selector rejects a near-tie between requested and competing styles", () => {
  const ambiguous = {
    scenes: [
      scene(5, "romantic", 0.31, { predictions: [
        { category: "romantic", score: 0.31 },
        { category: "sad", score: 0.30 },
        { category: "other", score: 0.10 }
      ] }),
      scene(15, "romantic", 0.32, { predictions: [
        { category: "romantic", score: 0.32 },
        { category: "sad", score: 0.30 },
        { category: "other", score: 0.10 }
      ] })
    ],
    ranking: [{ category: "romantic" }, { category: "sad" }]
  };
  assert.throws(() => chooseStyleClips(ambiguous, 5, 25, "romantic"), /No clear romantic moments/);
});
