import test from "node:test";
import assert from "node:assert/strict";
import { getSamplingPlan, selectVisualCategory, recoverBorderlineFrames, calculateFrameDifference, isLocalMotionEvidence, aggregateCategoryScores, getFrameRetryTimes } from "../src/ai-analyzer.js";

test("emotion category aggregation is not biased by prompt count", () => {
  const scores = aggregateCategoryScores([
    { category: "sad", score: 0.20 },
    { category: "sad", score: 0.30 },
    { category: "sad", score: 0.40 },
    { category: "sad", score: 0.50 },
    { category: "other", score: 0.35 },
    { category: "other", score: 0.35 },
    { category: "other", score: 0.35 }
  ]);
  assert.ok(Math.abs(scores.get("sad") - 0.35) < 1e-12);
  assert.ok(Math.abs(scores.get("other") - 0.35) < 1e-12);
  assert.equal(selectVisualCategory(scores).matchedCategory, "other");
});

test("emotion category averages preserve a clear visual style lead", () => {
  const scores = aggregateCategoryScores([
    { category: "fight", score: 0.50 },
    { category: "fight", score: 0.48 },
    { category: "fight", score: 0.52 },
    { category: "fight", score: 0.50 },
    { category: "sad", score: 0.10 },
    { category: "romantic", score: 0.08 },
    { category: "comedy", score: 0.06 },
    { category: "other", score: 0.12 },
    { category: "other", score: 0.10 },
    { category: "other", score: 0.11 }
  ]);
  assert.equal(selectVisualCategory(scores).matchedCategory, "fight");
});

test("Android sampling caps long videos by reported memory tier", () => {
  const duration = 30 * 60;
  assert.equal(getSamplingPlan(duration, 2, true).frameCount, 12);
  assert.equal(getSamplingPlan(duration, 4, true).frameCount, 160);
  assert.equal(getSamplingPlan(duration, 6, true).frameCount, 192);
  assert.equal(getSamplingPlan(duration, 8, true).frameCount, 224);
});

test("Android WebView missing deviceMemory uses the conservative 4 GB tier", () => {
  const plan = getSamplingPlan(30 * 60, undefined, true);
  assert.equal(plan.memoryTier, 4);
  assert.equal(plan.frameCount, 160);
  assert.equal(plan.actualInterval, 1800 / 160);
});

test("short videos use the target interval without exceeding the frame cap", () => {
  const plan = getSamplingPlan(60, 4, true);
  assert.equal(plan.frameCount, 8);
  assert.equal(plan.actualInterval, 7.5);
});

test("desktop sampling uses smaller device-memory-specific caps", () => {
  assert.equal(getSamplingPlan(30 * 60, 2, false).frameCount, 12);
  assert.equal(getSamplingPlan(30 * 60, 4, false).frameCount, 40);
  assert.equal(getSamplingPlan(30 * 60, 8, false).frameCount, 64);
});

test("invalid video durations are rejected before sampling", () => {
  assert.throws(() => getSamplingPlan(0, 4, true), /positive finite number/);
  assert.throws(() => getSamplingPlan(Number.NaN, 4, true), /positive finite number/);
});

test("ambiguous ties between emotional styles remain unclassified", () => {
  const decision = selectVisualCategory(new Map([
    ["romantic", 0.31], ["sad", 0.30], ["fight", 0.05], ["comedy", 0.04], ["other", 0.12]
  ]));
  assert.equal(decision.matchedCategory, "other");
});

test("clear style lead over other styles and neutral footage is retained", () => {
  const decision = selectVisualCategory(new Map([
    ["fight", 0.48], ["romantic", 0.08], ["sad", 0.06], ["comedy", 0.04], ["other", 0.14]
  ]));
  assert.equal(decision.matchedCategory, "fight");
  assert.ok(decision.styleMargin >= 0.025);
});

test("a strong style that does not beat neutral remains unclassified", () => {
  const decision = selectVisualCategory(new Map([
    ["sad", 0.25], ["romantic", 0.08], ["fight", 0.05], ["comedy", 0.04], ["other", 0.30]
  ]));
  assert.equal(decision.matchedCategory, "other");
});

