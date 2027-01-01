import test from "node:test";
import assert from "node:assert/strict";
import { buildEmotionBrainReport } from "../src/ai-brain.js";

test("AI Brain combines timed dialogue and visual evidence per selected clip", () => {
  const report = buildEmotionBrainReport({
    selectedStyle: "sad",
    scenes: [
      { time: 5, predictions: [{ category: "sad", score: 0.62 }, { category: "romantic", score: 0.08 }] },
      { time: 15, predictions: [{ category: "sad", score: 0.58 }, { category: "romantic", score: 0.06 }] }
    ],
    clips: [{ start: 0, duration: 10 }, { start: 10, duration: 10 }],
    dialogueChunks: [
      { start: 0, end: 3, text: "I miss you. Goodbye forever." },
      { start: 11, end: 13, text: "I love you. Stay with me." }
    ]
  });
  assert.equal(report.dialogueUsed, true);
  assert.equal(report.clipReports.length, 2);
  assert.equal(report.clipReports[0].inferredStyle, "sad");
  assert.equal(report.clipReports[1].dialogueCategory, "romantic");
  assert.equal(report.clipReports[1].mismatch, true);
  assert.equal(report.mismatches, 1);
});

test("AI Brain does not treat missing dialogue as negative evidence", () => {
  const report = buildEmotionBrainReport({
    selectedStyle: "fight",
    scenes: [{ time: 5, predictions: [{ category: "fight", score: 0.8 }] }],
    clips: [{ start: 0, duration: 10 }],
    dialogueChunks: []
  });
  assert.equal(report.dialogueUsed, false);
  assert.equal(report.clipReports[0].inferredStyle, "fight");
  assert.equal(report.mismatches, 0);
});

test("AI Brain marks weak and conflicting evidence uncertain", () => {
  const report = buildEmotionBrainReport({
    selectedStyle: "comedy",
    scenes: [{ time: 5, predictions: [{ category: "comedy", score: 0.16 }, { category: "sad", score: 0.15 }] }],
    clips: [{ start: 0, duration: 10 }]
  });
  assert.equal(report.clipReports[0].inferredStyle, "uncertain");
  assert.equal(report.uncertain, 1);
});

test("AI Brain maps concatenated transcript timestamps back to later source clips", () => {
  const report = buildEmotionBrainReport({
    selectedStyle: "romantic",
    scenes: [{ time: 25, predictions: [{ category: "romantic", score: 0.65 }] }],
    clips: [{ start: 5, duration: 10 }, { start: 20, duration: 10 }],
    dialogueChunks: [{ start: 12, end: 15, text: "I love you. Stay with me." }]
  });
  assert.equal(report.clipReports[1].dialogueCategory, "romantic");
  assert.equal(report.clipReports[0].dialogueCategory, "uncertain");
});


test("neutral transcript does not weaken clear visual evidence", () => {
  const report = buildEmotionBrainReport({
    selectedStyle: "fight",
    scenes: [{ time: 5, predictions: [{ category: "fight", score: 0.72 }, { category: "sad", score: 0.08 }] }],
    clips: [{ start: 0, duration: 10 }],
    dialogueChunks: [{ start: 1, end: 3, text: "We should go home now." }]
  });
  assert.equal(report.clipReports[0].dialogueWeight, 0);
  assert.equal(report.clipReports[0].inferredStyle, "fight");
  assert.equal(report.dialogueUsed, false);
});

test("dialogue weighting is enabled only for multiple agreeing cues", () => {
  const report = buildEmotionBrainReport({
    selectedStyle: "romantic",
    scenes: [{ time: 5, predictions: [{ category: "romantic", score: 0.55 }] }],
    clips: [{ start: 0, duration: 10 }],
    dialogueChunks: [{ start: 1, end: 4, text: "I love you. Stay with me." }]
  });
  assert.equal(report.clipReports[0].dialogueWeight, 0.32);
  assert.equal(report.dialogueUsed, true);
});
