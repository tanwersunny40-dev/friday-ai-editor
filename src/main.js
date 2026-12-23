import { FFmpeg } from "@ffmpeg/ffmpeg";
import { fetchFile, toBlobURL } from "@ffmpeg/util";
import { analyzeVideoScenes } from "./ai-analyzer.js";
import { isValidSrtText, shiftSrtTimestamps } from "./srt-utils.js";

const app = document.querySelector("#app");
const isAndroid = /Android/i.test(navigator.userAgent || "");

app.innerHTML = `
<main class="container">
  <h1>FRIDAY AI VIDEO EDITOR</h1>
  <p class="subtitle">Tuned for 8 GB RAM · Android 16 · Auto Audio · Optional Music & SRT</p>

  <section class="panel">
    <h2>1. Select Video</h2>
    <input id="video" type="file" accept="video/*" />
    <p id="fileInfo" class="note">No video selected</p>
    <video id="preview" controls playsinline></video>
  </section>

  <section class="panel">
    <h2>2. Edit Settings</h2>
    <label for="style">Editing Style</label>
    <select id="style">
      <option value="romantic">Romantic</option>
      <option value="sad">Sad</option>
      <option value="fight">Anime Fight</option>
      <option value="comedy">Comedy</option>
    </select>

    <label for="duration">Output Duration</label>
    <select id="duration">
      <option value="auto">Auto (up to 3 min)</option>
      <option value="60">1 Minute</option>
      <option value="120">2 Minutes</option>
      <option value="180">3 Minutes</option>
    </select>

    <label for="format">Aspect Ratio</label>
    <select id="format">
      <option value="landscape">YouTube 16:9</option>
      <option value="portrait">Shorts / Reels 9:16</option>
    </select>

    <label for="quality">Resolution</label>
    <select id="quality">
      <option value="720" ${isAndroid ? "selected" : ""}>720p (8 GB RAM Balanced)</option>
      <option value="480">480p (Fastest / Low Heat)</option>
    </select>

    <label for="batchSize">Batch Size (RAM & Heat Control)</label>
    <select id="batchSize">
      <option value="4">4 Clips (Coolest / Lowest RAM)</option>
      <option value="6" selected>6 Clips (Balanced Default)</option>
      <option value="8">8 Clips (Faster / More Heat)</option>
    </select>

    <label for="lang">Voice Feedback</label>
    <select id="lang">
      <option value="hi-IN">Hindi</option>
      <option value="en-IN">English</option>
    </select>
  </section>

  <section class="panel">
    <h2>3. Background Music (Optional)</h2>
    <label class="toggle-row">
      <input id="enableMusic" type="checkbox" />
      <span>Background music add karein (optional)</span>
    </label>
    <div id="musicControls" hidden>
      <input id="music" type="file" accept="audio/*" />
      <p id="musicInfo" class="note">Original audio auto handle hoga; music optional hai</p>
      <label for="musicVol">Music Mix Level: <span id="musicVolVal">45%</span></label>
      <input id="musicVol" type="range" min="15" max="100" value="45" />
    </div>
  </section>

  <section class="panel">
    <h2>4. Subtitles (Optional)</h2>
    <label class="toggle-row">
      <input id="enableSubtitles" type="checkbox" />
      <span>Subtitles add karein (.srt file se)</span>
    </label>
    <div id="subtitleControls" hidden>
      <input id="subtitleFile" type="file" accept=".srt,text/plain" />
      <p id="subInfo" class="note">Koi .srt file select nahi hui</p>
      <label for="subSize">Subtitle Font Size: <span id="subSizeVal">20</span></label>
      <input id="subSize" type="range" min="14" max="36" value="20" />
      <label for="subOffset">Subtitle Timing Offset: <span id="subOffsetVal">0.0s</span></label>
      <input id="subOffset" type="range" min="-30" max="30" step="0.5" value="0" />
    </div>
  </section>

  <section class="panel">
    <h2>5. Engine & Export</h2>
    <div class="row">
      <button id="connect">Connect FFmpeg Engine</button>
      <button id="resetEngine" class="secondary" disabled>Free RAM</button>
    </div>
    <p id="status" aria-live="polite">Engine not connected</p>

    <button id="analyze" disabled>Analyze Best Scenes</button>
    <p id="analysisStatus" aria-live="polite">Waiting for video</p>

    <div class="row">
      <button id="edit" disabled>Start Auto Editing</button>
      <button id="cancelEdit" class="danger" disabled>Cancel</button>
    </div>
    <progress id="progress" value="0" max="100"></progress>
    <p id="progressText">0%</p>

    <a id="download" hidden download="Friday-Edited.mp4">Download Edited MP4</a>
    <a id="downloadSrt" class="secondary-link" hidden download="Friday-Subtitles.srt">Download Validated .srt</a>
  </section>
</main>
`;

