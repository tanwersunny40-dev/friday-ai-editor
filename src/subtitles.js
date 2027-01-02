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

export function withSubtitleTimeout(task, timeoutMs, label = "Subtitle operation") {
  const limit = Number(timeoutMs);
  if (!Number.isFinite(limit) || limit <= 0) {
    return Promise.reject(new Error("Subtitle timeout must be a positive finite number."));
  }
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + " timed out after " +
      Math.round(limit / 1000) + " seconds. Keep Friday open and retry with a shorter highlight if needed.")), limit);
  });
  return Promise.race([Promise.resolve(task), timeout]).finally(() => clearTimeout(timer));
}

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
    for (let size = Math.min(8, Math.floor(tokens.length / 2)); size >= 1; size--) {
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
    const japaneseToEnglish = await withSubtitleTimeout(getTranslator("Xenova/opus-mt-ja-en", onProgress), 120000, "Japanese translation model loading");
    const englishResult = await withSubtitleTimeout(japaneseToEnglish(text, { max_new_tokens: 256 }), 90000, "Japanese subtitle translation");
    const englishText = Array.isArray(englishResult)
      ? englishResult[0]?.translation_text
      : englishResult?.translation_text;
    if (!englishText) throw new Error("Japanese-to-English model returned no translated text.");
    if (requestedTarget === "en") return englishText;
    const englishToHindi = await withSubtitleTimeout(getTranslator("Xenova/opus-mt-en-hi", onProgress), 120000, "Hindi translation model loading");
    const hindiResult = await withSubtitleTimeout(englishToHindi(englishText, { max_new_tokens: 256 }), 90000, "Hindi subtitle translation");
    const hindiText = Array.isArray(hindiResult)
      ? hindiResult[0]?.translation_text
      : hindiResult?.translation_text;
    if (!hindiText) throw new Error("English-to-Hindi model returned no translated text.");
    return hindiText;
  }

  const model = requestedTarget === "en"
    ? "Xenova/opus-mt-hi-en"
    : "Xenova/opus-mt-en-hi";
  const translator = await withSubtitleTimeout(getTranslator(model, onProgress), 120000, "Translation model loading");
  const result = await withSubtitleTimeout(translator(text, { max_new_tokens: 256 }), 90000, "Subtitle translation");
  const translated = Array.isArray(result) ? result[0]?.translation_text : result?.translation_text;
  if (!translated) throw new Error("Translation model returned no translated text.");
  return translated;
}

// Select the clearest single channel when stereo channels are out of phase.
 // Averaging L/R can cancel dialogue recorded with opposite polarity. When
 // channels are similar in level, average them to retain centered dialogue.
export function downmixAudioChannels(channels) {
  const input = Array.isArray(channels) ? channels.filter((channel) => channel && Number.isFinite(channel.length)) : [];
  if (!input.length) return new Float32Array(0);
  const length = Math.min(...input.map((channel) => channel.length));
  if (!length) return new Float32Array(0);
  if (input.length === 1) return Float32Array.from(input[0].subarray ? input[0].subarray(0, length) : input[0].slice(0, length));
  const rms = input.map((channel) => {
    let energy = 0;
    const stride = Math.max(1, Math.floor(length / 12000));
    let count = 0;
    for (let i = 0; i < length; i += stride) { const value = Number(channel[i]) || 0; energy += value * value; count++; }
    return Math.sqrt(energy / Math.max(1, count));
  });
  const loudest = Math.max(...rms);
  const quietest = Math.min(...rms);
  let negativeCorrelation = false;
  if (input.length >= 2) {
    let dot = 0, energyA = 0, energyB = 0;
    const stride = Math.max(1, Math.floor(length / 12000));
    for (let i = 0; i < length; i += stride) {
      const a = Number(input[0][i]) || 0;
      const b = Number(input[1][i]) || 0;
      dot += a * b; energyA += a * a; energyB += b * b;
    }
    const correlation = dot / Math.sqrt(Math.max(1e-20, energyA * energyB));
    negativeCorrelation = correlation < -0.25;
  }
  if (loudest > 0.00001 && (loudest > quietest * 1.8 || negativeCorrelation)) {
    const selected = input[rms.indexOf(loudest)];
    return Float32Array.from(selected.subarray ? selected.subarray(0, length) : selected.slice(0, length));
  }
  const output = new Float32Array(length);
  for (const channel of input) for (let i = 0; i < length; i++) output[i] += (Number(channel[i]) || 0) / input.length;
  return output;
}

