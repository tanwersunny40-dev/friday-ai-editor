function clamp(value, min, max) {
  return Math.max(min, Math.min(max, Number(value) || 0));
}

function requestedScore(scene, category) {
  const predictions = Array.isArray(scene?.predictions) ? scene.predictions : [];
  if (!predictions.length) {
    // Backward-compatible path for saved/test results that contain only the
    // primary label. Never let an invalid or missing score become evidence.
    return scene?.category === category ? clamp(scene.score, 0, 1) : 0;
  }
  const requested = predictions.find((item) => item?.category === category);
  if (!requested) return 0;
  const score = clamp(requested.score, 0, 1);
  const ranked = predictions
    .filter((item) => ["romantic", "sad", "fight", "comedy"].includes(item?.category))
    .sort((a, b) => clamp(b.score, 0, 1) - clamp(a.score, 0, 1));
  const neutral = clamp(predictions.find((item) => item?.category === "other")?.score, 0, 1);
  const secondStyleScore = clamp(ranked[1]?.score, 0, 1);
  const styleLead = score - secondStyleScore;
  // Predictions are the source of truth: the cached primary category may be
  // stale after temporal smoothing. Reject near-ties instead of selecting a
  // style from a negligible CLIP lead; retain a small tolerance against neutral.
  return ranked[0]?.category === category && styleLead >= 0.025 && score >= neutral - 0.015 ? score : 0;
}

function sceneBounds(scene, index, scenes, videoDuration) {
  const fallbackHalf = Math.max(1, videoDuration / Math.max(2, scenes.length) / 2);
  const rawStart = Number.isFinite(scene.segmentStart)
    ? scene.segmentStart
    : Math.max(0, scene.time - fallbackHalf);
  const rawEnd = Number.isFinite(scene.segmentEnd)
    ? scene.segmentEnd
    : Math.min(videoDuration, scene.time + fallbackHalf);
  // Clamp the start first, then clamp the end against that already-safe
  // start. An out-of-range raw start must not push the end beyond the source.
  const start = clamp(rawStart, 0, videoDuration);
  const end = Math.max(start, Math.min(videoDuration, Number(rawEnd) || 0));
  return [start, end];
}

function buildEvidenceRuns(scenes, category, videoDuration) {
  const ordered = scenes.slice().sort((a, b) => a.time - b.time);
  const runs = [];
  let active = null;
  const finish = () => {
    if (!active) return;
    active.score = active.scoreTotal / active.samples;
    active.end = clamp(active.end, active.start, videoDuration);
    runs.push(active);
    active = null;
  };

  ordered.forEach((scene, index) => {
    const score = requestedScore(scene, category);
    // A slightly lower floor retains useful but less obvious moments. The
    // neutral margin check above prevents arbitrary footage being relabelled.
    if (score < 0.105) { finish(); return; }
    const [start, end] = sceneBounds(scene, index, ordered, videoDuration);
    if (end - start < 0.15) { finish(); return; }
    // Compare against the end of the active evidence run, not the
    // immediately preceding sampled frame. The latter may be a neutral frame
    // and would make two separate emotional moments appear continuous.
    const gap = active ? Math.max(0, start - active.end) : 0;
    if (active && gap <= 0.35) {
      active.end = end;
      active.scoreTotal += score;
      active.samples++;
      active.samplesData.push(scene);
    } else {
      finish();
      active = { start, end, scoreTotal: score, samples: 1, samplesData: [scene] };
    }
  });
  finish();
  return runs;
}

export function getExpressionSupport(scene, category) {
  // ML Kit smile probabilities are a weak supporting cue for comedy only.
  // A smile alone never changes a scene's CLIP category or makes it eligible.
  if (category !== "comedy") return 0;
  const signals = scene?.expressionSignals;
  if (!signals?.available) return 0;
  const mean = Number(signals.meanSmileProbability);
  const smilingFaces = Number(signals.smilingFaceCount);
  if (!Number.isFinite(mean) || mean < 0 || mean > 1) return 0;
  const countBoost = Number.isFinite(smilingFaces) && smilingFaces > 0 ? 0.008 : 0;
  return Math.min(0.025, Math.max(0, mean - 0.55) * 0.055 + countBoost);
}

