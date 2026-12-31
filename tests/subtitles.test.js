import test from "node:test";
import assert from "node:assert/strict";
import { normalizeChunks, resolveTranslationRoute, toSRT } from "../src/subtitles.js";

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

test("explicit Japanese modes preserve the Japanese route for kanji-only text", () => {
  assert.deepEqual(resolveTranslationRoute("私の名前", "ja-en"), { source: "ja", target: "en" });
  assert.deepEqual(resolveTranslationRoute("私の名前", "ja-hi"), { source: "ja", target: "hi" });
});

test("automatic translation route distinguishes Hindi, English and Japanese", () => {
  assert.deepEqual(resolveTranslationRoute("こんにちは", "en"), { source: "ja", target: "en" });
  assert.deepEqual(resolveTranslationRoute("यह हिंदी है", "en"), { source: "hi", target: "en" });
  assert.deepEqual(resolveTranslationRoute("Hello there", "hi"), { source: "en", target: "hi" });
  assert.deepEqual(resolveTranslationRoute("Hello there", "en"), { source: "identity", target: "en" });
});