export function formatSubtitleText(value, maxLineLength = 36) {
  // Accept both real line endings and escaped "\\n" sequences from
  // bilingual subtitle strings. Normalize before wrapping so Hindi and
  // English remain on separate display lines in the burned-in MP4.
  const raw = String(value || "")
    .replace(/\\\\r\\\\n?/g, "\n")
    .replace(/\\\\n/g, "\n")
    .replace(/\\r\\n?/g, "\n")
    .trim();
  if (!raw) return "";
  const limit = Math.max(12, Math.min(60, Math.floor(Number(maxLineLength) || 36)));
  return raw.split("\n").map((paragraph) => {
    const words = paragraph.trim().split(/\\s+/).filter(Boolean);
    const lines = [];
    let line = "";
    for (const word of words) {
      if (!line) line = word;
      else if ([...line].length + 1 + [...word].length <= limit) line += " " + word;
      else { lines.push(line); line = word; }
    }
    if (line) lines.push(line);
    return lines.join("\n");
  }).filter(Boolean).join("\n");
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
    audioBuffer = await withSubtitleTimeout(
      audioContext.decodeAudioData(copy), 120000, "Subtitle audio decoding"
    );
  } finally {
    try { await audioContext.close(); } catch {}
  }
  // Whisper expects mono 16 kHz PCM. Downmix every channel instead of
  // taking only the left channel: dialogue or narration may exist primarily
  // on the right channel in stereo anime/video sources.
  const channelCount = Math.max(1, audioBuffer.numberOfChannels || 1);
  const sourceLength = audioBuffer.length;
  const channelData = [];
  for (let channel = 0; channel < channelCount; channel++) channelData.push(audioBuffer.getChannelData(channel));
  const sourceAudio = downmixAudioChannels(channelData);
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
  const asr = await withSubtitleTimeout(getASR(onProgress), 180000, "Whisper model loading");
  checkCancelled();
  onProgress({ stage: "transcribe", model: getASRModel().includes("tiny") ? "Whisper Tiny (Android fast mode)" : "Whisper Base", sampleRate: targetRate });
  // Shorter overlapping windows reduce missed words around long dialogue/music
  // boundaries while retaining timestamped chunk stitching.
  const result = await withSubtitleTimeout(asr(audioData, {
    chunk_length_s: 20,
    stride_length_s: 4,
    return_timestamps: true
  }), 240000, "Whisper transcription");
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
      if (!hindiText || !englishText) {
        throw new Error("Bilingual translation returned an empty language result.");
      }
      text = hindiText + "\n" + englishText;
    } else {
      // Never label source-language speech as translated output.
      try {
        text = await translateText(chunks[i].text, target, onProgress);
      } catch (translationError) {
        throw new Error(
          "Subtitle translation failed for line " + (i + 1) +
          " (" + target + "): " + (translationError?.message || translationError)
        );
      }
    }
    checkCancelled();
    translated.push({ ...chunks[i], text, sourceText: chunks[i].text, translationVerified: true });
  }
  return translated;
}

export function toSRT(chunks) {
  const input = Array.isArray(chunks) ? chunks : [];
  const normalized = input.map((item) => {
    const start = Number(item?.start);
    const end = Number(item?.end);
    const text = formatSubtitleText(item?.text);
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
