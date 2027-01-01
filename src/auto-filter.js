// Shared automatic color grading for preview and export.
// Measurements are lightweight frame statistics, not a semantic image model.
const clamp = (value, min, max, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
};

export function getAutoGrade(stats = {}, style = "normal", intensity = 70) {
  // Preview sampling can legitimately return null before the video has decoded
  // a frame (or when canvas access is blocked). Treat that as neutral stats.
  const frameStats = stats && typeof stats === "object" ? stats : {};
  const amount = clamp(intensity, 0, 100, 70) / 100;
  const brightness = clamp(frameStats.brightness, 0, 1, 0.5);
  const saturation = clamp(frameStats.saturation, 0, 1, 0.3);
  const contrast = clamp(frameStats.contrast, 0, 0.5, 0.18);
  const warmth = clamp(frameStats.warmth, -1, 1, 0);

  // Use both average exposure and the amount of crushed shadows/clipped
  // highlights. This avoids blindly brightening a frame whose average is dark
  // only because it intentionally contains a large night sky or silhouette.
  const shadowRatio = clamp(frameStats.shadowRatio, 0, 1, 0);
  const highlightRatio = clamp(frameStats.highlightRatio, 0, 1, 0);
  const shadowLift = Math.min(0.042, shadowRatio * 0.075) * (brightness < 0.48 ? 1 : 0.45);
  const highlightPull = Math.min(0.038, highlightRatio * 0.085);
  const exposure = clamp((0.47 - brightness) * 0.20 + shadowLift - highlightPull, -0.075, 0.075, 0) * amount;
  const contrastTarget = clamp(1.045 + (0.19 - contrast) * 0.20 - highlightRatio * 0.035, 0.985, 1.10, 1);
  let saturationTarget = clamp(1.04 + (0.32 - saturation) * 0.25 - highlightRatio * 0.025, 0.92, 1.12, 1);
  let red = 1 + clamp(-warmth * 0.045, -0.035, 0.035, 0);
  let blue = 1 - clamp(-warmth * 0.045, -0.035, 0.035, 0);

  // Small creative bias only; style should not destroy the source palette.
  if (style === "sad") { saturationTarget *= 0.96; blue += 0.012; }
  if (style === "romantic") { saturationTarget *= 1.015; red += 0.012; }
  if (style === "comedy") saturationTarget *= 1.025;
  const finalContrast = 1 + (contrastTarget * (style === "fight" ? 1.025 : 1) - 1) * amount;
  const finalSaturation = 1 + (clamp(saturationTarget, 0.92, 1.16, 1) - 1) * amount;
  return {
    brightness: exposure,
    contrast: finalContrast,
    saturation: finalSaturation,
    red: 1 + (red - 1) * amount,
    blue: 1 + (blue - 1) * amount
  };
}

export function autoGradeCss(stats, style, intensity) {
  const grade = getAutoGrade(stats, style, intensity);
  const warmth = clamp((grade.red - grade.blue) * 0.22, -0.02, 0.02, 0);
  const hueShift = clamp((grade.blue - grade.red) * 95, -4, 4, 0);
  return `brightness(${(1 + grade.brightness).toFixed(3)}) saturate(${grade.saturation.toFixed(3)}) contrast(${grade.contrast.toFixed(3)}) sepia(${Math.max(0, warmth).toFixed(3)}) hue-rotate(${hueShift.toFixed(2)}deg)`;
}

export function autoGradeFfmpeg(stats, style, intensity) {
  const grade = getAutoGrade(stats, style, intensity);
  return `eq=brightness=${grade.brightness.toFixed(3)}:saturation=${grade.saturation.toFixed(3)}:contrast=${grade.contrast.toFixed(3)},colorbalance=rs=${(grade.red - 1).toFixed(3)}:bs=${(grade.blue - 1).toFixed(3)}`;
}
