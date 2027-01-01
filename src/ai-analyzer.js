import { pipeline, env } from "@huggingface/transformers";

// Cache downloaded model files for later runs.
env.allowLocalModels = false;
env.useBrowserCache = true;

// Multiple visual descriptions per style reduce dependence on one wording.
// This is still image classification, not full story or motion understanding.
const LABELS = [
  // Romantic: include subtle affection as well as obvious couple moments.
  { key: "romantic", text: "anime romance scene with two characters showing love, affection or a tender intimate moment" },
  { key: "romantic", text: "anime couple sharing a shy smile, blushing, holding hands or a warm emotional connection" },
  { key: "romantic", text: "anime romantic confession, gentle embrace, almost-kiss or two characters looking lovingly at each other" },
  { key: "romantic", text: "anime scene with a couple protecting each other, sharing a meaningful gaze or a heartfelt reunion" },
  // Sad: detect visual grief cues, not only visible tears.
  { key: "sad", text: "sad emotional anime moment with tears, crying, grief, heartbreak or visible loneliness" },
  { key: "sad", text: "anime character looking devastated, isolated, grieving or saying goodbye in a tragic scene" },
  { key: "sad", text: "heartbreaking anime scene showing loss, despair, emotional pain or a character crying" },
  { key: "sad", text: "melancholy anime scene with a lonely character, rain, a farewell, regret or a painful memory" },
  // Fight: distinguish active combat poses and impacts from ordinary dramatic close-ups.
  { key: "fight", text: "anime battle with characters punching, kicking, clashing, attacking or defending" },
  { key: "fight", text: "high energy anime combat scene with weapons, superpowers, explosions or action movement" },
  { key: "fight", text: "dynamic anime fight scene showing a physical clash, combat stance, impact or characters dodging attacks" },
  { key: "fight", text: "anime action battle with speed lines, energy blasts, sword clashes, martial arts or a visible attack impact" },
  // Comedy: include chibi reactions and slapstick visual gags.
  { key: "comedy", text: "funny anime moment with exaggerated facial expressions, slapstick, surprise or humorous reaction" },
  { key: "comedy", text: "anime comedy scene with a silly mistake, awkward situation, playful teasing or funny expression" },
  { key: "comedy", text: "humorous anime scene with a character making a ridiculous face, reacting in shock or behaving playfully" },
  { key: "comedy", text: "anime gag with chibi expressions, comic embarrassment, a pratfall or an exaggerated reaction" },
  { key: "other", text: "ordinary anime dialogue, travel, establishing shot or quiet scene without a strong emotional event" },
  { key: "other", text: "anime character standing, walking or talking in a neutral scene without romance, sadness, comedy or combat" },
  { key: "other", text: "calm anime landscape, background scenery or everyday moment with no clear emotional or action event" },
];

let classifierPromise;
let classifierProgressHandler = () => {};

// A WebView/model download can otherwise leave the Analyze button busy forever.
// The underlying model task may finish later and remain cached for the next run.
function withTimeout(task, timeoutMs, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + " timed out after " + Math.round(timeoutMs / 1000) + " seconds. Check the connection or try a shorter video.")), timeoutMs);
  });
  return Promise.race([Promise.resolve(task), timeout]).finally(() => clearTimeout(timer));
}

function checkCancelled(options) {
  if (options?.shouldCancel?.()) throw new Error("Analysis cancelled by user.");
}

// A failed frame decode creates a real temporal gap. Array neighbors must not
// be treated as adjacent evidence just because an unreadable sample was skipped.
export function areAdjacentSamples(previous, current, expectedSpacing) {
  const previousTime = Number(previous?.time);
  const currentTime = Number(current?.time);
  const spacing = Number(expectedSpacing);
  if (!Number.isFinite(previousTime) || !Number.isFinite(currentTime) ||
      !Number.isFinite(spacing) || spacing <= 0) return false;
  const gap = currentTime - previousTime;
  return gap >= 0 && gap <= spacing * 1.6;
}

// Keep sampling policy pure and testable. deviceMemory is a coarse browser
// estimate, not free RAM; Android WebView commonly omits it, so default to
// the conservative 4 GB tier instead of assuming the device's physical RAM.
export function isLocalMotionEvidence(previousTime, currentTime, maxGap = 2.5) {
  const previous = Number(previousTime);
  const current = Number(currentTime);
  const limit = Number(maxGap);
  return Number.isFinite(previous) && Number.isFinite(current) &&
    Number.isFinite(limit) && limit > 0 && current > previous && current - previous <= limit;
}

