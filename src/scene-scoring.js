// Average prompt scores per category, then renormalize the category means.
// This keeps category confidence bounded and comparable across prompt counts.
export function normalizeCategoryScores(categoryScores, promptCounts) {
  const means = new Map();
  let total = 0;
  for (const [category, score] of categoryScores) {
    const count = Number(promptCounts.get(category) || 0);
    const value = Number(score);
    const mean = count > 0 && Number.isFinite(value) && value >= 0 ? value / count : 0;
    means.set(category, mean);
    total += mean;
  }
  return new Map([...means].map(([category, mean]) => [category, total > 0 ? mean / total : 0]));
}

// Keep the frame budget in one pure helper so Android memory-tier behavior is
// testable without loading a video decoder or the large CLIP model.
export function getAnalysisFrameBudget(videoDuration, reportedMemory, isAndroid) {
  const duration = Number(videoDuration);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error("Video duration must be a positive finite number.");
  }
  const memory = Number.isFinite(Number(reportedMemory)) && Number(reportedMemory) > 0
    ? Number(reportedMemory) : 4;
  const frameLimit = isAndroid
    ? (memory <= 2 ? 8 : 40)
    : (memory <= 2 ? 10 : memory <= 4 ? 20 : 28);
  const targetInterval = isAndroid
    ? (memory <= 2 ? 180 : memory <= 4 ? 45 : 40)
    : (memory <= 2 ? 180 : memory <= 4 ? 50 : 40);
  const frameCount = Math.min(frameLimit, Math.max(8, Math.ceil(duration / targetInterval)));
  return { frameLimit, targetInterval, frameCount, memory };
}

/**
 * Turn normalized category scores into a conservative style decision.
 * Ambiguous frames stay neutral instead of being forced into a genre.
 */
export function classifyCategoryScores(scores, options = {}) {
  const minimumScore = typeof options.minimumScore === "number" && Number.isFinite(options.minimumScore)
    ? Math.max(0, Math.min(1, options.minimumScore)) : 0.14;
  const minimumLead = typeof options.minimumLead === "number" && Number.isFinite(options.minimumLead)
    ? Math.max(0, Math.min(1, options.minimumLead)) : 0.015;
  const entries = [...scores.entries()].map(([category, value]) => [
    category,
    Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : 0
  ]);
  const neutral = entries.find(([category]) => category === "other")?.[1] || 0;
  const styles = entries.filter(([category]) => category !== "other").sort((a, b) => b[1] - a[1]);
  const best = styles[0];
  if (!best || best[1] < minimumScore || best[1] <= neutral + minimumLead) {
    return { category: "other", score: neutral, confidence: best?.[1] || 0, margin: (best?.[1] || 0) - neutral };
  }
  return { category: best[0], score: best[1], confidence: best[1], margin: best[1] - neutral };
}
