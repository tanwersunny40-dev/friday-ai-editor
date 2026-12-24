
import { FFmpeg } from "@ffmpeg/ffmpeg";
import { fetchFile, toBlobURL } from "@ffmpeg/util";
import "./style.css";

const app = document.querySelector("#app");

const state = {
  video: null,
  videoUrl: null,
  music: null,
  musicUrl: null,
  subtitles: "",
  style: "romantic",
  aspect: "16:9",
  duration: "auto",
  quality: "720",
  ffmpeg: null,
  busy: false
};

app.innerHTML = `
  <main class="container">
    <header class="header">
      <div class="logo">FRIDAY</div>
      <div class="version">AI VIDEO EDITOR 3.3.1</div>
      <p>Offline-first intelligent video editing</p>
    </header>

    <section class="panel">
      <h2>1. Select Video</h2>
      <label class="upload">
        <input id="videoInput" type="file" accept="video/*">
        <span>Select your video</span>
      </label>
      <p id="videoInfo">No video selected</p>
      <video id="preview" controls playsinline></video>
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
        <option value="auto">Automatic</option>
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
      <label class="upload">
        <input id="musicInput" type="file" accept="audio/*">
        <span>Select background music</span>
      </label>
      <p id="musicInfo">Original video audio will be preserved if no music is selected.</p>
    </section>

    <section class="panel">
      <h2>5. Subtitles (Optional)</h2>
      <textarea id="subtitles" rows="4"
        placeholder="Paste SRT subtitle text here"></textarea>
    </section>

    <section class="panel">
      <h2>6. Friday AI Analysis</h2>
      <button id="analyzeBtn">Analyze Video</button>
      <div id="analysis">Waiting for video analysis...</div>
    </section>

    <section class="panel">
      <h2>7. Automatic Editing</h2>
      <button id="editBtn">Start AI Editing</button>
      <div id="progress">Ready</div>
      <progress id="progressBar" value="0" max="100"></progress>
      <a id="download" hidden>Download Edited Video</a>
    </section>
  </main>
`;

const $ = (id) => document.getElementById(id);

const setStatus = (message) => {
  $("progress").textContent = message;
};

function setProgress(value) {
  $("progressBar").value = Math.max(0, Math.min(100, value));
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

  if (!file.type.startsWith("video/")) {
    alert("Please select a valid video.");
    return;
  }

  if (state.videoUrl) URL.revokeObjectURL(state.videoUrl);

  state.video = file;
  state.videoUrl = URL.createObjectURL(file);

  $("preview").src = state.videoUrl;
  $("videoInfo").textContent =
    `${file.name} | ${formatSize(file.size)}`;

  $("analysis").textContent = "Video ready for analysis.";
  $("download").hidden = true;
});

$("musicInput").addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  if (!file) return;

  if (!file.type.startsWith("audio/")) {
    alert("Please select a valid audio file.");
    return;
  }

  if (state.musicUrl) URL.revokeObjectURL(state.musicUrl);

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

$("subtitles").addEventListener("input", (event) => {
  state.subtitles = event.target.value;
});

async function loadFFmpeg() {
  if (state.ffmpeg?.loaded) return state.ffmpeg;

  setStatus("Loading video engine...");
  const ffmpeg = new FFmpeg();

  ffmpeg.on("progress", ({ progress }) => {
    setProgress(Math.round(progress * 100));
  });

  const baseURL =
    "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd";

  await ffmpeg.load({
    coreURL: await toBlobURL(
      `${baseURL}/ffmpeg-core.js`,
      "text/javascript"
    ),
    wasmURL: await toBlobURL(
      `${baseURL}/ffmpeg-core.wasm`,
      "application/wasm"
    )
  });

  state.ffmpeg = ffmpeg;
  return ffmpeg;
}

async function getVideoMetadata(file) {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);

    video.preload = "metadata";
    video.onloadedmetadata = () => {
      const result = {
        duration: video.duration,
        width: video.videoWidth,
        height: video.videoHeight
      };

      URL.revokeObjectURL(url);
      resolve(result);
    };

    video.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Video metadata could not be read."));
    };

    video.src = url;
  });
}