export function calculateFrameDifference(previousSample, currentSample, previousTime, currentTime, expectedSpacing) {
  if (!Array.isArray(previousSample) || !Array.isArray(currentSample) ||
      previousSample.length === 0 || previousSample.length !== currentSample.length ||
      !areAdjacentSamples({ time: previousTime }, { time: currentTime }, expectedSpacing)) return 0;
  let totalDifference = 0;
  for (let index = 0; index < currentSample.length; index++) {
    const previous = Number(previousSample[index]);
    const current = Number(currentSample[index]);
    if (!Number.isFinite(previous) || !Number.isFinite(current)) return 0;
    totalDifference += Math.abs(current - previous);
  }
  return totalDifference / currentSample.length / 255;
}

export function getFrameEvidenceWindow(time, previousTime, nextTime, videoDuration, frameCount) {
  const duration = Number(videoDuration);
  const sampleTime = Number(time);
  const count = Number(frameCount);
  if (!Number.isFinite(duration) || duration <= 0 ||
      !Number.isFinite(sampleTime) || !Number.isFinite(count) || count <= 0) {
    throw new Error("Frame evidence window requires valid time, duration and frame count.");
  }
  const previous = Number(previousTime);
  const next = Number(nextTime);
  const radius = Math.min(5, duration / Math.max(2, count * 2));
  return {
    start: Math.max(0, sampleTime - radius,
      Number.isFinite(previous) ? (previous + sampleTime) / 2 : 0),
    end: Math.min(duration, sampleTime + radius,
      Number.isFinite(next) ? (sampleTime + next) / 2 : duration)
  };
}

export function getSamplingPlan(videoDuration, reportedMemory, isAndroid) {
  const duration = Number(videoDuration);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error("Video duration must be a positive finite number.");
  }
  const reported = Number(reportedMemory);
  const memory = Number.isFinite(reported) && reported > 0 ? reported : 4;
  // Keep Android inference bounded: CLIP runs once per sampled frame, so
  // sampling every few seconds on a 20–30 minute video can take many minutes.
  // Android defaults to 56 frames when WebView reports the conservative 4 GB
  // tier, with 64–72 on higher reported tiers. This improves temporal coverage
  // without restoring the old 144-frame mobile workload.
  const frameLimit = isAndroid
    ? (memory <= 2 ? 8 : memory <= 4 ? 56 : memory <= 6 ? 64 : 72)
    : (memory <= 2 ? 12 : memory <= 4 ? 32 : 48);
  const targetInterval = memory <= 2 ? 120 : memory <= 4 ? 12 : memory <= 6 ? 10 : 8;
  const frameCount = Math.min(frameLimit, Math.max(8, Math.ceil(duration / targetInterval)));
  return {
    memoryTier: memory,
    frameLimit,
    targetInterval,
    frameCount,
    actualInterval: duration / frameCount
  };
}

// Reject frames where two different emotional styles are nearly tied. CLIP
// similarities are not calibrated probabilities, so this is a conservative
// relative-margin gate rather than a claim of statistical confidence.
// Aggregate multiple CLIP descriptions without letting one unusually high
// wording dominate a category. The mean of the two strongest prompts rewards
// repeatable evidence while retaining a category when only one description
// matches strongly. All categories use the same number of prompts.
export function aggregateCategorySimilarities(scored, categories = ["romantic", "sad", "fight", "comedy", "other"]) {
  const result = new Map();
  for (const category of categories) {
    const values = scored.filter((item) => item.category === category)
      .map((item) => Math.max(0, Number(item.score) || 0))
      .sort((a, b) => b - a);
    const strongest = values.slice(0, Math.min(2, values.length));
    result.set(category, strongest.length
      ? strongest.reduce((sum, value) => sum + value, 0) / strongest.length
      : 0);
  }
  return result;
}

