/**
 * On-Device Smart Medical Speech Engine.
 *
 * Coordinates:
 * - Native Android TextToSpeech (engine selection, installed device voices, pitch, speed, locale fallback)
 * - Web / PWA SpeechSynthesis (installed system voices, pitch, speed, locale fallback)
 * - Word-by-word progress emission for synced Word Glow highlighting
 * - OS Lock-Screen & Bluetooth MediaSession + Android foreground mediaPlayback lifecycle
 */

import {
  normalizeClinicalTextForSpeech,
  resolveChunkWordIndexAtCharOffset,
  resolveChunkWordIndexAtProgress,
  sliceSpeechChunkFromWord,
  type SpeechSentenceChunk,
} from './clinicalSpeechNormalizer';
import {
  isAndroidNativeTtsSupported,
  nativeStartMediaSession,
  nativeStartOrUpdateMediaSession,
  nativeStopMediaSession,
  nativeTtsGetCapabilities,
  nativeTtsOpenSettings,
  nativeTtsSetEngine,
  nativeTtsSpeak,
  nativeTtsStop,
  subscribeNativeTtsEvents,
} from './nativeTtsBridge';
import type { SpeechPreferences } from './speechPreferences';

export type SpeechEngineSource = 'device';
export type SpeechPlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused';

export interface SpeechMediaContext {
  title: string;
  subtitle: string;
}

export interface SpeechStatusSnapshot {
  status: SpeechPlaybackStatus;
  source: SpeechEngineSource | null;
  pageNumber: number | null;
  chunkIndex: number;
  wordIndex: number | null;
  fallbackNotice?: string;
}

export interface SpeechUnavailableInfo {
  platform: 'android' | 'web';
  needsTtsSetup: boolean;
  reason?: string;
  message: string;
}

export interface PlayChunkSequenceCallbacks {
  onStatusChange?: (snap: SpeechStatusSnapshot) => void;
  onWordChange?: (pageNumber: number, wordIndex: number) => void;
  onChunkStart?: (chunk: SpeechSentenceChunk, source: SpeechEngineSource) => void;
  onSequenceComplete?: () => void;
  onSpeechUnavailable?: (info: SpeechUnavailableInfo) => void;
  onRequestPrevTrack?: () => void;
  onRequestNextTrack?: () => void;
}

export interface DeviceVoiceOption {
  id: string;
  name: string;
  locale: string;
  label: string;
  languageLabel: string;
  requiresNetwork: boolean;
}

export interface DeviceTtsEngineOption {
  name: string;
  label: string;
  isDefault: boolean;
}

export interface DeviceSpeechCapabilities {
  platform: 'android' | 'web';
  available: boolean;
  needsTtsSetup: boolean;
  errorReason?: string;
  enginePackage: string | null;
  engines: DeviceTtsEngineOption[];
  voices: DeviceVoiceOption[];
  activeVoiceId: string | null;
  activeLocale: string | null;
}

export interface WebVoiceLike {
  voiceURI?: string;
  name: string;
  lang: string;
  localService?: boolean;
  default?: boolean;
}

function formatAndroidVoiceDisplayLabel(name: string, languageLabel: string, locale: string): string {
  const cleanLoc = locale || languageLabel || '';
  const suffix = cleanLoc ? ` (${cleanLoc})` : '';
  // Turn cryptic Google TTS names like "en-us-x-sfg-local" into readable tags while preserving uniqueness
  const cleanName = name
    .replace(/-local$/i, '')
    .replace(/-network$/i, ' · Online');
  if (cleanLoc && cleanName.toLowerCase().startsWith(cleanLoc.toLowerCase())) {
    return `${languageLabel || cleanLoc} · ${cleanName}`;
  }
  return `${cleanName}${suffix}`;
}

/**
 * Resolves the best Web SpeechSynthesis voice & BCP-47 language tag, falling back beyond US English
 * to device default locale, other English variants, or any installed voice.
 */
