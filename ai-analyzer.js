
import { pipeline, env } from "@huggingface/transformers";

env.allowLocalModels = false;
env.allowRemoteModels = true;
env.useBrowserCache = true;

let classifierPromise = null;

const STYLE_PROMPTS = {
  romantic: [
    "a romantic anime scene showing love between two characters",
    "a tender emotional anime couple scene",
    "a beautiful anime sunset with a romantic atmosphere"
  ],

  sad: [
    "a sad anime character crying",
    "an emotional anime scene showing loneliness",
    "a melancholic anime scene in the rain"
  ],

  fight: [
    "an intense anime fight scene",
    "anime characters battling with powerful attacks",
    "a dramatic anime action scene"
  ],

  comedy: [
    "a funny anime scene with exaggerated expressions",
    "anime characters laughing together",
    "a silly anime comedy moment"
  ]
};

function report(onProgress, message) {
  try {
    onProgress(message);
  } catch (error) {
    console.warn("Progress callback error:", error);
  }
}

async function getClassifier(onProgress) {
  if (!classifierPromise) {
    classifierPromise = pipeline(
      "zero-shot-image-classification",
      "Xenova/clip-vit-base-patch32",
      {
        progress_callback: (progress) => {
          if (
            progress.status === "progress" &&
            Number.isFinite(progress.progress)
          ) {
            report(
              onProgress,
              `Downloading AI model: ${Math.round(progress.progress)}%`
            );
          } else if (progress.status === "done") {
            report(onProgress, "AI model file loaded.");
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

function waitForEvent(video, eventName, timeout = 15000) {
  return new Promise((resolve, reject) => {
    let timer;

    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener(eventName, success);
      video.removeEventListener("error", failure);
    };

    const success = () => {
      cleanup();
      resolve();
    };

    const failure = () => {
      cleanup();
      reject(new Error("Video loading or seeking failed."));
    };

    timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Video ${eventName} timed out.`));
    }, timeout);

    video.addEventListener(eventName, success, { once: true });
    video.addEventListener("error", failure, { once: true });
  });
}

async function seekTo(video, time) {
  if (
    Math.abs(video.currentTime - time) < 0.05 &&
    video.readyState >= 2
  ) {
    return;
  }

  const pending = waitForEvent(video, "seeked");
  video.currentTime = time;
  await pending;
}

function getClipStart(time, duration, clipLength) {
  return Math.max(
    0,
    Math.min(time - clipLength / 2, duration - clipLength)
  );
}

function rankScenes(scenes, minimumGap = 3) {
  const ranked = [...scenes].sort(
    (a, b) => b.score - a.score
  );

  const selected = [];

  for (const scene of ranked) {
    const overlaps = selected.some(
      (item) =>
        Math.abs(item.start - scene.start) < minimumGap
    );

    if (!overlaps) {
      selected.push(scene);
    }

    if (selected.length >= 20) break;
  }

  return selected.sort((a, b) => a.start - b.start);
}

export async function analyzeVideoScenes(
  file,
  style,
  onProgress = () => {}
) {
  if (!file || typeof file.size !== "number" || file.size <= 0) {
    throw new Error("Please select a valid video.");
  }

  if (!STYLE_PROMPTS[style]) {
    throw new Error(
      "Invalid editing style. Use romantic, sad, fight or comedy."
    );
  }

  let video;
  let videoURL;

  try {
    report(onProgress, "Loading AI model...");

    const classifier = await getClassifier(onProgress);

    video = document.createElement("video");
    videoURL = URL.createObjectURL(file);

    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;
    video.src = videoURL;

    if (video.readyState < 1) {
      await waitForEvent(video, "loadedmetadata");
    }

    const duration = video.duration;

    if (!Number.isFinite(duration) || duration < 3) {
      throw new Error("Video must be at least 3 seconds long.");
    }

    const canvas = document.createElement("canvas");

    canvas.width = 224;
    canvas.height = 224;

    const context = canvas.getContext("2d");

    if (!context) {
      throw new Error("Could not create video analysis canvas.");
    }

    // Low-memory sampling: maximum 24 frames.
    const sampleCount = Math.min(
      24,
      Math.max(8, Math.ceil(duration / 45))
    );

    const interval = duration / sampleCount;
    const clipLength = Math.min(3, duration);
    const scenes = [];

    for (let i = 0; i < sampleCount; i++) {
      const time = Math.min(
        duration - 0.1,
        (i + 0.5) * interval
      );

      report(
        onProgress,
        `Analysing scene ${i + 1}/${sampleCount}...`
      );

      await seekTo(video, time);

      context.drawImage(
        video,
        0,
        0,
        canvas.width,
        canvas.height
      );

      const predictions = await classifier(
        canvas,
        STYLE_PROMPTS[style]
      );

      if (!Array.isArray(predictions) || predictions.length === 0) {
        continue;
      }

      const best = predictions.reduce((current, item) =>
        item.score > current.score ? item : current
      );

      const start = getClipStart(
        time,
        duration,
        clipLength
      );

      scenes.push({
        start,
        end: Math.min(duration, start + clipLength),
        time,
        score: Number(best.score) || 0,
        label: best.label || "unknown",
        style
      });
    }

    if (scenes.length === 0) {
      throw new Error("AI could not identify any scenes.");
    }

    const selectedScenes = rankScenes(scenes);

    report(
      onProgress,
      `Analysis complete. ${selectedScenes.length} scenes selected.`
    );

    return {
      duration,
      style,
      scenes,
      selectedScenes,
      model: "Xenova/clip-vit-base-patch32"
    };

  } catch (error) {
    console.error("Friday AI Analyzer:", error);

    throw new Error(
      error.message || "Video analysis failed."
    );

  } finally {
    if (video) {
      video.pause();
      video.removeAttribute("src");
      video.load();
    }

    if (videoURL) {
      URL.revokeObjectURL(videoURL);
    }
  }
}
