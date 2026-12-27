package com.friday.aieditor;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Rect;
import android.media.MediaMetadataRetriever;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.OpenableColumns;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import com.arthenica.ffmpegkit.FFmpegKit;
import com.arthenica.ffmpegkit.ReturnCode;

import com.google.android.gms.tasks.Tasks;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.face.Face;
import com.google.mlkit.vision.face.FaceDetection;
import com.google.mlkit.vision.face.FaceDetector;
import com.google.mlkit.vision.face.FaceDetectorOptions;

import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.PlayerView;
import android.app.Dialog;
import android.view.ViewGroup;
import androidx.media3.common.audio.ChannelMixingAudioProcessor;
import androidx.media3.common.audio.ChannelMixingMatrix;
import androidx.media3.effect.Presentation;
import androidx.media3.effect.Crop;
import androidx.media3.effect.RgbAdjustment;
import androidx.media3.effect.Contrast;
import androidx.media3.common.Effect;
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
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "FridayNativeEditor")
public class FridayNativeEditorPlugin extends Plugin {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private MediaMetadataRetriever analysisRetriever;
    private String analysisUri;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private Runnable exportProgressPoller;

    @Override
    public void load() {
        super.load();
        cleanupOldFridayCacheFiles();
    }

    // Converted inputs and intermediate exports are kept while the current
    // editing session may still need them. Remove only stale Friday-owned
    // cache files on the next app launch, never user-selected originals.
    private void cleanupOldFridayCacheFiles() {
        File cache = getContext().getCacheDir();
        File[] files = cache.listFiles();
        if (files == null) return;
        long cutoff = System.currentTimeMillis() - 24L * 60L * 60L * 1000L;
        for (File file : files) {
            String name = file.getName();
            if ((name.startsWith("friday-convert-input-") ||
                 name.startsWith("friday-converted-") ||
                 name.startsWith("friday-native-")) &&
                file.lastModified() < cutoff) {
                try { file.delete(); } catch (Exception ignored) {}
            }
        }
    }

    @PluginMethod
    public void shareVideo(PluginCall call) {
        String uriText = call.getString("uri");
        if (uriText == null || uriText.trim().isEmpty()) {
            call.reject("No saved video was provided.");
            return;
        }
        try {
            Uri videoUri = Uri.parse(uriText);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("video/mp4");
            send.putExtra(Intent.EXTRA_STREAM, videoUri);
            send.setClipData(android.content.ClipData.newUri(
                getContext().getContentResolver(), "Friday edited video", videoUri));
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(Intent.createChooser(send, "Save or share Friday video"));
            call.resolve();
        } catch (Exception error) {
            call.reject("Could not open Android share menu: " + error.getMessage(), error);
        }
    }

