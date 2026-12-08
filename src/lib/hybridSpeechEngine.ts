/**
 * 100% Offline On-Device Medical Speech Engine.
 *
 * Coordinates:
 * - Native Android `android.speech.tts.TextToSpeech` (multi-engine, voice selection, pitch, rate, locale fallback)
 * - Cross-browser Web Speech API (`window.speechSynthesis`) with async voice loading, keepalive, & stalled-utterance recovery
 * - Word-by-word progress emission for synced Word Glow highlighting (native char offsets + adaptive timer fallback)
 * - OS Lock-Screen & Bluetooth MediaSession + Android foreground mediaPlayback lifecycle
 */

import {
  normalizeClinicalTextForSpeech,
  resolveChunkWordIndexAtCharOffset,
  resolveChunkWordIndexAtProgress,
  sliceSpeechChunkFromWord,
  type SpeechSentenceChunk,
} from './clinicalSpeechNormalizer';
import { markdownToSpeechText } from './clinicalMarkdown';
import {
  isAndroidNativeTtsSupported,
  nativeStartMediaSession,
  nativeStartOrUpdateMediaSession,
  nativeStopMediaSession,
  nativeTtsGetCapabilities,
  nativeTtsInstallData,
  nativeTtsOpenSettings,
  nativeTtsSetEngine,
  nativeTtsSpeak,
  nativeTtsStop,
  subscribeNativeTtsEvents,
} from './nativeTtsBridge';
import type { SpeechPreferences } from './speechPreferences';

export type SpeechEngineSource = 'android-native' | 'web-speech';
export type SpeechPlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused';

export interface SpeechMediaContext {
  title: string;
  subtitle: string;
}

export interface DeviceSpeechEngineOption {
  packageName: string;
  label: string;
  isDefault: boolean;
}

export interface DeviceSpeechVoiceOption {
  id: string;
  name: string;
  lang: string;
  isOffline: boolean;
  isDefault: boolean;
}

export interface DeviceSpeechCapabilities {
  platform: 'android-native' | 'web-speech' | 'unsupported';
  supported: boolean;
  available: boolean;
  enginePackage: string | null;
  defaultEnginePackage: string | null;
  missingDataReason?: string;
  engines: DeviceSpeechEngineOption[];
  voices: DeviceSpeechVoiceOption[];
}

export interface SpeechStatusSnapshot {
  status: SpeechPlaybackStatus;
  source: SpeechEngineSource | null;
  pageNumber: number | null;
  chunkIndex: number;
  wordIndex: number | null;
  fallbackNotice?: string;
  unavailableReason?: string;
  canOpenAndroidSettings?: boolean;
}

