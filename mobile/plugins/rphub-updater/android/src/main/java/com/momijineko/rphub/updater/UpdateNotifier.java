package com.momijineko.rphub.updater;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;

final class UpdateNotifier {
    static final String CHANNEL_ID = "rphub_updates";
    private static final String LOG_TAG = "RPHubUpdater";
    private static final int NOTIFICATION_ID = 41001;

    /**
     * Serialises the whole read-decide-notify-persist sequence. The periodic worker and plugin
     * bridge calls run on different threads; without it both can pass the same guards and post
     * duplicates, or post a notification right after the user switched the channel to "off".
     * {@code RPHubUpdaterPlugin.setSettings} writes under the same lock, so a completed channel
     * change can never be overtaken by a notification that already passed its guards.
     */
    static final Object NOTIFY_LOCK = new Object();

    private UpdateNotifier() {}

    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "版本更新",
            NotificationManagerCompat.IMPORTANCE_DEFAULT
        );
        channel.setDescription("当 Roleplay Hub 有新版本发布时发送提醒");
        manager.createNotificationChannel(channel);
    }

    static boolean hasPermission(Context context) {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
            || ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED;
    }

    static void maybeNotify(Context context, JSObject result) {
        if (result == null) return;
        Context appContext = context.getApplicationContext();
        synchronized (NOTIFY_LOCK) {
            try {
                dispatch(appContext, result);
            } catch (RuntimeException error) {
                // A notification failure must never escape into the bridge call or the worker.
                Log.w(LOG_TAG, "Unable to post update notification", error);
            }
        }
    }

    private static void dispatch(Context appContext, JSObject result) {
        String currentVersion = ReleaseChecker.getVersionName(appContext);
        long currentRank = ReleaseChecker.rankForVersion(currentVersion);

        // Everything below is re-read under the lock: the result may be stale by now.
        String channel = UpdatePreferences.getChannel(appContext, currentVersion);
        String notifyChannel = UpdatePreferences.getNotifyChannel(appContext);
        String lastNotifiedTag = UpdatePreferences.getLastNotifiedTag(appContext);

        if (!lastNotifiedTag.isEmpty() && currentRank >= 0) {
            long lastRank = ReleaseChecker.rankForTag(lastNotifiedTag);
            if (lastRank >= 0 && currentRank >= lastRank) cancelNotification(appContext);
        }

        if ("off".equals(channel)) return;
        if (!"both".equals(notifyChannel) && !"system".equals(notifyChannel)) return;
        if (!"update_available".equals(result.optString("status", null))) return;

        // Trust the tag, not the strings the caller forwards: the tag is what we persist.
        ReleaseChecker.ParsedTag parsed = ReleaseChecker.parseTag(result.optString("latestTag", null));
        if (parsed == null || currentRank < 0 || parsed.rank <= currentRank) return;
        // Re-check channel eligibility under the lock in case the user switched dev -> stable mid-flight.
        if ("stable".equals(channel) && (parsed.isDev || result.optBoolean("isPrerelease", false))) return;

        String tag = parsed.tag;
        if (tag.equals(UpdatePreferences.getDismissedTag(appContext))) return;
        if (tag.equals(lastNotifiedTag)) return;

        if (!hasPermission(appContext)) return;
        NotificationManagerCompat manager = NotificationManagerCompat.from(appContext);
        if (!manager.areNotificationsEnabled()) return;

        String releaseUrl = ReleaseChecker.releaseUrlForTag(tag);
        if (releaseUrl == null) return;

        ensureChannel(appContext);
        try {
            manager.notify(NOTIFICATION_ID, buildNotification(appContext, parsed.version, releaseUrl));
            UpdatePreferences.setLastNotifiedTag(appContext, tag);
        } catch (RuntimeException error) {
            Log.w(LOG_TAG, "Unable to post update notification", error);
        }
    }

    private static void cancelNotification(Context appContext) {
        try {
            NotificationManagerCompat.from(appContext).cancel(NOTIFICATION_ID);
        } catch (RuntimeException error) {
            Log.w(LOG_TAG, "Unable to clear stale update notification", error);
        }
    }

    private static Notification buildNotification(
        Context appContext,
        String version,
        String releaseUrl
    ) {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(releaseUrl));
        PendingIntent pendingIntent = PendingIntent.getActivity(
            appContext,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        int icon = appContext.getApplicationInfo().icon;
        if (icon == 0) icon = android.R.drawable.stat_sys_download_done;

        return new NotificationCompat.Builder(appContext, CHANNEL_ID)
            .setSmallIcon(icon)
            .setContentTitle("发现新版本 " + version)
            .setContentText("点击下载或查看 Roleplay Hub 更新内容")
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setContentIntent(pendingIntent)
            .build();
    }
}
