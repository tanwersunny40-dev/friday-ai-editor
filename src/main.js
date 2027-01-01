
import { FFmpeg } from "@ffmpeg/ffmpeg";
import { fetchFile } from "@ffmpeg/util";
import "./style.css";
import { analyzeScenes } from "./ai-analyzer.js";
import { registerPlugin, Capacitor } from "@capacitor/core";
import { createSubtitles, toSRT } from "./subtitles.js";
import { chooseStyleClips } from "./clip-selector.js";
import { dialogueStyleWarning } from "./dialogue-emotion.js";
import { buildEmotionBrainReport } from "./ai-brain.js";
import { autoGradeCss, autoGradeFfmpeg } from "./auto-filter.js";

const NativeEditor = registerPlugin("FridayNativeEditor");

const app = document.querySelector("#app");

const state = {
  video: null,
  videoUrl: null,
  nativeVideoUri: null,
  nativeMetadata: null,
  nativeMusicUri: null,
  music: null,
  musicUrl: null,
  style: "romantic",
  aspect: "16:9",
  duration: "auto",
  quality: "720",
  speed: "1",
  smoothSlowMotion: true,
  ffmpeg: null,
  busy: false,
  analysisResult: null,
  ffmpegLogs: [],
  outputNotice: "",
  subtitleMode: "off",
  subtitleChunks: null,
  subtitleUrl: null,
  outputUrl: null,
  filterPreset: "auto",
  filterIntensity: 70,
  cinematicFades: true,
  crossfadeTransitions: true,
  audioPolish: true,
  cancelRequested: false,
  nativeExportStarted: false,
  nativeSubtitleAudioStarted: false,
  nativeSubtitleProcessing: false,
  operation: null
};

app.innerHTML = `
  <main class="container">
    <header class="header">
      <div class="logo">FRIDAY</div>
      <div class="version">AI VIDEO EDITOR 3.7.2</div>
      <p>Hybrid AI: online model download + on-device analysis</p>
    </header>

    <section class="panel">
      <h2>1. Select Video</h2>
      <button id="nativeVideoBtn" type="button">Select video (Android native)</button>
      <label class="upload">
        <input id="videoInput" type="file" accept="video/*">
        <span>Select your video</span>
      </label>
      <p id="videoInfo">No video selected</p>
      <p class="hint">AI Mode: Hybrid · Quality priority: Balance. Friday downloads its visual model online, analyzes on this phone, and can reuse the cached model offline.</p>
      <video id="preview" controls playsinline></video>
    </section>

    <section class="panel">
      <h2>2. Choose Editing Style</h2>
      <select id="style">
        <option value="romantic">Romantic Anime</option>
        <option value="sad">Sad Emotional</option>
        <option value="fight">Anime Fight</option>
        <option value="comedy">Comedy</option>
        <option value="mixed">Mixed Emotions (Romantic + Sad + Fight + Comedy)</option>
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
        <option value="auto">Automatic</option>
        <option value="60">1 Minute</option>
        <option value="120">2 Minutes</option>
        <option value="180">3 Minutes</option>
      </select>

      <h2>Playback Speed</h2>
      <select id="speed">
        <option value="0.5">Slow Motion (0.5x — Half Speed)</option>
        <option value="0.75">Slow Motion (0.75x)</option>
        <option value="1" selected>Normal (1x)</option>
        <option value="1.25">Fast (1.25x)</option>
        <option value="1.5">Fast (1.5x)</option>
        <option value="2">Fast (2x)</option>
      </select>
      <p id="speedInfo">Normal speed. Export keeps audio synchronized and preserves its pitch.</p>
      <label class="pro-options"><span><input id="smoothSlowMotion" type="checkbox" checked> Smooth slow motion (browser export; tries motion interpolation and falls back automatically if unsupported)</span></label>

      <h2>Export Quality</h2>
      <select id="quality">
        <option value="720">720p (Recommended)</option>
        <option value="480">480p</option>
      </select>
    </section>

    <section class="panel">
      <h2>4. Professional Filters & Effects</h2>
      <label for="filterPreset">Color Filter</label>
      <select id="filterPreset">
        <option value="auto" selected>Auto AI Frame Match (Recommended)</option>
        <option value="none">Original / No Filter</option>
        <option value="cinematic">Cinematic</option>
        <option value="warm">Warm Golden</option>
        <option value="cool">Cool Blue</option>
        <option value="vintage">Vintage Film</option>
        <option value="bw">Black & White</option>
        <option value="vivid">Vivid Colors</option>
        <option value="dreamy">Dreamy Soft</option>
      </select>
      <label for="filterIntensity">Filter Intensity <span id="filterIntensityValue">70%</span></label>
      <input id="filterIntensity" type="range" min="0" max="100" step="5" value="70">
      <p id="filterInfo">Choose a filter and adjust its strength. Preview updates immediately.</p>
      <button id="resetFiltersBtn" type="button">Reset Filters</button>
      <div class="pro-options">
        <label><input id="cinematicFades" type="checkbox" checked> Cinematic opening and ending fades (Browser Export)</label>
        <label><input id="crossfadeTransitions" type="checkbox" checked> Short audio fades at clip boundaries</label>
        <label><input id="audioPolish" type="checkbox" checked> Smooth original audio and control peaks</label>
      </div>
      <p class="hint">Browser export supports cinematic fades, overlapping video/audio crossfades and audio filtering/compression. Android native export applies short per-clip audio edge fades and smoothed peak compression when selected, plus face-aware crop positioning. Native export does not provide full LUFS loudness normalization, overlapping track crossfades or motion interpolation.</p>
    </section>

    <section class="panel">
      <h2>5. Subtitles (Optional)</h2>
      <select id="subtitleMode">
        <option value="off">No Subtitles</option>
        <option value="hi">Hindi Subtitles</option>
        <option value="en">English Subtitles</option>
        <option value="both">Hindi + English (Bilingual)</option>
        <option value="ja-en">Japanese → English Subtitles</option>
        <option value="ja-hi">Japanese → Hindi Subtitles</option>
      </select>
      <p id="subtitleInfo">Subtitles are off. Choose a language to generate translated subtitles automatically.</p>

      <h2>6. Background Music (Optional)</h2>
      <button id="nativeMusicBtn" type="button">Select music (Android native)</button>
      <label class="upload">
        <input id="musicInput" type="file" accept="audio/*">
        <span>Select background music</span>
      </label>
      <p id="musicInfo">Original video audio will be preserved if no music is selected.</p>
      <button id="clearMusicBtn" type="button">Clear selected music</button>
    </section>

    <section class="panel">
      <h2>7. Friday AI Analysis</h2>
      <button id="analyzeBtn">Analyze Video</button>
      <div id="analysis">Waiting for video analysis...</div>
    </section>

    <section class="panel">
      <h2>8. Automatic Editing</h2>
      <button id="editBtn">Start AI Editing</button>
      <div id="progress">Ready</div>
      <progress id="progressBar" value="0" max="100"></progress>
      <button id="cancelExportBtn" type="button" hidden>Cancel Export</button>
      <a id="download" hidden>Download Edited Video</a>
      <a id="subtitleDownload" hidden>Download Subtitles (.srt)</a>
    </section>
  </main>
`;

const $ = (id) => document.getElementById(id);