    @PluginMethod
    public void playNativeVideo(PluginCall call) {
        String uriText = call.getString("uri");
        if (uriText == null || uriText.trim().isEmpty()) {
            call.reject("Select a video before opening the Android player.");
            return;
        }
        Uri videoUri = Uri.parse(uriText);
        getActivity().runOnUiThread(() -> {
            final ExoPlayer player;
            final Dialog dialog;
            final boolean[] settled = new boolean[] { false };
            try {
                player = new ExoPlayer.Builder(getContext()).build();
                PlayerView playerView = new PlayerView(getContext());
                playerView.setUseController(true);
                playerView.setPlayer(player);
                dialog = new Dialog(getActivity());
                dialog.setTitle("Friday video preview");
                dialog.setContentView(playerView);
                dialog.setOnDismissListener(ignored -> {
                    playerView.setPlayer(null);
                    if (!settled[0]) {
                        settled[0] = true;
                        call.reject("Video preview was closed before Android finished decoding the first frame.");
                    }
                    player.release();
                });
                player.addListener(new Player.Listener() {
                    @Override
                    public void onPlaybackStateChanged(int playbackState) {
                        if (playbackState == Player.STATE_READY && !settled[0]) {
                            settled[0] = true;
                            call.resolve();
                        }
                    }

                    @Override
                    public void onPlayerError(androidx.media3.common.PlaybackException error) {
                        if (!settled[0]) {
                            settled[0] = true;
                            String detail = androidx.media3.common.PlaybackException.getErrorCodeName(error.errorCode) + ": " + error.getMessage();
                            call.reject("Android could not decode this video: " + detail, error);
                        }
                        if (dialog.isShowing()) dialog.dismiss();
                    }
                });
                dialog.show();
                android.view.Window window = dialog.getWindow();
                if (window != null) {
                    window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT,
                        (int) (getContext().getResources().getDisplayMetrics().heightPixels * 0.72f));
                }
                player.setMediaItem(MediaItem.fromUri(videoUri));
                player.prepare();
                player.play();
            } catch (Exception error) {
                if (!settled[0]) {
                    settled[0] = true;
                    call.reject("Android native video player could not open this file: " + error.getMessage(), error);
                }
            }
        });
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
        // Some Downloads providers label video files as application/octet-stream.
        // Verify the selected document has a video track before accepting it.
        intent.setType("*/*");
        // Do not filter by MIME here: download apps and browser folders often
        // label MKV/MP4 files as application/octet-stream or unknown. Show all
        // documents, then accept only files that MediaExtractor proves contain
        // a video track in videoPicked().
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
                long duration = 0L;
                int width = 0;
                int height = 0;
                try {
                    retriever.setDataSource(getContext(), uri);
                    duration = parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
                    width = (int) parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
                    height = (int) parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
                } catch (Exception metadataError) {
                    // Try the platform demuxer when retriever metadata is unavailable.
                } finally {
                    try { retriever.release(); } catch (Exception ignored) {}
                }
                String videoMime = "";
                String audioMime = "";
                int trackCount = 0;
                MediaExtractor extractor = new MediaExtractor();
                try {
                    extractor.setDataSource(getContext(), uri, null);
                    trackCount = extractor.getTrackCount();
                    for (int i = 0; i < trackCount; i++) {
                        MediaFormat format = extractor.getTrackFormat(i);
                        String mime = format.containsKey(MediaFormat.KEY_MIME) ? format.getString(MediaFormat.KEY_MIME) : null;
                        if (mime == null) continue;
                        if (mime.startsWith("video/") && videoMime.isEmpty()) {
                            videoMime = mime;
                            if (format.containsKey(MediaFormat.KEY_DURATION) && duration <= 0) duration = format.getLong(MediaFormat.KEY_DURATION) / 1000L;
                            if (format.containsKey(MediaFormat.KEY_WIDTH) && width <= 0) width = format.getInteger(MediaFormat.KEY_WIDTH);
                            if (format.containsKey(MediaFormat.KEY_HEIGHT) && height <= 0) height = format.getInteger(MediaFormat.KEY_HEIGHT);
                        } else if (mime.startsWith("audio/") && audioMime.isEmpty()) {
                            audioMime = mime;
                        }
                    }
                } catch (Exception extractorError) {
                    // Keep metadata retriever values; the detailed probe result explains missing codec data.
                } finally {
                    try { extractor.release(); } catch (Exception ignored) {}
                }
                if (videoMime.isEmpty()) {
                    call.reject("The selected file does not contain a readable video track. Choose a video from Downloads or VidMate.");
                    return;
                }
                JSObject out = new JSObject();
                out.put("uri", uri.toString());
                out.put("durationMs", duration);
                out.put("width", width);
                out.put("height", height);
                out.put("name", displayName(uri));
                out.put("metadataReadable", duration > 0 && width > 0 && height > 0);
                out.put("videoMime", videoMime);
                out.put("audioMime", audioMime);
                out.put("trackCount", trackCount);
                out.put("codecProbeAvailable", !videoMime.isEmpty());
                call.resolve(out);
            } catch (Exception error) {
                call.reject("Could not access the selected video file: " + error.getMessage(), error);
            } finally {
                try { retriever.release(); } catch (Exception ignored) {}
            }
        });
    }

    @PluginMethod
    public void convertVideo(PluginCall call) {
        String uriText = call.getString("uri");
        if (uriText == null || uriText.trim().isEmpty()) {
            call.reject("A source video URI is required for conversion.");
            return;
        }
        worker.execute(() -> {
            File input = new File(getContext().getCacheDir(), "friday-convert-input-" + System.currentTimeMillis());
            File output = new File(getContext().getCacheDir(), "friday-converted-" + System.currentTimeMillis() + ".mp4");
            try {
                Uri source = Uri.parse(uriText);
                try (java.io.InputStream in = getContext().getContentResolver().openInputStream(source);
                     java.io.FileOutputStream out = new java.io.FileOutputStream(input)) {
                    if (in == null) throw new IllegalStateException("Android could not open the selected video. Re-select it from Files or Gallery.");
                    byte[] buffer = new byte[1024 * 1024];
                    int count;
                    while ((count = in.read(buffer)) != -1) out.write(buffer, 0, count);
                    out.flush();
                }
                if (input.length() < 1024) throw new IllegalStateException("The selected video file is empty or unreadable.");
                runFridayTranscode(input, output, call, false);
            } catch (Exception error) {
                input.delete();
                output.delete();
                call.reject("Could not prepare the selected video for conversion: " + error.getMessage(), error);
            }
        });
    }

    private void runFridayTranscode(File input, File output, PluginCall call, boolean useMediaCodec) {
        String encoder = useMediaCodec ? "h264_mediacodec" : "libopenh264";
        String[] arguments = new String[] {
            "-y",
            // Give FFmpeg more room to inspect unusual containers and streams
            // commonly produced by screen recorders, cameras and downloaders.
            "-probesize", "100M", "-analyzeduration", "100M",
            "-fflags", "+genpts", "-i", input.getAbsolutePath(),
            // Keep the primary video and first audio track when present.
            // Ignore subtitle/data tracks that are not needed for Friday edits.
            "-map", "0:v:0", "-map", "0:a:0?",
            "-sn", "-dn",
            "-c:v", encoder, "-b:v", "2M", "-maxrate", "3M", "-bufsize", "4M",
            "-vf", "scale=1280:1280:force_original_aspect_ratio=decrease:force_divisible_by=2",
            "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", "48000",
            "-avoid_negative_ts", "make_zero", "-movflags", "+faststart",
            output.getAbsolutePath()
        };
        FFmpegKit.executeWithArgumentsAsync(arguments, session -> {
            if (ReturnCode.isSuccess(session.getReturnCode()) && output.exists() && output.length() > 1024) {
                try {
                    MediaMetadataRetriever retriever = new MediaMetadataRetriever();
                    try {
                        retriever.setDataSource(output.getAbsolutePath());
                        long duration = parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
                        int width = (int) parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
                        int height = (int) parseLong(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
                        if (duration <= 0 || width <= 0 || height <= 0) throw new IllegalStateException("Converted MP4 metadata is incomplete.");
                        JSObject result = new JSObject();
                        result.put("uri", Uri.fromFile(output).toString());
                        result.put("durationMs", duration);
                        result.put("width", width);
                        result.put("height", height);
                        result.put("fileName", "Friday-Converted.mp4");
                        result.put("encoder", encoder);
                        call.resolve(result);
                    } finally {
                        retriever.release();
                    }
                } catch (Exception error) {
                    input.delete();
                    output.delete();
                    call.reject("FFmpeg created a file, but Android could not verify the converted MP4: " + error.getMessage(), error);
                }
                input.delete();
                return;
            }
            if (!useMediaCodec) {
                output.delete();
                runFridayTranscode(input, output, call, true);
                return;
            }
            input.delete();
            output.delete();
            call.reject("Friday could not convert this video. Its codec may be damaged or unsupported even by FFmpeg, or the phone may not have an available H.264 encoder. Try exporting the source as MP4 (H.264) in another app.");
        });
    }

    private Bitmap getScaledAnalysisFrame(MediaMetadataRetriever retriever, double timeSeconds) {
        long timeUs = (long) (timeSeconds * 1_000_000L);
        if (Build.VERSION.SDK_INT >= 27) {
            try {
                int width = Integer.parseInt(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
                int height = Integer.parseInt(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
                if (width > 0 && height > 0) {
                    int targetWidth = width >= height ? 320 : Math.max(1, Math.round(320f * width / height));
                    int targetHeight = height >= width ? 320 : Math.max(1, Math.round(320f * height / width));
                    return retriever.getScaledFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST, targetWidth, targetHeight);
                }
            } catch (Exception ignored) {
                // Fall back when scaled extraction is unsupported by the codec.
            }
        }
        return retriever.getFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST);
    }

    @PluginMethod
    public void extractFrames(PluginCall call) {
        String uriText = call.getString("uri");
        JSArray requestedTimes = call.getArray("times");
        if (uriText == null || requestedTimes == null || requestedTimes.length() == 0) {
            call.reject("A video URI and frame times are required.");
            return;
        }
        if (requestedTimes.length() > 4) {
            call.reject("A maximum of 4 frames can be extracted in one batch.");
            return;
        }
        worker.execute(() -> {
            try {
                // Reuse the retriever across consecutive 4-frame batches. Reopening
                // a 20–30 minute source for every batch adds avoidable seek/setup time.
                MediaMetadataRetriever retriever = getAnalysisRetriever(uriText);
                JSArray frames = new JSArray();
                for (int index = 0; index < requestedTimes.length(); index++) {
                    Bitmap frame = null;
                    Bitmap scaled = null;
                    try {
                        double timeSeconds = requestedTimes.getDouble(index);
                        if (Double.isNaN(timeSeconds) || Double.isInfinite(timeSeconds) || timeSeconds < 0) {
                            throw new IllegalArgumentException("Invalid frame time at index " + index);
                        }
                        frame = getScaledAnalysisFrame(retriever, timeSeconds);
                        if (frame == null) {
                            throw new IllegalStateException("Android could not decode a frame at " + timeSeconds + " seconds.");
                        }
                        int targetWidth = Math.min(320, frame.getWidth());
                        int targetHeight = Math.max(1,
                            Math.round(frame.getHeight() * (targetWidth / (float) frame.getWidth())));
                        scaled = Bitmap.createScaledBitmap(frame, targetWidth, targetHeight, true);
                        java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
                        scaled.compress(Bitmap.CompressFormat.JPEG, 76, bytes);
                        JSObject item = new JSObject();
                        item.put("time", timeSeconds);
                        item.put("base64", android.util.Base64.encodeToString(
                            bytes.toByteArray(), android.util.Base64.NO_WRAP));
                        frames.put(item);
                    } finally {
                        if (scaled != null && scaled != frame && !scaled.isRecycled()) scaled.recycle();
                        if (frame != null && !frame.isRecycled()) frame.recycle();
                    }
                }
                if (frames.length() == 0) {
                    call.reject("Android could not decode any frames from this video.");
                    return;
                }
                JSObject out = new JSObject();
                out.put("frames", frames);
                call.resolve(out);
            } catch (Exception error) {
                releaseAnalysisRetriever();
                call.reject("Native batch frame extraction failed: " + error.getMessage(), error);
            }
        });
    }

    @PluginMethod
    public void releaseAnalysisFrames(PluginCall call) {
        worker.execute(() -> {
            releaseAnalysisRetriever();
            call.resolve();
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
            try {
                MediaMetadataRetriever retriever = getAnalysisRetriever(uriText);
                frame = getScaledAnalysisFrame(retriever, timeSeconds);
                if (frame == null) throw new IllegalStateException("Android could not decode a frame at " + timeSeconds + " seconds.");
                int maxWidth = 320;
                int targetWidth = Math.min(maxWidth, frame.getWidth());
                int targetHeight = Math.max(1, Math.round(frame.getHeight() * (targetWidth / (float) frame.getWidth())));
                Bitmap scaled = Bitmap.createScaledBitmap(frame, targetWidth, targetHeight, true);
                java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
                scaled.compress(Bitmap.CompressFormat.JPEG, 82, bytes);
                if (scaled != frame) scaled.recycle();
                JSObject out = new JSObject();
                out.put("base64", android.util.Base64.encodeToString(bytes.toByteArray(), android.util.Base64.NO_WRAP));
                call.resolve(out);
            } catch (Exception error) {
                call.reject("Native frame extraction failed: " + error.getMessage(), error);
            } finally {
                if (frame != null && !frame.isRecycled()) frame.recycle();
            }
        });
    }

    // Decode a bounded frame for face detection instead of loading a full
    // 4K/8K source frame into memory. Crop coordinates are normalized, so the
    // smaller analysis bitmap preserves the same framing proportions.
    private Bitmap getFaceAnalysisFrame(MediaMetadataRetriever retriever, long timeUs) {
        if (Build.VERSION.SDK_INT >= 27) {
            try {
                int width = (int) parseLong(
                    retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
                int height = (int) parseLong(
                    retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
                if (width > 0 && height > 0) {
                    int targetWidth = width >= height ? 640 : Math.max(1, Math.round(640f * width / height));
                    int targetHeight = height >= width ? 640 : Math.max(1, Math.round(640f * height / width));
                    return retriever.getScaledFrameAtTime(
                        timeUs, MediaMetadataRetriever.OPTION_CLOSEST, targetWidth, targetHeight);
                }
            } catch (Exception ignored) {
                // Fall back to a normal frame on codecs without scaled retrieval.
            }
        }
        Bitmap frame = retriever.getFrameAtTime(timeUs, MediaMetadataRetriever.OPTION_CLOSEST);
        if (frame == null) return null;
        int maxSide = 640;
        int maxDimension = Math.max(frame.getWidth(), frame.getHeight());
        if (maxDimension <= maxSide) return frame;
        float scale = maxSide / (float) maxDimension;
        Bitmap scaled = Bitmap.createScaledBitmap(frame,
            Math.max(1, Math.round(frame.getWidth() * scale)),
            Math.max(1, Math.round(frame.getHeight() * scale)), true);
        if (scaled != frame) frame.recycle();
        return scaled;
    }

    // Sample several low-resolution frames across the clip and average the
    // normalized face positions. This is more robust than trusting one midpoint
    // frame, while keeping the crop stable for the whole clip.
    private Crop createFaceCenteredCrop(
        MediaMetadataRetriever retriever, long startUs, long durationUs, String aspect) {
        FaceDetector detector = null;
        List<Bitmap> frames = new ArrayList<>();
        try {
            FaceDetectorOptions options = new FaceDetectorOptions.Builder()
                .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_FAST)
                .setLandmarkMode(FaceDetectorOptions.LANDMARK_MODE_NONE)
                .setClassificationMode(FaceDetectorOptions.CLASSIFICATION_MODE_NONE)
                .setMinFaceSize(0.08f)
                .build();
            detector = FaceDetection.getClient(options);
            float centerX = 0f;
            float centerY = 0f;
            int observations = 0;
            long[] offsets = new long[] {
                durationUs / 5L, durationUs / 2L, (durationUs * 4L) / 5L
            };
            float sourceRatio = 0f;
            int frameWidth = 0;
            int frameHeight = 0;
            for (long offset : offsets) {
                Bitmap frame = getFaceAnalysisFrame(retriever, startUs + offset);
                if (frame == null || frame.getWidth() <= 0 || frame.getHeight() <= 0) {
                    if (frame != null && !frame.isRecycled()) frame.recycle();
                    continue;
                }
                frames.add(frame);
                if (frameWidth == 0) {
                    frameWidth = frame.getWidth();
                    frameHeight = frame.getHeight();
                    sourceRatio = frameWidth / (float) frameHeight;
                }
                List<Face> faces = Tasks.await(
                    detector.process(InputImage.fromBitmap(frame, 0)),
                    5, java.util.concurrent.TimeUnit.SECONDS);
                if (faces == null || faces.isEmpty()) continue;
                List<Face> ordered = new ArrayList<>(faces);
                Collections.sort(ordered, (left, right) ->
                    Integer.compare(
                        right.getBoundingBox().width() * right.getBoundingBox().height(),
                        left.getBoundingBox().width() * left.getBoundingBox().height()));
                int count = Math.min(2, ordered.size());
                float frameCenterX = 0f;
                float frameCenterY = 0f;
                for (int i = 0; i < count; i++) {
                    Rect bounds = ordered.get(i).getBoundingBox();
                    frameCenterX += bounds.centerX() / (float) frame.getWidth() / count;
                    frameCenterY += bounds.centerY() / (float) frame.getHeight() / count;
                }
                centerX += frameCenterX;
                centerY += frameCenterY;
                observations++;
            }
            if (observations == 0 || frameWidth <= 0 || frameHeight <= 0) return null;
            centerX /= observations;
            centerY /= observations;
            float targetRatio = "9:16".equals(aspect) ? 9f / 16f : 16f / 9f;
            if (Math.abs(sourceRatio - targetRatio) < 0.08f) return null;
            if (sourceRatio > targetRatio) {
                float halfWidthNdc = Math.max(0.12f, Math.min(1f, targetRatio / sourceRatio));
                float centerNdc = centerX * 2f - 1f;
                float left = Math.max(-1f, Math.min(1f - halfWidthNdc * 2f, centerNdc - halfWidthNdc));
                return new Crop(left, left + halfWidthNdc * 2f, -1f, 1f);
            }
            float halfHeightNdc = Math.max(0.12f, Math.min(1f, sourceRatio / targetRatio));
            float centerNdc = centerY * 2f - 1f;
            float bottom = Math.max(-1f, Math.min(1f - halfHeightNdc * 2f, centerNdc - halfHeightNdc));
            return new Crop(-1f, 1f, bottom, bottom + halfHeightNdc * 2f);
        } catch (Exception error) {
            return null;
        } finally {
            if (detector != null) detector.close();
            for (Bitmap frame : frames) {
                if (frame != null && !frame.isRecycled()) frame.recycle();
            }
        }
    }

    @PluginMethod
    public void exportMontage(PluginCall call) {
        String uriText = call.getString("uri");
        JSArray clipArray = call.getArray("clips");
        int height = call.getInt("height", 720);
        String aspect = call.getString("aspect", "16:9");
        String musicUriText = call.getString("musicUri");
        String style = call.getString("style", "romantic");
        if (uriText == null || clipArray == null || clipArray.length() == 0) {
            call.reject("A source video and at least one selected clip are required.");
            return;
        }
        if (height != 480 && height != 720) height = 720;
        final int outputHeight = height;
        final float ratio = "9:16".equals(aspect) ? 9f / 16f : 16f / 9f;
        final Uri source = Uri.parse(uriText);
        try {
            if (clipArray.length() > 300) {
                throw new IllegalArgumentException("The montage contains too many clips. Please analyze the video again.");
            }
            MediaMetadataRetriever sourceMetadata = new MediaMetadataRetriever();
            long sourceDurationMs;
            boolean sourceHasAudio;
            try {
                sourceMetadata.setDataSource(getContext(), source);
                sourceDurationMs = parseLong(sourceMetadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
                sourceHasAudio = "yes".equalsIgnoreCase(
                    sourceMetadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO));
            } finally {
                sourceMetadata.release();
            }
            if (sourceDurationMs <= 0) {
                throw new IllegalArgumentException("Friday could not read the source video's duration. Select the video again.");
            }
            List<EditedMediaItem> items = new ArrayList<>();
            long totalMontageDurationMs = 0;
            MediaMetadataRetriever faceRetriever = new MediaMetadataRetriever();
            try { faceRetriever.setDataSource(getContext(), source); }
            catch (Exception ignored) { try { faceRetriever.release(); } catch (Exception ignoredAgain) {} faceRetriever = null; }
            for (int i = 0; i < clipArray.length(); i++) {
                org.json.JSONObject clip = clipArray.getJSONObject(i);
                double startSeconds = clip.getDouble("start");
                double durationSeconds = clip.getDouble("duration");
                if (Double.isNaN(startSeconds) || Double.isInfinite(startSeconds) ||
                    Double.isNaN(durationSeconds) || Double.isInfinite(durationSeconds) ||
                    startSeconds < 0 || durationSeconds < 1) {
                    throw new IllegalArgumentException("Clip " + (i + 1) + " has invalid start or duration values.");
                }
                long startMs = Math.round(startSeconds * 1000.0);
                long durationMs = Math.round(durationSeconds * 1000.0);
                if (startMs >= sourceDurationMs || durationMs > sourceDurationMs - startMs) {
                    throw new IllegalArgumentException("Clip " + (i + 1) + " extends beyond the source video. Please analyze the video again.");
                }
                totalMontageDurationMs += durationMs;
                if (totalMontageDurationMs > 180_000L) {
                    throw new IllegalArgumentException("The selected clips exceed Friday's 3-minute output limit. Reduce the output duration and analyze again.");
                }
                MediaItem media = new MediaItem.Builder()
                    .setUri(source)
                    .setClippingConfiguration(new MediaItem.ClippingConfiguration.Builder()
                        .setStartPositionMs(startMs)
                        .setEndPositionMs(startMs + durationMs)
                        .build())
                    .build();
                int outputWidth = outputHeight == 480 ? 854 : 1280;
                int outputFrameHeight = outputHeight;
                if ("9:16".equals(aspect)) {
                    outputWidth = outputHeight;
                    outputFrameHeight = outputHeight == 480 ? 854 : 1280;
                }
                Presentation presentation = Presentation.createForWidthAndHeight(
                    outputWidth, outputFrameHeight, Presentation.LAYOUT_SCALE_TO_FIT_WITH_CROP);
                List<Effect> videoEffects = new ArrayList<>();
                Crop faceCrop = faceRetriever == null ? null :
                    createFaceCenteredCrop(faceRetriever, startMs * 1000L, durationMs * 1000L, aspect);
                if (faceCrop != null) videoEffects.add(faceCrop);
                videoEffects.add(presentation);
                switch (style) {
                    case "sad":
                        videoEffects.add(new RgbAdjustment.Builder()
                            .setRedScale(0.94f).setGreenScale(1.0f).setBlueScale(1.10f).build());
                        videoEffects.add(new Contrast(-0.04f));
                        break;
                    case "fight":
                        videoEffects.add(new RgbAdjustment.Builder()
                            .setRedScale(1.08f).setGreenScale(1.02f).setBlueScale(0.98f).build());
                        videoEffects.add(new Contrast(0.20f));
                        break;
                    case "comedy":
                        videoEffects.add(new RgbAdjustment.Builder()
                            .setRedScale(1.06f).setGreenScale(1.04f).setBlueScale(0.98f).build());
                        videoEffects.add(new Contrast(0.08f));
                        break;
                    case "romantic":
                    default:
                        videoEffects.add(new RgbAdjustment.Builder()
                            .setRedScale(1.04f).setGreenScale(1.0f).setBlueScale(1.06f).build());
                        break;
                }
                items.add(new EditedMediaItem.Builder(media)
                    .setEffects(new Effects(Collections.emptyList(), videoEffects))
                    .build());
            }
            if (faceRetriever != null) {
                try { faceRetriever.release(); } catch (Exception ignored) {}
            }
            EditedMediaItemSequence videoSequence = new EditedMediaItemSequence.Builder(items).build();
            Composition composition;
            if (musicUriText != null && !musicUriText.isEmpty()) {
                MediaItem musicMedia = new MediaItem.Builder().setUri(Uri.parse(musicUriText)).build();
                // Keep the source video's audio at its original level. Lower
                // only the optional music track so dialogue and effects remain
                // audible in the final mix. Media3 1.5.1 supports 1–8 channel
                // PCM mixing matrices.
                ChannelMixingAudioProcessor musicVolume = new ChannelMixingAudioProcessor();
                for (int channelCount = 1; channelCount <= 8; channelCount++) {
                    float[] coefficients = new float[channelCount * channelCount];
                    for (int channel = 0; channel < channelCount; channel++) {
                        coefficients[channel * channelCount + channel] = 0.18f;
                    }
                    musicVolume.putChannelMixingMatrix(
                        new ChannelMixingMatrix(channelCount, channelCount, coefficients));
                }
                List<androidx.media3.common.audio.AudioProcessor> musicProcessors =
                    Collections.singletonList(musicVolume);
                EditedMediaItem musicItem = new EditedMediaItem.Builder(musicMedia)
                    .setRemoveVideo(true)
                    .setEffects(new Effects(musicProcessors, Collections.emptyList()))
                    .build();
                EditedMediaItemSequence musicSequence = new EditedMediaItemSequence.Builder(
                    Collections.singletonList(musicItem))
                    .setIsLooping(true)
                    .build();
                composition = new Composition.Builder(videoSequence, musicSequence).build();
            } else {
                composition = new Composition.Builder(videoSequence).build();
            }
            final long expectedDurationMs = totalMontageDurationMs;
            final boolean expectAudio = sourceHasAudio || (musicUriText != null && !musicUriText.isEmpty());
            final int expectedWidth = "9:16".equals(aspect)
                ? outputHeight
                : (outputHeight == 480 ? 854 : 1280);
            final int expectedHeight = "9:16".equals(aspect)
                ? (outputHeight == 480 ? 854 : 1280)
                : outputHeight;
            File output = new File(getContext().getCacheDir(), "friday-native-" + System.currentTimeMillis() + ".mp4");
            Transformer transformer = new Transformer.Builder(getContext()).build();
            ProgressHolder progressHolder = new ProgressHolder();
            exportProgressPoller = new Runnable() {
                @Override
                public void run() {
                    int progressState = transformer.getProgress(progressHolder);
                    if (progressState == Transformer.PROGRESS_STATE_AVAILABLE) {
                        JSObject progress = new JSObject();
                        progress.put("percent", progressHolder.progress);
                        notifyListeners("exportProgress", progress);
                    }
                    mainHandler.postDelayed(this, 500);
                }
            };
            mainHandler.post(exportProgressPoller);
            transformer.addListener(new Transformer.Listener() {
                @Override
                public void onCompleted(Composition ignored, ExportResult exportResult) {
                    if (exportProgressPoller != null) mainHandler.removeCallbacks(exportProgressPoller);
                    try {
                        verifyNativeExport(
                            output, expectedDurationMs, expectedWidth, expectedHeight, expectAudio);
                    } catch (Exception verificationError) {
                        output.delete();
                        call.reject("Friday stopped an incomplete export before saving it: " +
                            verificationError.getMessage(), verificationError);
                        return;
                    }
                    JSObject finished = new JSObject();
                    finished.put("percent", 100);
                    notifyListeners("exportProgress", finished);
                    worker.execute(() -> {
                        try {
                            Uri saved = saveToMovies(output, outputHeight);
                            JSObject result = new JSObject();
                            result.put("uri", saved.toString());
                            result.put("durationMs", exportResult.durationMs);
                            result.put("fileName", displayName(saved));
                            call.resolve(result);
                        } catch (Exception error) {
                            call.reject("Export finished but saving to Movies failed: " + error.getMessage(), error);
                        } finally {
                            output.delete();
                        }
                    });
                }

                @Override
                public void onError(Composition ignored, ExportResult exportResult, ExportException error) {
                    if (exportProgressPoller != null) mainHandler.removeCallbacks(exportProgressPoller);
                    output.delete();
                    call.reject("Native Android export failed: " + error.getMessage(), error);
                }
            });
            transformer.start(composition, output.getAbsolutePath());
        } catch (Exception error) {
            if (exportProgressPoller != null) mainHandler.removeCallbacks(exportProgressPoller);
            call.reject("Could not start native Android export: " + error.getMessage(), error);
        }
    }

    private void verifyNativeExport(
        File output, long expectedDurationMs, int expectedWidth, int expectedHeight,
        boolean expectAudio) throws Exception {
        if (!output.exists() || output.length() < 1024) {
            throw new IllegalStateException("The rendered MP4 is missing or empty.");
        }
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            retriever.setDataSource(output.getAbsolutePath());
            long actualDurationMs = parseLong(
                retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
            int width = (int) parseLong(
                retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
            int height = (int) parseLong(
                retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
            boolean outputHasAudio = "yes".equalsIgnoreCase(
                retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO));
            if (actualDurationMs <= 0 || width <= 0 || height <= 0) {
                throw new IllegalStateException("Android could not read the final video's duration or dimensions.");
            }
            if (width != expectedWidth || height != expectedHeight) {
                throw new IllegalStateException("The exported video has unexpected dimensions. Expected " +
                    expectedWidth + "x" + expectedHeight + ", got " + width + "x" + height + ".");
            }
            long toleranceMs = Math.max(2500L, Math.round(expectedDurationMs * 0.08));
            if (Math.abs(actualDurationMs - expectedDurationMs) > toleranceMs) {
                throw new IllegalStateException("The exported duration does not match the selected clips. Expected about " +
                    Math.round(expectedDurationMs / 1000.0) + " seconds, got " +
                    Math.round(actualDurationMs / 1000.0) + " seconds.");
            }
            if (expectAudio && !outputHasAudio) {
                throw new IllegalStateException("The source video had audio (or background music was selected), but the final MP4 has no audio track. The original will not be silently replaced.");
            }
        } finally {
            retriever.release();
        }
    }

    // All calls run on the plugin's single worker executor, so this cached
    // retriever is never accessed concurrently.
    private MediaMetadataRetriever getAnalysisRetriever(String uriText) throws Exception {
        if (analysisRetriever == null || !uriText.equals(analysisUri)) {
            releaseAnalysisRetriever();
            MediaMetadataRetriever retriever = new MediaMetadataRetriever();
            try {
                retriever.setDataSource(getContext(), Uri.parse(uriText));
                analysisRetriever = retriever;
                analysisUri = uriText;
            } catch (Exception error) {
                try { retriever.release(); } catch (Exception ignored) {}
                throw error;
            }
        }
        return analysisRetriever;
    }

    private void releaseAnalysisRetriever() {
        if (analysisRetriever != null) {
            try { analysisRetriever.release(); } catch (Exception ignored) {}
            analysisRetriever = null;
            analysisUri = null;
        }
    }

    private Uri saveToMovies(File source, int height) throws Exception {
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
        try (FileInputStream input = new FileInputStream(source);
             OutputStream output = getContext().getContentResolver().openOutputStream(destination)) {
            if (output == null) throw new IllegalStateException("Could not open the Movies output file.");
            byte[] buffer = new byte[1024 * 1024];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            output.flush();
        } catch (Exception error) {
            getContext().getContentResolver().delete(destination, null, null);
            throw error;
        }
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues ready = new ContentValues();
            ready.put(MediaStore.Video.Media.IS_PENDING, 0);
            getContext().getContentResolver().update(destination, ready, null, null);
        }
        return destination;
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
