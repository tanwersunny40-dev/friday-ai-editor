import { mkdirSync, copyFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const source = resolve("node_modules/@ffmpeg/core/dist/umd");
const target = resolve("public/ffmpeg");
mkdirSync(target, { recursive: true });
for (const file of ["ffmpeg-core.js", "ffmpeg-core.wasm", "ffmpeg-core.worker.js"]) {
  copyFileSync(resolve(source, file), resolve(target, file));
}
console.log("FFmpeg runtime assets copied to public/ffmpeg");
