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
  { key: "romantic", text: "anime characters expressing affection through a gentle touch, caring gesture, intimate conversation or joyful reunion" },
  { key: "romantic", text: "anime romantic moment focused on a couple, mutual affection, a date, a proposal or a tender embrace" },
  // Sad: detect visual grief cues, not only visible tears.
  { key: "sad", text: "sad emotional anime moment with tears, crying, grief, heartbreak or visible loneliness" },
  { key: "sad", text: "anime character looking devastated, isolated, grieving or saying goodbye in a tragic scene" },
  { key: "sad", text: "heartbreaking anime scene showing loss, despair, emotional pain or a character crying" },
  { key: "sad", text: "melancholy anime scene with a lonely character, rain, a farewell, regret or a painful memory" },
  { key: "sad", text: "anime character grieving after a loss, sitting alone, hiding tears or looking emotionally broken" },
  { key: "sad", text: "anime farewell scene with separation, mourning, regret, hopelessness or a character comforting someone in pain" },
  // Fight: distinguish active combat poses and impacts from ordinary dramatic close-ups.
  { key: "fight", text: "anime battle with characters punching, kicking, clashing, attacking or defending" },
  { key: "fight", text: "high energy anime combat scene with weapons, superpowers, explosions or action movement" },
  { key: "fight", text: "dynamic anime fight scene showing a physical clash, combat stance, impact or characters dodging attacks" },
  { key: "fight", text: "anime action battle with speed lines, energy blasts, sword clashes, martial arts or a visible attack impact" },
  { key: "fight", text: "anime characters in active hand to hand combat, exchanging blows, blocking, kicking or grappling" },
  { key: "fight", text: "anime battlefield with a clear attack, defensive move, weapon strike, magical projectile or physical collision" },
  // Comedy: include chibi reactions and slapstick visual gags.
  { key: "comedy", text: "funny anime moment with exaggerated facial expressions, slapstick, surprise or humorous reaction" },
  { key: "comedy", text: "anime comedy scene with a silly mistake, awkward situation, playful teasing or funny expression" },
  { key: "comedy", text: "humorous anime scene with a character making a ridiculous face, reacting in shock or behaving playfully" },
  { key: "comedy", text: "anime gag with chibi expressions, comic embarrassment, a pratfall or an exaggerated reaction" },
  { key: "comedy", text: "anime character making a silly face, being flustered, embarrassed, confused or caught in a funny situation" },
  { key: "comedy", text: "anime slapstick scene with a harmless mishap, playful argument, comic surprise or humorous misunderstanding" },
  { key: "other", text: "ordinary anime dialogue, travel, establishing shot or quiet scene without a strong emotional event" },
  { key: "other", text: "anime character standing, walking or talking in a neutral scene without romance, sadness, comedy or combat" },
  { key: "other", text: "calm anime landscape, background scenery or everyday moment with no clear emotional or action event" },
  { key: "other", text: "anime scene with neutral conversation, routine activity or a character posing without a clear emotional action" },
  { key: "other", text: "anime scene showing ordinary exposition, a quiet establishing shot or characters talking calmly" },
  { key: "other", text: "anime scenery, walking, travel, school or daily life without a clear emotional or action highlight" }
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
    return { image, sample, visualStats: measureVisualStats(pixels, canvas.width, canvas.height) };
  } catch (error) {
    throw new Error("Could not capture decoded video frame: " + (error?.message || error));
  }
}

