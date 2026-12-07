package com.vade.clinicalreader;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import androidx.annotation.Nullable;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

/**
 * Vade v5.3.1 — Android Foreground Media Playback Service (`mediaPlayback`).
 *
 * Hosts an OS MediaSession + lock-screen / notification transport controls so
 * smart clinical read-aloud continues reliably when the screen locks or apps switch,
 * and responds cleanly to Bluetooth headset play/pause/skip and audio-focus changes.
 */
public class VadeSpeechService extends Service {

    public static final String CHANNEL_ID = "vade_speech_channel";
    public static final int NOTIFICATION_ID = 4201;

    public static final String ACTION_START_OR_UPDATE = "com.vade.clinicalreader.ACTION_SPEECH_UPDATE";
    public static final String ACTION_STOP_SERVICE = "com.vade.clinicalreader.ACTION_SPEECH_STOP";
    public static final String ACTION_CMD_PLAY = "com.vade.clinicalreader.ACTION_SPEECH_PLAY";
    public static final String ACTION_CMD_PAUSE = "com.vade.clinicalreader.ACTION_SPEECH_PAUSE";
    public static final String ACTION_CMD_NEXT = "com.vade.clinicalreader.ACTION_SPEECH_NEXT";
    public static final String ACTION_CMD_PREV = "com.vade.clinicalreader.ACTION_SPEECH_PREV";
    public static final String ACTION_CMD_STOP = "com.vade.clinicalreader.ACTION_SPEECH_CMD_STOP";

    public static final String EXTRA_TITLE = "extra_title";
    public static final String EXTRA_SUBTITLE = "extra_subtitle";
    public static final String EXTRA_IS_PLAYING = "extra_is_playing";

    private static volatile VadeSpeechService activeInstance = null;

    private MediaSession mediaSession;
    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;
    private PowerManager.WakeLock wakeLock;

    private String currentTitle = "Vade Clinical Reader";
    private String currentSubtitle = "Smart Medical Read Aloud";
    private boolean currentIsPlaying = false;
    private boolean foregroundStarted = false;

    private final AudioManager.OnAudioFocusChangeListener focusListener = focusChange -> {
        if (focusChange == AudioManager.AUDIOFOCUS_LOSS
            || focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            if (currentIsPlaying) {
                currentIsPlaying = false;
                releaseWakeLock();
                refreshMediaStateAndNotification();
                NativeTtsPlugin.emitMediaActionFromService("pause");
            }
        }
    };

    public static void startOrUpdate(
        Context context,
        String title,
        String subtitle,
        boolean isPlaying
    ) {
        if (context == null) return;
        VadeSpeechService inst = activeInstance;
        if (inst != null) {
            inst.applyMetadataUpdate(title, subtitle, isPlaying);
            return;
        }
        try {
            Intent intent = new Intent(context, VadeSpeechService.class);
            intent.setAction(ACTION_START_OR_UPDATE);
            intent.putExtra(EXTRA_TITLE, title);
            intent.putExtra(EXTRA_SUBTITLE, subtitle);
            intent.putExtra(EXTRA_IS_PLAYING, isPlaying);
            ContextCompat.startForegroundService(context, intent);
        } catch (Throwable ignored) {
            // Gracefully tolerate OEM background foreground restrictions
        }
    }

    public static void updateIfRunning(
        String title,
        String subtitle,
        boolean isPlaying
    ) {
        VadeSpeechService inst = activeInstance;
        if (inst != null) {
            inst.applyMetadataUpdate(title, subtitle, isPlaying);
        }
    }

