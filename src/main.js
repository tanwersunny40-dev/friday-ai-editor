
import { FFmpeg } from "@ffmpeg/ffmpeg";
import { fetchFile } from "@ffmpeg/util";
import "./style.css";
import { analyzeScenes } from "./ai-analyzer.js";
import { chooseStyleClips as selectStyleClips, alignClipDurationsToBeats } from "./clip-selector.js";
import { applyLearnedCorrections, readCorrectionMemory, rememberCorrection } from "./learning.js";
import { registerPlugin, Capacitor } from "@capacitor/core";
import { isSupportedVideoFile } from "./file-validation.js";

const NativeEditor = registerPlugin("FridayNativeEditor");

if (Capacitor.isNativePlatform()) {
  NativeEditor.addListener("exportProgress", ({ percent }) => {
    if (typeof percent === "number") {
      setProgress(percent);
      setStatus(percent >= 100
        ? "Finishing and saving video..."
        : `Android video export: ${percent}%`);
    }
  }).catch((error) => {
    console.warn("Native export progress is unavailable:", error);
  });
}

const app = document.querySelector("#app");

const state = {
  video: null,
  videoUrl: null,
  nativeVideoUri: null,
  nativeMetadata: null,
  nativeConverted: false,
  nativePreviewUri: null,
  nativeMusicUri: null,
  music: null,
  musicUrl: null,
  style: "romantic",
  aspect: "16:9",
  duration: "auto",
  quality: "720",
  ffmpeg: null,
  busy: false,
  previewBusy: false,
  analysisResult: null,
  ffmpegLogs: [],
  outputNotice: ""
};

app.innerHTML = `
  <main class="container">
    <header class="header">
      <div class="logo">FRIDAY</div>
      <div class="version">AI VIDEO EDITOR 3.5.0</div>
      <p>Offline-first intelligent video editing</p>
    </header>

    <section class="panel">
      <h2>1. Select Video</h2>
      <button id="nativeVideoBtn" type="button">Browse downloaded video (Android)</button>
      <button id="nativePlayBtn" type="button" hidden>Play original video (Android player)</button>
      <label class="upload">
        <input id="videoInput" type="file" accept="video/*,audio/*,.mp4,.m4v,.mkv,.mov,.webm,.avi,.3gp,.3g2,.ts,.mts,.m2ts,.m2t,.flv,.wmv,.asf,.mpeg,.mpg,.ogv,.vob,.mxf,.divx,.f4v,.rm,.rmvb,.amv,.h264,.h265,.hevc,.av1,.ivf,.y4m,*/*">
        <span>Browse phone files / Downloads</span>
      </label>
      <p id="videoInfo">Choose a downloaded video from Downloads, browser folders, or VidMate. Friday checks that the file contains a video track.</p>
      <video id="preview" controls playsinline></video>
      <button id="preparePreviewBtn" type="button" hidden>Prepare playable preview</button>
      <p id="previewHelp">On Android, native analysis can use the original video even when preview conversion is not needed.</p>
    </section>

    <section class="panel">
      <h2>2. Choose Editing Style</h2>
      <select id="style">
        <option value="romantic">Romantic Anime</option>
        <option value="sad">Sad Emotional</option>
        <option value="fight">Anime Fight</option>
        <option value="comedy">Comedy</option>
      </select>
    </section>

    <section class="panel">
      <h2>3. Video Format</h2>
      <select id="aspect">
        <option value="16:9">YouTube Horizontal 16:9</option>
        <option value="9:16">YouTube Shorts 9:16</option>
      </select>

      <h2>Output Duration</h2>
      <select id="duration">
        <option value="auto">Automatic (up to 3 minutes)</option>
        <option value="40">40 Seconds</option>
        <option value="50">50 Seconds</option>
        <option value="60">1 Minute</option>
        <option value="120">2 Minutes</option>
        <option value="180">3 Minutes</option>
      </select>

      <h2>Export Quality</h2>
      <select id="quality">
        <option value="720">720p (Recommended)</option>
        <option value="480">480p</option>
      </select>
    </section>

    <section class="panel">
      <h2>4. Background Music (Optional)</h2>
      <button id="nativeMusicBtn" type="button">Select music (Android native)</button>
      <label class="upload">
        <input id="musicInput" type="file" accept="audio/*">
        <span>Select background music</span>
      </label>
      <p id="musicInfo">Original video audio will be preserved if no music is selected.</p>
    </section>

    <section class="panel">
      <h2>5. Friday AI Analysis</h2>
      <button id="analyzeBtn">Analyze Video</button>
      <div id="analysis">Waiting for video analysis...</div>
    </section>

    <section class="panel">
      <h2>6. Automatic Editing</h2>
      <button id="editBtn">Start AI Editing</button>
      <div id="progress">Ready</div>
      <progress id="progressBar" value="0" max="100"></progress>
      <button id="download" type="button" hidden>Download Edited Video</button>
    </section>
  </main>
`;

const $ = (id) => document.getElementById(id);
let previewLoadTimer = null;
function clearPreviewLoadTimer() {
  if (previewLoadTimer) clearTimeout(previewLoadTimer);
  previewLoadTimer = null;
}