function measureVisualStats(pixels, width, height) {
  let brightness = 0, brightnessSquared = 0, saturation = 0, warmth = 0, count = 0;
  const total = width * height;
  const step = Math.max(1, Math.floor(total / 900));
  for (let pixel = 0; pixel < total; pixel += step) {
    const offset = pixel * 4;
    const red = pixels[offset] / 255, green = pixels[offset + 1] / 255, blue = pixels[offset + 2] / 255;
    const high = Math.max(red, green, blue), low = Math.min(red, green, blue);
    const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    brightness += luminance; brightnessSquared += luminance * luminance;
    saturation += high <= 0 ? 0 : (high - low) / high;
    warmth += red - blue; count++;
  }
  const mean = count ? brightness / count : 0.5;
  return { brightness: Number(mean.toFixed(4)), saturation: Number((count ? saturation / count : 0.3).toFixed(4)), contrast: Number(Math.sqrt(Math.max(0, (count ? brightnessSquared / count : 0.25) - mean * mean)).toFixed(4)), warmth: Number((count ? warmth / count : 0).toFixed(4)) };
}
// Validate the Android bridge payload before allocating an Image/decoder.
// Native bridge results are untrusted: reject empty, oversized, malformed or
// non-JPEG data with a useful error instead of passing it to image.decode().
export function validateNativeJpegBase64(payload) {
  if (typeof payload !== "string" || !payload.trim()) {
    throw new Error("Android returned an empty frame. Try selecting the video again.");
  }
  const value = payload.trim().replace(/^data:image\\/jpeg;base64,/i, "");
  if (value.length > 20 * 1024 * 1024) {
    throw new Error("Android returned an unusually large frame. Frame analysis was stopped to protect phone memory.");
  }
  if (value.length < 16 || value.length % 4 === 1 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(value) ||
      /=/.test(value.slice(0, -2))) {
    throw new Error("Android returned malformed JPEG frame data. Retry analysis or reopen the video.");
  }
  let bytes;
  try {
    const binary = atob(value);
    if (binary.length < 4) throw new Error("too short");
    bytes = [binary.charCodeAt(0), binary.charCodeAt(1),
      binary.charCodeAt(binary.length - 2), binary.charCodeAt(binary.length - 1)];
  } catch {
    throw new Error("Android returned invalid base64 frame data. Retry analysis.");
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 ||
      bytes[2] !== 0xff || bytes[3] !== 0xd9) {
    throw new Error("Android frame data is not a complete JPEG image. The native frame extractor may have returned truncated data.");
  }
  return value;
}

