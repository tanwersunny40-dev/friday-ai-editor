package com.friday.aieditor;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Rect;
import android.media.MediaMetadataRetriever;
import android.media.MediaExtractor;
import android.media.MediaMuxer;
import android.media.MediaFormat;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import java.nio.ByteBuffer;
import android.net.Uri;
import android.os.Build;
import android.os.StatFs;
import android.provider.MediaStore;
import android.provider.OpenableColumns;

import androidx.activity.result.ActivityResult;

import org.json.JSONObject;
import org.json.JSONArray;

import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.face.Face;
import com.google.mlkit.vision.face.FaceDetection;
import com.google.mlkit.vision.face.FaceDetector;
import com.google.mlkit.vision.face.FaceDetectorOptions;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.audio.BaseAudioProcessor;
import java.nio.ByteOrder;
import androidx.media3.common.audio.SpeedProvider;
import androidx.media3.effect.Presentation;
import androidx.media3.effect.Crop;
import androidx.media3.effect.Brightness;
import androidx.media3.effect.RgbAdjustment;
import androidx.media3.effect.Contrast;
import androidx.media3.effect.HslAdjustment;
import androidx.media3.effect.OverlayEffect;
import androidx.media3.effect.StaticOverlaySettings;
import androidx.media3.effect.TextOverlay;
import androidx.media3.effect.TextureOverlay;
import android.graphics.Color;
import android.text.Spannable;
import android.text.SpannableString;
import android.text.style.BackgroundColorSpan;
import android.text.style.ForegroundColorSpan;
import androidx.media3.common.Effect;
import androidx.media3.common.MimeTypes;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.EditedMediaItem;
import androidx.media3.transformer.EditedMediaItemSequence;
import androidx.media3.transformer.Effects;
import androidx.media3.transformer.ExportException;
import androidx.media3.transformer.ExportResult;
import androidx.media3.transformer.ProgressHolder;
import androidx.media3.transformer.Transformer;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

@CapacitorPlugin(name = "FridayNativeEditor")
public class FridayNativeEditorPlugin extends Plugin {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    // Reuse ML Kit across sampled frames instead of rebuilding its detector.
    private FaceDetector analysisFaceDetector;
    private MediaMetadataRetriever analysisRetriever;
    private String analysisUri;
    private volatile Transformer activeTransformer;
    private volatile boolean exportStarting = false;
    private volatile boolean exportCancelled = false;
    private volatile int subtitleAudioGeneration = 0;
    private volatile int exportProgress = 0;

    private static final class SubtitleCue {
        final long startUs;
        final long endUs;
        final String text;
        SubtitleCue(long startUs, long endUs, String text) {
            this.startUs = startUs;
            this.endUs = endUs;
            this.text = text;
        }
    }

    /**
     * Per-clip PCM finishing: short edge ramps prevent hard audio clicks at cuts,
     * while a smoothed peak compressor reins in sudden loud transients. This is
     * deliberately not described as LUFS loudness normalization or a true
     * overlapping crossfade (Media3 Composition does not support track crossfades).
     */
    private static final class ClipAudioFinisher extends BaseAudioProcessor {
        private final long durationUs;
        private final boolean edgeFades;
        private final boolean compression;
        private long framePosition;
        private long totalFrames;
        private long fadeFrames;
        private float gainEnvelope = 1f;

        ClipAudioFinisher(long durationUs, boolean edgeFades, boolean compression) {
            this.durationUs = Math.max(0L, durationUs);
            this.edgeFades = edgeFades;
            this.compression = compression;
        }

        @Override
        protected AudioFormat onConfigure(AudioFormat inputAudioFormat)
                throws AudioProcessor.UnhandledAudioFormatException {
            if (inputAudioFormat.encoding != C.ENCODING_PCM_16BIT ||
                    (!edgeFades && !compression)) {
                return AudioFormat.NOT_SET;
            }
            totalFrames = durationUs > 0
                ? Math.max(1L, Math.round(durationUs * inputAudioFormat.sampleRate / 1_000_000d))
                : Long.MAX_VALUE;
            fadeFrames = Math.max(1L, Math.round(inputAudioFormat.sampleRate * 0.075d));
            return inputAudioFormat;
        }

        @Override
        public void queueInput(ByteBuffer inputBuffer) {
            int bytes = inputBuffer.remaining();
            ByteBuffer output = replaceOutputBuffer(bytes).order(ByteOrder.LITTLE_ENDIAN);
            ByteBuffer input = inputBuffer.duplicate().order(ByteOrder.LITTLE_ENDIAN);
            int channels = Math.max(1, inputAudioFormat.channelCount);
            while (input.remaining() >= channels * 2) {
                int frameStart = input.position();
                float peak = 0f;
                for (int channel = 0; channel < channels; channel++) {
                    peak = Math.max(peak, Math.abs(input.getShort(frameStart + channel * 2) / 32768f));
                }
                float desiredGain = 1f;
                if (compression && peak > 0.68f) {
                    float compressedPeak = 0.68f + (peak - 0.68f) / 3f;
                    desiredGain = compressedPeak / Math.max(peak, 0.0001f);
                }
                float smoothing = desiredGain < gainEnvelope ? 0.35f : 0.012f;
                gainEnvelope += (desiredGain - gainEnvelope) * smoothing;

                float edgeGain = 1f;
                if (edgeFades && totalFrames != Long.MAX_VALUE) {
                    long remainingFrames = Math.max(0L, totalFrames - framePosition);
                    float fadeIn = Math.min(1f, framePosition / (float) fadeFrames);
                    float fadeOut = Math.min(1f, remainingFrames / (float) fadeFrames);
                    edgeGain = Math.min(fadeIn, fadeOut);
                }
                float gain = gainEnvelope * edgeGain;
                for (int channel = 0; channel < channels; channel++) {
                    short sample = input.getShort();
                    int scaled = Math.round(sample * gain);
                    output.putShort((short) Math.max(Short.MIN_VALUE, Math.min(Short.MAX_VALUE, scaled)));
                }
                framePosition++;
            }
            inputBuffer.position(inputBuffer.limit());
            output.flip();
        }

        @Override
        protected void onFlush(StreamMetadata streamMetadata) {
            framePosition = 0L;
            gainEnvelope = 1f;
        }
    }

    private List<AudioProcessor> createClipAudioFinishing(long durationUs,
            boolean edgeFades, boolean compression) {
        if (!edgeFades && !compression) return Collections.emptyList();
        return Collections.singletonList(new ClipAudioFinisher(durationUs, edgeFades, compression));
    }


    private Effect createTimedSubtitleEffect(List<SubtitleCue> cues) {
        if (cues == null || cues.isEmpty()) return null;
        StaticOverlaySettings settings = new StaticOverlaySettings.Builder()
            .setOverlayFrameAnchor(0f, -0.82f)
            .setBackgroundFrameAnchor(0f, -0.82f)
            .build();
        TextOverlay textOverlay = new TextOverlay() {
            @Override
            public SpannableString getText(long presentationTimeUs) {
                for (SubtitleCue cue : cues) {
                    if (presentationTimeUs >= cue.startUs && presentationTimeUs < cue.endUs) {
                        SpannableString styled = new SpannableString(cue.text);
                        styled.setSpan(new ForegroundColorSpan(Color.WHITE), 0, styled.length(),
                            Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
                        styled.setSpan(new BackgroundColorSpan(0xB8000000), 0, styled.length(),
                            Spannable.SPAN_EXCLUSIVE_EXCLUSIVE);
                        return styled;
                    }
                }
                return new SpannableString("");
            }

            @Override
            public androidx.media3.common.OverlaySettings getOverlaySettings(long presentationTimeUs) {
                return settings;
            }
        };
        List<TextureOverlay> overlays = new ArrayList<>();
        overlays.add(textOverlay);
        return new OverlayEffect(overlays);
    }

    @Override
    protected void handleOnDestroy() {
        // Release the native decoder when Friday's WebView/plugin is destroyed.
        // Queue cleanup behind any in-flight frame request to avoid racing the
        // MediaMetadataRetriever while it is decoding a frame.
        try {
            worker.execute(() -> {
                if (analysisRetriever != null) {
                    try { analysisRetriever.release(); } catch (Exception ignored) {}
                    analysisRetriever = null;
                    analysisUri = null;
                }
                if (analysisFaceDetector != null) {
                    try { analysisFaceDetector.close(); } catch (Exception ignored) {}
                    analysisFaceDetector = null;
                }
            });
        } catch (Exception ignored) {
            if (analysisRetriever != null) {
                try { analysisRetriever.release(); } catch (Exception ignoredAgain) {}
                analysisRetriever = null;
                analysisUri = null;
            }
            if (analysisFaceDetector != null) {
                try { analysisFaceDetector.close(); } catch (Exception ignoredAgain) {}
                analysisFaceDetector = null;
            }
        }
        // Keep the executor available for an in-flight export completion callback.
        // Its single worker thread is idle when no tasks are queued.
        super.handleOnDestroy();
    }

    @PluginMethod
    public void pickMusic(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("audio/*");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, intent, "musicPicked");
    }