test("temporal recovery uses original neighbors and does not cascade", () => {
  const make = (category, score = 0.18) => ({
    category, label: category, score,
    predictions: [
      { category: "sad", score: 0.16 },
      { category: "other", score: 0.12 }
    ]
  });
  const frames = [
    make("sad", 0.31),
    make("other", 0.18),
    make("other", 0.18),
    make("sad", 0.31),
    make("other", 0.18),
    make("sad", 0.31)
  ];
  recoverBorderlineFrames(frames);
  assert.equal(frames[1].category, "other");
  assert.equal(frames[2].category, "other");
  assert.equal(frames[4].category, "sad", "a single genuinely bracketed gap should still recover");
});

test("temporal recovery fills one supported gap between matching frames", () => {
  const frames = [
    { category: "fight", label: "fight", score: 0.4, predictions: [] },
    { category: "other", label: "other", score: 0.18, predictions: [{ category: "fight", score: 0.14 }] },
    { category: "fight", label: "fight", score: 0.4, predictions: [] }
  ];
  recoverBorderlineFrames(frames);
  assert.equal(frames[1].category, "fight");
  assert.equal(frames[1].temporalRecovered, true);
});


test("native Android face boxes and facial expression cues are passed through to crop analysis", async () => {
  const source = await import("node:fs/promises");
  const analyzer = await source.readFile(new URL("../src/ai-analyzer.js", import.meta.url), "utf8");
  assert.match(analyzer, /const nativeFaces = framePayload && typeof framePayload === "object" \? framePayload\.faceSignals : null/);
  assert.match(analyzer, /return \{[^}]*faceSignals,\s*faceCropImages,\s*expressionSignals\s*\};/s);
});

test("temporal continuity rejects distant samples after a decode failure", async () => {
  const { areAdjacentSamples } = await import("../src/ai-analyzer.js");
  assert.equal(areAdjacentSamples({ time: 10 }, { time: 20 }, 10), true);
  assert.equal(areAdjacentSamples({ time: 10 }, { time: 27 }, 10), false);
  assert.equal(areAdjacentSamples({ time: 20 }, { time: 10 }, 10), false);
  assert.equal(areAdjacentSamples({ time: 10 }, { time: 11 }, 0), false);
});


test("Android adaptive sampling increases long-video temporal coverage by memory tier", () => {
  const duration = 30 * 60;
  assert.equal(getSamplingPlan(duration, 4, true).frameCount, 160);
  assert.equal(getSamplingPlan(duration, 6, true).frameCount, 192);
  assert.equal(getSamplingPlan(duration, 8, true).frameCount, 224);
});

test("single-frame evidence windows stay close to the classified frame", async () => {
  const { getFrameEvidenceWindow } = await import("../src/ai-analyzer.js");
  const window = getFrameEvidenceWindow(100, undefined, undefined, 1800, 56);
  assert.equal(window.start, 95);
  assert.equal(window.end, 105);
  assert.ok(window.end - window.start <= 10);
});

test("neighboring sample boundaries constrain evidence windows", async () => {
  const { getFrameEvidenceWindow } = await import("../src/ai-analyzer.js");
  const window = getFrameEvidenceWindow(100, 94, 106, 1800, 56);
  assert.equal(window.start, 97);
  assert.equal(window.end, 103);
});

test("evidence windows remain inside source duration at video edges", async () => {
  const { getFrameEvidenceWindow } = await import("../src/ai-analyzer.js");
  const first = getFrameEvidenceWindow(0.2, undefined, 20, 30, 56);
  const last = getFrameEvidenceWindow(29.8, 10, undefined, 30, 56);
  assert.ok(first.start >= 0 && first.end <= 30);
  assert.ok(last.start >= 0 && last.end <= 30);
});
test("frame-difference evidence is ignored across missing or distant samples", () => {
  const previous = [0, 0, 0, 0];
  const current = [255, 255, 255, 255];
  assert.equal(calculateFrameDifference(previous, current, 10, 20, 10), 1);
  assert.equal(calculateFrameDifference(previous, current, 10, 27, 10), 0);
  assert.equal(calculateFrameDifference(null, current, 10, 20, 10), 0);
  assert.equal(calculateFrameDifference(previous, [255, 255], 10, 20, 10), 0);
});

test("visual category scoring uses consensus from the three strongest prompts", async () => {
  const { aggregateCategorySimilarities } = await import("../src/ai-analyzer.js");
  const scores = aggregateCategorySimilarities([
    { category: "fight", score: 0.90 },
    { category: "fight", score: 0.10 },
    { category: "fight", score: 0.08 },
    { category: "fight", score: 0.07 },
    { category: "sad", score: 0.42 },
    { category: "sad", score: 0.39 },
    { category: "sad", score: 0.08 },
    { category: "sad", score: 0.07 },
    { category: "other", score: 0.20 },
    { category: "other", score: 0.18 }
  ]);
  assert.ok(Math.abs(scores.get("fight") - 0.36) < 1e-12);
  assert.ok(Math.abs(scores.get("sad") - (0.89 / 3)) < 1e-12);
  assert.equal(scores.get("other"), 0.19);
});

