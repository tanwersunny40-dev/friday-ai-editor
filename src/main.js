import { FFmpeg } from "@ffmpeg/ffmpeg";
import { fetchFile, toBlobURL } from "@ffmpeg/util";
import { analyzeVideoScenes } from "./ai-analyzer.js";
import { isValidSrtText, shiftSrtTimestamps } from "./srt-utils.js";

const $ = (id) => document.getElementById(id);
const isAndroid = /Android/i.test(navigator.userAgent || "");

document.querySelector("#app").innerHTML = `
<main class="wrap">
  <h1>FRIDAY AI</h1>
  <p class="sub">Android 16 · Auto Audio · Optional Music & SRT</p>
  <section class="card">
    <input id="video" type="file" accept="video/*" />
    <p id="fileInfo" class="note">No video selected</p>
    <video id="preview" controls playsinline></video>
    <div class="grid">
      <select id="style"><option value="romantic">Romantic</option><option value="sad">Sad</option><option value="fight">Fight</option><option value="comedy">Comedy</option></select>
      <select id="duration"><option value="auto">Auto (3m)</option><option value="60">1m</option><option value="120">2m</option><option value="180">3m</option></select>
      <select id="format"><option value="landscape">16:9</option><option value="portrait">9:16</option></select>
      <select id="quality"><option value="720" ${isAndroid ? "selected" : ""}>720p</option><option value="480">480p</option></select>
      <select id="batchSize"><option value="4">Batch 4</option><option value="6" selected>Batch 6</option><option value="8">Batch 8</option></select>
      <select id="lang"><option value="hi-IN">Hindi</option><option value="en-IN">English</option></select>
    </div>
  </section>
  <section class="card">
    <label><input id="enableMusic" type="checkbox" /> Optional Music</label>
    <div id="musicControls" hidden>
      <input id="music" type="file" accept="audio/*" />
      <label>Music Vol <span id="musicVolVal">45%</span><input id="musicVol" type="range" min="15" max="100" value="45" /></label>
    </div>
    <label><input id="enableSubtitles" type="checkbox" /> Optional Subtitles (.srt)</label>
    <div id="subtitleControls" hidden>
      <input id="subtitleFile" type="file" accept=".srt,text/plain" />
      <label>Size <span id="subSizeVal">20</span><input id="subSize" type="range" min="14" max="36" value="20" /></label>
      <label>Offset <span id="subOffsetVal">0.0s</span><input id="subOffset" type="range" min="-30" max="30" step="0.5" value="0" /></label>
    </div>
  </section>
  <section class="card">
    <div class="row"><button id="connect" type="button">Connect</button><button id="resetEngine" type="button" class="sec" disabled>Free RAM</button></div>
    <p id="status">Engine not connected</p>
    <button id="analyze" type="button" disabled>Analyze Scenes</button>
    <p id="analysisStatus">Waiting for video</p>
    <div class="row"><button id="edit" type="button" disabled>Export</button><button id="cancelEdit" type="button" class="err" disabled>Cancel</button></div>
    <progress id="progress" value="0" max="100"></progress>
    <button id="clearLogs" type="button" class="sec" hidden>Clear Logs</button>
    <pre id="logBox" hidden></pre>
    <a id="download" hidden download="Friday-Edited.mp4">Download MP4</a>
    <a id="downloadSrt" class="sec-link" hidden download="Friday-Subtitles.srt">Download .srt</a>
  </section>
</main>`;

const css = document.createElement("style");
css.textContent = `body{margin:0;background:#10121a;color:#f5f7ff;font-family:system-ui,sans-serif}.wrap{max-width:600px;margin:auto;padding:14px}.sub,.note{color:#9fa8c2;font-size:13px}.card{background:#1c2030;padding:14px;margin:10px 0;border-radius:12px}.grid,.row{display:grid;gap:8px;grid-template-columns:1fr 1fr}input,select,button{width:100%;padding:10px;margin:5px 0;border-radius:8px;font-size:14px}button{border:0;background:#426fe8;color:#fff;font-weight:600;cursor:pointer}.sec{background:#333a52}.err{background:#a83246}button:disabled{opacity:.45}video{width:100%;border-radius:8px}progress{width:100%}pre{background:#0b0d14;color:#9fb0d8;padding:8px;border-radius:8px;font-size:11px;max-height:140px;overflow:auto}a{display:block;padding:12px;margin-top:8px;background:#247b50;color:#fff;text-align:center;border-radius:8px;text-decoration:none}.sec-link{background:#2b4c7e}[hidden]{display:none!important}`;
document.head.appendChild(css);

