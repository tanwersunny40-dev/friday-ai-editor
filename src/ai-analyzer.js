import { pipeline, env } from "@huggingface/transformers";

// Cache downloaded model files for later runs.
env.allowLocalModels = false;
env.useBrowserCache = true;

const LABELS = [
  { key: "romantic", text: "an anime scene showing a romantic couple, love, affection or a tender moment" },
  { key: "sad", text: "an emotional sad anime scene showing crying, loneliness or heartbreak" },
  { key: "fight", text: "an intense anime action fight scene with combat, attack or battle" },
  { key: "comedy", text: "a funny anime scene showing comedy, surprise or exaggerated expressions" },
  { key: "other", text: "an ordinary anime scene with no clear romance, sadness, fight or comedy" }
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
  // Android WebView can dispatch "seeked" before the new frame is actually
  // available to canvas. Wait for the compositor when supported.
  if (typeof video.requestVideoFrameCallback === "function") {
    await new Promise((resolve) => {
      let timer;
      const finish = () => {
        clearTimeout(timer);
        resolve();
      };
      timer = setTimeout(finish, 8000);
      video.requestVideoFrameCallback(finish);
    });
  } else {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }
}

async function seek(video, time) {
  if (Math.abs(video.currentTime - time) >= 0.04 || video.readyState < 2) {
    const finished = waitForEvent(video, "seeked", 30000);
    try {
      video.currentTime = time;
    } catch (error) {
      throw new Error("Video seek failed: " + (error?.message || error));
    }
    await finished;
  }
  if (video.readyState < 2) await waitForEvent(video, "loadeddata", 30000);
  await waitForPresentedFrame(video);
}

async function captureFrame(video, time) {
  await seek(video, time);
  if (!video.videoWidth || !video.videoHeight || video.readyState < 2) {
    throw new Error(mediaError(video));
  }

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
  const video = options.videoElement || document.createElement("video");
  const ownsVideo = !options.videoElement;
  const objectUrl = ownsVideo ? URL.createObjectURL(file) : null;
  const previousTime = video.currentTime || 0;
  const wasPlaying = !video.paused;
  video.pause();
  if (ownsVideo) {
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;
    video.style.cssText = "position:fixed;left:-10000px;top:0;width:2px;height:2px;opacity:0;pointer-events:none";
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
    // Denser sampling on capable phones, with a strict mobile memory cap.
    const memory = Number(navigator.deviceMemory) || 4;
    const frameLimit = memory <= 2 ? 8 : memory <= 4 ? 14 : 24;
    const frameCount = Math.min(frameLimit, Math.max(8, Math.ceil(video.duration / 12)));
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
      const styleScores = scored.filter((item) => item.category !== "other")
        .sort((a, b) => b.score - a.score);
      const bestStyle = styleScores[0];
      const otherScore = scored.find((item) => item.category === "other")?.score || 0;
      const matched = bestStyle && bestStyle.score > otherScore
        ? LABELS.find((item) => item.key === bestStyle.category)
        : LABELS[4];
      const selectedScore = matched.key === "other" ? otherScore : bestStyle.score;

      results.push({
        time,
        category: matched.key,
        label: matched.text,
        score: Number(selectedScore || 0),
        frameDifference: Number(frameDifference.toFixed(4)),
        sceneChange: frameDifference >= 0.18,
        predictions: scored.slice().sort((a, b) => b.score - a.score).slice(0, 5).map((item) => ({
          label: item.label,
          category: item.category,
          score: Number(item.score || 0)
        }))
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
      note: "Mobile visual scan: analyzes up to 24 evenly spaced frames based on the device memory hint, compares four styles and estimates visual changes. This is frame-based classification, not dialogue, plot, facial-emotion-over-time or full-motion understanding."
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
