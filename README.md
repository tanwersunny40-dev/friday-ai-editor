# Friday AI Video Editor

Friday is an Android-first video highlight editor with a browser fallback.

## Current workflow

1. Select a source video.
2. Choose Romantic, Sad, Anime Fight, or Comedy.
3. Choose 16:9 or 9:16, Auto/1/2/3 minute output, and 720p or 480p.
4. Optionally select background music. If no music is selected, the source audio is retained.
5. Analyze the video, review/correct detected scene labels, and start editing.
6. Android exports through Media3 and saves the result under Movies/Friday. The browser fallback exports through FFmpeg WASM.

## Android build

The GitHub Actions workflow builds a debug APK. It is not a Play Store release. A successful CI build confirms compilation only; it does not replace testing on a physical Android device.

## AI and known limits

- The current classifier is CLIP zero-shot image classification of sampled still frames.
- It does not understand dialogue, plot, emotion across time, or full-motion action.
- Similarity scores are estimates, not calibrated probabilities. Review the detected scene labels before export.
- Fast sampling can miss short scenes between sampled frames, especially in long source videos.
- When there is not enough footage confidently matching the selected style, Friday may produce a shorter montage rather than fill the requested duration with unrelated scenes.
- Native Android analysis extracts small frame batches, reuses the Android media retriever, and releases it after analysis/export. Its current sample cap is 24–96 frames based on reported memory and CPU-core tiers; this improves coverage but does not guarantee detection of every short moment.
- The browser fallback may be memory-intensive for long videos on mobile devices.
- If the browser audio-stream probe fails for an unknown reason, Friday now stops rather than risking an export with missing original audio. Android source-codec export failures are retried once after native H.264 conversion; Real-device export, codec compatibility, audio mixing, analysis speed, and output quality still require physical-device verification.

## Project structure

- `src/main.js`: user interface, clip selection, browser/native export orchestration.
- `src/ai-analyzer.js`: CLIP model loading, frame sampling, and scene classification.
- `android-native/FridayNativeEditorPlugin.java`: native Android video picking, frame extraction, and Media3 export.
- `scripts/prepare-android-native.mjs`: installs the native plugin into the generated Capacitor Android project.
- `scripts/copy-ffmpeg-assets.js`: packages FFmpeg core and worker assets for the browser fallback.
