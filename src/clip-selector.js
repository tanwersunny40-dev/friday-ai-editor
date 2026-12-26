export function chooseStyleClips(result, targetDuration, videoDuration, style) {
  if (!Number.isFinite(targetDuration) || targetDuration <= 0 ||
      !Number.isFinite(videoDuration) || videoDuration <= 0) {
    throw new Error("The requested edit duration or source video duration is invalid.");
  }
  const allScenes = (Array.isArray(result?.scenes) ? result.scenes : [])
    .filter((scene) => scene && Number.isFinite(Number(scene.time)) &&
      Number(scene.time) >= 0 && Number(scene.time) <= videoDuration)
    .map((scene) => ({ ...scene, time: Number(scene.time) }))
    .sort((a, b) => a.time - b.time);
  // A verified candidate must receive the selected label on at least 40%
  // of nearby frames. Unverified source samples remain eligible; explicit
  // user corrections always take priority over the model's verification.
  const matching = allScenes.filter((scene) =>
    scene.category === style &&
    (scene.manualOverride || scene.learnedOverride || !Number.isFinite(Number(scene.validationSupport)) ||
      Number(scene.validationSupport) >= 0.4)
  );
  if (!matching.length) {
    const best = (result?.ranking || []).slice(0, 2).map((item) => item.category).join(" / ");
    throw new Error(`No clear ${style} moments were detected. The visual scan's strongest styles were ${best || "unclear"}. Analyze again or choose a shorter duration.`);
  }
  const intervals = allScenes.slice(1).map((scene, index) => scene.time - allScenes[index].time)
    .filter((gap) => Number.isFinite(gap) && gap > 0);
  const sampleGap = intervals.length ? intervals.slice().sort((a, b) => a - b)[Math.floor(intervals.length / 2)] : 8;
  const pace = {
    romantic: { min: 4.5, max: 9 },
    sad: { min: 5, max: 10 },
    fight: { min: 2.8, max: 5.5 },
    comedy: { min: 3.2, max: 6.5 }
  }[style] || { min: 4, max: 8 };
  const baseLength = Math.min(pace.max, Math.max(pace.min,
    targetDuration / Math.max(5, matching.length)));
  const candidates = matching.map((scene) => {
    const index = allScenes.indexOf(scene);
    const previous = allScenes[index - 1];
    const next = allScenes[index + 1];
    const supportWindow = Math.min(4, sampleGap * 1.5);
    const supported = (previous?.category === style && scene.time - previous.time <= supportWindow) ||
      (next?.category === style && next.time - scene.time <= supportWindow);
    const clipLength = supported ? Math.min(baseLength, 12) : Math.min(baseLength, 5.5);
    const confidence = scene.manualOverride ? 1 : scene.learnedOverride ? Math.max(0.82, Number(scene.score) || 0) : Math.max(0, Math.min(1, Number(scene.score) || 0));
    const motionScore = Math.max(0, Math.min(1, Number(scene.motionScore) || 0));
    // Motion is only a visual-change cue. It helps rank energetic fight clips,
    // but never converts an unrelated scene into a fight candidate.
    const motionBonus = style === "fight"
      ? Math.min(0.12, motionScore * 0.18)
      : style === "comedy"
        ? Math.min(0.045, motionScore * 0.06)
        : style === "sad"
          ? Math.max(0, 0.025 - motionScore * 0.035)
          : Math.min(0.035, motionScore * 0.05);
    const validationBonus = Math.min(0.04, Math.max(0, Number(scene.validationSupport) || 0) * 0.04);
    const length = Math.min(clipLength, videoDuration);
    const start = Math.max(0, Math.min(Math.max(0, videoDuration - length), scene.time - length / 2));
    return { start, duration: length, score: confidence + motionBonus + validationBonus + (supported ? 0.04 : 0) };
  }).sort((a, b) => b.score - a.score);
  const chosen = [];
  let total = 0;
  for (const item of candidates) {
    if (total >= targetDuration) break;
    const length = Math.min(item.duration, targetDuration - total, videoDuration - item.start);
    const end = item.start + length;
    const overlaps = chosen.some((clip) =>
      item.start < clip.start + clip.duration + 0.5 && end > clip.start - 0.5);
    if (overlaps || length < 1.5) continue;
    chosen.push({ start: item.start, duration: length });
    total += length;
  }
  if (!chosen.length) throw new Error("The AI could not find enough usable moments for this style.");
  if (total < 5) throw new Error(`Friday found only about ${Math.floor(total)} seconds of usable ${style} footage. There is not enough material for a reliable montage. Try another style or video.`);
  const notice = total < targetDuration * 0.85
    ? `Only about ${Math.floor(total)} seconds of distinct ${style} footage were found. Friday will export a shorter video rather than add unrelated scenes. Requested: ${Math.floor(targetDuration)} seconds.`
    : "";
  return { clips: chosen.sort((a, b) => a.start - b.start), notice };
}

/**
 * Align clip starts to nearby music accents without changing their duration,
 * order, or the non-overlap guarantees of the scene selector.
 */
export function snapClipsToBeats(clips, beats, videoDuration, tolerance = 0.45) {
  if (!Array.isArray(clips) || !Array.isArray(beats) ||
      !Number.isFinite(videoDuration) || videoDuration <= 0) return clips || [];
  const ordered = clips.map((clip) => ({...clip}))
    .sort((a, b) => a.start - b.start);
  return ordered.map((clip, index) => {
    if (!Number.isFinite(clip.start) || !Number.isFinite(clip.duration) ||
        clip.duration <= 0) return clip;
    const lower = index === 0 ? 0 :
      ordered[index - 1].start + ordered[index - 1].duration + 0.5;
    const upper = Math.min(videoDuration - clip.duration,
      index === ordered.length - 1 ? videoDuration - clip.duration :
        ordered[index + 1].start - clip.duration - 0.5);
    if (upper < lower) return clip;
    const nearest = beats.filter((beat) => Number.isFinite(beat) &&
      Math.abs(beat - clip.start) <= tolerance && beat >= lower && beat <= upper)
      .sort((a, b) => Math.abs(a - clip.start) - Math.abs(b - clip.start))[0];
    return nearest === undefined ? clip : {...clip, start: nearest};
  });
}