test("temporal recovery never bridges a missing-frame time gap", async () => {
  const { recoverBorderlineFrames } = await import("../src/ai-analyzer.js");
  const frames = [
    { time: 0, category: "sad", label: "sad", score: 0.4, predictions: [] },
    { time: 30, category: "other", label: "other", score: 0.18,
      predictions: [{ category: "sad", score: 0.16 }] },
    { time: 60, category: "sad", label: "sad", score: 0.4, predictions: [] }
  ];
  recoverBorderlineFrames(frames, 10);
  assert.equal(frames[1].category, "other");
  assert.equal(frames[1].temporalRecovered, undefined);
});

test("temporal recovery still fills a truly adjacent supported gap", async () => {
  const { recoverBorderlineFrames } = await import("../src/ai-analyzer.js");
  const frames = [
    { time: 0, category: "fight", label: "fight", score: 0.4, predictions: [] },
    { time: 10, category: "other", label: "other", score: 0.18,
      predictions: [{ category: "fight", score: 0.14 }] },
    { time: 20, category: "fight", label: "fight", score: 0.4, predictions: [] }
  ];
  recoverBorderlineFrames(frames, 10);
  assert.equal(frames[1].category, "fight");
  assert.equal(frames[1].temporalRecovered, true);
});


test("local motion evidence uses actual adjacent timestamps, not average video spacing", () => {
  assert.equal(isLocalMotionEvidence(10, 12.4), true);
  assert.equal(isLocalMotionEvidence(10, 12.6), false);
  assert.equal(isLocalMotionEvidence(10, 45), false);
  assert.equal(isLocalMotionEvidence(null, 12), false);
  assert.equal(isLocalMotionEvidence(12, 10), false);
});

test("anime visual prompts distinguish grief, active combat and concrete comedy cues", async () => {
  const source = await import("node:fs/promises");
  const analyzer = await source.readFile(new URL("../src/ai-analyzer.js", import.meta.url), "utf8");
  assert.match(analyzer, /visibly crying, sobbing, grieving/);
  assert.match(analyzer, /actively fighting with a punch, kick, sword strike/);
  assert.match(analyzer, /slapstick gag with a pratfall/);
  assert.match(analyzer, /confession, embrace, kiss or tender reunion/);
});

test("sampling diagnostics match the actual desktop frame caps", async () => {
  const source = await import("node:fs/promises");
  const analyzer = await source.readFile(new URL("../src/ai-analyzer.js", import.meta.url), "utf8");
  assert.match(analyzer, /Android frame limits are 12 \(reported memory <=2 GB\), 160 \(<=4 GB\), 192 \(<=6 GB\) and 224 \(>6 GB\)/);
  assert.match(analyzer, /Desktop limits are 12, 40 and 64 frames/);
  assert.doesNotMatch(analyzer, /Desktop limits are 12, 32 and 48 frames/);
});

test("native Android frame analysis preserves ML Kit face and expression metadata", async () => {
  const fs = await import("node:fs/promises");
  const main = await fs.readFile(new URL("../src/main.js", import.meta.url), "utf8");
  const analyzer = await fs.readFile(new URL("../src/ai-analyzer.js", import.meta.url), "utf8");
  assert.match(main, /nativeFrameProvider: async \(time\) => await NativeEditor\.extractFrame\(/);
  assert.doesNotMatch(main, /nativeFrameProvider:[\s\S]{0,180}?\)\.base64/);
  assert.match(analyzer, /framePayload && typeof framePayload === "object" \? framePayload\.faceSignals/);
});


test("Android export retries without GL video effects before lowering output resolution", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(new URL("../android-native/FridayNativeEditorPlugin.java", import.meta.url), "utf8");
  const bypass = source.indexOf("if (fallbackAttempt[0] <= 2 && !noVideoEffectsItemsForFallback.isEmpty())");
  const lowResolution = source.indexOf("if (fallbackAttempt[0] <= 3 && !lowResolutionItemsForFallback.isEmpty())");
  assert.ok(bypass >= 0 && lowResolution > bypass, "no-effects retry must run before the lower-resolution GL retry");
  assert.match(source, /int savedHeight = fallbackAttempt\[0\] == 4 \? compatibilityShortEdge : outputHeight;/);
});

