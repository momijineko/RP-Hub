package com.momijineko.rphub.filesaver;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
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
import android.os.SystemClock;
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
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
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
    private static final String PRIVATE_STAGING_DIR = "rphub-exports";
    private static final String LEGACY_STAGING_PREFIX = ".rphub-export-";
    private static final String LEGACY_STAGING_SUFFIX = ".tmp";
    private static final int MAX_FILENAME_UTF8_BYTES = 200;
    private static final int MAX_EXTENSION_UTF8_BYTES = 24;
    private static final int MAX_CONCURRENT_SESSIONS = 4;
    private static final int MAX_CHUNK_BYTES = 512 * 1024;
    private static final int MAX_CHUNK_BASE64_LENGTH = ((MAX_CHUNK_BYTES + 2) / 3) * 4 + 64;
    private static final long MAX_TOTAL_BYTES = 256L * 1024L * 1024L;
    private static final long SESSION_IDLE_TIMEOUT_MS = 2L * 60L * 1000L;
    private static final Pattern VALID_MIME_PATTERN =
        Pattern.compile("^[A-Za-z0-9!#$&^_.+-]+/[A-Za-z0-9!#$&^_.+-]+$");

    private final ScheduledExecutorService executor = Executors.newSingleThreadScheduledExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Map<String, SaveSession> sessions = new ConcurrentHashMap<>();
    private final Map<String, ConfirmEntry> activeDialogs = new ConcurrentHashMap<>();
    private final Object permissionLock = new Object();
    private boolean permissionRequestInFlight = false;
    private volatile boolean destroyed = false;

    private static final class ConfirmEntry {
        final AlertDialog dialog;
        final PluginCall call;
        final AtomicBoolean settled;

        ConfirmEntry(AlertDialog dialog, PluginCall call, AtomicBoolean settled) {
            this.dialog = dialog;
            this.call = call;
            this.settled = settled;
        }
    }

    private static final class SaveSession {
        final String id;
        final String filename;
        final String mimeType;
        final OutputStream outputStream;
        final Uri mediaStoreUri;
        final File legacyPublicDir;
        final File privateStagingFile;
        long bytesWritten = 0L;
        long lastActivityMs;
        boolean streamClosed = false;
        boolean awaitingConfirmation = false;
        boolean completed = false;
        ScheduledFuture<?> expiryTask = null;

        SaveSession(
            String id,
            String filename,
            String mimeType,
            OutputStream outputStream,
            Uri mediaStoreUri,
            File legacyPublicDir,
            File privateStagingFile
        ) {
            this.id = id;
            this.filename = filename;
            this.mimeType = mimeType;
            this.outputStream = outputStream;
            this.mediaStoreUri = mediaStoreUri;
            this.legacyPublicDir = legacyPublicDir;
            this.privateStagingFile = privateStagingFile;
            this.lastActivityMs = SystemClock.elapsedRealtime();
        }
    }

    @Override
    public void load() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            final Context appContext = getContext() != null ? getContext().getApplicationContext() : null;
            if (appContext != null) {
                try {
                    executor.execute(() -> {
                        cleanupStaleStagingFiles(getPrivateStagingDir(appContext));
                        cleanupStaleStagingFiles(getLegacyExportDir());
                    });
                } catch (RejectedExecutionException ignored) {
                    // Ignore if already shutting down.
                }
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        destroyed = true;
        synchronized (permissionLock) {
            permissionRequestInFlight = false;
        }
        mainHandler.post(() -> {
            List<ConfirmEntry> entries = new ArrayList<>(activeDialogs.values());
            activeDialogs.clear();
            for (ConfirmEntry entry : entries) {
                if (entry.settled.compareAndSet(false, true)) {
                    try {
                        entry.dialog.dismiss();
                    } catch (Exception ignored) {
                        // Best-effort dialog dismissal.
                    }
                    entry.call.reject("File saver is shutting down");
                }
            }
        });
        final Context appContext = getContext() != null ? getContext().getApplicationContext() : null;
        // Take the snapshot inside the single-thread executor so any in-flight beginSave/startSession
        // finishes inserting its session before cleanup runs, then reject any subsequent work.
        try {
            executor.execute(() -> {
                List<SaveSession> pending = new ArrayList<>(sessions.values());
                sessions.clear();
                for (SaveSession session : pending) {
                    abortSessionQuietly(appContext, session);
                }
            });
        } catch (RejectedExecutionException ignored) {
            List<SaveSession> pending = new ArrayList<>(sessions.values());
            sessions.clear();
            for (SaveSession session : pending) {
                abortSessionQuietly(appContext, session);
            }
        } finally {
            executor.shutdown();
        }
    }

    @PluginMethod
    public void beginSave(PluginCall call) {
        if (destroyed) {
            call.reject("File saver is shutting down");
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
        final String filename = sanitizeFilename(call.getString("filename", "download"));
        final String mimeType = sanitizeMimeType(call.getString("mimeType"));
        final Context appContext = getContext().getApplicationContext();

        runOnExecutor(call, () -> {
            if (destroyed) {
                postReject(call, "File saver is shutting down");
                return;
            }
            evictExpiredSessions(appContext);
            if (sessions.size() >= MAX_CONCURRENT_SESSIONS) {
                postReject(call, "Too many active exports, please wait and try again");
                return;
            }
            try {
                SaveSession session = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? openMediaStoreSession(appContext, filename, mimeType)
                    : openLegacySession(appContext, filename, mimeType);
                sessions.put(session.id, session);
                scheduleExpiry(appContext, session);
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
            evictExpiredSessions(appContext);
            SaveSession session = sessions.get(sessionId);
            if (session == null || session.awaitingConfirmation) {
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
            if (session.bytesWritten + bytes.length > MAX_TOTAL_BYTES) {
                sessions.remove(sessionId);
                abortSessionQuietly(appContext, session);
                postReject(call, "Export file exceeds maximum allowed size");
                return;
            }
            try {
                if (bytes.length > 0) {
                    session.outputStream.write(bytes);
                    session.bytesWritten += bytes.length;
                }
                session.lastActivityMs = SystemClock.elapsedRealtime();
                scheduleExpiry(appContext, session);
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
            evictExpiredSessions(appContext);
            SaveSession session = sessions.get(sessionId);
            if (session == null || session.awaitingConfirmation) {
                postReject(call, "Export session not found or already closed");
                return;
            }
            cancelExpiry(session);
            session.awaitingConfirmation = true;
            try {
                flushAndCloseStream(session);
            } catch (Exception error) {
                sessions.remove(sessionId);
                abortSessionQuietly(appContext, session);
                postReject(call, errorMessage(error, "Failed to finalize export file"));
                return;
            }

            mainHandler.post(() -> promptUserToPublish(call, appContext, session));
        });
    }

    private void promptUserToPublish(PluginCall call, Context appContext, SaveSession session) {
        Activity activity = getActivity();
        final String sessionId = session.id;
        if (destroyed || sessions.get(sessionId) != session || activity == null || activity.isFinishing() || activity.isDestroyed()) {
            abortSessionOnExecutor(appContext, sessionId);
            call.reject(sessions.get(sessionId) != session ? "已取消导出" : "Unable to confirm export while app is not active");
            return;
        }

        final AtomicBoolean settled = new AtomicBoolean(false);
        final String message = "文件名：" + session.filename
            + "\n大小：" + formatBytes(session.bytesWritten)
            + "\n保存位置：Download/" + EXPORT_SUBDIR + "/";

        AlertDialog dialog = new AlertDialog.Builder(activity)
            .setTitle("确认保存导出文件")
            .setMessage(message)
            .setPositiveButton("保存", (d, which) -> {
                if (!settled.compareAndSet(false, true)) return;
                activeDialogs.remove(sessionId);
                publishSessionOnExecutor(call, appContext, sessionId);
            })
            .setNegativeButton("取消", (d, which) -> {
                if (!settled.compareAndSet(false, true)) return;
                activeDialogs.remove(sessionId);
                abortSessionOnExecutor(appContext, sessionId);
                call.reject("已取消导出");
            })
            .setOnCancelListener(d -> {
                if (!settled.compareAndSet(false, true)) return;
                activeDialogs.remove(sessionId);
                abortSessionOnExecutor(appContext, sessionId);
                call.reject("已取消导出");
            })
            .create();

        dialog.setCanceledOnTouchOutside(false);
        activeDialogs.put(sessionId, new ConfirmEntry(dialog, call, settled));
        dialog.show();
    }

    private void publishSessionOnExecutor(PluginCall call, Context appContext, String sessionId) {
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

    private void abortSessionOnExecutor(Context appContext, String sessionId) {
        try {
            executor.execute(() -> {
                SaveSession session = sessions.remove(sessionId);
                if (session != null) {
                    abortSessionQuietly(appContext, session);
                }
            });
        } catch (RejectedExecutionException ignored) {
            // handleOnDestroy already drains sessions on the executor or after shutdown.
        }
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
            mainHandler.post(() -> {
                ConfirmEntry entry = activeDialogs.remove(sessionId);
                if (entry != null && entry.settled.compareAndSet(false, true)) {
                    try {
                        entry.dialog.dismiss();
                    } catch (Exception ignored) {
                        // Best-effort dismissal.
                    }
                    entry.call.reject("已取消导出");
                }
            });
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

    private void scheduleExpiry(Context context, SaveSession session) {
        cancelExpiry(session);
        if (destroyed || session.awaitingConfirmation) return;
        final String sessionId = session.id;
        try {
            session.expiryTask = executor.schedule(() -> {
                SaveSession current = sessions.get(sessionId);
                if (current == null || current.awaitingConfirmation || current.completed) return;
                if (SystemClock.elapsedRealtime() - current.lastActivityMs >= SESSION_IDLE_TIMEOUT_MS) {
                    sessions.remove(sessionId);
                    abortSessionQuietly(context, current);
                }
            }, SESSION_IDLE_TIMEOUT_MS, TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException ignored) {
            // Shutting down; handleOnDestroy handles cleanup.
        }
    }

    private static void cancelExpiry(SaveSession session) {
        if (session.expiryTask != null) {
            session.expiryTask.cancel(false);
            session.expiryTask = null;
        }
    }

    private void evictExpiredSessions(Context context) {
        long now = SystemClock.elapsedRealtime();
        List<String> expiredIds = new ArrayList<>();
        for (Map.Entry<String, SaveSession> entry : sessions.entrySet()) {
            SaveSession session = entry.getValue();
            if (!session.awaitingConfirmation && now - session.lastActivityMs > SESSION_IDLE_TIMEOUT_MS) {
                expiredIds.add(entry.getKey());
            }
        }
        for (String id : expiredIds) {
            SaveSession session = sessions.remove(id);
            if (session != null) {
                abortSessionQuietly(context, session);
            }
        }
    }

    private static void flushAndCloseStream(SaveSession session) throws IOException {
        if (session.streamClosed) return;
        try {
            session.outputStream.flush();
        } finally {
            session.outputStream.close();
            session.streamClosed = true;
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
            return new SaveSession(UUID.randomUUID().toString(), filename, mimeType, out, uri, null, null);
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

    private File getPrivateStagingDir(Context context) {
        return new File(context.getCacheDir(), PRIVATE_STAGING_DIR);
    }

    private File getLegacyExportDir() {
        File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        return new File(downloadsDir, EXPORT_SUBDIR);
    }

    private void cleanupStaleStagingFiles(File dir) {
        if (dir == null || !dir.isDirectory()) return;
        File[] files = dir.listFiles();
        if (files == null) return;
        long cutoff = System.currentTimeMillis() - SESSION_IDLE_TIMEOUT_MS;
        for (File file : files) {
            String name = file.getName();
            if (!name.startsWith(LEGACY_STAGING_PREFIX)
                || !name.endsWith(LEGACY_STAGING_SUFFIX)
                || !file.isFile()
                || file.lastModified() >= cutoff) {
                continue;
            }
            String id = name.substring(LEGACY_STAGING_PREFIX.length(), name.length() - LEGACY_STAGING_SUFFIX.length());
            if (sessions.containsKey(id)) {
                continue;
            }
            try {
                file.delete();
            } catch (Exception ignored) {
                // Best-effort cleanup of stale staging files.
            }
        }
    }

    private SaveSession openLegacySession(Context context, String filename, String mimeType) throws IOException {
        File privateDir = getPrivateStagingDir(context);
        if (!privateDir.exists() && !privateDir.mkdirs()) {
            throw new IOException("Unable to create private export staging directory");
        }
        cleanupStaleStagingFiles(privateDir);

        String sessionId = UUID.randomUUID().toString();
        File stagingFile = new File(privateDir, LEGACY_STAGING_PREFIX + sessionId + LEGACY_STAGING_SUFFIX);
        if (!stagingFile.createNewFile()) {
            throw new IOException("Unable to create private staging file");
        }
        try {
            FileOutputStream out = new FileOutputStream(stagingFile);
            return new SaveSession(sessionId, filename, mimeType, out, null, getLegacyExportDir(), stagingFile);
        } catch (Exception error) {
            stagingFile.delete();
            if (error instanceof IOException) throw (IOException) error;
            throw new IOException(errorMessage(error, "Unable to open private staging file"), error);
        }
    }

    private JSObject completeSession(Context context, SaveSession session) throws IOException {
        flushAndCloseStream(session);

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

        if (session.privateStagingFile != null && session.legacyPublicDir != null) {
            if (!session.legacyPublicDir.exists() && !session.legacyPublicDir.mkdirs()) {
                throw new IOException("Unable to create Download/" + EXPORT_SUBDIR);
            }
            cleanupStaleStagingFiles(session.legacyPublicDir);
            File publicTemp = new File(
                session.legacyPublicDir,
                LEGACY_STAGING_PREFIX + session.id + LEGACY_STAGING_SUFFIX
            );
            File finalFile = null;
            boolean published = false;
            try {
                copyFile(session.privateStagingFile, publicTemp);
                finalFile = reserveUniqueFile(session.legacyPublicDir, session.filename);
                if (!publicTemp.renameTo(finalFile)) {
                    throw new IOException("Unable to move exported file into Download/" + EXPORT_SUBDIR);
                }
                published = true;
            } finally {
                session.privateStagingFile.delete();
                if (!published) {
                    publicTemp.delete();
                    if (finalFile != null) finalFile.delete();
                }
            }
            MediaScannerConnection.scanFile(
                context,
                new String[] { finalFile.getAbsolutePath() },
                new String[] { session.mimeType },
                null
            );
            JSObject result = new JSObject();
            result.put("saved", true);
            result.put("uri", Uri.fromFile(finalFile).toString());
            result.put("fileName", finalFile.getName());
            result.put("displayPath", "Download/" + EXPORT_SUBDIR + "/" + finalFile.getName());
            return result;
        }

        throw new IOException("Export session has no destination");
    }

    private static void copyFile(File source, File target) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        try (FileInputStream in = new FileInputStream(source);
             FileOutputStream out = new FileOutputStream(target)) {
            int read;
            while ((read = in.read(buffer)) >= 0) {
                if (read > 0) out.write(buffer, 0, read);
            }
            out.flush();
        }
    }

    private static void abortSessionQuietly(Context context, SaveSession session) {
        if (session == null || session.completed) return;
        cancelExpiry(session);
        if (!session.streamClosed) {
            try {
                session.outputStream.close();
                session.streamClosed = true;
            } catch (Exception ignored) {
                // Best-effort stream close.
            }
        }
        if (session.mediaStoreUri != null && context != null) {
            try {
                context.getContentResolver().delete(session.mediaStoreUri, null, null);
            } catch (Exception ignored) {
                // Best-effort cleanup of the pending entry.
            }
        }
        if (session.privateStagingFile != null) {
            try {
                session.privateStagingFile.delete();
            } catch (Exception ignored) {
                // Best-effort cleanup of the staging file.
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

    private static String formatBytes(long bytes) {
        if (bytes < 1024L) return bytes + " B";
        if (bytes < 1024L * 1024L) return String.format(Locale.US, "%.1f KB", bytes / 1024.0);
        return String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0));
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
