// Visual-only decision layer for Friday. It aggregates CLIP frame evidence
// inside each selected source clip; dialogue/transcripts are intentionally ignored.
const STYLES = ["romantic", "sad", "fight", "comedy"];
const clamp = (value, min = 0, max = 1) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : min;
};

function frameStyleScores(scene) {
  const predictions = Array.isArray(scene?.predictions) ? scene.predictions : [];
  const result = Object.fromEntries(STYLES.map((style) => [style, 0]));
  for (const style of STYLES) {
    const item = predictions.find((prediction) => prediction?.category === style);
    result[style] = clamp(item?.score);
  }
  return result;
}

function visualEvidence(scenes, start, end) {
  const frames = (Array.isArray(scenes) ? scenes : [])
    .filter((scene) => Number.isFinite(Number(scene?.time)) &&
      Number(scene.time) >= start && Number(scene.time) <= end)
    .sort((a, b) => Number(a.time) - Number(b.time));
  const scores = Object.fromEntries(STYLES.map((style) => [style, 0]));
  if (!frames.length) return { scores, frames: 0, support: 0, lead: 0, strongestStyle: "uncertain" };

  for (const frame of frames) {
    const frameScores = frameStyleScores(frame);
    for (const style of STYLES) scores[style] += frameScores[style];
  }
  for (const style of STYLES) {
    const values = frames.map((frame) => frameStyleScores(frame)[style]).sort((a, b) => b - a);
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    // A small top-frame contribution preserves brief highlights without
    // letting one isolated classifier spike dominate the whole clip.
    const topCount = Math.max(1, Math.ceil(values.length * 0.3));
    const topMean = values.slice(0, topCount).reduce((sum, value) => sum + value, 0) / topCount;
    scores[style] = mean * 0.7 + topMean * 0.3;
  }
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const best = ranked[0];
  const second = ranked[1];
  const supportedFrames = frames.filter((frame) => {
    const values = frameStyleScores(frame);
    const ordered = Object.entries(values).sort((a, b) => b[1] - a[1]);
    return ordered[0][1] >= 0.14 && ordered[0][1] - ordered[1][1] >= 0.025;
  }).length;
  const support = supportedFrames / frames.length;
  const lead = best ? best[1] - (second?.[1] || 0) : 0;
  return {
    scores,
    frames: frames.length,
    support,
    lead,
    strongestStyle: best && best[1] >= 0.12 && lead >= 0.025 && support >= 0.25
      ? best[0] : "uncertain"
  };
}

export function buildEmotionBrainReport({ scenes = [], clips = [], selectedStyle = "mixed" } = {}) {
  const clipReports = clips.map((clip, index) => {
    const start = clamp(clip?.start, 0, Number.MAX_SAFE_INTEGER);
    const duration = clamp(clip?.duration, 0, Number.MAX_SAFE_INTEGER);
    const visual = visualEvidence(scenes, start, start + duration);
    const inferredStyle = visual.strongestStyle;
    const mismatch = STYLES.includes(selectedStyle) &&
      inferredStyle !== "uncertain" && inferredStyle !== selectedStyle;
    return {
      clipIndex: index,
      sourceStart: start,
      sourceEnd: start + duration,
      visualFrames: visual.frames,
      visualScores: visual.scores,
      visualSupport: Number(visual.support.toFixed(3)),
      visualLead: Number(visual.lead.toFixed(5)),
      inferredStyle,
      mismatch
    };
  });
  const counts = Object.fromEntries(STYLES.map((style) => [
    style, clipReports.filter((clip) => clip.inferredStyle === style).length
  ]));
  const mismatches = clipReports.filter((clip) => clip.mismatch).length;
  const uncertain = clipReports.filter((clip) => clip.inferredStyle === "uncertain").length;
  const dominant = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  const summary = !clipReports.length
    ? "Friday Visual AI Brain has no selected clips to evaluate."
    : `Friday Visual AI Brain reviewed ${clipReports.length} clips: ${dominant?.[1] ? dominant[0] + " is the most visually supported style" : "no single style has clear visual evidence"}; ${mismatches} style mismatches and ${uncertain} uncertain clips.`;
  return {
    model: "visual-only CLIP frame evidence",
    dialogueUsed: false,
    clipReports,
    counts,
    mismatches,
    uncertain,
    summary,
    warning: mismatches
      ? "Some clips do not visually match the selected style. Review the frames; visual similarity can still miss story context."
      : uncertain
        ? "Some clips have ambiguous visual evidence. Friday avoids pretending these are certain matches."
        : ""
  };
}