export function resolveWebSpeechVoiceAndLang<T extends WebVoiceLike>(
  voices: ReadonlyArray<T>,
  preferredVoiceId: string | null | undefined,
  navigatorLang?: string | null
): { voice: T | null; lang: string } {
  const cleanNavLang = (navigatorLang ?? '').trim();

  if (preferredVoiceId) {
    const exact = voices.find(
      (v) => (v.voiceURI && v.voiceURI === preferredVoiceId) || v.name === preferredVoiceId
    );
    if (exact) {
      return { voice: exact, lang: exact.lang || cleanNavLang || 'en-US' };
    }
  }

  if (voices.length === 0) {
    return { voice: null, lang: cleanNavLang || 'en-US' };
  }

  const candidates: string[] = [];
  if (cleanNavLang && /^en(?:-|$)/i.test(cleanNavLang)) {
    candidates.push(cleanNavLang);
  }
  candidates.push('en-US', 'en-GB', 'en-AU', 'en-CA', 'en-IN', 'en');
  if (cleanNavLang && !/^en(?:-|$)/i.test(cleanNavLang)) {
    candidates.push(cleanNavLang);
  }

  // Sort offline/local voices ahead of remote voices within same match tier
  const localFirst = [...voices].sort((a, b) => {
    const aLocal = a.localService !== false ? 0 : 1;
    const bLocal = b.localService !== false ? 0 : 1;
    if (aLocal !== bLocal) return aLocal - bLocal;
    if (a.default !== b.default) return a.default ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  for (const tag of candidates) {
    const lowerTag = tag.toLowerCase();
    const base = lowerTag.split('-')[0];
    const exactMatch = localFirst.find((v) => (v.lang ?? '').toLowerCase() === lowerTag);
    if (exactMatch) {
      return { voice: exactMatch, lang: exactMatch.lang || tag };
    }
    const prefixMatch = localFirst.find((v) => {
      const vl = (v.lang ?? '').toLowerCase();
      return vl === base || vl.startsWith(`${base}-`) || vl.startsWith(`${base}_`);
    });
    if (prefixMatch) {
      return { voice: prefixMatch, lang: prefixMatch.lang || tag };
    }
  }

  const defVoice = localFirst.find((v) => v.default) ?? localFirst[0];
  return {
    voice: defVoice ?? null,
    lang: defVoice?.lang || cleanNavLang || 'en-US',
  };
}

function listWebSpeechVoices(): DeviceVoiceOption[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  let raw: SpeechSynthesisVoice[] = [];
  try {
    raw = window.speechSynthesis.getVoices() ?? [];
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const navLang = (typeof navigator !== 'undefined' ? navigator.language : 'en-US') || 'en-US';
  const navBase = navLang.toLowerCase().split('-')[0];

  const unique: SpeechSynthesisVoice[] = [];
  for (const v of raw) {
    const id = v.voiceURI || v.name;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    unique.push(v);
  }

  unique.sort((a, b) => {
    const aLang = (a.lang || '').toLowerCase();
    const bLang = (b.lang || '').toLowerCase();
    const aPrio = aLang.startsWith('en') ? 0 : aLang.startsWith(navBase) ? 1 : 2;
    const bPrio = bLang.startsWith('en') ? 0 : bLang.startsWith(navBase) ? 1 : 2;
    if (aPrio !== bPrio) return aPrio - bPrio;
    if (a.localService !== b.localService) return a.localService ? -1 : 1;
    const langCmp = aLang.localeCompare(bLang);
    if (langCmp !== 0) return langCmp;
    return a.name.localeCompare(b.name);
  });

  return unique.map((v) => ({
    id: v.voiceURI || v.name,
    name: v.name,
    locale: v.lang || 'default',
    label: v.lang ? `${v.name} (${v.lang})` : v.name,
    languageLabel: v.lang || 'System Default',
    requiresNetwork: !v.localService,
  }));
}

/**
 * Fetches installed speech engines (Android) and installed device voices (Android or Web).
 */
export async function getDeviceSpeechCapabilities(): Promise<DeviceSpeechCapabilities> {
  if (isAndroidNativeTtsSupported()) {
    const nativeCaps = await nativeTtsGetCapabilities();
    if (!nativeCaps) {
      return {
        platform: 'android',
        available: false,
        needsTtsSetup: true,
        errorReason: 'missing_engine',
        enginePackage: null,
        engines: [],
        voices: [],
        activeVoiceId: null,
        activeLocale: null,
      };
    }
    return {
      platform: 'android',
      available: nativeCaps.available,
      needsTtsSetup: nativeCaps.needsTtsSetup,
      errorReason: nativeCaps.errorReason,
      enginePackage: nativeCaps.enginePackage ?? nativeCaps.defaultEnginePackage ?? null,
      engines: nativeCaps.engines,
      voices: nativeCaps.voices.map((v) => ({
        id: v.id,
        name: v.name,
        locale: v.locale,
        label: formatAndroidVoiceDisplayLabel(v.name, v.languageLabel, v.locale),
        languageLabel: v.languageLabel || v.locale,
        requiresNetwork: v.requiresNetwork,
      })),
      activeVoiceId: nativeCaps.activeVoiceId ?? null,
      activeLocale: nativeCaps.activeLocale ?? null,
    };
  }

  const supported = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const webVoices = listWebSpeechVoices();
  const navLang = typeof navigator !== 'undefined' ? navigator.language : 'en-US';
  const picked = resolveWebSpeechVoiceAndLang(webVoices.map((v) => ({
    voiceURI: v.id,
    name: v.name,
    lang: v.locale,
    localService: !v.requiresNetwork,
  })), null, navLang);

  return {
    platform: 'web',
    available: supported,
    needsTtsSetup: !supported,
    errorReason: supported ? undefined : 'speech_synthesis_unsupported',
    enginePackage: null,
    engines: [],
    voices: webVoices,
    activeVoiceId: picked.voice?.voiceURI ?? picked.voice?.name ?? null,
    activeLocale: picked.lang,
  };
}

/**
 * Switches Android's active TextToSpeech engine package and refreshes capabilities.
 */
export async function setAndroidSpeechEngine(
  enginePackage: string | null
): Promise<DeviceSpeechCapabilities | null> {
  if (!isAndroidNativeTtsSupported()) return null;
  const nativeCaps = await nativeTtsSetEngine(enginePackage);
  if (!nativeCaps) return null;
  return {
    platform: 'android',
    available: nativeCaps.available,
    needsTtsSetup: nativeCaps.needsTtsSetup,
    errorReason: nativeCaps.errorReason,
    enginePackage: nativeCaps.enginePackage ?? nativeCaps.defaultEnginePackage ?? null,
    engines: nativeCaps.engines,
    voices: nativeCaps.voices.map((v) => ({
      id: v.id,
      name: v.name,
      locale: v.locale,
      label: formatAndroidVoiceDisplayLabel(v.name, v.languageLabel, v.locale),
      languageLabel: v.languageLabel || v.locale,
      requiresNetwork: v.requiresNetwork,
    })),
    activeVoiceId: nativeCaps.activeVoiceId ?? null,
    activeLocale: nativeCaps.activeLocale ?? null,
  };
}

/**
 * Opens Android system Text-to-Speech settings so the user can install or select an engine/voice pack.
 */
export async function openAndroidTtsSettings(): Promise<boolean> {
  return nativeTtsOpenSettings();
}

export function subscribeDeviceVoicesChanged(onVoicesChanged: () => void): () => void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return () => {};
  }
  const ss = window.speechSynthesis;
  const handler = () => onVoicesChanged();
  if (typeof ss.addEventListener === 'function') {
    ss.addEventListener('voiceschanged', handler);
    return () => {
      ss.removeEventListener('voiceschanged', handler);
    };
  }
  return () => {};
}

/**
 * Estimates device TTS utterance duration in milliseconds using expanded digit lengths,
 * spoken character density, punctuation pauses, playback speed, and adaptive voice rate scaling.
 */
export function estimateUtteranceDurationMs(
  text: string,
  rate: number,
  observedRateScale = 1.0
): number {
  const expanded = text.replace(/\d+(?:,\d{3})*(?:\.\d+)?/g, (numStr) => {
    const clean = numStr.replace(/[.,]/g, '');
    if (numStr.includes('.')) return 'x'.repeat(Math.max(12, 7 + clean.length * 4));
    if (clean.length <= 1) return 'xxxx';
    if (clean.length === 2) return 'xxxxxxxxxx';
    if (clean.length === 3) return 'xxxxxxxxxxxxxx';
    return 'x'.repeat(Math.min(26, 8 + clean.length * 4));
  });
  const spokenChars = expanded.replace(/[\s,.;:!?()[\]"'—–-]+/g, '').length;
  const clausePauses = (text.match(/[,;:—–]/g) ?? []).length;
  const sentencePauses = (text.match(/[.!?]/g) ?? []).length;
  const baseMs = (spokenChars / 14.8) * 1000 + clausePauses * 135 + sentencePauses * 185;
  const safeRate = Math.max(0.5, Math.min(2.5, rate));
  const safeScale = Math.max(0.6, Math.min(1.65, observedRateScale));
  return Math.max(420, Math.round((baseMs / safeRate) * safeScale));
}

let activeSessionStopFn: (() => void) | null = null;

export function stopAllActiveVadeSpeech(): void {
  if (activeSessionStopFn) {
    const fn = activeSessionStopFn;
    activeSessionStopFn = null;
    fn();
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore
    }
  }
  void nativeTtsStop();
  void nativeStopMediaSession();
}

function updateBrowserMediaSession(
  meta: SpeechMediaContext | undefined,
  playbackState: 'playing' | 'paused' | 'none',
  handlers?: {
    onPlay?: () => void;
    onPause?: () => void;
    onPrev?: () => void;
    onNext?: () => void;
    onStop?: () => void;
  }
): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  try {
    const ms = navigator.mediaSession;
    ms.playbackState = playbackState;
    if (meta && typeof MediaMetadata !== 'undefined') {
      ms.metadata = new MediaMetadata({
        title: meta.title || 'Vade Clinical Reader',
        artist: meta.subtitle || 'Smart Medical Voice',
        album: 'Vade Read Aloud',
      });
    }
    ms.setActionHandler('play', handlers?.onPlay ?? null);
    ms.setActionHandler('pause', handlers?.onPause ?? null);
    ms.setActionHandler('previoustrack', handlers?.onPrev ?? null);
    ms.setActionHandler('nexttrack', handlers?.onNext ?? null);
    ms.setActionHandler('stop', handlers?.onStop ?? null);
  } catch {
    // Ignore unsupported browser MediaSession action handlers
  }
}

export interface SpeechSessionHandle {
  pause: () => void;
  resume: () => void;
  stop: () => void;
  jumpToChunk: (chunkIndex: number) => void;
  updatePreferences: (nextPrefs: SpeechPreferences) => void;
  updateMediaContext: (meta: SpeechMediaContext) => void;
}

/**
 * Starts a managed multi-chunk on-device speech playback session with word-index tracking,
 * live rate/pitch/voice/engine switching, and OS media session integration.
 */
export function startHybridSpeechSession(params: {
  chunks: ReadonlyArray<SpeechSentenceChunk>;
  startChunkIndex?: number;
  prefs: SpeechPreferences;
  mediaContext?: SpeechMediaContext;
  callbacks?: PlayChunkSequenceCallbacks;
}): SpeechSessionHandle {
  // Ensure only one speech session produces audio at a time
  stopAllActiveVadeSpeech();

  let currentPrefs = params.prefs;
  let currentMedia: SpeechMediaContext = params.mediaContext ?? {
    title: 'Vade Clinical Reader',
    subtitle: 'Read Aloud',
  };
  const chunks = params.chunks;
  const callbacks = params.callbacks ?? {};

  let destroyed = false;
  let paused = false;
  let currentIdx = Math.max(0, Math.min(Math.max(0, chunks.length - 1), params.startChunkIndex ?? 0));
  let loopGeneration = 0;
  let progressIntervalId: number | null = null;
  let activeChunkAbort: (() => void) | null = null;
  let nativeSessionStarted = false;
  let nativeUnsub: (() => void) | null = null;
  let lastWordIdx: number | null = null;
  let pausedWordIdx: number | null = null;
  let pendingSliceWordIdx: number | null = null;
  let observedDeviceRateScale = 1.0;
  let notationDirty = false;

  const emitStatus = (
    status: SpeechPlaybackStatus,
    source: SpeechEngineSource | null,
    wordIndex: number | null,
    fallbackNotice?: string
  ) => {
    if (destroyed) return;
    const chunk = chunks[currentIdx];
    callbacks.onStatusChange?.({
      status,
      source,
      pageNumber: chunk?.pageNumber ?? null,
      chunkIndex: currentIdx,
      wordIndex,
      fallbackNotice,
    });
  };

  const cleanupCurrentPlayback = () => {
    if (progressIntervalId !== null && typeof window !== 'undefined') {
      window.clearInterval(progressIntervalId);
      progressIntervalId = null;
    }
    if (activeChunkAbort) {
      const fn = activeChunkAbort;
      activeChunkAbort = null;
      fn();
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    void nativeTtsStop();
  };

  const destroySession = () => {
    if (destroyed) return;
    destroyed = true;
    cleanupCurrentPlayback();
    if (nativeUnsub) {
      nativeUnsub();
      nativeUnsub = null;
    }
    if (nativeSessionStarted) {
      nativeSessionStarted = false;
      void nativeStopMediaSession();
    }
    updateBrowserMediaSession(undefined, 'none');
    callbacks.onStatusChange?.({
      status: 'idle',
      source: null,
      pageNumber: null,
      chunkIndex: 0,
      wordIndex: null,
    });
  };

  activeSessionStopFn = destroySession;

  const syncMediaTransport = (isPlaying: boolean) => {
    updateBrowserMediaSession(
      currentMedia,
      isPlaying ? 'playing' : 'paused',
      {
        onPlay: () => resume(),
        onPause: () => pause(),
        onPrev: () => {
          if (currentIdx > 0) {
            jumpToChunk(currentIdx - 1);
          } else {
            callbacks.onRequestPrevTrack?.();
          }
        },
        onNext: () => {
          if (currentIdx + 1 < chunks.length) {
            jumpToChunk(currentIdx + 1);
          } else {
            callbacks.onRequestNextTrack?.();
          }
        },
        onStop: () => destroySession(),
      }
    );
    if (isAndroidNativeTtsSupported()) {
      if (!nativeSessionStarted) {
        nativeSessionStarted = true;
        void nativeStartMediaSession({
          title: currentMedia.title,
          subtitle: currentMedia.subtitle,
          isPlaying,
        });
      } else {
        void nativeStartOrUpdateMediaSession({
          title: currentMedia.title,
          subtitle: currentMedia.subtitle,
          isPlaying,
        });
      }
    }
  };

  const buildAndroidUnavailableMessage = (reason?: string): string => {
    if (reason === 'missing_engine') {
      return 'No Android speech engine found. Open Android TTS settings to install or enable one.';
    }
    if (reason === 'missing_voice_data') {
      return 'No voice data installed for Android TTS. Open Android TTS settings to download a voice.';
    }
    return 'Android speech engine is not ready. Check Android TTS settings.';
  };

  const playDeviceVoiceChunk = (
    chunk: SpeechSentenceChunk,
    sessionRunToken: { cancelled: boolean }
  ): Promise<'completed' | 'cancelled' | 'unavailable'> => {
    const deviceSpoken = normalizeClinicalTextForSpeech(chunk.displayText, {
      expandClinicalNotation: currentPrefs.expandClinicalNotation,
      customRules: currentPrefs.customPronunciations,
    });
    const textToSpeak = deviceSpoken || chunk.spokenText;
    const baseDurationAtCurrentRate = estimateUtteranceDurationMs(
      textToSpeak,
      currentPrefs.rate,
      1.0
    );
    const estDurationMs = estimateUtteranceDurationMs(
      textToSpeak,
      currentPrefs.rate,
      observedDeviceRateScale
    );

    const recordCompletedDuration = (startedAtMs: number) => {
      if (startedAtMs <= 0 || sessionRunToken.cancelled) return;
      const actualMs = Date.now() - startedAtMs;
      if (actualMs >= 650 && baseDurationAtCurrentRate >= 650) {
        const measured = Math.max(0.65, Math.min(1.6, actualMs / baseDurationAtCurrentRate));
        observedDeviceRateScale = observedDeviceRateScale * 0.65 + measured * 0.35;
      }
    };

    // 1. Native Android TextToSpeech offline engine
    if (isAndroidNativeTtsSupported()) {
      return new Promise((resolve) => {
        const uttId = `vade_utt_${Date.now()}_${chunk.chunkIndex}`;
        let speechStartedAt = 0;
        let lastProgressAt = 0;
        let lastProgressChar = -1;
        let progressCount = 0;
        let hasReliableProgress = false;
        let settled = false;
        let startFallbackTimer: number | null = null;

        const finish = (res: 'completed' | 'cancelled' | 'unavailable') => {
          if (settled) return;
          settled = true;
          if (startFallbackTimer !== null && typeof window !== 'undefined') {
            window.clearTimeout(startFallbackTimer);
            startFallbackTimer = null;
          }
          if (progressIntervalId !== null && typeof window !== 'undefined') {
            window.clearInterval(progressIntervalId);
            progressIntervalId = null;
          }
          resolve(res);
        };

        activeChunkAbort = () => finish('cancelled');

        let unsubLocal: (() => void) | null = null;
        void subscribeNativeTtsEvents({
          onProgress: (ev) => {
            if (sessionRunToken.cancelled || ev.utteranceId !== uttId || settled) return;
            const now = Date.now();
            if (speechStartedAt === 0) {
              speechStartedAt = now;
            }
            if (ev.startChar > lastProgressChar) {
              lastProgressChar = ev.startChar;
            }
            progressCount += 1;
            lastProgressAt = now;
            if (ev.startChar > 0 || progressCount >= 2) {
              hasReliableProgress = true;
            }
            const wordIdx = resolveChunkWordIndexAtCharOffset(
              chunk,
              ev.startChar,
              textToSpeak.length
            );
            if (wordIdx !== lastWordIdx) {
              lastWordIdx = wordIdx;
              callbacks.onWordChange?.(chunk.pageNumber, wordIdx);
              emitStatus('playing', 'device', wordIdx);
            }
          },
          onDone: (ev) => {
            if (ev.utteranceId !== uttId) return;
            unsubLocal?.();
            if (sessionRunToken.cancelled) {
              finish('cancelled');
              return;
            }
            if (
              !ev.completed &&
              (ev.error === 'tts_init_failed' ||
                ev.error === 'missing_engine' ||
                ev.error === 'missing_voice_data' ||
                ev.error === 'init_failed')
            ) {
              callbacks.onSpeechUnavailable?.({
                platform: 'android',
                needsTtsSetup: true,
                reason: ev.error,
                message: buildAndroidUnavailableMessage(ev.error),
              });
              finish('unavailable');
              return;
            }
            recordCompletedDuration(speechStartedAt);
            finish('completed');
          },
        }).then((unsub) => {
          unsubLocal = unsub;
          if (settled || sessionRunToken.cancelled) unsub();
        });

        // Smooth timer fallback if device TTS engine omits onRangeStart or pauses callbacks
        if (typeof window !== 'undefined') {
          progressIntervalId = window.setInterval(() => {
            if (sessionRunToken.cancelled || settled || speechStartedAt === 0) return;
            const watchdogMs = Math.max(650, Math.round(900 / Math.max(0.5, currentPrefs.rate)));
            if (hasReliableProgress && Date.now() - lastProgressAt < watchdogMs) {
              return;
            }
            const elapsed = Date.now() - speechStartedAt;
            const ratio = Math.min(0.96, elapsed / estDurationMs);
            const wordIdx = resolveChunkWordIndexAtProgress(chunk, ratio);
            if (wordIdx !== lastWordIdx) {
              lastWordIdx = wordIdx;
              callbacks.onWordChange?.(chunk.pageNumber, wordIdx);
              emitStatus('playing', 'device', wordIdx);
            }
          }, 70);
        }

        void nativeTtsSpeak({
          utteranceId: uttId,
          text: textToSpeak,
          rate: currentPrefs.rate,
          pitch: currentPrefs.pitch,
          voiceId: currentPrefs.voiceId,
          enginePackage: currentPrefs.androidEnginePackage,
          title: currentMedia.title,
          subtitle: currentMedia.subtitle,
        }).then((speakResult) => {
          if (!speakResult.started && !settled) {
            unsubLocal?.();
            callbacks.onSpeechUnavailable?.({
              platform: 'android',
              needsTtsSetup: Boolean(speakResult.needsTtsSetup),
              reason: speakResult.errorReason,
              message: buildAndroidUnavailableMessage(speakResult.errorReason),
            });
            finish('unavailable');
            return;
          }
          if (!settled && speechStartedAt === 0 && typeof window !== 'undefined') {
            startFallbackTimer = window.setTimeout(() => {
              if (!settled && !sessionRunToken.cancelled && speechStartedAt === 0) {
                speechStartedAt = Date.now();
              }
            }, 140);
          }
        });
      });
    }

    // 2. Web / PWA SpeechSynthesis
    return new Promise((resolve) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        callbacks.onSpeechUnavailable?.({
          platform: 'web',
          needsTtsSetup: true,
          reason: 'speech_synthesis_unsupported',
          message: 'Speech synthesis is not supported by this browser.',
        });
        resolve('unavailable');
        return;
      }

      const utterance = new SpeechSynthesisUtterance(textToSpeak);
      utterance.rate = currentPrefs.rate;
      utterance.pitch = currentPrefs.pitch;

      try {
        const availableVoices = window.speechSynthesis.getVoices?.() ?? [];
        const navLang = typeof navigator !== 'undefined' ? navigator.language : 'en-US';
        const picked = resolveWebSpeechVoiceAndLang(availableVoices, currentPrefs.voiceId, navLang);
        if (picked.voice) {
          utterance.voice = picked.voice;
        }
        utterance.lang = picked.lang;
      } catch {
        // Use browser defaults when voice enumeration throws
      }

      let speechStartedAt = 0;
      let boundaryCount = 0;
      let lastBoundaryChar = -1;
      let lastBoundaryAt = 0;
      let hasReliableBoundary = false;
      let settled = false;
      let speakDelayTimer: number | null = null;
      let startFallbackTimer: number | null = null;

      const finish = (res: 'completed' | 'cancelled' | 'unavailable') => {
        if (settled) return;
        settled = true;
        if (speakDelayTimer !== null) {
          window.clearTimeout(speakDelayTimer);
          speakDelayTimer = null;
        }
        if (startFallbackTimer !== null) {
          window.clearTimeout(startFallbackTimer);
          startFallbackTimer = null;
        }
        if (progressIntervalId !== null) {
          window.clearInterval(progressIntervalId);
          progressIntervalId = null;
        }
        resolve(res);
      };

      activeChunkAbort = () => {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore
        }
        finish('cancelled');
      };

      utterance.onstart = () => {
        if (!sessionRunToken.cancelled && !settled) {
          speechStartedAt = Date.now();
        }
      };

      utterance.onboundary = (event) => {
        if (sessionRunToken.cancelled || settled) return;
        // Many voices fire a single 'sentence' boundary at charIndex=0; ignore non-word boundaries
        if (event.name && event.name !== 'word') return;
        const charIdx = typeof event.charIndex === 'number' ? event.charIndex : 0;
        const now = Date.now();
        if (speechStartedAt === 0) {
          speechStartedAt = now;
        }
        if (charIdx > lastBoundaryChar) {
          lastBoundaryChar = charIdx;
        }
        boundaryCount += 1;
        lastBoundaryAt = now;
        if (charIdx > 0 || boundaryCount >= 2) {
          hasReliableBoundary = true;
        }
        const wordIdx = resolveChunkWordIndexAtCharOffset(chunk, charIdx, textToSpeak.length);
        if (wordIdx !== lastWordIdx) {
          lastWordIdx = wordIdx;
          callbacks.onWordChange?.(chunk.pageNumber, wordIdx);
          emitStatus('playing', 'device', wordIdx);
        }
      };

      utterance.onend = () => {
        if (!sessionRunToken.cancelled) {
          recordCompletedDuration(speechStartedAt);
        }
        finish(sessionRunToken.cancelled ? 'cancelled' : 'completed');
      };
      utterance.onerror = () => {
        finish(sessionRunToken.cancelled ? 'cancelled' : 'completed');
      };

      progressIntervalId = window.setInterval(() => {
        if (sessionRunToken.cancelled || settled || speechStartedAt === 0) return;
        const watchdogMs = Math.max(650, Math.round(900 / Math.max(0.5, currentPrefs.rate)));
        if (hasReliableBoundary && Date.now() - lastBoundaryAt < watchdogMs) {
          return;
        }
        const elapsed = Date.now() - speechStartedAt;
        const ratio = Math.min(0.96, elapsed / estDurationMs);
        const wordIdx = resolveChunkWordIndexAtProgress(chunk, ratio);
        if (wordIdx !== lastWordIdx) {
          lastWordIdx = wordIdx;
          callbacks.onWordChange?.(chunk.pageNumber, wordIdx);
          emitStatus('playing', 'device', wordIdx);
        }
      }, 70);

      const triggerSpeak = () => {
        if (sessionRunToken.cancelled || settled) return;
        startFallbackTimer = window.setTimeout(() => {
          if (!settled && !sessionRunToken.cancelled && speechStartedAt === 0) {
            speechStartedAt = Date.now();
          }
        }, 350);
        try {
          window.speechSynthesis.speak(utterance);
        } catch {
          finish('completed');
        }
      };

      // Avoid Chromium speechSynthesis.cancel() immediately followed by speak() dropping utterance
      if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore
        }
        speakDelayTimer = window.setTimeout(triggerSpeak, 24);
      } else {
        triggerSpeak();
      }
    });
  };

  const runChunkLoop = async () => {
    const myGeneration = ++loopGeneration;
    while (!destroyed && !paused && myGeneration === loopGeneration && currentIdx < chunks.length) {
      const baseChunk = chunks[currentIdx];
      const sliceFromWord = pendingSliceWordIdx;
      pendingSliceWordIdx = null;
      const slicedOrBase =
        sliceFromWord !== null
          ? sliceSpeechChunkFromWord(baseChunk, sliceFromWord, {
              expandClinicalNotation: currentPrefs.expandClinicalNotation,
              customRules: currentPrefs.customPronunciations,
            }) ?? baseChunk
          : baseChunk;
      const effectiveChunk =
        notationDirty && slicedOrBase.displayText
          ? {
              ...slicedOrBase,
              spokenText:
                normalizeClinicalTextForSpeech(slicedOrBase.displayText, {
                  expandClinicalNotation: currentPrefs.expandClinicalNotation,
                  customRules: currentPrefs.customPronunciations,
                }) || slicedOrBase.spokenText,
            }
          : slicedOrBase;

      const runToken = { cancelled: false };
      const prevIdx = currentIdx;

      syncMediaTransport(true);
      lastWordIdx = effectiveChunk.startWordIndex;
      callbacks.onChunkStart?.(effectiveChunk, 'device');
      callbacks.onWordChange?.(effectiveChunk.pageNumber, effectiveChunk.startWordIndex);
      emitStatus('playing', 'device', effectiveChunk.startWordIndex);

      const outcome = await playDeviceVoiceChunk(effectiveChunk, runToken);

      if (outcome === 'unavailable') {
        destroySession();
        return;
      }

      if (destroyed || paused || myGeneration !== loopGeneration || outcome === 'cancelled') {
        break;
      }
      if (currentIdx === prevIdx) {
        currentIdx += 1;
      }
    }

    if (!destroyed && !paused && myGeneration === loopGeneration && currentIdx >= chunks.length) {
      callbacks.onSequenceComplete?.();
    }
  };

  if (isAndroidNativeTtsSupported()) {
    void subscribeNativeTtsEvents({
      onMediaAction: ({ action }) => {
        if (destroyed) return;
        if (action === 'pause') pause();
        else if (action === 'play') resume();
        else if (action === 'stop') destroySession();
        else if (action === 'prev') {
          if (currentIdx > 0) jumpToChunk(currentIdx - 1);
          else callbacks.onRequestPrevTrack?.();
        } else if (action === 'next') {
          if (currentIdx + 1 < chunks.length) jumpToChunk(currentIdx + 1);
          else callbacks.onRequestNextTrack?.();
        }
      },
    }).then((unsub) => {
      if (destroyed) unsub();
      else nativeUnsub = unsub;
    });
  }

  const pause = () => {
    if (destroyed || paused) return;
    paused = true;
    pausedWordIdx = lastWordIdx;
    cleanupCurrentPlayback();
    syncMediaTransport(false);
    emitStatus('paused', 'device', lastWordIdx);
  };

  const resume = () => {
    if (destroyed || !paused) return;
    paused = false;
    pendingSliceWordIdx = pausedWordIdx;
    pausedWordIdx = null;
    syncMediaTransport(true);
    void runChunkLoop();
  };

  const jumpToChunk = (targetChunkIndex: number) => {
    if (destroyed || chunks.length === 0) return;
    currentIdx = Math.max(0, Math.min(chunks.length - 1, targetChunkIndex));
    pendingSliceWordIdx = null;
    pausedWordIdx = null;
    cleanupCurrentPlayback();
    if (paused) {
      paused = false;
    }
    void runChunkLoop();
  };

  const updatePreferences = (nextPrefs: SpeechPreferences) => {
    const prevPrefs = currentPrefs;
    const rateChanged = Math.abs(nextPrefs.rate - prevPrefs.rate) > 0.001;
    const pitchChanged = Math.abs(nextPrefs.pitch - prevPrefs.pitch) > 0.001;
    const voiceChanged = nextPrefs.voiceId !== prevPrefs.voiceId;
    const engineChanged = nextPrefs.androidEnginePackage !== prevPrefs.androidEnginePackage;
    const notationChanged =
      nextPrefs.expandClinicalNotation !== prevPrefs.expandClinicalNotation ||
      JSON.stringify(nextPrefs.customPronunciations) !==
        JSON.stringify(prevPrefs.customPronunciations);

    if (notationChanged) {
      notationDirty = true;
    }

    currentPrefs = nextPrefs;

    const shouldRestartChunk =
      !destroyed &&
      !paused &&
      (rateChanged || pitchChanged || voiceChanged || engineChanged || notationChanged);

    if (shouldRestartChunk) {
      const resumeWord = lastWordIdx ?? chunks[currentIdx]?.startWordIndex ?? null;
      cleanupCurrentPlayback();
      pendingSliceWordIdx = resumeWord;
      void runChunkLoop();
    }
  };

  const updateMediaContext = (meta: SpeechMediaContext) => {
    currentMedia = meta;
    if (!paused && !destroyed) {
      syncMediaTransport(true);
    }
  };

  // Start immediately
  if (chunks.length === 0) {
    callbacks.onSequenceComplete?.();
  } else {
    void runChunkLoop();
  }

  return {
    pause,
    resume,
    stop: destroySession,
    jumpToChunk,
    updatePreferences,
    updateMediaContext,
  };
}

