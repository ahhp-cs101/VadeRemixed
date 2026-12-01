package com.vade.clinicalreader;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

/**
 * Vade v4.1 — Android Foreground Indexing Service (`dataSync`).
 *
 * Keeps long textbook indexing & FTS5 backfill tasks alive cleanly when the screen turns off
 * or the user switches apps, showing a quiet ongoing progress notification with a native Stop button.
 */
public class VadeIndexingService extends Service {

    public static final String CHANNEL_ID = "vade_indexing_channel";
    public static final int NOTIFICATION_ID = 4101;

    public static final String ACTION_START_OR_UPDATE = "com.vade.clinicalreader.ACTION_INDEXING_UPDATE";
    public static final String ACTION_STOP_SERVICE = "com.vade.clinicalreader.ACTION_INDEXING_STOP";
    public static final String ACTION_USER_CANCEL = "com.vade.clinicalreader.ACTION_INDEXING_USER_CANCEL";

    public static final String EXTRA_TITLE = "extra_title";
    public static final String EXTRA_SUBTITLE = "extra_subtitle";
    public static final String EXTRA_PROCESSED = "extra_processed";
    public static final String EXTRA_TOTAL = "extra_total";

    private static volatile boolean isRunning = false;
    private PowerManager.WakeLock wakeLock;

    public static boolean isServiceRunning() {
        return isRunning;
    }

    /**
     * Posts an updated progress notification directly via NotificationManager without invoking
     * Context.startService(), so updates continue cleanly on Android 8+ even while backgrounded.
     */
    public static void updateNotificationDirect(
        Context context,
        String title,
        String subtitle,
        int processed,
        int total
    ) {
        if (!isRunning || context == null) return;
        try {
            Context appCtx = context.getApplicationContext();
            NotificationManager nm = (NotificationManager) appCtx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            String safeTitle = (title == null || title.trim().isEmpty())
                ? "Indexing Offline Textbook Library"
                : title;
            String safeSubtitle = subtitle != null ? subtitle : "";
            Notification notification = buildNotification(
                appCtx,
                safeTitle,
                safeSubtitle,
                Math.max(0, processed),
                Math.max(0, total)
            );
            nm.notify(NOTIFICATION_ID, notification);
        } catch (Throwable ignored) {
            // Non-fatal
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        ensureNotificationChannel();
        acquireBoundedWakeLock();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopSelfCleanly();
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_USER_CANCEL.equals(action)) {
            NativeSearchPlugin.notifyIndexingCancelledByUser();
            stopSelfCleanly();
            return START_NOT_STICKY;
        }
        if (ACTION_STOP_SERVICE.equals(action)) {
            stopSelfCleanly();
            return START_NOT_STICKY;
        }

        String title = intent.getStringExtra(EXTRA_TITLE);
        String subtitle = intent.getStringExtra(EXTRA_SUBTITLE);
        int processed = Math.max(0, intent.getIntExtra(EXTRA_PROCESSED, 0));
        int total = Math.max(0, intent.getIntExtra(EXTRA_TOTAL, 0));

        if (title == null || title.trim().isEmpty()) {
            title = "Indexing Offline Textbook Library";
        }
        if (subtitle == null) {
            subtitle = "Building local FTS5 clinical search index…";
        }

        Notification notification = buildNotification(this, title, subtitle, processed, total);
        try {
            if (!isRunning) {
                int fgsType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                    : 0;
                ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fgsType);
                isRunning = true;
            } else {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.notify(NOTIFICATION_ID, notification);
                }
            }
        } catch (Throwable ignored) {
            // Gracefully survive restricted OEM foreground limits without crashing the reader
        }

        return START_NOT_STICKY;
    }

    private static Notification buildNotification(
        Context context,
        String title,
        String subtitle,
        int processed,
        int total
    ) {
        Intent openAppIntent = new Intent(context, MainActivity.class);
        openAppIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentPending = PendingIntent.getActivity(
            context,
            0,
            openAppIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent cancelIntent = new Intent(context, VadeIndexingService.class);
        cancelIntent.setAction(ACTION_USER_CANCEL);
        PendingIntent cancelPending = PendingIntent.getService(
            context,
            1,
            cancelIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_search)
            .setContentTitle(title)
            .setContentText(subtitle)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setContentIntent(contentPending)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", cancelPending);

        if (total > 0) {
            builder.setProgress(total, Math.min(processed, total), false);
        } else {
            builder.setProgress(0, 0, true);
        }
        return builder.build();
    }

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel existing = nm.getNotificationChannel(CHANNEL_ID);
            if (existing == null) {
                NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "Offline Textbook Indexing",
                    NotificationManager.IMPORTANCE_LOW
                );
                channel.setDescription("Keeps offline PDF indexing and FTS5 search builds running reliably while the screen is off.");
                channel.setShowBadge(false);
                nm.createNotificationChannel(channel);
            }
        }
    }

    private void acquireBoundedWakeLock() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && (wakeLock == null || !wakeLock.isHeld())) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Vade:OfflineIndexingWakeLock");
                wakeLock.setReferenceCounted(false);
                // Hard 30-minute safety ceiling so a wake lock can never leak indefinitely
                wakeLock.acquire(30L * 60L * 1000L);
            }
        } catch (Throwable ignored) {
            // Non-fatal if wake lock permission unavailable
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Throwable ignored) {
            // ignore
        }
    }

    private void stopSelfCleanly() {
        isRunning = false;
        releaseWakeLock();
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (Throwable ignored) {
            // ignore
        }
        stopSelf();
    }

    @Override
    public void onDestroy() {
        isRunning = false;
        releaseWakeLock();
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (Throwable ignored) {
            // ignore
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