const styleEl = document.createElement("style");
styleEl.textContent = `
* { box-sizing: border-box; }
body { margin: 0; background: #10121a; color: #f5f7ff; font-family: system-ui, Arial, sans-serif; }
.container { max-width: 640px; margin: auto; padding: 16px; }
h1 { color: #8ab4ff; text-align: center; margin-bottom: 4px; }
.subtitle { color: #a6aec4; text-align: center; margin-top: 0; font-size: 13px; }
.panel { background: #1c2030; padding: 16px; margin: 14px 0; border-radius: 12px; }
h2 { font-size: 17px; margin: 0 0 10px; }
label { display: block; font-size: 13px; color: #c7cde0; margin-top: 8px; }
.toggle-row { display: flex; align-items: center; gap: 10px; cursor: pointer; }
.toggle-row input { width: auto; margin: 0; }
.row { display: grid; grid-template-columns: 2fr 1fr; gap: 8px; }
input, select, button { width: 100%; padding: 12px; margin: 6px 0; border-radius: 8px; font-size: 15px; }
select, input[type="file"] { background: #fff; color: #111; }
button { border: 0; background: #426fe8; color: #fff; font-weight: 600; cursor: pointer; }
button.secondary { background: #333a52; }
button.danger { background: #a83246; }
button:disabled { opacity: 0.45; cursor: not-allowed; }
video { width: 100%; margin-top: 10px; border-radius: 8px; }
progress { width: 100%; height: 16px; margin-top: 8px; }
a { display: block; padding: 13px; margin-top: 10px; background: #247b50; color: #fff; text-align: center; border-radius: 8px; text-decoration: none; font-weight: 600; }
a.secondary-link { background: #2b4c7e; }
[hidden] { display: none !important; }
.note { color: #9fa8c2; font-size: 13px; }
`;
document.head.appendChild(styleEl);

const $ = (id) => document.getElementById(id);
let ffmpeg = new FFmpeg();

let engineReady = false;
let isBusy = false;
let cancelRequested = false;
let selectedFile = null;
let musicFile = null;
let subtitleFile = null;
let previewURL = null;
let outputURL = null;
let srtURL = null;
let bestScenes = [];
let clipLength = 3;

function speak(text) {
  if (!("speechSynthesis" in window)) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = $("lang").value;
    speechSynthesis.speak(u);
  } catch {}
}

function attachProgressListener(instance) {
  instance.on("progress", ({ progress }) => {
    const val = Math.max(0, Math.min(100, Math.round(progress * 100)));
    $("progress").value = val;
    $("progressText").textContent = `${val}%`;
  });
}
attachProgressListener(ffmpeg);

function setControlsLocked(locked) {
  for (const id of [
    "video",
    "music",
    "enableMusic",
    "musicVol",
    "subtitleFile",
    "enableSubtitles",
    "subSize",
    "subOffset",
    "style",
    "duration",
    "format",
    "quality",
    "batchSize",
    "lang"
  ]) {
    const el = $(id);
    if (el) el.disabled = locked;
  }
}

function revokeOutputUrls() {
  if (outputURL) {
    URL.revokeObjectURL(outputURL);
    outputURL = null;
  }
  if (srtURL) {
    URL.revokeObjectURL(srtURL);
    srtURL = null;
  }
}

function getBatchSize() {
  const raw = Number($("batchSize")?.value);
  return [4, 6, 8].includes(raw) ? raw : 6;
}

function formatOffsetLabel(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num === 0) return "0.0s";
  return `${num > 0 ? "+" : ""}${num.toFixed(1)}s`;
}

async function prepareValidatedSrt(file) {
  const raw = await file.text();
  if (!isValidSrtText(raw)) {
    throw new Error("Invalid .srt format. Timecodes (00:00:01,000 --> 00:00:04,000) check karein.");
  }
  return raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
}

