import { pipeline, env } from "@huggingface/transformers";

// Cache downloaded model files for later runs.
env.allowLocalModels = false;
env.useBrowserCache = true;

// Multiple visual descriptions per style reduce dependence on one wording.
// This is still image classification, not full story or motion understanding.
const LABELS = [
  { key: "romantic", text: "anime romance scene with two characters showing love, affection or a tender intimate moment" },
  { key: "romantic", text: "anime couple sharing a shy smile, blushing, holding hands or a warm emotional connection" },
  { key: "romantic", text: "beautiful anime romantic moment with a couple embracing, confessing love or looking at each other affectionately" },
  { key: "sad", text: "sad emotional anime moment with tears, crying, grief, heartbreak or visible loneliness" },
  { key: "sad", text: "anime character looking devastated, isolated, grieving or saying goodbye in a tragic scene" },
  { key: "sad", text: "heartbreaking anime scene showing loss, despair, emotional pain or a character crying" },
  { key: "fight", text: "anime battle with characters punching, kicking, clashing, attacking or defending" },
  { key: "fight", text: "high energy anime combat scene with weapons, superpowers, explosions or action movement" },
  { key: "fight", text: "dynamic anime fight scene showing a physical clash, combat stance, impact or characters dodging attacks" },
  { key: "comedy", text: "funny anime moment with exaggerated facial expressions, slapstick, surprise or humorous reaction" },
  { key: "comedy", text: "anime comedy scene with a silly mistake, awkward situation, playful teasing or funny expression" },
  { key: "comedy", text: "humorous anime scene with a character making a ridiculous face, reacting in shock or behaving playfully" },
  { key: "other", text: "ordinary anime dialogue, travel, establishing shot or quiet scene without a strong emotional event" },
  { key: "other", text: "anime character standing, walking or talking in a neutral scene without romance, sadness, comedy or combat" },
  { key: "other", text: "calm anime landscape, background scenery or everyday moment with no clear emotional or action event" }
];

let classifierPromise;

function getClassifier(onProgress) {
  if (!classifierPromise) {
    classifierPromise = pipeline(
      "zero-shot-image-classification",
      "Xenova/clip-vit-base-patch32",
      {
        progress_callback: (event) => {
          if (event && typeof event.progress === "number") onProgress?.(event);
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
    return { image, sample };
  } catch (error) {
    throw new Error("Could not capture decoded video frame: " + (error?.message || error));
  }
}

export async function analyzeScenes(file, options = {}) {
  const onProgress = options.onProgress || (() => {});
  // Analyze with an isolated element so preview playback/controls cannot race
  // with frame seeking on Android browsers.
  const video = document.createElement("video");
  const ownsVideo = true;
  const objectUrl = ownsVideo ? URL.createObjectURL(file) : null;
  const previousTime = video.currentTime || 0;
  const wasPlaying = !video.paused;
  video.pause();
  if (ownsVideo) {
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;
    // This is a local object URL, so CORS mode is unnecessary. Keeping the
    // decoder surface inside the viewport also avoids mobile browsers treating
    // a fully off-screen, 2px video as a low-priority media element.
    video.style.cssText = "position:fixed;left:0;top:0;width:320px;height:180px;opacity:0.01;pointer-events:none;z-index:-1";
    document.body.appendChild(video);
    video.src = objectUrl;
    video.load();
  }

  try {
    if (video.readyState < 1) await waitForEvent(video, "loadedmetadata");
    if (!Number.isFinite(video.duration) || video.duration <= 0) {
      throw new Error("Video duration is invalid.");
    }
    await waitForEvent(video, "loadeddata");

    const classifier = await getClassifier(onProgress);
    // Adaptive sampling: scan long videos more densely while keeping a hard
    // cap for Android memory. The classifier processes one frame at a time.
    const memory = Number(navigator.deviceMemory) || 4;
    // Use denser sampling on capable phones so short emotional scenes are
    // less likely to fall between sampled frames. Keep conservative caps
    // for lower-memory Android devices.
    // CLIP inference is the slowest part on Android. Earlier sampling could
    // run up to 96 separate model inferences on a 30-minute video. Keep the
    // scan bounded so analysis finishes in a practical time on phones.
    const frameLimit = memory <= 2 ? 10 : memory <= 4 ? 16 : memory <= 6 ? 24 : 64;
    const targetInterval = memory <= 2 ? 180 : memory <= 4 ? 90 : memory <= 6 ? 45 : 15;
    const frameCount = Math.min(frameLimit, Math.max(8, Math.ceil(video.duration / targetInterval)));
    const results = [];
    let previousSample = null;

    for (let i = 0; i < frameCount; i++) {
      const time = Math.min(Math.max(0.05, video.duration - 0.15),
        (video.duration * (i + 0.5)) / frameCount);
      onProgress({ stage: "frames", current: i + 1, total: frameCount });

      const frame = await captureFrame(video, time);
      let frameDifference = 0;
      if (previousSample && previousSample.length === frame.sample.length) {
        let totalDifference = 0;
        for (let pixel = 0; pixel < frame.sample.length; pixel++) {
          totalDifference += Math.abs(frame.sample[pixel] - previousSample[pixel]);
        }
        frameDifference = totalDifference / frame.sample.length / 255;
      }
      previousSample = frame.sample;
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
      const styleScores = [...categoryScores.entries()]
        .filter(([category]) => category !== "other")
        .sort((a, b) => b[1] - a[1]);
      const bestStyle = styleScores[0];
      const otherScore = categoryScores.get("other") || 0;
      // Require a useful share of the combined visual score and a clear
      // lead over neutral footage; ambiguous frames remain unclassified.
      // These are similarity-score aggregates, not calibrated probabilities.
      const matchedCategory = bestStyle && bestStyle[1] >= 0.24 &&
        bestStyle[1] > otherScore + 0.04 ? bestStyle[0] : "other";
      const selectedScore = matchedCategory === "other" ? otherScore : bestStyle[1];
      const topPredictions = [...categoryScores.entries()]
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
        frameDifference: Number(frameDifference.toFixed(4)),
        sceneChange: frameDifference >= 0.18,
        predictions: topPredictions
      });
    }

    const totals = { romantic: 0, sad: 0, fight: 0, comedy: 0, other: 0 };
    for (const item of results) totals[item.category] += item.score;

    const ranking = Object.entries(totals)
      .filter(([key]) => key !== "other")
      .sort((a, b) => b[1] - a[1])
      .map(([category, score]) => ({
        category,
        score: Math.round((score / frameCount) * 100)
      }));

    return {
      model: "CLIP zero-shot image classification",
      framesAnalyzed: frameCount,
      scenes: results,
      ranking,
      note: `Improved visual matching: analyzed ${frameCount} evenly spaced frames (up to 64 on devices reporting more than 6 GB memory) with multiple descriptions per style. Category scores combine all matching descriptions and require a lead over neutral scenes to reduce one-prompt false matches. Sampling remains bounded for Android CPU and memory limits, so very short scenes may still be missed. The model still does not understand dialogue, plot, facial emotion over time or full-motion action. In the Android APK this inference runs locally inside the app WebView using the phone CPU; it is not a dedicated native neural accelerator. Scores are visual similarity estimates, not probabilities; review selected moments.`
    };
  } finally {
    if (ownsVideo) {
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.remove();
      URL.revokeObjectURL(objectUrl);
    } else {
      try {
        video.currentTime = previousTime;
        if (wasPlaying) await video.play();
      } catch {
        // Keep the user's preview usable even if restoring playback is blocked.
      }
    }
  }
}
