
import { FFmpeg } from "@ffmpeg/ffmpeg";
import { fetchFile, toBlobURL } from "@ffmpeg/util";

const app = document.querySelector("#app");

app.innerHTML = `
  <main class="container">
    <h1>FRIDAY AI VIDEO EDITOR</h1>
    <p class="subtitle">Your personal video editing assistant</p>

    <section class="panel">
      <h2>1. Talk to Friday</h2>
      <label for="voiceLanguage">Friday's voice language</label>
      <select id="voiceLanguage">
        <option value="en-IN">English (India)</option>
        <option value="hi-IN">Hindi</option>
      </select>
      <button id="testVoice" type="button">Test Friday's Voice</button>
      <button id="listen" type="button">Speak to Friday</button>
      <p id="voiceStatus" role="status">Voice assistant is ready.</p>
      <p class="note">Voice recognition depends on browser support. Use Chrome and allow microphone access.</p>
    </section>

    <section class="panel">
      <h2>2. Select Video</h2>
      <input id="video" type="file" accept="video/*">
      <p id="fileInfo">No video selected</p>
      <video id="preview" controls playsinline></video>
    </section>

    <section class="panel">
      <h2>3. Choose Editing Style</h2>
      <select id="style">
        <option value="normal">Normal</option>
        <option value="romantic">Romantic</option>
        <option value="sad">Sad</option>
        <option value="fight">Anime Fight</option>
        <option value="comedy">Comedy</option>
      </select>
      <h2>4. Output Duration</h2>
      <select id="duration">
        <option value="auto">Auto (Full video)</option>
        <option value="60">1 Minute</option>
        <option value="120">2 Minutes</option>
        <option value="180">3 Minutes</option>
      </select>
      <h2>5. Video Format</h2>
      <select id="format">
        <option value="landscape">YouTube Horizontal 16:9</option>
        <option value="portrait">YouTube Shorts 9:16</option>
      </select>
    </section>

    <section class="panel">
      <h2>6. Friday Editing Engine</h2>
      <button id="connect" type="button">Connect Friday Engine</button>
      <p id="status" role="status">Engine not connected</p>
      <button id="edit" type="button" disabled>Start Video Editing</button>
      <progress id="progress" value="0" max="100"></progress>
      <p id="progressText">0%</p>
      <a id="download" hidden download="Friday-Edited.mp4">Download Edited Video</a>
    </section>

    <p class="note">This version can apply visual filters, crop to the selected format and trim to the selected duration. It does not yet choose scenes automatically, sync music to beats, or control the VN app.</p>
  </main>
`;

const css = document.createElement("style");
css.textContent = `
  * { box-sizing: border-box; }
  body { margin: 0; background: #10121a; color: white; font-family: Arial, sans-serif; }
  .container { max-width: 650px; margin: auto; padding: 20px; }
  h1 { text-align: center; color: #8ab4ff; }
  .subtitle { text-align: center; color: #aaa; }
  .panel { background: #202432; padding: 18px; border-radius: 14px; margin: 18px 0; }
  h2 { font-size: 18px; }
  input, select, button { width: 100%; padding: 13px; margin: 8px 0; border-radius: 8px; border: 1px solid #555; font-size: 15px; }
  select, input { background: #fff; color: #111; }
  button { background: #426fe8; color: white; border: 0; font-weight: bold; }
  button:disabled { opacity: .45; }
  video { width: 100%; margin-top: 12px; }
  progress { width: 100%; height: 18px; }
  a { display: block; padding: 14px; margin-top: 15px; background: #247b50; color: white; text-align: center; border-radius: 8px; }
  [hidden] { display: none !important; }
  .note { color: #aaa; font-size: 13px; line-height: 1.5; }
`;
document.head.appendChild(css);

const $ = (selector) => document.querySelector(selector);
const videoInput = $("#video");
const preview = $("#preview");
const status = $("#status");
const connectButton = $("#connect");
const editButton = $("#edit");
const progress = $("#progress");
const progressText = $("#progressText");
const download = $("#download");
const voiceStatus = $("#voiceStatus");
const voiceLanguage = $("#voiceLanguage");
const listenButton = $("#listen");

