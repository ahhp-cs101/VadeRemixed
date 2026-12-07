/**
 * Hybrid Smart Medical Speech Engine.
 *
 * Coordinates:
 * - Cloud Neural Speech (`gemini-3.8-flash-lite-tts` via Express `/api/tts/speak`)
 * - Bounded In-Memory LRU WAV Audio Cache + 2-chunk look-ahead prefetch
 * - Seamless Automatic Offline Fallback (Native Android TextToSpeech or Web Speech API)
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
  nativeTtsSpeak,
  nativeTtsStop,
  subscribeNativeTtsEvents,
} from './nativeTtsBridge';
import type { NeuralTtsVoice, SpeechPreferences } from './speechPreferences';

export type SpeechEngineSource = 'neural' | 'device';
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

export interface PlayChunkSequenceCallbacks {
  onStatusChange?: (snap: SpeechStatusSnapshot) => void;
  onWordChange?: (pageNumber: number, wordIndex: number) => void;
  onChunkStart?: (chunk: SpeechSentenceChunk, source: SpeechEngineSource) => void;
  onSequenceComplete?: () => void;
  onRequestPrevTrack?: () => void;
  onRequestNextTrack?: () => void;
}

const NEURAL_FETCH_TIMEOUT_MS = 6500;
const MAX_CACHED_CLIPS = 30;
const MAX_CACHED_BYTES = 24 * 1024 * 1024; // 24 MB RAM cap

interface CachedClip {
  key: string;
  blob: Blob;
  bytes: number;
}

class BoundedAudioClipCache {
  private readonly map = new Map<string, CachedClip>();
  private totalBytes = 0;

  get(key: string): Blob | null {
    const existing = this.map.get(key);
    if (!existing) return null;
    // Refresh LRU recency
    this.map.delete(key);
    this.map.set(key, existing);
    return existing.blob;
  }

  set(key: string, blob: Blob): void {
    const existing = this.map.get(key);
    if (existing) {
      this.totalBytes -= existing.bytes;
      this.map.delete(key);
    }
    const bytes = blob.size;
    if (bytes <= 0 || bytes > MAX_CACHED_BYTES) return;
    this.map.set(key, { key, blob, bytes });
    this.totalBytes += bytes;

    while (this.map.size > MAX_CACHED_CLIPS || this.totalBytes > MAX_CACHED_BYTES) {
      const oldestKey = this.map.keys().next().value;
      if (!oldestKey) break;
      const victim = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      if (victim) this.totalBytes -= victim.bytes;
    }
  }

  clear(): void {
    this.map.clear();
    this.totalBytes = 0;
  }
}

export function buildClipCacheKey(voice: NeuralTtsVoice, spokenText: string): string {
  return `${voice}::${spokenText}`;
}

export function clearSpeechAudioCache(): void {
  globalClipCache.clear();
}

export interface WavSpeechTimeline {
  frameSec: number;
  durationSec: number;
  cumProgress: Float32Array;
}

const WAV_TIMELINE_FRAME_SEC = 0.02; // 20ms RMS resolution
const wavTimelineCache = new WeakMap<Blob, WavSpeechTimeline | null>();

function readAsciiFourCC(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3)
  );
}

/**
 * Parses a PCM 16-bit RIFF WAV buffer into an active-speech envelope lookup table
 * so Word Glow skips leading/trailing silence and holds naturally through breath pauses.
 */