$("nativeVideoBtn").hidden = !Capacitor.isNativePlatform();
$("nativePlayBtn").hidden = !Capacitor.isNativePlatform();
$("nativePlayBtn").addEventListener("click", async () => {
  if (!state.nativeVideoUri || state.busy || state.previewBusy) return;
  $("nativePlayBtn").disabled = true;
  state.previewBusy = true;
  try {
    // First try Android's native decoder on the original source. This avoids
    // needlessly transcoding long videos and preserves the original URI for AI.
    setStatus("Trying Android native preview...");
    $("analysis").textContent =
      "Friday is opening the original video with Android's native decoder. If the codec is unsupported, Friday will create a compatible H.264/AAC preview copy.";
    try {
      await NativeEditor.playNativeVideo({ uri: state.nativeVideoUri });
      $("analysis").textContent =
        "Original video preview opened successfully. The original file remains selected for AI analysis.";
      setStatus("Original video preview completed.");
    } catch (nativeError) {
      const reason = nativeError?.message || String(nativeError);
      setStatus("Original codec is not supported. Preparing compatible preview...");
      $("analysis").textContent =
        "Android could not preview the original codec (" + reason +
        "). Friday is creating a separate H.264/AAC MP4 preview. The original video will not be changed.";
      const converted = await NativeEditor.convertVideo({ uri: state.nativeVideoUri });
      if (!converted?.uri || !converted?.durationMs) {
        throw new Error("Android could not play the original and the H.264/AAC fallback was not created. " +
          (converted?.message || reason));
      }
      state.nativePreviewUri = converted.uri;
      // Keep nativeVideoUri/nativeMetadata pointing to the original source.
      // Only the preview element/player uses the converted cache copy.
      const previewUrl = Capacitor.convertFileSrc(converted.uri);
      $("preview").src = previewUrl;
      $("preview").load();
      $("videoInfo").textContent = (converted.fileName || "Friday compatible preview") +
        " | " + formatTime(converted.durationMs / 1000) + " | " +
        (converted.width || 0) + "x" + (converted.height || 0) + " | H.264/AAC preview";
      await NativeEditor.playNativeVideo({ uri: converted.uri });
      $("analysis").textContent =
        "Compatible preview opened. The original video remains selected for AI analysis and export.";
      setStatus("Compatible preview opened successfully.");
    }
  } catch (error) {
    const detail = error?.message || String(error);
    $("analysis").textContent =
      "Preview could not be opened: " + detail +
      ". This does not automatically mean the source cannot be analyzed; try Analyze Video separately.";
    setStatus("Preview failed: " + detail);
  } finally {
    state.previewBusy = false;
    $("nativePlayBtn").disabled = false;
  }
});
// On Android, route the "Browse phone files / Downloads" control through the
// same native document picker. A browser File object cannot be decoded by the
// native frame extractor, so keeping the two pickers separate caused codec
// errors to block AI analysis for otherwise readable source videos.
if (Capacitor.isNativePlatform()) {
  const phoneFilesLabel = $("videoInput").closest(".upload");
  const phoneFilesText = phoneFilesLabel?.querySelector("span");
  if (phoneFilesText) phoneFilesText.textContent = "Browse phone files / Downloads (Android)";
  phoneFilesLabel?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    $("nativeVideoBtn").click();
  }, true);
  $("nativeVideoBtn").textContent = "Browse downloaded video / phone files (Android)";
}

$("nativeMusicBtn").hidden = !Capacitor.isNativePlatform();
$("preparePreviewBtn").hidden = true;
$("preparePreviewBtn").addEventListener("click", async () => {
  // Preview conversion is optional and must never block native AI analysis.
  // Convert a separate preview copy; keep the original URI for frame extraction
  // and native export even if preview conversion stalls or fails.
  if (!state.nativeVideoUri || state.nativeConverted || state.previewBusy || state.busy) return;
  state.previewBusy = true;
  $("preparePreviewBtn").disabled = true;
  $("analysis").textContent =
    "Preparing an optional playable preview in the background. You can still run Android native AI Analysis.";
  setStatus("Preparing optional preview. Native AI analysis remains available.");
  try {
    const converted = await NativeEditor.convertVideo({ uri: state.nativeVideoUri });
    if (!converted?.uri || !converted?.durationMs) {
      throw new Error("Preview conversion did not return a playable MP4 with valid metadata.");
    }
    const previewUrl = Capacitor.convertFileSrc(converted.uri);
    $("preview").src = previewUrl;
    $("preview").load();
    $("videoInfo").textContent = (converted.fileName || "Preview copy") + " | " +
      formatTime(converted.durationMs / 1000) + " | " +
      (converted.width || 0) + "x" + (converted.height || 0) + " | Preview ready";
    $("analysis").textContent =
      "Playable preview is ready. The original video is still selected for native AI analysis.";
    setStatus("Optional preview conversion complete.");
  } catch (error) {
    const detail = error?.message || String(error);
    $("analysis").textContent =
      "Preview preparation failed: " + detail +
      ". This does not prevent Android native AI analysis; use Analyze Video to continue.";
    setStatus("Optional preview failed. Native AI analysis is still available.");
  } finally {
    state.previewBusy = false;
    $("preparePreviewBtn").disabled = false;
  }
});
$("nativeMusicBtn").addEventListener("click", async () => {
  if (state.busy) return;
  try {
    const picked = await NativeEditor.pickMusic();
    state.nativeMusicUri = picked.uri;
    state.music = null;
    if (state.musicUrl) URL.revokeObjectURL(state.musicUrl);
    state.musicUrl = null;
    $("musicInfo").textContent = picked.name + " | Android native audio track";
  } catch (error) {
    if (!/cancel/i.test(error?.message || "")) setStatus("Music selection failed: " + (error?.message || error));
  }
});
$("nativeVideoBtn").addEventListener("click", async () => {
  if (state.busy) return;
  try {
    const picked = await NativeEditor.pickVideo();
    state.nativeVideoUri = picked.uri;
    $("nativePlayBtn").hidden = false;
    state.nativeConverted = false;
    state.nativePreviewUri = null;
    state.nativeMetadata = {
      duration: (picked.durationMs || 0) / 1000,
      width: picked.width || 0,
      height: picked.height || 0
    };
    state.video = null;
    if (state.videoUrl) URL.revokeObjectURL(state.videoUrl);
    state.videoUrl = null;
    $("preview").pause();
    $("preview").removeAttribute("src");
    $("preview").load();
    $("download").hidden = true;
    state.analysisResult = null;
    // Never transcode a whole long video just to show a browser preview.
    // Keep the Android content URI and let native metadata/frame extraction
    // try the original first. Conversion remains a fallback after decode failure.
    $("preview").removeAttribute("src");
    $("preview").load();
    $("preparePreviewBtn").hidden = false;
    const codecDetails = [
      picked.videoMime ? "Video: " + picked.videoMime : "Video codec: not identified",
      picked.audioMime ? "Audio: " + picked.audioMime : "Audio: none / unknown"
    ].join(" | ");
    $("videoInfo").textContent = picked.name + " | Android file selected | " + codecDetails +
      (state.nativeMetadata.duration > 0
        ? " | " + formatTime(state.nativeMetadata.duration) + " | " +
          state.nativeMetadata.width + "x" + state.nativeMetadata.height
        : " | Metadata will be checked during analysis");
    $("analysis").textContent =
      "Video selected. Android has probed its media tracks. Friday will try the original file first, then automatically convert to H.264/AAC if decoding fails. DRM-protected or damaged files may still be unsupported.";
    setStatus("Android video selected. Ready for native AI analysis.");
    setProgress(0);
    $("analyzeBtn").disabled = false;
    $("editBtn").disabled = false;
  } catch (error) {
    if (!/cancel/i.test(error?.message || "")) {
      setStatus("Video selection failed: " + (error?.message || error));
      $("analysis").textContent = "Video selection failed: " + (error?.message || error);
    }
  }
});

