import test from "node:test";
import assert from "node:assert/strict";
import { normalizeChunks, toSRT, cleanTranscriptText, getASRModel, withSubtitleTimeout, downmixAudioChannels, formatSubtitleText } from "../src/subtitles.js";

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

test("transcript cleanup preserves intentional repeated words and phrases", () => {
  assert.equal(cleanTranscriptText("Hello there friend Hello there friend,  hello   again ."), "Hello there friend Hello there friend, hello again.");
  assert.equal(cleanTranscriptText("No, no! Go go!"), "No, no! Go go!");
  assert.equal(cleanTranscriptText("नमस्ते दुनिया नमस्ते दुनिया"), "नमस्ते दुनिया नमस्ते दुनिया");
  assert.equal(cleanTranscriptText(""), "");
});

test("normalized ASR chunks contain cleaned text and retain valid timestamps", () => {
  const cues = normalizeChunks({
    chunks: [
      { timestamp: [0, 2], text: "We are here we are here" },
      { timestamp: [2, 4], text: "नमस्ते दुनिया नमस्ते दुनिया" }
    ]
  }, 5);
  assert.deepEqual(cues.map((cue) => cue.text), ["We are here we are here", "नमस्ते दुनिया नमस्ते दुनिया"]);
  assert.ok(cues.every((cue) => cue.end > cue.start));
});

test("Android subtitles select the lighter Whisper Tiny model for faster editing", () => {
  assert.equal(getASRModel(true), "onnx-community/whisper-tiny");
  assert.equal(getASRModel(false), "onnx-community/whisper-base");
});

test("subtitle operations resolve normally and reject stalled model work with a clear timeout", async () => {
  assert.equal(await withSubtitleTimeout(Promise.resolve("ready"), 1000, "model"), "ready");
  await assert.rejects(
    withSubtitleTimeout(new Promise(() => {}), 10, "Whisper model loading"),
    /Whisper model loading timed out/
  );
  await assert.rejects(
    withSubtitleTimeout(Promise.resolve("never"), 0, "invalid"),
    /positive finite number/
  );
});

test("Friday enables Hindi and English subtitles by default in the editor", async () => {
  const fs = await import("node:fs/promises");
  const main = await fs.readFile(new URL("../src/main.js", import.meta.url), "utf8");
  assert.match(main, /subtitleMode: "both"/);
  assert.match(main, /<option value="both" selected>Hindi \+ English/);
  assert.match(main, /Automatic Hindi \+ English Subtitles/);
});


test("subtitle formatter normalizes actual and escaped line endings", () => {
  const actual = formatSubtitleText("नमस्ते दुनिया\\nHello world", 36);
  const escaped = formatSubtitleText("नमस्ते दुनिया\\\\nHello world", 36);
  assert.equal(actual, "नमस्ते दुनिया\nHello world");
  assert.equal(escaped, "नमस्ते दुनिया\nHello world");
});

test("subtitle downmix avoids phase cancellation between stereo channels", () => {
  const left = Float32Array.from([0.5, -0.5, 0.25, -0.25]);
  const right = Float32Array.from([-0.5, 0.5, -0.25, 0.25]);
  const mono = downmixAudioChannels([left, right]);
  assert.deepEqual(Array.from(mono), Array.from(left));
});

test("subtitle downmix keeps centered dialogue when channel levels are balanced", () => {
  const left = Float32Array.from([0.2, -0.2, 0.4, -0.4]);
  const right = Float32Array.from([0.2, -0.2, 0.4, -0.4]);
  assert.deepEqual(Array.from(downmixAudioChannels([left, right])), Array.from(left));
});

test("subtitle display wraps long bilingual lines without merging languages", () => {
  const formatted = formatSubtitleText("यह एक बहुत लंबा हिंदी वाक्य है जिसे स्क्रीन पर सही तरह दिखना चाहिए\\nThis is a long English sentence that should remain readable");
  assert.match(formatted, /हिंदी वाक्य है/);
  assert.match(formatted, /\n/);
  assert.match(formatted, /This is a long/);
  assert.equal(formatSubtitleText(""), "");
});
