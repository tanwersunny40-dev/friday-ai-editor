import { mkdirSync, copyFileSync } from "node:fs";
import { resolve } from "node:path";

const target = resolve("public/ffmpeg");
mkdirSync(target, { recursive: true });

const assets = [
  [resolve("node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.js"), "ffmpeg-core.js"],
  [resolve("node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.wasm"), "ffmpeg-core.wasm"],
  [resolve("node_modules/@ffmpeg/ffmpeg/dist/esm/worker.js"), "worker.js"]
];

for (const [source, name] of assets) {
  copyFileSync(source, resolve(target, name));
}
console.log("FFmpeg ESM core, WASM and worker copied to public/ffmpeg");
