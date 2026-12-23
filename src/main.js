
import { FFmpeg } from "@ffmpeg/ffmpeg";
import { fetchFile, toBlobURL } from "@ffmpeg/util";
import { analyzeVideoScenes } from "./ai-analyzer.js";
import { pipeline, env } from "@huggingface/transformers";

const app = document.querySelector("#app");

app.innerHTML = `
<main class="container">
  <h1>FRIDAY AI VIDEO EDITOR</h1>
  <p class="subtitle">Your personal AI editing assistant</p>

  <section class="panel">
    <h2>1. Select Your Video</h2>
    <input id="video" type="file" accept="video/*">
    <p id="fileInfo">No video selected</p>
    <video id="preview" controls playsinline></video>
  </section>

  <section class="panel">
    <h2>2. Choose Editing Style</h2>
    <select id="style">
      <option value="romantic">Romantic</option>
      <option value="sad">Sad</option>
      <option value="fight">Anime Fight</option>
      <option value="comedy">Comedy</option>
    </select>

    <h2>3. Output Duration</h2>
    <select id="duration">
      <option value="60">1 Minute</option>
      <option value="120">2 Minutes</option>
      <option value="180">3 Minutes</option>
    </select>

    <h2>4. Video Format</h2>
    <select id="format">
      <option value="landscape">YouTube 16:9</option>
      <option value="portrait">Shorts 9:16</option>
    </select>
  </section>

  <section class="panel">
    <h2>5. Background Music</h2>
    <input id="music" type="file" accept="audio/*">
    <p class="note">Optional: Select your own music file.</p>
  </section>

  <section class="panel">
    <h2>6. Friday AI Engine</h2>
    <button id="connect">Connect Friday Engine</button>
    <p id="status">Engine not connected</p>

    <button id="analyze" disabled>Analyze Video Automatically</button>
    <p id="analysisStatus">Waiting for video</p>

    <button id="edit" disabled>Start Friday Editing</button>

    <progress id="progress" value="0" max="100"></progress>
    <p id="progressText">0%</p>

    <a id="download" hidden download="Friday-Edited.mp4">
      Download Edited Video
    </a>
  </section>

  <section class="panel">
    <h2>7. Talk to Friday</h2>
    <select id="language">
      <option value="en-IN">English</option>
      <option value="hi-IN">Hindi</option>
    </select>
    <button id="speak">Test Friday Voice</button>
    <p id="voiceStatus">Friday is ready.</p>
  </section>

  <p class="note">
    AI analysis and video processing run in your browser.
    The first AI model download requires internet.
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
  padding: 18px;
}
h1 { color: #8ab4ff; text-align: center; }
.subtitle { color: #aaa; text-align: center; }
.panel {
  background: #202432;
  padding: 18px;
  margin: 16px 0;
  border-radius: 14px;
}
h2 { font-size: 18px; }
input, select, button {
  width: 100%;
  padding: 13px;
  margin: 8px 0;
  border-radius: 8px;
  font-size: 15px;
}
select, input { background: white; color: black; }
button {
  border: 0;
  background: #426fe8;
  color: white;
  font-weight: bold;
}
button:disabled { opacity: .4; }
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
[hidden] { display: none !important; }
.note { color: #aaa; font-size: 13px; line-height: 1.5; }
`;
document.head.appendChild(css);

const $ = id => document.getElementById(id);

const ffmpeg = new FFmpeg();

let engineReady = false;
let model = null;
let selectedFile = null;
let musicFile = null;
let previewURL = null;
let outputURL = null;
let bestScenes = [];

function speak(message) {
  $("voiceStatus").textContent = message;

  if (!("speechSynthesis" in window)) return;

  speechSynthesis.cancel();

  const voice = new SpeechSynthesisUtterance(message);
  voice.lang = $("language").value;
  voice.rate = 0.95;

  speechSynthesis.speak(voice);
}

$("speak").onclick = () => {
  speak(
    $("language").value === "hi-IN"
      ? "नमस्ते! मैं फ्राइडे हूँ। आपकी मदद के लिए तैयार हूँ।"
      : "Hello! I am Friday. Your editing assistant is ready."
  );
};

$("video").onchange = () => {
  selectedFile = $("video").files[0];

  if (!selectedFile) return;

  if (previewURL) URL.revokeObjectURL(previewURL);

  previewURL = URL.createObjectURL(selectedFile);
  $("preview").src = previewURL;

  $("fileInfo").textContent =
    selectedFile.name + " - " +
    (selectedFile.size / 1048576).toFixed(1) + " MB";

  bestScenes = [];

  $("analysisStatus").textContent = "Video selected. Ready to analyse.";

  $("analyze").disabled = !engineReady;
  $("edit").disabled = true;

  if (selectedFile.size > 350 * 1048576) {
    $("analysisStatus").textContent =
      "Warning: This file is very large and may exceed phone memory.";
  }
};

