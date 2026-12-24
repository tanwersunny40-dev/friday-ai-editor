
import { FFmpeg } from "@ffmpeg/ffmpeg";
import { fetchFile, toBlobURL } from "@ffmpeg/util";
import { analyzeVideoScenes } from "./ai-analyzer.js";
import "./style.css";

const $ = (id) => document.getElementById(id);

$("app").innerHTML = `
<main class="shell">
<header><div class="brand">FRIDAY <span>AI EDITOR</span></div><p>Video editing assistant for Android</p></header>
<section class="panel">
<label class="field-title" for="videoFile">1. Select video</label>
<input id="videoFile" type="file" accept="video/*">
<video id="preview" controls playsinline></video>
<p id="fileInfo" class="muted">No video selected.</p>
</section>
<section class="panel grid">
<label>Editing look<select id="style">
<option value="romantic">Romantic</option><option value="sad">Sad</option>
<option value="fight">Anime Fight</option><option value="comedy">Comedy</option>
</select></label>
<label>Duration<select id="duration">
<option value="auto">Auto (full video)</option><option value="60">1 minute</option>
<option value="120">2 minutes</option><option value="180">3 minutes</option>
</select></label>
<label>Frame<select id="format">
<option value="landscape">Landscape 16:9</option><option value="portrait">Portrait 9:16</option>
<option value="original">Keep original aspect ratio</option>
</select></label>
<label>Resolution<select id="quality">
<option value="720">720p</option><option value="480">480p (Android low-memory)</option>
</select></label>
</section>
<section class="panel">
<label class="toggle"><input id="enableMusic" type="checkbox"> Add optional background music</label>
<div id="musicArea" class="subarea hidden">
<label class="field-title" for="musicFile">Music file</label><input id="musicFile" type="file" accept="audio/*">
<label>Music volume: <span id="musicVolText">25%</span><input id="musicVol" type="range" min="0" max="100" value="25"></label>
<label>Original audio volume: <span id="originalVolText">85%</span><input id="originalVol" type="range" min="0" max="100" value="85"></label>
</div>
<label class="toggle"><input id="enableSrt" type="checkbox"> Include optional SRT subtitles (separate file)</label>
<div id="srtArea" class="subarea hidden"><input id="srtFile" type="file" accept=".srt,text/plain"><p class="muted">SRT is trimmed to the exported opening section and downloaded separately. It is not burned into the MP4.</p></div>
</section>
<section class="panel analysis-panel">
<h2>AI Scene Analysis</h2>
<p class="muted">AI model classifies sampled video frames on this device. The model must download from the internet on first use; video frames are analyzed locally.</p>
<label class="toggle"><input id="autoSelect" type="checkbox" checked> Suggest highlight clips for selected editing style</label>
<button id="analyze" class="secondary" disabled>Analyze scenes with AI</button>
<div id="analysisSummary" class="analysis-summary muted">AI analysis has not run yet.</div>
<div id="sceneList" class="scene-list"></div>
</section>
<section class="panel actions">
<button id="loadEngine" class="secondary">Load editing engine</button>
<button id="edit" disabled>Create edited video</button>
<button id="cancel" class="danger" disabled>Cancel</button>
<div class="progressline"><progress id="progress" max="100" value="0"></progress><span id="progressText">0%</span></div>
<p id="status" class="status">Select a video to begin.</p><pre id="logs" aria-live="polite"></pre>
</section>
<section id="resultPanel" class="panel hidden">
<h2>Edited video</h2><video id="resultPreview" controls playsinline></video>
<a id="download" class="download" download="Friday-Edited.mp4">Download MP4</a>
<a id="downloadSrt" class="download hidden" download="Friday-Subtitles.srt">Download SRT</a>
</section>
<footer>First engine load needs internet. Keep this page open during export.</footer>
</main>`;

let ffmpeg = new FFmpeg();
let engineReady = false;
let busy = false;
let activeWorker = null;
let inputFile = null;
let musicFile = null;
let srtFile = null;
let inputUrl = null;
let outputUrl = null;
let srtUrl = null;
let logs = "";
let analysisResult = null;
let selectedHighlights = [];

function sayStatus(message) {
  $("status").textContent = message;
}

