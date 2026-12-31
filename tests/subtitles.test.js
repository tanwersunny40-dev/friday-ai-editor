import test from "node:test";
import assert from "node:assert/strict";
import { normalizeChunks, toSRT } from "../src/subtitles.js";

test("normalizeChunks clamps timestamps and rejects malformed ranges", () => {
  const result = normalizeChunks({
    chunks: [
      { timestamp: [1, 2], text: " first " },
      { timestamp: [1.5, 3], text: "overlap" },
      { timestamp: [null, null], text: "fallback" },
      { timestamp: [9, 12], text: "past end" },
      { timestamp: [3, 2], text: "bad range" }
    ]
  }, 8);
  assert.deepEqual(result.map((cue) => cue.text), ["first", "overlap", "fallback"]);
  assert.equal(result[0].end, 1.5);
  assert.equal(result[1].start, 1.5);
  assert.ok(result.every((cue) => cue.end <= 8 && cue.end > cue.start));
});

test("toSRT emits standard line breaks and non-overlapping cues", () => {
  const srt = toSRT([
    { start: 2, end: 4, text: "Second" },
    { start: 0, end: 2.5, text: "First" },
    { start: 3, end: 5, text: "Overlap" },
    { start: -1, end: 1, text: "Invalid" },
    { start: 6, end: 6, text: "Empty range" }
  ]);
  assert.equal(srt,
    "1\n00:00:00,000 --> 00:00:02,500\nFirst\n\n" +
    "2\n00:00:02,500 --> 00:00:04,000\nSecond\n\n" +
    "3\n00:00:04,000 --> 00:00:05,000\nOverlap\n"
  );
  assert.ok(!srt.includes("\\n"));
});

test("toSRT handles empty input", () => {
  assert.equal(toSRT([]), "");
  assert.equal(toSRT(null), "");
});

test("normalizeChunks sorts cues and drops empty or non-finite entries", () => {
  const result = normalizeChunks({
    chunks: [
      { timestamp: [4, 5], text: " later " },
      { timestamp: [0, 1], text: " first " },
      { timestamp: [2, 2], text: "zero length" },
      { timestamp: ["bad", 3], text: "bad start" },
      { timestamp: [6, 7], text: "   " }
    ]
  }, 10);
  assert.deepEqual(result.map((cue) => cue.text), ["first", "later", "bad start"]);
  assert.ok(result.every((cue) => Number.isFinite(cue.start) && Number.isFinite(cue.end)));
});

test("normalizeChunks returns no cues for invalid duration", () => {
  assert.deepEqual(normalizeChunks({ text: "hello" }, 0), []);
  assert.deepEqual(normalizeChunks({ text: "hello" }, Number.NaN), []);
});

test("toSRT strips invalid cues and formats long durations", () => {
  const srt = toSRT([
    { start: 3661.25, end: 3662.5, text: "One hour" },
    { start: Infinity, end: 4000, text: "invalid" },
    { start: 3700, end: 3700.05, text: "too short" }
  ]);
  assert.equal(srt, "1\n01:01:01,250 --> 01:01:02,500\nOne hour\n");
});

test("explicit Japanese subtitle modes translate kanji-only text", async () => {
  const { resolveTranslationRoute } = await import("../src/subtitles.js");
  assert.deepEqual(resolveTranslationRoute("東京", "ja-en"), {
    requestedTarget: "en", japanese: true, skip: false
  });
  assert.deepEqual(resolveTranslationRoute("東京", "ja-hi"), {
    requestedTarget: "hi", japanese: true, skip: false
  });
});

test("automatic English mode leaves ordinary English unchanged", async () => {
  const { resolveTranslationRoute } = await import("../src/subtitles.js");
  assert.deepEqual(resolveTranslationRoute("Hello there", "en"), {
    requestedTarget: "en", japanese: false, skip: true
  });
});
