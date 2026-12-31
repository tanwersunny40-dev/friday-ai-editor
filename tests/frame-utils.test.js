import test from "node:test";
import assert from "node:assert/strict";
import { validateJpegBase64 } from "../src/frame-utils.js";

test("accepts a JPEG base64 payload", () => {
  assert.equal(validateJpegBase64("/9j/4AAQSkZJRg=="), "/9j/4AAQSkZJRg==");
});

test("rejects missing, malformed and non-JPEG native frame payloads", () => {
  assert.throws(() => validateJpegBase64(null), /no frame data/i);
  assert.throws(() => validateJpegBase64("not base64!"), /malformed frame/i);
  assert.throws(() => validateJpegBase64("aGVsbG8gd29ybGQ="), /not a valid JPEG/i);
});