function scoreRun(run, category) {
  const motionSamples = run.samplesData.filter((item) => item.motionEvidenceValid === true);
  const motion = motionSamples.length
    ? motionSamples.reduce((sum, item) => sum + Number(item.frameDifference || 0), 0) / motionSamples.length
    : 0;
  const prompt = run.samplesData.reduce((sum, item) =>
    sum + Number(item.promptSupport?.[category] || 0), 0) / run.samples;
  const confidence = clamp(run.score, 0, 1);
  const expression = run.samplesData.reduce((sum, item) =>
    sum + getExpressionSupport(item, category), 0) / Math.max(1, run.samplesData.length);
  return confidence + Math.min(0.08, prompt * 0.012) +
    Math.min(0.04, motion * (category === "fight" ? 0.16 : 0.06)) + expression;
}

function faceFocusFor(scene) {
  const signals = scene?.faceSignals;
  if (!signals?.available || !Array.isArray(signals.faces) || !signals.faces.length ||
      !(signals.width > 0) || !(signals.height > 0)) return null;
  let weightTotal = 0, xTotal = 0, yTotal = 0;
  for (const face of signals.faces) {
    const x = Number(face.x), y = Number(face.y);
    const width = Number(face.width), height = Number(face.height);
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue;
    const weight = Math.sqrt(width * height);
    xTotal += (x + width / 2) / signals.width * weight;
    yTotal += (y + height / 2) / signals.height * weight;
    weightTotal += weight;
  }
  if (!weightTotal) return null;
  return {
    x: clamp(xTotal / weightTotal, 0.15, 0.85),
    y: clamp(yTotal / weightTotal, 0.15, 0.85),
    faceCount: signals.faces.length
  };
}

function makeCandidates(runs, category, targetDuration) {
  const rhythm = { fight: 3.8, comedy: 4.8, sad: 7.2, romantic: 7.8 }[category] || 6;
  const budget = Math.max(2.5, Math.min(rhythm, targetDuration / 5 || rhythm));
  const candidates = [];
  for (const run of runs) {
    const length = run.end - run.start;
    if (length < 1.35) continue;
    // Split long continuous scenes into several usable moments. This makes it
    // possible to use multiple distinct portions of one scene without
    // repeatedly exporting the exact same frames.
    const shot = Math.min(budget, Math.max(1.5, length));
    const stride = shot + 0.25;
    if (length <= shot * 1.12) {
      const center = run.start + length / 2;
      const nearest = run.samplesData.reduce((best, item) =>
        Math.abs(item.time - center) < Math.abs(best.time - center) ? item : best, run.samplesData[0]);
      candidates.push({
        start: run.start, duration: length, category,
        score: scoreRun(run, category),
        visualStats: nearest?.beatVisualStats || nearest?.visualStats || null,
        faceFocus: faceFocusFor(nearest),
        sourceRun: run
      });
      continue;
    }
    for (let start = run.start; start + 1.35 <= run.end; start += stride) {
      const duration = Math.min(shot, run.end - start);
      if (duration < 1.35) continue;
      const center = start + duration / 2;
      const nearest = run.samplesData.reduce((best, item) =>
        Math.abs(item.time - center) < Math.abs(best.time - center) ? item : best, run.samplesData[0]);
      // Score each extracted portion from its own nearby evidence, not only
      // the average of the entire long scene. Otherwise a weak portion can
      // inherit the score of a much stronger moment elsewhere in the run.
      const localSamples = run.samplesData.filter((item) =>
        Number(item.time) >= start - 0.5 && Number(item.time) <= start + duration + 0.5
      );
      const localRun = localSamples.length
        ? {
            ...run,
            score: localSamples.reduce((sum, item) => sum + requestedScore(item, category), 0) / localSamples.length,
            samples: localSamples.length,
            samplesData: localSamples
          }
        : run;
      candidates.push({
        start, duration, category,
        score: scoreRun(localRun, category) + Math.min(0.035, Number(nearest.score || 0) * 0.035),
        visualStats: nearest.beatVisualStats || nearest.visualStats || null,
        faceFocus: faceFocusFor(nearest),
        sourceRun: run
      });
    }
  }
  return candidates;
}

function interleaveBySourceRun(candidates) {
  // A strong, long scene must not monopolize the montage when other
  // independently detected moments of the requested style are available.
  const groups = new Map();
  for (const candidate of candidates) {
    const key = candidate.sourceRun;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(candidate);
  }
  const rankedGroups = [...groups.values()]
    .map((items) => items.sort((a, b) => b.score - a.score))
    .sort((a, b) => b[0].score - a[0].score);
  const pool = [];
  const max = Math.max(0, ...rankedGroups.map((items) => items.length));
  for (let rank = 0; rank < max; rank++) {
    for (const items of rankedGroups) {
      if (items[rank]) pool.push(items[rank]);
    }
  }
  return pool;
}