const ffmpeg = new FFmpeg();
let engineReady = false;
let selectedFile = null;
let outputURL = null;
let previewURL = null;
let recognition = null;

function speak(message) {
  voiceStatus.textContent = message;
  if (!("speechSynthesis" in window)) {
    voiceStatus.textContent = "Speech output is not supported in this browser.";
    return;
  }
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(message);
  utterance.lang = voiceLanguage.value;
  utterance.rate = 0.95;
  utterance.pitch = 1.08;
  utterance.onstart = () => { voiceStatus.textContent = "Friday is speaking..."; };
  utterance.onend = () => { voiceStatus.textContent = "Friday is ready."; };
  utterance.onerror = () => { voiceStatus.textContent = "Voice playback failed. Try the test button again."; };
  window.speechSynthesis.speak(utterance);
}

function announcePlan() {
  const style = $("#style").selectedOptions[0].textContent;
  const duration = $("#duration").selectedOptions[0].textContent;
  const format = $("#format").selectedOptions[0].textContent;
  speak(`I selected ${style} style, ${duration}, and ${format}. Choose a video and press Start Video Editing when the engine is connected.`);
}

function handleVoiceCommand(transcript) {
  const command = transcript.toLowerCase();
  voiceStatus.textContent = `You said: ${transcript}`;

  if (command.includes("romantic") || command.includes("रोमांटिक")) {
    $("#style").value = "romantic";
    speak("Romantic editing style selected.");
  } else if (command.includes("sad") || command.includes("सैड") || command.includes("दुख")) {
    $("#style").value = "sad";
    speak("Sad editing style selected.");
  } else if (command.includes("fight") || command.includes("फाइट") || command.includes("लड़ाई")) {
    $("#style").value = "fight";
    speak("Anime fight editing style selected.");
  } else if (command.includes("comedy") || command.includes("कॉमेडी")) {
    $("#style").value = "comedy";
    speak("Comedy editing style selected.");
  } else if (command.includes("one minute") || command.includes("एक मिनट")) {
    $("#duration").value = "60";
    speak("One minute duration selected.");
  } else if (command.includes("two minutes") || command.includes("दो मिनट")) {
    $("#duration").value = "120";
    speak("Two minutes duration selected.");
  } else if (command.includes("three minutes") || command.includes("तीन मिनट")) {
    $("#duration").value = "180";
    speak("Three minutes duration selected.");
  } else if (command.includes("edit plan") || command.includes("editing plan")) {
    announcePlan();
  } else if (command.includes("hello") || command.includes("hi") || command.includes("नमस्ते")) {
    speak("Hello! I am Friday. Tell me which editing style you want.");
  } else {
    speak("I heard you. You can say romantic, sad, anime fight, comedy, or choose a video editing duration.");
  }
}

$("#testVoice").addEventListener("click", () => {
  speak(voiceLanguage.value === "hi-IN"
    ? "नमस्ते! मैं फ्राइडे हूँ। आपकी वीडियो एडिटिंग में मदद के लिए तैयार हूँ।"
    : "Hello! I am Friday. Your video editing assistant is ready.");
});

listenButton.addEventListener("click", () => {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    speak("Speech recognition is not available in this browser. Please try Google Chrome on Android.");
    return;
  }
  if (recognition) recognition.abort();
  recognition = new SpeechRecognition();
  recognition.lang = voiceLanguage.value;
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  recognition.onstart = () => {
    voiceStatus.textContent = "Listening...";
    listenButton.disabled = true;
  };
  recognition.onresult = (event) => handleVoiceCommand(event.results[0][0].transcript);
  recognition.onerror = (event) => {
    voiceStatus.textContent = `Microphone error: ${event.error}. Check Chrome microphone permission.`;
  };
  recognition.onend = () => { listenButton.disabled = false; };
  try {
    recognition.start();
  } catch (error) {
    listenButton.disabled = false;
    voiceStatus.textContent = `Could not start microphone: ${error.message}`;
  }
});

