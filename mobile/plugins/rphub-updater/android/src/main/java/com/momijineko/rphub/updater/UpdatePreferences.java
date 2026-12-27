package com.momijineko.rphub.updater;

import android.content.Context;
import android.content.SharedPreferences;

final class UpdatePreferences {
    private static final String FILE_NAME = "rphub_updater_prefs";
    private static final String KEY_CHANNEL = "channel";
    private static final String KEY_NOTIFY_CHANNEL = "notify_channel";
    private static final String KEY_DISMISSED_TAG = "dismissed_tag";
    private static final String KEY_LAST_NOTIFIED_TAG = "last_notified_tag";
    private static final String KEY_RATE_LIMIT_UNTIL = "rate_limit_until";
    private static final String KEY_NOTIFICATION_PERMISSION_ASKED = "notification_permission_asked";

    private UpdatePreferences() {}

    static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(FILE_NAME, Context.MODE_PRIVATE);
    }

    static String getChannel(Context context, String versionName) {
        String stored = prefs(context).getString(KEY_CHANNEL, null);
        if (isValidChannel(stored)) return stored;
        return defaultChannel(versionName);
    }

    static String defaultChannel(String versionName) {
        return versionName != null && versionName.endsWith("-dev") ? "dev" : "stable";
    }

    static boolean isValidChannel(String value) {
        return "stable".equals(value) || "dev".equals(value) || "off".equals(value);
    }

    static String getNotifyChannel(Context context) {
        String value = prefs(context).getString(KEY_NOTIFY_CHANNEL, "both");
        return isValidNotifyChannel(value) ? value : "both";
    }

    static boolean isValidNotifyChannel(String value) {
        return "both".equals(value) || "in-app".equals(value) || "system".equals(value);
    }

    static String getDismissedTag(Context context) {
        return normalizeTag(prefs(context).getString(KEY_DISMISSED_TAG, ""));
    }

    static String getLastNotifiedTag(Context context) {
        return normalizeTag(prefs(context).getString(KEY_LAST_NOTIFIED_TAG, ""));
    }

    static void setLastNotifiedTag(Context context, String tag) {
        prefs(context).edit().putString(KEY_LAST_NOTIFIED_TAG, normalizeTag(tag)).apply();
    }

    /**
     * Canonicalises a release tag so tags written by older builds ({@code 1.2.3}, {@code 1.2.3-dev})
     * compare equal to the {@code momijineko-v} tags the checker reports. Invalid values become
     * empty, which reads as "nothing dismissed/notified yet".
     */
    static String normalizeTag(String value) {
        if (value == null) return "";
        String trimmed = value.trim();
        if (trimmed.isEmpty()) return "";
        String candidate = trimmed.startsWith(ReleaseChecker.TAG_PREFIX)
            ? trimmed
            : ReleaseChecker.TAG_PREFIX + trimmed;
        ReleaseChecker.ParsedTag parsed = ReleaseChecker.parseTag(candidate);
        return parsed == null ? "" : parsed.tag;
    }

    static long getRateLimitUntil(Context context) {
        return prefs(context).getLong(KEY_RATE_LIMIT_UNTIL, 0L);
    }

    static void setRateLimitUntil(Context context, long until) {
        prefs(context).edit().putLong(KEY_RATE_LIMIT_UNTIL, until).apply();
    }

    static String getEtag(Context context, String channel) {
        String value = prefs(context).getString("etag_" + channel, null);
        return value == null ? "" : value;
    }

    static String getCachedRelease(Context context, String channel) {
        String value = prefs(context).getString("cache_" + channel, null);
        return value == null ? "" : value;
    }

    static void saveCache(Context context, String channel, String etag, String json) {
        prefs(context).edit()
            .putString("etag_" + channel, etag == null ? "" : etag)
            .putString("cache_" + channel, json == null ? "" : json)
            .apply();
    }

    static void clearCache(Context context, String channel) {
        prefs(context).edit()
            .remove("etag_" + channel)
            .remove("cache_" + channel)
            .apply();
    }

    static boolean wasNotificationPermissionAsked(Context context) {
        return prefs(context).getBoolean(KEY_NOTIFICATION_PERMISSION_ASKED, false);
    }

    static void markNotificationPermissionAsked(Context context) {
        prefs(context).edit().putBoolean(KEY_NOTIFICATION_PERMISSION_ASKED, true).apply();
    }
}
