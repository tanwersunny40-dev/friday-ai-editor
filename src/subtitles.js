// Load Transformers.js only when subtitle generation is requested. This keeps
// the pure SRT/timestamp helpers testable in Node without browser inference.
let pipelinePromise;
async function getPipeline() {
  if (!pipelinePromise) {
    pipelinePromise = import("@huggingface/transformers")
      .then((module) => module.pipeline)
      .catch((error) => { pipelinePromise = null; throw error; });
  }
  return pipelinePromise;
}

let asrPromise;
const translationPromises = new Map();

// Whisper Tiny is substantially lighter for Android WebView CPU/WASM. Keep
// Base on desktop where memory/compute headroom is usually better. This avoids
// making subtitle generation dominate the editing time on mid-range phones.
export function getASRModel(isAndroid = /Android/i.test(globalThis.navigator?.userAgent || "")) {
  return isAndroid ? "onnx-community/whisper-tiny" : "onnx-community/whisper-base";
}

async function getASR(onProgress) {
  if (!asrPromise) {
    const model = getASRModel();
    asrPromise = getPipeline().then((pipeline) =>
      pipeline("automatic-speech-recognition", model, {
        device: "wasm",
        dtype: "q8",
        progress_callback: onProgress
      })
    ).catch((error) => { asrPromise = null; throw error; });
  }
  return asrPromise;
}

async function getTranslator(model, onProgress) {
  if (!translationPromises.has(model)) {
    translationPromises.set(model, getPipeline().then((pipeline) =>
      pipeline("translation", model, {
        device: "wasm",
        dtype: "q8",
        progress_callback: onProgress
      })
    ).catch((error) => { translationPromises.delete(model); throw error; }));
  }
  return translationPromises.get(model);
}

// Conservative transcript cleanup: remove exact repeated phrase loops and
// malformed spacing without guessing replacement words or changing vocabulary.
export function cleanTranscriptText(value) {
  const text = String(value || "").normalize("NFC")
    .replace(/[\t\r ]+/g, " ")
    .replace(/\s+([,.;:!?।])/g, "$1")
    .replace(/([,.;:!?।])\1+/g, "$1")
    .trim();
  if (!text) return "";
  const tokens = text.split(" ");
  const canonical = (word) => word.normalize("NFC").toLocaleLowerCase()
    .replace(/^[,.;:!?।]+|[,.;:!?।]+$/g, "");
  // Compare token arrays rather than joined strings so Unicode words and
  // punctuation are handled consistently across scripts (including Devanagari).
  let changed = true;
  while (changed) {
    changed = false;
    for (let size = Math.min(8, Math.floor(tokens.length / 2)); size >= 2; size--) {
      for (let i = 0; i + size * 2 <= tokens.length; i++) {
        let equal = true;
        for (let j = 0; j < size; j++) {
          if (canonical(tokens[i + j]) !== canonical(tokens[i + size + j])) {
            equal = false;
            break;
          }
        }
        if (!equal) continue;
        const punctuation = tokens[i + size - 1].match(/[,.;:!?।]+$/)?.[0] ||
          tokens[i + size * 2 - 1].match(/[,.;:!?।]+$/)?.[0] || "";
        tokens[i + size - 1] = tokens[i + size - 1].replace(/[,.;:!?।]+$/, "") + punctuation;
        tokens.splice(i + size, size);
        changed = true;
        break;
      }
      if (changed) break;
    }
  }
  return tokens.join(" ").trim();
}

function hasHindi(text) { return /[\u0900-\u097F]/.test(text); }
// Hiragana and katakana are reliable Japanese-script signals. The old
// range also classified Chinese-only text as Japanese and sent it through
// the Japanese-to-English translation model.
function hasJapanese(text) { return /[\u3040-\u30ff]/.test(text); }

async function translateText(text, target, onProgress) {
  const requestedTarget = target === "ja-hi" ? "hi" : target === "ja-en" ? "en" : target;
  if (requestedTarget === "en" && !hasHindi(text) && !hasJapanese(text)) return text;
  if (requestedTarget === "hi" && hasHindi(text)) return text;

  // Japanese subtitle modes require a two-stage translation because the
  // available Japanese model translates to English, not directly to Hindi.
  if (hasJapanese(text)) {
    const japaneseToEnglish = await getTranslator("Xenova/opus-mt-ja-en", onProgress);
    const englishResult = await japaneseToEnglish(text, { max_new_tokens: 256 });
    const englishText = Array.isArray(englishResult)
      ? englishResult[0]?.translation_text
      : englishResult?.translation_text;
    if (!englishText) throw new Error("Japanese-to-English model returned no translated text.");
    if (requestedTarget === "en") return englishText;
    const englishToHindi = await getTranslator("Xenova/opus-mt-en-hi", onProgress);
    const hindiResult = await englishToHindi(englishText, { max_new_tokens: 256 });
    const hindiText = Array.isArray(hindiResult)
      ? hindiResult[0]?.translation_text
      : hindiResult?.translation_text;
    if (!hindiText) throw new Error("English-to-Hindi model returned no translated text.");
    return hindiText;
  }

  const model = requestedTarget === "en"
    ? "Xenova/opus-mt-hi-en"
    : "Xenova/opus-mt-en-hi";
  const translator = await getTranslator(model, onProgress);
  const result = await translator(text, { max_new_tokens: 256 });
  const translated = Array.isArray(result) ? result[0]?.translation_text : result?.translation_text;
  if (!translated) throw new Error("Translation model returned no translated text.");
  return translated;
}