videoInput.addEventListener("change", () => {
  selectedFile = videoInput.files?.[0] || null;
  if (!selectedFile) return;
  if (outputURL) {
    URL.revokeObjectURL(outputURL);
    outputURL = null;
  }
  if (previewURL) URL.revokeObjectURL(previewURL);
  previewURL = URL.createObjectURL(selectedFile);
  preview.src = previewURL;
  $("#fileInfo").textContent = `${selectedFile.name} — ${(selectedFile.size / (1024 * 1024)).toFixed(1)} MB`;
  download.hidden = true;
  editButton.disabled = !engineReady;
});

ffmpeg.on("progress", ({ progress: value }) => {
  const percent = Math.max(0, Math.min(100, Math.round(value * 100)));
  progress.value = percent;
  progressText.textContent = `${percent}%`;
});

connectButton.addEventListener("click", async () => {
  if (engineReady) return;
  connectButton.disabled = true;
  status.textContent = "Connecting Friday Engine...";

  try {
    // Vite projects use the ESM build of ffmpeg-core.
    const cdns = [
      "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm",
      "https://unpkg.com/@ffmpeg/core@0.12.10/dist/esm"
    ];

    let loaded = false;
    let lastError = null;

    for (const baseURL of cdns) {
      let coreBlobURL = null;
      let wasmBlobURL = null;

      try {
        status.textContent = "Downloading FFmpeg engine files...";

        coreBlobURL = await toBlobURL(
          `${baseURL}/ffmpeg-core.js`,
          "text/javascript"
        );

        wasmBlobURL = await toBlobURL(
          `${baseURL}/ffmpeg-core.wasm`,
          "application/wasm"
        );

        status.textContent = "Starting FFmpeg engine...";

        await ffmpeg.load({
          coreURL: coreBlobURL,
          wasmURL: wasmBlobURL
        });

        loaded = true;
        break;
      } catch (error) {
        lastError = error;
        console.error(`FFmpeg ESM source failed (${baseURL}):`, error);
      } finally {
        if (coreBlobURL) URL.revokeObjectURL(coreBlobURL);
        if (wasmBlobURL) URL.revokeObjectURL(wasmBlobURL);
      }
    }

    if (!loaded) {
      throw lastError || new Error("Both FFmpeg ESM sources failed to load.");
    }

    engineReady = true;
    status.textContent = "Friday Engine Connected";
    connectButton.textContent = "Engine Connected";
    connectButton.disabled = true;
    editButton.disabled = !selectedFile;
    speak("Friday editing engine connected. Select your video and start editing.");

  } catch (error) {
    console.error("Friday FFmpeg connection error:", error);

    const details =
      error?.message ||
      (typeof error === "string" ? error : "") ||
      (error ? JSON.stringify(error) : "") ||
      "Unknown FFmpeg loading error. Check your internet connection and try again.";

    status.textContent = `Connection failed: ${details}`;
    connectButton.disabled = false;
    connectButton.textContent = "Retry Engine Connection";
    speak("I could not connect the video editing engine. The screen now shows the connection error.");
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

    const style = $("#style").value;
    const duration = $("#duration").value;
    const format = $("#format").value;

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

    const args = ["-i", inputName, "-vf", filter];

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
      throw new Error(`FFmpeg editing failed. Exit code: ${exitCode}`);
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
    speak("Your video edit is complete. You can now download the edited video.");

  } catch (error) {
    console.error(error);
    status.textContent = `Editing failed: ${error.message || error}`;
    speak("Sorry, the video editing failed. Please check the error message on the screen.");

  } finally {
    editButton.disabled = !engineReady || !selectedFile;

    for (const name of [inputName, outputName]) {
      try {
        await ffmpeg.deleteFile(name);
      } catch (_) {
        // The file may not exist.
      }
    }
  }
});

window.addEventListener("beforeunload", () => {
  if (previewURL) URL.revokeObjectURL(previewURL);
  if (outputURL) URL.revokeObjectURL(outputURL);
});

 
