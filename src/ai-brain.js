import { scoreDialogueEmotion } from "./dialogue-emotion.js";

// Multimodal decision layer for Friday: visual CLIP evidence is primary;
// time-aligned Whisper phrase evidence is reported separately and never relabels a clip.
const STYLES = ["romantic", "sad", "fight", "comedy"];
const clamp = (value, min = 0, max = 1) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : min;
};

function frameStyleScores(scene) {
  const predictions = Array.isArray(scene?.predictions) ? scene.predictions : [];
  const result = Object.fromEntries(STYLES.map((style) => [style, 0]));
  for (const style of STYLES) {
    const matches = predictions
      .filter((prediction) => prediction?.category === style)
      .map((prediction) => clamp(prediction.score));
    result[style] = matches.length
      ? matches.reduce((sum, value) => sum + value, 0) / matches.length
      : 0;
  }
  return result;
}

function visualEvidence(scenes, start, end) {
  const frames = (Array.isArray(scenes) ? scenes : [])
    .filter((scene) => Number.isFinite(Number(scene?.time)) &&
      Number(scene.time) >= start && Number(scene.time) <= end)
    .sort((a, b) => Number(a.time) - Number(b.time))
    // A retried decode can return the same timestamp. Count it only once.
    .filter((scene, index, sorted) => index === 0 ||
      Math.abs(Number(scene.time) - Number(sorted[index - 1].time)) > 0.05);
  const scores = Object.fromEntries(STYLES.map((style) => [style, 0]));
  const supportByStyle = Object.fromEntries(STYLES.map((style) => [style, 0]));
  if (!frames.length) {
    return { scores, supportByStyle, frames: 0, support: 0, longestRun: 0, lead: 0, strongestStyle: "uncertain", animeEvidence: { medium: "uncertain", animeScore: 0, liveActionScore: 0, margin: 0, frames: 0 } };
  }

  const perFrame = frames.map(frameStyleScores);
  const animeFrameEvidence = frames.map((frame) => frame.animeEvidence).filter(Boolean);
  const animeScore = animeFrameEvidence.length
    ? animeFrameEvidence.reduce((sum, item) => sum + clamp(item.animeScore), 0) / animeFrameEvidence.length : 0;
  const liveActionScore = animeFrameEvidence.length
    ? animeFrameEvidence.reduce((sum, item) => sum + clamp(item.liveActionScore), 0) / animeFrameEvidence.length : 0;
  const animeMargin = animeScore - liveActionScore;
  const animeEvidence = {
    medium: animeFrameEvidence.length >= 2 && Math.abs(animeMargin) >= 0.025
      ? (animeMargin > 0 ? "anime" : "live-action") : "uncertain",
    animeScore: Number(animeScore.toFixed(5)),
    liveActionScore: Number(liveActionScore.toFixed(5)),
    margin: Number(animeMargin.toFixed(5)),
    frames: animeFrameEvidence.length,
    evidenceType: "CLIP prompt similarity; not a dedicated anime detector"
  };
  const emotionTypes = ["tears", "anger", "pain", "joy"];
  const actionTypes = ["punch", "kick", "dodge", "block", "impact"];
  const actionScores = Object.fromEntries(actionTypes.map((action) => {
    const values = frames.map((frame) => {
      const match = (Array.isArray(frame.actionPredictions) ? frame.actionPredictions : [])
        .find((item) => item?.action === action);
      return clamp(match?.score);
    });
    return [action, values.length
      ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(5))
      : 0];
  }));
  const emotionScores = Object.fromEntries(emotionTypes.map((emotion) => {
    const values = frames.map((frame) => {
      const match = (Array.isArray(frame.emotionPredictions) ? frame.emotionPredictions : [])
        .find((item) => item?.emotion === emotion);
      return clamp(match?.score);
    });
    return [emotion, values.length
      ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(5))
      : 0];
  }));
  // Infer the normal sampling interval from successful timestamps. A missing
  // decode can leave a large time gap between neighboring array entries; those
  // entries must not be counted as one continuous visual run.
  const gaps = frames.slice(1).map((frame, index) =>
    Number(frame.time) - Number(frames[index].time)
  ).filter((gap) => Number.isFinite(gap) && gap > 0).sort((a, b) => a - b);
  const expectedSpacing = gaps.length
    ? gaps[Math.floor((gaps.length - 1) / 2)]
    : 0;

  const emotionSequence = frames.map((frame) => {
    const ranked = emotionTypes.map((emotion) => {
      const cue = (Array.isArray(frame.emotionPredictions) ? frame.emotionPredictions : [])
        .find((item) => item?.emotion === emotion);
      return { emotion, score: clamp(cue?.score) };
    }).sort((a, b) => b.score - a.score);
    const top = ranked[0];
    const second = ranked[1];
    return {
      time: Number(Number(frame.time).toFixed(3)),
      emotion: top && top.score >= 0.12 && top.score - (second?.score || 0) >= 0.02
        ? top.emotion : "uncertain",
      relativeScore: Number((top?.score || 0).toFixed(5)),
      sceneBoundary: frame.sceneChange === true
    };
  });
  const emotionRunCounts = Object.fromEntries(emotionTypes.map((emotion) => [emotion, 0]));
  let activeEmotion = null;
  let activeEmotionRun = 0;
  const finishEmotionRun = () => {
    if (activeEmotion && activeEmotionRun > emotionRunCounts[activeEmotion]) {
      emotionRunCounts[activeEmotion] = activeEmotionRun;
    }
  };
  for (let index = 0; index < emotionSequence.length; index++) {
    const item = emotionSequence[index];
    const previous = emotionSequence[index - 1];
    const gap = previous ? Number(item.time) - Number(previous.time) : 0;
    const adjacent = !previous || (expectedSpacing > 0 && gap <= expectedSpacing * 1.6);
    if (!adjacent || item.sceneBoundary || item.emotion === "uncertain" || item.emotion !== activeEmotion) {
      finishEmotionRun();
      activeEmotion = item.emotion === "uncertain" ? null : item.emotion;
      activeEmotionRun = item.emotion === "uncertain" ? 0 : 1;
    } else {
      activeEmotionRun++;
    }
  }
  finishEmotionRun();
  for (const style of STYLES) {
    const values = perFrame.map((item) => item[style]).sort((a, b) => b - a);
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    // Brief highlights count, but one isolated high score cannot dominate.
    const topCount = Math.max(1, Math.ceil(values.length * 0.3));
    const topMean = values.slice(0, topCount).reduce((sum, value) => sum + value, 0) / topCount;
    scores[style] = mean * 0.7 + topMean * 0.3;
  }

  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [bestStyle, bestScore] = ranked[0];
  const secondScore = ranked[1]?.[1] || 0;
  const lead = bestScore - secondScore;

  // Crucial: support must agree with the clip's winning style. Previously,
  // confident but alternating styles could incorrectly support one another.
  let currentRun = 0;
  let currentRunStyle = null;
  const longestRunByStyle = Object.fromEntries(STYLES.map((style) => [style, 0]));
  const rawSupportCounts = Object.fromEntries(STYLES.map((style) => [style, 0]));
  const supportCounts = Object.fromEntries(STYLES.map((style) => [style, 0]));
  const commitRun = () => {
    // Isolated alternating labels are not temporal support. Count only
    // runs with at least two adjacent, confident frames.
    if (currentRunStyle && currentRun >= (frames.length === 1 ? 1 : 2)) {
      supportCounts[currentRunStyle] += currentRun;
    }
    if (currentRunStyle && currentRun > longestRunByStyle[currentRunStyle]) {
      longestRunByStyle[currentRunStyle] = currentRun;
    }
  };
  for (let index = 0; index < perFrame.length; index++) {
    const values = perFrame[index];
    const gap = index ? Number(frames[index].time) - Number(frames[index - 1].time) : 0;
    const temporallyAdjacent = index === 0 ||
      (expectedSpacing > 0 && gap <= expectedSpacing * 1.6);
    // A hard visual cut ends the current scene even when timestamps are
    // adjacent. Evidence from two shots must not form one continuous run.
    const sceneBoundary = index > 0 && frames[index].sceneChange === true;
    if (!temporallyAdjacent || sceneBoundary) {
      commitRun();
      currentRun = 0;
      currentRunStyle = null;
    }
    const ordered = Object.entries(values).sort((a, b) => b[1] - a[1]);
    const winner = ordered[0]?.[0];
    const clearLead = ordered[0]?.[1] >= 0.14 &&
      ordered[0][1] - (ordered[1]?.[1] || 0) >= 0.025;
    if (clearLead && STYLES.includes(winner)) rawSupportCounts[winner]++;
    if (clearLead && STYLES.includes(winner)) {
      if (currentRunStyle === winner) currentRun++;
      else {
        commitRun();
        currentRunStyle = winner;
        currentRun = 1;
      }
    } else {
      commitRun();
      currentRun = 0;
      currentRunStyle = null;
    }
  }
  commitRun();
  const longestRun = longestRunByStyle[bestStyle] || 0;
  // Only temporally consistent runs count as style support. Isolated frames
  // remain visible in raw supportFrameCount but cannot establish a clip style.
  for (const style of STYLES) supportByStyle[style] = supportCounts[style] / frames.length;
  const support = supportByStyle[bestStyle];
  const supportFrameCount = rawSupportCounts[bestStyle];
  const consistentSupportFrameCount = supportCounts[bestStyle];
  const minimumSupportFrames = frames.length === 1 ? 1 : 2;
  const strongestStyle = bestScore >= 0.12 && lead >= 0.025 &&
    support >= 0.25 && consistentSupportFrameCount >= minimumSupportFrames &&
    (frames.length === 1 || longestRun >= 2)
      ? bestStyle : "uncertain";

  // A single CLIP frame is not enough to call a punch or kick. Build
  // conservative temporal candidates only from consecutive, nearby samples
  // that independently name the same action and contain local motion evidence.
  const temporalActionCandidates = [];
  for (const action of actionTypes) {
    let run = [];
    const flush = () => {
      if (run.length >= 2) {
        temporalActionCandidates.push({
          action,
          start: Number(Number(run[0].time).toFixed(3)),
          end: Number(Number(run[run.length - 1].time).toFixed(3)),
          samples: run.length,
          meanCueScore: Number((run.reduce((sum, item) => sum + item.score, 0) / run.length).toFixed(5)),
          meanFrameDifference: Number((run.reduce((sum, item) => sum + item.motion, 0) / run.length).toFixed(5))
        });
      }
      run = [];
    };
    for (let index = 0; index < frames.length; index++) {
      const frame = frames[index];
      const cue = (Array.isArray(frame.actionPredictions) ? frame.actionPredictions : [])
        .find((item) => item?.action === action);
      const score = clamp(cue?.score);
      const motion = Number(frame.frameDifference);
      const hasMotion = frame.motionEvidenceValid === true &&
        Number.isFinite(motion) && motion >= 0.025 &&
        frame.sceneChange !== true;
      const previous = frames[index - 1];
      const adjacent = index === 0 || (
        previous && Number(frame.time) > Number(previous.time) &&
        expectedSpacing > 0 &&
        Number(frame.time) - Number(previous.time) <= expectedSpacing * 1.6
      );
      if (score >= 0.18 && hasMotion && adjacent) {
        run.push({ time: Number(frame.time), score, motion });
      } else {
        flush();
        if (score >= 0.18 && hasMotion) run = [{ time: Number(frame.time), score, motion }];
      }
    }
    flush();
  }

  return {
    scores,
    animeEvidence,
    emotionScores,
    emotionSequence,
    longestEmotionRunByType: emotionRunCounts,
    actionScores,
    temporalActionCandidates,
    visualSequence: frames.map((frame, index) => {
      const scores = perFrame[index];
      const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
      const top = ranked[0];
      const second = ranked[1];
      const clear = top && top[1] >= 0.14 && top[1] - (second?.[1] || 0) >= 0.025;
      return {
        time: Number(Number(frame.time).toFixed(3)),
        category: clear ? top[0] : "uncertain",
        relativeScore: Number((top?.[1] || 0).toFixed(5)),
        sceneBoundary: frame.sceneChange === true
      };
    }),
    supportByStyle: Object.fromEntries(STYLES.map((style) => [
      style, Number(supportByStyle[style].toFixed(3))
    ])),
    frames: frames.length,
    support,
    longestRun,
    supportFrameCount,
    lead,
    sceneBoundaries: frames.filter((frame, index) => index > 0 &&
      frame.sceneChange === true).length,
    strongestStyle
  };
}

