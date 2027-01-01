export function chooseStyleClips(result, sourceTargetDuration, videoDuration, style) {
  // Callers convert the requested output duration into source-time once,
  // accounting for playback speed. Do not multiply here again.
  const safeVideoDuration = Number(videoDuration);
  if (!Number.isFinite(safeVideoDuration) || safeVideoDuration <= 0) {
    throw new Error("Video duration must be a positive finite number.");
  }
  const requestedDuration = Number(sourceTargetDuration);
  const boundedSourceTargetDuration = Number.isFinite(requestedDuration)
    ? Math.max(0, Math.min(safeVideoDuration, requestedDuration))
    : 0;
  const allowedCategories = ["romantic", "sad", "fight", "comedy", "other"];
  const allScenes = (Array.isArray(result?.scenes) ? result.scenes : [])
    .filter((scene) => scene && Number.isFinite(Number(scene.time)) &&
      Number(scene.time) >= 0 && Number(scene.time) <= safeVideoDuration &&
      allowedCategories.includes(scene.category) &&
      Number.isFinite(Number(scene.score)))
    .map((scene) => {
      const time = Number(scene.time);
      const rawStart = Number(scene.segmentStart);
      const rawEnd = Number(scene.segmentEnd);
      const segmentStart = Number.isFinite(rawStart)
        ? Math.max(0, Math.min(safeVideoDuration, rawStart)) : time;
      const segmentEnd = Number.isFinite(rawEnd)
        ? Math.max(segmentStart, Math.min(safeVideoDuration, rawEnd)) : time;
      const predictions = Array.isArray(scene.predictions)
        ? scene.predictions
            .filter((item) => item && allowedCategories.includes(item.category))
            .map((item) => ({ category: item.category, score: Number(item.score) }))
            .filter((item) => Number.isFinite(item.score) && item.score >= 0 && item.score <= 1)
        : [];
      return {
        ...scene,
        time,
        score: Math.max(0, Math.min(1, Number(scene.score))),
        segmentStart,
        segmentEnd,
        predictions
      };
    })
    .filter((scene) => scene.segmentEnd > scene.segmentStart)
    .sort((a, b) => a.time - b.time);
  if (boundedSourceTargetDuration <= 0) {
    throw new Error("Requested output duration must be greater than zero.");
  }
  if (!["mixed", "normal", ...allowedCategories.filter((category) => category !== "other")].includes(style)) {
    throw new Error("Unknown editing style. Choose romantic, sad, fight, comedy, mixed or normal.");
  }
  const categories = style === "mixed"
    ? ["romantic", "sad", "fight", "comedy"]
    : style === "normal"
      ? [...new Set(allScenes.map((scene) => scene.category).filter((category) => ["romantic", "sad", "fight", "comedy", "other"].includes(category)))]
      : [style];
  // Prefer the analyzer's final label, but retain a narrowly gated
  // prediction fallback for borderline frames. This prevents a style from
  // failing merely because its top score narrowly missed the global label
  // threshold, while still requiring that the requested style is the
  // strongest non-neutral visual match for that frame.
  const matchingByCategory = Object.fromEntries(
    categories.map((category) => [
      category,
      allScenes.filter((scene) => {
        if (scene.category === category) return true;
        const predictions = Array.isArray(scene.predictions) ? scene.predictions : [];
        const requested = predictions.find((item) => item.category === category);
        if (!requested || Number(requested.score) < 0.16) return false;
        const strongestStyle = predictions
          .filter((item) => ["romantic", "sad", "fight", "comedy"].includes(item.category))
          .sort((a, b) => Number(b.score) - Number(a.score))[0];
        // A style prediction is only a fallback when it clearly beats both
        // the other style labels and the neutral/other score. A near tie is
        // not enough evidence to turn an ordinary frame into a highlight.
        const neutralScore = Number(
          predictions.find((item) => item.category === "other")?.score || 0
        );
        return strongestStyle?.category === category &&
          Number(requested.score) >= neutralScore + 0.035 &&
          Number(requested.score) >= Number(scene.score || 0) + 0.025;
      }).map((scene) => scene.category === category ? scene : {
        ...scene,
        category,
        score: Number(scene.predictions.find((item) => item.category === category).score),
        recoveredFromPrediction: true
      })
    ])
  );
  const availableCategories = categories.filter((category) => matchingByCategory[category].length);
  if (!availableCategories.length) {
    const best = (result.ranking || []).slice(0, 3).map((item) => item.category).join(" / ");
    throw new Error(`No clear ${style === "mixed" ? "romantic, sad, fight or comedy" : style === "normal" ? "usable highlight" : style} moments were detected. Strongest styles: ${best || "unclear"}. Analyze again or choose another style.`);
  }

  const allMatching = availableCategories.flatMap((category) =>
    matchingByCategory[category].map((scene) => ({ ...scene, selectedCategory: category }))
  );
  if (!allMatching.length) {
    throw new Error("Friday could not find enough reliable scenes for the selected editing style. Try a shorter output duration or analyze another video.");
  }

  // Give each editing style its own shot rhythm instead of using long,
  // identical 6–16 second cuts for every genre. Fight edits need quicker
  // pacing; emotional/romantic edits need more time for a moment to land.
  const shotLengthFor = (category) => {
    const suggested = {
      fight: 3.8,
      comedy: 4.8,
      sad: 7.2,
      romantic: 7.8
    }[category] || 6;
    const footageBudget = boundedSourceTargetDuration / Math.max(4, allMatching.length);
    return Math.max(2.8, Math.min(suggested, footageBudget, 10));
  };

  const candidatesByCategory = Object.fromEntries(availableCategories.map((category) => [
    category,
    matchingByCategory[category].map((scene) => {
      const clipLength = shotLengthFor(category);
      const rawSegmentStart = Number.isFinite(scene.segmentStart) ? scene.segmentStart : Math.max(0, scene.time - clipLength / 2);
      const rawSegmentEnd = Number.isFinite(scene.segmentEnd) ? scene.segmentEnd : Math.min(safeVideoDuration, scene.time + clipLength / 2);
      // A sample represents one instant, not every second in a potentially
      // 45-second sparse sampling cell. Keep the selectable highlight tightly
      // centered on the observed frame rather than cutting unobserved footage.
      const sampleWindow = Math.min(8, Math.max(clipLength, 2.5));
      const segmentStart = Math.max(rawSegmentStart, scene.time - sampleWindow / 2, 0);
      const segmentEnd = Math.min(rawSegmentEnd, scene.time + sampleWindow / 2, safeVideoDuration);
      const available = Math.max(0, segmentEnd - segmentStart);
      const duration = Math.min(clipLength, available);
      return {
        category,
        visualStats: scene.beatVisualStats || scene.visualStats || null,
        start: Math.max(segmentStart, Math.min(Math.max(segmentStart, safeVideoDuration - duration), scene.time - duration / 2, segmentEnd - duration)),
        duration,
        // Score local category continuity, visual confidence and motion.
        // Strong shot boundaries are penalized so a chosen clip is less likely
        // to straddle a cut; fight clips still receive a modest motion bonus.
        score: (() => {
          const index = matchingByCategory[category].indexOf(scene);
          // Only count genuinely neighboring samples as continuity evidence.
          // The old videoDuration/24 window could span 75 seconds in a 30-minute
          // video and incorrectly reward unrelated scenes far apart in time.
          const sampleSpacing = safeVideoDuration / Math.max(1, Number(result?.framesAnalyzed) || allScenes.length);
          const continuityWindow = Math.max(1, sampleSpacing * 1.6);
          const nearby = matchingByCategory[category].filter((other) =>
            other !== scene && Math.abs(other.time - scene.time) <= continuityWindow
          ).length;
          const continuity = Math.min(0.12, nearby * 0.03) +
        Math.min(0.10, Math.max(0, Number(scene.sequenceSupport || 1) - 1) * 0.025);
          const motionWeight = category === "fight" ? 0.18 : 0.05;
          // Sparse-frame difference is motion evidence, not a reliable cut detector.
          // Do not penalize fast action as if it were an unsafe scene boundary.
          const promptSupport = Math.max(0, Math.min(6,
            Number(scene.promptSupport?.[category]) || 0));
          const bestPromptScore = Math.max(0, Math.min(1,
            Number(scene.bestPromptByCategory?.[category]) || 0));
          // Reward a category supported by more than one visual description.
          // A single high-scoring wording is weaker evidence than several
          // independent prompts agreeing on the same frame.
          const promptAgreement = Math.min(0.075, promptSupport * 0.0125) +
            Math.min(0.035, bestPromptScore * 0.035);
          // A large frame-to-frame change is a weak warning that a
          // candidate may straddle a cut. Penalize it lightly, but do not
          // punish fast fight footage where motion itself is expected.
          const boundaryPenalty = scene.sceneChange
            ? (category === "fight" ? 0.025 : 0.055)
            : 0;
          return Math.max(0, Math.min(1, scene.score || 0)) +
            continuity +
            promptAgreement +
            Math.min(0.06, Math.max(0, scene.frameDifference || 0) * motionWeight) -
            boundaryPenalty;
        })()
      };
    }).filter((candidate) => candidate.duration >= 2.5).sort((a, b) => b.score - a.score)
  ]));

  let outputNotice = "";
  const chosen = [];
  let total = 0;
  const selectedCounts = Object.fromEntries(categories.map((category) => [category, 0]));
  const cursor = Object.fromEntries(categories.map((category) => [category, 0]));
  // Mixed mode cycles through romantic, sad, fight and comedy candidates so one
  // high-scoring category cannot consume the entire requested duration.
  let madeProgress = true;
  while (total < boundedSourceTargetDuration && madeProgress) {
    madeProgress = false;
    for (const category of categories) {
      const candidates = candidatesByCategory[category] || [];
      let candidate = null;
      while (cursor[category] < candidates.length) {
        const next = candidates[cursor[category]++];
        const length = Math.min(next.duration, boundedSourceTargetDuration - total, safeVideoDuration - next.start);
        const end = next.start + length;
        const overlaps = chosen.some((clip) =>
          next.start < clip.start + clip.duration + 0.25 &&
          end > clip.start - 0.25
        );
        if (!overlaps && length >= 1.5) {
          candidate = { start: next.start, duration: length, category, visualStats: next.visualStats || null, score: next.score };
          break;
        }
      }
      if (!candidate) continue;
      chosen.push(candidate);
      selectedCounts[category]++;
      total += candidate.duration;
      madeProgress = true;
      if (total >= boundedSourceTargetDuration) break;
    }
  }

  if (!chosen.length || total < 5) {
    const label = style === "mixed" ? "mixed romantic/sad/fight/comedy" : style;
    throw new Error(`Friday found only about ${Math.floor(total)} seconds of usable ${label} footage. Try another video or a shorter duration.`);
  }
  const missing = categories.filter((category) => !selectedCounts[category]);
  if (style === "normal") {
    outputNotice = total < boundedSourceTargetDuration * 0.85
      ? `Only about ${Math.floor(total)} seconds of distinct highlight footage were found. Requested: ${Math.floor(boundedSourceTargetDuration)} seconds.`
      : "Normal video highlight mode uses a mix of detected scene types without restricting the edit to one emotion.";
  } else if (style === "mixed") {
    const found = categories.filter((category) => selectedCounts[category]).join(", ");
    outputNotice = missing.length
      ? `Mixed edit used: ${found}. No reliable ${missing.join(", ")} moments were detected, so Friday did not invent or add unrelated clips.`
      : `Mixed edit: ${selectedCounts.romantic} romantic + ${selectedCounts.sad} sad + ${selectedCounts.fight} fight + ${selectedCounts.comedy} comedy clips.`;
  } else {
    outputNotice = total < boundedSourceTargetDuration * 0.85
      ? `Only about ${Math.floor(total)} seconds of distinct ${style} footage were found. Friday will export a shorter video rather than add unrelated scenes. Requested: ${Math.floor(boundedSourceTargetDuration)} seconds.`
      : "";
  }
  return { clips: chosen.sort((a, b) => a.start - b.start), outputNotice };
}

