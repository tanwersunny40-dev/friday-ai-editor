package com.friday.aieditor;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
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

import androidx.media3.common.MediaItem;
import androidx.media3.effect.Presentation;
import androidx.media3.effect.RgbAdjustment;
import androidx.media3.effect.Contrast;
import androidx.media3.common.Effect;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.EditedMediaItem;
import androidx.media3.transformer.EditedMediaItemSequence;
import androidx.media3.transformer.Effects;
import androidx.media3.transformer.ExportException;
import androidx.media3.transformer.ExportResult;
import androidx.media3.transformer.Transformer;
import androidx.media3.transformer.ProgressHolder;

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
    private volatile Transformer activeTransformer;
    private volatile File activeOutput;
    // Keep the JS progress UI truthful while the source metadata is validated
    // and the Media3 Transformer is being constructed.
    private volatile boolean exportStarting = false;
    private volatile boolean exportCancelled = false;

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
            try {
                if (analysisRetriever == null || !uriText.equals(analysisUri)) {
                    if (analysisRetriever != null) {
                        try { analysisRetriever.release(); } catch (Exception ignored) {}
                    }
                    analysisRetriever = new MediaMetadataRetriever();
                    analysisRetriever.setDataSource(getContext(), Uri.parse(uriText));
                    analysisUri = uriText;
                }
                frame = analysisRetriever.getFrameAtTime((long) (timeSeconds * 1_000_000L), MediaMetadataRetriever.OPTION_CLOSEST);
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

    @PluginMethod
    public void getExportProgress(PluginCall call) {
        Transformer transformer = activeTransformer;
        if (transformer == null) {
            JSObject result = new JSObject();
            result.put("active", exportStarting);
            result.put("progress", 0);
            result.put("state", exportStarting ? "starting" : "idle");
            call.resolve(result);
            return;
        }
        ProgressHolder holder = new ProgressHolder();
        int state = transformer.getProgress(holder);
        JSObject result = new JSObject();
        result.put("active", true);
        result.put("progress", Math.max(0, Math.min(100, holder.progress)));
        result.put("state", state);
        call.resolve(result);
    }

    @PluginMethod
    public void cancelExport(PluginCall call) {
        Transformer transformer = activeTransformer;
        if (transformer == null) {
            if (exportStarting) {
                exportCancelled = true;
                call.resolve();
                return;
            }
            call.reject("There is no active export to cancel.");
            return;
        }
        transformer.cancel();
        File output = activeOutput;
        if (output != null) output.delete();
        activeTransformer = null;
        activeOutput = null;
        exportStarting = false;
        exportCancelled = true;
        call.resolve();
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
        if (activeTransformer != null || exportStarting) {
            call.reject("Another Android export is already active. Wait for it to finish or cancel it.");
            return;
        }
        exportCancelled = false;
        exportStarting = true;
        if (height != 480 && height != 720) height = 720;
        final int outputHeight = height;
        final float ratio = "9:16".equals(aspect) ? 9f / 16f : 16f / 9f;
        final Uri source = Uri.parse(uriText);
        try {
            // Validate clip ranges against the actual source duration before
            // passing them to Media3. Invalid ranges otherwise fail late in export.
            long sourceDurationMs;
            try (MediaMetadataRetriever metadata = new MediaMetadataRetriever()) {
                metadata.setDataSource(getContext(), source);
                sourceDurationMs = parseLong(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
            }
            if (sourceDurationMs <= 0) throw new IllegalArgumentException("Android could not read the source video duration.");

            List<EditedMediaItem> items = new ArrayList<>();
            if (clipArray.length() > 120) throw new IllegalArgumentException("Too many selected clips. Analyze the video again.");
            for (int i = 0; i < clipArray.length(); i++) {
                org.json.JSONObject clip = clipArray.getJSONObject(i);
                double startSeconds = clip.optDouble("start", -1);
                double durationSeconds = clip.optDouble("duration", -1);
                if (!Double.isFinite(startSeconds) || !Double.isFinite(durationSeconds) ||
                    startSeconds < 0 || durationSeconds < 1.5) {
                    continue;
                }
                long startMs = Math.max(0, Math.round(startSeconds * 1000.0));
                if (startMs >= sourceDurationMs) continue;
                long durationMs = Math.min(Math.round(durationSeconds * 1000.0), sourceDurationMs - startMs);
                if (durationMs < 1000) continue;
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
            if (items.isEmpty()) throw new IllegalArgumentException("No valid clips remain inside the selected video.");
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
            if (exportCancelled) throw new IllegalStateException("Export was cancelled before Media3 could start.");
            Transformer transformer = new Transformer.Builder(getContext()).build();
            activeOutput = output;
            activeTransformer = transformer;
            exportStarting = false;
            transformer.addListener(new Transformer.Listener() {
                @Override
                public void onCompleted(Composition ignored, ExportResult exportResult) {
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
                            activeTransformer = null;
                            activeOutput = null;
                            exportStarting = false;
                        }
                    });
                }

                @Override
                public void onError(Composition ignored, ExportResult exportResult, ExportException error) {
                    output.delete();
                    activeTransformer = null;
                    activeOutput = null;
                    exportStarting = false;
                    call.reject("Native Android export failed: " + error.getMessage(), error);
                }
            });
            transformer.start(composition, output.getAbsolutePath());
        } catch (Exception error) {
            activeTransformer = null;
            activeOutput = null;
            exportStarting = false;
            call.reject("Could not start native Android export: " + error.getMessage(), error);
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