export function selectVisualCategory(categoryScores) {
  const entries = [...categoryScores.entries()]
    .map(([category, score]) => [category, Math.max(0, Number(score) || 0)])
    .sort((left, right) => right[1] - left[1]);
  const totalSimilarity = entries.reduce((sum, [, score]) => sum + score, 0) || 1;
  const styleScores = entries.filter(([category]) => category !== "other");
  const bestStyle = styleScores[0];
  const secondStyleScore = styleScores[1]?.[1] || 0;
  const otherScore = entries.find(([category]) => category === "other")?.[1] || 0;
  const styleLead = bestStyle ? bestStyle[1] - secondStyleScore : 0;
  const hasClearStyleLead = styleLead / totalSimilarity >= 0.025;
  const matchedCategory = bestStyle && bestStyle[1] >= 0.14 &&
    bestStyle[1] > otherScore + 0.015 && hasClearStyleLead
      ? bestStyle[0] : "other";
  const selectedScore = matchedCategory === "other" ? otherScore : bestStyle[1];
  return {
    matchedCategory,
    selectedScore,
    totalSimilarity,
    styleMargin: Number((styleLead / totalSimilarity).toFixed(5))
  };
}

// Recover only a single neutral sample bracketed by matching categories in
// the immutable pre-recovery snapshot. Reading live mutations here can make
// later recovery decisions depend on earlier recovered frames.
export function recoverBorderlineFrames(results, expectedSpacing = null) {
  const originalCategories = results.map((item) => item.category);
  for (let index = 1; index < results.length - 1; index++) {
    const item = results[index];
    const previousItem = results[index - 1];
    const nextItem = results[index + 1];
    const hasValidSpacing = Number.isFinite(Number(expectedSpacing)) && Number(expectedSpacing) > 0;
    // A missing decoded frame creates a temporal gap. Never bridge that gap
    // merely because the surviving array entries happen to be neighbors.
    const previousAdjacent = !hasValidSpacing ||
      areAdjacentSamples(previousItem, item, Number(expectedSpacing));
    const nextAdjacent = !hasValidSpacing ||
      areAdjacentSamples(item, nextItem, Number(expectedSpacing));
    if (!previousAdjacent || !nextAdjacent) continue;
    const previousCategory = originalCategories[index - 1];
    const nextCategory = originalCategories[index + 1];
    if (previousCategory === nextCategory && previousCategory !== "other" &&
        originalCategories[index] === "other" && item.score < 0.24) {
      const supported = item.predictions.find((prediction) => prediction.category === previousCategory);
      if (supported && supported.score >= 0.10) {
        item.category = previousCategory;
        item.label = previousCategory;
        item.score = supported.score;
        item.temporalRecovered = true;
      }
    }
  }
  return results;
}