export function analyzeWavSpeechTimelineFromBuffer(buffer: ArrayBuffer): WavSpeechTimeline | null {
  if (!buffer || buffer.byteLength < 44) return null;
  const view = new DataView(buffer);
  if (readAsciiFourCC(view, 0) !== 'RIFF' || readAsciiFourCC(view, 8) !== 'WAVE') {
    return null;
  }

  let audioFormat = 0;
  let numChannels = 1;
  let sampleRate = 24000;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataBytes = 0;

  let pos = 12;
  while (pos + 8 <= buffer.byteLength) {
    const id = readAsciiFourCC(view, pos);
    const size = view.getUint32(pos + 4, true);
    const payloadOffset = pos + 8;
    const clampedSize = Math.max(0, Math.min(size, buffer.byteLength - payloadOffset));

    if (id === 'fmt ' && clampedSize >= 16) {
      audioFormat = view.getUint16(payloadOffset, true);
      numChannels = Math.max(1, view.getUint16(payloadOffset + 2, true));
      sampleRate = view.getUint32(payloadOffset + 4, true);
      bitsPerSample = view.getUint16(payloadOffset + 14, true);
    } else if (id === 'data') {
      dataOffset = payloadOffset;
      dataBytes = clampedSize;
      break;
    }

    const paddedSize = size + (size % 2);
    const nextPos = payloadOffset + paddedSize;
    if (nextPos <= pos) break;
    pos = nextPos;
  }

  if (
    audioFormat !== 1 ||
    bitsPerSample !== 16 ||
    sampleRate < 8000 ||
    dataOffset < 0 ||
    dataBytes < 64
  ) {
    return null;
  }

  const bytesPerSampleFrame = numChannels * 2;
  const totalSampleFrames = Math.floor(dataBytes / bytesPerSampleFrame);
  if (totalSampleFrames < 16) return null;

  const samplesPerWindow = Math.max(1, Math.floor(sampleRate * WAV_TIMELINE_FRAME_SEC));
  const numFrames = Math.ceil(totalSampleFrames / samplesPerWindow);
  const rmsFrames = new Float32Array(numFrames);
  let peakRms = 0;

  for (let f = 0; f < numFrames; f++) {
    const startSample = f * samplesPerWindow;
    const endSample = Math.min(totalSampleFrames, startSample + samplesPerWindow);
    const count = endSample - startSample;
    if (count <= 0) continue;

    let sumSq = 0;
    let byteCursor = dataOffset + startSample * bytesPerSampleFrame;
    for (let s = 0; s < count; s++) {
      let monoSum = 0;
      for (let ch = 0; ch < numChannels; ch++) {
        monoSum += view.getInt16(byteCursor + ch * 2, true) / 32768;
      }
      const norm = monoSum / numChannels;
      sumSq += norm * norm;
      byteCursor += bytesPerSampleFrame;
    }
    const rms = Math.sqrt(sumSq / count);
    rmsFrames[f] = rms;
    if (rms > peakRms) peakRms = rms;
  }

  if (peakRms < 0.004) return null;

  const silenceThreshold = Math.max(0.01, peakRms * 0.055);
  let firstActive = -1;
  let lastActive = -1;
  for (let f = 0; f < numFrames; f++) {
    if (rmsFrames[f] >= silenceThreshold) {
      if (firstActive === -1) firstActive = f;
      lastActive = f;
    }
  }
  if (firstActive === -1 || lastActive < firstActive) return null;

  const speechStart = Math.max(0, firstActive - 1);
  const speechEnd = Math.min(numFrames - 1, lastActive + 1);

  // Measure consecutive quiet streaks so genuine internal breath/comma pauses (>=60ms) slow progress
  const activeSpeedPerFrame = new Float32Array(numFrames);
  let quietRun = 0;
  for (let f = speechStart; f <= speechEnd; f++) {
    if (rmsFrames[f] >= silenceThreshold) {
      quietRun = 0;
      activeSpeedPerFrame[f] = 1.0;
    } else {
      quietRun += 1;
      activeSpeedPerFrame[f] = quietRun >= 3 ? 0.10 : 0.65;
    }
  }

  const cumProgress = new Float32Array(numFrames + 1);
  let accum = 0;
  for (let f = 0; f < numFrames; f++) {
    accum += activeSpeedPerFrame[f];
    cumProgress[f + 1] = accum;
  }

  if (accum <= 0) return null;
  for (let f = 0; f <= numFrames; f++) {
    cumProgress[f] /= accum;
  }

  return {
    frameSec: WAV_TIMELINE_FRAME_SEC,
    durationSec: totalSampleFrames / sampleRate,
    cumProgress,
  };
}

export function resolveWavTimelineProgress(
  timeline: WavSpeechTimeline,
  currentTimeSec: number,
  reportedDurationSec?: number
): number {
  const numFrames = timeline.cumProgress.length - 1;
  if (numFrames <= 0) return 0;
  const maxDur =
    reportedDurationSec && Number.isFinite(reportedDurationSec) && reportedDurationSec > 0
      ? reportedDurationSec
      : timeline.durationSec;
  const t = Math.max(0, Math.min(maxDur, currentTimeSec));
  const scaledPos = t / timeline.frameSec;
  const idx = Math.floor(scaledPos);
  if (idx >= numFrames) return 1;
  if (idx < 0) return 0;
  const frac = scaledPos - idx;
  const a = timeline.cumProgress[idx];
  const b = timeline.cumProgress[idx + 1];
  return a + (b - a) * frac;
}

