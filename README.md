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
- Similarity scores are estimates, not calibrated probabilities. Up to five strong, time-separated candidates receive a temporal re-check using up to three nearby observations per candidate. Automatic clip selection rejects candidates that fail the current verification-agreement threshold unless the user manually corrects the label. Review the detected scene labels before export.
- Fast sampling can miss short scenes between source samples, especially in long videos.
- Nearby sampled frames provide a bounded visual-change estimate. This can react to cuts or camera movement and is not semantic action recognition.
- Android export now attempts ML Kit face detection on a low-resolution frame near each selected clip midpoint and applies a fixed face-centered crop for that clip. It falls back to the normal center crop when no face is found. This is per-clip subject framing, not continuous face tracking; the framing can change between clips.
- When there is not enough footage confidently matching the selected style, Friday may produce a shorter montage rather than fill the requested duration with unrelated scenes.
- Native Android analysis extracts frames in batches of four, reuses the Android media retriever, and releases it after analysis/export. The current native sample cap is 24 frames on devices reporting 2 GB or less of memory or four or fewer CPU threads, and up to 72 frames on other devices. Native sampling targets a 75-second interval on the lower tier and a 30-second interval on the higher tier, distributing samples across the full video. The verification pass checks up to five separated candidates with up to three nearby observations each. Device memory and CPU reports are estimates; this improves coverage but cannot guarantee detection of every short moment.
- The browser fallback samples 10–48 source frames and may be memory-intensive for long videos on mobile devices.
- If the browser audio-stream probe fails for an unknown reason, Friday stops rather than risking an export with missing original audio.
- Android source-codec export failures are retried once after native H.264 conversion. Physical-device export, codec compatibility, audio mixing, analysis speed, and output quality still require testing on the target phone.

## Project structure

- `src/main.js`: user interface, clip selection, browser/native export orchestration.
- `src/ai-analyzer.js`: CLIP model loading, frame sampling, and scene classification.
- `android-native/FridayNativeEditorPlugin.java`: native Android video picking, frame extraction, and Media3 export.
- `scripts/prepare-android-native.mjs`: installs the native plugin into the generated Capacitor Android project.
- `scripts/copy-ffmpeg-assets.js`: packages FFmpeg core and worker assets for the browser fallback.