function recreateEngine(statusMsg) {
  try { ffmpeg.terminate(); } catch {}
  ffmpeg = new FFmpeg();
  attachProgressListener(ffmpeg);
  engineReady = false;
  $("edit").disabled = true;
  $("cancelEdit").disabled = true;
  $("resetEngine").disabled = true;
  $("connect").textContent = "Connect FFmpeg Engine";
  $("connect").disabled = false;
  $("status").textContent = statusMsg;
}

$("musicVol").oninput = () => ($("musicVolVal").textContent = `${$("musicVol").value}%`);
$("subSize").oninput = () => ($("subSizeVal").textContent = $("subSize").value);
$("subOffset").oninput = () => ($("subOffsetVal").textContent = formatOffsetLabel($("subOffset").value));

$("enableMusic").onchange = () => {
  const enabled = $("enableMusic").checked;
  $("musicControls").hidden = !enabled;
  if (!enabled) {
    musicFile = null;
    $("music").value = "";
    $("musicInfo").textContent = "Original audio auto handle hoga; music optional hai";
  }
};

$("music").onchange = () => {
  musicFile = $("music").files[0] || null;
  $("musicInfo").textContent = musicFile
    ? `Selected: ${musicFile.name} (original audio ke saath auto-balance hoga)`
    : "Original audio auto handle hoga; music optional hai";
};

$("enableSubtitles").onchange = () => {
  $("subtitleControls").hidden = !$("enableSubtitles").checked;
};

$("subtitleFile").onchange = () => {
  subtitleFile = $("subtitleFile").files[0] || null;
  $("subInfo").textContent = subtitleFile ? `Selected: ${subtitleFile.name}` : "Koi .srt file select nahi hui";
};

$("video").onchange = () => {
  if (isBusy) return;
  selectedFile = $("video").files[0] || null;
  revokeOutputUrls();
  $("download").hidden = true;
  $("downloadSrt").hidden = true;
  if (!selectedFile) return;

  if (previewURL) URL.revokeObjectURL(previewURL);
  previewURL = URL.createObjectURL(selectedFile);
  $("preview").src = previewURL;
  const mb = (selectedFile.size / 1048576).toFixed(1);
  $("fileInfo").textContent = `${selectedFile.name} (${mb} MB)${selectedFile.size > 450 * 1048576 ? " · 480p recommended" : ""}`;
  bestScenes = [];
  $("analyze").disabled = false;
  $("edit").disabled = true;
};

async function connectEngine() {
  $("connect").disabled = true;
  $("resetEngine").disabled = true;
  $("status").textContent = "Loading FFmpeg core...";
  const base =
    import.meta.env?.VITE_FFMPEG_CDN ||
    "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm";
  const coreURL = await toBlobURL(`${base}/ffmpeg-core.js`, "text/javascript");
  const wasmURL = await toBlobURL(`${base}/ffmpeg-core.wasm`, "application/wasm");
  await ffmpeg.load({ coreURL, wasmURL });
  engineReady = true;
  $("status").textContent = "FFmpeg Engine Connected";
  $("connect").textContent = "Engine Connected";
  $("resetEngine").disabled = isBusy;
  $("edit").disabled = isBusy || bestScenes.length === 0;
}

$("connect").onclick = async () => {
  if (isBusy || engineReady) return;
  try {
    await connectEngine();
    speak("Engine connected.");
  } catch (err) {
    $("status").textContent = `FFmpeg error: ${err.message}`;
    $("connect").disabled = false;
  }
};

$("resetEngine").onclick = () => {
  if (isBusy) return;
  revokeOutputUrls();
  $("download").hidden = true;
  $("downloadSrt").hidden = true;
  recreateEngine("RAM freed. Reconnect when ready.");
};

$("cancelEdit").onclick = () => {
  if (!isBusy) return;
  cancelRequested = true;
  $("cancelEdit").disabled = true;
  $("status").textContent = "Cancelling export & freeing RAM...";
  recreateEngine("Export cancelled. Reconnect engine to try again.");
};

$("analyze").onclick = async () => {
  if (!selectedFile || isBusy) return;
  isBusy = true;
  setControlsLocked(true);
  $("analyze").disabled = true;
  $("edit").disabled = true;
  $("connect").disabled = true;
  $("resetEngine").disabled = true;

  try {
    const res = await analyzeVideoScenes(
      selectedFile,
      $("style").value,
      $("duration").value,
      (msg) => ($("analysisStatus").textContent = msg)
    );
    bestScenes = res.selectedScenes;
    clipLength = res.clipLength;
    speak(`${bestScenes.length} scenes selected.`);
  } catch (err) {
    $("analysisStatus").textContent = `Analysis failed: ${err.message}`;
  } finally {
    isBusy = false;
    setControlsLocked(false);
    $("analyze").disabled = !selectedFile;
    $("connect").disabled = engineReady;
    $("resetEngine").disabled = !engineReady;
    $("edit").disabled = !engineReady || bestScenes.length === 0;
  }
};