export function chooseStyleClips(result, sourceTargetDuration, videoDuration, style) {
  const safeVideoDuration = Number(videoDuration);
  const requestedDuration = Number(sourceTargetDuration);
  if (!Number.isFinite(safeVideoDuration) || safeVideoDuration <= 0) {
    throw new Error("Video duration must be a positive finite number before selecting clips.");
  }
  if (!Number.isFinite(requestedDuration) || requestedDuration <= 0) {
    throw new Error("Requested output duration must be a positive finite number.");
  }
  if (!["romantic", "sad", "fight", "comedy", "mixed"].includes(style)) {
    throw new Error("Choose a supported Friday editing style before selecting clips.");
  }
  videoDuration = safeVideoDuration;
  const target = clamp(requestedDuration, 0, videoDuration);
  const categories = style === "mixed"
    ? ["romantic", "sad", "fight", "comedy"]
    : [style];
  const scenes = [...(result.scenes || [])].sort((a, b) => a.time - b.time);
  const candidatesByCategory = {};
  for (const category of categories) {
    const runs = buildEvidenceRuns(scenes, category, videoDuration);
    candidatesByCategory[category] = interleaveBySourceRun(
      makeCandidates(runs, category, target)
    );
  }
  const available = categories.filter((category) => candidatesByCategory[category].length);
  if (!available.length) {
    const best = (result.ranking || []).slice(0, 3).map((item) => item.category).join(" / ");
    throw new Error(`No clear ${style === "mixed" ? "romantic, sad, fight or comedy" : style} moments were detected. Strongest styles: ${best || "unclear"}. Analyze again or choose another video.`);
  }

  // Choose high-quality moments first, but spread picks across source time and
  // across separate runs. A second portion from the same scene is allowed only
  // when it does not overlap an already selected portion.
  let pool;
  if (style === "mixed") {
    // A global score sort can fill the whole montage with only the strongest
    // category, even when other requested styles have clear usable moments.
    // Interleave category rankings so each available emotion gets a fair
    // opportunity before a second clip from any one category is selected.
    pool = [];
    const maxCandidates = Math.max(...available.map((category) => candidatesByCategory[category].length));
    for (let rank = 0; rank < maxCandidates; rank++) {
      const round = available
        .map((category) => candidatesByCategory[category][rank])
        .filter(Boolean)
        .sort((a, b) => b.score - a.score);
      pool.push(...round);
    }
  } else {
    pool = candidatesByCategory[style].slice();
  }
  const selected = [];
  const counts = Object.fromEntries(categories.map((category) => [category, 0]));
  let total = 0;
  const maxPasses = 3;
  for (let pass = 0; pass < maxPasses && total < target - 0.05; pass++) {
    for (const candidate of pool) {
      if (total >= target - 0.05) break;
      if (pass > 0 && selected.some((clip) => clip.sourceRun === candidate.sourceRun &&
          Math.abs((clip.start + clip.duration / 2) - (candidate.start + candidate.duration / 2)) < 1.0)) continue;
      const remaining = target - total;
      const duration = Math.min(candidate.duration, remaining, videoDuration - candidate.start);
      if (duration < 1.25) continue;
      const end = candidate.start + duration;
      const overlap = selected.some((clip) =>
        candidate.start < clip.start + clip.duration + 0.18 &&
        end > clip.start - 0.18
      );
      if (overlap) continue;
      selected.push({
        start: candidate.start, duration, category: candidate.category,
        visualStats: candidate.visualStats, faceFocus: candidate.faceFocus, score: candidate.score
      });
      counts[candidate.category]++;
      total += duration;
    }
  }

  if (!selected.length || total < 4) {
    throw new Error(`Friday found only about ${Math.floor(total)} seconds of usable ${style} footage. Try another video or a shorter output duration.`);
  }

  // Keep story chronology rather than arranging clips only by classifier score.
  // Category transitions remain in source order so an emotional change or
  // action escalation is not accidentally reversed during the montage.
  selected.sort((a, b) => a.start - b.start);
  const missing = categories.filter((category) => !counts[category]);
  const shortfall = Math.max(0, target - total);
  let outputNotice = "";
  if (shortfall > 0.75) {
    outputNotice = `Friday found ${Math.floor(total)} seconds of distinct ${style} footage, not enough to safely fill the requested ${Math.floor(target)} seconds. It used multiple non-overlapping moments where available; it did not duplicate footage or insert unrelated scenes.`;
  } else if (style === "mixed" && missing.length) {
    outputNotice = `Mixed edit used ${available.join(", ")}. No reliable ${missing.join(", ")} moments were detected.`;
  }
  return { clips: selected, outputNotice, selectedDuration: total, requestedDuration: target };
}