$("download").addEventListener("click", async () => {
  const download = $("download");
  if (download.dataset.nativeUri) {
    try {
      await NativeEditor.shareVideo({ uri: download.dataset.nativeUri });
      setStatus("Android share menu opened. Choose Save to device or another app.");
    } catch (error) {
      setStatus("Could not open saved video: " + (error?.message || error));
    }
    return;
  }
  const url = download.dataset.downloadUrl;
  if (!url) {
    setStatus("Edited video is not ready. Run AI Editing again.");
    return;
  }
  const link = document.createElement("a");
  link.href = url;
  link.download = download.dataset.fileName || "Friday-Edited.mp4";
  document.body.appendChild(link);
  link.click();
  link.remove();
});

const setStatus = (message) => {
  $("progress").textContent = message;
};

function setProgress(value) {
  $("progressBar").value = Math.max(0, Math.min(100, value));
}

// Freeze source/settings while analysis or export is running. Without this,
// a user could replace the video mid-analysis and export clips from mixed state.
function setControlsBusy(busy) {
  for (const id of [
    "nativeVideoBtn", "nativeMusicBtn", "preparePreviewBtn", "videoInput", "musicInput",
    "style", "aspect", "duration", "quality"
  ]) {
    const control = $(id);
    if (control) control.disabled = busy;
  }
}

function formatSize(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function formatTime(seconds) {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

// Estimate beat times from the video's audio using short-window energy changes.
// This is a lightweight beat guide, not a full music transcription system.
async function detectAudioBeats(file) {
  // Avoid decoding very large music files into PCM on a phone.
  if (!file || !Number.isFinite(file.size) || file.size > 8 * 1024 * 1024) return [];
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return [];
  let context;
  try {
    context = new AudioContextClass();
    const buffer = await context.decodeAudioData(await file.arrayBuffer());
    const channel = buffer.getChannelData(0);
    const sampleRate = buffer.sampleRate;
    const windowSize = Math.max(256, Math.floor(sampleRate * 0.05));
    const energies = [];
    for (let start = 0; start + windowSize < channel.length; start += windowSize) {
      let sum = 0;
      for (let i = start; i < start + windowSize; i += 4) sum += channel[i] * channel[i];
      energies.push(Math.sqrt(sum / (windowSize / 4)));
    }
    const beats = [];
    const minGap = Math.max(5, Math.floor(0.25 / 0.05));
    for (let i = 2; i < energies.length - 2; i++) {
      const local = (energies[i - 2] + energies[i - 1] + energies[i + 1] + energies[i + 2]) / 4;
      if (energies[i] > local * 1.28 && energies[i] > 0.012 &&
          (!beats.length || i - beats[beats.length - 1].frame >= minGap)) {
        beats.push({ time: i * 0.05, frame: i });
      }
    }
    return beats.map((beat) => beat.time);
  } catch (error) {
    console.warn("Beat detection skipped:", error);
    return [];
  } finally {
    try { await context?.close(); } catch {}
  }
}


// Show browser media errors directly in the app instead of leaving the preview at 0:00.
$("preview").addEventListener("error", () => {
  clearPreviewLoadTimer();
  const mediaError = $("preview").error;
  const code = mediaError?.code || 0;
  const reasons = {
    1: "Video loading was cancelled. Select it again.",
    2: "Could not read the selected video. Check file access and try again.",
    3: "This video could not be decoded by the browser. Use the Android native video picker so Friday can try its MP4 conversion.",
    4: "This video format or codec is not supported by the browser. Use the Android native video picker so Friday can try its MP4 conversion."
  };
  const message = reasons[code] || "The preview could not open this video. Try the Android native video picker or choose another MP4.";
  $("videoInfo").textContent = "Preview failed (media error " + (code || "unknown") + "): " + message;
  if (state.nativeVideoUri && Capacitor.isNativePlatform()) {
    // Browser preview failure is independent from Android native analysis.
    // Keep the analysis panel and status actionable instead of implying that
    // the selected source itself is unusable.
    $("analysis").textContent =
      "Browser preview is unavailable for this codec. Android native AI analysis can still read the original selected video. Tap Analyze Video; preview conversion is optional.";
    setStatus("Browser preview unavailable. Android native AI analysis is ready.");
  } else {
    $("analysis").textContent = "Video preview unavailable. " + message;
    setStatus("Video preview failed. " + message);
  }
});

$("preview").addEventListener("loadedmetadata", () => {
  clearPreviewLoadTimer();
  const preview = $("preview");
  if (Number.isFinite(preview.duration) && preview.duration > 0) {
    $("videoInfo").textContent = ($("videoInput").files?.[0]?.name || "Selected video") +
      " | " + formatSize($("videoInput").files?.[0]?.size || 0) +
      " | " + formatTime(preview.duration) + " | " + preview.videoWidth + "x" + preview.videoHeight;
    $("analysis").textContent = "Video preview ready. Run Analyze Video.";
    // A browser-selected file is a valid analysis source even when the Android
    // native picker was not used. Explicitly unlock both actions after metadata
    // is ready; do not rely on their initial HTML disabled state.
    if (!state.busy && (state.video || state.nativeVideoUri)) {
      $("analyzeBtn").disabled = false;
      $("editBtn").disabled = false;
    }
    setStatus("Video preview loaded successfully.");
  }
});

$("videoInput").addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  if (!file) return;

  if (!isSupportedVideoFile(file)) {
    alert("Please select a supported video file. A file extension only allows selection; Android must still support its actual codec.");
    return;
  }

  clearPreviewLoadTimer();
  if (state.videoUrl) URL.revokeObjectURL(state.videoUrl);

  state.nativeVideoUri = null;
  state.nativeMetadata = null;
  state.nativeConverted = false;
  $("preparePreviewBtn").hidden = true;
  state.video = file;
  state.videoUrl = URL.createObjectURL(file);

  $("preview").pause();
  $("preview").removeAttribute("src");
  $("preview").load();
  $("preview").src = state.videoUrl;
  $("videoInfo").textContent = `${file.name} | ${formatSize(file.size)} | Loading preview...`;
  previewLoadTimer = setTimeout(() => {
    previewLoadTimer = null;
    const preview = $("preview");
    if (preview.readyState >= 1 || !state.video) return;
    $("videoInfo").textContent = file.name + " | Browser preview timed out";
    $("analysis").textContent = "Browser video decoding is taking too long. If this video plays in InShot but not here, use Select video (Android native), then tap Play original video (Android player). This uses Android's native media decoder and does not transcode the whole video.";
    setStatus("Browser preview timed out. Try Android native playback.");
  }, 15000);
  $("analysis").textContent = "Loading video preview. If this format cannot be decoded, Friday will show the reason here. For unsupported codecs, use Select video (Android native) to try native conversion.";
  $("download").hidden = true;
  state.analysisResult = null;
  // Make analysis/edit available as soon as a supported file is selected;
  // loadedmetadata will confirm readiness and unlock them again if needed.
  if (!state.busy) {
    $("analyzeBtn").disabled = false;
    $("editBtn").disabled = false;
  }
});

