import { pipeline } from "@huggingface/transformers";

let asrPromise;
const translationPromises = new Map();

async function getASR(onProgress) {
  if (!asrPromise) {
    asrPromise = pipeline("automatic-speech-recognition", "onnx-community/whisper-tiny", {
      device: "wasm",
      dtype: "q8",
      progress_callback: onProgress
    }).catch((error) => { asrPromise = null; throw error; });
  }
  return asrPromise;
}

async function getTranslator(model, onProgress) {
  if (!translationPromises.has(model)) {
    translationPromises.set(model, pipeline("translation", model, {
      device: "wasm",
      dtype: "q8",
      progress_callback: onProgress
    }).catch((error) => { translationPromises.delete(model); throw error; }));
  }
  return translationPromises.get(model);
}

function hasHindi(text) { return /[\u0900-\u097F]/.test(text); }
function hasJapanese(text) { return /[\u3040-\u30ff\u3400-\u9fff]/.test(text); }

async function translateText(text, target, onProgress) {
  if (target === "en" && !hasHindi(text) && !hasJapanese(text)) return text;
  if (target === "hi" && hasHindi(text)) return text;
  let model = "Xenova/opus-mt-en-hi";
  if (hasJapanese(text)) model = "Xenova/opus-mt-ja-en";
  else if (target === "en" && hasHindi(text)) model = "Xenova/opus-mt-hi-en";
  const translator = await getTranslator(model, onProgress);
  const result = await translator(text, { max_new_tokens: 256 });
  let translated = Array.isArray(result) ? result[0]?.translation_text : result?.translation_text;
  if (!translated) throw new Error("Translation model returned no translated text.");
  if (target === "hi" && hasJapanese(text)) {
    const hindiTranslator = await getTranslator("Xenova/opus-mt-en-hi", onProgress);
    const hindi = await hindiTranslator(translated, { max_new_tokens: 256 });
    translated = Array.isArray(hindi) ? hindi[0]?.translation_text : hindi?.translation_text;
  }
  return translated || text;
}

function normalizeChunks(result, duration) {
  const chunks = Array.isArray(result?.chunks) ? result.chunks : [];
  if (chunks.length) return chunks.map((chunk, index) => {
    const ts = chunk.timestamp || [index * 3, Math.min(duration, (index + 1) * 3)];
    return { start: Number(ts[0]) || 0, end: Number(ts[1]) || Math.min(duration, (Number(ts[0]) || 0) + 3), text: String(chunk.text || "").trim() };
  }).filter((x) => x.text);
  const text = String(result?.text || "").trim();
  return text ? [{ start: 0, end: duration, text }] : [];
}

export async function createSubtitles(wavBytes, duration, target, onProgress = () => {}, shouldCancel = () => false) {
  const checkCancelled = () => {
    if (shouldCancel()) throw new Error("Subtitle generation cancelled by user.");
  };
  checkCancelled();
  const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AudioContextClass) throw new Error("This browser does not support audio decoding for subtitles.");
  const audioContext = new AudioContextClass();
  let audioBuffer;
  try {
    const bytes = wavBytes instanceof Uint8Array ? wavBytes : new Uint8Array(wavBytes);
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    audioBuffer = await audioContext.decodeAudioData(copy);
  } finally {
    try { await audioContext.close(); } catch {}
  }
  // Whisper expects mono 16 kHz PCM. Downmix every channel instead of
  // taking only the left channel: dialogue or narration may exist primarily
  // on the right channel in stereo anime/video sources.
  const channelCount = Math.max(1, audioBuffer.numberOfChannels || 1);
  const sourceLength = audioBuffer.length;
  const sourceAudio = new Float32Array(sourceLength);
  for (let channel = 0; channel < channelCount; channel++) {
    const samples = audioBuffer.getChannelData(channel);
    const gain = 1 / channelCount;
    for (let i = 0; i < sourceLength; i++) sourceAudio[i] += samples[i] * gain;
  }
  // AudioContext decodes at the device's native rate (commonly 44.1 or
  // 48 kHz), so resample explicitly with linear interpolation.
  const targetRate = 16000;
  let audioData = sourceAudio;
  if (audioBuffer.sampleRate !== targetRate) {
    const outputLength = Math.max(1, Math.floor(sourceAudio.length * targetRate / audioBuffer.sampleRate));
    audioData = new Float32Array(outputLength);
    const ratio = audioBuffer.sampleRate / targetRate;
    for (let i = 0; i < outputLength; i++) {
      const position = i * ratio;
      const left = Math.floor(position);
      const right = Math.min(sourceAudio.length - 1, left + 1);
      const fraction = position - left;
      audioData[i] = sourceAudio[left] * (1 - fraction) + sourceAudio[right] * fraction;
    }
  }
  checkCancelled();
  const asr = await getASR(onProgress);
  checkCancelled();
  onProgress({ stage: "transcribe" });
  const result = await asr(audioData, {
    chunk_length_s: 30,
    stride_length_s: 5,
    return_timestamps: true
  });
  checkCancelled();
  const chunks = normalizeChunks(result, duration);
  if (!chunks.length) throw new Error("No speech was detected in this video.");
  const translated = [];
  for (let i = 0; i < chunks.length; i++) {
    checkCancelled();
    onProgress({ stage: "translate", current: i + 1, total: chunks.length });
    let text;
    if (target === "both") {
      const sourceText = chunks[i].text;
      let hindiText;
      let englishText;
      if (hasHindi(sourceText)) {
        hindiText = sourceText;
        englishText = await translateText(sourceText, "en", onProgress);
      } else if (hasJapanese(sourceText)) {
        englishText = await translateText(sourceText, "en", onProgress);
        hindiText = await translateText(englishText, "hi", onProgress);
      } else {
        englishText = sourceText;
        hindiText = await translateText(sourceText, "hi", onProgress);
      }
      text = hindiText + "\n" + englishText;
    } else {
      text = await translateText(chunks[i].text, target, onProgress);
    }
    checkCancelled();
    translated.push({ ...chunks[i], text });
  }
  return translated;
}

export function toSRT(chunks) {
  const stamp = (seconds) => {
    const ms = Math.max(0, Math.round(seconds * 1000));
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    const milli = ms % 1000;
    return [h, m, s].map((v) => String(v).padStart(2, "0")).join(":") + "," + String(milli).padStart(3, "0");
  };
  return chunks.map((item, index) =>
    (index + 1) + "\n" + stamp(item.start) + " --> " + stamp(Math.max(item.start + 0.4, item.end)) + "\n" + item.text
  ).join("\n\n") + "\n";
}