// Preserve recognized words when one translation request fails, and mark the cue unverified.
export async function translateCueSafely(sourceText, target, translator) {
  try {
    const translated = await translator(sourceText, target);
    const clean = cleanTranscriptText(translated);
    if (!clean) throw new Error("Translation returned empty text.");
    return { text: clean, verified: true, error: "" };
  } catch (error) {
    return { text: cleanTranscriptText(sourceText), verified: false,
      error: String(error?.message || error || "Translation failed") };
  }
}

export function normalizeChunks(result, duration) {
  const safeDuration = Number.isFinite(Number(duration)) && Number(duration) > 0
    ? Number(duration) : 0;
  const chunks = Array.isArray(result?.chunks) ? result.chunks : [];
  if (chunks.length) {
    const normalized = chunks.map((chunk, index) => {
      const ts = Array.isArray(chunk.timestamp) ? chunk.timestamp : [];
      // Treat null/empty timestamps as missing; Number(null) would reset them to zero.
      const rawStart = ts[0] == null || ts[0] === "" ? NaN : Number(ts[0]);
      const rawEnd = ts[1] == null || ts[1] === "" ? NaN : Number(ts[1]);
      // A supplied end timestamp that is at/before its start is malformed,
      // not a missing timestamp. Drop it instead of inventing a 3-second cue.
      if (Number.isFinite(rawStart) && Number.isFinite(rawEnd) && rawEnd <= rawStart) return null;
      const fallbackStart = index * 3;
      const start = Math.max(0, Math.min(safeDuration,
        Number.isFinite(rawStart) ? rawStart : fallbackStart));
      const proposedEnd = Number.isFinite(rawEnd) && rawEnd > start
        ? rawEnd : start + 3;
      const end = Math.max(start, Math.min(safeDuration, proposedEnd));
      return { start, end, text: cleanTranscriptText(chunk.text) };
    }).filter((item) => item && item.text && item.end > item.start)
      .sort((a, b) => a.start - b.start);
    // Whisper can return slightly overlapping segments. Trim only the
    // overlap so captions do not display on top of one another.
    for (let i = 1; i < normalized.length; i++) {
      if (normalized[i].start < normalized[i - 1].end) {
        normalized[i - 1].end = Math.max(normalized[i - 1].start, normalized[i].start);
      }
    }
    return normalized.filter((item) => item.end - item.start >= 0.12);
  }
  const text = cleanTranscriptText(result?.text);
  return text && safeDuration > 0 ? [{ start: 0, end: safeDuration, text }] : [];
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
  onProgress({ stage: "transcribe", model: getASRModel().includes("tiny") ? "Whisper Tiny (Android fast mode)" : "Whisper Base", sampleRate: targetRate });
  // Shorter overlapping windows reduce missed words around long dialogue/music
  // boundaries while retaining timestamped chunk stitching.
  const result = await asr(audioData, {
    chunk_length_s: 20,
    stride_length_s: 4,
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
    let translationVerified = true;
    const translationErrors = [];
    if (target === "both") {
      const sourceText = chunks[i].text;
      let hindiText;
      let englishText;
      if (hasHindi(sourceText)) {
        hindiText = sourceText;
        const result = await translateCueSafely(sourceText, "en", translateText);
        englishText = result.text;
        if (!result.verified) translationErrors.push("English: " + result.error);
        translationVerified = result.verified;
      } else if (hasJapanese(sourceText)) {
        const english = await translateCueSafely(sourceText, "en", translateText);
        englishText = english.text;
        const hindi = english.verified
          ? await translateCueSafely(englishText, "hi", translateText)
          : { text: sourceText, verified: false, error: "Hindi translation skipped because Japanese-to-English translation failed." };
        hindiText = hindi.text;
        if (!english.verified) translationErrors.push("English: " + english.error);
        if (!hindi.verified) translationErrors.push("Hindi: " + hindi.error);
        translationVerified = english.verified && hindi.verified;
      } else {
        englishText = sourceText;
        const result = await translateCueSafely(sourceText, "hi", translateText);
        hindiText = result.text;
        if (!result.verified) translationErrors.push("Hindi: " + result.error);
        translationVerified = result.verified;
      }
      text = hindiText + "\n" + englishText;
    } else {
      const result = await translateCueSafely(chunks[i].text, target, translateText);
      text = result.text;
      translationVerified = result.verified;
      if (!result.verified) translationErrors.push(result.error);
    }
    checkCancelled();
    translated.push({ ...chunks[i], text, sourceText: chunks[i].text, translationVerified, translationError: translationErrors.join("; ") });
  }
  return translated;
}

export function toSRT(chunks) {
  const input = Array.isArray(chunks) ? chunks : [];
  const normalized = input.map((item) => {
    const start = Number(item?.start);
    const end = Number(item?.end);
    const text = String(item?.text || "").trim();
    if (!Number.isFinite(start) || !Number.isFinite(end) ||
        start < 0 || end <= start || !text) return null;
    return { start, end, text };
  }).filter(Boolean).sort((a, b) => a.start - b.start);

  // Keep captions chronological and non-overlapping. Do not artificially
  // extend a short cue into the next cue; that caused subtitle collisions.
  const safe = [];
  for (const item of normalized) {
    const previous = safe[safe.length - 1];
    const start = previous ? Math.max(item.start, previous.end) : item.start;
    if (item.end - start < 0.12) continue;
    safe.push({ start, end: item.end, text: item.text });
  }
  const stamp = (seconds) => {
    const ms = Math.max(0, Math.round(seconds * 1000));
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    const milli = ms % 1000;
    return [h, m, s].map((v) => String(v).padStart(2, "0")).join(":") + "," + String(milli).padStart(3, "0");
  };
  return safe.map((item, index) =>
    (index + 1) + "\n" + stamp(item.start) + " --> " + stamp(item.end) + "\n" + item.text
  ).join("\n\n") + (safe.length ? "\n" : "");
}
