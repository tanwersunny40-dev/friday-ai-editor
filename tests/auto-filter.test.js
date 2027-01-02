import test from "node:test";
import assert from "node:assert/strict";
import { getAutoGrade, autoGradeCss, autoGradeFfmpeg } from "../src/auto-filter.js";

test("auto grade lifts a dark frame more than a correctly exposed frame", () => {
  const dark = getAutoGrade({ brightness: 0.18, saturation: 0.2, contrast: 0.08 }, "normal", 70);
  const balanced = getAutoGrade({ brightness: 0.47, saturation: 0.32, contrast: 0.19 }, "normal", 70);
  assert.ok(dark.brightness > balanced.brightness);
  assert.ok(dark.brightness > 0);
});

test("auto grade reduces exposure for bright frames and bounds all adjustments", () => {
  const grade = getAutoGrade({ brightness: 0.94, saturation: 0.98, contrast: 0.48, warmth: 0.9 }, "normal", 100);
  assert.ok(grade.brightness < 0);
  assert.ok(grade.saturation >= 0.92 && grade.saturation <= 1.16);
  assert.ok(grade.contrast >= 0.985 && grade.contrast <= 1.10);
  assert.ok(grade.red >= 0.965 && grade.red <= 1.035);
  assert.ok(grade.blue >= 0.965 && grade.blue <= 1.035);
});

test("zero intensity leaves the source image unchanged", () => {
  const grade = getAutoGrade({ brightness: 0.1, saturation: 0.9, contrast: 0.05, warmth: -0.8 }, "fight", 0);
  assert.deepEqual(grade, { brightness: 0, contrast: 1, saturation: 1, red: 1, blue: 1 });
});

test("creative styles make restrained changes without changing exposure", () => {
  const stats = { brightness: 0.48, saturation: 0.3, contrast: 0.2, warmth: 0 };
  const normal = getAutoGrade(stats, "normal", 70);
  const sad = getAutoGrade(stats, "sad", 70);
  const romantic = getAutoGrade(stats, "romantic", 70);
  const comedy = getAutoGrade(stats, "comedy", 70);
  assert.ok(sad.saturation < normal.saturation);
  assert.ok(romantic.red > normal.red);
  assert.ok(comedy.saturation > normal.saturation);
});

test("preview and export filter strings are generated and finite for missing stats", () => {
  assert.ok(autoGradeCss({}, "romantic", 70).startsWith("brightness("));
  assert.match(autoGradeFfmpeg({}, "romantic", 70), /^eq=brightness=/);
  assert.doesNotMatch(autoGradeFfmpeg({ brightness: NaN, saturation: Infinity }, "sad", 70), /NaN|Infinity/);
});

test("null frame statistics safely use neutral defaults", () => {
  assert.doesNotThrow(() => getAutoGrade(null, "romantic", 70));
  assert.ok(autoGradeCss(null, "romantic", 70).startsWith("brightness("));
  assert.match(autoGradeFfmpeg(null, "romantic", 70), /^eq=brightness=/);
  assert.deepEqual(getAutoGrade(null, "normal", 0), {
    brightness: 0, contrast: 1, saturation: 1, red: 1, blue: 1
  });
});

test("shadow-heavy scenes receive a restrained lift without washing out highlights", () => {
  const shadowHeavy = getAutoGrade({
    brightness: 0.38, saturation: 0.28, contrast: 0.16,
    shadowRatio: 0.52, highlightRatio: 0.01
  }, "normal", 70);
  const balanced = getAutoGrade({
    brightness: 0.38, saturation: 0.28, contrast: 0.16,
    shadowRatio: 0.04, highlightRatio: 0.01
  }, "normal", 70);
  assert.ok(shadowHeavy.brightness > balanced.brightness);
});

test("highlight-heavy scenes get less exposure and saturation", () => {
  const clean = getAutoGrade({
    brightness: 0.55, saturation: 0.45, contrast: 0.2,
    shadowRatio: 0.02, highlightRatio: 0.02
  }, "normal", 100);
  const clipped = getAutoGrade({
    brightness: 0.55, saturation: 0.45, contrast: 0.2,
    shadowRatio: 0.02, highlightRatio: 0.7
  }, "normal", 100);
  assert.ok(clipped.brightness < clean.brightness);
  assert.ok(clipped.saturation < clean.saturation);
});

test("null or invalid frame statistics fall back to a neutral grade", () => {
  const neutral = getAutoGrade({}, "normal", 70);
  assert.deepEqual(getAutoGrade(null, "normal", 70), neutral);
  assert.deepEqual(getAutoGrade(undefined, "normal", 70), neutral);
  assert.deepEqual(getAutoGrade("invalid", "normal", 70), neutral);
  assert.match(autoGradeCss(null, "romantic", 70), /^brightness\(/);
  assert.match(autoGradeFfmpeg(null, "sad", 70), /^eq=brightness=/);
});


test("auto filter protects already bright and contrast-heavy footage from overprocessing", () => {
  const grade = getAutoGrade({ brightness:  0.78, saturation: 0.88, contrast: 0.42, warmth: 0.02, shadowRatio: 0.01, highlightRatio: 0.03 }, "normal", 100);
  assert.ok(grade.brightness < 0);
  assert.ok(grade.contrast < 1.02);
  assert.ok(grade.saturation < 1.08);
});

test("creative looks stay subtle and do not alter automatic exposure", () => {
  const stats = { brightness: 0.42, saturation: 0.25, contrast: 0.12, warmth: 0.1, shadowRatio: 0.2, highlightRatio: 0.1 };
  const normal = getAutoGrade(stats, "normal", 80);
  for (const style of ["romantic", "sad", "fight", "comedy"]) {
    const grade = getAutoGrade(stats, style, 80);
    assert.equal(grade.brightness, normal.brightness);
    assert.ok(Math.abs(grade.contrast - normal.contrast) <= 0.04);
    assert.ok(grade.saturation >= 0.90 && grade.saturation <= 1.17);
  }
});
