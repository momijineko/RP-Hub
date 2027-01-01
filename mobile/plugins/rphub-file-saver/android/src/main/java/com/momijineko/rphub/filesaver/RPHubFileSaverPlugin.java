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
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.regex.Pattern;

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
    private static final int MAX_FILENAME_UTF8_BYTES = 200;
    private static final int MAX_EXTENSION_UTF8_BYTES = 24;
    private static final int MAX_CONCURRENT_SESSIONS = 4;
    private static final int MAX_CHUNK_BYTES = 512 * 1024;
    private static final int MAX_CHUNK_BASE64_LENGTH = ((MAX_CHUNK_BYTES + 2) / 3) * 4 + 64;
    private static final Pattern VALID_MIME_PATTERN =
        Pattern.compile("^[A-Za-z0-9!#$&^_.+-]+/[A-Za-z0-9!#$&^_.+-]+$");

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Map<String, SaveSession> sessions = new ConcurrentHashMap<>();
    private final Object permissionLock = new Object();
    private boolean permissionRequestInFlight = false;
    private volatile boolean destroyed = false;

    private static final class SaveSession {
        final String id;
        final String filename;
        final String mimeType;
        final OutputStream outputStream;
        final Uri mediaStoreUri;
        final File legacyFile;
        boolean completed = false;

        SaveSession(
            String id,
            String filename,
            String mimeType,
            OutputStream outputStream,
            Uri mediaStoreUri,
            File legacyFile
        ) {
            this.id = id;
            this.filename = filename;
            this.mimeType = mimeType;
            this.outputStream = outputStream;
            this.mediaStoreUri = mediaStoreUri;
            this.legacyFile = legacyFile;
        }
    }

    @Override
    protected void handleOnDestroy() {
        destroyed = true;
        synchronized (permissionLock) {
            permissionRequestInFlight = false;
        }
        final Context appContext = getContext() != null ? getContext().getApplicationContext() : null;
        final List<SaveSession> pending = new ArrayList<>(sessions.values());
        sessions.clear();
        if (!pending.isEmpty()) {
            try {
                executor.execute(() -> {
                    for (SaveSession session : pending) {
                        abortSessionQuietly(appContext, session);
                    }
                });
            } catch (RejectedExecutionException ignored) {
                for (SaveSession session : pending) {
                    abortSessionQuietly(appContext, session);
                }
            }
        }
        executor.shutdown();
    }

    @PluginMethod
    public void beginSave(PluginCall call) {
        if (destroyed) {
            call.reject("File saver is shutting down");
            return;
        }
        if (sessions.size() >= MAX_CONCURRENT_SESSIONS) {
            call.reject("Too many active exports, please wait and try again");
            return;
        }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            if (getPermissionState(STORAGE_ALIAS) != PermissionState.GRANTED) {
                synchronized (permissionLock) {
                    if (permissionRequestInFlight) {
                        call.reject("A storage permission request is already in progress");
                        return;
                    }
                    permissionRequestInFlight = true;
                }
                requestPermissionForAlias(STORAGE_ALIAS, call, "storagePermissionCallback");
                return;
            }
        }

        startSession(call);
    }

    @PermissionCallback
    private void storagePermissionCallback(PluginCall call) {
        synchronized (permissionLock) {
            permissionRequestInFlight = false;
        }
        if (destroyed) {
            call.reject("File saver is shutting down");
            return;
        }
        if (getPermissionState(STORAGE_ALIAS) != PermissionState.GRANTED) {
            call.reject("Storage permission denied");
            return;
        }
        startSession(call);
    }

    private void startSession(PluginCall call) {
        if (sessions.size() >= MAX_CONCURRENT_SESSIONS) {
            call.reject("Too many active exports, please wait and try again");
            return;
        }
        final String filename = sanitizeFilename(call.getString("filename", "download"));
        final String mimeType = sanitizeMimeType(call.getString("mimeType"));
        final Context appContext = getContext().getApplicationContext();

        runOnExecutor(call, () -> {
            if (destroyed) {
                postReject(call, "File saver is shutting down");
                return;
            }
            if (sessions.size() >= MAX_CONCURRENT_SESSIONS) {
                postReject(call, "Too many active exports, please wait and try again");
                return;
            }
            try {
                SaveSession session = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? openMediaStoreSession(appContext, filename, mimeType)
                    : openLegacySession(filename, mimeType);
                sessions.put(session.id, session);
                JSObject result = new JSObject();
                result.put("sessionId", session.id);
                postResolve(call, result);
            } catch (Exception error) {
                postReject(call, errorMessage(error, "Failed to create export file"));
            }
        });
    }

    @PluginMethod
    public void appendChunk(PluginCall call) {
        if (destroyed) {
            call.reject("File saver is shutting down");
            return;
        }
        final String sessionId = call.getString("sessionId");
        final String base64 = call.getString("base64");
        if (sessionId == null || sessionId.isEmpty()) {
            call.reject("Missing export session");
            return;
        }
        if (base64 == null) {
            call.reject("Missing chunk content");
            return;
        }
        if (base64.length() > MAX_CHUNK_BASE64_LENGTH) {
            call.reject("Export chunk exceeds maximum allowed size");
            return;
        }

        final Context appContext = getContext().getApplicationContext();
        runOnExecutor(call, () -> {
            SaveSession session = sessions.get(sessionId);
            if (session == null) {
                postReject(call, "Export session not found or already closed");
                return;
            }
            byte[] bytes;
            try {
                bytes = base64.isEmpty() ? new byte[0] : Base64.decode(base64, Base64.DEFAULT);
            } catch (IllegalArgumentException error) {
                sessions.remove(sessionId);
                abortSessionQuietly(appContext, session);
                postReject(call, "Invalid base64 chunk content");
                return;
            }
            if (bytes.length > MAX_CHUNK_BYTES) {
                sessions.remove(sessionId);
                abortSessionQuietly(appContext, session);
                postReject(call, "Export chunk exceeds maximum allowed size");
                return;
            }
            try {
                if (bytes.length > 0) {
                    session.outputStream.write(bytes);
                }
                JSObject result = new JSObject();
                result.put("written", bytes.length);
                postResolve(call, result);
            } catch (Exception error) {
                sessions.remove(sessionId);
                abortSessionQuietly(appContext, session);
                postReject(call, errorMessage(error, "Failed to write export chunk"));
            }
        });
    }

    @PluginMethod
    public void finishSave(PluginCall call) {
        if (destroyed) {
            call.reject("File saver is shutting down");
            return;
        }
        final String sessionId = call.getString("sessionId");
        if (sessionId == null || sessionId.isEmpty()) {
            call.reject("Missing export session");
            return;
        }
        final Context appContext = getContext().getApplicationContext();
        runOnExecutor(call, () -> {
            SaveSession session = sessions.remove(sessionId);
            if (session == null) {
                postReject(call, "Export session not found or already closed");
                return;
            }
            try {
                JSObject result = completeSession(appContext, session);
                session.completed = true;
                postResolve(call, result);
            } catch (Exception error) {
                abortSessionQuietly(appContext, session);
                postReject(call, errorMessage(error, "Failed to finalize export file"));
            }
        });
    }

    @PluginMethod
    public void abortSave(PluginCall call) {
        final String sessionId = call.getString("sessionId");
        if (sessionId == null || sessionId.isEmpty()) {
            JSObject result = new JSObject();
            result.put("aborted", false);
            call.resolve(result);
            return;
        }
        final Context appContext = getContext().getApplicationContext();
        runOnExecutor(call, () -> {
            SaveSession session = sessions.remove(sessionId);
            if (session != null) {
                abortSessionQuietly(appContext, session);
            }
            JSObject result = new JSObject();
            result.put("aborted", session != null);
            postResolve(call, result);
        });
    }

    private void runOnExecutor(PluginCall call, Runnable task) {
        try {
            executor.execute(task);
        } catch (RejectedExecutionException rejected) {
            postReject(call, "File saver is shutting down");
        }
    }

    private SaveSession openMediaStoreSession(Context context, String filename, String mimeType)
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
        try {
            OutputStream out = resolver.openOutputStream(uri);
            if (out == null) {
                throw new IOException("Unable to open output stream for Downloads");
            }
            return new SaveSession(UUID.randomUUID().toString(), filename, mimeType, out, uri, null);
        } catch (Exception error) {
            try {
                resolver.delete(uri, null, null);
            } catch (Exception ignored) {
                // Best-effort cleanup of the pending entry.
            }
            if (error instanceof IOException) throw (IOException) error;
            throw new IOException(errorMessage(error, "Unable to open output stream for Downloads"), error);
        }
    }

    private SaveSession openLegacySession(String filename, String mimeType) throws IOException {
        File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        File targetDir = new File(downloadsDir, EXPORT_SUBDIR);
        if (!targetDir.exists() && !targetDir.mkdirs()) {
            throw new IOException("Unable to create Download/" + EXPORT_SUBDIR);
        }

        File targetFile = reserveUniqueFile(targetDir, filename);
        try {
            FileOutputStream out = new FileOutputStream(targetFile);
            return new SaveSession(UUID.randomUUID().toString(), targetFile.getName(), mimeType, out, null, targetFile);
        } catch (Exception error) {
            targetFile.delete();
            if (error instanceof IOException) throw (IOException) error;
            throw new IOException(errorMessage(error, "Unable to open export file"), error);
        }
    }

    private JSObject completeSession(Context context, SaveSession session) throws IOException {
        try {
            session.outputStream.flush();
        } finally {
            session.outputStream.close();
        }

        if (session.mediaStoreUri != null) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                throw new IllegalStateException("MediaStore Downloads requires Android 10+");
            }
            ContentResolver resolver = context.getContentResolver();
            ContentValues publish = new ContentValues();
            publish.put(MediaStore.MediaColumns.IS_PENDING, 0);
            int updated = resolver.update(session.mediaStoreUri, publish, null, null);
            if (updated != 1) {
                throw new IOException("Unable to publish file in Downloads");
            }
            String savedName = queryDisplayName(resolver, session.mediaStoreUri, session.filename);
            JSObject result = new JSObject();
            result.put("saved", true);
            result.put("uri", session.mediaStoreUri.toString());
            result.put("fileName", savedName);
            result.put("displayPath", "Download/" + EXPORT_SUBDIR + "/" + savedName);
            return result;
        }

        if (session.legacyFile != null) {
            MediaScannerConnection.scanFile(
                context,
                new String[] { session.legacyFile.getAbsolutePath() },
                new String[] { session.mimeType },
                null
            );
            JSObject result = new JSObject();
            result.put("saved", true);
            result.put("uri", Uri.fromFile(session.legacyFile).toString());
            result.put("fileName", session.legacyFile.getName());
            result.put("displayPath", "Download/" + EXPORT_SUBDIR + "/" + session.legacyFile.getName());
            return result;
        }

        throw new IOException("Export session has no destination");
    }

    private static void abortSessionQuietly(Context context, SaveSession session) {
        if (session == null || session.completed) return;
        try {
            session.outputStream.close();
        } catch (Exception ignored) {
            // Best-effort stream close.
        }
        if (session.mediaStoreUri != null && context != null) {
            try {
                context.getContentResolver().delete(session.mediaStoreUri, null, null);
            } catch (Exception ignored) {
                // Best-effort cleanup of the pending entry.
            }
        }
        if (session.legacyFile != null) {
            try {
                session.legacyFile.delete();
            } catch (Exception ignored) {
                // Best-effort cleanup of the partial file.
            }
        }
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

    private static File reserveUniqueFile(File dir, String filename) throws IOException {
        int dot = filename.lastIndexOf('.');
        String stem = dot > 0 ? filename.substring(0, dot) : filename;
        String ext = dot > 0 ? filename.substring(dot) : "";
        for (int index = 0; index < 1000; index++) {
            String candidateName = index == 0 ? filename : stem + " (" + index + ")" + ext;
            File candidate = new File(dir, candidateName);
            if (candidate.createNewFile()) {
                return candidate;
            }
        }
        File fallback = new File(dir, stem + "_" + System.currentTimeMillis() + ext);
        if (fallback.createNewFile()) {
            return fallback;
        }
        throw new IOException("Unable to reserve a unique filename in Download/" + EXPORT_SUBDIR);
    }

    static String sanitizeMimeType(String mimeType) {
        if (mimeType == null) return "application/octet-stream";
        String cleaned = mimeType.trim();
        int semi = cleaned.indexOf(';');
        if (semi >= 0) cleaned = cleaned.substring(0, semi).trim();
        if (!VALID_MIME_PATTERN.matcher(cleaned).matches()) {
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

        int dot = name.lastIndexOf('.');
        String stem = name;
        String ext = "";
        if (dot > 0) {
            String candidateExt = name.substring(dot);
            if (utf8Length(candidateExt) <= MAX_EXTENSION_UTF8_BYTES) {
                stem = name.substring(0, dot);
                ext = candidateExt;
            }
        }

        int maxStemBytes = MAX_FILENAME_UTF8_BYTES - utf8Length(ext);
        String truncatedStem = truncateToUtf8Bytes(stem, Math.max(1, maxStemBytes)).trim();
        while (truncatedStem.endsWith(".")) {
            truncatedStem = truncatedStem.substring(0, truncatedStem.length() - 1).trim();
        }
        if (truncatedStem.isEmpty()) {
            truncatedStem = "download";
        }
        return truncatedStem + ext;
    }

    private static int utf8Length(String value) {
        return value.getBytes(StandardCharsets.UTF_8).length;
    }

    private static String truncateToUtf8Bytes(String value, int maxBytes) {
        if (utf8Length(value) <= maxBytes) return value;
        StringBuilder result = new StringBuilder();
        int usedBytes = 0;
        int offset = 0;
        while (offset < value.length()) {
            int codePoint = value.codePointAt(offset);
            int charCount = Character.charCount(codePoint);
            String piece = value.substring(offset, offset + charCount);
            int pieceBytes = utf8Length(piece);
            if (usedBytes + pieceBytes > maxBytes) break;
            result.append(piece);
            usedBytes += pieceBytes;
            offset += charCount;
        }
        return result.toString();
    }

    private static String errorMessage(Throwable error, String fallback) {
        String message = error != null ? error.getMessage() : null;
        return message != null && !message.isEmpty() ? message : fallback;
    }

    private void postResolve(PluginCall call, JSObject result) {
        mainHandler.post(() -> call.resolve(result));
    }

    private void postReject(PluginCall call, String message) {
        mainHandler.post(() -> call.reject(message));
    }
}