function addLog(message) {
  logs = (logs + String(message) + "\n").slice(-12000);
  $("logs").textContent = logs;
  $("logs").scrollTop = $("logs").scrollHeight;
}

function setProgress(value, message) {
  const n = Math.max(0, Math.min(100, Math.round(value)));
  $("progress").value = n;
  $("progressText").textContent = `${n}%`;
  if (message) sayStatus(message);
}

function updateButtons() {
  $("loadEngine").disabled = busy || engineReady;
  $("analyze").disabled = busy || !inputFile;
  $("edit").disabled = busy || !engineReady || !inputFile;
  $("cancel").disabled = !busy || !activeWorker;
}

function revoke(url) {
  if (url) URL.revokeObjectURL(url);
}

function extension(filename) {
  return String(filename).toLowerCase().match(/\.([a-z0-9]{1,5})$/)?.[1] || "mp4";
}

function parseSrtTimestamp(value) {
  const match = value.match(/^(\d{2}):(\d{2}):(\d{2}),(\d{3})$/);
  if (!match) return null;
  return Number(match[1]) * 3600 +
    Number(match[2]) * 60 +
    Number(match[3]) +
    Number(match[4]) / 1000;
}

function formatSrtTimestamp(seconds) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const milli = ms % 1000;

  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(milli).padStart(3, "0")}`;
}

function trimSrt(content, maxSeconds) {
  const blocks = content.replace(/\r/g, "").trim().split(/\n\s*\n/);
  const kept = [];

  for (const block of blocks) {
    const lines = block.split("\n");
    const timeIndex = lines.findIndex((line) => line.includes("-->"));
    if (timeIndex < 0) continue;

    const times = lines[timeIndex].split("-->");
    if (times.length !== 2) continue;

    const start = parseSrtTimestamp(times[0].trim());
    const end = parseSrtTimestamp(times[1].trim().split(/\s+/)[0]);

    if (start === null || end === null || start >= maxSeconds || end <= 0) continue;

    const clippedStart = Math.max(0, start);
    const clippedEnd = Math.min(maxSeconds, end);

    if (clippedEnd <= clippedStart) continue;

    kept.push(
      `${kept.length + 1}\n${formatSrtTimestamp(clippedStart)} --> ${formatSrtTimestamp(clippedEnd)}\n${lines.slice(timeIndex + 1).join("\n")}`
    );
  }

  return kept.join("\n\n") + (kept.length ? "\n" : "");
}

function getTargetDuration(duration) {
  const selected = $("duration").value;
  return selected === "auto" ? duration : Math.min(duration, Number(selected));
}

function getVideoDuration(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    let finished = false;

    const done = (callback, value) => {
      if (finished) return;
      finished = true;
      revoke(url);
      video.removeAttribute("src");
      video.load();
      callback(value);
    };

    video.preload = "metadata";

    video.onloadedmetadata = () =>
      Number.isFinite(video.duration) && video.duration > 0
        ? done(resolve, video.duration)
        : done(reject, new Error("Could not read video duration."));

    video.onerror = () =>
      done(reject, new Error("This video format cannot be read by the browser."));

    video.src = url;
  });
}

function makeVideoFilter(style, height, aspect) {
  let sizing;

  if (aspect === "landscape") {
    const width = Math.round(height * 16 / 9);
    sizing = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`;
  } else if (aspect === "portrait") {
    const width = height;
    const outHeight = Math.round(height * 16 / 9);
    sizing = `scale=${width}:${outHeight}:force_original_aspect_ratio=increase,crop=${width}:${outHeight}`;
  } else {
    sizing = `scale=-2:${height}:force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2`;
  }

  const looks = {
    romantic: "eq=saturation=1.16:contrast=1.04:brightness=0.02",
    sad: "eq=saturation=0.72:contrast=1.08:brightness=-0.02,colorbalance=bs=.04",
    fight: "eq=saturation=1.24:contrast=1.16:brightness=0.01,unsharp=5:5:0.55:5:5:0.0",
    comedy: "eq=saturation=1.20:contrast=1.03:brightness=0.025"
  };

  return `${sizing},${looks[style] || looks.romantic},setsar=1`;
}

