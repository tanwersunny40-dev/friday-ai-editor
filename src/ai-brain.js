import { scoreDialogueEmotion } from "./dialogue-emotion.js";

const STYLES = ["romantic", "sad", "fight", "comedy"];
const clamp = (value, min, max, fallback = 0) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
};

function visualEvidence(scenes, start, end) {
  const frames = (Array.isArray(scenes) ? scenes : []).filter((scene) =>
    Number.isFinite(Number(scene?.time)) && Number(scene.time) >= start && Number(scene.time) <= end
  );
  const scores = Object.fromEntries(STYLES.map((style) => [style, 0]));
  let count = 0;
  for (const frame of frames) {
    const predictions = Array.isArray(frame.predictions) ? frame.predictions : [];
    for (const style of STYLES) {
      const item = predictions.find((prediction) => prediction.category === style);
      scores[style] += clamp(item?.score, 0, 1, 0);
    }
    count++;
  }
  if (count) for (const style of STYLES) scores[style] /= count;
  return { scores, frames: count };
}

function dialogueForClip(chunks, clipIndex, clipStart, clipDuration, timelineStart, dialogueTimeline) {
  const sourceTimeline = dialogueTimeline === "source";
  const windowStart = sourceTimeline ? clipStart : timelineStart;
  const windowEnd = windowStart + clipDuration;
  return (Array.isArray(chunks) ? chunks : []).filter((chunk) => {
    const start = Number(chunk?.start);
    const finish = Number(chunk?.end);
    return Number.isFinite(start) && Number.isFinite(finish) &&
      finish > windowStart && start < windowEnd;
  }).map((chunk) => ({
    ...chunk,
    text: chunk.sourceText || chunk.text,
    sourceText: chunk.sourceText || chunk.text,
    clipIndex,
    sourceStart: sourceTimeline ? Math.max(clipStart, Number(chunk.start))
      : clipStart + Math.max(0, Number(chunk.start) - timelineStart),
    sourceEnd: sourceTimeline ? Math.min(windowEnd, Number(chunk.end))
      : clipStart + Math.min(clipDuration, Number(chunk.end) - timelineStart)
  }));
}

function blendScores(visual, dialogue, dialogueWeight) {
  const scores = {};
  for (const style of STYLES) {
    const visualScore = clamp(visual?.[style], 0, 1, 0);
    const dialogueScore = clamp(dialogue?.scores?.[style], 0, 1, 0);
    scores[style] = visualScore * (1 - dialogueWeight) + dialogueScore * dialogueWeight;
  }
  return scores;
}

function chooseWinner(scores, minimum = 0.12, margin = 0.035) {
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const first = ranked[0];
  const second = ranked[1];
  if (!first || first[1] < minimum || first[1] - (second?.[1] || 0) < margin) return "uncertain";
  return first[0];
}

// Friday's decision layer combines visual frame evidence with dialogue
// evidence only when transcript timing exists. It never treats absent dialogue
// as negative evidence and never claims calibrated emotion probabilities.
export function buildEmotionBrainReport({ scenes = [], clips = [], dialogueChunks = [], selectedStyle = "mixed", dialogueTimeline = "montage" } = {}) {
  const hasTimedDialogue = Array.isArray(dialogueChunks) &&
    dialogueChunks.some((chunk) => Number.isFinite(Number(chunk?.start)) && Number.isFinite(Number(chunk?.end)));
  const dialogueWeight = hasTimedDialogue ? 0.38 : 0;
  const clipReports = [];
  let timelineStart = 0;
  for (let index = 0; index < clips.length; index++) {
    const clip = clips[index] || {};
    const start = clamp(clip.start, 0, Number.MAX_SAFE_INTEGER, 0);
    const duration = clamp(clip.duration, 0, Number.MAX_SAFE_INTEGER, 0);
    const visual = visualEvidence(scenes, start, start + duration);
    const chunks = dialogueForClip(dialogueChunks, index, start, duration, timelineStart, dialogueTimeline);
    const dialogue = scoreDialogueEmotion(chunks);
    const dialogueScores = Object.fromEntries(STYLES.map((style) => [
      style, dialogue.matchedPhrases ? dialogue.scores[style] / Math.max(2, dialogue.matchedPhrases) : 0
    ]));
    const combined = blendScores(visual.scores, dialogueScores, dialogueWeight);
    const inferredStyle = chooseWinner(combined, 0.12, 0.025);
    const mismatch = STYLES.includes(selectedStyle) && inferredStyle !== "uncertain" &&
      inferredStyle !== selectedStyle;
    clipReports.push({
      clipIndex: index,
      sourceStart: start,
      sourceEnd: start + duration,
      visualFrames: visual.frames,
      visualScores: visual.scores,
      dialogueCategory: dialogue.category,
      dialogueEvidence: dialogue.evidence,
      combinedScores: combined,
      inferredStyle,
      mismatch
    });
    timelineStart += duration;
  }
  const counts = Object.fromEntries(STYLES.map((style) => [style,
    clipReports.filter((clip) => clip.inferredStyle === style).length
  ]));
  const mismatches = clipReports.filter((clip) => clip.mismatch).length;
  const uncertain = clipReports.filter((clip) => clip.inferredStyle === "uncertain").length;
  const dominant = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  const summary = !clipReports.length
    ? "Friday AI Brain has no selected clips to evaluate."
    : `Friday AI Brain reviewed ${clipReports.length} clips: ${dominant?.[1] ? dominant[0] + " is the most supported style" : "no single style has clear evidence"}; ${mismatches} style mismatches and ${uncertain} uncertain clips.`;
  return {
    model: hasTimedDialogue ? "visual + timed Whisper dialogue evidence" : "visual-only evidence",
    dialogueUsed: hasTimedDialogue,
    clipReports,
    counts,
    mismatches,
    uncertain,
    summary,
    warning: mismatches
      ? "Some selected clips do not strongly match the chosen style. Review the AI Brain report; dialogue and visual cues can still miss context."
      : uncertain
        ? "Some clips have ambiguous emotion evidence. Friday avoids pretending these are certain matches."
        : ""
  };
}