$("musicInput").addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  if (!file) return;

  if (!file.type.startsWith("audio/")) {
    alert("Please select a valid audio file.");
    return;
  }

  if (state.musicUrl) URL.revokeObjectURL(state.musicUrl);

  state.nativeMusicUri = null;
  state.music = file;
  state.musicUrl = URL.createObjectURL(file);

  $("musicInfo").textContent =
    `${file.name} | ${formatSize(file.size)}`;
});

$("style").addEventListener("change", (event) => {
  state.style = event.target.value;
});

$("aspect").addEventListener("change", (event) => {
  state.aspect = event.target.value;
});

$("duration").addEventListener("change", (event) => {
  state.duration = event.target.value;
});

$("quality").addEventListener("change", (event) => {
  state.quality = event.target.value;
});

async function loadFFmpeg() {
  if (state.ffmpeg?.loaded) return state.ffmpeg;

  setStatus("Loading video engine...");
  const ffmpeg = new FFmpeg();
  state.ffmpegLogs = [];
  ffmpeg.on("log", ({ message }) => {
    state.ffmpegLogs.push(String(message));
    if (state.ffmpegLogs.length > 60) state.ffmpegLogs.shift();
  });

  ffmpeg.on("progress", ({ progress }) => {
    setProgress(Math.round(progress * 100));
  });

  const assetBase = new URL(`${import.meta.env.BASE_URL}ffmpeg/`, window.location.origin);
  const coreURL = new URL("core/ffmpeg-core.js", assetBase).href;
  const wasmURL = new URL("core/ffmpeg-core.wasm", assetBase).href;
  const classWorkerURL = new URL("lib/worker.js", assetBase).href;

  try {
    await ffmpeg.load({ coreURL, wasmURL, classWorkerURL });
  } catch (error) {
    // Do not leave a half-started worker alive after a failed Android load.
    try { ffmpeg.terminate(); } catch {}
    throw new Error("Friday video engine could not start. Check that the APK contains the FFmpeg core, WASM and worker files, then reopen the app. " + (error?.message || error));
  }

  state.ffmpeg = ffmpeg;
  return ffmpeg;
}

async function getVideoMetadata(file) {
  // Reuse the preview element that the user has already confirmed can play.
  const preview = $("preview");
  if (preview?.src && preview.readyState >= 1 &&
      Number.isFinite(preview.duration) && preview.duration > 0 &&
      preview.videoWidth > 0 && preview.videoHeight > 0) {
    return {
      duration: preview.duration,
      width: preview.videoWidth,
      height: preview.videoHeight
    };
  }

  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);
    let timer;

    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener("loadedmetadata", onMetadata);
      video.removeEventListener("error", onError);
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
    };
    const onMetadata = () => {
      if (!Number.isFinite(video.duration) || video.duration <= 0 ||
          !video.videoWidth || !video.videoHeight) {
        cleanup();
        reject(new Error("Video opened but its duration or dimensions are unavailable. Try selecting the video again."));
        return;
      }
      const result = {
        duration: video.duration,
        width: video.videoWidth,
        height: video.videoHeight
      };
      cleanup();
      resolve(result);
    };
    const onError = () => {
      const code = video.error?.code;
      cleanup();
      reject(new Error(`Video metadata could not be read (media error code: ${code || "unknown"}). The preview may have lost access to the selected file; select the video again.`));
    };

    video.preload = "metadata";
    video.addEventListener("loadedmetadata", onMetadata);
    video.addEventListener("error", onError);
    timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out reading video metadata. Select the video again and wait for its preview to load."));
    }, 15000);
    video.src = url;
    video.load();
  });
}