    public static void stopServiceDirect(Context context) {
        VadeSpeechService inst = activeInstance;
        if (inst != null) {
            inst.stopSelfCleanly();
            return;
        }
        if (context != null) {
            try {
                context.stopService(new Intent(context, VadeSpeechService.class));
            } catch (Throwable ignored) {
                // Ignore
            }
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        activeInstance = this;
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        ensureNotificationChannel();
        initMediaSession();
    }

    private void initMediaSession() {
        mediaSession = new MediaSession(this, "VadeClinicalReadAloud");
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                currentIsPlaying = true;
                requestPlaybackAudioFocus();
                acquireBoundedWakeLock();
                refreshMediaStateAndNotification();
                NativeTtsPlugin.emitMediaActionFromService("play");
            }

            @Override
            public void onPause() {
                currentIsPlaying = false;
                abandonPlaybackAudioFocus();
                releaseWakeLock();
                refreshMediaStateAndNotification();
                NativeTtsPlugin.emitMediaActionFromService("pause");
            }

            @Override
            public void onSkipToNext() {
                NativeTtsPlugin.emitMediaActionFromService("next");
            }

            @Override
            public void onSkipToPrevious() {
                NativeTtsPlugin.emitMediaActionFromService("prev");
            }

            @Override
            public void onStop() {
                NativeTtsPlugin.emitMediaActionFromService("stop");
                stopSelfCleanly();
            }
        });
        mediaSession.setActive(true);
    }

    private void promoteToForegroundIfNeeded() {
        if (foregroundStarted) return;
        updateMediaSessionMetadataAndPlaybackState();
        Notification notification = buildNotification();
        try {
            int fgsType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                : 0;
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fgsType);
            foregroundStarted = true;
        } catch (Throwable ignored) {
            // Survive strict background launch edge cases gracefully
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            promoteToForegroundIfNeeded();
            stopSelfCleanly();
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_STOP_SERVICE.equals(action)) {
            promoteToForegroundIfNeeded();
            stopSelfCleanly();
            return START_NOT_STICKY;
        }
        if (ACTION_CMD_STOP.equals(action)) {
            promoteToForegroundIfNeeded();
            NativeTtsPlugin.emitMediaActionFromService("stop");
            stopSelfCleanly();
            return START_NOT_STICKY;
        }
        if (ACTION_CMD_PLAY.equals(action)) {
            currentIsPlaying = true;
            requestPlaybackAudioFocus();
            acquireBoundedWakeLock();
            promoteToForegroundIfNeeded();
            refreshMediaStateAndNotification();
            NativeTtsPlugin.emitMediaActionFromService("play");
            return START_NOT_STICKY;
        }
        if (ACTION_CMD_PAUSE.equals(action)) {
            currentIsPlaying = false;
            abandonPlaybackAudioFocus();
            releaseWakeLock();
            promoteToForegroundIfNeeded();
            refreshMediaStateAndNotification();
            NativeTtsPlugin.emitMediaActionFromService("pause");
            return START_NOT_STICKY;
        }
        if (ACTION_CMD_NEXT.equals(action)) {
            promoteToForegroundIfNeeded();
            NativeTtsPlugin.emitMediaActionFromService("next");
            return START_NOT_STICKY;
        }
        if (ACTION_CMD_PREV.equals(action)) {
            promoteToForegroundIfNeeded();
            NativeTtsPlugin.emitMediaActionFromService("prev");
            return START_NOT_STICKY;
        }

        String nextTitle = intent.getStringExtra(EXTRA_TITLE);
        String nextSubtitle = intent.getStringExtra(EXTRA_SUBTITLE);
        boolean nextPlaying = intent.getBooleanExtra(EXTRA_IS_PLAYING, true);
        if (nextTitle != null && !nextTitle.trim().isEmpty()) {
            currentTitle = nextTitle.trim();
        }
        if (nextSubtitle != null && !nextSubtitle.trim().isEmpty()) {
            currentSubtitle = nextSubtitle.trim();
        }
        currentIsPlaying = nextPlaying;
        if (currentIsPlaying) {
            requestPlaybackAudioFocus();
            acquireBoundedWakeLock();
        } else {
            abandonPlaybackAudioFocus();
            releaseWakeLock();
        }

        if (foregroundStarted) {
            refreshMediaStateAndNotification();
        } else {
            promoteToForegroundIfNeeded();
        }

        return START_NOT_STICKY;
    }

    private void applyMetadataUpdate(String title, String subtitle, boolean isPlaying) {
        if (title != null && !title.trim().isEmpty()) {
            currentTitle = title.trim();
        }
        if (subtitle != null && !subtitle.trim().isEmpty()) {
            currentSubtitle = subtitle.trim();
        }
        currentIsPlaying = isPlaying;
        if (isPlaying) {
            requestPlaybackAudioFocus();
            acquireBoundedWakeLock();
        } else {
            abandonPlaybackAudioFocus();
            releaseWakeLock();
        }
        refreshMediaStateAndNotification();
    }

    private void refreshMediaStateAndNotification() {
        updateMediaSessionMetadataAndPlaybackState();
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(NOTIFICATION_ID, buildNotification());
            }
        } catch (Throwable ignored) {
            // Non-fatal
        }
    }

    private void updateMediaSessionMetadataAndPlaybackState() {
        if (mediaSession == null) return;
        try {
            MediaMetadata metadata = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, currentTitle)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, currentSubtitle)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, "Vade Read Aloud")
                .build();
            mediaSession.setMetadata(metadata);

            long actions = PlaybackState.ACTION_PLAY
                | PlaybackState.ACTION_PAUSE
                | PlaybackState.ACTION_PLAY_PAUSE
                | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                | PlaybackState.ACTION_SKIP_TO_NEXT
                | PlaybackState.ACTION_STOP;
            int state = currentIsPlaying
                ? PlaybackState.STATE_PLAYING
                : PlaybackState.STATE_PAUSED;
            float speed = currentIsPlaying ? 1.0f : 0.0f;
            PlaybackState playbackState = new PlaybackState.Builder()
                .setActions(actions)
                .setState(state, PlaybackState.PLAYBACK_POSITION_UNKNOWN, speed)
                .build();
            mediaSession.setPlaybackState(playbackState);
        } catch (Throwable ignored) {
            // Ignore
        }
    }

    @SuppressWarnings("deprecation")
    private Notification buildNotification() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentPending = PendingIntent.getActivity(
            this,
            20,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        PendingIntent prevPending = buildServicePendingIntent(ACTION_CMD_PREV, 21);
        PendingIntent togglePending = buildServicePendingIntent(
            currentIsPlaying ? ACTION_CMD_PAUSE : ACTION_CMD_PLAY,
            22
        );
        PendingIntent nextPending = buildServicePendingIntent(ACTION_CMD_NEXT, 23);
        PendingIntent stopPending = buildServicePendingIntent(ACTION_CMD_STOP, 24);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);

        builder
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle(currentTitle)
            .setContentText(currentSubtitle)
            .setSubText("Vade Read Aloud")
            .setOngoing(currentIsPlaying)
            .setOnlyAlertOnce(true)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setContentIntent(contentPending)
            .addAction(
                new Notification.Action.Builder(
                    android.R.drawable.ic_media_previous,
                    "Previous",
                    prevPending
                ).build()
            )
            .addAction(
                new Notification.Action.Builder(
                    currentIsPlaying
                        ? android.R.drawable.ic_media_pause
                        : android.R.drawable.ic_media_play,
                    currentIsPlaying ? "Pause" : "Play",
                    togglePending
                ).build()
            )
            .addAction(
                new Notification.Action.Builder(
                    android.R.drawable.ic_media_next,
                    "Next",
                    nextPending
                ).build()
            )
            .addAction(
                new Notification.Action.Builder(
                    android.R.drawable.ic_menu_close_clear_cancel,
                    "Stop",
                    stopPending
                ).build()
            );

        if (mediaSession != null) {
            builder.setStyle(
                new Notification.MediaStyle()
                    .setMediaSession(mediaSession.getSessionToken())
                    .setShowActionsInCompactView(0, 1, 2)
            );
        }

        return builder.build();
    }

    private PendingIntent buildServicePendingIntent(String action, int requestCode) {
        Intent intent = new Intent(this, VadeSpeechService.class);
        intent.setAction(action);
        return PendingIntent.getService(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel existing = nm.getNotificationChannel(CHANNEL_ID);
            if (existing == null) {
                NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "Read Aloud Playback",
                    NotificationManager.IMPORTANCE_LOW
                );
                channel.setDescription("Lock-screen controls and continuous clinical textbook read-aloud.");
                channel.setShowBadge(false);
                channel.setSound(null, null);
                nm.createNotificationChannel(channel);
            }
        }
    }

    @SuppressWarnings("deprecation")
    private void requestPlaybackAudioFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (focusRequest == null) {
                    focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                        .setAudioAttributes(
                            new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_MEDIA)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build()
                        )
                        .setOnAudioFocusChangeListener(focusListener)
                        .build();
                }
                audioManager.requestAudioFocus(focusRequest);
            } else {
                audioManager.requestAudioFocus(
                    focusListener,
                    AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN
                );
            }
        } catch (Throwable ignored) {
            // Ignore
        }
    }

    @SuppressWarnings("deprecation")
    private void abandonPlaybackAudioFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (focusRequest != null) {
                    audioManager.abandonAudioFocusRequest(focusRequest);
                }
            } else {
                audioManager.abandonAudioFocus(focusListener);
            }
        } catch (Throwable ignored) {
            // Ignore
        }
    }

    private void acquireBoundedWakeLock() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && (wakeLock == null || !wakeLock.isHeld())) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Vade:SpeechPlaybackWakeLock");
                wakeLock.setReferenceCounted(false);
                // 60-minute safety cap so wake lock cannot stay pinned on unexpected kill
                wakeLock.acquire(60L * 60L * 1000L);
            }
        } catch (Throwable ignored) {
            // Non-fatal
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Throwable ignored) {
            // Ignore
        }
    }

    private void stopSelfCleanly() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        currentIsPlaying = false;
        abandonPlaybackAudioFocus();
        releaseWakeLock();
        try {
            if (mediaSession != null) {
                mediaSession.setActive(false);
                mediaSession.release();
                mediaSession = null;
            }
        } catch (Throwable ignored) {
            // Ignore
        }
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (Throwable ignored) {
            // Ignore
        }
        stopSelf();
    }

    @Override
    public void onDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        abandonPlaybackAudioFocus();
        releaseWakeLock();
        try {
            if (mediaSession != null) {
                mediaSession.setActive(false);
                mediaSession.release();
                mediaSession = null;
            }
        } catch (Throwable ignored) {
            // Ignore
        }
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (Throwable ignored) {
            // Ignore
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
