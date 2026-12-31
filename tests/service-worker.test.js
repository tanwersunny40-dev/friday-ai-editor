import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("service worker cache version matches the application package version", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const worker = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
  const match = worker.match(/const CACHE_NAME = "friday-editor-([0-9]+-[0-9]+-[0-9]+)";/);
  assert.ok(match, "service worker must declare a versioned Friday shell cache");
  assert.equal(match[1], pkg.version.replace(/\./g, "-"),
    "stale app-shell cache can keep old Friday files after an update");
});

test("service worker does not delete unrelated model caches", async () => {
  const worker = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
  assert.match(worker, /key\.startsWith\("friday-editor-"/);
  assert.doesNotMatch(worker, /caches\.delete\(key\)\s*\)\s*\)\s*;\s*\}\s*\)\s*;/);
});
