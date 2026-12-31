// Validate the native bridge payload before allocating an Image/Canvas in WebView.
export function validateJpegBase64(base64) {
  if (typeof base64 !== "string") {
    throw new Error("Android returned no frame data. Re-select the video and analyze again.");
  }
  const value = base64.trim();
  if (value.length < 16 || value.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw new Error("Android returned an incomplete or malformed frame. Retry analysis or choose another video.");
  }
  // JPEG files begin with FF D8 FF, which is /9j/ in base64.
  if (!value.startsWith("/9j/")) {
    throw new Error("Android frame is not a valid JPEG image. Retry analysis or choose another video.");
  }
  return value;
}
