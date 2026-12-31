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