function getVideoFilter(style, format, quality, dur) {
  let grade = "eq=contrast=1.05:saturation=1.05";
  if (style === "romantic") grade = "eq=brightness=0.04:saturation=1.22:contrast=1.06";
  if (style === "sad") grade = "hue=s=0.15,eq=brightness=-0.04:contrast=1.12";
  if (style === "fight") grade = "eq=contrast=1.3:saturation=1.3:brightness=0.02";
  if (style === "comedy") grade = "eq=brightness=0.06:saturation=1.35:contrast=1.08";

  const w = format === "portrait" ? (quality === "480" ? 480 : 720) : quality === "480" ? 854 : 1280;
  const h = format === "portrait" ? (quality === "480" ? 854 : 1280) : quality === "480" ? 480 : 720;
  const fadeOutStart = Math.max(0.1, dur - 0.35).toFixed(2);

  return `${grade},scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},fade=t=in:st=0:d=0.35,fade=t=out:st=${fadeOutStart}:d=0.35`;
}

async function hasAudioStream(fileName) {
  const probeOut = "probe.wav";
  const code = await ffmpeg.exec(["-i", fileName, "-vn", "-ac", "1", "-t", "0.2", "-y", probeOut]);
  try { await ffmpeg.deleteFile(probeOut); } catch {}
  return code === 0;
}

function throwIfCancelled() {
  if (cancelRequested) {
    throw new Error("Export cancelled by user.");
  }
}

async function renderBatch(inputName, scenes, batchIdx, vf, sourceHasAudio, hasBgMusic) {
  const batchFiles = [];
  const origAutoGain = hasBgMusic ? "0.85" : "1.0";

  for (let i = 0; i < scenes.length; i++) {
    throwIfCancelled();
    const outName = `b${batchIdx}-c${i}.mp4`;
    const args = ["-ss", String(scenes[i].time), "-i", inputName, "-t", String(clipLength)];
    if (!sourceHasAudio) {
      args.push("-f", "lavfi", "-t", String(clipLength), "-i", "anullsrc=channel_layout=stereo:sample_rate=44100");
    }
    args.push("-vf", vf, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "26", "-pix_fmt", "yuv420p");
    if (sourceHasAudio) {
      args.push("-c:a", "aac", "-ar", "44100", "-ac", "2", "-af", `volume=${origAutoGain}`);
    } else {
      args.push("-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-ar", "44100", "-ac", "2", "-shortest");
    }
    args.push("-y", outName);
    const code = await ffmpeg.exec(args);
    throwIfCancelled();
    if (code !== 0) throw new Error(`Batch ${batchIdx + 1} clip ${i + 1} failed.`);
    batchFiles.push(outName);
  }

  const listName = `batch-${batchIdx}.txt`;
  const mergedName = `batch-${batchIdx}.mp4`;
  await ffmpeg.writeFile(listName, new TextEncoder().encode(batchFiles.map((f) => `file '${f}'`).join("\n")));
  const joinCode = await ffmpeg.exec(["-f", "concat", "-safe", "0", "-i", listName, "-c", "copy", "-y", mergedName]);
  throwIfCancelled();
  if (joinCode !== 0) throw new Error(`Batch ${batchIdx + 1} merge failed.`);

  for (const f of [...batchFiles, listName]) {
    try { await ffmpeg.deleteFile(f); } catch {}
  }
  return mergedName;
}

