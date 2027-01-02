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
  { key: "romantic", text: "anime scene with two characters clearly showing romantic affection through a confession, embrace, kiss or tender reunion" },
  { key: "romantic", text: "anime close-up of a character blushing, gazing affectionately at a love interest or reacting shyly to romantic attention" },
  { key: "romantic", text: "anime couple protecting each other, holding hands, leaning close or sharing a quiet affectionate moment" },
  // Sad: prioritize visible grief, separation and distress over dark colour alone.
  { key: "sad", text: "anime character visibly crying, sobbing, grieving or devastated after a painful event" },
  { key: "sad", text: "anime farewell, loss or heartbreak with a character crying, reaching out or standing alone after separation" },
  { key: "sad", text: "anime close-up showing a sorrowful face, tears, trembling expression or emotional breakdown" },
  { key: "sad", text: "anime scene of a character mourning, apologizing through tears or looking emotionally shattered" },
  { key: "sad", text: "anime close-up with visible tears, downcast eyes, trembling lips or a pained expression of grief" },
  { key: "sad", text: "anime scene of loneliness, rejection, helplessness or a painful goodbye shown through body language and facial expression" },
  // Fight: require visible combat, attack, defence or impact rather than dramatic lighting.
  { key: "fight", text: "anime characters actively fighting with a punch, kick, sword strike, block or physical impact" },
  { key: "fight", text: "anime combat in progress with opponents attacking, dodging, defending or colliding" },
  { key: "fight", text: "anime battle showing a clear attack action, martial arts move, weapon clash or energy blast hitting a target" },
  { key: "fight", text: "anime action sequence with combatants exchanging blows or visibly preparing an attack against an opponent" },
  { key: "fight", text: "anime battle frame showing a character lunging, swinging a weapon, blocking a strike or dodging an incoming attack" },
  { key: "fight", text: "anime combat scene with opposing fighters in clear action poses, impact effects and a visible confrontation" },
  // Fine-grained combat-frame cues. Single-frame scores are not proof of
  // an action; a real action model must confirm movement across time.
  { key: "action:punch", text: "anime fight frame showing a character throwing a punch with arm extended toward an opponent" },
  { key: "action:kick", text: "anime fight frame showing a character delivering a kick toward an opponent" },
  { key: "action:dodge", text: "anime fight frame showing a character dodging or evading an incoming strike" },
  { key: "action:block", text: "anime fight frame showing a character blocking or parrying an incoming attack" },
  { key: "action:impact", text: "anime combat frame showing a clear hit or collision between two opponents with impact effects" },
  // Fine-grained visible facial cues. These are CLIP similarity hypotheses,
  // not calibrated emotion probabilities or proof of a character's inner state.
  { key: "emotion:tears", text: "anime close-up of a character with visible tears streaming down their cheeks, wet eyes and crying expression" },
  { key: "emotion:anger", text: "anime close-up of a character with an angry furious expression, narrowed eyes, tense brows and clenched jaw" },
  { key: "emotion:pain", text: "anime close-up of a character showing physical or emotional pain, grimacing, wincing or struggling" },
  { key: "emotion:joy", text: "anime close-up of a character with genuine happiness, bright joyful eyes and a broad delighted smile" },
  // Comedy: prioritize an actual visual gag or humorous reaction over a generic smile.
  { key: "comedy", text: "anime character making an exaggerated ridiculous face in response to a funny event" },
  { key: "comedy", text: "anime slapstick gag with a pratfall, comic accident, chibi reaction or over-the-top embarrassment" },
  { key: "comedy", text: "anime scene showing a humorous misunderstanding, playful teasing or an absurd reaction between characters" },
  { key: "comedy", text: "anime comedy moment with a character shocked, panicking comically or reacting in an exaggerated silly way" },
  { key: "comedy", text: "anime gag with cartoonish facial distortion, sweat drops, comic anger marks or an exaggerated chibi reaction" },
  { key: "comedy", text: "anime scene of playful mischief, a funny failed attempt or an awkward reaction played for humor" },
  { key: "other", text: "ordinary anime dialogue, travel, establishing shot or quiet scene without a strong emotional event" },
  { key: "other", text: "anime character standing, walking or talking in a neutral scene without romance, sadness, comedy or combat" },
  { key: "other", text: "calm anime landscape, background scenery or everyday moment with no clear emotional or action event" },
  // Separate anime-medium evidence from the requested emotional editing style.
  // These scores are diagnostics only; they never veto a valid style match.
  { key: "media:anime", text: "a Japanese 2D anime animation frame, hand-drawn or digitally illustrated characters with stylized line art and cel shading" },
  { key: "media:anime", text: "a frame from a Japanese animated anime series or anime film, illustrated characters and animated backgrounds" },
  { key: "media:anime", text: "a stylized anime screenshot with drawn character designs, expressive animated eyes and illustrated scenery" },
  { key: "media:live-action", text: "a live action camera frame showing real human actors and a photographed physical environment, not animation" },
  { key: "media:live-action", text: "a real-world filmed scene with photographic skin texture, natural camera footage and human performers, not anime" },
  { key: "media:live-action", text: "a photograph or live action movie frame of real people rather than drawn or animated characters" },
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
// a conservative mid-tier plan with broader temporal coverage for long videos.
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