let ffmpeg = new FFmpeg(), engineReady = false, isBusy = false, gen = 0, activeRun = 0, analyzeAC = null;
let videoFile = null, musicFile = null, srtFile = null, previewURL = null, outURL = null, srtURL = null, scenes = [], clipLen = 3;
const logs = [];

const lockControls = (v) => ["video","music","enableMusic","musicVol","subtitleFile","enableSubtitles","subSize","subOffset","style","duration","format","quality","batchSize","lang"].forEach((id) => { if ($(id)) $(id).disabled = v; });
const clearUrls = () => { [outURL, srtURL].forEach((u) => u && URL.revokeObjectURL(u)); outURL = srtURL = null; };
const pushLog = (m) => { logs.push(m); if (logs.length > 30) logs.shift(); $("clearLogs").hidden = $("logBox").hidden = false; $("logBox").textContent = logs.join("\n"); };
const clearLogs = () => { logs.length = 0; $("logBox").textContent = ""; $("clearLogs").hidden = $("logBox").hidden = true; };
const speak = (t) => { try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(t); u.lang = $("lang").value; speechSynthesis.speak(u); } catch {} };
const assertRun = (id) => { if (id !== activeRun || id !== gen) throw new Error("Cancelled"); };

function bindFFmpeg(inst) {
  inst.on("progress", ({ progress }) => { $("progress").value = Math.round(Math.max(0, Math.min(1, progress)) * 100); });
  inst.on("log", ({ message }) => message && pushLog(message));
}
bindFFmpeg(ffmpeg);

function resetEngine(msg) {
  gen++; activeRun = 0; isBusy = false; analyzeAC?.abort(); analyzeAC = null;
  const old = ffmpeg; ffmpeg = new FFmpeg(); bindFFmpeg(ffmpeg); engineReady = false;
  lockControls(false);
  $("edit").disabled = $("cancelEdit").disabled = $("resetEngine").disabled = true;
  $("analyze").disabled = !videoFile; $("connect").disabled = false; $("connect").textContent = "Connect";
  $("status").textContent = msg;
  try { old.terminate(); } catch {}
}

$("clearLogs").onclick = clearLogs;
$("musicVol").oninput = () => ($("musicVolVal").textContent = `${$("musicVol").value}%`);
$("subSize").oninput = () => ($("subSizeVal").textContent = $("subSize").value);
$("subOffset").oninput = () => ($("subOffsetVal").textContent = `${Number($("subOffset").value) > 0 ? "+" : ""}${Number($("subOffset").value).toFixed(1)}s`);
$("enableMusic").onchange = () => { $("musicControls").hidden = !$("enableMusic").checked; if (!$("enableMusic").checked) { musicFile = null; $("music").value = ""; } };
$("music").onchange = () => (musicFile = $("music").files[0] || null);
$("enableSubtitles").onchange = () => ($("subtitleControls").hidden = !$("enableSubtitles").checked);
$("subtitleFile").onchange = () => (srtFile = $("subtitleFile").files[0] || null);

$("video").onchange = () => {
  if (isBusy) return;
  videoFile = $("video").files[0] || null; scenes = []; clipLen = 3; clearUrls();
  $("download").hidden = $("downloadSrt").hidden = true;
  if (!videoFile) { $("fileInfo").textContent = "No video selected"; $("analyze").disabled = $("edit").disabled = true; return; }
  if (previewURL) URL.revokeObjectURL(previewURL);
  $("preview").src = previewURL = URL.createObjectURL(videoFile);
  $("fileInfo").textContent = `${videoFile.name} (${(videoFile.size / 1048576).toFixed(1)} MB)`;
  $("analyze").disabled = false; $("edit").disabled = true;
};

$("connect").onclick = async () => {
  if (isBusy || engineReady) return;
  clearLogs(); const g = gen; $("connect").disabled = true; $("status").textContent = "Loading FFmpeg...";
  try {
    const base = import.meta.env?.VITE_FFMPEG_CDN || "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm";
    const [coreURL, wasmURL] = await Promise.all([toBlobURL(`${base}/ffmpeg-core.js`, "text/javascript"), toBlobURL(`${base}/ffmpeg-core.wasm`, "application/wasm")]);
    if (g !== gen) return;
    await ffmpeg.load({ coreURL, wasmURL });
    if (g !== gen) return;
    engineReady = true; $("connect").textContent = "Connected"; $("resetEngine").disabled = false;
    $("edit").disabled = scenes.length === 0; $("status").textContent = "FFmpeg Connected"; speak("Engine connected.");
  } catch (e) { if (g === gen) { $("connect").disabled = false; pushLog(e.message); $("status").textContent = e.message; } }
};

