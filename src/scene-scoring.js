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
