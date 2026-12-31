import test from "node:test";
import assert from "node:assert/strict";
import { validateJpegBase64, getAdaptiveFrameCount } from "../src/frame-utils.js";

test("accepts a JPEG base64 payload", () => {
  assert.equal(validateJpegBase64("/9j/4AAQSkZJRg=="), "/9j/4AAQSkZJRg==");
});

test("rejects missing, malformed and non-JPEG native frame payloads", () => {
  assert.throws(() => validateJpegBase64(null), /no frame data/i);
  assert.throws(() => validateJpegBase64("not base64!"), /malformed frame/i);
  assert.throws(() => validateJpegBase64("aGVsbG8gd29ybGQ="), /not a valid JPEG/i);
});


test("adaptive sampling increases coverage for long Android videos but stays bounded", () => {
  assert.equal(getAdaptiveFrameCount(1800, true, 4), 56);
  assert.equal(getAdaptiveFrameCount(600, true, 4), 20);
  assert.equal(getAdaptiveFrameCount(1800, true, 2), 10);
  assert.equal(getAdaptiveFrameCount(1800, false, 4), 24);
});

test("adaptive sampling rejects invalid durations", () => {
  assert.throws(() => getAdaptiveFrameCount(0, true, 4), /positive number/);
  assert.throws(() => getAdaptiveFrameCount(NaN, true, 4), /positive number/);
});
