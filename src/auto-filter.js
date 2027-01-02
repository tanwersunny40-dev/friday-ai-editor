// Shared automatic color grading for preview and export.
// Measurements are lightweight frame statistics, not a semantic image model.
const clamp = (value, min, max, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
};

export function getAutoGrade(stats = {}, style = "normal", intensity = 70) {
  // Frame measurements may be null when preview decoding is not ready or a
  // sampled frame could not be analyzed. Treat missing measurements as neutral.
  if (!stats || typeof stats !== "object" || Array.isArray(stats)) stats = {};
  const amount = clamp(intensity, 0, 100, 70) / 100;
  const brightness = clamp(stats.brightness, 0, 1, 0.5);
  const saturation = clamp(stats.saturation, 0, 1, 0.3);
  const contrast = clamp(stats.contrast, 0, 0.5, 0.18);
  const warmth = clamp(stats.warmth, -1, 1, 0);
  const shadowRatio = clamp(stats.shadowRatio, 0, 1, 0);
  const highlightRatio = clamp(stats.highlightRatio, 0, 1, 0);

  // Exposure adapts to the whole frame but is restrained when only a small
  // portion is dark/bright. Protect clipped highlights and lift crushed blacks.
  const underExposure = (0.46 - brightness) * 0.22;
  const overExposure = (brightness - 0.61) * 0.17;
  const shadowLift = Math.min(0.052, shadowRatio * 0.085) * (brightness < 0.52 ? 1 : 0.35);
  const highlightPull = Math.min(0.052, highlightRatio * 0.095);
  const exposureTarget = clamp(underExposure - overExposure + shadowLift - highlightPull, -0.085, 0.085, 0);

  // Keep contrast gentle for already-contrasty footage and avoid crushing
  // dark anime frames. Saturation correction is strongest only when needed.
  const contrastTarget = clamp(1.035 + (0.17 - contrast) * 0.22 - shadowRatio * 0.025 - highlightRatio * 0.035, 0.985, 1.095, 1);
  let saturationTarget = clamp(1.035 + (0.34 - saturation) * 0.28 - highlightRatio * 0.045, 0.90, 1.14, 1);

  // Subtle automatic white-balance correction; never aggressively recolor
  // intentional warm/cool lighting.
  const castCorrection = clamp(-warmth * 0.035, -0.028, 0.028, 0);
  let redTarget = 1 + castCorrection;
  let blueTarget = 1 - castCorrection;

  // Creative looks are deliberately secondary to correction and preserve
  // recognizable source colors across Romantic, Sad, Fight and Comedy.
  if (style === "sad") { saturationTarget *= 0.94; blueTarget += 0.009; }
  if (style === "romantic") { saturationTarget *= 1.025; redTarget += 0.012; }
  if (style === "comedy") saturationTarget *= 1.035;
  const contrastStyle = style === "fight" ? 1.035 : 1;
  const finalContrast = 1 + (contrastTarget * contrastStyle - 1) * amount;
  const finalSaturation = 1 + (clamp(saturationTarget, 0.92, 1.16, 1) - 1) * amount;
  return {
    brightness: exposureTarget * amount,
    contrast: finalContrast,
    saturation: finalSaturation,
    red: 1 + (redTarget - 1) * amount,
    blue: 1 + (blueTarget - 1) * amount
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
