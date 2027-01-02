import test from "node:test";
import assert from "node:assert/strict";
import { buildEmotionBrainReport } from "../src/ai-brain.js";

test("Visual AI Brain uses repeated visual evidence across a selected clip", () => {
  const scenes = [2, 4, 6, 8].map((time) => ({
    time,
    predictions: [
      { category: "fight", score: 0.48 },
      { category: "sad", score: 0.12 },
      { category: "romantic", score: 0.08 },
      { category: "comedy", score: 0.06 }
    ]
  }));
  const report = buildEmotionBrainReport({
    selectedStyle: "fight",
    scenes,
    clips: [{ start: 0, duration: 10 }]
  });
  assert.equal(report.clipReports[0].inferredStyle, "fight");
  assert.equal(report.clipReports[0].visualFrames, 4);
  assert.equal(report.clipReports[0].visualSupport, 1);
  assert.equal(report.mismatches, 0);
  assert.equal(report.dialogueUsed, false);
});

test("one isolated visual spike cannot overrule several neutral or conflicting frames", () => {
  const scenes = [
    { time: 1, predictions: [{ category: "fight", score: 0.5 }, { category: "sad", score: 0.2 }] },
    { time: 3, predictions: [{ category: "fight", score: 0.1 }, { category: "sad", score: 0.2 }] },
    { time: 5, predictions: [{ category: "fight", score: 0.1 }, { category: "sad", score: 0.22 }] },
    { time: 7, predictions: [{ category: "fight", score: 0.1 }, { category: "sad", score: 0.21 }] }
  ];
  const report = buildEmotionBrainReport({
    selectedStyle: "fight", scenes, clips: [{ start: 0, duration: 10 }]
  });
  assert.notEqual(report.clipReports[0].inferredStyle, "fight");
});

test("visual disagreement is reported as uncertain instead of inventing an emotion", () => {
  const scenes = [
    { time: 2, predictions: [{ category: "sad", score: 0.30 }, { category: "romantic", score: 0.29 }] },
    { time: 5, predictions: [{ category: "romantic", score: 0.31 }, { category: "sad", score: 0.30 }] }
  ];
  const report = buildEmotionBrainReport({
    selectedStyle: "sad", scenes, clips: [{ start: 0, duration: 8 }]
  });
  assert.equal(report.clipReports[0].inferredStyle, "uncertain");
  assert.equal(report.uncertain, 1);
});

test("clips with no sampled frames remain uncertain", () => {
  const report = buildEmotionBrainReport({
    selectedStyle: "comedy",
    scenes: [{ time: 20, predictions: [{ category: "comedy", score: 0.8 }] }],
    clips: [{ start: 0, duration: 10 }]
  });
  assert.equal(report.clipReports[0].visualFrames, 0);
  assert.equal(report.clipReports[0].inferredStyle, "uncertain");
});

test("dialogue input is ignored; Visual AI Brain is strictly visual-only", () => {
  const scenes = [2, 4, 6].map((time) => ({
    time, predictions: [{ category: "romantic", score: 0.52 }, { category: "sad", score: 0.08 }]
  }));
  const first = buildEmotionBrainReport({
    selectedStyle: "romantic", scenes, clips: [{ start: 0, duration: 8 }]
  });
  const second = buildEmotionBrainReport({
    selectedStyle: "romantic", scenes, clips: [{ start: 0, duration: 8 }],
    dialogueChunks: [{ start: 0, end: 8, text: "I miss you. Goodbye forever." }]
  });
  assert.deepEqual(
    second.clipReports.map(({ inferredStyle, visualScores, visualSupport, visualSupportFrames, visualConfidence }) =>
      ({ inferredStyle, visualScores, visualSupport, visualSupportFrames, visualConfidence })),
    first.clipReports.map(({ inferredStyle, visualScores, visualSupport, visualSupportFrames, visualConfidence }) =>
      ({ inferredStyle, visualScores, visualSupport, visualSupportFrames, visualConfidence }))
  );
  assert.equal(second.clipReports[0].dialogueStyle, "sad");
  assert.equal(second.clipReports[0].multimodalAgreement, false);
  assert.equal(second.dialogueUsed, true);
  assert.equal(second.dialogueEvidence.category, "sad");
  assert.match(second.model, /time-aligned Whisper lexical dialogue evidence/);
});


