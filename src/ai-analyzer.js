import { pipeline, env } from "@huggingface/transformers";
import { estimateFrameMotion } from "./motion.js";

// Cache downloaded model files for later runs.
env.allowLocalModels = false;
env.useBrowserCache = true;

// Multiple visual descriptions per style reduce dependence on one wording.
// This is still image classification, not full story or motion understanding.
const LABELS = [
  { key: "romantic", text: "anime romance scene with two characters showing love, affection or a tender intimate moment" },
  { key: "romantic", text: "anime couple sharing a shy smile, blushing, holding hands or a warm emotional connection" },
  { key: "romantic", text: "beautiful anime romantic moment with a couple embracing, confessing love or looking at each other affectionately" },
  { key: "romantic", text: "anime love scene with two characters blushing, holding hands, hugging or sharing a gentle kiss" },
  { key: "romantic", text: "anime couple having an intimate emotional moment, caring for each other or expressing affection through body language" },
  { key: "sad", text: "sad emotional anime moment with tears, crying, grief, heartbreak or visible loneliness" },
  { key: "sad", text: "anime character looking devastated, isolated, grieving or saying goodbye in a tragic scene" },
  { key: "sad", text: "heartbreaking anime scene showing loss, despair, emotional pain or a character crying" },
  { key: "sad", text: "anime close-up of a character with tears, trembling expression, downcast eyes or visible emotional distress" },
  { key: "sad", text: "melancholy anime scene with a lonely character, separation, farewell or mourning" },
  { key: "fight", text: "anime battle with characters punching, kicking, clashing, attacking or defending" },
  { key: "fight", text: "high energy anime combat scene with weapons, superpowers, explosions or action movement" },
  { key: "fight", text: "dynamic anime fight scene showing a physical clash, combat stance, impact or characters dodging attacks" },
  { key: "fight", text: "anime action shot with two opponents fighting, a character striking, blocking or dodging an attack" },
  { key: "fight", text: "anime battle scene with powerful attack effects, impact frames, combat movement or a dangerous confrontation" },
  { key: "comedy", text: "funny anime moment with exaggerated facial expressions, slapstick, surprise or humorous reaction" },
  { key: "comedy", text: "anime comedy scene with a silly mistake, awkward situation, playful teasing or funny expression" },
  { key: "comedy", text: "humorous anime scene with a character making a ridiculous face, reacting in shock or behaving playfully" },
  { key: "comedy", text: "anime gag scene with comic embarrassment, exaggerated reaction, chibi expression or physical slapstick" },
  { key: "comedy", text: "playful anime interaction with teasing, comedic misunderstanding, silly behavior or an unexpected funny reaction" },
  { key: "other", text: "ordinary anime dialogue, travel, establishing shot or quiet scene without a strong emotional event" },
  { key: "other", text: "anime character standing, walking or talking in a neutral scene without romance, sadness, comedy or combat" },
  { key: "other", text: "calm anime landscape, background scenery or everyday moment with no clear emotional or action event" }
];

const VALIDATION_LABELS = [
  { key: "romantic", text: "anime couple showing affection, tenderness, blushing or holding hands" },
  { key: "romantic", text: "anime romantic confession, embrace, caring gesture or loving eye contact" },
  { key: "sad", text: "anime character crying, grieving, heartbroken or visibly distressed" },
  { key: "sad", text: "anime farewell, loneliness, loss or quiet emotional despair" },
  { key: "fight", text: "anime characters physically fighting, striking, blocking or dodging attacks" },
  { key: "fight", text: "anime battle with combat movement, weapons, impact or powerful attacks" },
  { key: "comedy", text: "anime funny reaction, exaggerated expression, slapstick or comic surprise" },
  { key: "comedy", text: "anime playful teasing, silly behavior, awkward humor or comic embarrassment" },
  { key: "other", text: "neutral anime dialogue, ordinary movement or scenery without a strong event" },
  { key: "other", text: "calm anime establishing shot or everyday scene without a clear emotional event" }
];

let classifierPromise;