$("music").onchange = () => {
  musicFile = $("music").files[0] || null;
};

ffmpeg.on("progress", ({ progress }) => {
  const value = Math.max(0, Math.min(100, Math.round(progress * 100)));
  $("progress").value = value;
  $("progressText").textContent = value + "%";
});

$("connect").onclick = async () => {
  $("connect").disabled = true;
  $("status").textContent = "Loading FFmpeg...";

  try {
    const base =
      "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm";

    const coreURL = await toBlobURL(
      base + "/ffmpeg-core.js",
      "text/javascript"
    );

    const wasmURL = await toBlobURL(
      base + "/ffmpeg-core.wasm",
      "application/wasm"
    );

    await ffmpeg.load({ coreURL, wasmURL });

    engineReady = true;

    $("status").textContent = "Friday Engine Connected";
    $("connect").textContent = "Engine Connected";

    $("analyze").disabled = !selectedFile;

    speak("Friday engine connected.");

  } catch (error) {
    $("status").textContent =
      "FFmpeg error: " + error.message;

    $("connect").disabled = false;
  }
};

// Download and load the AI model.
async function loadAI() {
  if (model) return;

  $("analysisStatus").textContent =
    "Downloading AI model. Please wait...";

  env.useBrowserCache = true;
  env.allowRemoteModels = true;
  env.allowLocalModels = false;
  env.backends.onnx.wasm.numThreads = 1;

  model = await pipeline(
    "image-classification",
    "Xenova/vit-base-patch16-224"
  );

  $("analysisStatus").textContent = "AI model ready.";
}

// Analyse video frames one at a time.
$("analyze").onclick = async () => {
  if (!selectedFile || !engineReady) return;

  $("analyze").disabled = true;
  $("edit").disabled = true;

  bestScenes = [];

  try {
    await loadAI();

    const inputName = "friday-analysis-input";

    await ffmpeg.writeFile(inputName, await fetchFile(selectedFile));

    const metadataVideo = $("preview");

    await new Promise((resolve, reject) => {
      if (metadataVideo.duration) return resolve();

      metadataVideo.onloadedmetadata = resolve;
      metadataVideo.onerror = reject;
    });

    const videoDuration = metadataVideo.duration;

    if (videoDuration < 30) {
      throw new Error("Please select a longer video.");
    }

    const candidates = [];
    const interval = 10;

    for (let time = 2; time < videoDuration - 4; time += interval) {
      $("analysisStatus").textContent =
        "Analysing scene at " + Math.floor(time) + " seconds...";

      const frameName = "friday-frame.jpg";

      const result = await ffmpeg.exec([
        "-ss", String(time),
        "-i", inputName,
        "-frames:v", "1",
        "-q:v", "5",
        "-y", frameName
      ]);

      if (result !== 0) continue;

      const frame = await ffmpeg.readFile(frameName);

      const blob = new Blob([frame], { type: "image/jpeg" });
      const frameURL = URL.createObjectURL(blob);

      try {
        const predictions = await model(frameURL);

        const top = predictions[0];

        if (top) {
          const label = top.label.toLowerCase();

          let score = top.score;

          const interesting = [
            "person", "people", "face", "stage",
            "dance", "sports", "comic", "theater",
            "performance", "action", "music"
          ];

          if (interesting.some(word => label.includes(word))) {
            score += 0.5;
          }

          candidates.push({
            time,
            score,
            label
          });
        }
      } finally {
        URL.revokeObjectURL(frameURL);
        await ffmpeg.deleteFile(frameName);
      }
    }

    // Select clips from different parts of the video.
    candidates.sort((a, b) => b.score - a.score);

    const targetDuration = Number($("duration").value);
    const clipLength = 3;
    const requiredClips = Math.floor(targetDuration / clipLength);

    const chosen = [];

    for (const scene of candidates) {
      const separated = chosen.every(
        item => Math.abs(item.time - scene.time) >= 8
      );

      if (separated) chosen.push(scene);

      if (chosen.length >= requiredClips) break;
    }

    chosen.sort((a, b) => a.time - b.time);

    if (chosen.length < requiredClips) {
      throw new Error(
        "Not enough different scenes were found. Try a longer video."
      );
    }

    bestScenes = chosen;

    $("analysisStatus").textContent =
      "Analysis complete. " + chosen.length + " scenes selected.";

    $("edit").disabled = false;

    speak("Video analysis completed. Friday is ready to edit.");

  } catch (error) {
    $("analysisStatus").textContent =
      "Analysis failed: " + error.message;

    speak("Video analysis failed. Please check the screen.");

  } finally {
    $("analyze").disabled = !selectedFile;
    try {
      await ffmpeg.deleteFile("friday-analysis-input");
      await ffmpeg.deleteFile("friday-frame.jpg");
    } catch (_) {}
  }
};

