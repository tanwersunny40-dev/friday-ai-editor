import test from "node:test";
import assert from "node:assert/strict";
import { isValidSrtText, shiftSrtTimestamps } from "../src/srt-utils.js";

const SAMPLE_SRT = [
  "1",
  "00:00:02,500 --> 00:00:05,000",
  "Hello Friday",
  "",
  "2",
  "00:00:06,000 --> 00:00:09,000 position:align:middle",
  "Scene two"
].join("\n");

test("isValidSrtText handles UTF-8 BOM and CRLF", () => {
  const bomCrlf = `\uFEFF${SAMPLE_SRT.replace(/\n/g, "\r\n")}`;
  assert.equal(isValidSrtText(bomCrlf), true);
  assert.equal(isValidSrtText("not an srt file"), false);
});

test("shiftSrtTimestamps strips BOM and shifts positive offsets", () => {
  const shifted = shiftSrtTimestamps(`\uFEFF${SAMPLE_SRT}`, 2.5);
  assert.equal(shifted.startsWith("\uFEFF"), false);
  assert.match(shifted, /00:00:05,000 --> 00:00:07,500/);
  assert.match(shifted, /00:00:08,500 --> 00:00:11,500 position:align:middle/);
});

test("shiftSrtTimestamps clamps negative offsets without overlapping cues", () => {
  const shifted = shiftSrtTimestamps(SAMPLE_SRT, -10);
  const lines = shifted.split("\n");
  assert.equal(lines[1], "00:00:00,000 --> 00:00:00,250");
  assert.equal(lines[5], "00:00:00,250 --> 00:00:00,500 position:align:middle");
});

test("shiftSrtTimestamps preserves text when offset is 0 or invalid", () => {
  assert.equal(shiftSrtTimestamps(SAMPLE_SRT, 0), SAMPLE_SRT);
  assert.equal(shiftSrtTimestamps(SAMPLE_SRT, Number.NaN), SAMPLE_SRT);
});