function getTargetDuration(videoDuration) {
  if (state.duration === "auto") {
    return Math.min(videoDuration, 180);
  }

  return Math.min(videoDuration, Number(state.duration));
}

function getStyleFilter() {
  switch (state.style) {
    case "romantic":
      return "eq=saturation=1.18:brightness=0.025:contrast=1.04";

    case "sad":
      return "colorbalance=rs=-0.08:bs=0.12,eq=saturation=0.72:brightness=-0.025";

    case "fight":
      return "eq=saturation=1.35:contrast=1.22:brightness=0.015,unsharp=5:5:0.8";

    case "comedy":
      return "eq=saturation=1.3:brightness=0.045:contrast=1.08";

    default:
      return "null";
  }
}

function getVideoFilter() {
  const height = Number(state.quality);
  const aspect = state.aspect;

  let crop;

  if (aspect === "9:16") {
    crop =
      "scale=720:1280:force_original_aspect_ratio=increase," +
      "crop=720:1280";
  } else {
    crop =
      "scale=1280:720:force_original_aspect_ratio=increase," +
      "crop=1280:720";
  }

  if (height === 480) {
    crop =
      aspect === "9:16"
        ? "scale=480:854:force_original_aspect_ratio=increase,crop=480:854"
        : "scale=854:480:force_original_aspect_ratio=increase,crop=854:480";
  }

  return `${crop},${getStyleFilter()}`;
}

async function convertNativeSourceVideo() {
  if (!state.nativeVideoUri) throw new Error("No Android video is selected for conversion.");
  setStatus("Unsupported video format detected. Friday is converting it to MP4 (H.264 + AAC). Keep Friday open...");
  setProgress(0);
  const converted = await NativeEditor.convertVideo({ uri: state.nativeVideoUri });
  if (!converted?.uri || !converted?.durationMs) {
    throw new Error("Friday conversion finished without valid video metadata. The source may be damaged or unsupported.");
  }
  state.nativeVideoUri = converted.uri;
  state.nativeMetadata = {
    duration: converted.durationMs / 1000,
    width: converted.width || 0,
    height: converted.height || 0
  };
  state.nativeConverted = true;
  $("preparePreviewBtn").hidden = true;
  $("preview").src = Capacitor.convertFileSrc(converted.uri);
  $("preview").load();
  $("videoInfo").textContent = (converted.fileName || "Converted video") + " | " +
    formatTime(state.nativeMetadata.duration) + " | MP4 H.264 | Ready for Friday";
  $("analysis").textContent = "Video converted to a standard MP4. Friday is ready to analyze it.";
  return converted;
}