async function captureNativeFrame(base64) {
  const validatedBase64 = validateNativeJpegBase64(base64);
  const image = new Image();
  image.src = "data:image/jpeg;base64," + validatedBase64;
  try {
    await image.decode();
  } catch (error) {
    throw new Error("Android JPEG passed basic validation but could not be decoded: " + (error?.message || error));
  }
  if (!image.naturalWidth || !image.naturalHeight ||
      image.naturalWidth > 16384 || image.naturalHeight > 16384 ||
      image.naturalWidth * image.naturalHeight > 40000000) {
    throw new Error("Android returned invalid or excessively large frame dimensions.");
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
  return { image: "data:image/jpeg;base64," + validatedBase64, sample, visualStats: measureVisualStats(pixels, canvas.width, canvas.height) };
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
    // Android WebView may not expose deviceMemory. Avoid silently using
    // the low sampling tier when the value is absent on a capable phone.
    // Android WebView often omits deviceMemory. Use a conservative default
    // rather than assuming the phone has 8 GB free; reported RAM is not free RAM.
    const memory = Number.isFinite(reportedMemory) && reportedMemory > 0
      ? reportedMemory
      : 4;
    // CLIP inference runs on the phone CPU. Keep a bounded frame budget to
    // avoid WebView out-of-memory failures, but sample more densely on Android
    // devices with a reported 4 GB+ memory tier. deviceMemory is a browser
    // estimate, not free RAM; therefore the increase is deliberately modest.
    // Each frame evaluates multiple descriptions and is classified serially.
    const frameLimit = isAndroid
      ? (memory <= 2 ? 10 : memory <= 4 ? 48 : 56)
      : (memory <= 2 ? 12 : memory <= 4 ? 24 : 32);
    // The user's Android target has 8 GB physical RAM, but WebView commonly
    // reports a 4 GB deviceMemory tier. Raise that tier modestly to 40 frames:
    // inference is serial and each decoded frame is released after scoring,
    // so this improves long-video coverage without retaining a large frame batch.
    // Lower-memory phones keep the conservative 10-frame cap.
    const targetInterval = memory <= 2 ? 180 : memory <= 4 ? 36 : memory <= 6 ? 36 : 30;
    const frameCount = Math.min(frameLimit, Math.max(8, Math.ceil(videoDuration / targetInterval)));
    const results = [];
    let previousSample = null;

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
        onProgress({
          stage: "frames",
          current: i + 1,
          total: frameCount,
          warning: "Skipped an unreadable frame at " + time.toFixed(1) + " seconds."
        });
        continue;
      }
      checkCancelled(options);
      let frameDifference = 0;
      if (previousSample && previousSample.length === frame.sample.length) {
        let totalDifference = 0;
        for (let pixel = 0; pixel < frame.sample.length; pixel++) {
          totalDifference += Math.abs(frame.sample[pixel] - previousSample[pixel]);
        }
        frameDifference = totalDifference / frame.sample.length / 255;
      }
      previousSample = frame.sample;
      onProgress({ stage: "classify", current: i + 1, total: frameCount });
      const predictions = await withTimeout(classifier(frame.image, LABELS.map((item) => item.text)), 45000, "AI frame classification");
      checkCancelled(options);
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
      const styleScores = [...categoryScores.entries()]
        .filter(([category]) => category !== "other")
        .sort((a, b) => b[1] - a[1]);
      const bestStyle = styleScores[0];
      const otherScore = categoryScores.get("other") || 0;
      // Require a useful share of the combined visual score and a clear
      // lead over neutral footage; ambiguous frames remain unclassified.
      // These are similarity-score aggregates, not calibrated probabilities.
      // A fixed 0.24 floor rejected many valid frames. Use a lower
      // floor plus a relative lead over neutral descriptions instead.
      const matchedCategory = bestStyle && bestStyle[1] >= 0.14 &&
        bestStyle[1] > otherScore + 0.015 ? bestStyle[0] : "other";
      const selectedScore = matchedCategory === "other" ? otherScore : bestStyle[1];
      const topPredictions = [...categoryScores.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([category, score]) => ({
          label: category,
          category,
          score: Number(score || 0)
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
        score: Number(selectedScore || 0),
        frameDifference: Number(frameDifference.toFixed(4)),
        visualStats: frame.visualStats,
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
      const previous = rawCategories[index - 1] || "other";
      const next = rawCategories[index + 1] || "other";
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
    for (let index = 1; index < results.length - 1; index++) {
      const item = results[index];
      const previous = results[index - 1];
      const next = results[index + 1];
      if (previous.category === next.category && previous.category !== "other" &&
          item.category === "other" && item.score < 0.24) {
        const supported = item.predictions.find((prediction) => prediction.category === previous.category);
        if (supported && supported.score >= 0.10) {
          item.category = previous.category;
          item.label = previous.category;
          item.score = supported.score;
          item.temporalRecovered = true;
        }
      }
    }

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
      const samplingHalfWindow = videoDuration / Math.max(1, frameCount);
      const segmentStart = Math.max(
        item.time - samplingHalfWindow / 2,
        previous ? (previous.time + item.time) / 2 : 0
      );
      const segmentEnd = Math.min(
        item.time + samplingHalfWindow / 2,
        next ? (item.time + next.time) / 2 : videoDuration
      );
      item.segmentStart = Math.max(0, Math.min(videoDuration, segmentStart));
      item.segmentEnd = Math.max(item.segmentStart, Math.min(videoDuration, segmentEnd));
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
        const keys = ["brightness", "saturation", "contrast", "warmth"];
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
      if (activeBeat && activeBeat.category === item.category) {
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
      model: "CLIP multi-prompt anime scene classification with temporal consistency filtering",
      framesAnalyzed: results.length,
      skippedFrames: frameFailures.length,
      scenes: results,
      visualBeats,
      ranking,
      note: `Analyzed ${results.length} readable frames and skipped ${frameFailures.length} unreadable samples from ${frameCount} attempts using six descriptions per style, per-prompt support signals, temporal consistency filtering and adjacent-sample sequence grouping. On Android, sampling is capped at 10–56 frames depending on the browser-reported memory tier; the common 4 GB WebView tier can analyze up to 48 frames. Hybrid mode downloads the model when online, performs inference locally on the phone, and reuses the browser cache when available offline; it does not send video frames to a cloud AI service. Browser-reported deviceMemory is only an estimate; speed and free RAM vary. Sparse sampling can still miss short moments. This model classifies still images: it does not understand dialogue, plot, emotion over time or full-motion action. In the Android APK inference runs in the app WebView on the phone CPU, not a dedicated native AI accelerator. Scores are visual similarity estimates, not probabilities; review selected moments.`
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