async function analyzeWavSpeechTimeline(blob: Blob): Promise<WavSpeechTimeline | null> {
  if (wavTimelineCache.has(blob)) {
    return wavTimelineCache.get(blob) ?? null;
  }
  try {
    const buf = await blob.arrayBuffer();
    const timeline = analyzeWavSpeechTimelineFromBuffer(buf);
    wavTimelineCache.set(blob, timeline);
    return timeline;
  } catch {
    wavTimelineCache.set(blob, null);
    return null;
  }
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

const globalClipCache = new BoundedAudioClipCache();
const inflightFetches = new Map<string, Promise<Blob | null>>();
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

function canAttemptNeuralFetch(prefs: SpeechPreferences): boolean {
  if (prefs.engineMode === 'offline-only') return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  // Capacitor Android local assets run on https://localhost without Express server unless proxied
  if (isAndroidNativeTtsSupported() && typeof window !== 'undefined') {
    const origin = window.location?.origin ?? '';
    if (origin.startsWith('capacitor://') || origin === 'http://localhost' || origin === 'https://localhost') {
      return false;
    }
  }
  return true;
}

async function fetchNeuralWavClip(
  spokenText: string,
  voice: NeuralTtsVoice,
  signal?: AbortSignal
): Promise<Blob | null> {
  const cleaned = spokenText.trim();
  if (!cleaned) return null;
  const key = buildClipCacheKey(voice, cleaned);
  const cached = globalClipCache.get(key);
  if (cached) return cached;

  const existingInflight = inflightFetches.get(key);
  if (existingInflight) {
    return existingInflight;
  }

  const run = (async (): Promise<Blob | null> => {
    const controller = new AbortController();
    const timer =
      typeof window !== 'undefined'
        ? window.setTimeout(() => controller.abort(), NEURAL_FETCH_TIMEOUT_MS)
        : null;
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      const response = await fetch('/api/tts/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: cleaned, voice }),
        signal: controller.signal,
      });
      if (!response.ok) {
        return null;
      }
      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.includes('audio/')) {
        return null;
      }
      const blob = await response.blob();
      if (blob.size < 44) return null;
      globalClipCache.set(key, blob);
      return blob;
    } catch {
      return null;
    } finally {
      if (timer !== null && typeof window !== 'undefined') {
        window.clearTimeout(timer);
      }
      signal?.removeEventListener('abort', onExternalAbort);
      inflightFetches.delete(key);
    }
  })();

  inflightFetches.set(key, run);
  return run;
}

