package com.vade.clinicalreader;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Capacitor Plugin for 100% Offline Android TextToSpeech + Lock-Screen MediaSession.
 *
 * Supports:
 * - Discovering & switching among installed Android TTS engines (Google, Samsung, SherpaTTS, RHVoice, eSpeak, etc.)
 * - Enumerating installed voices with offline/local indicators & selecting a preferred voice + pitch + rate
 * - Broad device locale fallback beyond Locale.US
 * - Opening system Android TTS Settings / Voice Data Installer when voice packs are missing
 * - UtteranceProgressListener word-range tracking (`ttsProgress`) & completion events (`ttsDone`)
 */
@CapacitorPlugin(name = "NativeTts")
public class NativeTtsPlugin extends Plugin {

    private static final long INIT_CALL_TIMEOUT_MS = 3000L;

    private static volatile WeakReference<NativeTtsPlugin> activePluginRef =
        new WeakReference<>(null);

    private final Object ttsLock = new Object();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final List<PluginCall> pendingCapabilityCalls = new ArrayList<>();

    private TextToSpeech tts;
    private int initGeneration = 0;
    private volatile boolean ttsInitialized = false;
    private volatile boolean ttsAvailable = false;
    private String requestedEnginePackage = null;
    private String activeEnginePackage = null;
    private String missingDataReason = null;
    private Voice defaultResolvedVoice = null;

