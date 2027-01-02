package com.momijineko.rphub.colab;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import androidx.core.app.NotificationCompat;

/** Keeps cleanup independent of the WebView. No account data is passed through intents. */
public final class ColabService extends Service {
    private static final String CHANNEL = "rphub_colab";
    private static final String STOP = "com.momijineko.rphub.colab.RELEASE";
    private static final int ID = 19784;
    private PowerManager.WakeLock wake;
    private NotificationCompat.Builder builder;
    private boolean active;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        ColabController controller = ColabController.get(this);
        if (intent != null && STOP.equals(intent.getAction())) {
            if (active) controller.stop("CANCELLED");
            else stopSelf(startId);
            return START_NOT_STICKY;
        }
        if (active) return START_NOT_STICKY;
        try {
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (Build.VERSION.SDK_INT >= 26)
                nm.createNotificationChannel(
                        new NotificationChannel(
                                CHANNEL, "Colab 生图", NotificationManager.IMPORTANCE_LOW));
            int immutable = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
            Intent show = getPackageManager().getLaunchIntentForPackage(getPackageName());
            PendingIntent release =
                    PendingIntent.getService(
                            this,
                            ID,
                            new Intent(this, ColabService.class).setAction(STOP),
                            immutable);
            builder =
                    new NotificationCompat.Builder(this, CHANNEL)
                            .setSmallIcon(R.drawable.ic_colab_image)
                            .setOngoing(true)
                            .setOnlyAlertOnce(true)
                            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                            .setCategory(Notification.CATEGORY_PROGRESS)
                            .setContentTitle("RP-Hub · Colab 生图")
                            .setContentText("正在准备，请稍候")
                            .addAction(0, "停止并释放", release);
            if (show != null)
                builder.setContentIntent(PendingIntent.getActivity(this, ID, show, immutable));
            startForeground(ID, builder.build());
            active = true;
        } catch (Exception e) {
            controller.serviceFailed();
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            wake =
                    getSystemService(PowerManager.class)
                            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "RP-Hub:Colab");
            wake.setReferenceCounted(false);
            wake.acquire(600_000);
        } catch (Exception ignored) {
        }
        controller.started(this);
        return START_NOT_STICKY;
    }

    void progress(String stage, String gpu) {
        if (!active) return;
        try {
            boolean idle = "ready".equals(stage);
            if (idle) unlock();
            else if (wake != null && !wake.isHeld()) wake.acquire(600_000);
            String message =
                    switch (stage) {
                        case "ready" -> "已就绪，空闲 10 分钟自动释放";
                        case "draw", "fetch" -> "正在生成并接收图片";
                        case "release" -> "正在释放并核对";
                        case "download" -> "正在下载模型";
                        case "verify" -> "正在校验模型";
                        case "load" -> "正在加载模型";
                        default -> "正在准备";
                    };
            builder.setContentText((gpu.isEmpty() ? "" : gpu + " · ") + message);
            startForeground(ID, builder.build());
        } catch (Exception ignored) {
            /* Notification updates must not prevent cleanup. */
        }
    }

    private void unlock() {
        if (wake != null && wake.isHeld()) wake.release();
    }

    void complete() {
        active = false;
        unlock();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        if (active) ColabController.get(this).stop("CANCELLED");
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onTimeout(int startId, int type) {
        if (active) ColabController.get(this).stop("TIME_LIMIT");
        complete();
    }

    @Override
    public void onDestroy() {
        if (active) ColabController.get(this).stop("CANCELLED");
        active = false;
        unlock();
        super.onDestroy();
    }
}