test("alternating confident styles do not combine into false temporal support", () => {
  const scenes = [
    { time: 1, predictions: [{ category: "fight", score: 0.48 }, { category: "sad", score: 0.08 }] },
    { time: 3, predictions: [{ category: "sad", score: 0.47 }, { category: "fight", score: 0.09 }] },
    { time: 5, predictions: [{ category: "fight", score: 0.46 }, { category: "sad", score: 0.08 }] },
    { time: 7, predictions: [{ category: "sad", score: 0.48 }, { category: "fight", score: 0.08 }] }
  ];
  const report = buildEmotionBrainReport({
    selectedStyle: "fight", scenes, clips: [{ start: 0, duration: 10 }]
  });
  assert.equal(report.clipReports[0].inferredStyle, "uncertain");
  assert.equal(report.clipReports[0].visualSupport, 0);
});

test("duplicate prompts in one frame are averaged instead of double-counted", () => {
  const scenes = [1, 3, 5].map((time) => ({
    time,
    predictions: [
      { category: "comedy", score: 0.40 },
      { category: "comedy", score: 0.42 },
      { category: "sad", score: 0.08 }
    ]
  }));
  const report = buildEmotionBrainReport({
    selectedStyle: "comedy", scenes, clips: [{ start: 0, duration: 8 }]
  });
  assert.equal(report.clipReports[0].inferredStyle, "comedy");
  assert.equal(report.clipReports[0].visualSupport, 1);
  assert.equal(report.clipReports[0].longestConsistentRun, 3);
});


test("visual support ratio is not divided by frame count twice", () => {
  const scenes = [1, 3, 5, 7].map((time) => ({
    time,
    predictions: [
      { category: "fight", score: 0.48 },
      { category: "sad", score: 0.08 },
      { category: "romantic", score: 0.04 },
      { category: "comedy", score: 0.03 }
    ]
  }));
  const report = buildEmotionBrainReport({
    selectedStyle: "fight", scenes, clips: [{ start: 0, duration: 8 }]
  });
  assert.equal(report.clipReports[0].inferredStyle, "fight");
  assert.equal(report.clipReports[0].visualSupport, 1);
  assert.equal(report.clipReports[0].visualSupportFrames, 4);
  assert.equal(report.clipReports[0].supportByStyle.fight, 1);
});

test("visual evidence separated by skipped sample intervals is not treated as continuous", () => {
  const scenes = [
    { time: 1, predictions: [{ category: "fight", score: 0.50 }, { category: "sad", score: 0.08 }] },
    { time: 3, predictions: [{ category: "sad", score: 0.42 }, { category: "fight", score: 0.08 }] },
    { time: 5, predictions: [{ category: "sad", score: 0.42 }, { category: "fight", score: 0.08 }] },
    { time: 11, predictions: [{ category: "fight", score: 0.50 }, { category: "sad", score: 0.08 }] }
  ];
  const report = buildEmotionBrainReport({
    selectedStyle: "fight", scenes, clips: [{ start: 0, duration: 12 }]
  });
  assert.equal(report.clipReports[0].visualSupportFrames, 2);
  assert.equal(report.clipReports[0].longestConsistentRun, 1);
  assert.equal(report.clipReports[0].inferredStyle, "uncertain");
});

test("dialogue evidence is reported separately and does not override visual classification", () => {
  const scenes = [1, 3, 5].map((time) => ({
    time, predictions: [{ category: "romantic", score: 0.52 }, { category: "sad", score: 0.08 }]
  }));
  const report = buildEmotionBrainReport({
    selectedStyle: "romantic",
    scenes,
    clips: [{ start: 0, duration: 6 }],
    dialogueChunks: [{ sourceText: "I miss you. Goodbye forever." }]
  });
  assert.equal(report.clipReports[0].inferredStyle, "romantic");
  assert.equal(report.dialogueEvidence.category, "sad");
  assert.equal(report.dialogueUsed, true);
});