const MAX_PASSAGE_SEGMENT_CHARS = 240;

/**
 * Splits arbitrary clinical prose (including long bullet lists or tables without periods)
 * into sentence- or clause-bounded chunks within the TTS engine's length budget.
 */
export function splitTextIntoSpeechSegments(
  rawText: string,
  maxChars: number = MAX_PASSAGE_SEGMENT_CHARS
): string[] {
  const cleaned = rawText.replace(/\u00A0/g, ' ').replace(/\r?\n+/g, '\n').trim();
  if (!cleaned) return [];

  const paragraphLines = cleaned
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const sentenceUnits: string[] = [];
  for (const line of paragraphLines) {
    for (const piece of line.split(/(?<=[.!?])\s+/)) {
      const trimmed = piece.trim();
      if (trimmed) sentenceUnits.push(trimmed);
    }
  }

  const out: string[] = [];
  for (const unit of sentenceUnits) {
    if (unit.length <= maxChars) {
      out.push(unit);
      continue;
    }
    const clauses = unit
      .split(/(?<=[,;:])\s+/)
      .map((c) => c.trim())
      .filter(Boolean);
    let bucket = '';
    for (const clause of clauses) {
      if (clause.length > maxChars) {
        if (bucket) {
          out.push(bucket);
          bucket = '';
        }
        const words = clause.split(/\s+/);
        let wordBucket = '';
        for (const word of words) {
          if (!wordBucket) {
            wordBucket = word;
          } else if (wordBucket.length + 1 + word.length <= maxChars) {
            wordBucket += ` ${word}`;
          } else {
            out.push(wordBucket);
            wordBucket = word;
          }
        }
        if (wordBucket) out.push(wordBucket);
        continue;
      }
      if (!bucket) {
        bucket = clause;
      } else if (bucket.length + 1 + clause.length <= maxChars) {
        bucket += ` ${clause}`;
      } else {
        out.push(bucket);
        bucket = clause;
      }
    }
    if (bucket) out.push(bucket);
  }
  return out;
}

