package com.vade.clinicalreader;

import android.content.Context;
import android.content.Intent;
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
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Capacitor Plugin for Offline Android TextToSpeech + Lock-Screen MediaSession.
 *
 * Supports:
 * - Selecting among installed Android TTS engines (Google TTS, Samsung TTS, RHVoice, eSpeak, etc.)
 * - Listing and applying installed device voices + pitch & playback speed controls
 * - Multi-tier locale fallback beyond US English (device default, en-GB/AU/IN/CA, any available voice)
 * - Opening Android Text-to-Speech system settings directly when no usable voice/engine is ready
 * - Real-time word-range progress (`ttsProgress`), completion (`ttsDone`), and media controls (`mediaAction`)
 */
@CapacitorPlugin(name = "NativeTts")
public class NativeTtsPlugin extends Plugin {

    private static volatile WeakReference<NativeTtsPlugin> activePluginRef =
        new WeakReference<>(null);

    private static final long INIT_WAIT_TIMEOUT_MS = 2500L;
    private static final int MAX_VOICES_TO_EXPOSE = 300;

    private final Object ttsLock = new Object();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final List<PluginCall> pendingCapabilityCalls = new ArrayList<>();

    private TextToSpeech tts;
    private int initGeneration = 0;
    private volatile boolean ttsInitialized = false;
    private volatile boolean ttsAvailable = false;
    private volatile boolean needsTtsSetup = false;
    private volatile String lastErrorReason = null;
    private String requestedEnginePackage = null;
    private String activeVoiceId = null;
    private String activeLocaleTag = null;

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
        initTextToSpeech(null, false);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        // If TTS previously needed setup, re-probe when user returns from Android TTS Settings
        boolean shouldReprobe;
        synchronized (ttsLock) {
            shouldReprobe = ttsInitialized && !ttsAvailable;
        }
        if (shouldReprobe) {
            initTextToSpeech(requestedEnginePackage, true);
        }
    }

    private static String normalizeOptionalString(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private void initTextToSpeech(String engineOverride, boolean forceReinit) {
        TextToSpeech oldTtsToShutdown = null;
        int myGeneration;
        String targetEngine;

        synchronized (ttsLock) {
            String normalizedEngine = normalizeOptionalString(engineOverride);
            boolean engineChanged = engineOverride != null
                && ((normalizedEngine == null && requestedEnginePackage != null)
                    || (normalizedEngine != null && !normalizedEngine.equals(requestedEnginePackage)));

            if (tts != null && !forceReinit && !engineChanged) {
                return;
            }

            if (engineOverride != null) {
                requestedEnginePackage = normalizedEngine;
            }
            targetEngine = requestedEnginePackage;

            oldTtsToShutdown = tts;
            tts = null;
            initGeneration += 1;
            myGeneration = initGeneration;
            ttsInitialized = false;
            ttsAvailable = false;
            needsTtsSetup = false;
            lastErrorReason = null;
        }

        if (oldTtsToShutdown != null) {
            try {
                oldTtsToShutdown.stop();
                oldTtsToShutdown.shutdown();
            } catch (Throwable ignored) {
                // Ignore cleanup failure
            }
        }

        try {
            Context appCtx = getContext().getApplicationContext();
            TextToSpeech.OnInitListener listener = status -> onTtsEngineInitialized(myGeneration, status);
            TextToSpeech created = targetEngine != null
                ? new TextToSpeech(appCtx, listener, targetEngine)
                : new TextToSpeech(appCtx, listener);
            synchronized (ttsLock) {
                if (myGeneration == initGeneration) {
                    tts = created;
                } else {
                    try {
                        created.shutdown();
                    } catch (Throwable ignored) {
                        // Ignore stale instance
                    }
                }
            }
        } catch (Throwable err) {
            synchronized (ttsLock) {
                if (myGeneration == initGeneration) {
                    ttsInitialized = true;
                    ttsAvailable = false;
                    needsTtsSetup = true;
                    lastErrorReason = "missing_engine";
                }
            }
            flushPendingCapabilityCalls();
        }
    }

    private void onTtsEngineInitialized(int generation, int status) {
        String queuedId = null;
        String queuedText = null;
        float queuedRate = 1.0f;
        float queuedPitch = 1.0f;
        String queuedVoiceId = null;
        String failedPendingId = null;
        String failedReason = null;
        boolean canSpeakNow = false;

        synchronized (ttsLock) {
            if (generation != initGeneration) {
                return;
            }
            ttsInitialized = true;
            if (status == TextToSpeech.SUCCESS && tts != null) {
                configureProgressListener(tts);
                boolean configured = configureLanguageAndVoiceLocked(tts, pendingVoiceId);
                ttsAvailable = configured;
                needsTtsSetup = !configured;
                if (!configured) {
                    List<TextToSpeech.EngineInfo> engines = safeGetEngines(tts);
                    lastErrorReason = engines.isEmpty() ? "missing_engine" : "missing_voice_data";
                } else {
                    lastErrorReason = null;
                }

                if (ttsAvailable && pendingText != null && pendingUtteranceId != null) {
                    queuedId = pendingUtteranceId;
                    queuedText = pendingText;
                    queuedRate = pendingRate;
                    queuedPitch = pendingPitch;
                    queuedVoiceId = pendingVoiceId;
                    canSpeakNow = true;
                } else if (!ttsAvailable && pendingUtteranceId != null) {
                    failedPendingId = pendingUtteranceId;
                    failedReason = lastErrorReason != null ? lastErrorReason : "tts_unavailable";
                }
                pendingUtteranceId = null;
                pendingText = null;
                pendingVoiceId = null;
            } else {
                ttsAvailable = false;
                needsTtsSetup = true;
                List<TextToSpeech.EngineInfo> engines = tts != null ? safeGetEngines(tts) : Collections.emptyList();
                lastErrorReason = engines.isEmpty() ? "missing_engine" : "init_failed";
                failedPendingId = pendingUtteranceId;
                failedReason = lastErrorReason;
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
            ev.put("error", failedReason != null ? failedReason : "tts_init_failed");
            notifyListeners("ttsDone", ev);
        }
    }

    private void configureProgressListener(TextToSpeech instance) {
        instance.setOnUtteranceProgressListener(new UtteranceProgressListener() {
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

    private static boolean isLanguageCodeUsable(int code) {
        return code >= TextToSpeech.LANG_AVAILABLE;
    }

    private boolean configureLanguageAndVoiceLocked(TextToSpeech instance, String preferredVoiceId) {
        if (instance == null) return false;

        // 1. Honor explicit user-selected Voice if installed and usable
        String cleanVoiceId = normalizeOptionalString(preferredVoiceId);
        if (cleanVoiceId != null) {
            try {
                Set<Voice> voices = instance.getVoices();
                if (voices != null) {
                    for (Voice v : voices) {
                        if (v != null && cleanVoiceId.equals(v.getName())) {
                            Locale vLoc = v.getLocale();
                            if (vLoc == null || isLanguageCodeUsable(instance.isLanguageAvailable(vLoc))) {
                                int res = instance.setVoice(v);
                                if (res == TextToSpeech.SUCCESS) {
                                    activeVoiceId = v.getName();
                                    activeLocaleTag = vLoc != null ? vLoc.toLanguageTag() : null;
                                    return true;
                                }
                            }
                        }
                    }
                }
            } catch (Throwable ignored) {
                // Fall through to multi-locale fallback
            }
        }

        // 2. Build ordered locale candidates: device default (if English) -> English variants -> device default -> any installed voice/language
        List<Locale> candidates = new ArrayList<>();
        Locale deviceDefault = Locale.getDefault();
        if (deviceDefault != null && "en".equalsIgnoreCase(deviceDefault.getLanguage())) {
            candidates.add(deviceDefault);
        }
        candidates.add(Locale.US);
        candidates.add(Locale.UK);
        candidates.add(Locale.CANADA);
        candidates.add(new Locale("en", "AU"));
        candidates.add(new Locale("en", "IN"));
        candidates.add(new Locale("en"));
        if (deviceDefault != null) {
            candidates.add(deviceDefault);
        }

        for (Locale loc : candidates) {
            if (loc == null) continue;
            try {
                int avail = instance.isLanguageAvailable(loc);
                if (isLanguageCodeUsable(avail)) {
                    int setRes = instance.setLanguage(loc);
                    if (isLanguageCodeUsable(setRes)) {
                        Voice currentVoice = safeGetCurrentVoice(instance);
                        activeVoiceId = currentVoice != null ? currentVoice.getName() : null;
                        activeLocaleTag = currentVoice != null && currentVoice.getLocale() != null
                            ? currentVoice.getLocale().toLanguageTag()
                            : loc.toLanguageTag();
                        return true;
                    }
                }
            } catch (Throwable ignored) {
                // Try next locale
            }
        }

        // 3. Fallback to engine's default voice if its locale works
        Voice defaultVoice = null;
        try {
            defaultVoice = instance.getDefaultVoice();
        } catch (Throwable ignored) {
            // Ignore
        }
        if (defaultVoice != null) {
            try {
                Locale vLoc = defaultVoice.getLocale();
                if (vLoc == null || isLanguageCodeUsable(instance.isLanguageAvailable(vLoc))) {
                    if (instance.setVoice(defaultVoice) == TextToSpeech.SUCCESS) {
                        activeVoiceId = defaultVoice.getName();
                        activeLocaleTag = vLoc != null ? vLoc.toLanguageTag() : null;
                        return true;
                    }
                }
            } catch (Throwable ignored) {
                // Continue
            }
        }

        // 4. Fallback to ANY installed usable voice (prefer offline non-network voice first)
        List<Voice> usableVoices = safeGetSortedVoices(instance);
        for (Voice v : usableVoices) {
            try {
                if (instance.setVoice(v) == TextToSpeech.SUCCESS) {
                    activeVoiceId = v.getName();
                    activeLocaleTag = v.getLocale() != null ? v.getLocale().toLanguageTag() : null;
                    return true;
                }
            } catch (Throwable ignored) {
                // Continue
            }
        }

        // 5. Fallback to ANY available language reported by the engine
        try {
            Set<Locale> availableLangs = instance.getAvailableLanguages();
            if (availableLangs != null) {
                for (Locale loc : availableLangs) {
                    if (loc == null) continue;
                    int setRes = instance.setLanguage(loc);
                    if (isLanguageCodeUsable(setRes)) {
                        Voice currentVoice = safeGetCurrentVoice(instance);
                        activeVoiceId = currentVoice != null ? currentVoice.getName() : null;
                        activeLocaleTag = loc.toLanguageTag();
                        return true;
                    }
                }
            }
        } catch (Throwable ignored) {
            // Ignore
        }

        activeVoiceId = null;
        activeLocaleTag = null;
        return false;
    }

    private static Voice safeGetCurrentVoice(TextToSpeech instance) {
        try {
            return instance.getVoice();
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static List<TextToSpeech.EngineInfo> safeGetEngines(TextToSpeech instance) {
        if (instance == null) return Collections.emptyList();
        try {
            List<TextToSpeech.EngineInfo> raw = instance.getEngines();
            return raw != null ? raw : Collections.emptyList();
        } catch (Throwable ignored) {
            return Collections.emptyList();
        }
    }

    private static List<Voice> safeGetSortedVoices(TextToSpeech instance) {
        if (instance == null) return Collections.emptyList();
        Set<Voice> rawVoices;
        try {
            rawVoices = instance.getVoices();
        } catch (Throwable ignored) {
            return Collections.emptyList();
        }
        if (rawVoices == null || rawVoices.isEmpty()) {
            return Collections.emptyList();
        }

        Locale defLocale = Locale.getDefault();
        String defLang = defLocale != null ? defLocale.getLanguage() : "en";

        List<Voice> filtered = new ArrayList<>();
        Set<String> seenNames = new HashSet<>();
        for (Voice v : rawVoices) {
            if (v == null || v.getName() == null || !seenNames.add(v.getName())) continue;
            Locale loc = v.getLocale();
            if (loc != null) {
                try {
                    if (!isLanguageCodeUsable(instance.isLanguageAvailable(loc))) {
                        continue;
                    }
                } catch (Throwable ignored) {
                    continue;
                }
            }
            filtered.add(v);
        }

        Collections.sort(filtered, (a, b) -> {
            Locale la = a.getLocale();
            Locale lb = b.getLocale();
            String langA = la != null ? la.getLanguage() : "";
            String langB = lb != null ? lb.getLanguage() : "";

            // Prioritize English & device default language
            int prioA = "en".equalsIgnoreCase(langA) ? 0 : (defLang.equalsIgnoreCase(langA) ? 1 : 2);
            int prioB = "en".equalsIgnoreCase(langB) ? 0 : (defLang.equalsIgnoreCase(langB) ? 1 : 2);
            if (prioA != prioB) return Integer.compare(prioA, prioB);

            // Offline voices ahead of network-only voices
            if (a.isNetworkConnectionRequired() != b.isNetworkConnectionRequired()) {
                return a.isNetworkConnectionRequired() ? 1 : -1;
            }

            // US/UK/Default country near top among English voices
            String tagA = la != null ? la.toLanguageTag() : "";
            String tagB = lb != null ? lb.toLanguageTag() : "";
            int tagCmp = tagA.compareToIgnoreCase(tagB);
            if (tagCmp != 0) return tagCmp;

            int qCmp = Integer.compare(b.getQuality(), a.getQuality());
            if (qCmp != 0) return qCmp;

            return a.getName().compareToIgnoreCase(b.getName());
        });

        if (filtered.size() > MAX_VOICES_TO_EXPOSE) {
            return filtered.subList(0, MAX_VOICES_TO_EXPOSE);
        }
        return filtered;
    }

    private JSObject buildCapabilitiesPayload() {
        JSObject ret = new JSObject();
        JSArray enginesJson = new JSArray();
        JSArray voicesJson = new JSArray();

        boolean available;
        boolean setupNeeded;
        String errReason;
        String currentEnginePkg = null;
        String defaultEnginePkg = null;
        String curVoiceId;
        String curLocale;
        List<TextToSpeech.EngineInfo> engineInfos = Collections.emptyList();
        List<Voice> sortedVoices = Collections.emptyList();
        TextToSpeech localTts;

        synchronized (ttsLock) {
            localTts = tts;
            available = localTts != null && ttsInitialized && ttsAvailable;
            setupNeeded = needsTtsSetup;
            errReason = lastErrorReason;
            curVoiceId = activeVoiceId;
            curLocale = activeLocaleTag;
            currentEnginePkg = requestedEnginePackage;
        }

        if (localTts != null) {
            try {
                defaultEnginePkg = localTts.getDefaultEngine();
            } catch (Throwable ignored) {
                defaultEnginePkg = null;
            }
            if (currentEnginePkg == null) {
                currentEnginePkg = defaultEnginePkg;
            }
            engineInfos = safeGetEngines(localTts);
            sortedVoices = safeGetSortedVoices(localTts);
        }

        for (TextToSpeech.EngineInfo info : engineInfos) {
            if (info == null || info.name == null) continue;
            JSObject obj = new JSObject();
            obj.put("name", info.name);
            obj.put("label", info.label != null && !info.label.trim().isEmpty() ? info.label : info.name);
            obj.put("isDefault", info.name.equals(defaultEnginePkg));
            enginesJson.put(obj);
        }

        for (Voice v : sortedVoices) {
            Locale loc = v.getLocale();
            String locTag = loc != null ? loc.toLanguageTag() : "";
            String langLabel = loc != null ? loc.getDisplayName(Locale.getDefault()) : "Default";
            JSObject obj = new JSObject();
            obj.put("id", v.getName());
            obj.put("name", v.getName());
            obj.put("locale", locTag);
            obj.put("languageLabel", langLabel);
            obj.put("requiresNetwork", v.isNetworkConnectionRequired());
            obj.put("quality", v.getQuality());
            voicesJson.put(obj);
        }

        ret.put("available", available);
        ret.put("needsTtsSetup", setupNeeded);
        if (errReason != null) {
            ret.put("errorReason", errReason);
        }
        if (currentEnginePkg != null) {
            ret.put("enginePackage", currentEnginePkg);
        }
        if (defaultEnginePkg != null) {
            ret.put("defaultEnginePackage", defaultEnginePkg);
        }
        if (curVoiceId != null) {
            ret.put("activeVoiceId", curVoiceId);
        }
        if (curLocale != null) {
            ret.put("activeLocale", curLocale);
        }
        ret.put("engines", enginesJson);
        ret.put("voices", voicesJson);
        return ret;
    }

    private void resolveCapabilityCallWhenReady(PluginCall call) {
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
        }, INIT_WAIT_TIMEOUT_MS);
    }

    private void flushPendingCapabilityCalls() {
        List<PluginCall> toResolve;
        synchronized (ttsLock) {
            if (pendingCapabilityCalls.isEmpty()) return;
            toResolve = new ArrayList<>(pendingCapabilityCalls);
            pendingCapabilityCalls.clear();
        }
        JSObject payload = buildCapabilitiesPayload();
        for (PluginCall call : toResolve) {
            try {
                call.resolve(payload);
            } catch (Throwable ignored) {
                // Ignore stale bridge call
            }
        }
    }

    private boolean speakInternal(
        String utteranceId,
        String text,
        float rate,
        float pitch,
        String voiceId
    ) {
        TextToSpeech localTts;
        synchronized (ttsLock) {
            if (tts == null || !ttsAvailable) return false;
            localTts = tts;
            configureLanguageAndVoiceLocked(localTts, voiceId);
        }
        try {
            float safeRate = Math.max(0.5f, Math.min(2.5f, rate));
            float safePitch = Math.max(0.5f, Math.min(2.0f, pitch));
            localTts.setSpeechRate(safeRate);
            localTts.setPitch(safePitch);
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
        boolean shouldReprobe;
        synchronized (ttsLock) {
            shouldReprobe = tts == null || (ttsInitialized && !ttsAvailable);
        }
        if (shouldReprobe) {
            initTextToSpeech(requestedEnginePackage, true);
        }
        boolean available;
        boolean setupNeeded;
        String enginePkg = null;
        String errReason;
        synchronized (ttsLock) {
            available = tts != null && (!ttsInitialized || ttsAvailable);
            setupNeeded = needsTtsSetup;
            errReason = lastErrorReason;
            enginePkg = requestedEnginePackage;
            if (enginePkg == null && tts != null) {
                try {
                    enginePkg = tts.getDefaultEngine();
                } catch (Throwable ignored) {
                    enginePkg = null;
                }
            }
        }
        JSObject ret = new JSObject();
        ret.put("available", available);
        ret.put("needsTtsSetup", setupNeeded);
        if (errReason != null) {
            ret.put("errorReason", errReason);
        }
        if (enginePkg != null) {
            ret.put("enginePackage", enginePkg);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        boolean shouldReprobe;
        synchronized (ttsLock) {
            shouldReprobe = tts == null || (ttsInitialized && !ttsAvailable);
        }
        if (shouldReprobe) {
            initTextToSpeech(requestedEnginePackage, true);
        }
        resolveCapabilityCallWhenReady(call);
    }

    @PluginMethod
    public void setEngine(PluginCall call) {
        String nextEngine = normalizeOptionalString(call.getString("enginePackage", null));
        initTextToSpeech(nextEngine == null ? "" : nextEngine, true);
        resolveCapabilityCallWhenReady(call);
    }

    @PluginMethod
    public void openTtsSettings(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            JSObject ret = new JSObject();
            ret.put("opened", false);
            call.resolve(ret);
            return;
        }

        boolean opened = false;
        String[] actions = new String[] {
            "com.android.settings.TTS_SETTINGS",
            Settings.ACTION_ACCESSIBILITY_SETTINGS,
            Settings.ACTION_SETTINGS
        };
        for (String action : actions) {
            try {
                Intent intent = new Intent(action);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                opened = true;
                break;
            } catch (Throwable ignored) {
                // Try next settings target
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
        String voiceId = normalizeOptionalString(call.getString("voiceId", null));
        String enginePkg = call.hasOption("enginePackage")
            ? call.getString("enginePackage", "")
            : null;
        float rate = rawRate != null ? rawRate.floatValue() : 1.0f;
        float pitch = rawPitch != null ? rawPitch.floatValue() : 1.0f;

        if (text == null || text.trim().isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("needsTtsSetup", false);
            call.resolve(ret);
            return;
        }

        boolean shouldReinit;
        synchronized (ttsLock) {
            String normalizedRequested = normalizeOptionalString(enginePkg);
            boolean engineMismatch = enginePkg != null
                && ((normalizedRequested == null && requestedEnginePackage != null)
                    || (normalizedRequested != null && !normalizedRequested.equals(requestedEnginePackage)));
            shouldReinit = tts == null || engineMismatch || (ttsInitialized && !ttsAvailable);
        }
        if (shouldReinit) {
            initTextToSpeech(enginePkg, true);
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
            ret.put("needsTtsSetup", false);
            call.resolve(ret);
            return;
        }

        boolean started = speakInternal(utteranceId, text, rate, pitch, voiceId);
        JSObject ret = new JSObject();
        ret.put("started", started);
        ret.put("needsTtsSetup", !started && needsTtsSetup);
        if (!started && lastErrorReason != null) {
            ret.put("errorReason", lastErrorReason);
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
        TextToSpeech localTts;
        synchronized (ttsLock) {
            initGeneration += 1;
            pendingUtteranceId = null;
            pendingText = null;
            pendingVoiceId = null;
            ttsInitialized = false;
            ttsAvailable = false;
            localTts = tts;
            tts = null;
        }
        flushPendingCapabilityCalls();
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