test("a hard scene cut breaks visual continuity even when sample timestamps are adjacent", () => {
  const scenes = [1, 3, 5, 7].map((time, index) => ({
    time,
    sceneChange: index === 2,
    predictions: [{ category: "fight", score: 0.50 }, { category: "sad", score: 0.08 }]
  }));
  const report = buildEmotionBrainReport({
    selectedStyle: "fight", scenes, clips: [{ start: 0, duration: 8 }]
  });
  assert.equal(report.clipReports[0].longestConsistentRun, 2);
  assert.equal(report.clipReports[0].sceneBoundaries, 1);
  assert.equal(report.clipReports[0].visualConfidence, "moderate");
});

test("duplicate timestamps do not count as independent visual votes", () => {
  const scenes = [
    { time: 2, predictions: [{ category: "fight", score: 0.50 }, { category: "sad", score: 0.08 }] },
    { time: 2, predictions: [{ category: "fight", score: 0.50 }, { category: "sad", score: 0.08 }] },
    { time: 4, predictions: [{ category: "fight", score: 0.50 }, { category: "sad", score: 0.08 }] }
  ];
  const report = buildEmotionBrainReport({
    selectedStyle: "fight", scenes, clips: [{ start: 0, duration: 6 }]
  });
  assert.equal(report.clipReports[0].visualFrames, 2);
  assert.equal(report.clipReports[0].visualSupportFrames, 2);
});


test("Visual AI Brain exposes evidence density and competing-style diagnostics", () => {
  const scenes = [
    { time: 1, predictions: [{ category: "fight", score: 0.50 }, { category: "sad", score: 0.08 }] },
    { time: 3, predictions: [{ category: "fight", score: 0.50 }, { category: "sad", score: 0.08 }] },
    { time: 5, predictions: [{ category: "sad", score: 0.45 }, { category: "fight", score: 0.08 }] },
    { time: 7, predictions: [{ category: "sad", score: 0.45 }, { category: "fight", score: 0.08 }] }
  ];
  const report = buildEmotionBrainReport({
    selectedStyle: "fight", scenes, clips: [{ start: 0, duration: 8 }]
  });
  const clip = report.clipReports[0];
  assert.equal(clip.visualEvidenceDensity, 0.5);
  assert.equal(clip.temporalConsistency, clip.visualSupport);
  assert.equal(clip.competingStyle, "sad");
  assert.equal(clip.visualConfidence, "moderate");
});

test("dialogue evidence is aligned to each selected source clip instead of pooled across the montage", () => {
  const scenes = [1, 3, 5, 11, 13, 15].map((time) => ({
    time,
    predictions: [{ category: "romantic", score: 0.5 }, { category: "sad", score: 0.08 }]
  }));
  const report = buildEmotionBrainReport({
    selectedStyle: "romantic",
    scenes,
    clips: [{ start: 0, duration: 6 }, { start: 10, duration: 6 }],
    dialogueTimeline: "montage",
    dialogueChunks: [
      { start: 0, end: 2, text: "I love you, my love." },
      { start: 6, end: 8, text: "Goodbye forever. I miss you." }
    ]
  });
  assert.equal(report.clipReports[0].dialogueStyle, "romantic");
  assert.equal(report.clipReports[1].dialogueStyle, "sad");
  assert.equal(report.clipReports[0].multimodalAgreement, true);
  assert.equal(report.clipReports[1].multimodalAgreement, false);
});

test("dialogue negation in a separate Whisper segment does not cancel an earlier statement", async () => {
  const { scoreDialogueEmotion } = await import("../src/dialogue-emotion.js");
  const result = scoreDialogueEmotion([
    { text: "I love you." },
    { text: "I do not love you." }
  ]);
  assert.ok(result.scores.romantic >= 1);
});