function getClassifier(onProgress) {
  if (!classifierPromise) {
    onProgress?.({ stage: "model", status: "initializing", message: "Starting Friday visual AI model..." });
    classifierPromise = pipeline(
      "zero-shot-image-classification",
      "Xenova/clip-vit-base-patch32",
      {
        progress_callback: (event) => {
          // Transformers.js reports separate file download events. Forward all
          // useful fields so Android users can see whether the model is moving.
          if (event && typeof event === "object") {
            onProgress?.({
              ...event,
              stage: "model",
              status: event.status || "loading"
            });
          }
        }
      }
    ).then((classifier) => {
      onProgress?.({ stage: "model", status: "ready", progress: 100, message: "Visual AI model is ready." });
      return classifier;
    }).catch((error) => {
      classifierPromise = null;
      const detail = error?.message || String(error);
      throw new Error(
        "Friday could not download or initialize its visual AI model. Check internet access, free storage and try again. Details: " + detail
      );
    });
  }
  return classifierPromise;
}

function mediaError(video) {
  const code = video.error?.code;
  const reason = code === 1 ? "loading aborted" :
    code === 2 ? "network error" :
    code === 3 ? "video decoding failed (unsupported codec may be used)" :
    code === 4 ? "video format or codec is unsupported" : "unknown media error";
  return `Could not decode video frame: ${reason}. Try an MP4 video encoded with H.264.`;
}

function waitForEvent(video, eventName, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    if (eventName === "loadeddata" && video.readyState >= 2) {
      resolve();
      return;
    }
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener(eventName, done);
      video.removeEventListener("error", fail);
    };
    const done = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error(mediaError(video))); };
    video.addEventListener(eventName, done, { once: true });
    video.addEventListener("error", fail, { once: true });
    timer = setTimeout(() => {
      cleanup();
      reject(new Error(mediaError(video) + " Browser did not provide a decoded frame in time."));
    }, timeoutMs);
  });
}

async function waitForPresentedFrame(video) {
  // A paused video may not deliver requestVideoFrameCallback consistently
  // on Android Chrome. seeked + readyState are the reliable baseline.
  await new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    await waitForEvent(video, "loadeddata", 12000);
  }
}

async function seek(video, time) {
  const distance = Math.abs(video.currentTime - time);
  if (distance >= 0.08 || video.readyState < 2) {
    const finished = waitForEvent(video, "seeked", 20000);
    try {
      video.currentTime = time;
    } catch (error) {
      throw new Error("Video seek failed: " + (error?.message || error));
    }
    await finished;
  }
  if (video.readyState < 2) await waitForEvent(video, "loadeddata", 20000);
  await waitForPresentedFrame(video);
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    throw new Error(mediaError(video) + " (frame unavailable after seeking to " + time.toFixed(1) + "s)");
  }
}

async function captureFrame(video, time) {
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (attempt) {
        // Re-seek a little away and back to refresh a stalled Android decoder.
        const nudge = Math.max(0.05, Math.min(video.duration - 0.2, time + 0.12));
        const nudged = waitForEvent(video, "seeked", 12000);
        video.currentTime = nudge;
        await nudged;
      }
      await seek(video, time);
      if (!video.videoWidth || !video.videoHeight || video.readyState < 2) {
        throw new Error(mediaError(video));
      }
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError) throw new Error("Frame decode failed after retry: " + lastError.message);

  // seeked + readyState already confirm a decoded frame; avoid extra mobile wait.

  const canvas = document.createElement("canvas");
  const maxWidth = 320;
  const scale = Math.min(1, maxWidth / video.videoWidth);
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser could not create a canvas for video analysis.");

  try {
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = canvas.toDataURL("image/jpeg", 0.82);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    // Downsample luminance for lightweight frame-difference analysis on phones.
    const sample = [];
    const step = Math.max(4, Math.floor((canvas.width * canvas.height) / 256));
    for (let pixel = 0; pixel < canvas.width * canvas.height; pixel += step) {
      const offset = pixel * 4;
      sample.push(Math.round(
        0.2126 * pixels[offset] +
        0.7152 * pixels[offset + 1] +
        0.0722 * pixels[offset + 2]
      ));
    }
    return { image, sample };
  } catch (error) {
    throw new Error("Could not capture decoded video frame: " + (error?.message || error));
  }
}