test("a skipped decode sample resets frame-difference continuity", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(new URL("../src/ai-analyzer.js", import.meta.url), "utf8");
  const failureBlock = source.slice(source.indexOf("const failures = results.frameFailures"), source.indexOf("continue;", source.indexOf("const failures = results.frameFailures")));
  assert.match(failureBlock, /previousSample = null/);
});


test("frame retry timestamps stay within the source and do not repeat the requested timestamp", () => {
  const retries = getFrameRetryTimes(30, 120, 10);
  assert.ok(retries.length > 0);
  assert.ok(retries.every((time) => time >= 0.05 && time <= 119.85));
  assert.ok(retries.every((time) => Math.abs(time - 30) >= 0.2));
  assert.equal(new Set(retries.map((time) => time.toFixed(3))).size, retries.length);
});

test("frame retry timestamps remain bounded near the beginning and end", () => {
  assert.ok(getFrameRetryTimes(0.1, 60, 8).every((time) => time >= 0.05 && time <= 59.85));
  assert.ok(getFrameRetryTimes(59.9, 60, 8).every((time) => time >= 0.05 && time <= 59.85));
  assert.deepEqual(getFrameRetryTimes(NaN, 60, 8), []);
});

test("frame retry timestamps never exceed very short source durations", () => {
  assert.deepEqual(getFrameRetryTimes(0.1, 0.2, 1), []);
  assert.deepEqual(getFrameRetryTimes(0.2, 0.4, 1), []);
  const retries = getFrameRetryTimes(0.5, 0.6, 1);
  assert.ok(retries.every((time) => time >= 0.05 && time <= 0.55));
  assert.ok(retries.every((time) => Math.abs(time - 0.5) >= 0.2));
  assert.deepEqual(getFrameRetryTimes(0.7, 0.6, 1), []);
});


test("motion evidence follows the actual decoded retry timestamp", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(new URL("../src/ai-analyzer.js", import.meta.url), "utf8");
  assert.match(source, /isLocalMotionEvidence\(previousSampleTime, decodedTime\)/);
  assert.match(source, /previousSample, frame\.sample, previousSampleTime, decodedTime, expectedSampleSpacing/);
  assert.doesNotMatch(source, /previousSample = null;\s*previousSample = null;/);
});


test("anime frame classifier includes distinct visible tears, anger, pain and joy prompts", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(new URL("../src/ai-analyzer.js", import.meta.url), "utf8");
  assert.match(source, /key: "emotion:tears"/);
  assert.match(source, /key: "emotion:anger"/);
  assert.match(source, /key: "emotion:pain"/);
  assert.match(source, /key: "emotion:joy"/);
  assert.match(source, /emotionPredictions/);
});


test("anime combat classifier includes punch, kick, dodge, block and impact cues", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(new URL("../src/ai-analyzer.js", import.meta.url), "utf8");
  for (const action of ["punch", "kick", "dodge", "block", "impact"]) {
    assert.match(source, new RegExp('key: "action:' + action + '"'));
  }
  assert.match(source, /actionPredictions/);
});


test("native Android frame extraction never substitutes an older keyframe under the requested timestamp", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(new URL("../android-native/FridayNativeEditorPlugin.java", import.meta.url), "utf8");
  assert.ok(source.includes("bounded nearby-timestamp retry logic choose and record a real retry"));
  assert.doesNotMatch(source, /previousSyncUs\s*=\s*Math\.max\(0L,\s*requestedTimeUs\s*-\s*1_000_000L\)/);
  const extraction = source.slice(source.indexOf("public void extractFrame("), source.indexOf("@PluginMethod", source.indexOf("public void extractFrame(") + 30));
  assert.doesNotMatch(extraction, /getFrameAtTime\s*\(\s*requestedTimeUs\s*,\s*MediaMetadataRetriever\.OPTION_CLOSEST_SYNC\s*\)/, "sync-keyframe fallback can return a stale frame for the requested timestamp");
});


test("anime-medium prompts compare anime animation with live-action footage separately", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(new URL("../src/ai-analyzer.js", import.meta.url), "utf8");
  assert.match(source, /key: "media:anime"/);
  assert.match(source, /key: "media:live-action"/);
  assert.match(source, /animeEvidence/);
  assert.match(source, /not a dedicated anime detector/);
});