function mapDialogueToSource(dialogueChunks, clips, timeline) {
  if (!Array.isArray(dialogueChunks)) return [];
  if (timeline !== "montage" && timeline !== "montage-source") return dialogueChunks;
  const mapped = [];
  let offset = 0;
  for (let clipIndex = 0; clipIndex < clips.length; clipIndex++) {
    const clip = clips[clipIndex];
    // "montage" is already speed-adjusted output time. "montage-source"
    // is the native subtitle-audio file: Android concatenates source audio
    // at original speed, then the exporter applies playback speed later.
    const speed = timeline === "montage-source" ? 1 : Math.max(0.25, Number(clip?.speed) || 1);
    const montageDuration = Number(clip?.duration) / speed;
    const montageEnd = offset + montageDuration;
    for (const chunk of dialogueChunks) {
      const start = Number(chunk?.start), end = Number(chunk?.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
      const overlapStart = Math.max(offset, start);
      const overlapEnd = Math.min(montageEnd, end);
      if (overlapEnd <= overlapStart) continue;
      mapped.push({
        ...chunk,
        start: Number(clip.start) + (overlapStart - offset) * speed,
        end: Number(clip.start) + (overlapEnd - offset) * speed,
        sourceText: chunk.sourceText || chunk.text,
        clipIndex
      });
    }
    offset = montageEnd;
  }
  return mapped;
}

export function buildEmotionBrainReport({ scenes = [], clips = [], selectedStyle = "mixed", dialogueChunks = [], dialogueTimeline = "source" } = {}) {
  const sourceDialogue = mapDialogueToSource(dialogueChunks, clips, dialogueTimeline);
  const clipReports = clips.map((clip, index) => {
    const start = clamp(clip?.start, 0, Number.MAX_SAFE_INTEGER);
    const duration = clamp(clip?.duration, 0, Number.MAX_SAFE_INTEGER);
    const visual = visualEvidence(scenes, start, start + duration);
    const clipDialogue = sourceDialogue.filter((chunk) => Number.isFinite(Number(chunk?.start)) && Number.isFinite(Number(chunk?.end)) && Number(chunk.end) > start && Number(chunk.start) < start + duration);
    const dialogue = scoreDialogueEmotion(clipDialogue);
    const inferredStyle = visual.strongestStyle;
    const visualMismatch = STYLES.includes(selectedStyle) &&
      inferredStyle !== "uncertain" && inferredStyle !== selectedStyle;
    const dialogueMismatch = STYLES.includes(selectedStyle) &&
      dialogue.category !== "uncertain" && dialogue.category !== selectedStyle;
    // Dialogue is supporting evidence, not a replacement for visual proof.
    // A contradiction is surfaced per clip so one unrelated line cannot
    // silently relabel an entire montage.
    const mismatch = visualMismatch || dialogueMismatch;
    return {
      clipIndex: index,
      sourceStart: start,
      sourceEnd: start + duration,
      visualFrames: visual.frames,
      animeEvidence: visual.animeEvidence,
      visualScores: visual.scores,
      visibleEmotionScores: visual.emotionScores,
      visibleEmotionSequence: visual.emotionSequence,
      longestVisibleEmotionRun: visual.longestEmotionRunByType,
      visibleEmotionEvidence: "CLIP similarity cues and chronological sampled-frame runs; not calibrated emotion probabilities or a trained anime expression model",
      visibleCombatActionScores: visual.actionScores,
      visualSequence: visual.visualSequence,
      storyContextEvidence: "Chronological sampled visual labels only; no plot, character-goal or causal story reasoning",
      combatActionEvidence: "CLIP action cues plus adjacent-sample motion candidates; not a dedicated temporal action model and not proof of a punch or kick",
      temporalCombatActionCandidates: visual.temporalActionCandidates,
      visualSupport: Number(visual.support.toFixed(3)),
      visualSupportFrames: visual.supportFrameCount,
      visualEvidenceDensity: Number((visual.supportFrameCount / Math.max(1, visual.frames)).toFixed(3)),
      temporalConsistency: Number(visual.support.toFixed(3)),
      competingStyle: Object.entries(visual.scores)
        .filter(([style]) => style !== inferredStyle)
        .sort((a, b) => b[1] - a[1])[0]?.[0] || "uncertain",
      supportByStyle: visual.supportByStyle,
      longestConsistentRun: visual.longestRun,
      sceneBoundaries: visual.sceneBoundaries || 0,
      visualConfidence: inferredStyle === "uncertain" ? "low" :
        visual.support >= 0.65 && visual.lead >= 0.08 &&
        visual.longestRun >= 3 && visual.supportFrameCount / Math.max(1, visual.frames) >= 0.5
          ? "high" : "moderate",
      visualLead: Number(visual.lead.toFixed(5)),
      inferredStyle,
      dialogueStyle: dialogue.category,
      dialogueScores: dialogue.scores,
      dialogueEvidenceCount: dialogue.matchedPhrases,
      dialogueConfidence: dialogue.confidence,
      visualDialogueAgreement: inferredStyle !== "uncertain" && dialogue.category !== "uncertain"
        ? inferredStyle === dialogue.category : "insufficient-evidence",
      multimodalAgreement: inferredStyle !== "uncertain" && dialogue.category !== "uncertain"
        ? inferredStyle === dialogue.category : "insufficient-evidence",
      visualMismatch,
      dialogueMismatch,
      mismatch
    };
  });
  const dialogueEvidence = scoreDialogueEmotion(sourceDialogue);
  const dialogueUsed = sourceDialogue.length > 0;
  const counts = Object.fromEntries(STYLES.map((style) => [
    style, clipReports.filter((clip) => clip.inferredStyle === style).length
  ]));
  const visualMismatches = clipReports.filter((clip) => clip.visualMismatch).length;
  const dialogueMismatches = clipReports.filter((clip) => clip.dialogueMismatch).length;
  const mismatches = clipReports.filter((clip) => clip.mismatch).length;
  const uncertain = clipReports.filter((clip) => clip.inferredStyle === "uncertain").length;
  const dominant = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  const summary = !clipReports.length
    ? "Friday Visual AI Brain has no selected clips to evaluate."
    : `Friday Visual AI Brain reviewed ${clipReports.length} clips: ${dominant?.[1] ? dominant[0] + " is the most visually supported style" : "no single style has clear visual evidence"}; ${mismatches} style mismatches and ${uncertain} uncertain clips.`;
  return {
    model: "CLIP visual style and facial-cue similarity + time-aligned Whisper lexical dialogue evidence; not a trained anime emotion, action or story model",
    dialogueUsed,
    dialogueEvidence,
    dialogueNote: dialogueUsed ? dialogueEvidence.note : "No dialogue transcript supplied; visual classification is unchanged.",
    clipReports,
    counts,
    mismatches,
    visualMismatches,
    dialogueMismatches,
    uncertain,
    summary,
    warning: mismatches
      ? "Some clips do not visually match the selected style. Review the frames; visual similarity can still miss story context."
      : uncertain
        ? "Some clips have ambiguous or inconsistent visual evidence. Friday avoids pretending these are certain matches."
        : ""
  };
}
