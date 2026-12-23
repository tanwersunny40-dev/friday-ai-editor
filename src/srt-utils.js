export function isValidSrtText(text) {
  const normalized = String(text || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .trim();
  return /(?:^|\n)\d+\s*\n\d{2}:\d{2}:\d{2}[,\.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[,\.]\d{3}/.test(normalized);
}

export function parseSrtTimeToMs(hms, sep) {
  const [h, m, s] = hms.split(":").map(Number);
  const ms = Number(String(sep || "0").padEnd(3, "0").slice(0, 3));
  return (((h * 60 + m) * 60 + s) * 1000) + ms;
}

export function formatMsToSrtTime(totalMs) {
  const clamped = Math.max(0, Math.round(totalMs));
  const h = Math.floor(clamped / 3600000);
  const m = Math.floor((clamped % 3600000) / 60000);
  const s = Math.floor((clamped % 60000) / 1000);
  const ms = clamped % 1000;
  const pad = (n, len = 2) => String(n).padStart(len, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

export function shiftSrtTimestamps(srtText, offsetSeconds) {
  const cleanText = String(srtText || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const numericOffset = Number(offsetSeconds);
  if (!Number.isFinite(numericOffset) || numericOffset === 0) return cleanText;

  const offsetMs = Math.round(numericOffset * 1000);
  const timeLineRe =
    /^(\d{2}:\d{2}:\d{2})[,.](\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2})[,.](\d{3})(.*)$/;

  let prevEndMs = 0;
  let seenCue = false;

  return cleanText
    .split("\n")
    .map((line) => {
      const match = line.match(timeLineRe);
      if (!match) return line;

      const rawStart = parseSrtTimeToMs(match[1], match[2]) + offsetMs;
      const rawEnd = parseSrtTimeToMs(match[3], match[4]) + offsetMs;

      let startMs = Math.max(0, rawStart);
      if (seenCue && numericOffset < 0 && startMs < prevEndMs) {
        startMs = prevEndMs;
      }

      const endMs = Math.max(startMs + 250, rawEnd);
      prevEndMs = endMs;
      seenCue = true;

      return `${formatMsToSrtTime(startMs)} --> ${formatMsToSrtTime(endMs)}${match[5] || ""}`;
    })
    .join("\n");
}
