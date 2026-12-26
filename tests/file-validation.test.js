import test from "node:test";
import assert from "node:assert/strict";
import { isSupportedVideoFile } from "../src/file-validation.js";

test("accepts common video extensions when MIME type is missing or wrong", () => {
  for (const name of ["episode.mp4", "download.MKV", "clip.mov", "movie.3gp", "video.m2ts"]) {
    assert.equal(isSupportedVideoFile({ name, type: "application/octet-stream" }), true, name);
  }
});

test("accepts video MIME type with an unusual extension", () => {
  assert.equal(isSupportedVideoFile({ name: "download.bin", type: "video/mp4" }), true);
});

test("rejects non-video files", () => {
  for (const name of ["song.mp3", "photo.jpg", "archive.zip", "no-extension"]) {
    assert.equal(isSupportedVideoFile({ name, type: "application/octet-stream" }), false, name);
  }
});
