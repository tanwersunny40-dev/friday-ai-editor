// CLIP softmax scores are assigned across all text prompts. Average each
// category per prompt, then scale to a common six-prompt reference so a
// category with more descriptions does not win merely because it has more labels.
export function normalizeCategoryScores(categoryScores, promptCounts, referenceCount = 6) {
  const normalized = new Map();
  for (const [category, score] of categoryScores) {
    const count = Number(promptCounts.get(category) || 0);
    normalized.set(category, count > 0
      ? (Number(score) || 0) / count * referenceCount
      : 0);
  }
  return normalized;
}