async function analyzeVideo() {
  if (!state.video && !state.nativeVideoUri) {
    alert("Please select a video first.");
    return;
  }
  if (state.busy) return;

  state.busy = true;
  $("analyzeBtn").disabled = true;
  $("editBtn").disabled = true;
  setControlsBusy(true);
  setProgress(0);
  $("analysis").textContent = "Loading visual AI model. First download needs internet; later runs may use the browser cache.";

  try {
    if (state.nativeVideoUri && (!state.nativeMetadata || state.nativeMetadata.duration <= 0)) {
      throw new Error("Android could not read this file's duration. Try another video or convert it to MP4 (H.264) before analysis.");
    }
    const runAnalysis = () => analyzeScenes(state.video, {
      ...(state.nativeVideoUri ? {
        duration: state.nativeMetadata.duration,
        nativeFrameBatchProvider: async (times) => {
          const frames = [];
          // Small batches limit peak bitmap/base64 memory on Android phones.
          for (let index = 0; index < times.length; index += 4) {
            const response = await NativeEditor.extractFrames({
              uri: state.nativeVideoUri,
              times: times.slice(index, index + 4)
            });
            const batch = response.frames || [];
            if (batch.length !== Math.min(4, times.length - index)) {
              throw new Error("Android returned an incomplete frame batch. Retry analysis or use an H.264 MP4.");
            }
            frames.push(...batch);
          }
          return frames;
        }
      } : { videoElement: $("preview") }),
      onProgress: (event) => {
        if (event.stage === "native-extract") {
          const prepared = Math.max(0, Math.min(event.total, Number(event.current) || 0));
          setStatus(`Preparing AI frame batch after ${prepared} of ${event.total} frames...`);
        } else if (event.stage === "frames") {
          const percent = Math.round((event.current / event.total) * 85);
          setProgress(percent);
          setStatus(`AI analyzing frame ${event.current} of ${event.total}...`);
        } else if (event.stage === "verify") {
          setProgress(85 + Math.round((event.current / Math.max(1, event.total)) * 15));
          setStatus(`Checking scene continuity ${event.current} of ${event.total}...`);
        } else if (event.stage === "model") {
          const file = String(event.file || event.name || "").split("/").pop();
          const percent = Number(event.progress);
          if (event.status === "ready") {
            setProgress(5);
            setStatus("AI model loaded. Preparing video frames...");
          } else if (Number.isFinite(percent)) {
            const bounded = Math.max(0, Math.min(100, percent));
            setProgress(Math.round(bounded * 0.05));
            setStatus("Downloading AI model" +
              (file ? " (" + file + ")" : "") +
              ": " + Math.round(bounded) + "%");
          } else if (event.status === "done") {
            setStatus("Loaded AI model file" + (file ? ": " + file : "") + "...");
          } else {
            setStatus(event.message || "Connecting to download Friday AI model...");
          }
        } else if (typeof event.progress === "number") {
          setStatus("Loading AI model: " + Math.round(event.progress) + "%");
        }
      }
    });
    let result;
    try {
      result = await runAnalysis();
    } catch (firstError) {
      const decodeFailure = /decode|frame|seek|media error|codec|video format/i.test(firstError?.message || "");
      if (!state.nativeVideoUri || state.nativeConverted || !decodeFailure) throw firstError;
      await convertNativeSourceVideo();
      result = await runAnalysis();
    }

    applyLearnedCorrections(result, readCorrectionMemory());
    state.analysisResult = result;
    const rows = result.ranking
      .map((item) => `<p><strong>${item.category}:</strong> ${item.score}% visual similarity score</p>`)
      .join("");
    const categories = ["romantic", "sad", "fight", "comedy", "other"];
    const sceneRows = result.scenes
      .map((item, index) => {
        const options = categories.map((category) =>
          `<option value="${category}" ${item.category === category ? "selected" : ""}>${category === "other" ? "Neutral / Other" : category}</option>`
        ).join("");
        return `<li class="scene-row">
          <span><strong>${formatTime(item.time)}</strong> — AI: ${item.category} (${Math.round(item.score * 100)}%)</span>
          <label class="scene-correction-label">Correct scene
            <select class="scene-correction" data-scene-index="${index}" aria-label="Correct scene category at ${formatTime(item.time)}">${options}</select>
          </label>
        </li>`;
      })
      .join("");

    $("analysis").innerHTML = `
      <p><strong>AI model:</strong> ${result.model}</p>
      <p><strong>Frames analyzed:</strong> ${result.framesAnalyzed}</p>
      <h3>Style ranking</h3>
      ${rows}
      <h3>Frame results</h3>
      <p>Review the labels below. If Friday classified a moment incorrectly, change its category; the correction will be used for this video's edit.</p>
      <ul class="scene-list">${sceneRows}</ul>
      <p>${result.note}</p>
    `;
    $("analysis").querySelectorAll(".scene-correction").forEach((select) => {
      select.addEventListener("change", (event) => {
        const index = Number(event.currentTarget.dataset.sceneIndex);
        const scene = state.analysisResult?.scenes?.[index];
        if (!scene) return;
        const correctedCategory = event.currentTarget.value;
        state.correctionMemory = rememberCorrection(
          state.correctionMemory || readCorrectionMemory(),
          scene,
          correctedCategory
        );
        scene.modelCategory = scene.modelCategory || scene.category;
        scene.category = correctedCategory;
        scene.label = scene.category;
        scene.manualOverride = true;
        setStatus("Correction saved. Friday will use it for this edit and closely matching visual patterns in future videos.");
      });
    });
    setProgress(100);
    setStatus("AI analysis complete. Choose a style and start editing. Visual matches are estimates; check the detected moments before export.");
  } catch (error) {
    console.error(error);
    const message = error?.message || "Unknown analysis error";
    const isDecode = /decode|frame|seek|media error|codec|video format/i.test(message);
    $("analysis").textContent = "AI analysis failed: " + message +
      (isDecode
        ? " Gallery playback works, so Friday's browser frame decoder may be failing. Re-select the video, wait for its preview, then retry."
        : " If this is the first run, check internet access for the AI model download.");
    setStatus("AI analysis failed.");
  } finally {
    if (state.nativeVideoUri) {
      try { await NativeEditor.releaseAnalysisFrames(); } catch (error) {
        console.warn("Could not release native analysis decoder:", error);
      }
    }
    state.busy = false;
    setControlsBusy(false);
    $("analyzeBtn").disabled = false;
    $("editBtn").disabled = false;
  }
}

$("analyzeBtn").addEventListener("click", analyzeVideo);

function getOutputName() {
  return `Friday-${state.style}-${Date.now()}.mp4`;
}

async function writeInput(ffmpeg, file, name) {
  await ffmpeg.writeFile(name, await fetchFile(file));
}


function chooseStyleClips(result, targetDuration, videoDuration) {
  const selection = selectStyleClips(result, targetDuration, videoDuration, state.style);
  state.outputNotice = selection.notice;
  return selection.clips;
}

async function hasAudioStream(ffmpeg, inputName) {
  const logStart = state.ffmpegLogs.length;
  let exitCode;
  let probeError = null;
  try {
    exitCode = await ffmpeg.exec([
      "-i", inputName, "-map", "0:a:0", "-t", "0.1", "-f", "null", "-"
    ]);
  } catch (error) {
    probeError = error;
  }
  const probeLog = state.ffmpegLogs.slice(logStart).join(" ");
  if (exitCode === 0) return true;

  // Only treat an explicit missing-stream message as a silent source.
  // A broken probe must never silently strip the user's original soundtrack.
  if (/matches no streams|does not contain any stream|no audio stream/i.test(probeLog)) {
    return false;
  }
  throw new Error(
    "Friday could not verify the original audio track, so it stopped instead of risking a silent export. " +
    (probeError?.message || probeLog.slice(-500) || "Retry the video or use an H.264 MP4.")
  );
}

