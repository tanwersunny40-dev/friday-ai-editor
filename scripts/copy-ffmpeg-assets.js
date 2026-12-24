import { mkdirSync, copyFileSync, cpSync } from "node:fs";
import { resolve } from "node:path";

const target = resolve("public/ffmpeg");
const coreTarget = resolve(target, "core");
const libTarget = resolve(target, "lib");
mkdirSync(coreTarget, { recursive: true });
mkdirSync(libTarget, { recursive: true });

// Keep the FFmpeg core ESM files and the complete FFmpeg worker module
// directory together so worker.js can resolve its relative imports.
for (const file of ["ffmpeg-core.js", "ffmpeg-core.wasm"]) {
  copyFileSync(
    resolve("node_modules/@ffmpeg/core/dist/esm", file),
    resolve(coreTarget, file)
  );
}
cpSync(resolve("node_modules/@ffmpeg/ffmpeg/dist/esm"), libTarget, {
  recursive: true
});
console.log("Copied FFmpeg ESM core, WASM, worker and all worker dependencies.");