    private String pendingUtteranceId = null;
    private String pendingText = null;
    private float pendingRate = 1.0f;
    private float pendingPitch = 1.0f;
    private String pendingVoiceId = null;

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
        initTextToSpeech(requestedEnginePackage);
    }

    private static String normalizeEnginePkg(String pkg) {
        if (pkg == null) return null;
        String trimmed = pkg.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private void initTextToSpeech(String enginePkg) {
        final String targetEngine = normalizeEnginePkg(enginePkg);
        TextToSpeech oldTtsToShutdown = null;
        final int myGen;

        synchronized (ttsLock) {
            boolean engineChanged = (targetEngine == null && requestedEnginePackage != null)
                || (targetEngine != null && !targetEngine.equals(requestedEnginePackage));
            if (tts != null && !engineChanged) {
                return;
            }
            if (tts != null) {
                oldTtsToShutdown = tts;
                tts = null;
            }
            requestedEnginePackage = targetEngine;
            activeEnginePackage = targetEngine;
            ttsInitialized = false;
            ttsAvailable = false;
            missingDataReason = null;
            defaultResolvedVoice = null;
            myGen = ++initGeneration;
        }

        if (oldTtsToShutdown != null) {
            try {
                oldTtsToShutdown.stop();
                oldTtsToShutdown.shutdown();
            } catch (Throwable ignored) {
                // Ignore cleanup error
            }
        }

        try {
            Context appCtx = getContext().getApplicationContext();
            TextToSpeech.OnInitListener listener = status -> handleTtsInitialized(myGen, status);
            TextToSpeech created = targetEngine != null
                ? new TextToSpeech(appCtx, listener, targetEngine)
                : new TextToSpeech(appCtx, listener);
            synchronized (ttsLock) {
                if (myGen == initGeneration) {
                    tts = created;
                } else {
                    try {
                        created.shutdown();
                    } catch (Throwable ignored) {
                        // Stale init
                    }
                }
            }
        } catch (Throwable err) {
            synchronized (ttsLock) {
                if (myGen == initGeneration) {
                    ttsInitialized = true;
                    ttsAvailable = false;
                    missingDataReason = "No system Text-to-Speech engine could be started on this device.";
                }
            }
            flushPendingCapabilityCalls();
        }
    }

    private void handleTtsInitialized(int myGen, int status) {
        String queuedId = null;
        String queuedText = null;
        float queuedRate = 1.0f;
        float queuedPitch = 1.0f;
        String queuedVoiceId = null;
        String failedPendingId = null;
        boolean canSpeakNow = false;

        synchronized (ttsLock) {
            if (myGen != initGeneration) return;
            ttsInitialized = true;

            if (status == TextToSpeech.SUCCESS && tts != null) {
                configureAudioAttributes(tts);
                activeEnginePackage = tts.getDefaultEngine();
                if (requestedEnginePackage != null) {
                    activeEnginePackage = requestedEnginePackage;
                }

                boolean langOk = configureLocaleAndVoiceFallback(tts);
                ttsAvailable = langOk;
                if (!langOk) {
                    missingDataReason = "Offline voice data is missing for this speech engine. Install or enable a voice in Android TTS settings.";
                } else {
                    missingDataReason = null;
                }

                attachProgressListener(tts);

                if (ttsAvailable && pendingText != null && pendingUtteranceId != null) {
                    queuedId = pendingUtteranceId;
                    queuedText = pendingText;
                    queuedRate = pendingRate;
                    queuedPitch = pendingPitch;
                    queuedVoiceId = pendingVoiceId;
                    canSpeakNow = true;
                } else if (!ttsAvailable && pendingUtteranceId != null) {
                    failedPendingId = pendingUtteranceId;
                }
                pendingUtteranceId = null;
                pendingText = null;
                pendingVoiceId = null;
            } else {
                ttsAvailable = false;
                missingDataReason = "Android Text-to-Speech engine failed to initialize. Check or switch your TTS engine in Android settings.";
                failedPendingId = pendingUtteranceId;
                pendingUtteranceId = null;
                pendingText = null;
                pendingVoiceId = null;
            }
        }

        flushPendingCapabilityCalls();

        if (canSpeakNow && queuedId != null && queuedText != null) {
            boolean started = speakInternal(queuedId, queuedText, queuedRate, queuedPitch, queuedVoiceId);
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
    }

    private void configureAudioAttributes(TextToSpeech engine) {
        try {
            engine.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            );
        } catch (Throwable ignored) {
            // Non-fatal on older OEM builds
        }
    }

    private static boolean isLangSupported(int result) {
        return result != TextToSpeech.LANG_MISSING_DATA && result != TextToSpeech.LANG_NOT_SUPPORTED;
    }

    private boolean configureLocaleAndVoiceFallback(TextToSpeech engine) {
        Locale deviceLocale = Locale.getDefault();
        List<Locale> candidates = new ArrayList<>();
        if (deviceLocale != null && "en".equalsIgnoreCase(deviceLocale.getLanguage())) {
            candidates.add(deviceLocale);
        }
        candidates.add(Locale.US);
        candidates.add(Locale.UK);
        candidates.add(Locale.CANADA);
        candidates.add(new Locale("en", "AU"));
        candidates.add(new Locale("en", "IN"));
        candidates.add(Locale.ENGLISH);
        if (deviceLocale != null && !"en".equalsIgnoreCase(deviceLocale.getLanguage())) {
            candidates.add(deviceLocale);
        }

        for (Locale loc : candidates) {
            if (loc == null) continue;
            try {
                if (isLangSupported(engine.setLanguage(loc))) {
                    Voice preferredOffline = pickBestVoiceForLocale(engine, loc.getLanguage());
                    if (preferredOffline != null) {
                        defaultResolvedVoice = preferredOffline;
                        engine.setVoice(preferredOffline);
                    } else {
                        defaultResolvedVoice = engine.getVoice();
                    }
                    return true;
                }
            } catch (Throwable ignored) {
                // Try next locale
            }
        }

        // Last resort: check any installed voice on the engine (prefer offline, prefer English)
        try {
            Set<Voice> voices = engine.getVoices();
            if (voices != null && !voices.isEmpty()) {
                Voice best = null;
                for (Voice v : voices) {
                    if (v == null || v.getLocale() == null) continue;
                    if (best == null) {
                        best = v;
                    }
                    boolean vEn = "en".equalsIgnoreCase(v.getLocale().getLanguage());
                    boolean bestEn = best.getLocale() != null && "en".equalsIgnoreCase(best.getLocale().getLanguage());
                    boolean vOffline = !v.isNetworkConnectionRequired();
                    boolean bestOffline = !best.isNetworkConnectionRequired();
                    if ((vEn && !bestEn) || (vEn == bestEn && vOffline && !bestOffline)) {
                        best = v;
                    }
                }
                if (best != null) {
                    engine.setVoice(best);
                    defaultResolvedVoice = best;
                    return true;
                }
            }
        } catch (Throwable ignored) {
            // Ignore
        }

        try {
            Voice fallback = engine.getDefaultVoice();
            if (fallback != null) {
                engine.setVoice(fallback);
                defaultResolvedVoice = fallback;
                return true;
            }
        } catch (Throwable ignored) {
            // Ignore
        }

        return false;
    }

    private Voice pickBestVoiceForLocale(TextToSpeech engine, String langCode) {
        try {
            Set<Voice> voices = engine.getVoices();
            if (voices == null || voices.isEmpty()) return null;
            Voice best = null;
            int bestScore = Integer.MIN_VALUE;
            for (Voice v : voices) {
                if (v == null || v.getLocale() == null) continue;
                if (langCode != null && !langCode.equalsIgnoreCase(v.getLocale().getLanguage())) continue;
                int score = 0;
                if (!v.isNetworkConnectionRequired()) score += 100;
                if (v.getQuality() >= Voice.QUALITY_HIGH) score += 20;
                else if (v.getQuality() >= Voice.QUALITY_NORMAL) score += 10;
                if (v.getFeatures() != null && v.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) {
                    score -= 200;
                }
                if (score > bestScore) {
                    bestScore = score;
                    best = v;
                }
            }
            return bestScore > -100 ? best : null;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private void attachProgressListener(TextToSpeech engine) {
        engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override
            public void onStart(String utteranceId) {
                JSObject ev = new JSObject();
                ev.put("utteranceId", utteranceId);
                ev.put("startChar", 0);
                ev.put("endChar", 0);
                notifyListeners("ttsProgress", ev);
            }

            @Override
            public void onRangeStart(String utteranceId, int start, int end, int frame) {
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
    }

    private boolean speakInternal(
        String utteranceId,
        String text,
        float rate,
        float pitch,
        String voiceId
    ) {
        TextToSpeech localTts;
        Voice fallbackVoice;
        synchronized (ttsLock) {
            if (tts == null || !ttsAvailable) return false;
            localTts = tts;
            fallbackVoice = defaultResolvedVoice;
        }
        try {
            if (voiceId != null && !voiceId.trim().isEmpty()) {
                Set<Voice> voices = localTts.getVoices();
                if (voices != null) {
                    for (Voice v : voices) {
                        if (v != null && voiceId.equals(v.getName())) {
                            localTts.setVoice(v);
                            break;
                        }
                    }
                }
            } else if (fallbackVoice != null) {
                localTts.setVoice(fallbackVoice);
            }

            float safeRate = Math.max(0.5f, Math.min(2.5f, rate));
            float safePitch = Math.max(0.5f, Math.min(2.0f, pitch));
            localTts.setSpeechRate(safeRate);
            localTts.setPitch(safePitch);

            String safeText = text;
            int maxLen = TextToSpeech.getMaxSpeechInputLength();
            if (maxLen > 0 && safeText.length() > maxLen) {
                safeText = safeText.substring(0, maxLen);
            }

            Bundle params = new Bundle();
            params.putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, utteranceId);
            int res = localTts.speak(safeText, TextToSpeech.QUEUE_FLUSH, params, utteranceId);
            return res == TextToSpeech.SUCCESS;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private JSObject buildCapabilitiesPayload() {
        JSObject ret = new JSObject();
        JSArray enginesArr = new JSArray();
        JSArray voicesArr = new JSArray();
        boolean available;
        String enginePkg;
        String defaultEnginePkg = null;
        String reason;
        TextToSpeech localTts;

        synchronized (ttsLock) {
            localTts = tts;
            available = localTts != null && ttsInitialized && ttsAvailable;
            enginePkg = activeEnginePackage;
            reason = missingDataReason;
        }

        if (localTts != null) {
            try {
                defaultEnginePkg = localTts.getDefaultEngine();
                if (enginePkg == null) {
                    enginePkg = defaultEnginePkg;
                }
                List<TextToSpeech.EngineInfo> engines = localTts.getEngines();
                if (engines != null) {
                    for (TextToSpeech.EngineInfo info : engines) {
                        if (info == null || info.name == null) continue;
                        JSObject engObj = new JSObject();
                        engObj.put("packageName", info.name);
                        engObj.put("label", info.label != null && !info.label.trim().isEmpty() ? info.label : info.name);
                        engObj.put("isDefault", info.name.equals(defaultEnginePkg));
                        enginesArr.put(engObj);
                    }
                }
            } catch (Throwable ignored) {
                // Ignore engine list failures
            }

            if (ttsInitialized && ttsAvailable) {
                try {
                    Set<Voice> voiceSet = localTts.getVoices();
                    Voice currentVoice = localTts.getVoice();
                    String currentVoiceName = currentVoice != null ? currentVoice.getName() : null;
                    if (voiceSet != null) {
                        List<Voice> sortedVoices = new ArrayList<>(voiceSet);
                        Collections.sort(sortedVoices, new Comparator<Voice>() {
                            @Override
                            public int compare(Voice a, Voice b) {
                                boolean aOff = !a.isNetworkConnectionRequired();
                                boolean bOff = !b.isNetworkConnectionRequired();
                                if (aOff != bOff) return aOff ? -1 : 1;
                                String aLang = a.getLocale() != null ? a.getLocale().toLanguageTag() : "";
                                String bLang = b.getLocale() != null ? b.getLocale().toLanguageTag() : "";
                                boolean aEn = aLang.toLowerCase(Locale.ROOT).startsWith("en");
                                boolean bEn = bLang.toLowerCase(Locale.ROOT).startsWith("en");
                                if (aEn != bEn) return aEn ? -1 : 1;
                                int langCmp = aLang.compareToIgnoreCase(bLang);
                                if (langCmp != 0) return langCmp;
                                return String.valueOf(a.getName()).compareToIgnoreCase(String.valueOf(b.getName()));
                            }
                        });

                        for (Voice v : sortedVoices) {
                            if (v == null || v.getName() == null) continue;
                            if (v.getFeatures() != null
                                && v.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) {
                                continue;
                            }
                            Locale vLoc = v.getLocale();
                            String langTag = vLoc != null ? vLoc.toLanguageTag() : "und";
                            String displayLang = vLoc != null ? vLoc.getDisplayName() : langTag;
                            String rawName = v.getName();
                            String cleanLabel = displayLang != null && !displayLang.isEmpty()
                                ? displayLang + " (" + rawName + ")"
                                : rawName;

                            JSObject vObj = new JSObject();
                            vObj.put("id", rawName);
                            vObj.put("name", cleanLabel);
                            vObj.put("lang", langTag);
                            vObj.put("isOffline", !v.isNetworkConnectionRequired());
                            vObj.put("isDefault", rawName.equals(currentVoiceName));
                            voicesArr.put(vObj);
                        }
                    }
                } catch (Throwable ignored) {
                    // Ignore voice enumeration errors on restricted OEM firmware
                }
            }
        }

        ret.put("available", available);
        if (enginePkg != null) {
            ret.put("enginePackage", enginePkg);
        }
        if (defaultEnginePkg != null) {
            ret.put("defaultEnginePackage", defaultEnginePkg);
        }
        if (reason != null && !available) {
            ret.put("missingDataReason", reason);
        }
        ret.put("engines", enginesArr);
        ret.put("voices", voicesArr);
        return ret;
    }

    private void flushPendingCapabilityCalls() {
        List<PluginCall> calls;
        synchronized (ttsLock) {
            if (pendingCapabilityCalls.isEmpty()) return;
            calls = new ArrayList<>(pendingCapabilityCalls);
            pendingCapabilityCalls.clear();
        }
        JSObject payload = buildCapabilitiesPayload();
        for (PluginCall call : calls) {
            call.resolve(payload);
        }
    }

    private void awaitInitAndResolveCapabilities(PluginCall call) {
        boolean readyNow;
        synchronized (ttsLock) {
            readyNow = ttsInitialized;
            if (!readyNow) {
                pendingCapabilityCalls.add(call);
            }
        }
        if (readyNow) {
            call.resolve(buildCapabilitiesPayload());
            return;
        }
        mainHandler.postDelayed(() -> {
            boolean removed;
            synchronized (ttsLock) {
                removed = pendingCapabilityCalls.remove(call);
            }
            if (removed) {
                call.resolve(buildCapabilitiesPayload());
            }
        }, INIT_CALL_TIMEOUT_MS);
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        initTextToSpeech(requestedEnginePackage);
        awaitInitAndResolveCapabilities(call);
    }

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        initTextToSpeech(requestedEnginePackage);
        awaitInitAndResolveCapabilities(call);
    }

    @PluginMethod
    public void setEngine(PluginCall call) {
        String enginePkg = normalizeEnginePkg(call.getString("enginePackage", null));
        initTextToSpeech(enginePkg);
        awaitInitAndResolveCapabilities(call);
    }

    @PluginMethod
    public void openTtsSettings(PluginCall call) {
        boolean opened = false;
        Context ctx = getContext();
        if (ctx != null) {
            try {
                Intent intent = new Intent("com.android.settings.TTS_SETTINGS");
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                opened = true;
            } catch (ActivityNotFoundException | SecurityException err) {
                try {
                    Intent fallback = new Intent(Settings.ACTION_SETTINGS);
                    fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(fallback);
                    opened = true;
                } catch (Throwable ignored) {
                    opened = false;
                }
            } catch (Throwable ignored) {
                opened = false;
            }
        }
        JSObject ret = new JSObject();
        ret.put("opened", opened);
        call.resolve(ret);
    }

    @PluginMethod
    public void installTtsData(PluginCall call) {
        boolean opened = false;
        Context ctx = getContext();
        String enginePkg;
        synchronized (ttsLock) {
            enginePkg = activeEnginePackage;
        }
        if (ctx != null) {
            try {
                Intent intent = new Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA);
                if (enginePkg != null && !enginePkg.isEmpty()) {
                    intent.setPackage(enginePkg);
                }
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                opened = true;
            } catch (Throwable firstErr) {
                try {
                    Intent generic = new Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA);
                    generic.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(generic);
                    opened = true;
                } catch (Throwable secondErr) {
                    try {
                        Intent settingsIntent = new Intent("com.android.settings.TTS_SETTINGS");
                        settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        ctx.startActivity(settingsIntent);
                        opened = true;
                    } catch (Throwable ignored) {
                        opened = false;
                    }
                }
            }
        }
        JSObject ret = new JSObject();
        ret.put("opened", opened);
        call.resolve(ret);
    }

    @PluginMethod
    public void speak(PluginCall call) {
        String utteranceId = call.getString("utteranceId", "vade_utt_" + System.currentTimeMillis());
        String text = call.getString("text", "");
        Double rawRate = call.getDouble("rate", 1.0);
        Double rawPitch = call.getDouble("pitch", 1.0);
        String voiceId = call.getString("voiceId", null);
        String enginePackage = normalizeEnginePkg(call.getString("enginePackage", null));
        float rate = rawRate != null ? rawRate.floatValue() : 1.0f;
        float pitch = rawPitch != null ? rawPitch.floatValue() : 1.0f;

        if (text == null || text.trim().isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            call.resolve(ret);
            return;
        }

        boolean engineDiffers;
        synchronized (ttsLock) {
            engineDiffers = (enginePackage == null && requestedEnginePackage != null)
                || (enginePackage != null && !enginePackage.equals(requestedEnginePackage));
        }
        if (engineDiffers || tts == null) {
            initTextToSpeech(enginePackage);
        }

        boolean shouldQueuePending;
        synchronized (ttsLock) {
            if (!ttsInitialized) {
                pendingUtteranceId = utteranceId;
                pendingText = text;
                pendingRate = rate;
                pendingPitch = pitch;
                pendingVoiceId = voiceId;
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

        boolean started = speakInternal(utteranceId, text, rate, pitch, voiceId);
        JSObject ret = new JSObject();
        ret.put("started", started);
        if (!started && missingDataReason != null) {
            ret.put("missingDataReason", missingDataReason);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        TextToSpeech localTts;
        synchronized (ttsLock) {
            pendingUtteranceId = null;
            pendingText = null;
            pendingVoiceId = null;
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
        mainHandler.removeCallbacksAndMessages(null);
        TextToSpeech localTts;
        synchronized (ttsLock) {
            pendingUtteranceId = null;
            pendingText = null;
            pendingVoiceId = null;
            pendingCapabilityCalls.clear();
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
