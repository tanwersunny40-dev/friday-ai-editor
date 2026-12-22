
import { FFmpeg } from "@ffmpeg/ffmpeg";
import { fetchFile, toBlobURL } from "@ffmpeg/util";

const app = document.querySelector("#app");

app.innerHTML = `
  <main class="container">
    <h1>FRIDAY AI VIDEO EDITOR</h1>
    <p class="subtitle">Your personal video editing assistant</p>

    <section class="panel">
      <h2>1. Select Video</h2>
      <input id="video" type="file" accept="video/*">
      <p id="fileInfo">No video selected</p>
      <video id="preview" controls playsinline></video>
    </section>

    <section class="panel">
      <h2>2. Choose Editing Style</h2>
      <select id="style">
        <option value="normal">Normal</option>
        <option value="romantic">Romantic</option>
        <option value="sad">Sad</option>
        <option value="fight">Anime Fight</option>
        <option value="comedy">Comedy</option>
      </select>

      <h2>3. Output Duration</h2>
      <select id="duration">
        <option value="auto">Auto (Full video)</option>
        <option value="60">1 Minute</option>
        <option value="120">2 Minutes</option>
        <option value="180">3 Minutes</option>
      </select>

      <h2>4. Video Format</h2>
      <select id="format">
        <option value="landscape">YouTube Horizontal 16:9</option>
        <option value="portrait">YouTube Shorts 9:16</option>
      </select>
    </section>

    <section class="panel">
      <h2>5. Friday Engine</h2>
      <button id="connect">Connect Friday Engine</button>
      <p id="status">Engine not connected</p>
      <button id="edit" disabled>Start Video Editing</button>
      <progress id="progress" value="0" max="100"></progress>
      <p id="progressText">0%</p>
      <a id="download" hidden download="Friday-Edited.mp4">
        Download Edited Video
      </a>
    </section>

    <p class="note">
      Friday currently applies visual filters, aspect ratio and duration
      settings. Automatic AI scene selection and music beat syncing
      are not included yet.
    </p>
  </main>
`;

const css = document.createElement("style");
css.textContent = `
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: #10121a;
    color: white;
    font-family: Arial, sans-serif;
  }
  .container {
    max-width: 650px;
    margin: auto;
    padding: 20px;
  }
  h1 { text-align: center; color: #8ab4ff; }
  .subtitle { text-align: center; color: #aaa; }
  .panel {
    background: #202432;
    padding: 18px;
    border-radius: 14px;
    margin: 18px 0;
  }
  h2 { font-size: 18px; }
  input, select, button {
    width: 100%;
    padding: 13px;
    margin: 8px 0;
    border-radius: 8px;
    border: 1px solid #555;
    font-size: 15px;
  }
  select, input { background: #fff; color: #111; }
  button {
    background: #426fe8;
    color: white;
    border: 0;
    font-weight: bold;
  }
  button:disabled { opacity: .45; }
  video { width: 100%; margin-top: 12px; }
  progress { width: 100%; height: 18px; }
  a {
    display: block;
    padding: 14px;
    margin-top: 15px;
    background: #247b50;
    color: white;
    text-align: center;
    border-radius: 8px;
  }
  .note { color: #aaa; font-size: 13px; line-height: 1.5; }
`;
document.head.appendChild(css);

const videoInput = document.querySelector("#video");
const preview = document.querySelector("#preview");
const status = document.querySelector("#status");
const connectButton = document.querySelector("#connect");
const editButton = document.querySelector("#edit");
const progress = document.querySelector("#progress");
const progressText = document.querySelector("#progressText");
const download = document.querySelector("#download");

const ffmpeg = new FFmpeg();
let engineReady = false;
let selectedFile = null;
let outputURL = null;

videoInput.addEventListener("change", () => {
  selectedFile = videoInput.files[0];

  if (!selectedFile) return;

  if (outputURL) {
    URL.revokeObjectURL(outputURL);
    outputURL = null;
  }

  download.hidden = true;
  preview.src = URL.createObjectURL(selectedFile);

  document.querySelector("#fileInfo").textContent =
    selectedFile.name + " — " +
    (selectedFile.size / (1024 * 1024)).toFixed(1) + " MB";

  editButton.disabled = !engineReady;
});

ffmpeg.on("progress", ({ progress: value }) => {
  const percent = Math.max(0, Math.min(100, Math.round(value * 100)));
  progress.value = percent;
  progressText.textContent = percent + "%";
});

connectButton.addEventListener("click", async () => {
  if (engineReady) return;

  connectButton.disabled = true;
  status.textContent = "Connecting Friday Engine...";

  try {
    const baseURL =
      "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd";

    const coreURL = await toBlobURL(
      baseURL + "/ffmpeg-core.js",
      "text/javascript"
    );

    const wasmURL = await toBlobURL(
      baseURL + "/ffmpeg-core.wasm",
      "application/wasm"
    );

    await ffmpeg.load({ coreURL, wasmURL });

    engineReady = true;
    status.textContent = "Friday Engine Connected";
    connectButton.textContent = "Engine Connected";
    editButton.disabled = !selectedFile;

  } catch (error) {
    console.error(error);
    status.textContent = "Connection failed: " + error.message;
    connectButton.disabled = false;
  }
});

editButton.addEventListener("click", async () => {
  if (!selectedFile || !engineReady) return;

  editButton.disabled = true;
  download.hidden = true;
  progress.value = 0;
  progressText.textContent = "0%";
  status.textContent = "Friday is editing your video...";

  const inputName = "friday-input";
  const outputName = "friday-output.mp4";

  try {
    await ffmpeg.writeFile(inputName, await fetchFile(selectedFile));

    const style = document.querySelector("#style").value;
    const duration = document.querySelector("#duration").value;
    const format = document.querySelector("#format").value;

    let filter = "eq=contrast=1.05:saturation=1.05";

    if (style === "romantic") {
      filter = "eq=brightness=0.04:saturation=1.25:contrast=1.08";
    } else if (style === "sad") {
      filter = "hue=s=0,eq=brightness=-0.04:contrast=1.12";
    } else if (style === "fight") {
      filter = "eq=contrast=1.35:saturation=1.35:brightness=0.02";
    } else if (style === "comedy") {
      filter = "eq=brightness=0.06:saturation=1.4:contrast=1.08";
    }

    if (format === "portrait") {
      filter += ",scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280";
    } else {
      filter += ",scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720";
    }

    const args = [
      "-i", inputName,
      "-vf", filter
    ];

    if (duration !== "auto") {
      args.push("-t", duration);
    }

    args.push(
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-crf", "23",
      "-c:a", "aac",
      "-b:a", "128k",
      "-movflags", "+faststart",
      outputName
    );

    const exitCode = await ffmpeg.exec(args);

    if (exitCode !== 0) {
      throw new Error("FFmpeg editing failed. Exit code: " + exitCode);
    }

    const data = await ffmpeg.readFile(outputName);
    const blob = new Blob([data], { type: "video/mp4" });

    if (outputURL) URL.revokeObjectURL(outputURL);
    outputURL = URL.createObjectURL(blob);

    download.href = outputURL;
    download.hidden = false;

    status.textContent = "Editing completed successfully!";
    progress.value = 100;
    progressText.textContent = "100%";

  } catch (error) {
    console.error(error);
    status.textContent = "Editing failed: " + error.message;
  } finally {
    editButton.disabled = false;
    try {
      await ffmpeg.deleteFile(inputName);
      await ffmpeg.deleteFile(outputName);
    } catch (_) {}
  }
});
