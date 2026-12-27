export function estimateFrameMotion(previous, current, timeGapSeconds) {
  if (!Array.isArray(previous) || !Array.isArray(current) ||
      previous.length === 0 || previous.length !== current.length ||
      !Number.isFinite(timeGapSeconds) || timeGapSeconds <= 0 ||
      timeGapSeconds > 2.5) {
    return { score: 0, level: "unknown", comparable: false };
  }
  let total = 0;
  for (let index = 0; index < current.length; index++) {
    const before = Number(previous[index]);
    const after = Number(current[index]);
    if (!Number.isFinite(before) || !Number.isFinite(after)) continue;
    total += Math.abs(after - before);
  }
  const score = Math.max(0, Math.min(1, total / (current.length * 255)));
  return {
    score: Number(score.toFixed(4)),
    level: score >= 0.14 ? "high" : score >= 0.055 ? "moderate" : "low",
    comparable: true
  };
}