async function exportSceneMontage(ffmpeg, inputName, outputName, clips, videoFilter, withAudio) {
  // Encode one short segment at a time. This avoids a giant filter graph that
  // can stall or exhaust memory on Android browsers.
  const list = [];
  for (let index = 0; index < clips.length; index++) {
    const clip = clips[index];
    const partName = `friday-part-${index}.mp4`;
    const args = [
      "-ss", clip.start.toFixed(3),
      "-i", inputName,
      "-t", clip.duration.toFixed(3),
      "-vf", videoFilter + ",fade=t=in:st=0:d=0.18,fade=t=out:st=" + Math.max(0, clip.duration - 0.18).toFixed(3) + ":d=0.18",
      "-map", "0:v:0"
    ];
    if (withAudio) {
      args.push("-map", "0:a:0");
      // Short audio fades prevent clicks and harsh cuts at montage boundaries.
      const fadeOutStart = Math.max(0, clip.duration - 0.22).toFixed(3);
      args.push(
        "-af",
        `afade=t=in:st=0:d=0.18,afade=t=out:st=${fadeOutStart}:d=0.18`
      );
    }
    args.push(
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "25",
      "-pix_fmt", "yuv420p"
    );
    if (withAudio) args.push("-c:a", "aac", "-b:a", "96k");
    args.push("-avoid_negative_ts", "make_zero", "-movflags", "+faststart", partName);

    setStatus(`Rendering selected clip ${index + 1} of ${clips.length}...`);
    setProgress(Math.round((index / clips.length) * 85));
    const exitCode = await ffmpeg.exec(args);
    if (exitCode !== 0) throw new Error(`Could not render selected clip ${index + 1}.`);
    list.push(`file '${partName}'`);
  }

  await ffmpeg.writeFile("friday-concat.txt", new TextEncoder().encode(list.join("\n") + "\n"));
  setStatus("Joining finished clips (fast mode)...");
  const joinArgs = ["-f", "concat", "-safe", "0", "-i", "friday-concat.txt", "-c", "copy", "-movflags", "+faststart", outputName];
  let joinCode = await ffmpeg.exec(joinArgs);

  // Some Android decoders produce segment timestamps that cannot be stream-copied.
  // Retry by re-encoding the joined stream with consistent output settings.
  if (joinCode !== 0) {
    setStatus("Retrying video join with compatibility mode...");
    const retryArgs = [
      "-f", "concat", "-safe", "0", "-i", "friday-concat.txt",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "25",
      "-pix_fmt", "yuv420p"
    ];
    if (withAudio) retryArgs.push("-c:a", "aac", "-b:a", "96k");
    else retryArgs.push("-an");
    retryArgs.push("-movflags", "+faststart", outputName);
    joinCode = await ffmpeg.exec(retryArgs);
  }

  if (joinCode !== 0) {
    const details = state.ffmpegLogs.slice(-12).join(" | ");
    throw new Error("Could not join rendered clips. FFmpeg: " + (details || "No diagnostic log was returned."));
  }
}
async function exportVideo() {
  if (!state.video && !state.nativeVideoUri) {
    alert("Please select a video first.");
    return;
  }

  if (state.busy) return;

  state.busy = true;
  $("editBtn").disabled = true;
  $("analyzeBtn").disabled = true;
  setControlsBusy(true);
  $("download").hidden = true;
  setProgress(0);

  let outputUrl = null;

  try {
    if (state.nativeVideoUri) {
      if (!state.nativeMetadata || !Number.isFinite(state.nativeMetadata.duration) || state.nativeMetadata.duration <= 0) {
        await convertNativeSourceVideo();
      }
      let metadata = state.nativeMetadata;
      let duration = getTargetDuration(metadata.duration);
      if (!state.analysisResult) {
        const runNativeAnalysis = () => analyzeScenes(null, {
          duration: state.nativeMetadata.duration,
          nativeFrameBatchProvider: async (times) => {
            const frames = [];
            for (let index = 0; index < times.length; index += 4) {
              const response = await NativeEditor.extractFrames({
                uri: state.nativeVideoUri,
                times: times.slice(index, index + 4)
              });
              const batch = response.frames || [];
              if (batch.length !== Math.min(4, times.length - index)) {
                throw new Error("Android returned an incomplete frame batch. Retry analysis or convert the video to MP4 (H.264).");
              }
              frames.push(...batch);
            }
            return frames;
          },
          onProgress: (event) => {
            if (event.stage === "native-extract") {
              const prepared = Math.max(0, Math.min(event.total, Number(event.current) || 0));
              setStatus(`Preparing Android AI frame batch after ${prepared} of ${event.total} frames...`);
            } else if (event.stage === "frames") {
              setProgress(Math.round(event.current / event.total * 85));
              setStatus(`Android AI analyzing frame ${event.current}/${event.total}...`);
            } else if (event.stage === "verify") {
              setProgress(85 + Math.round(event.current / Math.max(1, event.total) * 15));
              setStatus(`Checking scene continuity ${event.current}/${event.total}...`);
            }
          }
        });
        try {
          state.analysisResult = applyLearnedCorrections(await runNativeAnalysis(), readCorrectionMemory());
        } catch (analysisError) {
          const decodeFailure = /decode|frame|seek|media error|codec|video format/i.test(analysisError?.message || "");
          if (state.nativeConverted || !decodeFailure) throw analysisError;
          await convertNativeSourceVideo();
          metadata = state.nativeMetadata;
          duration = getTargetDuration(metadata.duration);
          state.analysisResult = applyLearnedCorrections(await runNativeAnalysis(), readCorrectionMemory());
        }
      }
      let clips = chooseStyleClips(state.analysisResult, duration, metadata.duration);
      const nativeExportOptions = () => ({
        uri: state.nativeVideoUri,
        clips,
        height: Number(state.quality),
        aspect: state.aspect,
        style: state.style,
        musicUri: state.nativeMusicUri || undefined
      });
      setStatus("Android Media3 is exporting selected clips. Keep Friday open.");
      let saved;
      try {
        saved = await NativeEditor.exportMontage(nativeExportOptions());
      } catch (firstExportError) {
        const likelyCodecIssue = /decod|codec|format|unsupported|extractor|muxer|track|container|transform/i
          .test(firstExportError?.message || String(firstExportError));
        if (state.nativeConverted || !likelyCodecIssue) throw firstExportError;
        setStatus("Android cannot export this source codec directly. Friday is converting it to MP4 (H.264 + AAC), then retrying...");
        await convertNativeSourceVideo();
        metadata = state.nativeMetadata;
        duration = getTargetDuration(metadata.duration);
        clips = chooseStyleClips(state.analysisResult, duration, metadata.duration);
        saved = await NativeEditor.exportMontage(nativeExportOptions());
      }
      setProgress(100);
      const download = $("download");
      download.dataset.nativeUri = saved.uri;
      download.dataset.fileName = saved.fileName || "Friday-Edited.mp4";
      download.dataset.downloadUrl = "";
      download.textContent = "Save / Share Edited Video";
      download.hidden = false;
      setStatus((state.outputNotice ? state.outputNotice + " " : "") +
        "Native export complete. Saved in Movies/Friday on your phone.");
      $("analysis").textContent = "Saved video: " + (saved.fileName || "Friday-Edited.mp4") +
        " | Duration: " + formatTime((saved.durationMs || 0) / 1000) +
        " | Location: Movies/Friday. Original audio is retained when present.";
      return;
    }

    const metadata = await getVideoMetadata(state.video);
    const ffmpeg = await loadFFmpeg();

    const inputName = "input-video.mp4";
    const outputName = "friday-output.mp4";

    setStatus("Preparing video...");
    await writeInput(ffmpeg, state.video, inputName);

    const duration = getTargetDuration(metadata.duration);
    if (!state.analysisResult) {
      setStatus("Analyzing video for your selected editing style...");
      state.analysisResult = applyLearnedCorrections(await analyzeScenes(state.video, {
        videoElement: $("preview"),
        onProgress: (event) => {
          if (event.stage === "frames") setStatus(`AI finding matching moments: ${event.current}/${event.total}`);
          else if (typeof event.progress === "number") setStatus("Loading visual AI model...");
        }
      }), readCorrectionMemory());
    }

    let clips = chooseStyleClips(state.analysisResult, duration, metadata.duration);
    // Beat-snap only browser-selected background music. Native Android export
    // mixes music with the original track but does not yet expose beat markers.
    if (state.music) {
      setStatus("Checking the selected music for strong beats...");
      const beats = await detectAudioBeats(state.music);
      if (beats.length) {
        clips = alignClipDurationsToBeats(clips, beats, metadata.duration);
        setStatus(`Found ${beats.length} music accents; aligning nearby clip starts.`);
      }
    }
    const videoFilter = getVideoFilter();
    setStatus(state.outputNotice || `Friday selected ${clips.length} ${state.style} clips.`);

    const audioAvailable = await hasAudioStream(ffmpeg, inputName);
    try {
      await exportSceneMontage(ffmpeg, inputName, outputName, clips, videoFilter, audioAvailable);
    } catch (joinError) {
      const diagnostic = state.ffmpegLogs.slice(-18).join(" | ");
      throw new Error((joinError?.message || "Clip rendering/join failed") +
        (diagnostic ? " | FFmpeg details: " + diagnostic : ""));
    }

    if (state.music) {
      setStatus("Adding optional background music...");
      await writeInput(ffmpeg, state.music, "background-music");
      const hasMontageAudio = await hasAudioStream(ffmpeg, outputName);
      const musicArgs = hasMontageAudio
        ? [
            "-i", outputName, "-stream_loop", "-1", "-i", "background-music",
            "-filter_complex", "[0:a]volume=1[original];[1:a]volume=0.18[music];[original][music]amix=inputs=2:duration=first:dropout_transition=2[audio]",
            "-map", "0:v:0", "-map", "[audio]"
          ]
        : [
            "-i", outputName, "-stream_loop", "-1", "-i", "background-music",
            "-map", "0:v:0", "-map", "1:a:0"
          ];
      musicArgs.push(
        "-c:v", "copy", "-c:a", "aac", "-b:a", "128k",
        "-shortest", "friday-with-music.mp4"
      );
      const musicExit = await ffmpeg.exec(musicArgs);
      if (musicExit !== 0) throw new Error("Background music processing failed. Retry without music.");
      const mixed = await ffmpeg.readFile("friday-with-music.mp4");
      if (!mixed || mixed.length < 1024) throw new Error("Background music output is empty. Retry without music.");
      await ffmpeg.writeFile(outputName, mixed);
      try { await ffmpeg.deleteFile("friday-with-music.mp4"); } catch {}
    }

    const data = await ffmpeg.readFile(outputName);
    if (!data || data.length < 1024) throw new Error("Final MP4 is empty or incomplete. Try 480p or a shorter output.");
    const blob = new Blob([data], { type: "video/mp4" });

    outputUrl = URL.createObjectURL(blob);

    const download = $("download");
    download.dataset.downloadUrl = outputUrl;
    download.dataset.fileName = getOutputName();
    delete download.dataset.nativeUri;
    download.textContent = "Download Edited MP4";
    download.hidden = false;

    setProgress(100);
    setStatus(state.outputNotice ? state.outputNotice + " Export complete; the shorter video is ready." : "Export complete. Your video is ready.");

  } catch (error) {
    console.error("Friday export error:", error);
    const detail =
      error?.message ||
      (typeof error === "string" ? error : "") ||
      error?.toString?.() ||
      "Unknown FFmpeg/browser error. Check internet, memory and browser compatibility.";
    setStatus("Export failed: " + detail);
    $("analysis").textContent =
      "Export error details: " + detail +
      ". If this mentions SharedArrayBuffer, cross-origin isolation is required. If it mentions worker/core, the FFmpeg engine failed to load.";
  } finally {
    if (state.nativeVideoUri) {
      try { await NativeEditor.releaseAnalysisFrames(); } catch (error) {
        console.warn("Could not release native analysis decoder:", error);
      }
    }
    if (state.ffmpeg?.loaded) {
      const temporaryFiles = ["input-video.mp4", "friday-concat.txt", "background-music", "friday-with-music.mp4", "friday-output.mp4"];
      for (let i = 0; i < 100; i++) temporaryFiles.push("friday-part-" + i + ".mp4");
      for (const name of temporaryFiles) {
        try { await state.ffmpeg.deleteFile(name); } catch {}
      }
    }
    state.busy = false;
    setControlsBusy(false);
    $("editBtn").disabled = false;
    $("analyzeBtn").disabled = false;
  }
}

$("editBtn").addEventListener("click", exportVideo);

window.addEventListener("beforeunload", () => {
  if (state.videoUrl) URL.revokeObjectURL(state.videoUrl);
  if (state.musicUrl) URL.revokeObjectURL(state.musicUrl);
  if (state.ffmpeg) state.ffmpeg.terminate();
});

setStatus("Friday is ready. Select a video to begin.");
