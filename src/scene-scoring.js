// CLIP softmax scores are assigned across all text prompts. Average each
// category per prompt, then scale to a common six-prompt reference so a
// category with more descriptions does not win merely because it has more labels.
export function normalizeCategoryScores(categoryScores, promptCounts, referenceCount = 6) {
  const normalized = new Map();
  const safeReference = Number.isFinite(Number(referenceCount)) && Number(referenceCount) > 0
    ? Number(referenceCount) : 6;
  for (const [category, score] of categoryScores) {
    const count = Number(promptCounts.get(category) || 0);
    const numericScore = Number(score);
    normalized.set(category, count > 0 && Number.isFinite(numericScore)
      ? (numericScore / count) * safeReference
      : 0);
  }
  return normalized;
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