export interface PlayChunkSequenceCallbacks {
  onStatusChange?: (snap: SpeechStatusSnapshot) => void;
  onWordChange?: (pageNumber: number, wordIndex: number) => void;
  onChunkStart?: (chunk: SpeechSentenceChunk, source: SpeechEngineSource) => void;
  onSequenceComplete?: () => void;
  onRequestPrevTrack?: () => void;
  onRequestNextTrack?: () => void;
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
// Retain utterance reference while speaking so Chromium/WebKit GC never drops event handlers
let retainedWebUtterance: SpeechSynthesisUtterance | null = null;

export function stopAllActiveVadeSpeech(): void {
  if (activeSessionStopFn) {
    const fn = activeSessionStopFn;
    activeSessionStopFn = null;
    fn();
  }
  retainedWebUtterance = null;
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

function getSafeWebVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  const synth = window.speechSynthesis;
  if (!synth || typeof synth.getVoices !== 'function') return [];
  try {
    const list = synth.getVoices();
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function loadWebSpeechVoices(timeoutMs = 900): Promise<SpeechSynthesisVoice[]> {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  const synth = window.speechSynthesis;
  if (!synth || typeof synth.getVoices !== 'function') return [];

  const initial = getSafeWebVoices();
  if (initial.length > 0) return initial;

  return new Promise((resolve) => {
    let settled = false;
    let timerId: number | null = null;
    let pollId: number | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (timerId !== null) window.clearTimeout(timerId);
      if (pollId !== null) window.clearInterval(pollId);
      try {
        if (typeof synth.removeEventListener === 'function') {
          synth.removeEventListener('voiceschanged', onVoicesChanged);
        }
      } catch {
        // Ignore
      }
      resolve(getSafeWebVoices());
    };

    const onVoicesChanged = () => {
      if (getSafeWebVoices().length > 0) {
        finish();
      }
    };

    try {
      if (typeof synth.addEventListener === 'function') {
        synth.addEventListener('voiceschanged', onVoicesChanged);
      }
    } catch {
      // Ignore
    }

    pollId = window.setInterval(() => {
      if (getSafeWebVoices().length > 0) {
        finish();
      }
    }, 80);

    timerId = window.setTimeout(finish, timeoutMs);
  });
}

function sortWebVoices(voices: ReadonlyArray<SpeechSynthesisVoice>): SpeechSynthesisVoice[] {
  return [...voices].sort((a, b) => {
    const aOffline = a.localService ? 1 : 0;
    const bOffline = b.localService ? 1 : 0;
    if (aOffline !== bOffline) return bOffline - aOffline;

    const aEn = (a.lang || '').toLowerCase().startsWith('en') ? 1 : 0;
    const bEn = (b.lang || '').toLowerCase().startsWith('en') ? 1 : 0;
    if (aEn !== bEn) return bEn - aEn;

    const langCmp = (a.lang || '').localeCompare(b.lang || '');
    if (langCmp !== 0) return langCmp;
    return (a.name || '').localeCompare(b.name || '');
  });
}

export function resolveWebSpeechVoice(
  voices: ReadonlyArray<SpeechSynthesisVoice>,
  preferredVoiceId?: string | null
): SpeechSynthesisVoice | null {
  if (!voices || voices.length === 0) return null;
  if (preferredVoiceId) {
    const exact = voices.find(
      (v) => v.voiceURI === preferredVoiceId || v.name === preferredVoiceId
    );
    if (exact) return exact;
  }

  const navLang =
    typeof navigator !== 'undefined' && typeof navigator.language === 'string'
      ? navigator.language.toLowerCase()
      : '';
  const navBase = navLang.split('-')[0];

  const candidates: Array<(v: SpeechSynthesisVoice) => boolean> = [
    (v) => Boolean(v.localService) && navBase === 'en' && (v.lang || '').toLowerCase().startsWith(navLang),
    (v) => Boolean(v.localService) && (v.lang || '').toLowerCase().startsWith('en-us'),
    (v) => Boolean(v.localService) && (v.lang || '').toLowerCase().startsWith('en-gb'),
    (v) => Boolean(v.localService) && (v.lang || '').toLowerCase().startsWith('en'),
    (v) => Boolean(v.default),
    (v) => (v.lang || '').toLowerCase().startsWith('en'),
    (v) => Boolean(v.localService),
  ];

  for (const predicate of candidates) {
    const hit = voices.find(predicate);
    if (hit) return hit;
  }

  return voices[0] ?? null;
}

export async function getDeviceSpeechCapabilities(
  preferredAndroidEngine?: string | null
): Promise<DeviceSpeechCapabilities> {
  if (isAndroidNativeTtsSupported()) {
    const caps = preferredAndroidEngine !== undefined
      ? await nativeTtsSetEngine(preferredAndroidEngine)
      : await nativeTtsGetCapabilities();
    if (!caps) {
      return {
        platform: 'android-native',
        supported: true,
        available: false,
        enginePackage: null,
        defaultEnginePackage: null,
        missingDataReason: 'Android Text-to-Speech could not be reached.',
        engines: [],
        voices: [],
      };
    }
    return {
      platform: 'android-native',
      supported: true,
      available: caps.available,
      enginePackage: caps.enginePackage ?? null,
      defaultEnginePackage: caps.defaultEnginePackage ?? null,
      missingDataReason: caps.missingDataReason,
      engines: caps.engines,
      voices: caps.voices,
    };
  }

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    const rawVoices = await loadWebSpeechVoices(800);
    const sorted = sortWebVoices(rawVoices);
    const defaultVoice = resolveWebSpeechVoice(sorted, null);
    return {
      platform: 'web-speech',
      supported: true,
      available: true,
      enginePackage: null,
      defaultEnginePackage: null,
      engines: [],
      voices: sorted.map((v) => ({
        id: v.voiceURI || v.name,
        name: v.name || v.voiceURI,
        lang: v.lang || 'en',
        isOffline: Boolean(v.localService),
        isDefault: Boolean(defaultVoice && (v.voiceURI === defaultVoice.voiceURI || v.name === defaultVoice.name)),
      })),
    };
  }

  return {
    platform: 'unsupported',
    supported: false,
    available: false,
    enginePackage: null,
    defaultEnginePackage: null,
    missingDataReason: 'On-device speech synthesis is not supported in this browser or WebView.',
    engines: [],
    voices: [],
  };
}

export async function switchAndroidTtsEngine(
  enginePackage: string | null
): Promise<DeviceSpeechCapabilities> {
  if (!isAndroidNativeTtsSupported()) {
    return getDeviceSpeechCapabilities();
  }
  const caps = await nativeTtsSetEngine(enginePackage);
  if (!caps) {
    return getDeviceSpeechCapabilities();
  }
  return {
    platform: 'android-native',
    supported: true,
    available: caps.available,
    enginePackage: caps.enginePackage ?? null,
    defaultEnginePackage: caps.defaultEnginePackage ?? null,
    missingDataReason: caps.missingDataReason,
    engines: caps.engines,
    voices: caps.voices,
  };
}

export async function openAndroidTtsSettings(): Promise<boolean> {
  return nativeTtsOpenSettings();
}

export async function installAndroidTtsVoiceData(): Promise<boolean> {
  return nativeTtsInstallData();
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
        artist: meta.subtitle || 'Offline Clinical Voice',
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
 * Starts a managed multi-chunk 100% offline speech playback session with
 * native Android TextToSpeech or Web Speech Synthesis, word-index tracking,
 * live pitch/rate/voice switching, and OS media session integration.
 */
export function startOfflineSpeechSession(params: {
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
  let cachedWebVoices: SpeechSynthesisVoice[] | null = null;

  const activeSource: SpeechEngineSource = isAndroidNativeTtsSupported()
    ? 'android-native'
    : 'web-speech';

  const emitStatus = (
    status: SpeechPlaybackStatus,
    source: SpeechEngineSource | null,
    wordIndex: number | null,
    extra?: {
      fallbackNotice?: string;
      unavailableReason?: string;
      canOpenAndroidSettings?: boolean;
    }
  ) => {
    if (destroyed) return;
    const chunk = chunks[currentIdx];
    callbacks.onStatusChange?.({
      status,
      source,
      pageNumber: chunk?.pageNumber ?? null,
      chunkIndex: currentIdx,
      wordIndex,
      fallbackNotice: extra?.fallbackNotice,
      unavailableReason: extra?.unavailableReason,
      canOpenAndroidSettings: extra?.canOpenAndroidSettings,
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
    retainedWebUtterance = null;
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

  const playDeviceVoiceChunk = async (
    chunk: SpeechSentenceChunk,
    sessionRunToken: { cancelled: boolean }
  ): Promise<{ outcome: 'completed' | 'cancelled' | 'unavailable'; reason?: string; canOpenAndroidSettings?: boolean }> => {
    const deviceSpoken = normalizeClinicalTextForSpeech(chunk.displayText, {
      expandClinicalNotation: currentPrefs.expandClinicalNotation,
      customRules: currentPrefs.customPronunciations,
      targetEngine: 'device',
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
        let stallWatchdogTimer: number | null = null;
        let unsubLocal: (() => void) | null = null;

        const finish = (
          outcome: 'completed' | 'cancelled' | 'unavailable',
          reason?: string
        ) => {
          if (settled) return;
          settled = true;
          if (startFallbackTimer !== null && typeof window !== 'undefined') {
            window.clearTimeout(startFallbackTimer);
            startFallbackTimer = null;
          }
          if (stallWatchdogTimer !== null && typeof window !== 'undefined') {
            window.clearTimeout(stallWatchdogTimer);
            stallWatchdogTimer = null;
          }
          if (progressIntervalId !== null && typeof window !== 'undefined') {
            window.clearInterval(progressIntervalId);
            progressIntervalId = null;
          }
          unsubLocal?.();
          resolve({
            outcome,
            reason,
            canOpenAndroidSettings: outcome === 'unavailable',
          });
        };

        activeChunkAbort = () => finish('cancelled');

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
              emitStatus('playing', 'android-native', wordIdx);
            }
          },
          onDone: (ev) => {
            if (ev.utteranceId !== uttId) return;
            if (ev.error === 'tts_init_failed') {
              finish(
                sessionRunToken.cancelled ? 'cancelled' : 'unavailable',
                'Android offline voice data is missing or disabled for this speech engine.'
              );
              return;
            }
            if (!sessionRunToken.cancelled && ev.completed) {
              recordCompletedDuration(speechStartedAt);
            }
            finish(sessionRunToken.cancelled ? 'cancelled' : 'completed');
          },
        }).then((unsub) => {
          unsubLocal = unsub;
          if (settled || sessionRunToken.cancelled) unsub();
        });

        // Smooth timer fallback if OEM Android TTS engine omits onRangeStart or pauses callbacks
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
              emitStatus('playing', 'android-native', wordIdx);
            }
          }, 70);

          const maxStallMs = Math.max(12_000, Math.round(estDurationMs * 3.2));
          stallWatchdogTimer = window.setTimeout(() => {
            if (!settled && !sessionRunToken.cancelled) {
              finish('completed');
            }
          }, maxStallMs);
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
        }).then((res) => {
          if (!res.started && !settled) {
            finish(
              'unavailable',
              res.missingDataReason ||
                'Offline Text-to-Speech voice data is not ready on this Android device.'
            );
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

    // 2. Web / Desktop / iOS / Android Chrome Browser SpeechSynthesis driver
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return {
        outcome: 'unavailable',
        reason: 'On-device speech synthesis is not supported by this browser.',
        canOpenAndroidSettings: false,
      };
    }

    if (cachedWebVoices === null) {
      cachedWebVoices = await loadWebSpeechVoices(600);
      if (sessionRunToken.cancelled || destroyed) {
        return { outcome: 'cancelled' };
      }
    }

    return new Promise((resolve) => {
      const synth = window.speechSynthesis;
      const utterance = new SpeechSynthesisUtterance(textToSpeak);
      retainedWebUtterance = utterance;
      utterance.rate = currentPrefs.rate;
      utterance.pitch = currentPrefs.pitch;

      const matchedVoice = resolveWebSpeechVoice(
        cachedWebVoices && cachedWebVoices.length > 0 ? cachedWebVoices : getSafeWebVoices(),
        currentPrefs.voiceId
      );
      if (matchedVoice) {
        utterance.voice = matchedVoice;
        if (matchedVoice.lang) {
          utterance.lang = matchedVoice.lang;
        }
      } else {
        utterance.lang =
          typeof navigator !== 'undefined' && navigator.language
            ? navigator.language
            : 'en-US';
      }

      let speechStartedAt = 0;
      let boundaryCount = 0;
      let lastBoundaryChar = -1;
      let lastBoundaryAt = 0;
      let hasReliableBoundary = false;
      let settled = false;
      let speakDelayTimer: number | null = null;
      let startFallbackTimer: number | null = null;
      let stallWatchdogTimer: number | null = null;
      let keepAliveTicks = 0;

      const finish = (
        outcome: 'completed' | 'cancelled' | 'unavailable',
        reason?: string
      ) => {
        if (settled) return;
        settled = true;
        if (retainedWebUtterance === utterance) {
          retainedWebUtterance = null;
        }
        if (speakDelayTimer !== null) {
          window.clearTimeout(speakDelayTimer);
          speakDelayTimer = null;
        }
        if (startFallbackTimer !== null) {
          window.clearTimeout(startFallbackTimer);
          startFallbackTimer = null;
        }
        if (stallWatchdogTimer !== null) {
          window.clearTimeout(stallWatchdogTimer);
          stallWatchdogTimer = null;
        }
        if (progressIntervalId !== null) {
          window.clearInterval(progressIntervalId);
          progressIntervalId = null;
        }
        resolve({ outcome, reason, canOpenAndroidSettings: false });
      };

      activeChunkAbort = () => {
        try {
          synth.cancel();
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
          emitStatus('playing', 'web-speech', wordIdx);
        }
      };

      utterance.onend = () => {
        if (!sessionRunToken.cancelled) {
          recordCompletedDuration(speechStartedAt);
        }
        finish(sessionRunToken.cancelled ? 'cancelled' : 'completed');
      };

      utterance.onerror = (ev) => {
        const errCode = (ev as { error?: string } | undefined)?.error;
        if (sessionRunToken.cancelled || errCode === 'canceled' || errCode === 'interrupted') {
          finish('cancelled');
          return;
        }
        if (errCode === 'synthesis-unavailable' || errCode === 'audio-hardware' || errCode === 'not-allowed') {
          finish(
            'unavailable',
            errCode === 'not-allowed'
              ? 'Browser blocked audio playback. Tap Listen again or check site audio permissions.'
              : 'No offline device speech voice is available in this browser.'
          );
          return;
        }
        finish('completed');
      };

      progressIntervalId = window.setInterval(() => {
        if (sessionRunToken.cancelled || settled || speechStartedAt === 0) return;

        // Chrome desktop 15-second pause bug keepalive
        keepAliveTicks += 1;
        if (
          keepAliveTicks % 140 === 0 &&
          !paused &&
          typeof synth.resume === 'function' &&
          synth.paused
        ) {
          try {
            synth.resume();
          } catch {
            // Ignore
          }
        }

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
          emitStatus('playing', 'web-speech', wordIdx);
        }
      }, 70);

      const triggerSpeak = () => {
        if (sessionRunToken.cancelled || settled) return;
        startFallbackTimer = window.setTimeout(() => {
          if (!settled && !sessionRunToken.cancelled && speechStartedAt === 0) {
            speechStartedAt = Date.now();
          }
        }, 350);

        const maxStallMs = Math.max(12_000, Math.round(estDurationMs * 3.2));
        stallWatchdogTimer = window.setTimeout(() => {
          if (!settled && !sessionRunToken.cancelled) {
            try {
              synth.cancel();
            } catch {
              // Ignore
            }
            finish('completed');
          }
        }, maxStallMs);

        try {
          synth.speak(utterance);
        } catch {
          finish(
            'unavailable',
            'Device speech synthesis could not start in this browser.'
          );
        }
      };

      // Avoid Chromium speechSynthesis.cancel() immediately followed by speak() dropping utterance
      if (synth.speaking || synth.pending) {
        try {
          synth.cancel();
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
              targetEngine: 'device',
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
                  targetEngine: 'device',
                }) || slicedOrBase.spokenText,
            }
          : slicedOrBase;

      const runToken = { cancelled: false };
      const prevIdx = currentIdx;

      syncMediaTransport(true);
      lastWordIdx = effectiveChunk.startWordIndex;
      callbacks.onChunkStart?.(effectiveChunk, activeSource);
      callbacks.onWordChange?.(effectiveChunk.pageNumber, effectiveChunk.startWordIndex);
      emitStatus('playing', activeSource, effectiveChunk.startWordIndex);

      const res = await playDeviceVoiceChunk(effectiveChunk, runToken);

      if (res.outcome === 'unavailable') {
        destroyed = true;
        cleanupCurrentPlayback();
        if (nativeSessionStarted) {
          nativeSessionStarted = false;
          void nativeStopMediaSession();
        }
        updateBrowserMediaSession(undefined, 'none');
        callbacks.onStatusChange?.({
          status: 'idle',
          source: null,
          pageNumber: effectiveChunk.pageNumber,
          chunkIndex: currentIdx,
          wordIndex: null,
          unavailableReason: res.reason,
          canOpenAndroidSettings: res.canOpenAndroidSettings,
        });
        return;
      }

      if (destroyed || paused || myGeneration !== loopGeneration || res.outcome === 'cancelled') {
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
    emitStatus('paused', activeSource, lastWordIdx);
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

/** Alias kept for drop-in caller compatibility. */
export const startHybridSpeechSession = startOfflineSpeechSession;

const MAX_PASSAGE_SEGMENT_CHARS = 240;

/**
 * Splits arbitrary clinical prose (including long bullet lists or tables without periods)
 * into sentence- or clause-bounded chunks within the device TTS engine's length budget.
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
  stripMarkdown?: boolean;
  mediaContext?: SpeechMediaContext;
  onStatusChange?: (snap: SpeechStatusSnapshot) => void;
  onComplete?: () => void;
  onUnavailable?: (reason: string, canOpenAndroidSettings: boolean) => void;
}): SpeechSessionHandle {
  const sourceText = params.stripMarkdown ? markdownToSpeechText(params.text) : params.text;
  const rawSentences = splitTextIntoSpeechSegments(sourceText);

  const chunks: SpeechSentenceChunk[] = [];
  for (let i = 0; i < rawSentences.length; i++) {
    const raw = rawSentences[i];
    const spoken = normalizeClinicalTextForSpeech(raw, {
      expandClinicalNotation: params.prefs.expandClinicalNotation,
      customRules: params.prefs.customPronunciations,
      maskCloze: params.maskCloze,
      targetEngine: 'device',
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

  return startOfflineSpeechSession({
    chunks,
    prefs: params.prefs,
    mediaContext: params.mediaContext,
    callbacks: {
      onStatusChange: (snap) => {
        params.onStatusChange?.(snap);
        if (snap.unavailableReason) {
          params.onUnavailable?.(
            snap.unavailableReason,
            Boolean(snap.canOpenAndroidSettings)
          );
          params.onComplete?.();
        }
      },
      onSequenceComplete: () => {
        stopAllActiveVadeSpeech();
        params.onComplete?.();
      },
    },
  });
}
