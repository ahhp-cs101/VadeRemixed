package com.vade.clinicalreader;

import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.lang.ref.WeakReference;
import java.util.Locale;

/**
 * Capacitor Plugin for Offline Android TextToSpeech + Lock-Screen MediaSession.
 *
 * Bridges native `android.speech.tts.TextToSpeech` word-range events (`ttsProgress`),
 * completion events (`ttsDone`), and background media actions (`mediaAction`) into Vade's
 * Hybrid Speech Engine.
 */
@CapacitorPlugin(name = "NativeTts")
public class NativeTtsPlugin extends Plugin {

    private static volatile WeakReference<NativeTtsPlugin> activePluginRef =
        new WeakReference<>(null);

    private final Object ttsLock = new Object();
    private TextToSpeech tts;
    private volatile boolean ttsInitialized = false;
    private volatile boolean ttsAvailable = false;

    private String pendingUtteranceId = null;
    private String pendingText = null;
    private float pendingRate = 1.0f;

    public static void emitMediaActionFromService(String action) {
        NativeTtsPlugin plugin = activePluginRef.get();
        if (plugin == null || action == null) return;
        JSObject payload = new JSObject();
        payload.put("action", action);
        plugin.notifyListeners("mediaAction", payload);
    }

    @Override
    public void load() {
        super.load();
        activePluginRef = new WeakReference<>(this);
        initTextToSpeech();
    }