// Create the edited video.
$("edit").onclick = async () => {
  if (!selectedFile || !engineReady || bestScenes.length === 0) return;

  $("edit").disabled = true;
  $("download").hidden = true;
  $("progress").value = 0;

  const inputName = "friday-input.mp4";
  const clipFiles = [];

  try {
    $("status").textContent = "Friday is preparing your video...";

    await ffmpeg.writeFile(inputName, await fetchFile(selectedFile));

    const style = $("style").value;
    const format = $("format").value;

    let filter = "eq=contrast=1.05:saturation=1.05";

    if (style === "romantic") {
      filter = "eq=brightness=0.04:saturation=1.25:contrast=1.08";
    }

    if (style === "sad") {
      filter = "hue=s=0,eq=brightness=-0.04:contrast=1.12";
    }

    if (style === "fight") {
      filter = "eq=contrast=1.35:saturation=1.35:brightness=0.02";
    }

    if (style === "comedy") {
      filter = "eq=brightness=0.06:saturation=1.4:contrast=1.08";
    }

    if (format === "portrait") {
      filter += ",scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280";
    } else {
      filter += ",scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720";
    }

    for (let i = 0; i < bestScenes.length; i++) {
      const scene = bestScenes[i];
      const clipName = "friday-clip-" + i + ".mp4";

      $("status").textContent =
        "Creating clip " + (i + 1) + " of " + bestScenes.length;

      const result = await ffmpeg.exec([
        "-ss", String(scene.time),
        "-i", inputName,
        "-t", "3",
        "-vf", filter,
        "-an",
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-crf", "25",
        "-pix_fmt", "yuv420p",
        "-y", clipName
      ]);

      if (result !== 0) {
        throw new Error("Could not create clip " + (i + 1));
      }

      clipFiles.push(clipName);
    }

    const list = clipFiles
      .map(name => "file '" + name + "'")
      .join("\n");

    await ffmpeg.writeFile(
      "friday-list.txt",
      new TextEncoder().encode(list)
    );

    $("status").textContent = "Joining selected scenes...";

    const joinResult = await ffmpeg.exec([
      "-f", "concat",
      "-safe", "0",
      "-i", "friday-list.txt",
      "-c", "copy",
      "-y", "friday-joined.mp4"
    ]);

    if (joinResult !== 0) {
      throw new Error("Could not join video clips.");
    }

    let finalName = "friday-final.mp4";

    if (musicFile) {
      await ffmpeg.writeFile(
        "friday-music",
        await fetchFile(musicFile)
      );

      $("status").textContent = "Adding background music...";

      const musicResult = await ffmpeg.exec([
        "-i", "friday-joined.mp4",
        "-stream_loop", "-1",
        "-i", "friday-music",
        "-map", "0:v:0",
        "-map", "1:a:0",
        "-c:v", "copy",
        "-c:a", "aac",
        "-b:a", "160k",
        "-shortest",
        "-y", finalName
      ]);

      if (musicResult !== 0) {
        throw new Error("Could not add music.");
      }
    } else {
      finalName = "friday-joined.mp4";
    }

    const output = await ffmpeg.readFile(finalName);

    const blob = new Blob([output], { type: "video/mp4" });

    if (outputURL) URL.revokeObjectURL(outputURL);

    outputURL = URL.createObjectURL(blob);

    $("download").href = outputURL;
    $("download").hidden = false;

    $("status").textContent = "Friday editing completed!";
    $("progress").value = 100;
    $("progressText").textContent = "100%";

    speak("Your edited video is ready.");

  } catch (error) {
    $("status").textContent =
      "Editing failed: " + error.message;

    speak("Sorry. Video editing failed.");

  } finally {
    $("edit").disabled = false;

    for (const name of [
      inputName,
      "friday-list.txt",
      "friday-joined.mp4",
      "friday-final.mp4",
      "friday-music",
      ...clipFiles
    ]) {
      try {
        await ffmpeg.deleteFile(name);
      } catch (_) {}
    }
  }
};

window.addEventListener("beforeunload", () => {
  if (previewURL) URL.revokeObjectURL(previewURL);
  if (outputURL) URL.revokeObjectURL(outputURL);
});
