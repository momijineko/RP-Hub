package com.momijineko.rphub.filesaver;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(
    name = "RPHubFileSaver",
    permissions = {
        @Permission(
            alias = RPHubFileSaverPlugin.STORAGE_ALIAS,
            strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }
        )
    }
)
public class RPHubFileSaverPlugin extends Plugin {
    static final String STORAGE_ALIAS = "storage";
    static final String EXPORT_SUBDIR = "RoleplayHub";
    private static final int MAX_FILENAME_LENGTH = 180;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    @Override
    protected void handleOnDestroy() {
        executor.shutdown();
    }

    @PluginMethod
    public void saveFile(PluginCall call) {
        String rawFilename = call.getString("filename", "download");
        String base64 = call.getString("base64");
        if (base64 == null || base64.isEmpty()) {
            call.reject("Missing file content");
            return;
        }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            if (getPermissionState(STORAGE_ALIAS) != PermissionState.GRANTED) {
                requestPermissionForAlias(STORAGE_ALIAS, call, "storagePermissionCallback");
                return;
            }
        }

        String mimeType = sanitizeMimeType(call.getString("mimeType"));
        String filename = sanitizeFilename(rawFilename);
        writeFileAsync(call, filename, mimeType, base64);
    }

    @PermissionCallback
    private void storagePermissionCallback(PluginCall call) {
        if (getPermissionState(STORAGE_ALIAS) != PermissionState.GRANTED) {
            call.reject("Storage permission denied");
            return;
        }
        String rawFilename = call.getString("filename", "download");
        String base64 = call.getString("base64");
        if (base64 == null || base64.isEmpty()) {
            call.reject("Missing file content");
            return;
        }
        String mimeType = sanitizeMimeType(call.getString("mimeType"));
        String filename = sanitizeFilename(rawFilename);
        writeFileAsync(call, filename, mimeType, base64);
    }

    private void writeFileAsync(PluginCall call, String filename, String mimeType, String base64) {
        final Context appContext = getContext().getApplicationContext();
        executor.execute(() -> {
            byte[] bytes;
            try {
                bytes = Base64.decode(base64, Base64.DEFAULT);
            } catch (IllegalArgumentException error) {
                postReject(call, "Invalid base64 file content");
                return;
            }

            try {
                JSObject result = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? saveWithMediaStore(appContext, filename, mimeType, bytes)
                    : saveToLegacyDownloads(appContext, filename, mimeType, bytes);
                postResolve(call, result);
            } catch (Exception error) {
                String message = error.getMessage();
                postReject(call, message != null && !message.isEmpty() ? message : "Failed to save file");
            }
        });
    }

    private JSObject saveWithMediaStore(Context context, String filename, String mimeType, byte[] bytes)
        throws IOException {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            throw new IllegalStateException("MediaStore Downloads requires Android 10+");
        }
        ContentResolver resolver = context.getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + EXPORT_SUBDIR);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);

        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (uri == null) {
            throw new IOException("Unable to create file in Downloads");
        }

        boolean completed = false;
        try {
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) {
                    throw new IOException("Unable to open output stream for Downloads");
                }
                out.write(bytes);
                out.flush();
            }

            ContentValues publish = new ContentValues();
            publish.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(uri, publish, null, null);
            completed = true;

            String savedName = queryDisplayName(resolver, uri, filename);
            JSObject result = new JSObject();
            result.put("saved", true);
            result.put("uri", uri.toString());
            result.put("fileName", savedName);
            result.put("displayPath", "Download/" + EXPORT_SUBDIR + "/" + savedName);
            return result;
        } finally {
            if (!completed) {
                try {
                    resolver.delete(uri, null, null);
                } catch (Exception ignored) {
                    // Best-effort cleanup of the pending entry.
                }
            }
        }
    }

    private JSObject saveToLegacyDownloads(Context context, String filename, String mimeType, byte[] bytes)
        throws IOException {
        File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        File targetDir = new File(downloadsDir, EXPORT_SUBDIR);
        if (!targetDir.exists() && !targetDir.mkdirs()) {
            throw new IOException("Unable to create Download/" + EXPORT_SUBDIR);
        }

        File targetFile = resolveUniqueFile(targetDir, filename);
        try (FileOutputStream out = new FileOutputStream(targetFile)) {
            out.write(bytes);
            out.flush();
        }

        MediaScannerConnection.scanFile(
            context,
            new String[] { targetFile.getAbsolutePath() },
            new String[] { mimeType },
            null
        );

        JSObject result = new JSObject();
        result.put("saved", true);
        result.put("uri", Uri.fromFile(targetFile).toString());
        result.put("fileName", targetFile.getName());
        result.put("displayPath", "Download/" + EXPORT_SUBDIR + "/" + targetFile.getName());
        return result;
    }

    private static String queryDisplayName(ContentResolver resolver, Uri uri, String fallback) {
        try (Cursor cursor = resolver.query(uri, new String[] { MediaStore.MediaColumns.DISPLAY_NAME }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                String value = cursor.getString(0);
                if (value != null && !value.trim().isEmpty()) {
                    return value;
                }
            }
        } catch (Exception ignored) {
            // Fall back to the requested filename.
        }
        return fallback;
    }

    private static File resolveUniqueFile(File dir, String filename) {
        File candidate = new File(dir, filename);
        if (!candidate.exists()) return candidate;

        int dot = filename.lastIndexOf('.');
        String stem = dot > 0 ? filename.substring(0, dot) : filename;
        String ext = dot > 0 ? filename.substring(dot) : "";
        for (int index = 1; index < 1000; index++) {
            File next = new File(dir, stem + " (" + index + ")" + ext);
            if (!next.exists()) return next;
        }
        return new File(dir, stem + "_" + System.currentTimeMillis() + ext);
    }

    static String sanitizeMimeType(String mimeType) {
        if (mimeType == null) return "application/octet-stream";
        String cleaned = mimeType.trim();
        int semi = cleaned.indexOf(';');
        if (semi >= 0) cleaned = cleaned.substring(0, semi).trim();
        if (cleaned.isEmpty() || cleaned.indexOf('/') < 1) {
            return "application/octet-stream";
        }
        return cleaned;
    }

    static String sanitizeFilename(String raw) {
        String name = raw == null ? "" : raw.trim();
        name = name.replace('\\', '_').replace('/', '_');
        StringBuilder builder = new StringBuilder(name.length());
        for (int i = 0; i < name.length(); i++) {
            char ch = name.charAt(i);
            if (ch < 32 || ch == 127 || ch == ':' || ch == '*' || ch == '?' || ch == '"' || ch == '<' || ch == '>' || ch == '|') {
                builder.append('_');
            } else {
                builder.append(ch);
            }
        }
        name = builder.toString().trim();
        while (name.startsWith(".")) {
            name = name.substring(1).trim();
        }
        if (name.isEmpty()) {
            return "download";
        }
        if (name.length() > MAX_FILENAME_LENGTH) {
            int dot = name.lastIndexOf('.');
            if (dot > 0 && name.length() - dot <= 16) {
                String ext = name.substring(dot);
                name = name.substring(0, MAX_FILENAME_LENGTH - ext.length()) + ext;
            } else {
                name = name.substring(0, MAX_FILENAME_LENGTH);
            }
        }
        return name;
    }

    private void postResolve(PluginCall call, JSObject result) {
        mainHandler.post(() -> call.resolve(result));
    }

    private void postReject(PluginCall call, String message) {
        mainHandler.post(() -> call.reject(message));
    }
}