/**
 * Convenience helper for single-passage or flashcard read-aloud (`Listen` button).
 */
export function speakClinicalPassage(params: {
  text: string;
  pageNumber?: number;
  prefs: SpeechPreferences;
  maskCloze?: boolean;
  mediaContext?: SpeechMediaContext;
  onStatusChange?: (snap: SpeechStatusSnapshot) => void;
  onSpeechUnavailable?: (info: SpeechUnavailableInfo) => void;
  onComplete?: () => void;
}): SpeechSessionHandle {
  const rawSentences = splitTextIntoSpeechSegments(params.text);

  const chunks: SpeechSentenceChunk[] = [];
  for (let i = 0; i < rawSentences.length; i++) {
    const raw = rawSentences[i];
    const spoken = normalizeClinicalTextForSpeech(raw, {
      expandClinicalNotation: params.prefs.expandClinicalNotation,
      customRules: params.prefs.customPronunciations,
      maskCloze: params.maskCloze,
    });
    if (!spoken) continue;
    const maskedRaw = params.maskCloze
      ? raw.replace(
          /\{\{c\d+::([^:}]+)(?:::([^}]+))?\}\}/gi,
          (_full, _ans, hint) => (hint ? `, blank (${String(hint).trim()}), ` : ', blank, ')
        )
      : raw.replace(/\{\{c\d+::([^:}]+)(?:::[^}]+)?\}\}/gi, '$1');
    chunks.push({
      chunkIndex: chunks.length,
      pageNumber: params.pageNumber ?? 1,
      displayText: maskedRaw,
      spokenText: spoken,
      startWordIndex: chunks.length,
      endWordIndex: chunks.length,
      wordWeights: [{ wordIndex: chunks.length, weight: Math.max(1, spoken.length) }],
    });
  }

  if (chunks.length === 0) {
    params.onComplete?.();
    return {
      pause: () => {},
      resume: () => {},
      stop: () => {},
      jumpToChunk: () => {},
      updatePreferences: () => {},
      updateMediaContext: () => {},
    };
  }

  return startHybridSpeechSession({
    chunks,
    prefs: params.prefs,
    mediaContext: params.mediaContext,
    callbacks: {
      onStatusChange: params.onStatusChange,
      onSpeechUnavailable: (info) => {
        params.onSpeechUnavailable?.(info);
        params.onComplete?.();
      },
      onSequenceComplete: () => {
        stopAllActiveVadeSpeech();
        params.onComplete?.();
      },
    },
  });
}