$("resetEngine").onclick = () => { if (!isBusy) { clearUrls(); $("download").hidden = $("downloadSrt").hidden = true; resetEngine("RAM freed."); } };
$("cancelEdit").onclick = () => { if (isBusy) resetEngine("Export cancelled & RAM freed."); };

$("analyze").onclick = async () => {
  if (!videoFile || isBusy) return;
  clearLogs(); scenes = []; clearUrls(); $("download").hidden = $("downloadSrt").hidden = true;
  const g = gen, ac = (analyzeAC = new AbortController()); isBusy = true; lockControls(true);
  $("analyze").disabled = $("edit").disabled = $("connect").disabled = $("resetEngine").disabled = true;
  try {
    const res = await analyzeVideoScenes(videoFile, $("style").value, $("duration").value, (m) => g === gen && ($("analysisStatus").textContent = m), ac.signal);
    if (g !== gen) return;
    scenes = res.selectedScenes; clipLen = res.clipLength; speak(`${scenes.length} scenes selected.`);
  } catch (e) { if (e?.name !== "AbortError" && g === gen) { pushLog(e.message); $("analysisStatus").textContent = e.message; } }
  finally { if (analyzeAC === ac) analyzeAC = null; if (g === gen) { isBusy = false; lockControls(false); $("analyze").disabled = false; $("connect").disabled = engineReady; $("resetEngine").disabled = !engineReady; $("edit").disabled = !engineReady || !scenes.length; } }
};

function vfSpec() {
  const grades = { romantic: "eq=brightness=0.04:saturation=1.22:contrast=1.06", sad: "hue=s=0.15,eq=brightness=-0.04:contrast=1.12", fight: "eq=contrast=1.3:saturation=1.3:brightness=0.02", comedy: "eq=brightness=0.06:saturation=1.35:contrast=1.08" };
  const p = $("format").value === "portrait", q480 = $("quality").value === "480";
  const [w, h] = p ? (q480 ? [480, 854] : [720, 1280]) : (q480 ? [854, 480] : [1280, 720]);
  return `${grades[$("style").value] || "eq=contrast=1.05"},scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},fade=t=in:st=0:d=0.35,fade=t=out:st=${Math.max(0.1, clipLen - 0.35).toFixed(2)}:d=0.35`;
}

