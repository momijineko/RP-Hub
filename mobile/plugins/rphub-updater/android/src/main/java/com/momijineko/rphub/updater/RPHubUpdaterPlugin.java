package com.momijineko.rphub.updater;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(
    name = "RPHubUpdater",
    permissions = {
        @Permission(alias = RPHubUpdaterPlugin.NOTIFICATIONS_ALIAS, strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class RPHubUpdaterPlugin extends Plugin {
    static final String NOTIFICATIONS_ALIAS = "notifications";

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    @Override
    public void load() {
        UpdateNotifier.ensureChannel(getContext());
        UpdateCheckWorker.syncWorkSchedule(getContext());
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdown();
    }

    @PluginMethod
    public void getAppInfo(PluginCall call) {
        String versionName = ReleaseChecker.getVersionName(getContext());
        JSObject result = new JSObject();
        result.put("versionName", versionName);
        result.put("versionCode", ReleaseChecker.getVersionCode(getContext()));
        result.put("buildFlavor", ReleaseChecker.getBuildFlavor(versionName));
        result.put("platform", "android");
        call.resolve(result);
    }

    @PluginMethod
    public void getSettings(PluginCall call) {
        call.resolve(readSettings());
    }

    @PluginMethod
    public void setSettings(PluginCall call) {
        android.content.SharedPreferences prefs = UpdatePreferences.prefs(getContext());
        // Share the notifier's lock: once this block returns, maybeNotify() can no longer read the
        // previous channel, so setSettings({ channel: "off" }) really stops notifications.
        // apply() updates the in-memory preferences synchronously, before the lock is released.
        synchronized (UpdateNotifier.NOTIFY_LOCK) {
            android.content.SharedPreferences.Editor editor = prefs.edit();

            if (call.getData().has("channel")) {
                String channel = call.getString("channel");
                if (UpdatePreferences.isValidChannel(channel)) editor.putString("channel", channel);
            }
            if (call.getData().has("notifyChannel")) {
                String notifyChannel = call.getString("notifyChannel");
                if (UpdatePreferences.isValidNotifyChannel(notifyChannel)) {
                    editor.putString("notify_channel", notifyChannel);
                }
            }
            if (call.getData().has("dismissedTag")) {
                // Normalise on write so legacy bare versions ("1.2.3") stay comparable.
                editor.putString("dismissed_tag", UpdatePreferences.normalizeTag(call.getString("dismissedTag")));
            }
            editor.apply();
        }

        UpdateCheckWorker.syncWorkSchedule(getContext());
        call.resolve(readSettings());
    }

    private JSObject readSettings() {
        JSObject result = new JSObject();
        result.put("channel", UpdatePreferences.getChannel(getContext(), ReleaseChecker.getVersionName(getContext())));
        result.put("notifyChannel", UpdatePreferences.getNotifyChannel(getContext()));
        result.put("dismissedTag", UpdatePreferences.getDismissedTag(getContext()));
        return result;
    }

    @PluginMethod
    public void checkForUpdate(PluginCall call) {
        final boolean force = Boolean.TRUE.equals(call.getBoolean("force", false));
        final boolean triggerNotification = Boolean.TRUE.equals(call.getBoolean("triggerNotification", false));
        final android.content.Context appContext = getContext().getApplicationContext();
        executor.execute(() -> {
            JSObject result = ReleaseChecker.check(appContext, force);
            if (triggerNotification) UpdateNotifier.maybeNotify(appContext, result);
            mainHandler.post(() -> call.resolve(result));
        });
    }

    @PluginMethod
    public void getNotificationPermission(PluginCall call) {
        JSObject result = new JSObject();
        result.put("state", getNotificationPermissionState());
        call.resolve(result);
    }

    /**
     * Single source of truth for the permission state, shared by the query method and the
     * {@code @PermissionCallback} so both always report the same value. "denied" is only reported
     * once a request was actually recorded and the system no longer offers a rationale; anything
     * else stays "prompt" so a dismissed first dialog can be asked again.
     */
    private String getNotificationPermissionState() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return "not_required";
        if (UpdateNotifier.hasPermission(getContext())) return "granted";
        boolean rationale = getActivity() != null
            && getActivity().shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS);
        return (!UpdatePreferences.wasNotificationPermissionAsked(getContext()) || rationale) ? "prompt" : "denied";
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || UpdateNotifier.hasPermission(getContext())) {
            JSObject result = new JSObject();
            result.put("state", getNotificationPermissionState());
            call.resolve(result);
            return;
        }
        requestPermissionForAlias(NOTIFICATIONS_ALIAS, call, "notificationPermissionCallback");
    }

    @PermissionCallback
    private void notificationPermissionCallback(PluginCall call) {
        // Resolve the state before recording the request. Only mark the permission as asked once
        // the system confirms a real denial (rationale == true); if the first dialog is simply
        // dismissed with rationale == false on some ROMs, later refreshes must remain "prompt".
        String state = getNotificationPermissionState();
        boolean rationale = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && getActivity() != null
            && getActivity().shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS);
        if (!"granted".equals(state) && !"not_required".equals(state) && rationale) {
            UpdatePreferences.markNotificationPermissionAsked(getContext());
        }
        JSObject result = new JSObject();
        result.put("state", state);
        call.resolve(result);
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        try {
            getContext().startActivity(buildNotificationSettingsIntent());
            call.resolve();
        } catch (ActivityNotFoundException notFound) {
            // Some OEM builds do not expose the per-app notification screen.
            try {
                getContext().startActivity(buildAppDetailsSettingsIntent());
                call.resolve();
            } catch (Exception error) {
                call.reject("Unable to open notification settings: " + error.getMessage());
            }
        } catch (Exception error) {
            call.reject("Unable to open notification settings: " + error.getMessage());
        }
    }

    private Intent buildNotificationSettingsIntent() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            intent.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
            return intent;
        }
        return buildAppDetailsSettingsIntent();
    }

    private Intent buildAppDetailsSettingsIntent() {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        intent.setData(Uri.parse("package:" + getContext().getPackageName()));
        return intent;
    }

    @PluginMethod
    public void openReleasePage(PluginCall call) {
        // Derive the tag from the incoming URL and rebuild the URL ourselves, so an encoded or
        // otherwise crafted link can never reach a non-canonical page.
        String tag = ReleaseChecker.releaseTagFromUrl(call.getString("url"));
        String releaseUrl = ReleaseChecker.releaseUrlForTag(tag);
        if (releaseUrl == null) {
            call.reject("Unsafe release URL");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(releaseUrl));
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            call.reject("Unable to open release page: " + error.getMessage());
        }
    }
}