test("clip report preserves separate visible tears, anger, pain and joy cues", () => {
  const scenes = [1, 3, 5].map((time) => ({
    time,
    predictions: [{ category: "sad", score: 0.4 }, { category: "other", score: 0.1 }],
    emotionPredictions: [
      { emotion: "tears", score: 0.72 },
      { emotion: "anger", score: 0.12 },
      { emotion: "pain", score: 0.31 },
      { emotion: "joy", score: 0.04 }
    ]
  }));
  const report = buildEmotionBrainReport({
    selectedStyle: "sad", scenes, clips: [{ start: 0, duration: 6 }]
  });
  assert.equal(report.clipReports[0].visibleEmotionScores.tears, 0.72);
  assert.equal(report.clipReports[0].visibleEmotionScores.anger, 0.12);
  assert.equal(report.clipReports[0].visibleEmotionScores.pain, 0.31);
  assert.equal(report.clipReports[0].visibleEmotionScores.joy, 0.04);
  assert.match(report.clipReports[0].visibleEmotionEvidence, /not calibrated/);
});


test("clip report tracks visible emotion changes in chronological sampled frames", () => {
  const scenes = [
    { time: 1, emotionPredictions: [{ emotion: "tears", score: 0.82 }, { emotion: "anger", score: 0.08 }] },
    { time: 2, emotionPredictions: [{ emotion: "tears", score: 0.78 }, { emotion: "anger", score: 0.1 }] },
    { time: 3, sceneChange: true, emotionPredictions: [{ emotion: "anger", score: 0.8 }, { emotion: "tears", score: 0.06 }] },
    { time: 4, emotionPredictions: [{ emotion: "joy", score: 0.72 }, { emotion: "tears", score: 0.08 }] }
  ];
  const report = buildEmotionBrainReport({
    selectedStyle: "sad", scenes, clips: [{ start: 0, duration: 5 }]
  });
  const clip = report.clipReports[0];
  assert.deepEqual(clip.visibleEmotionSequence.map((item) => item.emotion),
    ["tears", "tears", "anger", "joy"]);
  assert.equal(clip.visibleEmotionSequence[2].sceneBoundary, true);
  assert.equal(clip.longestVisibleEmotionRun.tears, 2);
  assert.equal(clip.longestVisibleEmotionRun.anger, 1);
  assert.match(clip.visibleEmotionEvidence, /chronological sampled-frame runs/);
});


test("clip report aggregates separate combat action cues", () => {
  const scenes = [1, 3, 5].map((time) => ({
    time,
    predictions: [{ category: "fight", score: 0.42 }, { category: "other", score: 0.08 }],
    actionPredictions: [
      { action: "punch", score: 0.8 },
      { action: "kick", score: 0.6 },
      { action: "dodge", score: 0.5 },
      { action: "block", score: 0.4 },
      { action: "impact", score: 0.7 }
    ]
  }));
  const report = buildEmotionBrainReport({
    selectedStyle: "fight", scenes, clips: [{ start: 0, duration: 6 }]
  });
  const actions = report.clipReports[0].visibleCombatActionScores;
  assert.equal(actions.punch, 0.8);
  assert.equal(actions.kick, 0.6);
  assert.equal(actions.dodge, 0.5);
  assert.equal(actions.block, 0.4);
  assert.equal(actions.impact, 0.7);
  assert.match(report.clipReports[0].combatActionEvidence, /not a dedicated temporal action model/);
});


test("clip report preserves chronological visual sequence without claiming story reasoning", () => {
  const scenes = [
    { time: 1, predictions: [{ category: "sad", score: 0.42 }, { category: "other", score: 0.08 }] },
    { time: 3, predictions: [{ category: "fight", score: 0.44 }, { category: "other", score: 0.07 }], sceneChange: true },
    { time: 5, predictions: [{ category: "fight", score: 0.46 }, { category: "other", score: 0.06 }] }
  ];
  const report = buildEmotionBrainReport({
    selectedStyle: "fight", scenes, clips: [{ start: 0, duration: 6 }]
  });
  const clip = report.clipReports[0];
  assert.deepEqual(clip.visualSequence.map((item) => item.time), [1, 3, 5]);
  assert.deepEqual(clip.visualSequence.map((item) => item.category), ["sad", "fight", "fight"]);
  assert.equal(clip.visualSequence[1].sceneBoundary, true);
  assert.match(clip.storyContextEvidence, /no plot, character-goal or causal story reasoning/);
});