$("nativeVideoBtn").hidden = !Capacitor.isNativePlatform();
$("nativeMusicBtn").hidden = !Capacitor.isNativePlatform();
$("clearMusicBtn").disabled = true;
$("cancelExportBtn").hidden = true;
syncSourceControls();
$("subtitleMode").addEventListener("change", (event) => {
  state.subtitleMode = event.target.value;
  state.subtitleChunks = null;
  $("subtitleDownload").hidden = true;
  if (state.subtitleMode === "off") {
    $("subtitleInfo").textContent = "Subtitles are off.";
    return;
  }
  if (state.nativeVideoUri) {
    $("subtitleInfo").textContent = "Friday will extract audio from the selected Android highlight scenes and generate subtitles on this phone.";
    return;
  }
  $("subtitleInfo").textContent = "Friday will transcribe the selected highlight clips and create " + (state.subtitleMode === "hi" ? "Hindi" : state.subtitleMode === "en" ? "English" : state.subtitleMode === "both" ? "Hindi + English bilingual" : state.subtitleMode === "ja-en" ? "Japanese-to-English" : "Japanese-to-Hindi") + " subtitles.";
});
$("cancelExportBtn").addEventListener("click", async () => {
  if (!state.busy) return;
  $("cancelExportBtn").disabled = true;
  state.cancelRequested = true;
  if (state.operation === "analyze") {
    setStatus("Cancellation requested. Friday will stop after the current analysis step returns.");
    return;
  }
  if (state.nativeVideoUri) {
    if (!state.nativeExportStarted) {
      if (state.nativeSubtitleAudioStarted) {
        setStatus("Cancelling Android subtitle audio extraction...");
        try { await NativeEditor.cancelSubtitleAudio(); }
        catch (error) { console.warn("Subtitle audio cancellation:", error); }
      } else if (state.nativeSubtitleProcessing) {
        setStatus("Stopping subtitle generation...");
      } else {
        setStatus("Cancellation requested. Friday will stop before Android rendering starts.");
      }
      return;
    }
    setStatus("Requesting Android export cancellation...");
    try { await NativeEditor.cancelExport(); setStatus("Cancellation requested. Waiting for Android to stop..."); }
    catch (error) { setStatus("Could not cancel export: " + (error?.message || error)); }
    return;
  }
  setStatus("Stopping browser video engine...");
  const activeEngine = state.ffmpeg;
  state.ffmpeg = null;
  if (activeEngine) {
    try { activeEngine.terminate(); } catch (error) { console.warn("FFmpeg stop:", error); }
  }
  setStatus("Export cancelled. Friday is cleaning up.");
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
    $("clearMusicBtn").disabled = false;
  } catch (error) {
    if (!/cancel/i.test(error?.message || "")) setStatus("Music selection failed: " + (error?.message || error));
  }
});
$("nativeVideoBtn").addEventListener("click", async () => {
  if (state.busy) return;
  try {
    const picked = await NativeEditor.pickVideo();
    if (state.videoUrl) URL.revokeObjectURL(state.videoUrl);
    state.videoUrl = null;
    state.video = null;
    $("videoInput").value = "";
    $("download").hidden = true;
    $("subtitleDownload").hidden = true;
    state.analysisResult = null;
    state.subtitleChunks = null;
    state.outputNotice = "";
    if (state.subtitleUrl) URL.revokeObjectURL(state.subtitleUrl);
    state.subtitleUrl = null;
    if (state.outputUrl) URL.revokeObjectURL(state.outputUrl);
    state.outputUrl = null;
    state.nativeVideoUri = picked.uri;
    state.nativeMetadata = {
      duration: picked.durationMs / 1000,
      width: picked.width,
      height: picked.height
    };
    if (state.subtitleMode !== "off") {
      $("subtitleInfo").textContent = "Subtitle mode is still selected, but Friday will extract audio from the selected highlight scenes on Android for subtitle generation.";
    } else {
      $("subtitleInfo").textContent = "Subtitles are off. Choose a language if you want Friday to generate subtitles from the selected highlight scenes.";
    }
    if (state.music) {
      state.music = null;
      if (state.musicUrl) URL.revokeObjectURL(state.musicUrl);
      state.musicUrl = null;
      $("musicInput").value = "";
      $("musicInfo").textContent = "For Android-native video, choose music with the Android native music button.";
    }
    syncSourceControls();
    state.video = null;
    $("preview").removeAttribute("src");
    $("preview").load();
    $("videoInfo").textContent = picked.name + " | " +
      formatTime(state.nativeMetadata.duration) + " | " +
      state.nativeMetadata.width + "x" + state.nativeMetadata.height +
      " | Android native source";
    $("analysis").textContent = "Native Android video selected. Run Analyze Video.";
    $("subtitleDownload").hidden = true;
    if (state.subtitleMode === "off") {
      $("subtitleInfo").textContent = "Subtitles are off for this video.";
    } else {
      $("subtitleInfo").textContent = "Your subtitle language remains selected. Friday will extract the selected highlight audio on Android.";
    }
    $("download").hidden = true;
    state.analysisResult = null;
  } catch (error) {
    if (!/cancel/i.test(error?.message || "")) {
      setStatus("Video selection failed: " + (error?.message || error));
    }
  }
});

const setStatus = (message) => {
  $("progress").textContent = message;
};

function setProgress(value) {
  $("progressBar").value = Math.max(0, Math.min(100, value));
}

function syncSourceControls() {
  const nativeSource = Boolean(state.nativeVideoUri);
  $("subtitleMode").disabled = state.busy;
  $("musicInput").disabled = nativeSource || state.busy;
  $("nativeMusicBtn").disabled = !nativeSource || state.busy;
}

function setProcessingControls(disabled) {
  for (const id of [
    "videoInput", "musicInput", "style", "aspect", "duration", "speed",
"quality", "smoothSlowMotion", "filterPreset", "filterIntensity", "cinematicFades", "crossfadeTransitions", "audioPolish", "subtitleMode",
    "nativeVideoBtn", "nativeMusicBtn", "clearMusicBtn"
  ]) {
    const control = $(id);
    if (control) control.disabled = disabled;
  }
  if (!disabled) syncSourceControls();
}

function formatSize(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function formatTime(seconds) {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

$("videoInput").addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  // Clearing the picker value keeps the File object alive while allowing the
  // user to choose the same file again after a failed analysis/export.
  event.target.value = "";

  // Android download providers sometimes report a blank or generic MIME
  // type (application/octet-stream) for valid anime MP4 files. Trust a known
  // video extension as a fallback instead of rejecting those downloads.
  const videoExtension = /\.(mp4|m4v|mov|webm|mkv|3gp|avi|mpeg|mpg)$/i.test(file.name || "");
  const videoMime = /^video\//i.test(file.type || "");
  if (!videoMime && !videoExtension) {
    alert("Friday could not identify this file as a video. Choose an MP4, MOV, WebM, MKV, 3GP or AVI file.");
    return;
  }

  if (state.videoUrl) URL.revokeObjectURL(state.videoUrl);
  if (state.subtitleUrl) URL.revokeObjectURL(state.subtitleUrl);
  state.subtitleUrl = null;
  if (state.outputUrl) URL.revokeObjectURL(state.outputUrl);
  state.outputUrl = null;
  $("subtitleDownload").hidden = true;
  $("download").hidden = true;
  state.analysisResult = null;
  state.subtitleChunks = null;
  state.outputNotice = "";

  state.nativeVideoUri = null;
  state.nativeMetadata = null;
  if (state.nativeMusicUri) {
    state.nativeMusicUri = null;
    $("musicInfo").textContent = "Optional music: select a file if desired.";
  }
  syncSourceControls();
  state.video = file;
  state.videoUrl = URL.createObjectURL(file);

  $("preview").src = state.videoUrl;
  $("videoInfo").textContent =
    `${file.name} | ${formatSize(file.size)}`;

  $("analysis").textContent = "Video ready for analysis. Run Analyze Video before AI editing.";
  $("download").hidden = true;
  state.analysisResult = null;
});

$("musicInput").addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  // Keep the File reference in state, but permit reselecting this same track.
  event.target.value = "";
  const audioExtension = /\.(mp3|m4a|aac|wav|ogg|opus|flac|wma)$/i.test(file.name || "");
  const audioMime = /^audio\//i.test(file.type || "");
  if (!audioMime && !audioExtension) {
    alert("Please select a valid audio file (MP3, M4A, AAC, WAV, OGG or FLAC).");
    return;
  }

  if (state.musicUrl) URL.revokeObjectURL(state.musicUrl);

  state.nativeMusicUri = null;
  state.music = file;
  state.musicUrl = URL.createObjectURL(file);

  $("musicInfo").textContent =
    `${file.name} | ${formatSize(file.size)}`;
  $("clearMusicBtn").disabled = false;
});

$("clearMusicBtn").addEventListener("click", () => {
  if (state.busy) return;
  state.music = null;
  state.nativeMusicUri = null;
  if (state.musicUrl) URL.revokeObjectURL(state.musicUrl);
  state.musicUrl = null;
  $("musicInput").value = "";
  $("musicInfo").textContent = "Original video audio will be preserved. No background music selected.";
  $("clearMusicBtn").disabled = true;
});

