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

async function getASR(onProgress) {
  if (!asrPromise) {
    asrPromise = getPipeline().then((pipeline) =>
      pipeline("automatic-speech-recognition", "onnx-community/whisper-tiny", {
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

function hasHindi(text) { return /[\u0900-\u097F]/.test(text); }
function hasLatin(text) { return /[A-Za-z]/.test(text); }
export function isHindiOnly(text) { return hasHindi(text) && !hasLatin(text); }
// Hiragana and katakana are reliable Japanese-script signals. The old
// range also classified Chinese-only text as Japanese and sent it through
// the Japanese-to-English translation model.
function hasJapanese(text) { return /[\u3040-\u30ff]/.test(text); }

// Resolve translation using the user's explicit Japanese mode as well as
// script detection. Japanese can be written entirely in kanji, so checking
// only Hiragana/Katakana incorrectly treated some Japanese lines as English.
export function resolveTranslationRoute(text, target) {
  const japaneseMode = target === "ja-en" || target === "ja-hi";
  const requestedTarget = target === "ja-hi" ? "hi" : target === "ja-en" ? "en" : target;
  return {
    requestedTarget,
    japanese: japaneseMode || hasJapanese(String(text || "")),
    skip: (requestedTarget === "en" && !hasHindi(text) && !hasJapanese(text) && !japaneseMode) ||
      (requestedTarget === "hi" && isHindiOnly(text) && !japaneseMode)
  };
}

async function translateText(text, target, onProgress) {
  const route = resolveTranslationRoute(text, target);
  const requestedTarget = route.requestedTarget;
  if (route.skip) return text;

  // Japanese subtitle modes require a two-stage translation because the
  // available Japanese model translates to English, not directly to Hindi.
  if (route.japanese) {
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
      return { start, end, text: String(chunk.text || "").trim() };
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
  const text = String(result?.text || "").trim();
  return text && safeDuration > 0 ? [{ start: 0, end: safeDuration, text }] : [];
}

export async function createSubtitles(wavBytes, duration, target, onProgress = () => {}, shouldCancel = () => false) {
  const supportedTargets = new Set(["hi", "en", "both", "ja-en", "ja-hi"]);
  if (!supportedTargets.has(target)) {
    throw new Error("Unsupported subtitle language. Choose Hindi, English, bilingual, Japanese-to-English, or Japanese-to-Hindi.");
  }
  const safeDuration = Number(duration);
  if (!Number.isFinite(safeDuration) || safeDuration <= 0) {
    throw new Error("Subtitle generation needs a valid video duration.");
  }
  const bytes = wavBytes instanceof Uint8Array ? wavBytes : new Uint8Array(wavBytes || 0);
  if (bytes.byteLength < 128) {
    throw new Error("Subtitle audio is empty or too short to decode.");
  }
  const checkCancelled = () => {
    if (shouldCancel()) throw new Error("Subtitle generation cancelled by user.");
  };
  checkCancelled();
  const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AudioContextClass) throw new Error("This browser does not support audio decoding for subtitles.");
  const audioContext = new AudioContextClass();
  let audioBuffer;
  try {
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    audioBuffer = await audioContext.decodeAudioData(copy);
  } finally {
    try { await audioContext.close(); } catch {}
  }
  // Whisper expects mono 16 kHz PCM. Average all channels, ignore invalid
  // samples, and normalize quiet dialogue without excessive gain.
  const channelCount = Math.max(1, audioBuffer.numberOfChannels || 1);
  const sourceLength = audioBuffer.length;
  if (!sourceLength || !Number.isFinite(audioBuffer.sampleRate) || audioBuffer.sampleRate <= 0) {
    throw new Error("The selected audio could not be decoded into usable samples.");
  }
  const sourceAudio = new Float32Array(sourceLength);
  for (let channel = 0; channel < channelCount; channel++) {
    const samples = audioBuffer.getChannelData(channel);
    const gain = 1 / channelCount;
    for (let i = 0; i < sourceLength; i++) {
      const sample = Number(samples[i]);
      if (Number.isFinite(sample)) sourceAudio[i] += sample * gain;
    }
  }
  let peak = 0;
  for (let i = 0; i < sourceLength; i++) peak = Math.max(peak, Math.abs(sourceAudio[i]));
  if (peak < 0.00001) {
    throw new Error("The selected highlight audio is silent; Friday cannot create speech subtitles from it.");
  }
  const normalizationGain = Math.min(8, 0.95 / peak);
  if (normalizationGain > 1.05) {
    for (let i = 0; i < sourceLength; i++) sourceAudio[i] *= normalizationGain;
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
  // Give Whisper an explicit language hint when the user selected a single
  // language. Bilingual mode remains automatic so Hindi/English code-switching
  // is not forced into one language. Japanese modes need Japanese recognition
  // before the separate ja->en / ja->hi translation stage.
  const recognitionLanguage = target === "hi" ? "hindi"
    : target === "en" ? "english"
    : target === "ja-en" || target === "ja-hi" ? "japanese"
    : undefined;
  const result = await asr(audioData, {
    ...(recognitionLanguage ? { language: recognitionLanguage } : {}),
    task: "transcribe",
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
      if (hasJapanese(sourceText)) {
        englishText = await translateText(sourceText, "en", onProgress);
        hindiText = await translateText(englishText, "hi", onProgress);
      } else if (hasHindi(sourceText)) {
        // Preserve Hindi-only dialogue, but translate mixed Hindi/English
        // dialogue so the Hindi line is not left half in English.
        hindiText = isHindiOnly(sourceText)
          ? sourceText
          : await translateText(sourceText, "hi", onProgress);
        englishText = await translateText(sourceText, "en", onProgress);
      } else {
        englishText = sourceText;
        hindiText = await translateText(sourceText, "hi", onProgress);
      }
      text = hindiText + "\n" + englishText;
    } else {
      // Do not silently label untranslated source text as Hindi or English.
      // A failed translation is surfaced to the UI so the user can retry or
      // choose the original language rather than receive misleading captions.
      text = await translateText(chunks[i].text, target, onProgress);
    }
    checkCancelled();
    translated.push({ ...chunks[i], text });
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
