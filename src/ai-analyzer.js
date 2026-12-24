import { pipeline, env } from "@huggingface/transformers";

// Keep downloaded model files in the browser cache for later offline use.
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
          if (event && typeof event.progress === "number") {
            onProgress?.(event);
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

function seek(video, time) {
  return new Promise((resolve, reject) => {
    const done = () => {
      cleanup();
      resolve();
    };
    const fail = () => {
      cleanup();
      reject(new Error("Could not read a video frame."));
    };
    const cleanup = () => {
      video.removeEventListener("seeked", done);
      video.removeEventListener("error", fail);
    };
    video.addEventListener("seeked", done, { once: true });
    video.addEventListener("error", fail, { once: true });
    video.currentTime = time;
  });
}

async function captureFrame(video, time) {
  await seek(video, time);
  const canvas = document.createElement("canvas");
  const maxWidth = 448;
  const scale = Math.min(1, maxWidth / video.videoWidth);
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const context = canvas.getContext("2d", { willReadFrequently: false });
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.82);
}

export async function analyzeScenes(file, options = {}) {
  const onProgress = options.onProgress || (() => {});
  const video = document.createElement("video");
  const objectUrl = URL.createObjectURL(file);
  video.preload = "auto";
  video.muted = true;
  video.playsInline = true;
  video.src = objectUrl;

  try {
    await new Promise((resolve, reject) => {
      video.onloadedmetadata = resolve;
      video.onerror = () => reject(new Error("Video metadata could not be loaded."));
    });

    if (!Number.isFinite(video.duration) || video.duration <= 0) {
      throw new Error("Video duration is invalid.");
    }

    const classifier = await getClassifier(onProgress);
    const frameCount = Math.min(16, Math.max(4, Math.ceil(video.duration / 8)));
    const results = [];

    for (let i = 0; i < frameCount; i++) {
      const time = Math.min(
        Math.max(0, video.duration - 0.15),
        (video.duration * (i + 0.5)) / frameCount
      );
      onProgress({ stage: "frames", current: i + 1, total: frameCount });

      const image = await captureFrame(video, time);
      const predictions = await classifier(image, LABELS.map((item) => item.text));
      const best = predictions[0];
      const matched = LABELS.find((item) => item.text === best.label) || LABELS[4];

      results.push({
        time,
        category: matched.key,
        label: matched.text,
        score: Number(best.score || 0),
        predictions: predictions.slice(0, 3).map((item) => ({
          label: item.label,
          score: Number(item.score || 0)
        }))
      });
    }

    const totals = { romantic: 0, sad: 0, fight: 0, comedy: 0, other: 0 };
    for (const item of results) totals[item.category] += item.score;

    const ranked = Object.entries(totals)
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
      ranking: ranked,
      note: "Frame-level visual classification. It may misread context and is not a perfect anime/story understanding model."
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