async function captureNativeFrame(base64) {
  if (typeof base64 !== "string" || base64.length < 100) {
    throw new Error("Android returned an empty or invalid frame. Re-select the source video and analyze again.");
  }
  const image = new Image();
  image.src = "data:image/jpeg;base64," + base64;
  try {
    await image.decode();
  } catch (error) {
    throw new Error("Android extracted a frame, but the AI could not decode its JPEG data: " + (error?.message || error));
  }
  const scale = Math.min(1, 320 / image.naturalWidth);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not create canvas for native frame analysis.");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const sample = [];
  const step = Math.max(4, Math.floor((canvas.width * canvas.height) / 256));
  for (let pixel = 0; pixel < canvas.width * canvas.height; pixel += step) {
    const offset = pixel * 4;
    sample.push(Math.round(0.2126 * pixels[offset] + 0.7152 * pixels[offset + 1] + 0.0722 * pixels[offset + 2]));
  }
  return { image: "data:image/jpeg;base64," + base64, sample };
}

export async function analyzeScenes(file, options = {}) {
  const onProgress = options.onProgress || (() => {});
  const nativeFrameProvider = options.nativeFrameProvider;
  const nativeFrameBatchProvider = options.nativeFrameBatchProvider;
  const hasNativeFrames = typeof nativeFrameProvider === "function" ||
    typeof nativeFrameBatchProvider === "function";
  const video = hasNativeFrames ? null : document.createElement("video");
  const ownsVideo = !hasNativeFrames;
  const objectUrl = ownsVideo ? URL.createObjectURL(file) : null;
  if (video) {
    video.pause();
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;
    video.style.cssText = "position:fixed;left:0;top:0;width:320px;height:180px;opacity:0.01;pointer-events:none;z-index:-1";
    document.body.appendChild(video);
    video.src = objectUrl;
    video.load();
  }

  try {
    if (video && video.readyState < 1) await waitForEvent(video, "loadedmetadata");
    const videoDuration = hasNativeFrames ? Number(options.duration) : video.duration;
    if (!Number.isFinite(videoDuration) || videoDuration <= 0) {
      throw new Error("Video duration is invalid.");
    }
    if (video) await waitForEvent(video, "loadeddata");

    const classifier = await getClassifier(onProgress);
    // Adaptive sampling: classify one frame at a time and cap the work
    // according to the memory tier reported by the browser. deviceMemory is
    // an estimate, not a measurement of free RAM.
    const memory = Number(navigator.deviceMemory) || 4;
    const hardwareThreads = Number(navigator.hardwareConcurrency) || 4;
    const nativeScan = hasNativeFrames;
    // The native retriever can seek more reliably than the browser decoder.
    // Mid-tier Android WebViews commonly report deviceMemory=4 even on
    // phones with more physical RAM. Keep batches at four frames. On devices
    // reporting more than four CPU threads, sample up to 120 source moments
    // (about every 15 seconds for a 30-minute video); low-tier devices stay capped.
    const frameLimit = nativeScan
      ? (memory <= 2 || hardwareThreads <= 4 ? 24 : 72)
      : (memory <= 2 ? 10 : memory <= 4 ? 18 : memory <= 6 ? 30 : 48);
    // The previous 15-second native cadence could trigger 100–120 CLIP
    // inferences on a long Android source. A 30-second cadence with a 72-frame
    // ceiling cuts CPU work substantially while still scanning the whole video.
    const targetInterval = nativeScan
      ? (memory <= 2 ? 75 : 30)
      : (memory <= 2 ? 180 : memory <= 4 ? 90 : memory <= 6 ? 55 : 35);
    const frameCount = Math.min(frameLimit, Math.max(8, Math.ceil(videoDuration / targetInterval)));
    // Spread samples from near the opening to near the ending. Midpoint-only
    // bins skipped the first and last half-intervals, which could miss an
    // opening hook or final emotional moment in short edits.
    const sampleStart = Math.min(0.5, Math.max(0.05, videoDuration * 0.02));
    const sampleEnd = Math.max(sampleStart, videoDuration - Math.min(0.5, videoDuration * 0.02));
    const sampleTimes = Array.from({ length: frameCount }, (_, index) =>
      frameCount <= 1
        ? sampleStart
        : sampleStart + ((sampleEnd - sampleStart) * index) / (frameCount - 1));
    const results = [];
    let nativeFrames = null;
    let verificationFrames = 0;
    let previousMotionFrame = null;

    for (let i = 0; i < frameCount; i++) {
      const time = sampleTimes[i];
      onProgress({ stage: "frames", current: i + 1, total: frameCount });

      // Keep at most four native JPEG frames in memory. Extract the next
      // small batch only after the previous batch has been classified.
      if (typeof nativeFrameBatchProvider === "function" && i % 4 === 0) {
        const batchTimes = sampleTimes.slice(i, i + 4);
        onProgress({ stage: "native-extract", current: i, total: frameCount });
        nativeFrames = await nativeFrameBatchProvider(batchTimes);
        if (!Array.isArray(nativeFrames) || nativeFrames.length !== batchTimes.length) {
          throw new Error("Android returned an incomplete frame batch. Retry analysis or use an H.264 MP4.");
        }
      }

      const frame = typeof nativeFrameBatchProvider === "function"
        ? await captureNativeFrame(nativeFrames[i % 4]?.base64)
        : nativeFrameProvider
          ? await captureNativeFrame(await nativeFrameProvider(time))
          : await captureFrame(video, time);
      // Compare only nearby source frames. Large gaps are not motion evidence.
      const motion = previousMotionFrame
        ? estimateFrameMotion(previousMotionFrame.sample, frame.sample, time - previousMotionFrame.time)
        : { score: 0, level: "unknown", comparable: false };
      previousMotionFrame = { time, sample: frame.sample };
      const sampleDifference = motion.score;
      const predictions = await classifier(frame.image, LABELS.map((item) => item.text));
      const scored = predictions.map((prediction) => ({
        ...prediction,
        category: LABELS.find((item) => item.text === prediction.label)?.key || "other"
      }));
      // Sum the softmax similarity assigned to all descriptions for each
      // category. Taking only the single highest prompt made one unusual
      // wording dominate the decision and caused false style matches.
      const categoryScores = new Map();
      for (const item of scored) {
        categoryScores.set(item.category, (categoryScores.get(item.category) || 0) + (item.score || 0));
      }
      // Normalize category totals to the same prompt count. Without this,
      // categories with more descriptions (e.g. fight/sad/comedy) get an
      // artificial score advantage over categories with fewer descriptions.
      const promptCounts = LABELS.reduce((counts, item) => {
        counts[item.key] = (counts[item.key] || 0) + 1;
        return counts;
      }, {});
      const normalizedScores = new Map(
        [...categoryScores.entries()].map(([category, score]) => [
          category,
          score * (3 / Math.max(1, promptCounts[category] || 1))
        ])
      );
      const styleScores = [...normalizedScores.entries()]
        .filter(([category]) => category !== "other")
        .sort((a, b) => b[1] - a[1]);
      const bestStyle = styleScores[0];
      const runnerUpStyle = styleScores[1];
      const otherScore = normalizedScores.get("other") || 0;
      const styleMargin = bestStyle
        ? bestStyle[1] - (runnerUpStyle?.[1] || 0)
        : 0;
      // Require both a useful score and a lead over neutral footage AND the
      // next competing style. This reduces romance/sad and comedy/fight
      // confusion when a single frame visually resembles several categories.
      // Similarity scores are not calibrated probabilities.
      const matchedCategory = bestStyle && bestStyle[1] >= 0.24 &&
        bestStyle[1] > otherScore + 0.04 && styleMargin >= 0.015
        ? bestStyle[0] : "other";
      const selectedScore = matchedCategory === "other" ? otherScore : bestStyle[1];
      const topPredictions = [...normalizedScores.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([category, score]) => ({
          label: category,
          category,
          score: Number(score || 0)
        }));

      results.push({
        time,
        category: matchedCategory,
        label: matchedCategory,
        score: Number(selectedScore || 0),
        scoreMargin: Number(styleMargin || 0),
        runnerUpCategory: runnerUpStyle?.[0] || "other",
        runnerUpScore: Number(runnerUpStyle?.[1] || 0),
        sampleDifference,
        frameDifference: sampleDifference,
        motionScore: sampleDifference,
        motionLevel: motion.level,
        sceneChange: motion.comparable && sampleDifference >= 0.18,
        predictions: topPredictions
      });
    }

    // Verify the strongest, time-separated candidates with nearby frames.
    // This adds short temporal context without doubling inference for every frame.
    const verificationCandidates = results
      .filter((scene) => scene.category !== "other")
      .sort((left, right) => right.score - left.score);
    const verified = [];
    for (const candidate of verificationCandidates) {
      // Keep the second pass bounded for mobile CPUs, but spread candidates
      // farther apart so one long scene does not consume the verification budget.
      if (verified.length >= 5) break;
      if (verified.some((item) => Math.abs(item.time - candidate.time) < 5)) continue;
      verified.push(candidate);
    }
    const verificationRequests = [];
    for (const scene of verified) {
      // Re-check each of the strongest five separated candidates with
      // three observations. This retains a temporal consistency check while
      // avoiding up to forty extra CLIP inferences on a long Android video.
      const checkTimes = [
        Math.max(0.05, scene.time - 1.5),
        scene.time,
        Math.min(videoDuration - 0.15, scene.time + 1.5)
      ];
      const uniqueTimes = [...new Set(checkTimes.map((time) => Number(time.toFixed(2))))];
      if (uniqueTimes.length < 2) continue;
      for (const time of uniqueTimes) verificationRequests.push({ scene, time });
    }
    const validationLabels = VALIDATION_LABELS.map((item) => item.text);
    const validationPromptCounts = VALIDATION_LABELS.reduce((counts, item) => {
      counts[item.key] = (counts[item.key] || 0) + 1;
      return counts;
    }, {});
    const validationByScene = new Map();
    for (let offset = 0; offset < verificationRequests.length; offset += 4) {
      const batch = verificationRequests.slice(offset, offset + 4);
      onProgress({ stage: "verify", current: Math.min(offset + batch.length, verificationRequests.length), total: verificationRequests.length });
      let nativeBatch = null;
      if (typeof nativeFrameBatchProvider === "function") {
        nativeBatch = await nativeFrameBatchProvider(batch.map((item) => item.time));
        if (!Array.isArray(nativeBatch) || nativeBatch.length !== batch.length) {
          throw new Error("Android returned an incomplete temporal verification batch. Retry analysis.");
        }
      }
      for (let index = 0; index < batch.length; index++) {
        const request = batch[index];
        const frame = typeof nativeFrameBatchProvider === "function"
          ? await captureNativeFrame(nativeBatch[index]?.base64)
          : nativeFrameProvider
            ? await captureNativeFrame(await nativeFrameProvider(request.time))
            : await captureFrame(video, request.time);
        verificationFrames++;
        const predictions = await classifier(frame.image, validationLabels);
        const categoryTotals = new Map();
        for (const prediction of predictions) {
          const category = VALIDATION_LABELS.find((item) => item.text === prediction.label)?.key || "other";
          categoryTotals.set(category, (categoryTotals.get(category) || 0) + (Number(prediction.score) || 0));
        }
        const ranked = [...categoryTotals.entries()]
          .map(([category, total]) => ({
            category,
            score: total / Math.max(1, validationPromptCounts[category] || 1)
          }))
          .sort((left, right) => right.score - left.score);
        const top = ranked[0]?.category || "other";
        const runnerUp = ranked[1];
        const margin = Math.max(0, (ranked[0]?.score || 0) - (runnerUp?.score || 0));
        const record = validationByScene.get(request.scene) || {
          matches: 0, count: 0, samples: [], margins: [], categoryScores: {}
        };
        if (top === request.scene.category && margin >= 0.008) record.matches++;
        record.count++;
        record.margins.push(margin);
        for (const item of ranked) {
          record.categoryScores[item.category] =
            (record.categoryScores[item.category] || 0) + item.score;
        }
        record.samples.push({ sample: frame.sample, time: request.time });
        validationByScene.set(request.scene, record);
      }
    }
    for (const scene of verified) {
      const record = validationByScene.get(scene);
      if (!record || !record.count) continue;
      scene.validationSupport = record.matches / record.count;
      scene.validationMargin = Number((
        record.margins.reduce((sum, value) => sum + value, 0) /
        Math.max(1, record.margins.length)
      ).toFixed(4));
      const validationRanking = Object.entries(record.categoryScores)
        .map(([category, total]) => ({ category, score: total / record.count }))
        .sort((left, right) => right.score - left.score);
      scene.validationCategory = validationRanking[0]?.category || "other";
      if (record.samples.length >= 2) {
        // Use only nearby observations from the same verification window.
        // This measures visible pixel change, not semantic action.
        const motionPairs = [];
        for (let pair = 1; pair < record.samples.length; pair++) {
          const before = record.samples[pair - 1];
          const after = record.samples[pair];
          motionPairs.push(estimateFrameMotion(
            before.sample, after.sample, after.time - before.time
          ));
        }
        const comparablePairs = motionPairs.filter((item) => item.comparable);
        if (comparablePairs.length) {
          scene.motionScore = Number((
            comparablePairs.reduce((sum, item) => sum + item.score, 0) /
            comparablePairs.length
          ).toFixed(4));
          scene.frameDifference = scene.motionScore;
          scene.motionLevel = scene.motionScore >= 0.14 ? "high" :
            scene.motionScore >= 0.055 ? "moderate" : "low";
          scene.sceneChange = scene.motionScore >= 0.18;
        }
      }
      scene.score = Number((scene.score * (scene.validationSupport === 0 ? 0.78 :
        scene.validationSupport < 1 ? 0.94 : 1.06)).toFixed(4));
    }

    // Smooth only across genuinely nearby samples. A wide gap in a long
    // video must never be treated as evidence that two distant moments belong
    // to the same scene.
    for (let index = 0; index < results.length; index++) {
      const current = results[index];
      const neighbors = [results[index - 1], results[index + 1]]
        .filter((item) => item && Math.abs(item.time - current.time) <= 4);
      const rawCategory = current.category;
      if (rawCategory !== "other" && neighbors.length) {
        const sameStyleSupport = neighbors.filter((item) => item.category === rawCategory).length;
        current.temporalSupport = sameStyleSupport / neighbors.length;
        if (sameStyleSupport === 0) {
          // Keep a potentially useful brief moment, but rank it below a
          // visually consistent nearby sequence.
          current.score = Number((current.score * 0.88).toFixed(4));
        } else {
          current.score = Number(Math.min(1, current.score * (1 + 0.04 * sameStyleSupport)).toFixed(4));
        }
      } else {
        current.temporalSupport = null;
      }
    }

    // Ranking is based on every frame's category scores, not only the
    // category that won the per-frame threshold. This avoids hiding a style
    // that appeared often but was just below the strict selection threshold.
    const totals = { romantic: 0, sad: 0, fight: 0, comedy: 0, other: 0 };
    for (const scene of results) {
      for (const prediction of scene.predictions || []) {
        const category = prediction.category || prediction.label;
        if (Object.prototype.hasOwnProperty.call(totals, category)) {
          totals[category] += Number(prediction.score) || 0;
        }
      }
    }

    const ranking = Object.entries(totals)
      .filter(([key]) => key !== "other")
      .sort((a, b) => b[1] - a[1])
      .map(([category, score]) => ({
        category,
        score: Math.round((score / frameCount) * 100)
      }));

    return {
      model: "CLIP zero-shot image classification",
      framesAnalyzed: frameCount + verificationFrames,
      scenes: results,
      ranking,
      note: `Analyzed ${frameCount} source moments plus up to ${verificationFrames} nearby verification frames. Up to 5 strongest, time-separated candidates are checked at -1.5s, the candidate center, and +1.5s to reduce single-frame false matches; this is short temporal verification, not full plot or dialogue understanding. Verification uses two different visual descriptions per category and averages their scores before voting; candidates with less than 40% verification agreement are excluded from automatic clip selection unless manually corrected. Only samples within 4 seconds count as neighboring scene support. Browser sampling is capped at 10–48 source frames; native Android sampling is capped at 24–72 source frames (up to 72 on devices reporting more than four CPU threads) based on reported memory and CPU-core tiers. Device values are estimates, not measurements of free RAM or available processing power. Very brief moments between source samples can still be missed. Nearby source frames and the short verification window produce a low-cost visual-change estimate; it can react to camera movement or cuts and is not semantic action recognition. Samples more than 2.5 seconds apart are not compared. The model does not understand dialogue or full story context. In the Android APK inference runs in the app WebView and may be CPU-bound. Scores are visual similarity estimates, not probabilities; review selected moments.`
    };
  } finally {
    if (ownsVideo && video) {
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.remove();
      URL.revokeObjectURL(objectUrl);
    }
  }
}