function getTargetDuration(videoDuration) {
  if (state.duration === "auto") {
    return videoDuration;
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

async function analyzeVideo() {
  if (!state.video) {
    alert("Please select a video first.");
    return;
  }

  if (state.busy) return;

  state.busy = true;
  $("analyzeBtn").disabled = true;

  try {
    setStatus("Reading video information...");
    setProgress(10);

    const metadata = await getVideoMetadata(state.video);

    const duration = formatTime(metadata.duration);
    const resolution = `${metadata.width} × ${metadata.height}`;

    $("analysis").innerHTML = `
      <p><strong>Video duration:</strong> ${duration}</p>
      <p><strong>Resolution:</strong> ${resolution}</p>
      <p><strong>File size:</strong> ${formatSize(state.video.size)}</p>
      <p><strong>Selected style:</strong> ${state.style}</p>
      <p><strong>Analysis:</strong> Basic video metadata checked.</p>
      <p>Note: This version does not understand emotions or identify anime scenes semantically.</p>
    `;

    setProgress(100);
    setStatus("Basic analysis complete.");
  } catch (error) {
    console.error(error);
    setStatus("Analysis failed: " + error.message);
  } finally {
    state.busy = false;
    $("analyzeBtn").disabled = false;
  }
}

$("analyzeBtn").addEventListener("click", analyzeVideo);

function getOutputName() {
  return `Friday-${state.style}-${Date.now()}.mp4`;
}

async function writeInput(ffmpeg, file, name) {
  await ffmpeg.writeFile(name, await fetchFile(file));
}

function getSubtitleFilter() {
  if (!state.subtitles.trim()) return "";

  return "subtitles=subtitles.srt";
}

async function exportVideo() {
  if (!state.video) {
    alert("Please select a video first.");
    return;
  }

  if (state.busy) return;

  state.busy = true;
  $("editBtn").disabled = true;
  $("analyzeBtn").disabled = true;
  $("download").hidden = true;
  setProgress(0);

  let outputUrl = null;

  try {
    const metadata = await getVideoMetadata(state.video);
    const ffmpeg = await loadFFmpeg();

    const inputName = "input-video.mp4";
    const outputName = "friday-output.mp4";

    setStatus("Preparing video...");
    await writeInput(ffmpeg, state.video, inputName);

    const duration = getTargetDuration(metadata.duration);
    const videoFilter = getVideoFilter();

    const args = [
      "-i", inputName,
      "-t", String(duration),
      "-vf", videoFilter,
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-crf", "24",
      "-pix_fmt", "yuv420p"
    ];

    if (state.music) {
      setStatus("Adding optional background music...");
      await writeInput(ffmpeg, state.music, "background-music");

      args.push(
        "-stream_loop", "-1",
        "-i", "background-music",
        "-filter_complex",
        "[0:a]volume=1[original];[1:a]volume=0.18[music];[original][music]amix=inputs=2:duration=first:dropout_transition=2[audio]",
        "-map", "0:v:0",
        "-map", "[audio]"
      );
    } else {
      args.push(
        "-map", "0:v:0",
        "-map", "0:a?"
      );
    }

    args.push(
      "-c:a", "aac",
      "-b:a", "128k",
      "-movflags", "+faststart",
      "-shortest",
      outputName
    );

    setStatus("Friday is exporting your video...");
    await ffmpeg.exec(args);

    const data = await ffmpeg.readFile(outputName);
    const blob = new Blob([data], { type: "video/mp4" });

    outputUrl = URL.createObjectURL(blob);

    const download = $("download");
    download.href = outputUrl;
    download.download = getOutputName();
    download.textContent = "Download Edited MP4";
    download.hidden = false;

    setProgress(100);
    setStatus("Export complete. Your video is ready.");

  } catch (error) {
    console.error(error);
    setStatus("Export failed: " + error.message);
    alert("Video export failed. Try a shorter video or 480p quality.");
  } finally {
    state.busy = false;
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
