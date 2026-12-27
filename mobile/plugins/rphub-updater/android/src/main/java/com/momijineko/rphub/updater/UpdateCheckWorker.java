package com.momijineko.rphub.updater;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import com.getcapacitor.JSObject;

import java.util.concurrent.TimeUnit;

public class UpdateCheckWorker extends Worker {
    public static final String WORK_NAME = "rphub_update_check";

    public UpdateCheckWorker(@NonNull Context context, @NonNull WorkerParameters workerParams) {
        super(context, workerParams);
    }

    static void syncWorkSchedule(Context context) {
        Context appContext = context.getApplicationContext();
        WorkManager workManager = WorkManager.getInstance(appContext);
        String channel = UpdatePreferences.getChannel(appContext, ReleaseChecker.getVersionName(appContext));
        if ("off".equals(channel)) {
            workManager.cancelUniqueWork(WORK_NAME);
            return;
        }

        Constraints constraints = new Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build();
        PeriodicWorkRequest request = new PeriodicWorkRequest.Builder(
            UpdateCheckWorker.class,
            6L,
            TimeUnit.HOURS,
            1L,
            TimeUnit.HOURS
        )
            .setConstraints(constraints)
            .build();
        workManager.enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.UPDATE, request);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        String currentVersion = ReleaseChecker.getVersionName(context);
        if ("off".equals(UpdatePreferences.getChannel(context, currentVersion))) {
            return Result.success();
        }
        JSObject result = ReleaseChecker.check(context, false);
        // The notifier re-reads the channel/notifyChannel state under its own lock, so a user that
        // just switched to "off" (or to in-app only) never receives the stale notification.
        UpdateNotifier.maybeNotify(context, result);
        return Result.success();
    }
}
