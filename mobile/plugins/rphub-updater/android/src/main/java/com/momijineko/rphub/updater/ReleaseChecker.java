package com.momijineko.rphub.updater;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;

import androidx.core.content.pm.PackageInfoCompat;

import com.getcapacitor.JSObject;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.ParseException;
import java.text.SimpleDateFormat;
import java.util.Locale;
import java.util.TimeZone;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class ReleaseChecker {
    static final String TAG_PREFIX = "momijineko-v";
    private static final String RELEASE_HOST = "github.com";
    private static final String RELEASE_PREFIX = "https://github.com/momijineko/RP-Hub/releases/tag/";
    private static final String STABLE_URL = "https://api.github.com/repos/momijineko/RP-Hub/releases/latest";
    private static final String DEV_URL = "https://api.github.com/repos/momijineko/RP-Hub/releases?per_page=15";

    // mobile/android-version.mjs encodes major/minor/patch into a single versionCode with the same
    // digit budget, so wider numbers would collide (0.1000.0 must never outrank 1.0.0).
    private static final long MAX_MAJOR = 9999L;
    private static final long MAX_MINOR = 999L;
    private static final long MAX_PATCH = 999L;
    // mobile/android-version.mjs rejects anything that would overflow Android's int versionCode.
    private static final long MAX_VERSION_CODE = 2_100_000_000L;

    private static final long MIN_BACKOFF_MS = 60L * 1000L;
    private static final long FALLBACK_BACKOFF_MS = 15L * 60L * 1000L;
    private static final long MAX_BACKOFF_MS = 24L * 60L * 60L * 1000L;
    private static final long MAX_HEADER_SECONDS = 86_400L;
    private static final long MAX_EPOCH_SECONDS = 4_102_444_800L;

    private static final Pattern VERSION_PATTERN = Pattern.compile(
        "^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(-dev)?$"
    );
    private static final Pattern TAG_PATTERN = Pattern.compile(
        "^" + TAG_PREFIX + "(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(-dev)?$"
    );
    private static final Pattern RELEASE_PATH_PATTERN = Pattern.compile(
        "^/momijineko/RP-Hub/releases/tag/(" + TAG_PREFIX
            + "(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:-dev)?)$"
    );

    private ReleaseChecker() {}

    static final class ParsedTag {
        final String tag;
        final String version;
        final boolean isDev;
        final long rank;

        ParsedTag(String tag, long major, long minor, long patch, boolean isDev) {
            this.tag = tag;
            this.version = major + "." + minor + "." + patch + (isDev ? "-dev" : "");
            this.isDev = isDev;
            this.rank = (major * 1_000_000L + minor * 1_000L + patch) * 2L + (isDev ? 1L : 2L);
        }
    }

    static ParsedTag parseTag(String tag) {
        if (tag == null || !tag.startsWith(TAG_PREFIX)) return null;
        if (!TAG_PATTERN.matcher(tag).matches()) return null;
        return parseVersion(tag, tag.substring(TAG_PREFIX.length()));
    }

    static long rankForVersion(String version) {
        ParsedTag parsed = version == null ? null : parseVersion(TAG_PREFIX + version, version);
        return parsed == null ? -1L : parsed.rank;
    }

    /** Ranks a full release tag or a legacy bare version such as {@code 1.2.3}; -1 when invalid. */
    static long rankForTag(String tagOrVersion) {
        if (tagOrVersion == null) return -1L;
        ParsedTag parsed = parseTag(tagOrVersion);
        return parsed != null ? parsed.rank : rankForVersion(tagOrVersion);
    }

    private static ParsedTag parseVersion(String tag, String version) {
        Matcher matcher = VERSION_PATTERN.matcher(version);
        if (!matcher.matches()) return null;
        try {
            long major = Long.parseLong(matcher.group(1));
            long minor = Long.parseLong(matcher.group(2));
            long patch = Long.parseLong(matcher.group(3));
            if (major > MAX_MAJOR || minor > MAX_MINOR || patch > MAX_PATCH) return null;
            boolean isDev = matcher.group(4) != null;
            long base = major * 1_000_000L + minor * 1_000L + patch;
            if (versionCodeFor(base, isDev) > MAX_VERSION_CODE) return null;
            return new ParsedTag(tag, major, minor, patch, isDev);
        } catch (NumberFormatException error) {
            return null;
        }
    }

    /** Same encoding as mobile/android-version.mjs, including the pre-0.4.1 compatibility branch. */
    private static long versionCodeFor(long base, boolean isDev) {
        return base <= 4000L ? base + 1L : base * 2L + (isDev ? 1L : 2L);
    }

    /**
     * Returns the release tag only when {@code url} is exactly the canonical release URL of a known
     * fork tag. Percent-encoding, dot segments, credentials, ports and query/fragment parts are all
     * rejected so encoded traversal ({@code %2e}, {@code %2f}) can never reach another page.
     */
    static String releaseTagFromUrl(String url) {
        if (url == null) return null;
        URI uri;
        try {
            uri = new URI(url);
        } catch (URISyntaxException error) {
            return null;
        }
        if (!"https".equalsIgnoreCase(uri.getScheme())) return null;
        if (!RELEASE_HOST.equalsIgnoreCase(uri.getHost())) return null;
        if (uri.getPort() != -1 || uri.getRawUserInfo() != null) return null;
        if (uri.getRawQuery() != null || uri.getRawFragment() != null) return null;
        String rawPath = uri.getRawPath();
        if (rawPath == null) return null;
        String lowered = rawPath.toLowerCase(Locale.ROOT);
        if (lowered.indexOf('%') >= 0 || lowered.indexOf("..") >= 0 || lowered.indexOf('\\') >= 0) {
            return null;
        }
        Matcher matcher = RELEASE_PATH_PATTERN.matcher(rawPath);
        if (!matcher.matches()) return null;
        String tag = matcher.group(1);
        return parseTag(tag) != null ? tag : null;
    }

    /** Canonical release URL built from a validated tag; {@code null} for anything else. */
    static String releaseUrlForTag(String tag) {
        ParsedTag parsed = parseTag(tag);
        return parsed == null ? null : RELEASE_PREFIX + parsed.tag;
    }

    static String getVersionName(Context context) {
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            return info.versionName != null ? info.versionName : "0.0.0";
        } catch (PackageManager.NameNotFoundException error) {
            return "0.0.0";
        }
    }

    static long getVersionCode(Context context) {
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            // versionCode is an int below API 28; getLongVersionCode() only exists from API 28.
            return PackageInfoCompat.getLongVersionCode(info);
        } catch (PackageManager.NameNotFoundException error) {
            return 0L;
        }
    }

    static String getBuildFlavor(String versionName) {
        return versionName != null && versionName.endsWith("-dev") ? "dev" : "stable";
    }

    /**
     * Checks GitHub for a newer release. Manual ({@code force}) checks no longer bypass the
     * server backoff: both channels share the same unauthenticated quota, so a manual request would
     * only extend the lockout. The flag is kept for the bridge contract the JS layer drives.
     */
    static JSObject check(Context context, boolean force) {
        Context appContext = context.getApplicationContext();
        String currentVersion = getVersionName(appContext);
        String channel = UpdatePreferences.getChannel(appContext, currentVersion);
        long checkedAt = System.currentTimeMillis();

        JSObject base = new JSObject();
        base.put("currentVersion", currentVersion);
        base.put("checkedAt", checkedAt);

        if ("off".equals(channel)) {
            base.put("status", "disabled");
            return base;
        }

        long rateLimitUntil = UpdatePreferences.getRateLimitUntil(appContext);
        if (rateLimitUntil > checkedAt) {
            base.put("status", "rate_limited");
            base.put("message", "GitHub API rate limit backoff until " + rateLimitUntil);
            return base;
        }

        String apiUrl = "dev".equals(channel) ? DEV_URL : STABLE_URL;
        return fetch(appContext, base, channel, currentVersion, apiUrl);
    }

    private static JSObject fetch(
        Context appContext,
        JSObject base,
        String channel,
        String currentVersion,
        String apiUrl
    ) {
        boolean conditional = true;
        for (int attempt = 0; attempt < 2; attempt++) {
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(apiUrl).openConnection();
                connection.setRequestMethod("GET");
                connection.setConnectTimeout(8000);
                connection.setReadTimeout(10000);
                connection.setRequestProperty("Accept", "application/vnd.github+json");
                connection.setRequestProperty("User-Agent", "RP-Hub-Android/" + currentVersion);
                if (conditional) {
                    String etag = UpdatePreferences.getEtag(appContext, channel);
                    if (!etag.isEmpty()) connection.setRequestProperty("If-None-Match", etag);
                }

                int code = connection.getResponseCode();

                if (code == 304) {
                    Object cached = parsePayload(channel, UpdatePreferences.getCachedRelease(appContext, channel));
                    if (cached != null) return finishResult(base, currentVersion, channel, cached);
                    // The validator outlived its cache: drop both and refetch the full payload once.
                    UpdatePreferences.clearCache(appContext, channel);
                    if (conditional) {
                        conditional = false;
                        continue;
                    }
                    return error(base, "GitHub API returned 304 without cached release");
                }

                if (code == 403 || code == 429) {
                    long until = resolveBackoff(connection, System.currentTimeMillis());
                    UpdatePreferences.setRateLimitUntil(appContext, until);
                    base.put("status", "rate_limited");
                    base.put("checkedAt", System.currentTimeMillis());
                    base.put("message", "GitHub API rate limit (" + code + ")");
                    return base;
                }

                if (code < 200 || code >= 300) {
                    return error(base, "GitHub API HTTP " + code);
                }

                String body = readBody(connection.getInputStream());
                Object payload = parsePayload(channel, body);
                if (payload == null) {
                    // Never persist a validator or cache entry for a body we could not interpret.
                    return error(base, "GitHub API returned an unexpected payload");
                }
                UpdatePreferences.saveCache(appContext, channel, connection.getHeaderField("ETag"), body);
                return finishResult(base, currentVersion, channel, payload);
            } catch (Exception error) {
                return error(base, error.getMessage() != null
                    ? error.getMessage() : error.getClass().getSimpleName());
            } finally {
                if (connection != null) connection.disconnect();
            }
        }
        return error(base, "GitHub API request failed");
    }

    /**
     * Parses a response payload (or a cached one) and returns it only when it has the shape the
     * channel expects. A {@code null} result means "corrupt", while a valid but empty list is a
     * legitimate "no matching release" answer that must stay cacheable.
     */
    private static Object parsePayload(String channel, String body) {
        if (body == null || body.isEmpty()) return null;
        try {
            if ("dev".equals(channel)) return new JSONArray(body);
            JSONObject latest = new JSONObject(body);
            // A well-formed release object is a legitimate answer even when its tag is not one of
            // ours (an upstream release, a draft or a prerelease): selectStable() then reports
            // up_to_date and the payload stays cacheable. Only a structurally invalid object -- no
            // usable tag_name -- is an error worth retrying.
            Object tagName = latest.opt("tag_name");
            if (!(tagName instanceof String) || ((String) tagName).trim().isEmpty()) return null;
            return latest;
        } catch (JSONException error) {
            return null;
        }
    }

    private static JSONObject selectStable(JSONObject item) {
        if (item.optBoolean("draft", false) || item.optBoolean("prerelease", false)) return null;
        ParsedTag parsed = parseTag(item.optString("tag_name", null));
        if (parsed == null || parsed.isDev) return null;
        return item;
    }

    private static JSONObject selectBestFromArray(JSONArray list) {
        JSONObject best = null;
        long bestRank = Long.MIN_VALUE;
        for (int i = 0; i < list.length(); i++) {
            JSONObject item = list.optJSONObject(i);
            if (item == null || item.optBoolean("draft", false)) continue;
            ParsedTag parsed = parseTag(item.optString("tag_name", null));
            if (parsed == null || parsed.rank <= bestRank) continue;
            bestRank = parsed.rank;
            best = item;
        }
        return best;
    }

    private static JSObject finishResult(JSObject base, String currentVersion, String channel, Object payload) {
        JSONObject item = "dev".equals(channel)
            ? selectBestFromArray((JSONArray) payload)
            : selectStable((JSONObject) payload);
        base.put("checkedAt", System.currentTimeMillis());
        if (item == null) {
            base.put("status", "up_to_date");
            return base;
        }
        ParsedTag parsed = parseTag(item.optString("tag_name", null));
        long currentRank = rankForVersion(currentVersion);
        if (parsed == null || currentRank < 0) {
            // An installed version outside the encodable range cannot be compared; claiming an
            // update here would re-notify on every check.
            base.put("status", "up_to_date");
            return base;
        }
        base.put("status", parsed.rank > currentRank ? "update_available" : "up_to_date");
        base.put("latestVersion", parsed.version);
        base.put("latestTag", parsed.tag);
        base.put("releaseUrl", releaseUrlForTag(parsed.tag));
        base.put("isPrerelease", item.optBoolean("prerelease", false));
        String publishedAt = item.optString("published_at", null);
        if (publishedAt != null && !publishedAt.isEmpty() && !"null".equals(publishedAt)) {
            base.put("publishedAt", publishedAt);
        } else {
            base.put("publishedAt", JSONObject.NULL);
        }
        return base;
    }

    private static JSObject error(JSObject base, String message) {
        base.put("status", "error");
        base.put("checkedAt", System.currentTimeMillis());
        base.put("message", message);
        return base;
    }

    /** Honours {@code Retry-After} (seconds or HTTP-date) and the absolute {@code X-RateLimit-Reset}. */
    private static long resolveBackoff(HttpURLConnection connection, long now) {
        long until = 0L;
        long retryAfterUntil = parseRetryAfter(connection.getHeaderField("Retry-After"), now);
        if (retryAfterUntil > 0L) until = retryAfterUntil;
        long resetSeconds = parseHeaderSeconds(connection.getHeaderField("X-RateLimit-Reset"));
        if (resetSeconds > 0L && resetSeconds < MAX_EPOCH_SECONDS) {
            until = Math.max(until, resetSeconds * 1000L);
        }
        // The fallback only applies when the server gave us no usable hint, otherwise a short
        // Retry-After would be swallowed by the longer default.
        if (until <= 0L) until = now + FALLBACK_BACKOFF_MS;
        until = Math.max(until, now + MIN_BACKOFF_MS);
        return Math.min(until, now + MAX_BACKOFF_MS);
    }

    /**
     * Parses both RFC 7231 {@code Retry-After} forms into an absolute epoch-millis deadline, capped
     * to the same one day window as the other backoff headers. Returns {@code -1} when unusable.
     */
    private static long parseRetryAfter(String value, long now) {
        if (value == null) return -1L;
        String trimmed = value.trim();
        if (trimmed.isEmpty()) return -1L;
        long seconds = parseHeaderSeconds(trimmed);
        if (seconds > 0L) return now + Math.min(seconds, MAX_HEADER_SECONDS) * 1000L;
        SimpleDateFormat format = new SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss zzz", Locale.US);
        format.setTimeZone(TimeZone.getTimeZone("GMT"));
        format.setLenient(false);
        try {
            long parsed = format.parse(trimmed).getTime();
            if (parsed <= 0L) return -1L;
            return Math.min(parsed, now + MAX_HEADER_SECONDS * 1000L);
        } catch (ParseException error) {
            return -1L;
        }
    }

    /** Reads an integer-seconds header, ignoring HTTP-date values and garbage. */
    private static long parseHeaderSeconds(String value) {
        if (value == null) return -1L;
        String trimmed = value.trim();
        if (trimmed.isEmpty() || trimmed.length() > 12) return -1L;
        try {
            long seconds = Long.parseLong(trimmed);
            return seconds > 0L ? seconds : -1L;
        } catch (NumberFormatException error) {
            return -1L;
        }
    }

    private static String readBody(InputStream stream) throws IOException {
        StringBuilder builder = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) builder.append(line);
        }
        return builder.toString();
    }
}