function buildHighlightSuggestions(result) {
  if (!result || !Array.isArray(result.scenes)) return [];

  const mode = $("style").value;
  const target = getTargetDuration(result.duration);
  const candidates = [];

  for (const scene of result.scenes) {
    const score = scene.scores?.[mode] ?? 0;

    for (let start = scene.start; start < scene.end - 0.65; start += 6) {
      const end = Math.min(scene.end, start + 6);

      if (end - start >= 0.65) {
        candidates.push({ start, end, score });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  const chosen = [];
  let used = 0;

  for (const clip of candidates) {
    if (used >= target) break;

    const overlaps = chosen.some(
      (item) => clip.start < item.end && clip.end > item.start
    );

    if (overlaps) continue;

    const length = Math.min(clip.end - clip.start, target - used);
    if (length < 0.65) continue;

    chosen.push({ ...clip, end: clip.start + length });
    used += length;
  }

  return chosen.sort((a, b) => a.start - b.start);
}

function buildMontageArgs({
  sourceName,
  musicName,
  hasSourceAudio,
  clips,
  filter,
  quality,
  musicVolume,
  originalVolume
}) {
  const args = ["-hide_banner", "-i", sourceName];

  if (musicName) {
    args.push("-stream_loop", "-1", "-i", musicName);
  }

  const graph = [];
  const videoLabels = [];
  const audioLabels = [];

  clips.forEach((clip, index) => {
    const v = `v${index}`;

    graph.push(
      `[0:v:0]trim=start=${clip.start.toFixed(3)}:end=${clip.end.toFixed(3)},setpts=PTS-STARTPTS,${filter}[${v}]`
    );

    videoLabels.push(`[${v}]`);

    if (hasSourceAudio) {
      const a = `a${index}`;

      graph.push(
        `[0:a:0]atrim=start=${clip.start.toFixed(3)}:end=${clip.end.toFixed(3)},asetpts=PTS-STARTPTS[${a}]`
      );

      audioLabels.push(`[${a}]`);
    }
  });

  if (hasSourceAudio) {
    graph.push(
      `${videoLabels.map((_, i) => `[v${i}][a${i}]`).join("")}concat=n=${clips.length}:v=1:a=1[vout][sourceout]`
    );
  } else {
    graph.push(
      `${videoLabels.join("")}concat=n=${clips.length}:v=1:a=0[vout]`
    );
  }

  if (musicName && hasSourceAudio) {
    graph.push(
      `[sourceout]volume=${originalVolume}[original];[1:a:0]volume=${musicVolume}[music];[original][music]amix=inputs=2:duration=first:dropout_transition=2[aout]`
    );
  } else if (musicName) {
    const montageDuration = clips.reduce(
      (total, clip) => total + (clip.end - clip.start),
      0
    );

    graph.push(
      `[1:a:0]atrim=duration=${montageDuration.toFixed(3)},asetpts=PTS-STARTPTS,volume=${musicVolume}[aout]`
    );
  }

  args.push("-filter_complex", graph.join(";"), "-map", "[vout]");

  if (musicName) args.push("-map", "[aout]");
  else if (hasSourceAudio) args.push("-map", "[sourceout]");

  args.push(
    "-r", "30",
    "-c:v", "libx264",
    "-preset", "ultrafast",
    "-crf", quality === "480" ? "28" : "25",
    "-pix_fmt", "yuv420p"
  );

  if (hasSourceAudio || musicName) {
    args.push("-c:a", "aac", "-b:a", "160k");
  }

  args.push("-movflags", "+faststart", "friday-output.mp4");
  return args;
}

function showAnalysis(result) {
  selectedHighlights = $("autoSelect").checked
    ? buildHighlightSuggestions(result)
    : [];

  const scenes = result.scenes.length;

  $("analysisSummary").textContent =
    `${result.frameCount} frames classified · ${scenes} AI scene candidates · ${selectedHighlights.length} suggested clips · Model: ${result.model || "visual analysis"}. AI scores are estimates, not guaranteed emotion or story understanding.`;

  $("sceneList").innerHTML = selectedHighlights.length
    ? selectedHighlights.map((clip, i) =>
        `<div class="scene-row"><span>Clip ${i + 1}: ${clip.start.toFixed(1)}–${clip.end.toFixed(1)}s</span><strong>${Math.round(clip.score * 100)}%</strong></div>`
      ).join("")
    : `<p class="muted">No highlight suggestions. Try another style or video.</p>`;
}

function attachWorkerEvents(worker) {
  worker.on("log", ({ message }) => {
    if (message) addLog(message);
  });

  worker.on("progress", ({ progress }) => {
    if (busy && Number.isFinite(progress)) {
      setProgress(progress * 90, "Rendering video…");
    }
  });
}

async function loadEngine() {
  const worker = ffmpeg;
  activeWorker = worker;

  const base = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd";

  await worker.load({
    coreURL: await toBlobURL(`${base}/ffmpeg-core.js`, "text/javascript"),
    wasmURL: await toBlobURL(`${base}/ffmpeg-core.wasm`, "application/wasm")
  });

  if (activeWorker === worker) activeWorker = null;
}

async function sourceHasAudio(worker, sourceName) {
  const probeLines = [];

  const listener = ({ message }) => {
    if (message) probeLines.push(message);
  };

  worker.on("log", listener);

  try {
    await worker.exec(["-hide_banner", "-i", sourceName]);
  } catch {
    // This probe intentionally has no output file.
  } finally {
    worker.off("log", listener);
  }

  return probeLines.some((line) =>
    /Stream #\d+:\d+.*Audio:/i.test(line)
  );
}

function buildExportArgs({
  sourceName,
  musicName,
  hasSourceAudio,
  target,
  filter,
  quality,
  musicVolume,
  originalVolume
}) {
  const args = ["-hide_banner", "-i", sourceName];

  if (musicName) {
    args.push("-stream_loop", "-1", "-i", musicName);
  }

  args.push(
    "-t", String(target),
    "-map", "0:v:0",
    "-vf", filter,
    "-r", "30",
    "-c:v", "libx264",
    "-preset", "ultrafast",
    "-crf", quality === "480" ? "28" : "25",
    "-pix_fmt", "yuv420p"
  );

  if (!musicName) {
    args.push("-map", "0:a?", "-c:a", "aac", "-b:a", "128k");
  } else if (hasSourceAudio) {
    args.push(
      "-filter_complex",
      `[0:a]volume=${originalVolume}[original];[1:a]volume=${musicVolume}[music];[original][music]amix=inputs=2:duration=longest:dropout_transition=2[audioout]`,
      "-map", "[audioout]",
      "-c:a", "aac",
      "-b:a", "160k"
    );
  } else {
    args.push(
      "-map", "1:a:0",
      "-af", `volume=${musicVolume}`,
      "-c:a", "aac",
      "-b:a", "160k"
    );
  }

  args.push("-movflags", "+faststart", "friday-output.mp4");
  return args;
}

attachWorkerEvents(ffmpeg);

$("videoFile").addEventListener("change", (event) => {
  inputFile = event.target.files?.[0] || null;

  revoke(inputUrl);
  inputUrl = null;

  revoke(outputUrl);
  outputUrl = null;

  $("resultPanel").classList.add("hidden");
  analysisResult = null;
  selectedHighlights = [];

  $("analysisSummary").textContent = "Analysis has not run yet.";
  $("sceneList").innerHTML = "";

  $("download").removeAttribute("href");
  $("downloadSrt").classList.add("hidden");

  if (inputFile) {
    inputUrl = URL.createObjectURL(inputFile);
    $("preview").src = inputUrl;

    $("fileInfo").textContent =
      `${inputFile.name} · ${(inputFile.size / 1048576).toFixed(1)} MB`;

    sayStatus("Video selected. Load the editing engine or analyse scenes.");
  } else {
    $("preview").removeAttribute("src");
    $("fileInfo").textContent = "No video selected.";
  }

  updateButtons();
});

$("enableMusic").addEventListener("change", () => {
  $("musicArea").classList.toggle("hidden", !$("enableMusic").checked);
});

$("enableSrt").addEventListener("change", () => {
  $("srtArea").classList.toggle("hidden", !$("enableSrt").checked);
});

$("musicFile").addEventListener("change", (event) => {
  musicFile = event.target.files?.[0] || null;
});

$("srtFile").addEventListener("change", (event) => {
  srtFile = event.target.files?.[0] || null;
});

$("musicVol").addEventListener("input", (event) => {
  $("musicVolText").textContent = `${event.target.value}%`;
});

$("originalVol").addEventListener("input", (event) => {
  $("originalVolText").textContent = `${event.target.value}%`;
});

$("loadEngine").addEventListener("click", async () => {
  if (busy || engineReady) return;

  busy = true;
  updateButtons();
  sayStatus("Loading FFmpeg engine. Internet is required.");

  try {
    await loadEngine();

    if (!engineReady && ffmpeg.loaded) {
      engineReady = true;
    }

    addLog("FFmpeg engine loaded successfully.");
    sayStatus("Engine ready.");
  } catch (error) {
    addLog(`Engine load failed: ${error?.message || error}`);
    sayStatus("Could not load engine. Check internet and try again.");
  } finally {
    if (activeWorker === ffmpeg) activeWorker = null;
    busy = false;
    updateButtons();
  }
});

$("analyze").addEventListener("click", async () => {
  if (!inputFile || busy) return;

  busy = true;
  updateButtons();
  setProgress(0, "Starting AI scene analysis…");

  try {
    const style = $("style").value;

    const aiResult = await analyzeVideoScenes(
      inputFile,
      style,
      (message) => sayStatus(message)
    );

    analysisResult = {
      duration: aiResult.duration,
      frameCount: aiResult.scenes.length,
      step: "AI",
      model: aiResult.model,
      scenes: aiResult.scenes.map((scene) => ({
        start: scene.start,
        end: scene.end,
        duration: scene.end - scene.start,
        scores: { [style]: scene.score }
      }))
    };

    showAnalysis(analysisResult);

    setProgress(
      100,
      `AI analysis complete: ${analysisResult.scenes.length} candidate scenes.`
    );

    addLog(
      `AI analysis complete using ${aiResult.model}: ${aiResult.scenes.length} classified frames.`
    );

  } catch (error) {
    analysisResult = null;
    selectedHighlights = [];

    addLog(error?.stack || String(error));
    sayStatus(error?.message || "AI analysis failed.");

  } finally {
    busy = false;
    updateButtons();
  }
});

$("style").addEventListener("change", () => {
  if (analysisResult) {
    analysisResult = null;
    selectedHighlights = [];

    $("analysisSummary").textContent =
      "Editing style changed. Run AI analysis again for the new style.";

    $("sceneList").innerHTML = "";
  }
});

$("duration").addEventListener("change", () => {
  if (analysisResult) showAnalysis(analysisResult);
});

$("autoSelect").addEventListener("change", () => {
  if (analysisResult) showAnalysis(analysisResult);
});

$("edit").addEventListener("click", async () => {
  if (!inputFile || !engineReady || busy) return;

  busy = true;
  updateButtons();
  setProgress(0, "Preparing export…");

  const worker = ffmpeg;
  activeWorker = worker;
  const temporaryFiles = [];

  try {
    const duration = await getVideoDuration(inputFile);
    const target = getTargetDuration(duration);

    if (!Number.isFinite(target) || target <= 0) {
      throw new Error("Invalid output duration.");
    }

    const sourceName = `friday-source.${extension(inputFile.name)}`;

    await worker.writeFile(sourceName, await fetchFile(inputFile));
    temporaryFiles.push(sourceName);

    const musicEnabled =
      $("enableMusic").checked && Boolean(musicFile);

    let musicName = null;
    let hasSourceAudio = false;

    if (musicEnabled) {
      musicName = `friday-music.${extension(musicFile.name)}`;

      await worker.writeFile(musicName, await fetchFile(musicFile));
      temporaryFiles.push(musicName);

      hasSourceAudio = await sourceHasAudio(worker, sourceName);

    } else if ($("enableMusic").checked && !musicFile) {
      addLog(
        "Music was enabled but no music file was selected; original audio will be kept."
      );
    }

    const filter = makeVideoFilter(
      $("style").value,
      Number($("quality").value),
      $("format").valu
