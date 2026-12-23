import { pipeline, env } from "@huggingface/transformers";

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.numThreads = 1;

let modelPromise = null;

const SCENE_LABELS = [
  "romantic anime scene with two characters showing love",
  "sad anime scene with crying or heartbreak",
  "anime fight scene with action and combat",
  "funny anime scene with comedy and humorous expressions",
  "peaceful anime scenery with beautiful backgrounds",
  "dramatic anime scene with emotional expressions"
];

const STYLE_MAP = {
  romantic: "romantic anime scene with two characters showing love",
  sad: "sad anime scene with crying or heartbreak",
  fight: "anime fight scene with action and combat",
  comedy: "funny anime scene with comedy and humorous expressions"
};

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw new DOMException("Scene analysis cancelled.", "AbortError");
  }
}

function getFrameBudget(requestedDuration) {
  const mem = navigator.deviceMemory || 8;
  const isAndroid = /Android/i.test(navigator.userAgent || "");
  const baseCap = isAndroid ? (mem >= 8 ? 64 : 40) : 80;
  if (requestedDuration === "180") return Math.min(baseCap, 64);
  return baseCap;
}

async function loadAI(onProgress = () => {}, signal) {
  throwIfAborted(signal);
  if (!modelPromise) {
    onProgress("AI model download ho raha hai...");
    modelPromise = pipeline(
      "zero-shot-image-classification",
      "Xenova/clip-vit-base-patch32",
      {
        progress_callback: (p) => {
          if (signal?.aborted) return;
          if (p.status === "progress") {
            onProgress(`AI model download: ${Math.round(p.progress || 0)}%`);
          }
        }
      }
    ).catch((err) => {
      modelPromise = null;
      throw err;
    });
  }
  const classifier = await modelPromise;
  throwIfAborted(signal);
  onProgress("AI model ready hai.");
  return classifier;
}

function waitForEvent(target, eventName, timeoutMs = 12000, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Scene analysis cancelled.", "AbortError"));
      return;
    }

    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Video ${eventName} timeout.`));
    }, timeoutMs);

    const onSuccess = () => {
      cleanup();
      resolve();
    };

    const onError = () => {
      cleanup();
      reject(new Error("Video frame load nahi ho paya."));
    };

    const onAbort = () => {
      cleanup();
      reject(new DOMException("Scene analysis cancelled.", "AbortError"));
    };

    const cleanup = () => {
      clearTimeout(timer);
      target.removeEventListener(eventName, onSuccess);
      target.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };

    target.addEventListener(eventName, onSuccess, { once: true });
    target.addEventListener("error", onError, { once: true });
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function seekWithRetry(video, time, signal) {
  throwIfAborted(signal);
  video.currentTime = time;
  try {
    await waitForEvent(video, "seeked", 12000, signal);
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    video.currentTime = Math.max(0, time - 0.15);
    await waitForEvent(video, "seeked", 12000, signal);
  }
}

function drawCover(ctx, video, size = 224) {
  const vw = video.videoWidth || size;
  const vh = video.videoHeight || size;
  const scale = Math.max(size / vw, size / vh);
  const sw = size / scale;
  const sh = size / scale;
  const sx = (vw - sw) / 2;
  const sy = (vh - sh) / 2;
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, size, size);
}

async function canvasToClassifierInput(canvas) {
  if (typeof canvas.toBlob === "function") {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.72));
    if (blob) {
      const url = URL.createObjectURL(blob);
      return { input: url, revoke: () => URL.revokeObjectURL(url) };
    }
  }
  return { input: canvas.toDataURL("image/jpeg", 0.72), revoke: () => {} };
}

export function selectNonOverlappingScenes(scenes, targetCount, minGap = 3.5) {
  if (!Array.isArray(scenes) || targetCount <= 0) return [];
  const sorted = [...scenes].sort((a, b) => b.selectedStyleScore - a.selectedStyleScore);
  const chosen = [];

  for (const scene of sorted) {
    const ok = chosen.every((item) => Math.abs(item.time - scene.time) >= minGap);
    if (ok) chosen.push(scene);
    if (chosen.length >= targetCount) break;
  }

  return chosen.sort((a, b) => a.time - b.time);
}

export async function analyzeVideoScenes(
  videoFile,
  style = "romantic",
  requestedDuration = "auto",
  onProgress = () => {},
  signal
) {
  if (!videoFile) throw new Error("Pehle video file select karein.");
  const targetLabel = STYLE_MAP[style];
  if (!targetLabel) throw new Error("Valid editing style select karein.");

  const classifier = await loadAI(onProgress, signal);

  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  const videoURL = URL.createObjectURL(videoFile);
  video.src = videoURL;

  try {
    onProgress("Video metadata read ho raha hai...");
    await waitForEvent(video, "loadedmetadata", 15000, signal);

    const duration = video.duration;
    if (!Number.isFinite(duration) || duration < 6) {
      throw new Error("Video kam se kam 6 seconds ka hona chahiye.");
    }

    const clipLength = 3;
    const effectiveTarget =
      requestedDuration === "auto"
        ? Math.min(180, Math.floor(duration))
        : Number(requestedDuration);

    const requiredClips = Math.max(1, Math.floor(effectiveTarget / clipLength));
    const frameBudget = getFrameBudget(requestedDuration);
    const maxFrames = Math.min(frameBudget, Math.max(requiredClips * 2, 16));
    const step = Math.max(1.5, (duration - clipLength) / maxFrames);

    const canvas = document.createElement("canvas");
    canvas.width = 224;
    canvas.height = 224;
    const ctx = canvas.getContext("2d");

    const scenes = [];
    for (let i = 0; i < maxFrames; i++) {
      throwIfAborted(signal);
      const time = Math.min(i * step, Math.max(0, duration - clipLength));
      onProgress(`Scene ${i + 1}/${maxFrames} analyze ho raha hai...`);

      await seekWithRetry(video, time, signal);
      throwIfAborted(signal);
      drawCover(ctx, video, 224);

      const frame = await canvasToClassifierInput(canvas);
      try {
        const predictions = await classifier(frame.input, SCENE_LABELS);
        throwIfAborted(signal);
        const stylePred = predictions.find((p) => p.label === targetLabel);
        scenes.push({
          time: Number(time.toFixed(2)),
          selectedStyleScore: stylePred?.score ?? 0
        });
      } finally {
        frame.revoke();
      }
    }

    const selectedScenes = selectNonOverlappingScenes(scenes, requiredClips, 3.5);
    const actualSeconds = selectedScenes.length * clipLength;
    onProgress(`Analysis complete: ${selectedScenes.length} scenes (~${actualSeconds}s).`);

    return { duration, clipLength, selectedScenes };
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(videoURL);
  }
}