$("edit").onclick = async () => {
  if (!selectedFile || !engineReady || bestScenes.length === 0 || isBusy) return;

  const wantsMusic = $("enableMusic").checked && Boolean(musicFile);
  const wantsSubtitles = $("enableSubtitles").checked;
  if (wantsSubtitles && !subtitleFile) {
    $("status").textContent = "Subtitles ON hain—pehle .srt file chunein ya checkbox band karein.";
    return;
  }

  isBusy = true;
  cancelRequested = false;
  setControlsLocked(true);
  $("edit").disabled = true;
  $("analyze").disabled = true;
  $("connect").disabled = true;
  $("resetEngine").disabled = true;
  $("cancelEdit").disabled = false;
  revokeOutputUrls();
  $("download").hidden = true;
  $("downloadSrt").hidden = true;
  $("progress").value = 0;

  const inputName = "input.mp4";
  const batchSize = getBatchSize();
  const batchOutputs = [];
  const tempFiles = [inputName, "final-list.txt", "joined.mp4", "music-out.mp4", "sub-out.mp4", "music.audio", "subs.srt"];

  try {
    let shiftedSrt = null;
    if (wantsSubtitles) {
      const rawSrt = await prepareValidatedSrt(subtitleFile);
      const offsetSec = Number($("subOffset")?.value || 0);
      shiftedSrt = shiftSrtTimestamps(rawSrt, offsetSec);

      srtURL = URL.createObjectURL(new Blob([shiftedSrt], { type: "text/plain;charset=utf-8" }));
      $("downloadSrt").href = srtURL;
      $("downloadSrt").download = offsetSec === 0
        ? "Friday-Subtitles.srt"
        : `Friday-Subtitles-${offsetSec > 0 ? "+" : ""}${offsetSec.toFixed(1)}s.srt`;
      $("downloadSrt").hidden = false;
    }

    await ffmpeg.writeFile(inputName, await fetchFile(selectedFile));
    throwIfCancelled();
    const sourceHasAudio = await hasAudioStream(inputName);
    const vf = getVideoFilter($("style").value, $("format").value, $("quality").value, clipLength);
    const musicVol = Number($("musicVol")?.value || 45) / 100;

    for (let start = 0, b = 0; start < bestScenes.length; start += batchSize, b++) {
      throwIfCancelled();
      const slice = bestScenes.slice(start, start + batchSize);
      $("status").textContent = `Rendering batch ${b + 1} (${slice.length} clips)...`;
      batchOutputs.push(await renderBatch(inputName, slice, b, vf, sourceHasAudio, wantsMusic));
    }

    await ffmpeg.writeFile("final-list.txt", new TextEncoder().encode(batchOutputs.map((f) => `file '${f}'`).join("\n")));
    const joinCode = await ffmpeg.exec(["-f", "concat", "-safe", "0", "-i", "final-list.txt", "-c", "copy", "-y", "joined.mp4"]);
    throwIfCancelled();
    if (joinCode !== 0) throw new Error("Final join failed.");

    let currentVideo = "joined.mp4";

    if (wantsMusic) {
      $("status").textContent = "Auto-balancing background music...";
      await ffmpeg.writeFile("music.audio", await fetchFile(musicFile));
      const filterComplex = sourceHasAudio
        ? `[0:a]volume=1.0[a0];[1:a]volume=${musicVol.toFixed(2)}[a1];[a0][a1]amix=inputs=2:duration=first:normalize=0[aout]`
        : `[1:a]volume=${musicVol.toFixed(2)}[aout]`;

      const mixCode = await ffmpeg.exec([
        "-i", currentVideo,
        "-stream_loop", "-1",
        "-i", "music.audio",
        "-filter_complex", filterComplex,
        "-map", "0:v:0",
        "-map", "[aout]",
        "-c:v", "copy",
        "-c:a", "aac",
        "-b:a", "128k",
        "-shortest",
        "-y", "music-out.mp4"
      ]);
      throwIfCancelled();
      if (mixCode !== 0) throw new Error("Music mix failed.");
      currentVideo = "music-out.mp4";
    }

    let burnNote = "";
    if (wantsSubtitles && shiftedSrt) {
      $("status").textContent = "Burning optional subtitles...";
      await ffmpeg.writeFile("subs.srt", new TextEncoder().encode(shiftedSrt));
      const fontSize = Number($("subSize").value);
      const subFilter = `subtitles=subs.srt:charenc=UTF-8:force_style='FontSize=${fontSize},PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2'`;
      const subCode = await ffmpeg.exec([
        "-i", currentVideo,
        "-vf", subFilter,
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-crf", "26",
        "-pix_fmt", "yuv420p",
        "-c:a", "copy",
        "-y", "sub-out.mp4"
      ]);
      throwIfCancelled();
      if (subCode === 0) {
        currentVideo = "sub-out.mp4";
      } else {
        burnNote = " (Burn skip hua; shifted .srt download available hai)";
      }
    }

    const outData = await ffmpeg.readFile(currentVideo);
    outputURL = URL.createObjectURL(new Blob([outData], { type: "video/mp4" }));
    $("download").href