test("native subtitle audio timeline maps source-speed dialogue before export speed is applied", () => {
  const report = buildEmotionBrainReport({
    selectedStyle: "sad",
    scenes: [
      { time: 11, predictions: [{ category: "sad", score: 0.5 }, { category: "other", score: 0.1 }] },
      { time: 13, predictions: [{ category: "sad", score: 0.5 }, { category: "other", score: 0.1 }] }
    ],
    clips: [{ start: 10, duration: 4, speed: 2 }],
    dialogueChunks: [{ start: 2, end: 4, text: "I miss you. Goodbye forever." }],
    dialogueTimeline: "montage-source"
  });
  const clip = report.clipReports[0];
  assert.equal(clip.dialogueStyle, "sad");
  assert.equal(clip.dialogueEvidenceCount, 2);
});


test("temporal combat candidates require repeated adjacent action cues and local motion", () => {
  const scenes = [
    { time: 1, predictions: [{ category: "fight", score: 0.5 }, { category: "other", score: 0.05 }], actionPredictions: [{ action: "punch", score: 0.8 }], frameDifference: 0.08, motionEvidenceValid: true },
    { time: 2, predictions: [{ category: "fight", score: 0.5 }, { category: "other", score: 0.05 }], actionPredictions: [{ action: "punch", score: 0.75 }], frameDifference: 0.1, motionEvidenceValid: true },
    { time: 3, predictions: [{ category: "fight", score: 0.5 }, { category: "other", score: 0.05 }], actionPredictions: [{ action: "kick", score: 0.9 }], frameDifference: 0.1, motionEvidenceValid: false }
  ];
  const report = buildEmotionBrainReport({
    selectedStyle: "fight", scenes, clips: [{ start: 0, duration: 4 }]
  });
  const candidates = report.clipReports[0].temporalCombatActionCandidates;
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].action, "punch");
  assert.equal(candidates[0].samples, 2);
  assert.match(report.clipReports[0].combatActionEvidence, /not a dedicated temporal action model/);
});

test("brain reports per-clip dialogue contradiction without replacing visual evidence", () => {
  const report = buildEmotionBrainReport({
    scenes: [
      { time: 1, predictions: [{ category: "romantic", score: 0.7 }, { category: "sad", score: 0.1 }, { category: "fight", score: 0.05 }, { category: "comedy", score: 0.05 }] },
      { time: 2, predictions: [{ category: "romantic", score: 0.72 }, { category: "sad", score: 0.1 }, { category: "fight", score: 0.05 }, { category: "comedy", score: 0.05 }] }
    ],
    clips: [{ start: 0, duration: 3 }],
    selectedStyle: "romantic",
    dialogueChunks: [{ start: 0.2, end: 1.2, text: "I will kill you. Prepare to die." }]
  });
  assert.equal(report.clipReports[0].visualMismatch, false);
  assert.equal(report.clipReports[0].dialogueMismatch, true);
  assert.equal(report.clipReports[0].inferredStyle, "romantic");
});


test("AI Brain reports anime versus live-action evidence separately from emotion", () => {
  const scenes = [1, 2, 3].map((time) => ({
    time,
    predictions: [{ category: "romantic", score: 0.52 }, { category: "sad", score: 0.08 }],
    animeEvidence: { medium: "anime", animeScore: 0.48, liveActionScore: 0.12, margin: 0.36 }
  }));
  const report = buildEmotionBrainReport({
    selectedStyle: "romantic", scenes, clips: [{ start: 0, duration: 4 }]
  });
  assert.equal(report.clipReports[0].inferredStyle, "romantic");
  assert.equal(report.clipReports[0].animeEvidence.medium, "anime");
  assert.equal(report.clipReports[0].animeEvidence.frames, 3);
  assert.equal(report.clipReports[0].animeEvidence.evidenceType.includes("not a dedicated anime detector"), true);
});
