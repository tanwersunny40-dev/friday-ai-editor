const VIDEO_EXTENSIONS = new Set([
  "mp4", "m4v", "mkv", "mov", "webm", "avi", "3gp", "ts", "mts",
  "m2ts", "flv", "wmv", "mpeg", "mpg", "ogv", "vob"
]);

export function isSupportedVideoFile(file) {
  if (!file || typeof file.name !== "string") return false;
  const mime = typeof file.type === "string" ? file.type.toLowerCase() : "";
  if (mime.startsWith("video/")) return true;
  const match = /\.([a-z0-9]+)$/i.exec(file.name.trim());
  return Boolean(match && VIDEO_EXTENSIONS.has(match[1].toLowerCase()));
}