$("edit").onclick = async () => {
  if (!videoFile || !engineReady || !scenes.length || isBusy) return;
  if ($("enableMusic").checked && !musicFile) { $("status").textContent = "Music file chunein ya checkbox band karein."; return; }
  const wantsSub = $("enableSubtitles").checked;
  if (wantsSub && !srtFile) { $("status").textContent = ".srt file chunein ya checkbox band karein."; return; }

  clearLogs(); clearUrls(); $("download").hidden = $("downloadSrt").hidden = $("cancelEdit").disabled = false;
  const inst = ffmpeg, runId = (activeRun = ++gen); isBusy = true; lockControls(true);
  $("edit").disabled = $("analyze").disabled = $("connect").disabled = $("resetEngine").disabled = true; $("progress").value = 0;

  const batchSize = Number($("batchSize").value) || 6, wantsMusic = $("enableMusic").checked && Boolean(musicFile), batchOuts = [];
  const temps = ["in.mp4", "list.txt", "joined.mp4", "music-out.mp4", "sub-out.mp4", "music.audio", "subs.srt"];

  try {
    let shiftedSrt = null;
    if (wantsSub) {
      const raw = await srtFile.text();
      if (!isValidSrtText(raw)) throw new Error("Invalid .srt format.");
      shiftedSrt = shiftSrtTimestamps(raw, Number($("subOffset").value) || 0);
      srtURL = URL.createObjectURL(new Blob([shiftedSrt], { type: "text/plain;charset=utf-8" }));
      $("downloadSrt").href = srtURL; $("downloadSrt").hidden = false;
    }

    await inst.writeFile("in.mp4", await fetchFile(videoFile)); assertRun(runId);
    const hasAudio = (await inst.exec(["-i", "in.mp4", "-vn", "-ac", "1", "-t", "0.2", "-y", "probe.wav"])) === 0;
    try { await inst.deleteFile("probe.wav"); } catch {}
    const vf = vfSpec(), gain = wantsMusic ? "0.85" : "1.0";

    for (let s = 0, b = 0; s < scenes.length; s += batchSize, b++) {
      const slice = scenes.slice(s, s + batchSize), files = [];
      $("status").textContent = `Batch ${b + 1}...`;
      for (let i = 0; i < slice.length; i++) {
        assertRun(runId);
        const out = `b${b}-${i}.mp4`, args = ["-ss", String(slice[i].time), "-i", "in.mp4", "-t", String(clipLen)];
        if (!hasAudio) args.push("-f", "lavfi", "-t", String(clipLen), "-i", "anullsrc=channel_layout=stereo:sample_rate=44100");
        args.push("-vf", vf, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "26", "-pix_fmt", "yuv420p");
        if (hasAudio) args.push("-c:a", "aac", "-ar", "44100", "-ac", "2", "-af", `volume=${gain}`);
        else args.push("-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-ar", "44100", "-ac", "2", "-shortest");
        if (await inst.exec([...args, "-y", out])) throw new Error(`Batch ${b + 1} clip ${i + 1} failed.`);
        files.push(out);
      }
      const list = `b${b}.txt`, merged = `b${b}.mp4`;
      await inst.writeFile(list, new TextEncoder().encode(files.map((f) => `file '${f}'`).join("\n")));
      if (await inst.exec(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-y", merged])) throw new Error("Batch merge failed.");
      for (const f of [...files, list]) { try { await inst.deleteFile(f); } catch {} }
      batchOuts.push(merged);
    }

    await inst.writeFile("list.txt", new TextEncoder().encode(batchOuts.map((f) => `file '${f}'`).join("\n")));
    if (await inst.exec(["-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "-y", "joined.mp4"])) throw new Error("Final join failed.");
    let cur = "joined.mp4";

    if (wantsMusic) {
      $("status").textContent = "Mixing music...";
      await inst.writeFile("music.audio", await fetchFile(musicFile));
      const vol = (Number($("musicVol").value) / 100).toFixed(2);
      const fc = hasAudio
        ? `[0:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=1.0[a0];[1:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${vol}[a1];[a0][a1]amix=inputs=2:duration=first:normalize=0[aout]`
        : `[1:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${vol}[aout]`;
      if (await inst.exec(["-i", cur, "-stream_loop", "-1", "-i", "music.audio", "-filter_complex", fc, "-map", "0:v:0", "-map", "[aout]", "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-shortest", "-y", "music-out.mp4"])) throw new Error("Music mix failed.");
      cur = "music-out.mp4";
    }

    let note = "";
    if (wantsSub && shiftedSrt) {
      $("status").textContent = "Burning subtitles...";
      await inst.writeFile("subs.srt", new TextEncoder().encode(shiftedSrt));
      const ok = (await inst.exec(["-i", cur, "-vf", `subtitles=subs.srt:charenc=UTF-8:force_style='FontSize=${$("subSize").value},PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2'`, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "26", "-pix_fmt", "yuv420p", "-c:a", "copy", "-y", "sub-out.mp4"])) === 0;
      if (ok) cur = "sub-out.mp4"; else note = " (Burn skip; .srt ready)";
    }

    const data = await inst.readFile(cur); assertRun(runId);
    outURL = URL.createObjectURL(new Blob([data], { type: "video/mp4" }));
    $("download").href = outURL; $("download").hidden = false; $("progress").value = 100;
    $("status").textContent = `Done!${note}`; speak("Editing complete.");
  } catch (e) {
    if (runId === gen && e.message !== "Cancelled") { pushLog(e.message); $("status").textContent = e.message; }
  } finally {
    if (runId === gen) { activeRun = 0; isBusy = false; lockControls(false); $("cancelEdit").disabled = true; $("analyze").disabled = !videoFile; $("connect").disabled = engineReady; $("resetEngine").disabled = !engineReady; $("edit").disabled = !engineReady || !scenes.length; }
    for (const f of [...temps, ...batchOuts]) { try { await inst.deleteFile(f); } catch {} }
  }
};

window.addEventListener("beforeunload", () => { analyzeAC?.abort(); if (previewURL) URL.revokeObjectURL(previewURL); clearUrls(); });