function getClassifier(onProgress) {
  // Always route progress to the current analysis attempt. If an earlier
  // attempt timed out, its underlying model download may still be running.
  classifierProgressHandler = typeof onProgress === "function" ? onProgress : () => {};
  if (!classifierPromise) {
    classifierPromise = pipeline(
      "zero-shot-image-classification",
      "Xenova/clip-vit-base-patch32",
      {
        progress_callback: (event) => {
          if (event && typeof event.progress === "number") {
            classifierProgressHandler(event);
          }
        }
      }
    ).catch((error) => {
      classifierPromise = null;
      throw error;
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

let faceDetectorPromise;
async function detectFaceSignals(canvas) {
  // Reuse one detector: constructing a detector for every sampled frame adds
  // avoidable overhead on mobile. This API still returns boxes only.
  if (typeof FaceDetector !== "function") return { available: false, count: 0, width: canvas.width, height: canvas.height, faces: [] };
  try {
    if (!faceDetectorPromise) {
      faceDetectorPromise = Promise.resolve().then(() =>
        new FaceDetector({ fastMode: true, maxDetectedFaces: 8 })
      ).catch((error) => { faceDetectorPromise = null; throw error; });
    }
    const detector = await faceDetectorPromise;
    // Face detection is optional evidence, never a reason to stall the full
    // visual analysis. Bound each mobile frame's detector work independently.
    const detections = await withTimeout(detector.detect(canvas), 8000, "Face detection");
    return { available: true, count: detections.length, width: canvas.width, height: canvas.height, faces: detections.map((item) => ({
      x: Number(item.boundingBox.x.toFixed(1)), y: Number(item.boundingBox.y.toFixed(1)),
      width: Number(item.boundingBox.width.toFixed(1)), height: Number(item.boundingBox.height.toFixed(1))
    })) };
  } catch { return { available: false, count: 0, width: canvas.width, height: canvas.height, faces: [] }; }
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
    return { image, sample, visualStats: measureVisualStats(pixels, canvas.width, canvas.height), faceSignals: await detectFaceSignals(canvas) };
  } catch (error) {
    throw new Error("Could not capture decoded video frame: " + (error?.message || error));
  }
}

function measureVisualStats(pixels, width, height) {
  let brightness = 0, brightnessSquared = 0, saturation = 0, warmth = 0;
  let shadowPixels = 0, highlightPixels = 0, count = 0;
  const total = width * height;
  const step = Math.max(1, Math.floor(total / 900));
  for (let pixel = 0; pixel < total; pixel += step) {
    const offset = pixel * 4;
    const red = pixels[offset] / 255, green = pixels[offset + 1] / 255, blue = pixels[offset + 2] / 255;
    const high = Math.max(red, green, blue), low = Math.min(red, green, blue);
    const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    brightness += luminance; brightnessSquared += luminance * luminance;
    saturation += high <= 0 ? 0 : (high - low) / high;
    warmth += red - blue;
    if (luminance < 0.18) shadowPixels++;
    if (luminance > 0.86) highlightPixels++;
    count++;
  }
  const mean = count ? brightness / count : 0.5;
  return {
    brightness: Number(mean.toFixed(4)),
    saturation: Number((count ? saturation / count : 0.3).toFixed(4)),
    contrast: Number(Math.sqrt(Math.max(0, (count ? brightnessSquared / count : 0.25) - mean * mean)).toFixed(4)),
    warmth: Number((count ? warmth / count : 0).toFixed(4)),
    shadowRatio: Number((count ? shadowPixels / count : 0).toFixed(4)),
    highlightRatio: Number((count ? highlightPixels / count : 0).toFixed(4))
  };
}
async function captureNativeFrame(framePayload) {
  const base64 = typeof framePayload === "string" ? framePayload : framePayload?.base64;
  if (!base64) throw new Error("Android did not return a decoded frame image.");
  const image = new Image();
  image.src = "data:image/jpeg;base64," + base64;
  await image.decode();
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
  const nativeFaces = framePayload && typeof framePayload === "object" ? framePayload.faceSignals : null;
  const faceSignals = nativeFaces?.available && Array.isArray(nativeFaces.faces)
    ? { ...nativeFaces, width: canvas.width, height: canvas.height }
    : await detectFaceSignals(canvas);
  const smileValues = (faceSignals.faces || [])
    .map((face) => Number(face.smileProbability))
    .filter((value) => Number.isFinite(value) && value >= 0 && value <= 1);
  const expressionSignals = {
    available: smileValues.length > 0,
    faceCount: faceSignals.count || 0,
    smilingFaceCount: smileValues.filter((value) => value >= 0.65).length,
    meanSmileProbability: smileValues.length
      ? Number((smileValues.reduce((sum, value) => sum + value, 0) / smileValues.length).toFixed(3))
      : null
  };
  return { image: "data:image/jpeg;base64," + base64, sample, visualStats: measureVisualStats(pixels, canvas.width, canvas.height), faceSignals, expressionSignals };
}

export async function analyzeScenes(file, options = {}) {
  const onProgress = options.onProgress || (() => {});
  const nativeFrameProvider = options.nativeFrameProvider;
  // Reuse the visible preview when available. Creating a second decoder for
  // the same large Android video often causes seek/decode failures on phones.
  const suppliedVideo = options.videoElement;
  const video = nativeFrameProvider ? null :
    (suppliedVideo instanceof HTMLVideoElement ? suppliedVideo : document.createElement("video"));
  const ownsVideo = Boolean(video && video !== suppliedVideo);
  const objectUrl = ownsVideo ? URL.createObjectURL(file) : null;
  if (video) {
    video.pause();
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;
    if (ownsVideo) {
      video.style.cssText = "position:fixed;left:0;top:0;width:320px;height:180px;opacity:0.01;pointer-events:none;z-index:-1";
      document.body.appendChild(video);
      video.src = objectUrl;
      video.load();
    }
  }

  try {
    if (video && video.readyState < 1) await waitForEvent(video, "loadedmetadata");
    const videoDuration = nativeFrameProvider ? Number(options.duration) : video.duration;
    if (!Number.isFinite(videoDuration) || videoDuration <= 0) {
      throw new Error("Video duration is invalid.");
    }
    if (video) await waitForEvent(video, "loadeddata");

    onProgress({ stage: "model" });
    // If a previous download stalled, do not keep reusing its permanently
    // pending promise on every retry. Clear only the same timed-out task.
    const modelTask = getClassifier(onProgress);
    let classifier;
    try {
      classifier = await withTimeout(modelTask, 180000, "AI model loading");
      onProgress({ stage: "model-ready" });
    } catch (error) {
      // A timeout does not cancel the underlying Transformers.js task.
      // Keep the in-flight promise so retries can attach to it instead of
      // starting a second large model download/inference engine in memory.
      throw error;
    }
    // Adaptive sampling: classify one frame at a time and cap the work
    // according to the memory tier reported by the browser. deviceMemory is
    // an estimate, not a measurement of free RAM.
    const reportedMemory = Number(navigator.deviceMemory);
    const isAndroid = /Android/i.test(navigator.userAgent);
    const sampling = getSamplingPlan(videoDuration, reportedMemory, isAndroid);
    const frameCount = sampling.frameCount;
    const results = [];
    let previousSample = null;
    let previousSampleTime = null;
    const expectedSampleSpacing = videoDuration / Math.max(1, frameCount);

    for (let i = 0; i < frameCount; i++) {
      checkCancelled(options);
      const time = Math.min(Math.max(0.05, videoDuration - 0.15),
        (videoDuration * (i + 0.5)) / frameCount);
      onProgress({ stage: "frames", current: i + 1, total: frameCount, phase: "extract" });

      let frame;
      try {
        frame = nativeFrameProvider
          ? await withTimeout(Promise.resolve(nativeFrameProvider(time)).then(captureNativeFrame), 45000, "Native frame extraction")
          : await captureFrame(video, time);
      } catch (error) {
        checkCancelled(options);
        // A single damaged GOP or temporary Android decoder stall must not
        // discard an otherwise usable 20–30 minute analysis. Skip only the
        // failed sample; the final minimum-sample check prevents weak results.
        const failures = results.frameFailures || (results.frameFailures = []);
        failures.push({ time, message: String(error?.message || error) });
        previousSample = null;
        previousSampleTime = null;
        onProgress({
          stage: "frames",
          current: i + 1,
          total: frameCount,
          warning: "Skipped an unreadable frame at " + time.toFixed(1) + " seconds."
        });
        continue;
      }
      checkCancelled(options);
      const motionEvidenceValid = isLocalMotionEvidence(previousSampleTime, time);
      const frameDifference = calculateFrameDifference(
        previousSample, frame.sample, previousSampleTime, time, expectedSampleSpacing
      );
      previousSample = frame.sample;
      previousSampleTime = time;
      onProgress({ stage: "classify", current: i + 1, total: frameCount });
      const predictions = await withTimeout(classifier(frame.image, LABELS.map((item) => item.text)), 45000, "AI frame classification");
      checkCancelled(options);
      const scored = predictions.map((prediction) => ({
        ...prediction,
        category: LABELS.find((item) => item.text === prediction.label)?.key || "other"
      }));
      // Use the two strongest independent descriptions per category.
      // This reduces one-prompt false positives while retaining repeatable matches.
      const categoryScores = aggregateCategorySimilarities(scored);
      // Keep near-tied emotional categories neutral instead of guessing a
      // style from a tiny CLIP lead over another plausible interpretation.
      const categoryDecision = selectVisualCategory(categoryScores);
      const { matchedCategory, selectedScore, totalSimilarity } = categoryDecision;
      const sortedCategoryScores = [...categoryScores.entries()].sort((a, b) => b[1] - a[1]);
      const topCategoryMargin = sortedCategoryScores.length > 1
        ? (sortedCategoryScores[0][1] - sortedCategoryScores[1][1]) / totalSimilarity : 0;
      const topPredictions = sortedCategoryScores.map(([category, score]) => ({
        label: category, category,
        // Relative similarity share, not a probability or calibrated confidence.
        score: Number((score / totalSimilarity).toFixed(5)),
        rawSimilarity: Number(score || 0)
      }));
      const bestPromptByCategory = Object.fromEntries(
        [...new Set(LABELS.map((item) => item.key))].map((category) => [
          category,
          Math.max(0, ...scored.filter((item) => item.category === category).map((item) => Number(item.score) || 0))
        ])
      );
      const promptSupport = Object.fromEntries(
        [...new Set(LABELS.map((item) => item.key))].map((category) => [
          category,
          scored.filter((item) => item.category === category && Number(item.score) >= 0.055).length
        ])
      );

      results.push({
        time,
        category: matchedCategory,
        label: matchedCategory,
        score: Number((selectedScore / totalSimilarity || 0).toFixed(5)),
        rawSimilarity: Number(selectedScore || 0),
        categoryMargin: Number(topCategoryMargin.toFixed(5)),
        styleMargin: categoryDecision.styleMargin,
        confidenceLabel: topCategoryMargin >= 0.12 ? "strong-relative-match" : topCategoryMargin >= 0.045 ? "tentative-relative-match" : "ambiguous",
        frameDifference: Number(frameDifference.toFixed(4)),
        // Sparse samples from long videos cannot establish local action motion.
        // Only let close-in-time samples influence the fight/action score.
        motionEvidenceValid,
        visualStats: frame.visualStats,
        faceSignals: frame.faceSignals,
        // ML Kit exposes smile/eye openness cues on Android. These are raw
        // expression observations, not a claim that a smile means comedy or
        // that a neutral face means sadness.
        expressionSignals: frame.expressionSignals || { available: false, faceCount: frame.faceSignals?.count || 0, smilingFaceCount: 0, meanSmileProbability: null },
        // Motion, flashes and camera pans can raise frame difference without a cut.
        // A higher threshold avoids shrinking valid action-shot intervals.
        sceneChange: frameDifference >= 0.30,
        predictions: topPredictions,
        promptSupport,
        bestPromptByCategory
      });
    }

    const frameFailures = results.frameFailures || [];
    delete results.frameFailures;
    const minimumReadableFrames = Math.max(4, Math.ceil(frameCount * 0.5));
    if (results.length < minimumReadableFrames) {
      const firstFailure = frameFailures[0]?.message || "unknown decoder error";
      throw new Error("Too many video frames could not be decoded (" + results.length + "/" + frameCount + " readable). " + firstFailure + " Try selecting the video with Friday's Android native picker or use an H.264 MP4.");
    }

    // Temporal consistency pass suppresses weak one-frame false positives
    // while retaining strong isolated moments and recovering borderline frames
    // when both neighboring samples agree on the same category.
    const rawCategories = results.map((item) => item.category);
    for (let index = 0; index < results.length; index++) {
      const item = results[index];
      if (item.category === "other") continue;
      const previousItem = results[index - 1];
      const nextItem = results[index + 1];
      const previous = previousItem && areAdjacentSamples(previousItem, item, expectedSampleSpacing)
        ? rawCategories[index - 1] : "other";
      const next = nextItem && areAdjacentSamples(item, nextItem, expectedSampleSpacing)
        ? rawCategories[index + 1] : "other";
      const neutralScore = Number(
        item.predictions.find((prediction) => prediction.category === "other")?.score || 0
      );
      // Sparse sampling means a real highlight is often seen in only one
      // sampled frame, especially in a 20–30 minute video. Keep an isolated
      // frame when its requested style has a meaningful lead over neutral;
      // suppress only weak, ambiguous one-frame matches.
      const clearVisualLead = item.score - neutralScore >= 0.06;
      if (previous !== item.category && next !== item.category &&
          item.score < 0.28 && !clearVisualLead) {
        item.category = "other";
        item.label = "other";
        item.score = neutralScore;
        item.temporalSuppressed = true;
      }
    }
    recoverBorderlineFrames(results, expectedSampleSpacing);

    // Sparse samples cannot reliably locate exact shot cuts: a large visual
    // difference may simply be character motion or a camera pan. Keep each
    // candidate inside the time window represented by its own sample instead
    // of extending it across several unobserved scenes.
    for (let index = 0; index < results.length; index++) {
      const item = results[index];
      const previous = results[index - 1];
      const next = results[index + 1];
      // A skipped decode sample must not cause its neighbors' clip windows
      // to expand across an unobserved scene. Cap each window to the original
      // sampling cell even when one or more adjacent frames failed to decode.
      // A sparse sample proves only a short neighborhood, not the entire
      // 20–40 second sampling cell. Keep selected footage close to the frame
      // that was actually classified; neighboring samples may extend it only
      // when they independently support the same category.
      const window = getFrameEvidenceWindow(
        item.time, previous?.time, next?.time, videoDuration, frameCount
      );
      item.segmentStart = window.start;
      item.segmentEnd = Math.max(window.start, window.end);
    }

    // Group only truly adjacent samples. Skipping "other" samples here
    // would incorrectly join two separate scenes of the same style across a
    // long neutral interval and overstate continuity.
    const visualBeats = [];
    let activeBeat = null;
    const finishBeat = () => {
      if (!activeBeat) return;
      activeBeat.score = activeBeat.scoreTotal / activeBeat.samples;
      const beatFrames = results.slice(activeBeat.firstIndex, activeBeat.lastIndex + 1);
      for (const frame of beatFrames) frame.sequenceSupport = activeBeat.samples;
      const validStats = beatFrames.map((frame) => frame.visualStats).filter(Boolean);
      if (validStats.length) {
        const keys = ["brightness", "saturation", "contrast", "warmth", "shadowRatio", "highlightRatio"];
        const averaged = Object.fromEntries(keys.map((key) => [
          key, Number((validStats.reduce((sum, stats) => sum + Number(stats[key] || 0), 0) / validStats.length).toFixed(4))
        ]));
        activeBeat.visualStats = averaged;
        for (const frame of beatFrames) { frame.beatVisualStats = averaged; frame.visualStats = averaged; }
      }
      delete activeBeat.scoreTotal;
      delete activeBeat.firstIndex;
      delete activeBeat.lastIndex;
      visualBeats.push(activeBeat);
      activeBeat = null;
    };
    for (let index = 0; index < results.length; index++) {
      const item = results[index];
      if (item.category === "other") {
        finishBeat();
        continue;
      }
      if (activeBeat && activeBeat.category === item.category &&
          areAdjacentSamples(results[activeBeat.lastIndex], item, expectedSampleSpacing)) {
        activeBeat.end = item.segmentEnd;
        activeBeat.samples += 1;
        activeBeat.scoreTotal += item.score;
        activeBeat.lastIndex = index;
      } else {
        finishBeat();
        activeBeat = {
          start: item.segmentStart,
          end: item.segmentEnd,
          category: item.category,
          samples: 1,
          scoreTotal: item.score,
          firstIndex: index,
          lastIndex: index
        };
      }
    }
    finishBeat();

    const totals = { romantic: 0, sad: 0, fight: 0, comedy: 0, other: 0 };
    for (const item of results) totals[item.category] += item.score;

    const ranking = Object.entries(totals)
      .filter(([key]) => key !== "other")
      .sort((a, b) => b[1] - a[1])
      .map(([category, score]) => ({
        category,
        score: Math.round((score / results.length) * 100)
      }));

    return {
      model: "CLIP visual similarity with temporal consistency and native Android ML Kit or optional browser face boxes",
      framesAnalyzed: results.length,
      skippedFrames: frameFailures.length,
      scenes: results,
      visualBeats,
      ranking,
      note: `Analyzed ${results.length} readable frames and skipped ${frameFailures.length} unreadable samples. Android frame limits are 8 (reported memory <=2 GB), 56 (<=4 GB), 64 (<=6 GB) and 72 (>6 GB); when Android WebView hides deviceMemory, Friday assumes the conservative 4 GB tier. For a 30-minute video this means at most 56 frames (about 32.1 seconds apart) on that default tier, or 72 frames on a reported >6 GB tier. Desktop limits are 12, 32 and 48 frames by reported memory tier. Frames are processed serially, so analysis time depends heavily on the phone and model runtime; no completion-time guarantee is possible without device benchmarks. Android frame extraction uses on-device ML Kit face localization; browser analysis uses FaceDetector only when that API exists. Both supply face boxes only—not emotion, tears, eye gaze or lip movement. Audio/dialogue emotion analysis, temporal action recognition and story understanding are not implemented in this visual analyzer. Scores are normalized shares of CLIP prompt similarity with a relative category margin; they are not calibrated probabilities or real-world confidence percentages. Hybrid mode runs visual inference locally and uses cached model files when available; deviceMemory is only an estimate, not free RAM.`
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
