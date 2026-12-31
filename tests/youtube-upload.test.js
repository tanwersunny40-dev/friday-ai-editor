import test from "node:test";
import assert from "node:assert/strict";
import { getUploadedByteCount, uploadResumableVideo } from "../src/youtube-upload.js";

test("parses resumable upload Range headers safely", () => {
  assert.equal(getUploadedByteCount("bytes=0-0"), 1);
  assert.equal(getUploadedByteCount("bytes=0-262143"), 262144);
  assert.equal(getUploadedByteCount(null), 0);
  assert.equal(getUploadedByteCount("invalid"), 0);
});

test("uploads in aligned chunks and reports progress", async () => {
  const size = 512 * 1024;
  const blob = new Blob([new Uint8Array(size)]);
  const chunkRequests = [];
  const progress = [];
  const fetchImpl = async (_url, options) => {
    const range = options.headers["Content-Range"];
    if (range === "bytes */524288") {
      return new Response(null, { status: 308 });
    }
    chunkRequests.push(options);
    if (range === "bytes 0-262143/524288") {
      return new Response(null, { status: 308, headers: { Range: "bytes=0-262143" } });
    }
    return new Response(JSON.stringify({ id: "video-123" }), { status: 201 });
  };
  const result = await uploadResumableVideo({
    uploadUrl: "https://upload.example/session",
    videoBlob: blob,
    fetchImpl,
    chunkSize: 256 * 1024,
    onProgress: (sent, total) => progress.push([sent, total])
  });
  assert.equal(result.id, "video-123");
  assert.equal(chunkRequests.length, 2);
  assert.deepEqual(progress.at(-1), [size, size]);
});

test("retries transient failures by checking the server upload offset", async () => {
  const blob = new Blob([new Uint8Array(256 * 1024)]);
  let chunkCalls = 0;
  let sessionQueries = 0;
  const fetchImpl = async (_url, options) => {
    if (options.headers["Content-Range"] === "bytes */262144") {
      sessionQueries += 1;
      return new Response(null, { status: 308, headers: { Range: "bytes=0-131071" } });
    }
    chunkCalls += 1;
    if (chunkCalls === 1) return new Response("temporary", { status: 503 });
    return new Response(JSON.stringify({ id: "video-retry" }), { status: 201 });
  };
  const result = await uploadResumableVideo({
    uploadUrl: "https://upload.example/session",
    videoBlob: blob,
    fetchImpl,
    chunkSize: 256 * 1024,
    maxRetries: 1
  });
  assert.equal(result.id, "video-retry");
  assert.equal(sessionQueries, 2);
  assert.equal(chunkCalls, 2);
});

test("does not retry permanent client errors", async () => {
  const blob = new Blob([new Uint8Array(256 * 1024)]);
  let calls = 0;
  await assert.rejects(
    uploadResumableVideo({
      uploadUrl: "https://upload.example/session",
      videoBlob: blob,
      chunkSize: 256 * 1024,
      maxRetries: 3,
      fetchImpl: async () => { calls += 1; return new Response("bad request", { status: 400 }); }
    }),
    /400/
  );
  assert.equal(calls, 1);
});

test("retries a transient failure while checking the resumable session", async () => {
  const blob = new Blob([new Uint8Array(256 * 1024)]);
  let sessionCalls = 0;
  let chunkCalls = 0;
  const fetchImpl = async (_url, options) => {
    if (options.headers["Content-Range"] === "bytes */262144") {
      sessionCalls += 1;
      if (sessionCalls === 1) throw new TypeError("network disconnected");
      if (sessionCalls === 2) return new Response("server busy", { status: 503 });
      if (sessionCalls === 3) return new Response(null, { status: 308 });
      return new Response(JSON.stringify({ id: "video-session-retry" }), { status: 201 });
    }
    chunkCalls += 1;
    return new Response(JSON.stringify({ id: "video-session-retry" }), { status: 201 });
  };
  const result = await uploadResumableVideo({
    uploadUrl: "https://upload.example/session",
    videoBlob: blob,
    fetchImpl,
    chunkSize: 256 * 1024,
    maxRetries: 2
  });
  assert.equal(result.id, "video-session-retry");
  // Three status checks are expected: the initial network error, the 503
  // retry, then the successful 308 status response before sending the chunk.
  assert.equal(sessionCalls, 3);
  assert.equal(chunkCalls, 1);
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

test("resumes a partially accepted chunk from the acknowledged byte offset", async () => {
  const blob = new Blob([new Uint8Array(512 * 1024)]);
  const chunkRanges = [];
  let serverOffset = 0;
  let firstChunk = true;
  const fetchImpl = async (_url, options) => {
    const range = options.headers["Content-Range"];
    if (range === "bytes */524288") {
      const headers = serverOffset ? { Range: "bytes=0-" + (serverOffset - 1) } : {};
      return new Response(null, { status: 308, headers });
    }
    chunkRanges.push(range);
    if (firstChunk) {
      firstChunk = false;
      // Simulate a connection failure after YouTube has stored the first 128 KB.
      serverOffset = 131072;
      return new Response("temporary", { status: 503 });
    }
    if (range === "bytes 131072-262143/524288") {
      assert.equal(options.body.size, 131072);
      serverOffset = 262144;
      return new Response(null, { status: 308, headers: { Range: "bytes=0-262143" } });
    }
    return new Response(JSON.stringify({ id: "video-partial-resume" }), { status: 201 });
  };
  const result = await uploadResumableVideo({
    uploadUrl: "https://upload.example/session",
    videoBlob: blob,
    fetchImpl,
    chunkSize: 256 * 1024,
    maxRetries: 1
  });
  assert.equal(result.id, "video-partial-resume");
  assert.ok(chunkRanges.includes("bytes 131072-262143/524288"));
});
