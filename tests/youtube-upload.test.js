import test from "node:test";
import assert from "node:assert/strict";
import { getUploadedByteCount, uploadResumableVideo } from "../src/youtube-upload.js";

test("parses resumable upload Range headers safely", () => {
  assert.equal(getUploadedByteCount("bytes=0-0"), 1);
  assert.equal(getUploadedByteCount("bytes=0-262143"), 262144);
  assert.equal(getUploadedByteCount(null), 0);
  assert.equal(getUploadedByteCount("invalid"), 0);
});

test("uploads in 256 KB aligned chunks and reports progress", async () => {
  const size = 512 * 1024;
  const blob = new Blob([new Uint8Array(size)]);
  const requests = [];
  const progress = [];
  const fetchImpl = async (_url, options) => {
    requests.push(options);
    const range = options.headers["Content-Range"];
    if (range === "bytes 0-262143/524288") {
      return new Response(null, { status: 308, headers: { Range: "bytes=0-262143" } });
    }
    return new Response(JSON.stringify({ id: "video-123" }), { status: 201, headers: { "Content-Type": "application/json" } });
  };
  const result = await uploadResumableVideo({
    uploadUrl: "https://upload.example/session",
    videoBlob: blob,
    fetchImpl,
    chunkSize: 256 * 1024,
    onProgress: (sent, total) => progress.push([sent, total])
  });
  assert.equal(result.id, "video-123");
  assert.equal(requests.length, 2);
  assert.deepEqual(progress.at(-1), [size, size]);
});

test("rejects invalid chunk sizes before network requests", async () => {
  let called = false;
  await assert.rejects(
    uploadResumableVideo({
      uploadUrl: "https://upload.example/session",
      videoBlob: new Blob(["video"]),
      chunkSize: 123,
      fetchImpl: async () => { called = true; }
    }),
    /multiple of 256 KB/
  );
  assert.equal(called, false);
});
