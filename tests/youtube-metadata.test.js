import test from "node:test";
import assert from "node:assert/strict";
import { buildYoutubeMetadata, parseYoutubeTags } from "../src/youtube-metadata.js";

test("builds title, description and tags from selected style and analysis", () => {
  const result = buildYoutubeMetadata({
    sourceName: "Demon_Slayer_Final.mp4",
    style: "mixed",
    analysis: { ranking: [
      { category: "fight", score: 72 },
      { category: "sad", score: 18 },
      { category: "romantic", score: 10 }
    ] }
  });
  assert.match(result.title, /Demon Slayer/);
  assert.match(result.title, /Anime Fight Highlights/);
  assert.match(result.description, /#AnimeFight/);
  assert.match(result.description, /fight visual match 72%/);
  assert.ok(result.tags.split(", ").includes("demon"));
  assert.ok(result.tags.split(", ").includes("slayer"));
});

test("uses selected style when analysis is unavailable and avoids generic filenames", () => {
  const result = buildYoutubeMetadata({
    sourceName: "Friday-Highlights.mp4",
    style: "comedy",
    analysis: null
  });
  assert.equal(result.title, "Anime Comedy Highlights | Friday AI");
  assert.match(result.description, /#AnimeComedy/);
});

test("respects YouTube metadata field limits", () => {
  const result = buildYoutubeMetadata({
    sourceName: "A".repeat(100) + ".mp4",
    style: "romantic",
    analysis: { ranking: [{ category: "romantic", score: 99 }] }
  });
  assert.ok(result.title.length <= 100);
  assert.ok(result.description.length <= 5000);
  assert.ok(result.tags.split(", ").every(tag => tag.length <= 30));
  assert.ok(result.tags.length <= 500);
});


test("supports normal video metadata without labelling it as anime", () => {
  const result = buildYoutubeMetadata({ sourceName: "Family_Event.mp4", style: "normal", analysis: null });
  assert.match(result.title, /Normal Video Highlights/);
  assert.doesNotMatch(result.title, /Anime/);
});
\n\ntest("parses valid YouTube tags and trims empty entries", () => {\n  assert.deepEqual(parseYoutubeTags(" anime, highlights, , edit "), ["anime", "highlights", "edit"]);\n});\n\ntest("rejects YouTube tags beyond the per-tag or total limits", () => {\n  assert.throws(() => parseYoutubeTags("x".repeat(31)), /30 characters/);\n  assert.throws(() => parseYoutubeTags(Array.from({ length: 31 }, (_, i) => "tag" + i).join(",")), /30 tags/);\n  assert.throws(() => parseYoutubeTags(Array.from({ length: 17 }, () => "x".repeat(30)).join(",")), /500 characters/);\n});\n