    @ActivityCallback
    private void musicPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.reject("Music selection was cancelled.");
            return;
        }
        Uri uri = result.getData().getData();
        try { getContext().getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION); } catch (Exception ignored) {}
        JSObject out = new JSObject();
        out.put("uri", uri.toString());
        out.put("name", displayName(uri));
        call.resolve(out);
    }

    @PluginMethod
    public void pickVideo(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("video/*");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, intent, "videoPicked");
    }

    @ActivityCallback
    private void videoPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.reject("Video selection was cancelled.");
            return;
        }
        Uri uri = result.getData().getData();
        try {
            getContext().getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Exception ignored) {}
        worker.execute(() -> {
            MediaMetadataRetriever retriever = new MediaMetadataRetriever();
            try {
                retriever.setDataSource(getContext(), uri);
                long duration = parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
                int width = (int) parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
                int height = (int) parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
                if (duration <= 0 || width <= 0 || height <= 0) {
                    throw new IllegalStateException("The selected file does not contain a readable video track, duration, or frame size. Choose a playable video file.");
                }
                JSObject out = new JSObject();
                out.put("uri", uri.toString());
                out.put("durationMs", duration);
                out.put("width", width);
                out.put("height", height);
                out.put("name", displayName(uri));
                call.resolve(out);
            } catch (Exception error) {
                call.reject("Could not read the selected video's metadata: " + error.getMessage(), error);
            } finally {
                try { retriever.release(); } catch (Exception ignored) {}
            }
        });
    }

    @PluginMethod
    public void extractFrame(PluginCall call) {
        String uriText = call.getString("uri");
        double timeSeconds = call.getDouble("time", 0.0);
        if (uriText == null || timeSeconds < 0) {
            call.reject("A valid video URI and frame time are required.");
            return;
        }
        worker.execute(() -> {
            Bitmap frame = null;
            Bitmap scaled = null;
            try {
                if (analysisRetriever == null || !uriText.equals(analysisUri)) {
                    if (analysisRetriever != null) {
                        try { analysisRetriever.release(); } catch (Exception ignored) {}
                    }
                    analysisRetriever = new MediaMetadataRetriever();
                    analysisRetriever.setDataSource(getContext(), Uri.parse(uriText));
                    analysisUri = uriText;
                }
                long requestedTimeUs = (long) (timeSeconds * 1_000_000L);
                // Some Android codecs fail to return an interpolated closest frame
                // even though a nearby keyframe is decodable. Fall back to sync frame.
                try {
                    frame = analysisRetriever.getFrameAtTime(requestedTimeUs, MediaMetadataRetriever.OPTION_CLOSEST);
                } catch (Exception ignored) {
                    frame = null;
                }
                // Do not fall back to OPTION_CLOSEST_SYNC: Android may return an
                // earlier keyframe while the caller records the requested timestamp.
                // A null result must trigger the JS analyzer's bounded retry instead.
                // Do not silently substitute a previous keyframe when the requested
                // timestamp cannot be decoded. The JS analyzer records the timestamp
                // it asked for; returning an older frame here would mislabel the
                // visual evidence and corrupt scene/emotion/action timing. Let its
                // bounded nearby-timestamp retry logic choose and record a real retry.
                if (frame == null) throw new IllegalStateException("Android could not decode a frame near " + timeSeconds + " seconds. This video's codec may not be supported by Android's frame decoder.");
                int maxWidth = 320;
                int targetWidth = Math.min(maxWidth, frame.getWidth());
                int targetHeight = Math.max(1, Math.round(frame.getHeight() * (targetWidth / (float) frame.getWidth())));
                scaled = Bitmap.createScaledBitmap(frame, targetWidth, targetHeight, true);
                java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
                scaled.compress(Bitmap.CompressFormat.JPEG, 82, bytes);
                JSObject out = new JSObject();
                out.put("base64", android.util.Base64.encodeToString(bytes.toByteArray(), android.util.Base64.NO_WRAP));
                // Android WebView does not consistently expose the experimental
                // FaceDetector API. Use ML Kit face localization on the native
                // decoded frame so Android can provide boxes to the cropper.
                FaceDetectorOptions faceOptions = new FaceDetectorOptions.Builder()
                    .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_FAST)
                    .setLandmarkMode(FaceDetectorOptions.LANDMARK_MODE_NONE)
                    .setClassificationMode(FaceDetectorOptions.CLASSIFICATION_MODE_ALL)
                    .setMinFaceSize(0.08f)
                    .build();
                if (analysisFaceDetector == null) analysisFaceDetector = FaceDetection.getClient(faceOptions);
                FaceDetector faceDetector = analysisFaceDetector;
                CountDownLatch faceLatch = new CountDownLatch(1);
                AtomicReference<List<Face>> detectedFaces = new AtomicReference<>(Collections.emptyList());
                try {
                    faceDetector.process(InputImage.fromBitmap(scaled, 0))
                        .addOnSuccessListener(faces -> { detectedFaces.set(faces); faceLatch.countDown(); })
                        .addOnFailureListener(error -> faceLatch.countDown());
                    if (faceLatch.await(4, TimeUnit.SECONDS)) {
                        List<Face> faces = detectedFaces.get();
                        JSONArray faceArray = new JSONArray();
                        for (Face detected : faces) {
                            Rect bounds = detected.getBoundingBox();
                            JSONObject face = new JSONObject();
                            face.put("x", bounds.left);
                            face.put("y", bounds.top);
                            face.put("width", bounds.width());
                            face.put("height", bounds.height());
                            Float smile = detected.getSmilingProbability();
                            Float leftEye = detected.getLeftEyeOpenProbability();
                            Float rightEye = detected.getRightEyeOpenProbability();
                            if (smile != null) face.put("smileProbability", smile.doubleValue());
                            if (leftEye != null) face.put("leftEyeOpenProbability", leftEye.doubleValue());
                            if (rightEye != null) face.put("rightEyeOpenProbability", rightEye.doubleValue());
                            faceArray.put(face);
                        }
                        JSObject signals = new JSObject();
                        signals.put("available", true);
                        signals.put("count", faces.size());
                        signals.put("width", scaled.getWidth());
                        signals.put("height", scaled.getHeight());
                        signals.put("faces", faceArray);
                        out.put("faceSignals", signals);
                    } else {
                        JSObject signals = new JSObject();
                        signals.put("available", false);
                        signals.put("count", 0);
                        signals.put("width", scaled.getWidth());
                        signals.put("height", scaled.getHeight());
                        signals.put("faces", new JSONArray());
                        out.put("faceSignals", signals);
                    }
                } catch (Exception faceError) {
                    JSObject signals = new JSObject();
                    signals.put("available", false);
                    signals.put("count", 0);
                    signals.put("width", scaled.getWidth());
                    signals.put("height", scaled.getHeight());
                    signals.put("faces", new JSONArray());
                    out.put("faceSignals", signals);
                }
                call.resolve(out);
            } catch (Exception error) {
                call.reject("Native frame extraction failed: " + error.getMessage(), error);
            } finally {
                if (scaled != null && scaled != frame && !scaled.isRecycled()) scaled.recycle();
                if (frame != null && !frame.isRecycled()) frame.recycle();
            }
        });
    }


    @PluginMethod
    public void deleteSubtitleAudio(PluginCall call) {
        String path = call.getString("path");
        if (path == null) {
            call.reject("Temporary subtitle audio path is required.");
            return;
        }
        File file = new File(path);
        File cache = getContext().getCacheDir();
        try {
            if (!file.getCanonicalPath().startsWith(cache.getCanonicalPath() + File.separator) ||
                !file.getName().startsWith("friday-subtitle-audio-")) {
                call.reject("Refusing to delete a file outside Friday's temporary subtitle cache.");
                return;
            }
            if (file.exists() && !file.delete()) {
                call.reject("Could not remove temporary subtitle audio.");
                return;
            }
            call.resolve();
        } catch (Exception error) {
            call.reject("Could not clean temporary subtitle audio: " + error.getMessage(), error);
        }
    }

    @PluginMethod
    public void cancelSubtitleAudio(PluginCall call) {
        // A generation token prevents queued work from clearing a cancellation
        // request immediately before its worker starts.
        subtitleAudioGeneration++;
        call.resolve();
    }

    @PluginMethod
    public void extractAudioForSubtitles(PluginCall call) {
        String uriText = call.getString("uri");
        JSArray clips = call.getArray("clips");
        if (uriText == null || clips == null || clips.length() == 0) {
            call.reject("A video URI and selected highlight clips are required for subtitles.");
            return;
        }
        final int taskGeneration = ++subtitleAudioGeneration;
        worker.execute(() -> {
            MediaExtractor extractor = new MediaExtractor();
            MediaMuxer muxer = null;
            boolean muxerStarted = false;
            boolean audioReady = false;
            File audioFile = new File(getContext().getCacheDir(),
                "friday-subtitle-audio-" + System.currentTimeMillis() + ".m4a");
            try {
                extractor.setDataSource(getContext(), Uri.parse(uriText), null);
                int audioTrack = -1;
                MediaFormat audioFormat = null;
                for (int i = 0; i < extractor.getTrackCount(); i++) {
                    MediaFormat format = extractor.getTrackFormat(i);
                    String mime = format.getString(MediaFormat.KEY_MIME);
                    if (mime != null && mime.startsWith("audio/")) {
                        audioTrack = i;
                        audioFormat = format;
                        break;
                    }
                }
                if (audioTrack < 0 || audioFormat == null) {
                    throw new IllegalStateException("The selected video has no readable audio track for subtitles.");
                }
                // Clamp against the selected audio track, not the shortest track
                // in the container: video and audio durations can differ slightly.
                long sourceDurationUs = audioFormat.containsKey(MediaFormat.KEY_DURATION)
                    ? audioFormat.getLong(MediaFormat.KEY_DURATION) : Long.MAX_VALUE;
                extractor.selectTrack(audioTrack);
                muxer = new MediaMuxer(audioFile.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
                int outputTrack = muxer.addTrack(audioFormat);
                muxer.start();
                muxerStarted = true;
                // Some anime sources use high-bitrate or large-frame audio packets.
                // A fixed 1 MiB buffer can be too small for a single compressed sample.
                int suggestedInputSize = audioFormat.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)
                    ? audioFormat.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE) : 0;
                int safeBufferSize = Math.max(1024 * 1024,
                    Math.min(8 * 1024 * 1024, suggestedInputSize > 0 ? suggestedInputSize * 2 : 1024 * 1024));
                ByteBuffer buffer = ByteBuffer.allocate(safeBufferSize);
                MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
                long outputOffsetUs = 0L;
                int writtenSamples = 0;
                for (int clipIndex = 0; clipIndex < clips.length(); clipIndex++) {
                    if (taskGeneration != subtitleAudioGeneration) throw new IllegalStateException("Subtitle audio extraction was cancelled.");
                    JSONObject clip = clips.getJSONObject(clipIndex);
                    double startSeconds = clip == null ? -1 : clip.optDouble("start", -1.0);
                    double durationSeconds = clip == null ? 0 : clip.optDouble("duration", 0.0);
                    if (!Double.isFinite(startSeconds) || !Double.isFinite(durationSeconds) ||
                        startSeconds < 0 || durationSeconds <= 0) continue;
                    long startUs = (long) (startSeconds * 1_000_000L);
                    if (startUs >= sourceDurationUs) continue;
                    long endUs = startUs + (long) (durationSeconds * 1_000_000L);
                    if (sourceDurationUs != Long.MAX_VALUE) endUs = Math.min(endUs, sourceDurationUs);
                    if (endUs <= startUs) continue;
                    extractor.seekTo(startUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
                    while (true) {
                        if (taskGeneration != subtitleAudioGeneration) throw new IllegalStateException("Subtitle audio extraction was cancelled.");
                        buffer.clear();
                        int size = extractor.readSampleData(buffer, 0);
                        if (size < 0) break;
                        long sampleTimeUs = extractor.getSampleTime();
                        if (sampleTimeUs < 0 || sampleTimeUs > endUs) break;
                        if (sampleTimeUs >= startUs) {
                            info.set(0, size, outputOffsetUs + (sampleTimeUs - startUs), extractor.getSampleFlags());
                            muxer.writeSampleData(outputTrack, buffer, info);
                            writtenSamples++;
                        }
                        if (!extractor.advance()) break;
                    }
                    outputOffsetUs += endUs - startUs;
                }
                if (writtenSamples == 0) {
                    throw new IllegalStateException("No audio samples could be extracted from the selected highlight clips.");
                }
                muxer.stop();
                muxerStarted = false;
                muxer.release();
                muxer = null;
                extractor.release();
                audioReady = audioFile.isFile() && audioFile.length() > 1024;
                if (!audioReady) throw new IllegalStateException("The extracted subtitle audio file is empty or incomplete.");
                JSObject result = new JSObject();
                result.put("path", audioFile.getAbsolutePath());
                result.put("durationSeconds", outputOffsetUs / 1_000_000.0);
                result.put("size", audioFile.length());
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Could not extract highlight audio for subtitles: " + error.getMessage(), error);
            } finally {
                try { if (muxer != null) { if (muxerStarted) muxer.stop(); muxer.release(); } } catch (Exception ignored) {}
                try { extractor.release(); } catch (Exception ignored) {}
                if (!audioReady && audioFile.exists()) audioFile.delete();
            }
        });
    }

    @PluginMethod
    public void getExportProgress(PluginCall call) {
        // Transformer.getProgress must run on the same application thread that
        // created and started the Transformer.
        getActivity().runOnUiThread(() -> {
            JSObject result = new JSObject();
            Transformer transformer = activeTransformer;
            if (transformer == null) {
                result.put("active", exportStarting);
                result.put("state", exportStarting ? "starting" : "idle");
                result.put("progress", exportProgress);
                call.resolve(result);
                return;
            }
            try {
                ProgressHolder holder = new ProgressHolder();
                int state = transformer.getProgress(holder);
                if (state == Transformer.PROGRESS_STATE_AVAILABLE) {
                    exportProgress = Math.max(0, Math.min(100, holder.progress));
                }
                result.put("active", true);
                result.put("state", "exporting");
                result.put("progress", exportProgress);
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Could not read Android export progress: " + error.getMessage(), error);
            }
        });
    }

    @PluginMethod
    public void cancelExport(PluginCall call) {
        // cancel() is also thread-confined to the Transformer application thread.
        getActivity().runOnUiThread(() -> {
            exportCancelled = true;
            Transformer transformer = activeTransformer;
            if (transformer != null) {
                try {
                    transformer.cancel();
                    call.resolve();
                } catch (Exception error) {
                    // The Transformer may already have completed and entered
                    // the MediaStore copy phase. The worker also checks this flag.
                    if (exportCancelled) call.resolve();
                    else call.reject("Could not cancel Android export: " + error.getMessage(), error);
                }
            } else if (exportStarting) {
                call.resolve();
            } else {
                exportCancelled = false;
                call.reject("There is no active export to cancel.");
            }
        });
    }

    @PluginMethod
    public void exportMontage(PluginCall call) {
        String uriText = call.getString("uri");
        JSArray clipArray = call.getArray("clips");
        JSArray subtitleArray = call.getArray("subtitles");
        int height = call.getInt("height", 720);
        String aspect = call.getString("aspect", "16:9");
        String musicUriText = call.getString("musicUri");
        String style = call.getString("style", "romantic");
        String filterPreset = call.getString("filterPreset", "auto");
        boolean browserOnlyFinishingRequested =
            Boolean.TRUE.equals(call.getBoolean("cinematicFades", false)) ||
            Boolean.TRUE.equals(call.getBoolean("smoothSlowMotion", false));
        final boolean nativeEdgeFades = Boolean.TRUE.equals(call.getBoolean("crossfadeTransitions", false));
        final boolean nativeAudioPolish = Boolean.TRUE.equals(call.getBoolean("audioPolish", false));
        float playbackSpeed = call.getFloat("speed", 1.0f);
        if (!Float.isFinite(playbackSpeed) || playbackSpeed < 0.5f || playbackSpeed > 2.0f) playbackSpeed = 1.0f;
        final float outputSpeed = playbackSpeed;
        float filterIntensity = Math.max(0f, Math.min(1f, call.getInt("filterIntensity", 70) / 100f));
        if (uriText == null || clipArray == null || clipArray.length() == 0) {
            call.reject("A source video and at least one selected clip are required.");
            return;
        }
        synchronized (this) {
            if (exportStarting || activeTransformer != null) {
                call.reject("An Android export is already running.");
                return;
            }
            exportStarting = true;
            exportCancelled = false;
            exportProgress = 0;
        }
        if (height != 480 && height != 720) height = 720;
        final int outputHeight = height;
        final float ratio = "9:16".equals(aspect) ? 9f / 16f : 16f / 9f;
        worker.execute(() -> {
        File cachedSource = null;
        try {
            // Check free space before copying a potentially very large source.
            StatFs initialStats = new StatFs(getContext().getCacheDir().getAbsolutePath());
            long initialAvailable = initialStats.getAvailableBytes();
            long declaredSourceBytes = querySourceSize(Uri.parse(uriText));
            long estimatedSourceBytes = declaredSourceBytes > 0 ? declaredSourceBytes : 0L;
            long preflightRequired = Math.max(512L * 1024L * 1024L,
                estimatedSourceBytes > Long.MAX_VALUE / 3L ? Long.MAX_VALUE : estimatedSourceBytes * 3L);
            if (initialAvailable < preflightRequired) {
                exportStarting = false;
                exportCancelled = false;
                call.reject("Not enough free app storage before copying the source. Friday estimates at least " +
                    (preflightRequired / (1024L * 1024L)) + " MB free; available: " +
                    (initialAvailable / (1024L * 1024L)) + " MB. Free phone storage and retry.");
                return;
            }
            // Copy SAF/cloud-provider content URIs to a seekable app-cache file.
            // Media3 may request random access repeatedly when rendering many
            // clipped segments; some document providers cannot reliably seek.
            cachedSource = copySourceToCache(Uri.parse(uriText));
            final File sourceCache = cachedSource;
            StatFs cacheStats = new StatFs(getContext().getCacheDir().getAbsolutePath());
            long availableBytes = cacheStats.getAvailableBytes();
            long requiredBytes = Math.max(384L * 1024L * 1024L,
                sourceCache.length() > Long.MAX_VALUE / 2L ? Long.MAX_VALUE : sourceCache.length() * 2L);
            if (availableBytes < requiredBytes) {
                sourceCache.delete();
                exportStarting = false;
                exportCancelled = false;
                call.reject("Not enough free phone storage for safe export. Friday needs at least " +
                    (requiredBytes / (1024L * 1024L)) + " MB free in app storage; available: " +
                    (availableBytes / (1024L * 1024L)) + " MB.");
                return;
            }
            if (exportCancelled) {
                sourceCache.delete();
                exportStarting = false;
                exportCancelled = false;
                call.reject("Android export was cancelled before rendering started.");
                return;
            }
            final Uri source = Uri.fromFile(sourceCache);
            // Read the source duration once and clamp every requested clip to
            // the actual media bounds. Invalid end timestamps can otherwise make
            // Media3 fail later with a generic muxer/decoder error.
            long sourceDurationMs;
            int sourceWidth;
            int sourceHeight;
            int sourceRotation = 0;
            MediaMetadataRetriever boundsRetriever = new MediaMetadataRetriever();
            try {
                boundsRetriever.setDataSource(getContext(), source);
                sourceDurationMs = parseLong(boundsRetriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
                sourceWidth = (int) parseLong(boundsRetriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
                sourceHeight = (int) parseLong(boundsRetriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
                sourceRotation = (int) parseLong(boundsRetriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION));
            } finally {
                try { boundsRetriever.release(); } catch (Exception ignored) {}
            }
            if (sourceDurationMs <= 0 || sourceWidth <= 0 || sourceHeight <= 0) {
                throw new IllegalStateException("Android could not read a valid video track, frame size, or duration from the selected source.");
            }
            // Check the copied file's actual track table before creating a Transformer.
            MediaExtractor sourceProbe = new MediaExtractor();
            int videoTrackCount = 0;
            int audioTrackCount = 0;
            String videoMime = "unknown";
            String audioMime = "none";
            try {
                sourceProbe.setDataSource(sourceCache.getAbsolutePath());
                for (int track = 0; track < sourceProbe.getTrackCount(); track++) {
                    MediaFormat trackFormat = sourceProbe.getTrackFormat(track);
                    String mime = trackFormat.containsKey(MediaFormat.KEY_MIME)
                        ? trackFormat.getString(MediaFormat.KEY_MIME) : null;
                    if (mime != null && mime.startsWith("video/")) {
                        videoTrackCount++;
                        if ("unknown".equals(videoMime)) videoMime = mime;
                    } else if (mime != null && mime.startsWith("audio/")) {
                        audioTrackCount++;
                        if ("none".equals(audioMime)) audioMime = mime;
                    }
                }
            } finally {
                try { sourceProbe.release(); } catch (Exception ignored) {}
            }
            final boolean sourceHasAudio = audioTrackCount > 0;
            if (videoTrackCount == 0) {
                throw new IllegalStateException("No readable video track was found in the selected file. Try an MP4 encoded with H.264.");
            }
            if (exportCancelled) {
                sourceCache.delete();
                exportStarting = false;
                exportCancelled = false;
                call.reject("Android export was cancelled before rendering started.");
                return;
            }
            List<SubtitleCue> allSubtitleCues = new ArrayList<>();
            if (subtitleArray != null) {
                if (subtitleArray.length() > 5000) {
                    throw new IllegalArgumentException("Too many subtitle cues for reliable Android rendering. Reduce subtitle density or output duration.");
                }
                for (int cueIndex = 0; cueIndex < subtitleArray.length(); cueIndex++) {
                    JSONObject cue = subtitleArray.getJSONObject(cueIndex);
                    double cueStart = cue == null ? -1 : cue.optDouble("start", -1);
                    double cueEnd = cue == null ? -1 : cue.optDouble("end", -1);
                    String cueText = cue == null ? "" : cue.optString("text", "").trim();
                    if (Double.isFinite(cueStart) && Double.isFinite(cueEnd) &&
                        cueStart >= 0 && cueEnd > cueStart && !cueText.isEmpty()) {
                        allSubtitleCues.add(new SubtitleCue(
                            Math.round(cueStart * 1_000_000L),
                            Math.round(cueEnd * 1_000_000L), cueText));
                    }
                }
            }
            if (subtitleArray != null && subtitleArray.length() > 0 && allSubtitleCues.isEmpty()) {
                throw new IllegalArgumentException("Subtitle data was supplied, but no valid timed subtitle cues remained for MP4 rendering.");
            }
            List<EditedMediaItem> items = new ArrayList<>();
            List<EditedMediaItem> lowResolutionItemsForFallback = new ArrayList<>();
            List<EditedMediaItem> noVideoEffectsItemsForFallback = new ArrayList<>();
            final int compatibilityShortEdge = outputHeight >= 720 ? 480 : 360;
            final int compatibilityWidth = "9:16".equals(aspect)
                ? compatibilityShortEdge : (compatibilityShortEdge == 480 ? 854 : 640);
            final int compatibilityFrameHeight = "9:16".equals(aspect)
                ? (compatibilityShortEdge == 480 ? 854 : 640) : compatibilityShortEdge;
            // Compatibility retry without color effects, but retain both the
            // original source audio and requested timed subtitles.
            List<EditedMediaItem> plainItemsForFallback = new ArrayList<>();
            double montageOffsetSeconds = 0.0;
            for (int i = 0; i < clipArray.length(); i++) {
                if (exportCancelled) throw new IllegalStateException("Android export was cancelled while preparing clips.");
                org.json.JSONObject clip = clipArray.getJSONObject(i);
                double requestedStart = clip.optDouble("start", -1);
                double requestedDuration = clip.optDouble("duration", 0);
                if (!Double.isFinite(requestedStart) || !Double.isFinite(requestedDuration) ||
                    requestedStart < 0 || requestedDuration <= 0) {
                    continue;
                }
                // Clamp before adding so extremely large or malformed clip
                // durations cannot overflow a long timestamp and wrap negative.
                if (requestedStart > (double) sourceDurationMs / 1000.0) continue;
                long startMs = Math.max(0L, Math.min(sourceDurationMs, Math.round(requestedStart * 1000.0)));
                if (startMs >= sourceDurationMs) continue;
                double remainingSeconds = (sourceDurationMs - startMs) / 1000.0;
                double safeDurationSeconds = Math.min(requestedDuration, remainingSeconds);
                if (!Double.isFinite(safeDurationSeconds) || safeDurationSeconds < 1.0) continue;
                long durationMs = Math.max(1000L, Math.min(sourceDurationMs - startMs,
                    Math.round(safeDurationSeconds * 1000.0)));
                long endMs = startMs + durationMs;
                if (endMs - startMs < 1000) continue;
                MediaItem media = new MediaItem.Builder()
                    .setUri(source)
                    .setClippingConfiguration(new MediaItem.ClippingConfiguration.Builder()
                        .setStartPositionMs(startMs)
                        .setEndPositionMs(endMs)
                        .build())
                    .build();
                // Normalize dimensions at the native boundary: Media3's GL processor
                // requires positive even output dimensions.
                int outputWidth = outputHeight == 480 ? 854 : 1280;
                int outputFrameHeight = outputHeight;
                if ("9:16".equals(aspect)) {
                    outputWidth = outputHeight;
                    outputFrameHeight = outputHeight == 480 ? 854 : 1280;
                }
                outputWidth = evenPositiveDimension(outputWidth);
                outputFrameHeight = evenPositiveDimension(outputFrameHeight);
                if (outputWidth <= 0 || outputFrameHeight <= 0) {
                    throw new IllegalArgumentException("Friday calculated an invalid Android output frame size.");
                }
                Presentation presentation = Presentation.createForWidthAndHeight(
                    outputWidth, outputFrameHeight, Presentation.LAYOUT_SCALE_TO_FIT_WITH_CROP);
                List<Effect> videoEffects = new ArrayList<>();
                JSONObject faceFocus = clip.optJSONObject("faceFocus");
                // Face coordinates from ML Kit may be in rotated bitmap space.
                // Do not apply those coordinates to unrotated Media3 input frames.
                if (sourceRotation == 0 && faceFocus != null && faceFocus.optInt("faceCount", 0) > 0) {
                    // Center the native crop around the detected face-group center.
                    // Crop uses normalized device coordinates (-1..1). The
                    // following window matches the requested output aspect ratio,
                    // then Presentation performs the final output sizing.
                    double rawFocusX = faceFocus.optDouble("x", 0.5);
                    double rawFocusY = faceFocus.optDouble("y", 0.5);
                    // Ignore malformed/non-finite face coordinates; a NaN crop
                    // can produce a zero-sized frame in Media3's frame processor.
                    float focusX = (float) (Double.isFinite(rawFocusX)
                        ? Math.max(0.15, Math.min(0.85, rawFocusX)) : 0.5);
                    float focusY = (float) (Double.isFinite(rawFocusY)
                        ? Math.max(0.15, Math.min(0.85, rawFocusY)) : 0.5);
                    int orientedWidth = sourceWidth;
                    int orientedHeight = sourceHeight;
                    if (sourceRotation == 90 || sourceRotation == 270) {
                        orientedWidth = sourceHeight;
                        orientedHeight = sourceWidth;
                    }
                    float sourceAspect = orientedWidth / (float) Math.max(1, orientedHeight);
                    float targetAspect = outputWidth / (float) outputFrameHeight;
                    float left = -1f, right = 1f, bottom = -1f, top = 1f;
                    if (sourceAspect > targetAspect) {
                        float cropHalfWidth = targetAspect / sourceAspect;
                        float center = focusX * 2f - 1f;
                        left = Math.max(-1f, Math.min(1f - 2f * cropHalfWidth,
                            center - cropHalfWidth));
                        right = left + 2f * cropHalfWidth;
                    } else if (sourceAspect < targetAspect) {
                        float cropHalfHeight = sourceAspect / targetAspect;
                        float center = 1f - focusY * 2f;
                        bottom = Math.max(-1f, Math.min(1f - 2f * cropHalfHeight,
                            center - cropHalfHeight));
                        top = bottom + 2f * cropHalfHeight;
                    }
                    // Only add Crop for a finite, non-empty window that
                    // actually changes the frame. Full-frame Crop is redundant
                    // and can trigger zero-size output on some Android codecs.
                    float cropWidth = right - left;
                    float cropHeight = top - bottom;
                    if (Float.isFinite(left) && Float.isFinite(right) &&
                        Float.isFinite(bottom) && Float.isFinite(top) &&
                        cropWidth > 0.01f && cropHeight > 0.01f &&
                        (Math.abs(left + 1f) > 0.001f || Math.abs(right - 1f) > 0.001f ||
                         Math.abs(bottom + 1f) > 0.001f || Math.abs(top - 1f) > 0.001f)) {
                        videoEffects.add(new Crop(left, right, bottom, top));
                    }
                }
                videoEffects.add(presentation);
                if (!"none".equals(filterPreset)) {
                String clipStyle = "mixed".equals(style) ? clip.optString("category", "romantic") : style;
                if ("auto".equals(filterPreset)) {
                    // Match each selected clip to its own measured visual beat.
                    // Missing/invalid statistics use neutral values rather than
                    // applying an aggressive correction to unknown footage.
                    JSONObject stats = clip.optJSONObject("visualStats");
                    float brightness = stats == null ? 0.5f : (float) stats.optDouble("brightness", 0.5);
                    float saturation = stats == null ? 0.3f : (float) stats.optDouble("saturation", 0.3);
                    float contrast = stats == null ? 0.18f : (float) stats.optDouble("contrast", 0.18);
                    float warmth = stats == null ? 0f : (float) stats.optDouble("warmth", 0f);
                    brightness = Math.max(0f, Math.min(1f, brightness));
                    saturation = Math.max(0f, Math.min(1f, saturation));
                    contrast = Math.max(0f, Math.min(0.5f, contrast));
                    warmth = Math.max(-1f, Math.min(1f, warmth));
                    float correction = filterIntensity;
                    float red = 1f - Math.max(-0.045f, Math.min(0.045f, warmth * 0.10f)) * correction;
                    float blue = 1f + Math.max(-0.045f, Math.min(0.045f, warmth * 0.10f)) * correction;
                    if ("sad".equals(clipStyle)) blue += 0.025f * correction;
                    if ("romantic".equals(clipStyle)) red += 0.025f * correction;
                    float contrastAdjustment = Math.max(-0.02f, Math.min(0.12f, (0.20f - contrast) * 0.28f + ("fight".equals(clipStyle) ? 0.035f : 0f)));
                    float exposureAdjustment = Math.max(-0.09f, Math.min(0.09f, (0.48f - brightness) * 0.28f)) * correction;
                    float saturationGain = Math.max(0.88f, Math.min(1.24f, 1.08f + (0.34f - saturation) * 0.42f));
                    if ("sad".equals(clipStyle)) saturationGain *= 0.94f;
                    if ("romantic".equals(clipStyle)) saturationGain *= 1.02f;
                    if ("comedy".equals(clipStyle)) saturationGain *= 1.04f;
                    float saturationAdjustment = Math.max(-12f, Math.min(18f, (saturationGain - 1f) * 100f)) * correction;
                    videoEffects.add(new Brightness(exposureAdjustment));
                    videoEffects.add(new RgbAdjustment.Builder()
                        .setRedScale(Math.max(0.90f, Math.min(1.12f, red)))
                        .setGreenScale(1f)
                        .setBlueScale(Math.max(0.90f, Math.min(1.12f, blue))).build());
                    videoEffects.add(new HslAdjustment.Builder().adjustSaturation(saturationAdjustment).build());
                    videoEffects.add(new Contrast(contrastAdjustment * correction));
                } else {
                    // Manual presets are applied in the preset-specific block
                    // below. Do not also apply the genre look here, otherwise
                    // the user's selected filter is unintentionally stacked.
                }
                if (filterIntensity > 0f && !"auto".equals(filterPreset)) {
                    switch (filterPreset) {
                        case "cinematic":
                            videoEffects.add(new RgbAdjustment.Builder()
                                .setRedScale(1f - 0.035f * filterIntensity)
                                .setGreenScale(1f)
                                .setBlueScale(1f + 0.045f * filterIntensity).build());
                            videoEffects.add(new Contrast(0.22f * filterIntensity));
                            break;
                        case "warm":
                            videoEffects.add(new RgbAdjustment.Builder()
                                .setRedScale(1f + 0.10f * filterIntensity)
                                .setGreenScale(1f + 0.025f * filterIntensity)
                                .setBlueScale(1f - 0.09f * filterIntensity).build());
                            break;
                        case "cool":
                            videoEffects.add(new RgbAdjustment.Builder()
                                .setRedScale(1f - 0.08f * filterIntensity)
                                .setGreenScale(1f)
                                .setBlueScale(1f + 0.11f * filterIntensity).build());
                            break;
                        case "vintage":
                            videoEffects.add(new RgbAdjustment.Builder()
                                .setRedScale(1f + 0.08f * filterIntensity)
                                .setGreenScale(1f + 0.025f * filterIntensity)
                                .setBlueScale(1f - 0.08f * filterIntensity).build());
                            videoEffects.add(new Contrast(-0.06f * filterIntensity));
                            break;
                        case "bw":
                            videoEffects.add(new HslAdjustment.Builder()
                                .adjustSaturation(-1f * filterIntensity).build());
                            break;
                        case "vivid":
                            videoEffects.add(new Contrast(0.16f * filterIntensity));
                            break;
                        case "dreamy":
                            videoEffects.add(new Contrast(-0.09f * filterIntensity));
                            break;
                        default:
                            break;
                    }
                }
                }
                double clipOutputDurationSeconds = durationMs / 1000.0 / outputSpeed;
                long clipTimelineStartUs = Math.round(montageOffsetSeconds * 1_000_000L);
                long clipTimelineEndUs = Math.round((montageOffsetSeconds + clipOutputDurationSeconds) * 1_000_000L);
                List<SubtitleCue> clipCues = new ArrayList<>();
                for (SubtitleCue cue : allSubtitleCues) {
                    long overlapStartUs = Math.max(cue.startUs, clipTimelineStartUs);
                    long overlapEndUs = Math.min(cue.endUs, clipTimelineEndUs);
                    if (overlapEndUs > overlapStartUs) {
                        clipCues.add(new SubtitleCue(
                            overlapStartUs - clipTimelineStartUs,
                            overlapEndUs - clipTimelineStartUs, cue.text));
                    }
                }
                Effect subtitleEffect = createTimedSubtitleEffect(clipCues);
                if (subtitleEffect != null) videoEffects.add(subtitleEffect);

                items.add(new EditedMediaItem.Builder(media)
                    .setSpeed(new SpeedProvider() {
                        @Override public float getSpeed(long timeUs) { return outputSpeed; }
                        @Override public long getNextSpeedChangeTimeUs(long timeUs) { return androidx.media3.common.C.TIME_UNSET; }
                    })
                    .setEffects(new Effects(
                        createClipAudioFinishing(Math.round(clipOutputDurationSeconds * 1_000_000L),
                            nativeEdgeFades, nativeAudioPolish), videoEffects))
                    .build());

                // Retry without optional color grading while preserving framing,
                // timed subtitles and the source audio track.
                List<Effect> fallbackVideoEffects = new ArrayList<>();
                fallbackVideoEffects.add(presentation);
                if (subtitleEffect != null) fallbackVideoEffects.add(subtitleEffect);
                plainItemsForFallback.add(new EditedMediaItem.Builder(media)
                    .setSpeed(new SpeedProvider() {
                        @Override public float getSpeed(long timeUs) { return outputSpeed; }
                        @Override public long getNextSpeedChangeTimeUs(long timeUs) { return androidx.media3.common.C.TIME_UNSET; }
                    })
                    .setEffects(new Effects(
                        createClipAudioFinishing(Math.round(clipOutputDurationSeconds * 1_000_000L),
                            nativeEdgeFades, nativeAudioPolish), fallbackVideoEffects))
                    .build());

                Presentation compatibilityPresentation = Presentation.createForWidthAndHeight(
                    compatibilityWidth, compatibilityFrameHeight,
                    Presentation.LAYOUT_SCALE_TO_FIT_WITH_CROP);
                List<Effect> compatibilityEffects = new ArrayList<>();
                compatibilityEffects.add(compatibilityPresentation);
                if (subtitleEffect != null) compatibilityEffects.add(subtitleEffect);
                lowResolutionItemsForFallback.add(new EditedMediaItem.Builder(media)
                    .setSpeed(new SpeedProvider() {
                        @Override public float getSpeed(long timeUs) { return outputSpeed; }
                        @Override public long getNextSpeedChangeTimeUs(long timeUs) { return androidx.media3.common.C.TIME_UNSET; }
                    })
                    .setEffects(new Effects(
                        createClipAudioFinishing(Math.round(clipOutputDurationSeconds * 1_000_000L),
                            nativeEdgeFades, nativeAudioPolish), compatibilityEffects))
                    .build());

                // Last-resort Android compatibility path: do not attach any
                // Media3 video effects (including Presentation, Crop or subtitle
                // overlays). Some device decoders report invalid frame dimensions
                // while Media3's GL frame processor initializes. Export the
                // selected source segments at their native dimensions instead.
                noVideoEffectsItemsForFallback.add(new EditedMediaItem.Builder(media)
                    .setSpeed(new SpeedProvider() {
                        @Override public float getSpeed(long timeUs) { return outputSpeed; }
                        @Override public long getNextSpeedChangeTimeUs(long timeUs) { return androidx.media3.common.C.TIME_UNSET; }
                    })
                    .setEffects(new Effects(
                        createClipAudioFinishing(Math.round(clipOutputDurationSeconds * 1_000_000L),
                            nativeEdgeFades, nativeAudioPolish), Collections.emptyList()))
                    .build());
                montageOffsetSeconds += clipOutputDurationSeconds;
            }
            if (exportCancelled) {
                sourceCache.delete();
                exportStarting = false;
                exportCancelled = false;
                call.reject("Android export was cancelled before rendering started.");
                return;
            }
            if (items.isEmpty()) {
                throw new IllegalArgumentException("No valid clips remain after checking the source video's duration.");
            }
            EditedMediaItemSequence videoSequence = new EditedMediaItemSequence.Builder(items).build();
            Composition composition;
            if (musicUriText != null && !musicUriText.isEmpty()) {
                MediaItem musicMedia = new MediaItem.Builder().setUri(Uri.parse(musicUriText)).build();
                EditedMediaItem musicItem = new EditedMediaItem.Builder(musicMedia)
                    .setRemoveVideo(true)
                    .build();
                EditedMediaItemSequence musicSequence = new EditedMediaItemSequence.Builder(
                    Collections.singletonList(musicItem))
                    .setIsLooping(true)
                    .build();
                composition = new Composition.Builder(videoSequence, musicSequence).build();
            } else {
                composition = new Composition.Builder(videoSequence).build();
            }
            File output = new File(getContext().getCacheDir(), "friday-native-" + System.currentTimeMillis() + ".mp4");
            final long expectedMontageDurationMs = Math.round(montageOffsetSeconds * 1000.0);
            // Media3 Transformer is application-thread confined: construct, start,
            // query, cancel, and retry it only on the Android main thread.
            final String encoderDiagnostic =
                "H.264 encoder supports requested output size: " +
                hasH264EncoderForSize("9:16".equals(aspect) ? outputHeight : (outputHeight == 480 ? 854 : 1280),
                    "9:16".equals(aspect) ? (outputHeight == 480 ? 854 : 1280) : outputHeight) +
                "; lower-resolution encoder available: " +
                hasH264EncoderForSize(compatibilityWidth, compatibilityFrameHeight) + ". ";
            final String sourceDiagnostic = "Native Android export failed for " + videoMime +
                " (" + sourceWidth + "x" + sourceHeight + ", " + sourceDurationMs +
                " ms; audio=" + audioMime + ", audio tracks=" + audioTrackCount +
                ", video tracks=" + videoTrackCount + ", clips=" + items.size() + "). " +
                encoderDiagnostic + "Codec/decoder detail: ";
            getActivity().runOnUiThread(() -> {
                try {
                Transformer transformer = new Transformer.Builder(getContext())
                    .setVideoMimeType(MimeTypes.VIDEO_H264)
                    .setAudioMimeType(MimeTypes.AUDIO_AAC)
                    // Android may pause between muxer samples while seeking/decoding
                    // long source clips. Allow up to 120s before declaring a stalled export.
                    .setMaxDelayBetweenMuxerSamplesMs(120_000)
                    .build();
                final boolean hasOptionalMusic = musicUriText != null && !musicUriText.isEmpty();
                // Retry ladder: remove optional music, then color effects.
                // Original source audio and requested subtitle overlays are retained.
                final int[] fallbackAttempt = { 0 };
                if (exportCancelled) {
                    exportStarting = false;
                    exportCancelled = false;
                    output.delete();
                    sourceCache.delete();
                    call.reject("Android export was cancelled before rendering started.");
                    return;
                }
                activeTransformer = transformer;
                exportStarting = false;
                transformer.addListener(new Transformer.Listener() {
                    @Override
                    public void onCompleted(Composition ignored, ExportResult exportResult) {
                        worker.execute(() -> {
                            try {
                                if (exportCancelled) throw new IllegalStateException("Android export was cancelled before saving the finished video.");
                                int savedHeight = fallbackAttempt[0] == 4 ? compatibilityShortEdge : outputHeight;
                                // A successful Transformer callback is not enough: some device codecs
                                // can produce a truncated MP4 after a long multi-clip composition.
                                // Refuse to publish a file that is materially shorter than the
                                // montage timeline Friday assembled from the selected clips.
                                // Verify the actual MP4 container, not only Transformer callback metadata.
                                // Some codec paths report durationMs=0 even when output exists; accepting
                                // that value would bypass the truncated-montage guard.
                                long reportedDurationMs = readRenderedDurationMs(output);
                                long allowedShortfallMs = Math.max(2000L,
                                    Math.round(expectedMontageDurationMs * 0.03));
                                if (reportedDurationMs <= 0) {
                                    throw new IllegalStateException("Android completed the export callback, but the rendered MP4 has no readable duration. The incomplete video was not saved.");
                                }
                                if (expectedMontageDurationMs > 0 &&
                                    reportedDurationMs + allowedShortfallMs < expectedMontageDurationMs) {
                                    throw new IllegalStateException("Android rendered only " + reportedDurationMs +
                                        " ms of the expected " + expectedMontageDurationMs +
                                        " ms montage. The incomplete video was not saved.");
                                }
                                Uri saved = saveToMovies(output, savedHeight, sourceHasAudio);
                                JSObject result = new JSObject();
                                result.put("uri", saved.toString());
                                result.put("durationMs", reportedDurationMs);
                                result.put("fileName", displayName(saved));
                                StringBuilder warnings = new StringBuilder();
                                if (fallbackAttempt[0] == 1) {
                                    warnings.append("Android could not export the optional background music; original source audio was retained.");
                                } else if (fallbackAttempt[0] == 2) {
                                    warnings.append("Android used compatibility mode; some optional color effects were removed.");
                                } else if (fallbackAttempt[0] == 3) {
                                    warnings.append("Android bypassed optional video effects to recover from a frame-processing error; original audio was retained.");
                                } else if (fallbackAttempt[0] == 4) {
                                    warnings.append("Android used low-resolution compatibility export (" + compatibilityShortEdge + "p short edge) after higher-quality attempts failed.");
                                }
                                if (browserOnlyFinishingRequested) {
                                    if (warnings.length() > 0) warnings.append(" ");
                                    warnings.append("Android applied per-clip audio edge fades and/or peak compression when selected; true overlapping audio/video crossfades, cinematic video fades and motion interpolation are not available in this native pipeline.");
                                }
                                if (warnings.length() > 0) result.put("warning", warnings.toString());
                                call.resolve(result);
                            } catch (Exception error) {
                                call.reject("Export finished but saving to Movies failed: " + error.getMessage(), error);
                            } finally {
                                output.delete();
                                sourceCache.delete();
                                activeTransformer = null;
                                exportStarting = false;
                                exportCancelled = false;
                                exportProgress = 100;
                            }
                        });
                    }
    
                    @Override
                    public void onError(Composition failedComposition, ExportResult exportResult, ExportException error) {
                        // Media3 Transformer is application-thread confined. Do not
                        // construct or start a retry from a listener callback unless
                        // it is explicitly marshalled onto the Android main thread.
                        getActivity().runOnUiThread(() -> {
                            if (exportCancelled) {
                                output.delete();
                                sourceCache.delete();
                                activeTransformer = null;
                                exportStarting = false;
                                exportCancelled = false;
                                call.reject("Android export was cancelled.");
                                return;
                            }
                            if (hasOptionalMusic && fallbackAttempt[0] == 0) {
                                fallbackAttempt[0] = 1;
                                try {
                                    output.delete();
                                    Transformer fallback = new Transformer.Builder(getContext())
                                        .setVideoMimeType(MimeTypes.VIDEO_H264)
                                        .setAudioMimeType(MimeTypes.AUDIO_AAC)
                                        .setMaxDelayBetweenMuxerSamplesMs(120_000)
                                        .build();
                                    activeTransformer = fallback;
                                    fallback.addListener(this);
                                    fallback.start(new Composition.Builder(videoSequence).build(), output.getAbsolutePath());
                                    return;
                                } catch (Exception retryError) {
                                    error.addSuppressed(retryError);
                                }
                            }
                            if (fallbackAttempt[0] <= 1) {
                                fallbackAttempt[0] = 2;
                                try {
                                    output.delete();
                                    EditedMediaItemSequence plainSequence =
                                        new EditedMediaItemSequence.Builder(plainItemsForFallback).build();
                                    Transformer fallback = new Transformer.Builder(getContext())
                                        .setVideoMimeType(MimeTypes.VIDEO_H264)
                                        .setAudioMimeType(MimeTypes.AUDIO_AAC)
                                        .setMaxDelayBetweenMuxerSamplesMs(120_000)
                                        .build();
                                    activeTransformer = fallback;
                                    fallback.addListener(this);
                                    fallback.start(new Composition.Builder(plainSequence).build(), output.getAbsolutePath());
                                    return;
                                } catch (Exception retryError) {
                                    error.addSuppressed(retryError);
                                }
                            }
                            // First bypass Media3's GL video-effect pipeline. Width/height
                            // frame-processing exceptions often originate in Presentation/Crop,
                            // not the H.264 encoder; lowering the resolution while retaining
                            // those effects would repeat the same failing processing path.
                            if (fallbackAttempt[0] <= 2 && !noVideoEffectsItemsForFallback.isEmpty()) {
                                fallbackAttempt[0] = 3;
                                try {
                                    output.delete();
                                    EditedMediaItemSequence safeSequence =
                                        new EditedMediaItemSequence.Builder(noVideoEffectsItemsForFallback).build();
                                    Transformer fallback = new Transformer.Builder(getContext())
                                        .setVideoMimeType(MimeTypes.VIDEO_H264)
                                        .setAudioMimeType(MimeTypes.AUDIO_AAC)
                                        .setMaxDelayBetweenMuxerSamplesMs(120_000)
                                        .build();
                                    activeTransformer = fallback;
                                    fallback.addListener(this);
                                    fallback.start(new Composition.Builder(safeSequence).build(), output.getAbsolutePath());
                                    return;
                                } catch (Exception retryError) {
                                    error.addSuppressed(retryError);
                                }
                            }
                            // If the source-dimension path also fails, retry with a smaller
                            // even-sized Presentation surface as the final compatibility path.
                            if (fallbackAttempt[0] <= 3 && !lowResolutionItemsForFallback.isEmpty()) {
                                fallbackAttempt[0] = 4;
                                try {
                                    output.delete();
                                    EditedMediaItemSequence lowResolutionSequence =
                                        new EditedMediaItemSequence.Builder(lowResolutionItemsForFallback).build();
                                    Transformer fallback = new Transformer.Builder(getContext())
                                        .setVideoMimeType(MimeTypes.VIDEO_H264)
                                        .setAudioMimeType(MimeTypes.AUDIO_AAC)
                                        .setMaxDelayBetweenMuxerSamplesMs(120_000)
                                        .build();
                                    activeTransformer = fallback;
                                    fallback.addListener(this);
                                    fallback.start(new Composition.Builder(lowResolutionSequence).build(), output.getAbsolutePath());
                                    return;
                                } catch (Exception retryError) {
                                    error.addSuppressed(retryError);
                                }
                            }
                            output.delete();
                            sourceCache.delete();
                            activeTransformer = null;
                            exportStarting = false;
                            exportCancelled = false;
                            call.reject(sourceDiagnostic + describeExportError(error), error);
                        });
                    }
                });
                transformer.start(composition, output.getAbsolutePath());
                } catch (Exception startError) {
                    output.delete();
                    sourceCache.delete();
                    activeTransformer = null;
                    exportStarting = false;
                    exportCancelled = false;
                    call.reject("Could not prepare/start native Android export: " + startError.getMessage(), startError);
                }
            });
        } catch (Exception error) {
            if (cachedSource != null) cachedSource.delete();
            activeTransformer = null;
            exportStarting = false;
            exportCancelled = false;
            call.reject("Could not prepare/start native Android export: " + error.getMessage(), error);
        } finally {
            if (cachedSource != null && !activeTransformerIsUsingSource(cachedSource)) {
                try { cachedSource.delete(); } catch (Exception ignored) {}
            }
        }
        });
    }

    private boolean activeTransformerIsUsingSource(File source) {
        return activeTransformer != null || exportStarting;
    }

    private long querySourceSize(Uri source) {
        try (Cursor cursor = getContext().getContentResolver().query(
                source, new String[] { OpenableColumns.SIZE }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (index >= 0 && !cursor.isNull(index)) return Math.max(0L, cursor.getLong(index));
            }
        } catch (Exception ignored) {}
        return -1L;
    }

    private int evenPositiveDimension(int value) {
        if (value <= 0) return 0;
        return Math.max(2, value & ~1);
    }

    private boolean hasH264EncoderForSize(int width, int height) {
        try {
            MediaCodecList codecs = new MediaCodecList(MediaCodecList.REGULAR_CODECS);
            for (MediaCodecInfo info : codecs.getCodecInfos()) {
                if (!info.isEncoder()) continue;
                for (String type : info.getSupportedTypes()) {
                    if (!MimeTypes.VIDEO_H264.equalsIgnoreCase(type)) continue;
                    MediaCodecInfo.CodecCapabilities caps = info.getCapabilitiesForType(type);
                    MediaCodecInfo.VideoCapabilities video = caps.getVideoCapabilities();
                    if (video != null && video.areSizeAndRateSupported(width, height, 30.0)) return true;
                }
            }
        } catch (Exception ignored) {}
        return false;
    }

    private File copySourceToCache(Uri source) throws Exception {
        String suffix = ".mp4";
        String display = displayName(source);
        if (display != null) {
            int dot = display.lastIndexOf('.');
            if (dot >= 0 && dot < display.length() - 1) {
                String candidate = display.substring(dot).toLowerCase(java.util.Locale.ROOT);
                if (candidate.matches("\\.[a-z0-9]{1,8}")) suffix = candidate;
            }
        }
        File target = new File(getContext().getCacheDir(),
            "friday-source-" + System.currentTimeMillis() + suffix);
        try (InputStream input = getContext().getContentResolver().openInputStream(source);
             FileOutputStream output = new FileOutputStream(target)) {
            if (input == null) throw new IllegalStateException("Android could not open the selected video.");
            byte[] buffer = new byte[1024 * 1024];
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (exportCancelled) {
                    throw new IllegalStateException("Android export was cancelled while copying the source video.");
                }
                output.write(buffer, 0, count);
            }
            output.getFD().sync();
        } catch (Exception error) {
            target.delete();
            throw error;
        }
        if (!target.isFile() || target.length() < 1024) {
            target.delete();
            throw new IllegalStateException("The selected video could not be copied to local storage for reliable editing.");
        }
        return target;
    }

    private String describeExportError(ExportException error) {
        StringBuilder details = new StringBuilder();
        Throwable cause = error;
        int depth = 0;
        while (cause != null && depth++ < 5) {
            if (details.length() > 0) details.append(" <- ");
            details.append(cause.getClass().getSimpleName()).append(": ");
            String message = cause.getMessage();
            details.append(message == null || message.isEmpty() ? "no detail" : message);
            cause = cause.getCause();
        }
        return details.toString();
    }

    private long readRenderedDurationMs(File file) throws Exception {
        if (file == null || !file.isFile() || file.length() < 1024) {
            throw new IllegalStateException("The rendered MP4 is missing or too small to inspect.");
        }
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            retriever.setDataSource(file.getAbsolutePath());
            return parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
        } finally {
            try { retriever.release(); } catch (Exception ignored) {}
        }
    }

    private void validateVideoFile(File file, boolean requireAudioTrack) throws Exception {
        if (file == null || !file.isFile() || file.length() < 1024) {
            throw new IllegalStateException("The rendered MP4 is missing or too small.");
        }
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            retriever.setDataSource(file.getAbsolutePath());
            long duration = parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
            long width = parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
            long height = parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
            if (duration <= 0 || width <= 0 || height <= 0) {
                throw new IllegalStateException("The rendered file does not contain a readable video track and duration.");
            }
            if (requireAudioTrack && !hasAudioTrack(file.getAbsolutePath())) {
                throw new IllegalStateException("The rendered MP4 has no audio track even though the selected source contains audio. Friday refused to save a silent export.");
            }
            long[] checks = {0L, Math.max(0L, duration / 2L), Math.max(0L, duration - 250L)};
            for (long timeMs : checks) {
                Bitmap frame = retriever.getFrameAtTime(timeMs * 1000L,
                    MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
                if (frame == null || frame.isRecycled() || frame.getWidth() <= 0 || frame.getHeight() <= 0) {
                    if (frame != null && !frame.isRecycled()) frame.recycle();
                    throw new IllegalStateException("The rendered MP4 failed frame decoding near " + timeMs + " ms.");
                }
                frame.recycle();
            }
        } finally {
            try { retriever.release(); } catch (Exception ignored) {}
        }
    }

    private void validateVideoUri(Uri uri, boolean requireAudioTrack) throws Exception {
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            retriever.setDataSource(getContext(), uri);
            long duration = parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
            long width = parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
            long height = parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
            if (duration <= 0 || width <= 0 || height <= 0) {
                throw new IllegalStateException("The copied Movies file could not be verified as a playable video.");
            }
            if (requireAudioTrack && !hasAudioTrack(uri)) {
                throw new IllegalStateException("The saved Movies file is missing the original audio track. Friday removed the incomplete file instead of keeping a silent video.");
            }
        } finally {
            try { retriever.release(); } catch (Exception ignored) {}
        }
    }

    private Uri saveToMovies(File source, int height, boolean requireAudioTrack) throws Exception {
        if (source == null || !source.isFile() || source.length() < 1024) {
            throw new IllegalStateException("Android export output is missing or too small to be a valid video.");
        }
        // Reject a broken/empty MP4 before creating a visible Movies entry.
        validateVideoFile(source, requireAudioTrack);
        long expectedBytes = source.length();
        String name = "Friday-Edited-" + System.currentTimeMillis() + ".mp4";
        ContentValues values = new ContentValues();
        values.put(MediaStore.Video.Media.DISPLAY_NAME, name);
        values.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
        if (Build.VERSION.SDK_INT >= 29) {
            values.put(MediaStore.Video.Media.RELATIVE_PATH, "Movies/Friday");
            values.put(MediaStore.Video.Media.IS_PENDING, 1);
        }
        Uri collection = Build.VERSION.SDK_INT >= 29
            ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            : MediaStore.Video.Media.EXTERNAL_CONTENT_URI;
        Uri destination = getContext().getContentResolver().insert(collection, values);
        if (destination == null) throw new IllegalStateException("Android did not create a Movies entry.");
        boolean published = false;
        try {
            try (FileInputStream input = new FileInputStream(source);
                 OutputStream output = getContext().getContentResolver().openOutputStream(destination)) {
                if (output == null) throw new IllegalStateException("Could not open the Movies output file.");
                byte[] buffer = new byte[1024 * 1024];
                int count;
                long copiedBytes = 0;
                while ((count = input.read(buffer)) != -1) {
                    if (exportCancelled) throw new IllegalStateException("Android export was cancelled while saving the video to Movies.");
                    output.write(buffer, 0, count);
                    copiedBytes += count;
                }
                output.flush();
                if (copiedBytes != expectedBytes) {
                    throw new IllegalStateException("The saved video copy is incomplete (" + copiedBytes + "/" + expectedBytes + " bytes).");
                }
            }
            // Verify the copied MediaStore item before making it visible to the gallery.
            validateVideoUri(destination, requireAudioTrack);
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues ready = new ContentValues();
                ready.put(MediaStore.Video.Media.IS_PENDING, 0);
                int changed = getContext().getContentResolver().update(destination, ready, null, null);
                if (changed < 1) throw new IllegalStateException("Android could not publish the completed video in Movies/Friday.");
            }
            published = true;
            return destination;
        } finally {
            // Do not leave an invisible/pending or partial video behind if
            // copying or publishing fails.
            if (!published) {
                try { getContext().getContentResolver().delete(destination, null, null); }
                catch (Exception ignored) {}
            }
        }
    }

    private boolean hasAudioTrack(String filePath) throws Exception {
        MediaExtractor extractor = new MediaExtractor();
        try {
            extractor.setDataSource(filePath);
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                MediaFormat format = extractor.getTrackFormat(i);
                String mime = format.containsKey(MediaFormat.KEY_MIME)
                    ? format.getString(MediaFormat.KEY_MIME) : null;
                if (mime != null && mime.startsWith("audio/")) return true;
            }
            return false;
        } finally {
            try { extractor.release(); } catch (Exception ignored) {}
        }
    }

    private boolean hasAudioTrack(Uri uri) throws Exception {
        MediaExtractor extractor = new MediaExtractor();
        try {
            extractor.setDataSource(getContext(), uri, null);
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                MediaFormat format = extractor.getTrackFormat(i);
                String mime = format.containsKey(MediaFormat.KEY_MIME)
                    ? format.getString(MediaFormat.KEY_MIME) : null;
                if (mime != null && mime.startsWith("audio/")) return true;
            }
            return false;
        } finally {
            try { extractor.release(); } catch (Exception ignored) {}
        }
    }

    private String displayName(Uri uri) {
        try (Cursor cursor = getContext().getContentResolver().query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (index >= 0) return cursor.getString(index);
            }
        } catch (Exception ignored) {}
        return "Selected video";
    }

    private static long parseLong(String value) {
        try { return Long.parseLong(value); } catch (Exception ignored) { return 0L; }
    }
}
