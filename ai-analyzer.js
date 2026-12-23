
import { pipeline, env } from "@huggingface/transformers";

// Friday AI Scene Analyzer 4.0
env.allowLocalModels = false;
env.useBrowserCache = true;

let aiModel = null;

const SCENE_LABELS = [
  "romantic anime scene with two characters showing love",
  "sad anime scene with crying or heartbreak",
  "anime fight scene with action and combat",
  "funny anime scene with comedy and humorous expressions",
  "peaceful anime scenery with beautiful backgrounds",
  "dramatic anime scene with emotional expressions"
];

const STYLE_NAMES = {
  romantic: "romantic anime scene with two characters showing love",
  sad: "sad anime scene with crying or heartbreak",
  fight: "anime fight scene with action and combat",
  comedy: "funny anime scene with comedy and humorous expressions"
};

async function loadAI(onProgress = () => {}) {
  if (aiModel) return aiModel;

  onProgress("AI model download ho raha hai...");

  aiModel = await pipeline(
    "zero-shot-image-classification",
    "Xenova/clip-vit-base-patch32",
    {
      progress_callback: (progress) => {
        if (progress.status === "progress") {
          onProgress(
            `AI model download: ${Math.round(progress.progress || 0)}%`
          );
        }
      }
    }
  );

  onProgress("AI model ready hai.");
  return aiModel;
}

function waitForEvent(target, eventName) {
  return new Promise((resolve, reject) => {
    const onSuccess = () => {
      cleanup();
      resolve();
    };

    const onError = () => {
      cleanup();
      reject(new Error("Video frame load nahi ho paya."));
    };

    const cleanup = () => {
      target.removeEventListener(eventName, onSuccess);
      target.removeEventListener("error", onError);
    };

    target.addEventListener(eventName, onSuccess, { once: true });
    target.addEventListener("error", onError, { once: true });
  });
}

async function captureFrame(video, canvas, time) {
  video.currentTime = time;
  await waitForEvent(video, "seeked");

  const context = canvas.getContext("2d");
  context.drawImage(video, 0, 0, 224, 224);

  return canvas.toDataURL("image/jpeg", 0.75);
}

export async function analyzeVideoScenes(
  videoFile,
  style = "romantic",
  onProgress = () => {}
) {
  if (!(videoFile instanceof File)) {
    throw new Error("Pehle video file select karein.");
  }

  if (!STYLE_NAMES[style]) {
    throw new Error("Editing style sahi select karein.");
  }

  const classifier = await loadAI(onProgress);

  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";

  const videoURL = URL.createObjectURL(videoFile);
  video.src = videoURL;

  try {
    onProgress("Video information read ho rahi hai...");

    await waitForEvent(video, "loadedmetadata");
    await video.play().catch(() => {});

    video.pause();

    const duration = video.duration;

    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error("Video duration read nahi hui.");
    }

    const canvas = document.createElement("canvas");
    canvas.width = 224;
    canvas.height = 224;

    const interval = Math.max(2, duration / 20);
    const scenes = [];

    const totalFrames = Math.min(
      20,
      Math.ceil(duration / interval)
    );

    for (let i = 0; i < totalFrames; i++) {
      const time = Math.min(
        i * interval,
        Math.max(0, duration - 0.1)
      );

      onProgress(
        `Scene ${i + 1}/${totalFrames} analyze ho raha hai...`
      );

      const image = await captureFrame(video, canvas, time);

      const predictions = await classifier(image, SCENE_LABELS);

      const best = predictions.reduce((a, b) =>
        a.score > b.score ? a : b
      );

      const stylePrediction = predictions.find(
        item => item.label === STYLE_NAMES[style]
      );

      scenes.push({
        time,
        label: best.label,
        score: best.score,
        matchesSelectedStyle:
          best.label === STYLE_NAMES[style],
        selectedStyleScore: stylePrediction?.score ?? 0
      });
    }

    const selectedScenes = scenes
      .filter(scene => scene.matchesSelectedStyle)
      .sort((a, b) => b.score - a.score);

    onProgress("AI scene analysis complete.");

    return {
      duration,
      style,
      totalScenesAnalyzed: scenes.length,
      scenes,
      selectedScenes
    };
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(videoURL);
  }
}