// Generate bounded nearby timestamps when a sampled frame cannot be decoded.
// Returned times are real source timestamps; callers must store the successful
// timestamp rather than pretending the requested frame was decoded.
export function getFrameRetryTimes(time, duration, spacing) {
  const t = Number(time), d = Number(duration), s = Number(spacing);
  if (![t, d, s].every(Number.isFinite) || d <= 0 || s <= 0 || t < 0 || t > d) return [];
  // Very short media has no safe alternate timestamp at least 200 ms away.
  // Do not manufacture an out-of-range retry by clamping against d - 0.15.
  if (d <= 0.4) return [];
  const lowerBound = Math.min(0.05, d / 2);
  const upperBound = d - lowerBound;
  const offset = Math.min(Math.max(0.35, s * 0.18), 2.5);
  const candidates = [t - offset, t + offset, t - offset * 2, t + offset * 2];
  const seen = new Set([t.toFixed(3)]);
  return candidates.map((value) => Math.max(lowerBound, Math.min(upperBound, value)))
    .filter((value) => {
      const key = value.toFixed(3);
      if (seen.has(key)) return false;
      seen.add(key);
      return Math.abs(value - t) >= 0.2;
    });
}

export function getSamplingPlan(videoDuration, reportedMemory, isAndroid) {
  const duration = Number(videoDuration);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error("Video duration must be a positive finite number.");
  }
  const reported = Number(reportedMemory);
  const memory = Number.isFinite(reported) && reported > 0 ? reported : 4;
  // Keep inference bounded on low-memory phones, but avoid extremely sparse
  // sampling on 20–30 minute videos. Higher memory tiers receive more samples,
  // but inference remains serial and can still miss brief events between frames.
  const frameLimit = isAndroid
    ? (memory <= 2 ? 12 : memory <= 4 ? 160 : memory <= 6 ? 192 : 224)
    : (memory <= 2 ? 12 : memory <= 4 ? 40 : 64);
  const targetInterval = memory <= 2 ? 120 : memory <= 4 ? 10 : memory <= 6 ? 9 : 8;
  const frameCount = Math.min(frameLimit, Math.max(8, Math.ceil(duration / targetInterval)));
  return {
    memoryTier: memory,
    frameLimit,
    targetInterval,
    frameCount,
    actualInterval: duration / frameCount
  };
}

// Average prompt similarity within each category. Summing prompt scores
// unfairly favors categories that happen to have more descriptions; averaging
// makes the category comparison independent of prompt count.
export function aggregateCategoryScores(scoredPredictions) {
  const totals = new Map();
  const counts = new Map();
  for (const item of Array.isArray(scoredPredictions) ? scoredPredictions : []) {
    const category = String(item?.category || "other");
    const score = Number(item?.score);
    if (!Number.isFinite(score) || score < 0) continue;
    totals.set(category, (totals.get(category) || 0) + score);
    counts.set(category, (counts.get(category) || 0) + 1);
  }
  return new Map([...totals].map(([category, total]) => [
    category, total / Math.max(1, counts.get(category) || 0)
  ]));
}

