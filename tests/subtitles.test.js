import test from "node:test";
import assert from "node:assert/strict";
import { normalizeChunks, toSRT, cleanTranscriptText, getASRModel, translateCueSafely } from "../src/subtitles.js";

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

test("transcript cleanup removes repeated phrase loops without rewriting words", () => {
  assert.equal(cleanTranscriptText("Hello there friend Hello there friend,  hello   again ."), "Hello there friend, hello again.");
  assert.equal(cleanTranscriptText("नमस्ते दुनिया नमस्ते दुनिया"), "नमस्ते दुनिया");
  assert.equal(cleanTranscriptText(""), "");
});

test("normalized ASR chunks contain cleaned text and retain valid timestamps", () => {
  const cues = normalizeChunks({
    chunks: [
      { timestamp: [0, 2], text: "We are here we are here" },
      { timestamp: [2, 4], text: "नमस्ते दुनिया नमस्ते दुनिया" }
    ]
  }, 5);
  assert.deepEqual(cues.map((cue) => cue.text), ["We are here", "नमस्ते दुनिया"]);
  assert.ok(cues.every((cue) => cue.end > cue.start));
});

test("Android subtitles select the lighter Whisper Tiny model for faster editing", () => {
  assert.equal(getASRModel(true), "onnx-community/whisper-tiny");
  assert.equal(getASRModel(false), "onnx-community/whisper-base");
});


test("failed translation preserves the recognized source and marks it unverified", async () => {
  const result = await translateCueSafely("नमस्ते दुनिया", "en", async () => {
    throw new Error("model unavailable");
  });
  assert.equal(result.text, "नमस्ते दुनिया");
  assert.equal(result.verified, false);
  assert.match(result.error, /model unavailable/);
});

test("successful translation is cleaned and marked verified", async () => {
  const result = await translateCueSafely("नमस्ते", "en", async () => "Hello  there .");
  assert.equal(result.text, "Hello there.");
  assert.equal(result.verified, true);
  assert.equal(result.error, "");
});


test("transcript cleanup preserves natural repeated single-word dialogue", () => {
  assert.equal(cleanTranscriptText("No no, please stop."), "No no, please stop.");
  assert.equal(cleanTranscriptText("very very good"), "very very good");
});