export function prefetchSpeechChunk(
  spokenText: string,
  prefs: SpeechPreferences
): void {
  if (!canAttemptNeuralFetch(prefs)) return;
  const trimmed = spokenText.trim();
  if (!trimmed) return;
  const key = buildClipCacheKey(prefs.neuralVoice, trimmed);
  if (globalClipCache.get(key) || inflightFetches.has(key)) return;
  void fetchNeuralWavClip(trimmed, prefs.neuralVoice);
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
 * Starts a managed multi-chunk playback session with neural look-ahead prefetching,
 * word-index tracking, automatic offline fallback, and OS media session integration.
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
  let activeAudioEl: HTMLAudioElement | null = null;
  let activeObjectUrl: string | null = null;
  let progressIntervalId: number | null = null;
  let fetchAbort: AbortController | null = null;
  let activeChunkAbort: (() => void) | null = null;
  let nativeSessionStarted = false;
  let nativeUnsub: (() => void) | null = null;
  let lastNotifiedSource: SpeechEngineSource | null = null;
  let currentChunkSource: SpeechEngineSource | null = null;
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
    if (fetchAbort) {
      fetchAbort.abort();
      fetchAbort = null;
    }
    if (activeChunkAbort) {
      const fn = activeChunkAbort;
      activeChunkAbort = null;
      fn();
    }
    if (activeAudioEl) {
      try {
        activeAudioEl.pause();
        activeAudioEl.src = '';
      } catch {
        // Ignore
      }
      activeAudioEl = null;
    }
    if (activeObjectUrl) {
      URL.revokeObjectURL(activeObjectUrl);
      activeObjectUrl = null;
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

  const playDeviceVoiceChunk = (
    chunk: SpeechSentenceChunk,
    sessionRunToken: { cancelled: boolean }
  ): Promise<'completed' | 'cancelled'> => {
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

        const finish = (res: 'completed' | 'cancelled') => {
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
            if (!sessionRunToken.cancelled) {
              recordCompletedDuration(speechStartedAt);
            }
            finish(sessionRunToken.cancelled ? 'cancelled' : 'completed');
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
          title: currentMedia.title,
          subtitle: currentMedia.subtitle,
        }).then((started) => {
          if (!started && !settled) {
            unsubLocal?.();
            finish('completed');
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

    // 2. Web / PWA SpeechSynthesis fallback
    return new Promise((resolve) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        resolve('cancelled');
        return;
      }
      const utterance = new SpeechSynthesisUtterance(textToSpeak);
      utterance.rate = currentPrefs.rate;

      let speechStartedAt = 0;
      let boundaryCount = 0;
      let lastBoundaryChar = -1;
      let lastBoundaryAt = 0;
      let hasReliableBoundary = false;
      let settled = false;
      let speakDelayTimer: number | null = null;
      let startFallbackTimer: number | null = null;

      const finish = (res: 'completed' | 'cancelled') => {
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

  const playNeuralBlobChunk = async (
    chunk: SpeechSentenceChunk,
    wavBlob: Blob,
    sessionRunToken: { cancelled: boolean }
  ): Promise<'completed' | 'cancelled' | 'error'> => {
    if (typeof Audio === 'undefined' || sessionRunToken.cancelled) {
      return 'error';
    }
    const timeline = await analyzeWavSpeechTimeline(wavBlob);
    if (sessionRunToken.cancelled || destroyed) {
      return 'cancelled';
    }

    return new Promise((resolve) => {
      const objectUrl = URL.createObjectURL(wavBlob);
      activeObjectUrl = objectUrl;
      const audio = new Audio(objectUrl);
      activeAudioEl = audio;
      const applyAudioRate = () => {
        const rate = currentPrefs.rate;
        audio.defaultPlaybackRate = rate;
        audio.playbackRate = rate;
      };
      applyAudioRate();
      if ('preservesPitch' in audio) {
        (audio as HTMLAudioElement & { preservesPitch: boolean }).preservesPitch = true;
      }

      let settled = false;
      const finish = (res: 'completed' | 'cancelled' | 'error') => {
        if (settled) return;
        settled = true;
        if (progressIntervalId !== null && typeof window !== 'undefined') {
          window.clearInterval(progressIntervalId);
          progressIntervalId = null;
        }
        if (activeAudioEl === audio) {
          activeAudioEl = null;
        }
        if (activeObjectUrl === objectUrl) {
          URL.revokeObjectURL(objectUrl);
          activeObjectUrl = null;
        }
        resolve(res);
      };

      activeChunkAbort = () => {
        try {
          audio.pause();
        } catch {
          // Ignore
        }
        finish('cancelled');
      };

      const updateProgress = () => {
        if (sessionRunToken.cancelled || settled) return;
        const dur = audio.duration;
        if (!Number.isFinite(dur) || dur <= 0) return;
        const ratio = timeline
          ? resolveWavTimelineProgress(timeline, audio.currentTime, dur)
          : Math.max(0, Math.min(1, audio.currentTime / dur));
        const wordIdx = resolveChunkWordIndexAtProgress(chunk, ratio);
        if (wordIdx !== lastWordIdx) {
          lastWordIdx = wordIdx;
          callbacks.onWordChange?.(chunk.pageNumber, wordIdx);
          emitStatus('playing', 'neural', wordIdx);
        }
      };

      audio.addEventListener('loadedmetadata', applyAudioRate);
      audio.addEventListener('playing', applyAudioRate);
      audio.addEventListener('timeupdate', updateProgress);
      audio.addEventListener('ended', () => finish('completed'));
      audio.addEventListener('error', () => finish('error'));

      if (typeof window !== 'undefined') {
        progressIntervalId = window.setInterval(updateProgress, 35);
      }

      audio.play().catch(() => {
        finish('error');
      });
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

      // Prefetch up to 2 upcoming chunks smoothly when using neural voice
      if (canAttemptNeuralFetch(currentPrefs)) {
        for (let look = 1; look <= 2; look++) {
          const next = chunks[currentIdx + look];
          if (next) {
            const nextSpoken =
              notationDirty && next.displayText
                ? normalizeClinicalTextForSpeech(next.displayText, {
                    expandClinicalNotation: currentPrefs.expandClinicalNotation,
                    customRules: currentPrefs.customPronunciations,
                  }) || next.spokenText
                : next.spokenText;
            prefetchSpeechChunk(nextSpoken, currentPrefs);
          }
        }
      }

      let usedSource: SpeechEngineSource = 'device';
      let neuralBlob: Blob | null = null;

      if (canAttemptNeuralFetch(currentPrefs)) {
        const cached = globalClipCache.get(
          buildClipCacheKey(currentPrefs.neuralVoice, effectiveChunk.spokenText)
        );
        if (cached) {
          neuralBlob = cached;
        } else {
          lastWordIdx = effectiveChunk.startWordIndex;
          emitStatus('loading', lastNotifiedSource ?? 'neural', effectiveChunk.startWordIndex);
          fetchAbort = new AbortController();
          neuralBlob = await fetchNeuralWavClip(
            effectiveChunk.spokenText,
            currentPrefs.neuralVoice,
            fetchAbort.signal
          );
          fetchAbort = null;
        }
      }

      if (destroyed || paused || myGeneration !== loopGeneration || currentIdx !== prevIdx) {
        runToken.cancelled = true;
        break;
      }

      let outcome: 'completed' | 'cancelled' = 'completed';
      if (neuralBlob) {
        usedSource = 'neural';
        currentChunkSource = 'neural';
        lastNotifiedSource = 'neural';
        syncMediaTransport(true);
        lastWordIdx = effectiveChunk.startWordIndex;
        callbacks.onChunkStart?.(effectiveChunk, 'neural');
        callbacks.onWordChange?.(effectiveChunk.pageNumber, effectiveChunk.startWordIndex);
        emitStatus('playing', 'neural', effectiveChunk.startWordIndex);

        const neuralRes = await playNeuralBlobChunk(effectiveChunk, neuralBlob, runToken);
        if (
          neuralRes === 'error' &&
          !destroyed &&
          !paused &&
          myGeneration === loopGeneration &&
          currentIdx === prevIdx
        ) {
          usedSource = 'device';
          currentChunkSource = 'device';
          lastNotifiedSource = 'device';
          syncMediaTransport(true);
          callbacks.onChunkStart?.(effectiveChunk, 'device');
          emitStatus(
            'playing',
            'device',
            effectiveChunk.startWordIndex,
            'Switched to offline device voice'
          );
          outcome = await playDeviceVoiceChunk(effectiveChunk, runToken);
        } else {
          outcome = neuralRes === 'cancelled' ? 'cancelled' : 'completed';
        }
      } else {
        const switchedNotice =
          lastNotifiedSource === 'neural'
            ? 'Offline or unreachable — switched to device voice'
            : undefined;
        usedSource = 'device';
        currentChunkSource = 'device';
        lastNotifiedSource = 'device';
        syncMediaTransport(true);
        lastWordIdx = effectiveChunk.startWordIndex;
        callbacks.onChunkStart?.(effectiveChunk, usedSource);
        callbacks.onWordChange?.(effectiveChunk.pageNumber, effectiveChunk.startWordIndex);
        emitStatus('playing', 'device', effectiveChunk.startWordIndex, switchedNotice);
        outcome = await playDeviceVoiceChunk(effectiveChunk, runToken);
      }

      if (destroyed || paused || myGeneration !== loopGeneration || outcome === 'cancelled') {
        break;
      }
      currentChunkSource = null;
      if (currentIdx === prevIdx) {
        currentIdx += 1;
      }
    }

    if (!destroyed && !paused && myGeneration === loopGeneration && currentIdx >= chunks.length) {
      currentChunkSource = null;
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
    currentChunkSource = null;
    cleanupCurrentPlayback();
    syncMediaTransport(false);
    emitStatus('paused', lastNotifiedSource, lastWordIdx);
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
    currentChunkSource = null;
    cleanupCurrentPlayback();
    if (paused) {
      paused = false;
    }
    void runChunkLoop();
  };

  const updatePreferences = (nextPrefs: SpeechPreferences) => {
    const prevPrefs = currentPrefs;
    const rateChanged = Math.abs(nextPrefs.rate - prevPrefs.rate) > 0.001;
    const engineChanged = nextPrefs.engineMode !== prevPrefs.engineMode;
    const voiceChanged =
      nextPrefs.neuralVoice !== prevPrefs.neuralVoice &&
      nextPrefs.engineMode === 'hybrid';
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
      (engineChanged ||
        voiceChanged ||
        notationChanged ||
        (rateChanged && currentChunkSource === 'device'));

    if (shouldRestartChunk) {
      const resumeWord = lastWordIdx ?? chunks[currentIdx]?.startWordIndex ?? null;
      cleanupCurrentPlayback();
      pendingSliceWordIdx = resumeWord;
      void runChunkLoop();
    } else if (activeAudioEl && rateChanged) {
      activeAudioEl.defaultPlaybackRate = nextPrefs.rate;
      activeAudioEl.playbackRate = nextPrefs.rate;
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
 * into sentence- or clause-bounded chunks within the TTS endpoint's length budget.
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
      targetEngine: 'neural',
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
      onSequenceComplete: () => {
        stopAllActiveVadeSpeech();
        params.onComplete?.();
      },
    },
  });
}