// Reject frames where two different emotional styles are nearly tied. CLIP
// similarities are not calibrated probabilities, so this is a conservative
// relative-margin gate rather than a claim of statistical confidence.
// Aggregate multiple independent CLIP descriptions without letting one
// unusually high wording dominate a category. Averaging the three strongest
// prompts rewards repeatable visual evidence and reduces single-prompt false
// positives. Every category has the same number of descriptions.
export function aggregateCategorySimilarities(scored, categories = ["romantic", "sad", "fight", "comedy", "other"]) {
  const result = new Map();
  for (const category of categories) {
    const values = scored.filter((item) => item.category === category)
      .map((item) => Math.max(0, Number(item.score) || 0))
      .sort((a, b) => b - a);
    const strongest = values.slice(0, Math.min(3, values.length));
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

function makeFaceCropImages(canvas, faceSignals) {
  if (!faceSignals?.available || !Array.isArray(faceSignals.faces)) return [];
  const largestFaces = [...faceSignals.faces]
    .filter((face) => Number(face.width) > 0 && Number(face.height) > 0)
    .sort((a, b) => (b.width * b.height) - (a.width * a.height))
    .slice(0, 2);
  return largestFaces.map((face) => {
    const paddingX = face.width * 0.28;
    const paddingY = face.height * 0.35;
    const x = Math.max(0, Math.floor(face.x - paddingX));
    const y = Math.max(0, Math.floor(face.y - paddingY));
    const width = Math.min(canvas.width - x, Math.ceil(face.width + paddingX * 2));
    const height = Math.min(canvas.height - y, Math.ceil(face.height + paddingY * 2));
    if (width < 8 || height < 8) return null;
    const crop = document.createElement("canvas");
    crop.width = 160;
    crop.height = 160;
    const context = crop.getContext("2d");
    if (!context) return null;
    context.fillStyle = "#777";
    context.fillRect(0, 0, crop.width, crop.height);
    const scale = Math.min(crop.width / width, crop.height / height);
    const drawWidth = width * scale;
    const drawHeight = height * scale;
    context.drawImage(canvas, x, y, width, height,
      (crop.width - drawWidth) / 2, (crop.height - drawHeight) / 2, drawWidth, drawHeight);
    return crop.toDataURL("image/jpeg", 0.78);
  }).filter(Boolean);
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
    const faceSignals = await detectFaceSignals(canvas);
    const faceCropImages = makeFaceCropImages(canvas, faceSignals);
    return { image, sample, visualStats: measureVisualStats(pixels, canvas.width, canvas.height), faceSignals, faceCropImages };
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
  const faceCropImages = makeFaceCropImages(canvas, faceSignals);
  return { image: "data:image/jpeg;base64," + base64, sample, visualStats: measureVisualStats(pixels, canvas.width, canvas.height), faceSignals, faceCropImages, expressionSignals };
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
      let decodedTime = time;
      let lastDecodeError = null;
      const retryTimes = getFrameRetryTimes(time, videoDuration, sampling.actualInterval);
      // If the requested timestamp lands in a damaged GOP, probe nearby source
      // timestamps before counting this as a missing frame. Keep the successful
      // timestamp as the evidence time; never relabel a neighboring frame.
      for (const candidateTime of [time, ...retryTimes]) {
        try {
          frame = nativeFrameProvider
            ? await withTimeout(Promise.resolve(nativeFrameProvider(candidateTime)).then(captureNativeFrame), 45000, "Native frame extraction")
            : await captureFrame(video, candidateTime);
          decodedTime = candidateTime;
          break;
        } catch (error) {
          lastDecodeError = error;
          checkCancelled(options);
        }
      }
      if (!frame) {
        const failures = results.frameFailures || (results.frameFailures = []);
        failures.push({ time, message: String(lastDecodeError?.message || lastDecodeError || "Frame decode failed") });
        previousSample = null;
        previousSampleTime = null;
        onProgress({
          stage: "frames", current: i + 1, total: frameCount,
          warning: "Skipped an unreadable frame near " + time.toFixed(1) + " seconds after nearby retries."
        });
        continue;
      }
      checkCancelled(options);
      // A retry can decode a neighboring timestamp. Motion evidence must use
      // the actual decoded timestamps, not the originally requested sample.
      const motionEvidenceValid = isLocalMotionEvidence(previousSampleTime, decodedTime);
      const frameDifference = calculateFrameDifference(
        previousSample, frame.sample, previousSampleTime, decodedTime, expectedSampleSpacing
      );
      previousSample = frame.sample;
      previousSampleTime = decodedTime;
      onProgress({ stage: "classify", current: i + 1, total: frameCount });
      const predictions = await withTimeout(classifier(frame.image, LABELS.map((item) => item.text)), 45000, "AI frame classification");
      checkCancelled(options);
      // Face crops add expression-level visual evidence without allowing a
      // close-up to erase the surrounding scene context. Limit to two faces
      // per sample to keep inference bounded on Android.
      let facePredictions = [];
      for (const faceImage of (frame.faceCropImages || []).slice(0, 2)) {
        checkCancelled(options);
        const faceResult = await withTimeout(
          classifier(faceImage, LABELS.map((item) => item.text)),
          30000,
          "AI face-expression classification"
        );
        facePredictions.push(...faceResult);
      }
      const fullScores = new Map(predictions.map((item) => [item.label, Number(item.score) || 0]));
      const faceScores = new Map();
      for (const item of facePredictions) {
        faceScores.set(item.label, (faceScores.get(item.label) || 0) + (Number(item.score) || 0));
      }
      const faceCount = Math.max(1, Math.min(2, frame.faceCropImages?.length || 0));
      const scored = predictions.map((prediction) => {
        const faceScore = facePredictions.length ? (faceScores.get(prediction.label) || 0) / faceCount : 0;
        return {
          ...prediction,
          score: facePredictions.length ? Number(((Number(prediction.score) || 0) * 0.72 + faceScore * 0.28).toFixed(6)) : prediction.score,
          category: LABELS.find((item) => item.text === prediction.label)?.key || "other"
        };
      });
      // Anime-medium detection is reported independently from emotion/style.
      // It is a CLIP similarity comparison, not a verified animation detector.
      const mediaScores = ["anime", "live-action"].map((medium) => {
        const values = scored.filter((item) => item.category === "media:" + medium)
          .map((item) => Number(item.score) || 0).sort((a, b) => b - a);
        const strongest = values.slice(0, 2);
        return { medium, score: strongest.length
          ? Number((strongest.reduce((sum, value) => sum + value, 0) / strongest.length).toFixed(5))
          : 0 };
      }).sort((a, b) => b.score - a.score);
      const animeLead = (mediaScores[0]?.score || 0) - (mediaScores[1]?.score || 0);
      const animeEvidence = {
        medium: animeLead >= 0.025 ? mediaScores[0].medium : "uncertain",
        animeScore: mediaScores.find((item) => item.medium === "anime")?.score || 0,
        liveActionScore: mediaScores.find((item) => item.medium === "live-action")?.score || 0,
        margin: Number(animeLead.toFixed(5)),
        evidenceType: "CLIP prompt similarity; not a dedicated anime detector"
      };
      // Keep candidate combat actions separate from the broad fight style.
      // These are per-frame visual hypotheses, not temporally verified actions.
      const actionPredictions = ["punch", "kick", "dodge", "block", "impact"].map((action) => {
        const category = "action:" + action;
        const values = scored.filter((item) => item.category === category)
          .map((item) => Number(item.score) || 0).sort((a, b) => b - a);
        return { action, score: Number((values[0] || 0).toFixed(5)) };
      }).sort((a, b) => b.score - a.score);
      // Preserve separate visible emotion cues instead of collapsing every
      // facial expression into the four editing styles.
      const emotionPredictions = ["tears", "anger", "pain", "joy"].map((emotion) => {
        const category = "emotion:" + emotion;
        const values = scored.filter((item) => item.category === category)
          .map((item) => Number(item.score) || 0).sort((a, b) => b - a);
        return { emotion, score: Number((values[0] || 0).toFixed(5)), evidencePrompts: values.length };
      }).sort((a, b) => b.score - a.score);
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
        time: decodedTime,
        requestedTime: time,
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
        faceCropsAnalyzed: (frame.faceCropImages || []).length,
        faceExpressionModel: (frame.faceCropImages || []).length ? "CLIP face-crop visual evidence blended with full-scene context" : "unavailable",
        // ML Kit exposes smile/eye openness cues on Android. These are raw
        // expression observations, not a claim that a smile means comedy or
        // that a neutral face means sadness.
        expressionSignals: frame.expressionSignals || { available: false, faceCount: frame.faceSignals?.count || 0, smilingFaceCount: 0, meanSmileProbability: null },
        // Motion, flashes and camera pans can raise frame difference without a cut.
        // A higher threshold avoids shrinking valid action-shot intervals.
        sceneChange: frameDifference >= 0.30,
        predictions: topPredictions,
        animeEvidence,
        emotionPredictions,
        actionPredictions,
        actionEvidenceType: "single-frame CLIP combat cue; not temporal action recognition",
        emotionEvidenceType: "CLIP visual similarity; verify with temporal and dialogue context",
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
      note: `Analyzed ${results.length} readable frames and skipped ${frameFailures.length} unreadable samples. Android frame limits are 12 (reported memory <=2 GB), 160 (<=4 GB), 192 (<=6 GB) and 224 (>6 GB); when Android WebView hides deviceMemory, Friday assumes the conservative 4 GB tier. For a 30-minute video this means at most 160 frames (about 11.25 seconds apart) on that default tier, or 224 frames (about 8.0 seconds apart) on a reported >6 GB tier. Desktop limits are 12, 40 and 64 frames by reported memory tier. Frames are processed serially, so analysis time depends heavily on the phone and model runtime; no completion-time guarantee is possible without device benchmarks. Android frame extraction uses on-device ML Kit face localization; browser analysis uses FaceDetector only when that API exists. Both supply face boxes only—not emotion, tears, eye gaze or lip movement. Audio/dialogue emotion analysis, temporal action recognition and story understanding are not implemented in this visual analyzer. Scores are normalized shares of CLIP prompt similarity with a relative category margin; they are not calibrated probabilities or real-world confidence percentages. Hybrid mode runs visual inference locally and uses cached model files when available; deviceMemory is only an estimate, not free RAM.`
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
