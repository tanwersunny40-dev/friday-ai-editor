import test from "node:test";
import assert from "node:assert/strict";
import { getSamplingPlan, selectVisualCategory, recoverBorderlineFrames, aggregateCategoryScores, getFrameRetryTimes } from "../src/ai-analyzer.js";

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
  assert.equal(getSamplingPlan(duration, 2, true).frameCount, 8);
  assert.equal(getSamplingPlan(duration, 4, true).frameCount, 48);
  assert.equal(getSamplingPlan(duration, 6, true).frameCount, 60);
  assert.equal(getSamplingPlan(duration, 8, true).frameCount, 72);
});

test("Android WebView missing deviceMemory uses the conservative 4 GB tier", () => {
  const plan = getSamplingPlan(30 * 60, undefined, true);
  assert.equal(plan.memoryTier, 4);
  assert.equal(plan.frameCount, 48);
  assert.equal(plan.actualInterval, 37.5);
});

test("short videos use the target interval without exceeding the frame cap", () => {
  const plan = getSamplingPlan(60, 4, true);
  assert.equal(plan.frameCount, 8);
  assert.equal(plan.actualInterval, 7.5);
});

test("desktop sampling uses smaller device-memory-specific caps", () => {
  assert.equal(getSamplingPlan(30 * 60, 2, false).frameCount, 12);
  assert.equal(getSamplingPlan(30 * 60, 4, false).frameCount, 32);
  assert.equal(getSamplingPlan(30 * 60, 8, false).frameCount, 48);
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
  assert.match(analyzer, /faceSignals,\s*expressionSignals\s*\};/);
});

test("temporal continuity rejects distant samples after a decode failure", async () => {
  const { areAdjacentSamples } = await import("../src/ai-analyzer.js");
  assert.equal(areAdjacentSamples({ time: 10 }, { time: 20 }, 10), true);
  assert.equal(areAdjacentSamples({ time: 10 }, { time: 27 }, 10), false);
  assert.equal(areAdjacentSamples({ time: 20 }, { time: 10 }, 10), false);
  assert.equal(areAdjacentSamples({ time: 10 }, { time: 11 }, 0), false);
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