$("style").addEventListener("change", (event) => {
  state.style = event.target.value;
  if (state.filterPreset === "auto") updateFilterPreview();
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
function applyPreviewSpeed() {
  const preview = $("preview");
  const speed = Math.max(0.5, Math.min(2, Number(state.speed) || 1));
  if (preview) {
    preview.playbackRate = speed;
    preview.defaultPlaybackRate = speed;
    // Keep speech/music pitch natural in browsers that support pitch preservation.
    if ("preservesPitch" in preview) preview.preservesPitch = true;
    if ("webkitPreservesPitch" in preview) preview.webkitPreservesPitch = true;
  }
  const description = speed < 1
    ? (speed === 0.5 ? "Half-speed slow motion" : "Slow motion")
    : speed > 1 ? "Fast motion" : "Normal speed";
  $("speedInfo").textContent = description + " (" + speed + "x). Preview and exported video use the selected speed; source audio is time-stretched with pitch preservation.";
}
$("speed").addEventListener("change", (event) => {
  const selected = Number(event.target.value);
  state.speed = String(Number.isFinite(selected) && selected >= 0.5 && selected <= 2 ? selected : 1);
  applyPreviewSpeed();
});
$("smoothSlowMotion").addEventListener("change", (event) => {
  state.smoothSlowMotion = Boolean(event.target.checked);
});
$("filterPreset").addEventListener("change", (event) => {
  state.filterPreset = event.target.value;
  updateFilterPreview();
});
$("cinematicFades").addEventListener("change", (event) => { state.cinematicFades = event.target.checked; });
$("crossfadeTransitions").addEventListener("change", (event) => { state.crossfadeTransitions = event.target.checked; });
$("audioPolish").addEventListener("change", (event) => { state.audioPolish = event.target.checked; });
$("preview").addEventListener("loadedmetadata", applyPreviewSpeed);
$("preview").addEventListener("loadeddata", () => { if (state.filterPreset === "auto") updateFilterPreview(); });
$("preview").addEventListener("timeupdate", () => { if (state.filterPreset === "auto") updateFilterPreview(); });
$("preview").addEventListener("seeked", () => { if (state.filterPreset === "auto") updateFilterPreview(); });
$("filterIntensity").addEventListener("input", (event) => {
  state.filterIntensity = Number(event.target.value);
  updateFilterPreview();
});
$("resetFiltersBtn").addEventListener("click", () => {
  state.filterPreset = "auto";
  state.filterIntensity = 70;
  $("filterPreset").value = "auto";
  $("filterIntensity").value = "70";
  updateFilterPreview();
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

function getStyleFilter(style = state.style) {
  switch (style) {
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

function getAdaptiveFrameFilter(stats = {}, style = state.style) {
  return autoGradeFfmpeg(stats, style, state.filterIntensity);
}

function getProfessionalFilter(visualStats, style = state.style) {
  const amount = Math.max(0, Math.min(1, state.filterIntensity / 100));
  const mix = (value) => (1 + (value - 1) * amount).toFixed(3);
  if (state.filterPreset === "auto") return getAdaptiveFrameFilter(visualStats, style);
  switch (state.filterPreset) {
    case "cinematic": return `eq=saturation=${mix(0.82)}:contrast=${mix(1.22)}:brightness=${(0.012 * amount).toFixed(3)},colorbalance=rs=${(-0.035 * amount).toFixed(3)}:bs=${(0.045 * amount).toFixed(3)}`;
    case "warm": return `colorbalance=rs=${(0.10 * amount).toFixed(3)}:gs=${(0.025 * amount).toFixed(3)}:bs=${(-0.09 * amount).toFixed(3)},eq=saturation=${mix(1.16)}`;
    case "cool": return `colorbalance=rs=${(-0.08 * amount).toFixed(3)}:gs=${(0.01 * amount).toFixed(3)}:bs=${(0.11 * amount).toFixed(3)},eq=saturation=${mix(1.04)}`;
    case "vintage": return `colorbalance=rs=${(0.08 * amount).toFixed(3)}:gs=${(0.025 * amount).toFixed(3)}:bs=${(-0.08 * amount).toFixed(3)},eq=saturation=${mix(0.72)}:contrast=${mix(0.94)},vignette=PI/5`;
    case "bw": return `hue=s=0,eq=contrast=${mix(1.12)}`;
    case "vivid": return `eq=saturation=${mix(1.55)}:contrast=${mix(1.12)}`;
    case "dreamy": return `eq=saturation=${mix(1.12)}:brightness=${(0.035 * amount).toFixed(3)}:contrast=${mix(0.91)},gblur=sigma=${(0.35 * amount).toFixed(2)}`;
    default: return "null";
  }
}

function getVideoFilter(style = state.style, visualStats = null, faceFocus = null) {
  const height = Number(state.quality);
  const aspect = state.aspect;
  const cropWidth = aspect === "9:16" ? height : (height === 480 ? 854 : 1280);
  const cropHeight = aspect === "9:16" ? (height === 480 ? 854 : 1280) : height;
  const focusX = Number.isFinite(faceFocus?.x) ? Math.max(0.15, Math.min(0.85, faceFocus.x)) : 0.5;
  const focusY = Number.isFinite(faceFocus?.y) ? Math.max(0.15, Math.min(0.85, faceFocus.y)) : 0.5;
  const xExpr = `max(0,min(in_w-out_w,(in_w-out_w)*${focusX.toFixed(4)}-out_w/2))`;
  const yExpr = `max(0,min(in_h-out_h,(in_h-out_h)*${focusY.toFixed(4)}-out_h/2))`;
  const crop = `scale=${cropWidth}:${cropHeight}:force_original_aspect_ratio=increase,crop=${cropWidth}:${cropHeight}:x='${xExpr}':y='${yExpr}'`;
  if (state.filterPreset === "none") return crop;
  // Auto mode applies the selected edit-style look plus per-frame correction.
  // A manual preset replaces that look; it must not silently stack a second
  // style filter or remain strong when the intensity slider is set to zero.
  const creativeFilter = state.filterPreset === "auto"
    ? "null"
    : getProfessionalFilter(visualStats, style);
  const adaptiveFilter = state.filterPreset === "auto"
    ? getProfessionalFilter(visualStats, style)
    : "null";
  return [crop, creativeFilter, adaptiveFilter]
    .filter((item) => item && item !== "null").join(",");
}

function getPreviewVisualStats(video) {
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 96; canvas.height = 54;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let brightness = 0, brightnessSquared = 0, saturation = 0, warmth = 0;
    let shadowPixels = 0, highlightPixels = 0, count = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const red = pixels[offset] / 255, green = pixels[offset + 1] / 255, blue = pixels[offset + 2] / 255;
      const high = Math.max(red, green, blue), low = Math.min(red, green, blue);
      const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      brightness += luminance; brightnessSquared += luminance * luminance;
      saturation += high <= 0 ? 0 : (high - low) / high; warmth += red - blue;
      if (luminance < 0.18) shadowPixels++;
      if (luminance > 0.86) highlightPixels++;
      count++;
    }
    const divisor = Math.max(1, count);
    const mean = brightness / divisor;
    return {
      brightness: mean, saturation: saturation / divisor,
      contrast: Math.sqrt(Math.max(0, brightnessSquared / divisor - mean * mean)),
      warmth: warmth / divisor, shadowRatio: shadowPixels / divisor,
      highlightRatio: highlightPixels / divisor
    };
  } catch { return null; }
}

function getAdaptivePreviewCss(stats, style) {
  return autoGradeCss(stats, style, state.filterIntensity);
}

function updateFilterPreview() {
  const intensity = state.filterIntensity / 100;
  const map = {
    none: "",
    cinematic: "saturate(" + (1 - 0.18 * intensity) + ") contrast(" + (1 + 0.18 * intensity) + ")",
    warm: "sepia(" + (0.22 * intensity) + ") saturate(" + (1 + 0.12 * intensity) + ")",
    cool: "hue-rotate(" + (-10 * intensity) + "deg) saturate(1.05)",
    vintage: "sepia(" + (0.45 * intensity) + ") saturate(" + (1 - 0.25 * intensity) + ") contrast(0.95)",
    bw: "grayscale(1)",
    vivid: "saturate(" + (1 + 0.65 * intensity) + ") contrast(1.08)",
    dreamy: "saturate(1.1) brightness(" + (1 + 0.04 * intensity) + ") blur(" + (0.35 * intensity) + "px)"
  };
  if (state.filterPreset === "auto") {
    const stats = getPreviewVisualStats($("preview"));
    $("preview").style.filter = getAdaptivePreviewCss(stats, state.style);
  } else { $("preview").style.filter = map[state.filterPreset] || ""; }
  $("filterIntensityValue").textContent = state.filterIntensity + "%";
  $("filterInfo").textContent = state.filterPreset === "auto"
    ? "Live preview analyzes the current frame. Export uses averaged frame measurements for each visual beat to keep color changes smooth."
    : state.filterPreset === "none"
      ? "Original colors selected. No creative color filter will be applied."
      : state.filterPreset + " filter preview at " + state.filterIntensity + "% intensity.";
}
async function analyzeVideo() {
  if (!state.video && !state.nativeVideoUri) {
    alert("Please select a video first.");
    return;
  }
  if (state.busy) return;

  state.busy = true;
  state.operation = "analyze";
  state.cancelRequested = false;
  $("cancelExportBtn").hidden = false;
  $("cancelExportBtn").disabled = false;
  $("cancelExportBtn").textContent = "Cancel Analysis";
  $("analyzeBtn").disabled = true;
  $("editBtn").disabled = true;
  setProcessingControls(true);
  setProgress(0);
  $("analysis").textContent = "Preparing video for AI analysis...";

  try {
    const result = await analyzeScenes(state.video, {
      ...(state.nativeVideoUri ? {
        duration: state.nativeMetadata.duration,
        nativeFrameProvider: async (time) => (await NativeEditor.extractFrame({
          uri: state.nativeVideoUri, time
        })).base64
      } : { videoElement: $("preview") }),
      shouldCancel: () => state.cancelRequested,
      onProgress: (event) => {
        if (state.cancelRequested) throw new Error("Analysis cancelled by user.");
        if (event.stage === "model") {
          $("analysis").textContent = "Loading Friday visual AI model. Keep the app open and internet connected during the first download.";
          setProgress(0);
          setStatus("Loading visual AI model...");
        } else if (event.stage === "frames") {
          const percent = Math.round(((event.current - 1) / event.total) * 90);
          $("analysis").textContent = `AI is reading video frame ${event.current} of ${event.total}. Please keep Friday open.`;
          setProgress(percent);
          setStatus(`Reading video frame ${event.current} of ${event.total}...`);
        } else if (event.stage === "classify") {
          const percent = Math.round(((event.current - 1 + 0.5) / event.total) * 90);
          $("analysis").textContent = `AI is classifying frame ${event.current} of ${event.total} on this phone.`;
          setProgress(percent);
          setStatus(`AI analyzing frame ${event.current} of ${event.total}...`);
        } else if (event.stage === "model-ready") {
          $("analysis").textContent = "Friday AI model loaded successfully. Preparing video frame analysis...";
          setProgress(30);
          setStatus("AI model ready. Starting video analysis...");
        } else if (typeof event.progress === "number") {
          const percent = Math.max(0, Math.min(100, Math.round(event.progress)));
          const file = event.file ? String(event.file).split("/").pop() : "model files";
          if (percent >= 100) {
            $("analysis").textContent = "Model file download complete (100%). Initializing the AI engine now — this is not the analysis result yet. Keep Friday open.";
            setStatus("AI model files downloaded. Initializing AI engine...");
          } else {
            $("analysis").textContent = `Downloading AI model: ${percent}% — ${file}. Keep Friday open and connected to the internet.`;
            setStatus(`Downloading AI model: ${percent}%...`);
          }
          setProgress(Math.round(percent * 0.25));
        }
      }
    });
    if (state.cancelRequested) throw new Error("Analysis cancelled by user.");

    state.analysisResult = result;
    const rows = result.ranking
      .map((item) => `<p><strong>${item.category}:</strong> ${item.score} visual similarity points (not probability)</p>`)
      .join("");
    const sceneRows = result.scenes
      .map((item) => `<li>${formatTime(item.time)} — <strong>${item.category}</strong> (${Math.round(item.score * 100)} similarity points)</li>`)
      .join("");

    $("analysis").innerHTML = `
      <p><strong>AI mode:</strong> Hybrid (online model download, on-device inference)</p>
      <p><strong>AI model:</strong> ${result.model}</p>
      <p><strong>Frames analyzed:</strong> ${result.framesAnalyzed}</p>
      <p><strong>Continuous visual sequences:</strong> ${(result.visualBeats || []).length}</p>
      <h3>Style ranking</h3>
      ${rows}
      <h3>Frame results</h3>
      <ul>${sceneRows}</ul>
      <p>${result.note}</p>
    `;
    setProgress(100);
    setStatus("AI analysis complete. Choose a style and start editing. Visual matches are estimates; check the detected moments before export.");
  } catch (error) {
    console.error(error);
    const message = error?.message || "Unknown analysis error";
    if (state.cancelRequested) {
      $("analysis").textContent = "Analysis cancelled. You can start Analyze Video again when ready.";
      setStatus("Analysis cancelled.");
    } else {
    const isDecode = /decode|frame|seek|media error|codec|video format/i.test(message);
    $("analysis").textContent = "AI analysis failed: " + message +
      (isDecode
        ? (Capacitor.isNativePlatform()
          ? " The browser decoder could not read this file. Use Select video (Android native) and choose the same video; Friday can analyze it with Android's native decoder."
          : " The browser frame decoder may not support this codec. Try an H.264 MP4, or open Friday in the installed Android app and use Select video (Android native).")
        : " If this is the first run, check internet access for the AI model download.");
    setStatus("AI analysis failed.");
    }
  } finally {
    state.operation = null;
    state.cancelRequested = false;
    $("cancelExportBtn").hidden = true;
    $("cancelExportBtn").disabled = false;
    $("cancelExportBtn").textContent = "Cancel Export";
    state.busy = false;
    setProcessingControls(false);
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



async function hasAudioStream(ffmpeg, inputName) {
  try {
    const exitCode = await ffmpeg.exec([
      "-i", inputName, "-map", "0:a:0", "-t", "0.1", "-f", "null", "-"
    ]);
    return exitCode === 0;
  } catch {
    return false;
  }
}

async function exportSceneMontage(ffmpeg, inputName, outputName, clips, videoFilter, withAudio) {
  // 720p gets a higher-quality encode; 480p uses a slightly higher CRF
  // to keep file size and thermal load reasonable on Android phones.
  const exportHeight = Number(state.quality) || 720;
  const videoCrf = exportHeight <= 480 ? 24 : 20;
  const audioBitrate = exportHeight <= 480 ? "96k" : "128k";
  // Encode one short segment at a time. This avoids a giant filter graph that
  // can stall or exhaust memory on Android browsers.
  const list = [];
  for (let index = 0; index < clips.length; index++) {
    if (state.cancelRequested) throw new Error("Export cancelled by user.");
    const clip = clips[index];
    const partName = `friday-part-${index}.mp4`;
    const clipFilter = getVideoFilter(
      state.style === "mixed" ? (clip.category || "romantic") : state.style,
      clip.visualStats,
      clip.faceFocus
    );
    const args = [
      "-y",
      "-ss", clip.start.toFixed(3),
      "-i", inputName,
      "-t", clip.duration.toFixed(3),
      // Keep picture cuts clean. Fading every shot to/from black creates
      // repeated flashes and looks less professional than intentional cuts.
      // Audio receives short fades below to avoid clicks between segments.
      // Normalize every part to the same frame rate and pixel format so
      // concat demuxer stream-copy sees matching video stream parameters.
      "-vf", [
        clipFilter,
        Number(state.speed) !== 1 ? "setpts=" + (1 / Number(state.speed)).toFixed(5) + "*PTS" : "",
        // Motion-compensated interpolation can make half-speed footage smoother.
        // It is optional because it is CPU-heavy on Android; retry without it
        // automatically if this FFmpeg build does not support the filter.
        state.smoothSlowMotion && Number(state.speed) < 1
          ? "minterpolate=fps=30:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1"
          : "",
        "fps=30",
        ...(state.cinematicFades && index === 0 ? ["fade=t=in:st=0:d=0.35:color=black"] : []),
        ...(state.cinematicFades && index === clips.length - 1 ? ["fade=t=out:st=" + Math.max(0, clip.duration / (Number(state.speed) || 1) - 0.35).toFixed(3) + ":d=0.35:color=black"] : [])
      ].filter(Boolean).join(","),
      "-r", "30",
      "-map", "0:v:0"
    ];
    if (withAudio) {
      args.push("-map", "0:a:0");
      const tempo = Number(state.speed) || 1;
      const audioFilters = [`atempo=${tempo}`];
      if (state.audioPolish) audioFilters.push("highpass=f=65", "lowpass=f=16500", "acompressor=threshold=0.125:ratio=2.0:attack=20:release=250", "alimiter=limit=0.95");
      const edgeFade = state.crossfadeTransitions ? 0.045 : 0.18;
      audioFilters.push(`afade=t=in:st=0:d=${edgeFade}`, `afade=t=out:st=${Math.max(0, clip.duration / tempo - edgeFade - 0.02).toFixed(3)}:d=${edgeFade}`);
      args.push("-af", audioFilters.join(","));
    }
    args.push("-c:v", "libx264", "-preset", "superfast", "-crf", String(videoCrf), "-pix_fmt", "yuv420p");
    if (withAudio) args.push("-c:a", "aac", "-b:a", audioBitrate, "-ar", "44100", "-ac", "2");
    args.push("-avoid_negative_ts", "make_zero", "-movflags", "+faststart", partName);

    setStatus(`Rendering selected clip ${index + 1} of ${clips.length}...`);
    setProgress(Math.round((index / clips.length) * 85));
    let exitCode = await ffmpeg.exec(args);
    if (exitCode !== 0 && state.smoothSlowMotion && Number(state.speed) < 1) {
      // Some bundled FFmpeg builds omit minterpolate. Retry this clip using
      // timestamp stretching only, preserving a valid slow-motion export.
      const fallbackArgs = [...args];
      const filterIndex = fallbackArgs.indexOf("-vf");
      if (filterIndex >= 0 && typeof fallbackArgs[filterIndex + 1] === "string") {
        fallbackArgs[filterIndex + 1] = fallbackArgs[filterIndex + 1]
          .replace(",minterpolate=fps=30:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1", "");
        setStatus("Smooth interpolation is unavailable; retrying this clip with compatible slow motion...");
        exitCode = await ffmpeg.exec(fallbackArgs);
      }
    }
    if (exitCode !== 0) throw new Error(`Could not render selected clip ${index + 1}.`);
    list.push(`file '${partName}'`);
  }

  if (state.cancelRequested) throw new Error("Export cancelled by user.");
  await ffmpeg.writeFile("friday-concat.txt", new TextEncoder().encode(list.join("\n") + "\n"));

  // Prefer short cinematic dissolves between shots; cap graph size for phones.
  if (state.crossfadeTransitions && clips.length >= 2 && clips.length <= 20) {
    const transition = 0.22;
    const speed = Number(state.speed) || 1;
    const durations = clips.map((clip) => Math.max(0.5, clip.duration / speed));
    if (durations.every((duration) => duration > transition + 0.15)) {
      const blendInputs = [];
      const blendFilters = [];
      for (let index = 0; index < clips.length; index++) {
        blendInputs.push("-i", "friday-part-" + index + ".mp4");
        blendFilters.push("[" + index + ":v:0]settb=AVTB,setpts=PTS-STARTPTS,format=yuv420p[v" + index + "]");
        if (withAudio) blendFilters.push("[" + index + ":a:0]aresample=44100,asetpts=PTS-STARTPTS[a" + index + "]");
      }
      let videoLabel = "v0";
      let audioLabel = "a0";
      let accumulated = durations[0];
      for (let index = 1; index < clips.length; index++) {
        const nextVideo = "vx" + index;
        const offset = Math.max(0.05, accumulated - transition).toFixed(3);
        blendFilters.push("[" + videoLabel + "][v" + index + "]xfade=transition=fade:duration=" + transition + ":offset=" + offset + "[" + nextVideo + "]");
        videoLabel = nextVideo;
        if (withAudio) {
          const nextAudio = "ax" + index;
          blendFilters.push("[" + audioLabel + "][a" + index + "]acrossfade=d=" + transition + ":c1=tri:c2=tri[" + nextAudio + "]");
          audioLabel = nextAudio;
        }
        accumulated += durations[index] - transition;
      }
      const blendArgs = ["-y", "-filter_complex_threads", "1", ...blendInputs, "-filter_complex", blendFilters.join(";"), "-map", "[" + videoLabel + "]"];
      if (withAudio) blendArgs.push("-map", "[" + audioLabel + "]", "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2");
      else blendArgs.push("-an");
      blendArgs.push("-c:v", "libx264", "-preset", "superfast", "-crf", String(videoCrf), "-pix_fmt", "yuv420p", "-movflags", "+faststart", outputName);
      setStatus("Blending clips with cinematic video and audio transitions...");
      const blendCode = await ffmpeg.exec(blendArgs);
      if (blendCode === 0) return;
      setStatus("Cinematic transitions are not supported; using compatible clean cuts...");
    }
  }

  setStatus("Joining finished clips (fast mode)...");
  const joinArgs = ["-y", "-f", "concat", "-safe", "0", "-i", "friday-concat.txt", "-c", "copy", "-movflags", "+faststart", outputName];
  let joinCode = await ffmpeg.exec(joinArgs);

  // Some Android decoders produce segment timestamps that cannot be stream-copied.
  // Retry by re-encoding the joined stream with consistent output settings.
  if (joinCode !== 0) {
    setStatus("Retrying video join with compatibility mode...");
    const retryArgs = [
      "-y", "-f", "concat", "-safe", "0", "-i", "friday-concat.txt",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", String(Math.min(26, videoCrf + 2)),
      "-pix_fmt", "yuv420p"
    ];
    if (withAudio) retryArgs.push("-c:a", "aac", "-b:a", audioBitrate, "-ar", "44100", "-ac", "2");
    else retryArgs.push("-an");
    retryArgs.push("-movflags", "+faststart", outputName);
    joinCode = await ffmpeg.exec(retryArgs);
  }

  if (joinCode !== 0) {
    // Last compatibility path: join small groups instead of opening every
    // rendered MP4 at once. On Android, the old all-at-once concat filter
    // could exhaust WebAssembly memory when a 1-3 minute montage contained
    // many short clips.
    setStatus("Joining clips in low-memory batches...");
    const batchSize = 4;
    const batchFiles = [];
    const encodeArgs = (args, destination) => {
      args.push(
        "-c:v", "libx264", "-preset", "ultrafast",
        "-crf", String(Math.min(26, videoCrf + 2)), "-pix_fmt", "yuv420p"
      );
      if (withAudio) args.push("-c:a", "aac", "-b:a", audioBitrate, "-ar", "44100", "-ac", "2");
      else args.push("-an");
      args.push("-movflags", "+faststart", destination);
      return args;
    };
    for (let offset = 0; offset < list.length; offset += batchSize) {
      if (state.cancelRequested) throw new Error("Export cancelled by user.");
      const batch = list.slice(offset, offset + batchSize);
      const batchIndex = batchFiles.length;
      const batchName = `friday-joined-${batchIndex}.mp4`;
      const inputs = [];
      for (const part of batch) {
        const match = part.match(/^file '(.+)'$/);
        if (!match) throw new Error("Invalid temporary clip list entry.");
        inputs.push("-i", match[1]);
      }
      let batchCode;
      if (batch.length === 1) {
        batchCode = await ffmpeg.exec([
          "-y", "-i", batch[0].match(/^file '(.+)'$/)[1],
          "-c", "copy", "-movflags", "+faststart", batchName
        ]);
      } else {
        const concatInputs = batch.map((_, index) =>
          withAudio ? `[${index}:v:0][${index}:a:0]` : `[${index}:v:0]`
        ).join("");
        const filter = withAudio
          ? `${concatInputs}concat=n=${batch.length}:v=1:a=1[outv][outa]`
          : `${concatInputs}concat=n=${batch.length}:v=1:a=0[outv]`;
        batchCode = await ffmpeg.exec(encodeArgs([
          "-y", "-filter_complex_threads", "1", ...inputs,
          "-filter_complex", filter, "-map", "[outv]",
          ...(withAudio ? ["-map", "[outa]"] : [])
        ], batchName));
      }
      if (batchCode !== 0) {
        const details = state.ffmpegLogs.slice(-10).join(" | ");
        throw new Error(`Low-memory join failed for clip batch ${batchIndex + 1}. FFmpeg: ${details || "No diagnostic log was returned."}`);
      }
      batchFiles.push(batchName);
      setProgress(Math.min(97, 90 + Math.round((batchFiles.length / Math.ceil(list.length / batchSize)) * 7)));
    }
    await ffmpeg.writeFile("friday-final-concat.txt",
      new TextEncoder().encode(batchFiles.map((name) => `file '${name}'`).join("\n") + "\n"));
    const finalListArgs = [
      "-y", "-f", "concat", "-safe", "0", "-i", "friday-final-concat.txt",
      "-c", "copy", "-movflags", "+faststart", outputName
    ];
    joinCode = await ffmpeg.exec(finalListArgs);
    if (joinCode !== 0) {
      setStatus("Final low-memory join needs one last compatible encode...");
      const finalEncode = [
        "-y", "-f", "concat", "-safe", "0", "-i", "friday-final-concat.txt",
        "-c:v", "libx264", "-preset", "ultrafast",
        "-crf", String(Math.min(28, videoCrf + 4)), "-pix_fmt", "yuv420p"
      ];
      if (withAudio) finalEncode.push("-c:a", "aac", "-b:a", audioBitrate, "-ar", "44100", "-ac", "2");
      else finalEncode.push("-an");
      finalEncode.push("-movflags", "+faststart", outputName);
      joinCode = await ffmpeg.exec(finalEncode);
    }
  }

  if (joinCode !== 0) {
    const details = state.ffmpegLogs.slice(-16).join(" | ");
    throw new Error("Could not join rendered clips after low-memory batch retries. FFmpeg: " + (details || "No diagnostic log was returned."));
  }
}
async function cleanupFfmpegWorkspace(ffmpeg) {
  // FFmpeg's in-memory filesystem survives between exports in the same app
  // session. Remove only Friday-owned temporary names so failed/previous
  // exports do not keep large MP4/WAV buffers alive and exhaust phone RAM.
  const files = [
    "input-video.mp4", "friday-output.mp4", "friday-concat.txt", "friday-final-concat.txt",
    "friday-subtitles.srt", "friday-subtitled.mp4",
    "background-music", "friday-with-music.mp4"
  ];
  for (let index = 0; index < 256; index++) files.push(`friday-part-${index}.mp4`);
  for (let index = 0; index < 128; index++) files.push(`friday-joined-${index}.mp4`);
  for (let index = 0; index < 256; index++) {
    files.push("friday-audio-" + String(index).padStart(3, "0") + ".wav");
  }
  for (const name of files) {
    try { await ffmpeg.deleteFile(name); } catch {}
  }
}

async function exportVideo() {
  if (!state.video && !state.nativeVideoUri) {
    alert("Please select a video first.");
    return;
  }

  if (state.busy) return;

  state.busy = true;
  state.operation = "export";
  state.cancelRequested = false;
  $("editBtn").disabled = true;
  $("analyzeBtn").disabled = true;
  $("cancelExportBtn").hidden = false;
  $("cancelExportBtn").disabled = false;
  $("cancelExportBtn").textContent = "Cancel Export";
  setProcessingControls(true);
  if (state.outputUrl) {
    URL.revokeObjectURL(state.outputUrl);
    state.outputUrl = null;
  }
  $("download").hidden = true;
  $("subtitleDownload").hidden = true;
  setProgress(0);

  let outputUrl = null;

  try {
    if (state.nativeVideoUri) {
      const metadata = state.nativeMetadata;
      if (state.music && !state.nativeMusicUri) {
        throw new Error("A browser-selected music file cannot be passed to Android's native exporter. Select the music again with the Android native music picker, or clear the browser music selection.");
      }
      const duration = getTargetDuration(metadata.duration);
      state.subtitleChunks = null;
      if (!state.analysisResult) {
        setStatus("Running on-device AI scene analysis...");
        state.analysisResult = await analyzeScenes(null, {
          duration: metadata.duration,
          nativeFrameProvider: async (time) => NativeEditor.extractFrame({
            uri: state.nativeVideoUri, time
          }),
          shouldCancel: () => state.cancelRequested,
          onProgress: (event) => {
            if (state.cancelRequested) throw new Error("Export cancelled by user.");
            if (event.stage === "frames") {
              setProgress(Math.round(event.current / event.total * 100));
              setStatus(`Android AI analyzing frame ${event.current}/${event.total}...`);
            }
          }
        });
      }
      if (state.cancelRequested) throw new Error("Export cancelled by user.");
      const playbackSpeed = Number(state.speed) || 1;
      const sourceDurationTarget = Math.min(metadata.duration, duration * playbackSpeed);
      const selection = chooseStyleClips(state.analysisResult, sourceDurationTarget, metadata.duration, state.style);
      const clips = selection.clips;
      state.outputNotice = selection.outputNotice;
      state.aiBrainReport = buildEmotionBrainReport({
        scenes: state.analysisResult?.scenes || [],
        clips,
        selectedStyle: state.style
      });
      state.outputNotice = [selection.outputNotice, state.aiBrainReport.summary, state.aiBrainReport.warning].filter(Boolean).join(" ");
      // Keep the native export payload in scope even when subtitles are off
      // or subtitle generation fails; in those cases pass an empty cue list.
      let outputTimelineChunks = [];
      if (state.subtitleMode !== "off") {
        try {
          setStatus("Android is extracting audio from the selected highlight scenes for subtitles...");
          if (state.subtitleUrl) URL.revokeObjectURL(state.subtitleUrl);
          state.subtitleUrl = null;
          state.subtitleChunks = null;
          $("subtitleDownload").hidden = true;
          state.nativeSubtitleAudioStarted = true;
          let audio;
          try {
            audio = await NativeEditor.extractAudioForSubtitles({
              uri: state.nativeVideoUri,
              clips
            });
          } finally {
            state.nativeSubtitleAudioStarted = false;
          }
          try {
            const audioUrl = Capacitor.convertFileSrc(audio.path);
            const audioResponse = await fetch(audioUrl);
            if (!audioResponse.ok) throw new Error("Android extracted subtitle audio, but Friday could not read it in the app.");
            const audioBytes = new Uint8Array(await audioResponse.arrayBuffer());
            const target = state.subtitleMode === "ja-en" ? "en" : state.subtitleMode === "ja-hi" ? "hi" : state.subtitleMode;
            state.nativeSubtitleProcessing = true;
            try {
              state.subtitleChunks = await createSubtitles(audioBytes, audio.durationSeconds, target, (event) => {
                if (event.stage === "transcribe") {
                  setStatus("Whisper Base is transcribing selected dialogue on this phone...");
                } else if (event.stage === "translate") {
                  setStatus("Translating subtitle " + event.current + "/" + event.total + "...");
                } else if (typeof event.progress === "number") {
                  const percent = Math.max(0, Math.min(100, Math.round(event.progress)));
                  const file = event.file ? String(event.file).split("/").pop() : "Whisper model files";
                  setProgress(percent);
                  setStatus(percent >= 100
                    ? "Subtitle model files downloaded. Initializing offline Whisper engine..."
                    : "Downloading offline subtitle model: " + percent + "% — " + file);
                } else if (event.status === "done") {
                  setStatus("Offline subtitle model is ready. Preparing speech recognition...");
                } else {
                  setStatus("Loading offline subtitle model. Keep Friday open and internet connected for the first download...");
                }
              }, () => state.cancelRequested);
              if (!Array.isArray(state.subtitleChunks) || state.subtitleChunks.length === 0) {
                throw new Error("No speech captions were detected in the selected highlight clips. Check that the source audio is clear and contains dialogue.");
              }
              const dialogueCheck = dialogueStyleWarning(state.subtitleChunks, state.style);
              if (dialogueCheck.warning) {
                state.outputNotice = [state.outputNotice, dialogueCheck.warning].filter(Boolean).join(" ");
                console.warn("Friday dialogue emotion check:", dialogueCheck);
              }
              state.aiBrainReport = buildEmotionBrainReport({
                scenes: state.analysisResult?.scenes || [],
                clips,
                dialogueChunks: state.subtitleChunks,
                selectedStyle: state.style
              });
              state.outputNotice = [selection.outputNotice, state.aiBrainReport.summary, state.aiBrainReport.warning].filter(Boolean).join(" ");
              console.info("Friday AI Brain report:", state.aiBrainReport);
            } finally {
              state.nativeSubtitleProcessing = false;
            }
          } finally {
            try { await NativeEditor.deleteSubtitleAudio({ path: audio.path }); }
            catch (cleanupError) { console.warn("Temporary subtitle audio cleanup failed:", cleanupError); }
          }
          if (state.cancelRequested) throw new Error("Export cancelled by user.");
          const speed = Number(state.speed) || 1;
          outputTimelineChunks = state.subtitleChunks
            .filter((caption) => caption && Number.isFinite(Number(caption.start)) &&
              Number.isFinite(Number(caption.end)) && Number(caption.end) > Number(caption.start) &&
              typeof caption.text === "string" && caption.text.trim())
            .map((caption) => ({
              ...caption,
              start: Number(caption.start) / speed,
              end: Number(caption.end) / speed,
              text: caption.text.trim()
            }));
          if (outputTimelineChunks.length === 0) {
            throw new Error("Subtitle model returned no valid timed captions for the selected clips.");
          }
          const srt = toSRT(outputTimelineChunks);
          state.subtitleUrl = URL.createObjectURL(new Blob([srt], { type: "text/plain;charset=utf-8" }));
          $("subtitleDownload").href = state.subtitleUrl;
          $("subtitleDownload").download = "Friday-" + state.subtitleMode + "-subtitles.srt";
          $("subtitleDownload").hidden = false;
          $("subtitleInfo").textContent = "Subtitles generated for the selected highlight clips and queued for Android MP4 rendering. The SRT is also available separately; verify subtitle playback in the saved video.";
        } catch (subtitleError) {
          if (state.cancelRequested) throw subtitleError;
          const reason = subtitleError?.message || String(subtitleError);
          $("subtitleInfo").textContent = "Subtitle generation failed: " + reason + ". Friday stopped this export so it does not silently produce a video without the requested subtitles.";
          console.error("Friday Android subtitle generation error:", subtitleError);
          throw new Error("Requested subtitles could not be generated; export stopped to avoid a misleading subtitle-free result. " + reason);
        }
      }
      if (state.cancelRequested) throw new Error("Export cancelled by user.");
      setStatus("Android Media3 is starting export...");
      $("cancelExportBtn").hidden = false;
      $("cancelExportBtn").disabled = false;
      let pollTimer;
      let inactivePolls = 0;
      pollTimer = setInterval(async () => {
        try {
          const p = await NativeEditor.getExportProgress();
          if (p.active) {
            inactivePolls = 0;
            setProgress(Math.max(0, Math.min(100, Number(p.progress) || 0)));
            setStatus(p.state === "starting" ? "Android export is starting..." : `Android export: ${p.progress}%`);
          } else if (++inactivePolls >= 6) {
            setStatus("Waiting for Android export response...");
          }
        } catch (error) { console.warn("Export progress unavailable", error); }
      }, 700);
      let saved;
      state.nativeExportStarted = true;
      try { saved = await NativeEditor.exportMontage({
        uri: state.nativeVideoUri,
        clips,
        height: Number(state.quality),
        aspect: state.aspect,
        style: state.style,
        filterPreset: state.filterPreset,
        filterIntensity: state.filterIntensity,
        speed: Number(state.speed),
        subtitles: outputTimelineChunks,
        cinematicFades: state.cinematicFades,
        crossfadeTransitions: state.crossfadeTransitions,
        audioPolish: state.audioPolish,
        smoothSlowMotion: state.smoothSlowMotion,
        musicUri: state.nativeMusicUri || undefined
      }); } finally {
        state.nativeExportStarted = false;
        clearInterval(pollTimer);
        $("cancelExportBtn").hidden = true;
        $("cancelExportBtn").disabled = false;
      }
      setProgress(100);
      const nativeWarning = saved.warning ? " " + saved.warning : "";
      setStatus((state.outputNotice ? state.outputNotice + " " : "") +
        "Native export complete. Saved in Movies/Friday on your phone." +
        (state.subtitleMode !== "off" ? " Subtitle cues were sent to the Android MP4 renderer; verify playback in the saved video. A separate SRT download is also available." : "") + nativeWarning);
      $("analysis").textContent = "Saved video: " + saved.fileName +
        " | Duration: " + formatTime((saved.durationMs || 0) / 1000) +
        " | Location: Movies/Friday." +
        (saved.warning ? " Warning: " + saved.warning : " Original audio is retained when present.");
      return;
    }

    const metadata = await getVideoMetadata(state.video);
    if (state.cancelRequested) throw new Error("Export cancelled by user.");
    const ffmpeg = await loadFFmpeg();
    if (state.cancelRequested) throw new Error("Export cancelled by user.");
    setStatus("Clearing temporary files from previous exports...");
    await cleanupFfmpegWorkspace(ffmpeg);

    const inputName = "input-video.mp4";
    const outputName = "friday-output.mp4";

    // FFmpeg.wasm copies the complete source into its in-memory virtual
    // filesystem. Large 15–30 minute files can duplicate hundreds of MB in RAM.
    // Prefer native Android Media3 for long/large sources instead of risking OOM.
    if (metadata.duration >= 15 * 60 || state.video.size >= 250 * 1024 * 1024) {
      throw new Error(
        "This is a long or large source video. For stable 15–30 minute editing on Android, return to Select video (Android native), choose the same file there, then Analyze and Export. Browser FFmpeg must hold the full source in memory and may crash on this phone."
      );
    }

    setStatus("Preparing video...");
    await writeInput(ffmpeg, state.video, inputName);
    if (state.cancelRequested) throw new Error("Export cancelled by user.");

    const duration = getTargetDuration(metadata.duration);
    if (!state.analysisResult) {
      setStatus("Analyzing video for your selected editing style...");
      state.analysisResult = await analyzeScenes(state.video, {
        videoElement: $("preview"),
        shouldCancel: () => state.cancelRequested,
        onProgress: (event) => {
          if (state.cancelRequested) throw new Error("Export cancelled by user.");
          if (event.stage === "frames") setStatus(`AI finding matching moments: ${event.current}/${event.total}`);
          else if (typeof event.progress === "number") setStatus("Loading visual AI model...");
        }
      });
    }
    if (state.cancelRequested) throw new Error("Export cancelled by user.");

    const playbackSpeed = Number(state.speed) || 1;
    // Select enough source footage to produce the requested final duration
    // after the playback-speed transform (slow motion needs more source time).
    const sourceDurationTarget = Math.min(metadata.duration, duration * playbackSpeed);
    const selection = chooseStyleClips(state.analysisResult, sourceDurationTarget, metadata.duration, state.style);
    let clips = selection.clips;
    state.outputNotice = selection.outputNotice;
    state.aiBrainReport = buildEmotionBrainReport({
      scenes: state.analysisResult?.scenes || [],
      clips,
      selectedStyle: state.style
    });
    state.outputNotice = [selection.outputNotice, state.aiBrainReport.summary, state.aiBrainReport.warning].filter(Boolean).join(" ");
    // Beat snapping remains disabled until audio can be extracted reliably
    // from MP4 containers without decoding the full source into Android RAM.
    const videoFilter = getVideoFilter();
  setStatus(state.outputNotice || `Friday selected ${clips.length} ${state.style} clips. Professional finishing: ${state.cinematicFades ? "cinematic fades" : "clean cuts"} + ${state.audioPolish ? "audio peak control" : "original dynamics"}.`);
    if (state.cancelRequested) throw new Error("Export cancelled by user.");

    let audioAvailable = await hasAudioStream(ffmpeg, inputName);
    if (state.cancelRequested) throw new Error("Export cancelled by user.");
    try {
      await exportSceneMontage(ffmpeg, inputName, outputName, clips, videoFilter, audioAvailable);
    } catch (joinError) {
      if (state.cancelRequested) throw new Error("Export cancelled by user.");
      const diagnostic = state.ffmpegLogs.slice(-18).join(" | ");
      // Never silently discard the original soundtrack to make a failed
      // export appear successful. The montage helper already retries with
      // re-encoding and the concat filter while retaining audio. If all
      // audio-preserving paths fail, report the real error for diagnosis.
      throw new Error(
        (joinError?.message || "Could not render/join the selected clips while preserving the original audio.") +
        (audioAvailable
          ? " Friday stopped rather than exporting a silent video. Try an H.264/AAC MP4 source or a shorter edit."
          : " The source video has no readable audio track.") +
        (diagnostic ? " | FFmpeg details: " + diagnostic : "")
      );
    }

    if (state.subtitleMode !== "off") {
      try {
      // Only transcribe audio belonging to the selected highlight clips.
      // A 30-minute source may yield a 1-minute edit; processing the full
      // soundtrack wastes CPU, model time and memory on dialogue never used.
      setStatus("Extracting speech only from selected highlight scenes...");
      const target = state.subtitleMode === "ja-en" ? "en" : state.subtitleMode === "ja-hi" ? "hi" : state.subtitleMode;
      const sourceSubtitleChunks = [];
      const expectedChunks = clips.length;
      let foundAudioChunk = false;
      for (let chunkIndex = 0; chunkIndex < clips.length; chunkIndex++) {
        if (state.cancelRequested) throw new Error("Export cancelled by user.");
        const clip = clips[chunkIndex];
        const audioName = "friday-audio-" + String(chunkIndex).padStart(3, "0") + ".wav";
        setStatus("Preparing subtitle audio " + (chunkIndex + 1) + "/" + expectedChunks + "...");
        const audioExit = await ffmpeg.exec([
          "-ss", String(clip.start), "-i", inputName, "-t", String(clip.duration),
          "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", audioName
        ]);
        if (audioExit !== 0) {
          console.warn("Could not extract subtitle audio for selected clip", chunkIndex);
          continue;
        }
        let wav;
        try { wav = await ffmpeg.readFile(audioName); } catch { wav = null; }
        if (!wav || wav.length < 128) {
          try { await ffmpeg.deleteFile(audioName); } catch {}
          continue;
        }
        foundAudioChunk = true;
        const captions = await createSubtitles(wav, clip.duration, target, (event) => {
          if (event.stage === "translate") setStatus("Subtitle clip " + (chunkIndex + 1) + "/" + expectedChunks + " · translating line " + event.current + "/" + event.total);
          else setStatus("Subtitle clip " + (chunkIndex + 1) + "/" + expectedChunks + " · loading Whisper Base");
        }, () => state.cancelRequested);
        if (state.cancelRequested) throw new Error("Export cancelled by user.");
        for (const caption of captions) {
          sourceSubtitleChunks.push({
            ...caption,
            start: caption.start + clip.start,
            end: caption.end + clip.start
          });
        }
        try { await ffmpeg.deleteFile(audioName); } catch {}
      }
      if (!foundAudioChunk) throw new Error("No readable speech audio was extracted from the selected highlight clips. Check that the chosen scenes contain audio.");
      state.subtitleChunks = sourceSubtitleChunks;
       const dialogueCheck = dialogueStyleWarning(state.subtitleChunks, state.style);
       if (dialogueCheck.warning) {
         state.outputNotice = [state.outputNotice, dialogueCheck.warning].filter(Boolean).join(" ");
         console.warn("Friday dialogue emotion check:", dialogueCheck);
       }
       state.aiBrainReport = buildEmotionBrainReport({
         scenes: state.analysisResult?.scenes || [],
         clips,
         dialogueChunks: state.subtitleChunks,
         selectedStyle: state.style,
         dialogueTimeline: "source"
       });
       state.outputNotice = [selection.outputNotice, state.aiBrainReport.summary, state.aiBrainReport.warning].filter(Boolean).join(" ");
       console.info("Friday AI Brain report:", state.aiBrainReport);
      // Remap original-video caption times into the concatenated montage timeline.
      let montageOffset = 0;
      const montageSubtitles = [];
      for (const clip of clips) {
        const clipStart = clip.start;
        const clipEnd = clip.start + clip.duration;
        for (const caption of state.subtitleChunks) {
          const overlapStart = Math.max(caption.start, clipStart);
          const overlapEnd = Math.min(caption.end, clipEnd);
          if (overlapEnd <= overlapStart) continue;
          montageSubtitles.push({
            start: montageOffset + (overlapStart - clipStart) / (Number(state.speed) || 1),
            end: montageOffset + (overlapEnd - clipStart) / (Number(state.speed) || 1),
            text: caption.text
          });
        }
        montageOffset += clip.duration / (Number(state.speed) || 1);
      }
      montageSubtitles.sort((a, b) => a.start - b.start);
      if (!montageSubtitles.length) {
        throw new Error("Speech was detected, but no subtitle lines overlapped the selected highlight clips.");
      }
      const srt = toSRT(montageSubtitles);
      await ffmpeg.writeFile("friday-subtitles.srt", new TextEncoder().encode(srt));
      const subtitleBlob = new Blob([srt], { type: "application/x-subrip;charset=utf-8" });
      if (state.subtitleUrl) URL.revokeObjectURL(state.subtitleUrl);
      state.subtitleUrl = URL.createObjectURL(subtitleBlob);
      $("subtitleDownload").href = state.subtitleUrl;
      $("subtitleDownload").download = "Friday-" + state.subtitleMode + "-subtitles.srt";
      $("subtitleDownload").hidden = false;
      // Keep a downloadable SRT even if the MP4 muxer cannot add a subtitle
      // stream. Map only the intended video/audio streams; mapping every source
      // stream can fail on anime files containing attachments or data tracks.
      let embedded = false;
      try {
        const subtitledExit = await ffmpeg.exec([
          "-y", "-i", outputName, "-i", "friday-subtitles.srt",
          "-map", "0:v:0", "-map", "0:a?", "-map", "1:0",
          "-c:v", "copy", "-c:a", "copy", "-c:s", "mov_text",
          "-metadata:s:s:0", "language=" + (state.subtitleMode === "hi" || state.subtitleMode === "ja-hi" ? "hin" : "eng"),
          "-movflags", "+faststart", "friday-subtitled.mp4"
        ]);
        if (subtitledExit === 0) {
          const subtitledData = await ffmpeg.readFile("friday-subtitled.mp4");
          if (subtitledData?.length > 1024) {
            await ffmpeg.writeFile(outputName, subtitledData);
            embedded = true;
          }
        }
      } catch (embedError) {
        console.warn("Could not embed subtitle track; keeping separate SRT:", embedError);
      }
      $("subtitleInfo").textContent = embedded
        ? "Subtitles are embedded in the MP4 as a selectable track. The separate SRT download is also available."
        : "Subtitles were generated successfully as a separate SRT file. This device could not embed the subtitle track in the MP4.";
      } catch (subtitleError) {
        if (state.cancelRequested) throw subtitleError;
        const reason = subtitleError?.message || String(subtitleError);
        $("subtitleInfo").textContent = "Subtitle generation failed: " + reason + ". Friday stopped this export so it does not silently produce a video without the requested subtitles.";
        console.error("Friday browser subtitle generation error:", subtitleError);
        throw new Error("Requested subtitles could not be generated; export stopped to avoid a misleading subtitle-free result. " + reason);
      }
    }

    if (state.music) {
      setStatus("Adding optional background music...");
      await writeInput(ffmpeg, state.music, "background-music");
      const hasMontageAudio = await hasAudioStream(ffmpeg, outputName);
      const musicArgs = hasMontageAudio
        ? [
            "-i", outputName, "-stream_loop", "-1", "-i", "background-music",
            "-filter_complex", "[0:a]volume=1[original];[1:a]volume=0.18[music];[original][music]amix=inputs=2:duration=first:dropout_transition=2[audio]",
            "-map", "0:v:0", "-map", "[audio]", "-map", "0:s?"
          ]
        : [
            "-i", outputName, "-stream_loop", "-1", "-i", "background-music",
            "-map", "0:v:0", "-map", "1:a:0", "-map", "0:s?"
          ];
      musicArgs.push(
        "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-c:s", "copy",
        "-shortest", "friday-with-music.mp4"
      );
      const musicExit = await ffmpeg.exec(musicArgs);
      if (musicExit !== 0) throw new Error("Background music processing failed. Retry without music.");
      const mixed = await ffmpeg.readFile("friday-with-music.mp4");
      if (!mixed || mixed.length < 1024) throw new Error("Background music output is empty. Retry without music.");
      await ffmpeg.writeFile(outputName, mixed);
      try { await ffmpeg.deleteFile("friday-with-music.mp4"); } catch {}
    }

    if (state.cancelRequested) throw new Error("Export cancelled by user.");

    // A non-empty MP4 can still be truncated or contain a broken stream.
    // Decode the complete final video before offering it for download.
    setStatus("Verifying the finished MP4 video stream...");
    let validationExit = -1;
    try {
      validationExit = await ffmpeg.exec([
        "-v", "error", "-i", outputName, "-map", "0:v:0",
        "-f", "null", "-"
      ]);
    } catch (validationError) {
      throw new Error("Final MP4 validation could not run: " + (validationError?.message || validationError));
    }
    if (validationExit !== 0) {
      const diagnostic = state.ffmpegLogs.slice(-12).join(" | ");
      throw new Error("Final MP4 failed its full video-decode check; Friday will not offer a possibly damaged file." +
        (diagnostic ? " FFmpeg details: " + diagnostic : ""));
    }
    const data = await ffmpeg.readFile(outputName);
    if (!data || data.length < 1024) throw new Error("Final MP4 is empty or incomplete. Try 480p or a shorter output.");
    const blob = new Blob([data], { type: "video/mp4" });

    outputUrl = URL.createObjectURL(blob);
    state.outputUrl = outputUrl;

    const download = $("download");
    download.href = outputUrl;
    download.download = getOutputName();
    download.textContent = "Download Edited MP4";
    download.hidden = false;

    setProgress(100);
    setStatus(state.outputNotice ? state.outputNotice + " Export complete; the shorter video is ready." : "Export complete. Your video is ready.");

  } catch (error) {
    console.error("Friday export error:", error);
    if (state.cancelRequested) {
      setStatus("Export cancelled. Temporary files are being cleared.");
      $("analysis").textContent = "Export cancelled. Select Start AI Editing when you are ready to try again.";
      return;
    }
    const detail =
      error?.message ||
      (typeof error === "string" ? error : "") ||
      error?.toString?.() ||
      "Unknown FFmpeg/browser error. Check internet, memory and browser compatibility.";
    setStatus("Export failed: " + detail);
    $("analysis").textContent = "Export error details: " + detail +
      (state.nativeVideoUri
        ? ". This export used Android Media3. SharedArrayBuffer and FFmpeg worker messages do not diagnose this native export failure."
        : ". If this mentions SharedArrayBuffer, the browser needs cross-origin isolation. If it mentions worker/core, check the bundled FFmpeg engine.");
  } finally {
    if (state.ffmpeg?.loaded) {
      const temporaryFiles = [
        "input-video.mp4", "friday-concat.txt", "background-music",
        "friday-with-music.mp4", "friday-output.mp4",
        "friday-subtitles.srt", "friday-subtitled.mp4"
      ];
      // Subtitle extraction can create up to 60 thirty-second WAV chunks for
      // a 30-minute source. Remove every generated chunk even after a failure.
      for (let i = 0; i < 256; i++) {
        temporaryFiles.push("friday-audio-" + String(i).padStart(3, "0") + ".wav");
      }
      for (let i = 0; i < 256; i++) temporaryFiles.push("friday-part-" + i + ".mp4");
      for (const name of temporaryFiles) {
        try { await state.ffmpeg.deleteFile(name); } catch {}
      }
    }
    state.busy = false;
    state.operation = null;
    state.nativeExportStarted = false;
    state.cancelRequested = false;
    setProcessingControls(false);
    $("cancelExportBtn").hidden = true;
    $("cancelExportBtn").disabled = false;
    $("editBtn").disabled = false;
    $("analyzeBtn").disabled = false;
  }
}

$("editBtn").addEventListener("click", exportVideo);

window.addEventListener("beforeunload", () => {
  if (state.videoUrl) URL.revokeObjectURL(state.videoUrl);
  if (state.musicUrl) URL.revokeObjectURL(state.musicUrl);
  if (state.subtitleUrl) URL.revokeObjectURL(state.subtitleUrl);
  if (state.outputUrl) URL.revokeObjectURL(state.outputUrl);
  if (state.ffmpeg) state.ffmpeg.terminate();
});

setStatus("Friday is ready. Select a video to begin.");

// Register the Vite-packaged service worker. Root-level sw.js is not copied
// into dist, so registering it from the repository root silently failed.
if ("serviceWorker" in navigator && window.isSecureContext) {
  try {
    const appBase = new URL(import.meta.env.BASE_URL, window.location.href);
    const workerUrl = new URL("sw.js", appBase);
    navigator.serviceWorker.register(workerUrl.href, { scope: appBase.pathname })
      .then((registration) => registration.update().catch((error) => {
        console.warn("Friday service worker update check failed:", error);
      }))
      .catch((error) => console.warn("Friday offline support could not start:", error));
  } catch (error) {
    console.warn("Friday service worker registration failed:", error);
  }
}
