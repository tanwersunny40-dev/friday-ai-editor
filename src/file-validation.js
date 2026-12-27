const VIDEO_EXTENSIONS = new Set([
  "mp4", "m4v", "mkv", "mov", "webm", "avi", "3gp", "3g2",
  "ts", "mts", "m2ts", "m2t", "flv", "wmv", "asf", "mpeg",
  "mpg", "mpe", "mpv", "ogv", "ogg", "vob", "mxf", "divx",
  "f4v", "rm", "rmvb", "amv", "mp2", "m2v", "h264", "h265",
  "hevc", "av1", "ivf", "y4m"
]);

export function isSupportedVideoFile(file) {
  if (!file || typeof file.name !== "string") return false;
  const mime = typeof file.type === "string" ? file.type.toLowerCase().split(";")[0].trim() : "";
  if (mime.startsWith("video/")) return true;
  const match = /\.([a-z0-9]+)$/i.exec(file.name.trim());
  return Boolean(match && VIDEO_EXTENSIONS.has(match[1].toLowerCase()));
}