    private void initTextToSpeech() {
        synchronized (ttsLock) {
            if (tts != null) return;
            ttsInitialized = false;
            ttsAvailable = false;
            try {
                tts = new TextToSpeech(getContext().getApplicationContext(), status -> {
                    String queuedId = null;
                    String queuedText = null;
                    float queuedRate = 1.0f;
                    String failedPendingId = null;
                    boolean canSpeakNow = false;

                    synchronized (ttsLock) {
                        ttsInitialized = true;
                        if (status == TextToSpeech.SUCCESS && tts != null) {
                            int langResult = tts.setLanguage(Locale.US);
                            boolean usOk = langResult != TextToSpeech.LANG_MISSING_DATA
                                && langResult != TextToSpeech.LANG_NOT_SUPPORTED;
                            if (!usOk) {
                                int defaultLangResult = tts.setLanguage(Locale.getDefault());
                                ttsAvailable = (defaultLangResult != TextToSpeech.LANG_MISSING_DATA
                                    && defaultLangResult != TextToSpeech.LANG_NOT_SUPPORTED)
                                    || (tts.getVoice() != null);
                            } else {
                                ttsAvailable = true;
                            }

                            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                                @Override
                                public void onStart(String utteranceId) {
                                    JSObject ev = new JSObject();
                                    ev.put("utteranceId", utteranceId);
                                    ev.put("startChar", 0);
                                    ev.put("endChar", 0);
                                    notifyListeners("ttsProgress", ev);
                                }

                                @Override
                                public void onRangeStart(
                                    String utteranceId,
                                    int start,
                                    int end,
                                    int frame
                                ) {
                                    JSObject ev = new JSObject();
                                    ev.put("utteranceId", utteranceId);
                                    ev.put("startChar", Math.max(0, start));
                                    ev.put("endChar", Math.max(start, end));
                                    notifyListeners("ttsProgress", ev);
                                }

                                @Override
                                public void onDone(String utteranceId) {
                                    JSObject ev = new JSObject();
                                    ev.put("utteranceId", utteranceId);
                                    ev.put("completed", true);
                                    notifyListeners("ttsDone", ev);
                                }

                                @Override
                                @Deprecated
                                public void onError(String utteranceId) {
                                    JSObject ev = new JSObject();
                                    ev.put("utteranceId", utteranceId);
                                    ev.put("completed", false);
                                    ev.put("error", "tts_error");
                                    notifyListeners("ttsDone", ev);
                                }

                                @Override
                                public void onError(String utteranceId, int errorCode) {
                                    JSObject ev = new JSObject();
                                    ev.put("utteranceId", utteranceId);
                                    ev.put("completed", false);
                                    ev.put("error", "tts_error_" + errorCode);
                                    notifyListeners("ttsDone", ev);
                                }

                                @Override
                                public void onStop(String utteranceId, boolean interrupted) {
                                    JSObject ev = new JSObject();
                                    ev.put("utteranceId", utteranceId);
                                    ev.put("completed", false);
                                    notifyListeners("ttsDone", ev);
                                }
                            });

                            if (ttsAvailable && pendingText != null && pendingUtteranceId != null) {
                                queuedId = pendingUtteranceId;
                                queuedText = pendingText;
                                queuedRate = pendingRate;
                                canSpeakNow = true;
                            } else if (!ttsAvailable && pendingUtteranceId != null) {
                                failedPendingId = pendingUtteranceId;
                            }
                            pendingUtteranceId = null;
                            pendingText = null;
                        } else {
                            ttsAvailable = false;
                            failedPendingId = pendingUtteranceId;
                            pendingUtteranceId = null;
                            pendingText = null;
                        }
                    }

                    if (canSpeakNow && queuedId != null && queuedText != null) {
                        boolean started = speakInternal(queuedId, queuedText, queuedRate);
                        if (!started) {
                            JSObject ev = new JSObject();
                            ev.put("utteranceId", queuedId);
                            ev.put("completed", false);
                            ev.put("error", "tts_speak_failed");
                            notifyListeners("ttsDone", ev);
                        }
                    } else if (failedPendingId != null) {
                        JSObject ev = new JSObject();
                        ev.put("utteranceId", failedPendingId);
                        ev.put("completed", false);
                        ev.put("error", "tts_init_failed");
                        notifyListeners("ttsDone", ev);
                    }
                });
            } catch (Throwable ignored) {
                ttsInitialized = true;
                ttsAvailable = false;
            }
        }
    }

    private boolean speakInternal(String utteranceId, String text, float rate) {
        TextToSpeech localTts;
        synchronized (ttsLock) {
            if (tts == null || !ttsAvailable) return false;
            localTts = tts;
        }
        try {
            float safeRate = Math.max(0.5f, Math.min(2.5f, rate));
            localTts.setSpeechRate(safeRate);
            Bundle params = new Bundle();
            params.putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, utteranceId);
            int res = localTts.speak(text, TextToSpeech.QUEUE_FLUSH, params, utteranceId);
            return res == TextToSpeech.SUCCESS;
        } catch (Throwable ignored) {
            return false;
        }
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        initTextToSpeech();
        boolean available;
        String enginePkg = null;
        synchronized (ttsLock) {
            available = tts != null && (!ttsInitialized || ttsAvailable);
            if (tts != null) {
                enginePkg = tts.getDefaultEngine();
            }
        }
        JSObject ret = new JSObject();
        ret.put("available", available);
        if (enginePkg != null) {
            ret.put("enginePackage", enginePkg);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void speak(PluginCall call) {
        String utteranceId = call.getString("utteranceId", "vade_utt_" + System.currentTimeMillis());
        String text = call.getString("text", "");
        Double rawRate = call.getDouble("rate", 1.0);
        float rate = rawRate != null ? rawRate.floatValue() : 1.0f;

        if (text == null || text.trim().isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            call.resolve(ret);
            return;
        }

        initTextToSpeech();

        boolean shouldQueuePending;
        synchronized (ttsLock) {
            if (!ttsInitialized) {
                pendingUtteranceId = utteranceId;
                pendingText = text;
                pendingRate = rate;
                shouldQueuePending = true;
            } else {
                shouldQueuePending = false;
            }
        }

        if (shouldQueuePending) {
            JSObject ret = new JSObject();
            ret.put("started", true);
            call.resolve(ret);
            return;
        }

        boolean started = speakInternal(utteranceId, text, rate);
        JSObject ret = new JSObject();
        ret.put("started", started);
        call.resolve(ret);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        TextToSpeech localTts;
        synchronized (ttsLock) {
            pendingUtteranceId = null;
            pendingText = null;
            localTts = tts;
        }
        if (localTts != null) {
            try {
                localTts.stop();
            } catch (Throwable ignored) {
                // Ignore
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void startMediaSession(PluginCall call) {
        String title = call.getString("title", "Vade Clinical Reader");
        String subtitle = call.getString("subtitle", "Read Aloud");
        Boolean isPlaying = call.getBoolean("isPlaying", true);
        VadeSpeechService.startOrUpdate(
            getContext(),
            title,
            subtitle,
            isPlaying != null ? isPlaying : true
        );
        call.resolve();
    }

    @PluginMethod
    public void updateMediaSession(PluginCall call) {
        String title = call.getString("title", "Vade Clinical Reader");
        String subtitle = call.getString("subtitle", "Read Aloud");
        Boolean isPlaying = call.getBoolean("isPlaying", false);
        VadeSpeechService.updateIfRunning(
            title,
            subtitle,
            isPlaying != null ? isPlaying : false
        );
        call.resolve();
    }

    @PluginMethod
    public void stopMediaSession(PluginCall call) {
        VadeSpeechService.stopServiceDirect(getContext());
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        activePluginRef = new WeakReference<>(null);
        TextToSpeech localTts;
        synchronized (ttsLock) {
            pendingUtteranceId = null;
            pendingText = null;
            ttsInitialized = false;
            ttsAvailable = false;
            localTts = tts;
            tts = null;
        }
        if (localTts != null) {
            try {
                localTts.stop();
                localTts.shutdown();
            } catch (Throwable ignored) {
                // Ignore
            }
        }
        VadeSpeechService.stopServiceDirect(getContext());
        super.handleOnDestroy();
    }
}
