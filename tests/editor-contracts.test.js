import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const main = await readFile(new URL("../src/main.js", import.meta.url), "utf8");
const native = await readFile(new URL("../android-native/FridayNativeEditorPlugin.java", import.meta.url), "utf8");

test("YouTube upload UI and native handoff are absent", () => {
  assert.doesNotMatch(main, /mountYoutubeCreator|youtube-creator|youtube-upload|youtube-metadata|YouTube Upload Assistant/i);
  assert.doesNotMatch(native, /shareVideoToYouTube|saveYoutubeThumbnail/);
});

test("editing controls retain manual/automatic filters and subtitle languages", () => {
  assert.match(main, /Auto AI Frame Match/);
  assert.match(main, /Manual color filter|Color Filter/);
  assert.match(main, /filterIntensity/);
  assert.match(main, /Hindi Subtitles/);
  assert.match(main, /English Subtitles/);
  assert.match(main, /Hindi \+ English/);
});

test("Android export exposes the current native transition limitation honestly", () => {
  assert.match(main, /Android native currently uses clean cuts/);
});

test("Android CI runs for every web build input on pull requests", async () => {
  const workflow = await readFile(new URL("../.github/workflows/build-android.yml", import.meta.url), "utf8");
  const pullRequestBlock = workflow.split("  pull_request:\n")[1]?.split("  push:\n")[0] || "";
  for (const requiredPath of [
    '"src/**"',
    '"android-native/**"',
    '"scripts/**"',
    '"tests/**"',
    '"public/**"',
    '"index.html"',
    '"package.json"',
    '"package-lock.json"',
    '"vite.config.js"',
    '"capacitor.config.json"',
    '".github/workflows/build-android.yml"'
  ]) {
    assert.ok(pullRequestBlock.includes(requiredPath), `Android pull request workflow is missing path filter ${requiredPath}`);
  }
});
