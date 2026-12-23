async function connectEngine() {
  $("connect").disabled = true;
  $("resetEngine").disabled = true;
  $("status").textContent = "Loading FFmpeg core...";
  try {
    const base =
      import.meta.env?.VITE_FFMPEG_CDN ||
      "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm";
    const coreURL = await toBlobURL(`${base}/ffmpeg-core.js`, "text/javascript");
    const wasmURL = await toBlobURL(`${base}/ffmpeg-core.wasm`, "application/wasm");
    await ffmpeg.load({ coreURL, wasmURL });
    engineReady = true;
    $("status").textContent = "FFmpeg Engine Connected";
    $("connect").textContent = "Engine Connected";
    $("resetEngine").disabled = isBusy;
    $("edit").disabled = isBusy || bestScenes.length === 0;
  } catch (err) {
    engineReady = false;
    $("connect").disabled = false;
    throw err;
  }
}
