import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeWavSpeechTimelineFromBuffer,
  estimateUtteranceDurationMs,
  resolveWavTimelineProgress,
  splitTextIntoSpeechSegments,
  startHybridSpeechSession,
  stopAllActiveVadeSpeech,
} from './hybridSpeechEngine.ts';
import { buildPageSpeechChunks } from './clinicalSpeechNormalizer.ts';
import { DEFAULT_SPEECH_PREFERENCES } from './speechPreferences.ts';

function buildTestPcmWavBuffer(segments: Array<{ durationSec: number; amplitude: number }>): ArrayBuffer {
  const sampleRate = 10000;
  const totalSamples = segments.reduce(
    (sum, s) => sum + Math.max(0, Math.round(s.durationSec * sampleRate)),
    0
  );
  const dataBytes = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM header size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let sampleIdx = 0;
  for (const seg of segments) {
    const count = Math.max(0, Math.round(seg.durationSec * sampleRate));
    for (let i = 0; i < count; i++) {
      const val = Math.round(
        Math.sin((i / sampleRate) * 2 * Math.PI * 220) * seg.amplitude * 32000
      );
      view.setInt16(44 + sampleIdx * 2, val, true);
      sampleIdx += 1;
    }
  }
  return buffer;
}

test('analyzeWavSpeechTimelineFromBuffer trims leading/trailing silence and slows through breath pauses', () => {
  // 0.30s leading silence, 0.40s active speech, 0.24s internal silence pause, 0.40s speech, 0.30s trailing silence
  const buf = buildTestPcmWavBuffer([
    { durationSec: 0.30, amplitude: 0 },
    { durationSec: 0.40, amplitude: 0.6 },
    { durationSec: 0.24, amplitude: 0 },
    { durationSec: 0.40, amplitude: 0.6 },
    { durationSec: 0.30, amplitude: 0 },
  ]);

  const timeline = analyzeWavSpeechTimelineFromBuffer(buf);
  assert.ok(timeline);

  // Leading silence region stays near 0 (before first spoken word races ahead)
  assert.ok(resolveWavTimelineProgress(timeline, 0.22) < 0.02);

  // End of first speech block (~0.70s) reaches ~0.50 of spoken timeline
  const atPauseStart = resolveWavTimelineProgress(timeline, 0.70);
  const atPauseEnd = resolveWavTimelineProgress(timeline, 0.92);
  assert.ok(atPauseStart >= 0.42 && atPauseStart <= 0.56);
  // Internal silence pause (~220ms) advances very slowly (<0.08 progress over 220ms vs ~0.25 if linear)
  assert.ok(atPauseEnd - atPauseStart < 0.08);

  // Trailing silence region finishes cleanly at 1.0 before audio ends
  assert.ok(resolveWavTimelineProgress(timeline, 1.40) > 0.98);
});

test('estimateUtteranceDurationMs scales accurately with playback rate and spaced acronyms', () => {
  const text = 'Check S P O 2 and give 250 milligrams.';
  const d1 = estimateUtteranceDurationMs(text, 1.0);
  const d2 = estimateUtteranceDurationMs(text, 2.0);
  const dSlow = estimateUtteranceDurationMs(text, 0.75);

  assert.ok(Math.abs(d2 - d1 / 2) <= 20);
  assert.ok(dSlow > d1);
});

test('startHybridSpeechSession ignores sentence-only boundary events and restarts from current word on live rate change', async () => {
  const spokenUtterances: Array<{ text: string; rate: number }> = [];
  let cancelCount = 0;

  class MockUtterance {
    text: string;
    rate = 1;
    onstart: (() => void) | null = null;
    onboundary: ((ev: { name?: string; charIndex: number }) => void) | null = null;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(text: string) {
      this.text = text;
    }
  }

  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevUtt = (globalThis as Record<string, unknown>).SpeechSynthesisUtterance;
  const prevNav = (globalThis as Record<string, unknown>).navigator;

  const mockWindow = {
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    location: { origin: 'https://localhost' },
    speechSynthesis: {
      speaking: false,
      pending: false,
      speak(utt: MockUtterance) {
        spokenUtterances.push({ text: utt.text, rate: utt.rate });
        this.speaking = true;
        queueMicrotask(() => {
          utt.onstart?.();
          // Simulate browser firing bogus 'sentence' boundary at charIndex=0 first
          utt.onboundary?.({ name: 'sentence', charIndex: 0 });
          if (spokenUtterances.length === 1) {
            const targetOffset = utt.text.indexOf('sepsis');
            if (targetOffset > 0) {
              utt.onboundary?.({ name: 'word', charIndex: targetOffset });
            }
          }
        });
      },
      cancel() {
        cancelCount += 1;
        this.speaking = false;
        this.pending = false;
      },
    },
  };

  Object.defineProperty(globalThis, 'window', { value: mockWindow, configurable: true });
  Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', {
    value: MockUtterance,
    configurable: true,
  });
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: false },
    configurable: true,
  });

  try {
    const tokens = [
      { text: 'Administer', isBodyContent: true },
      { text: 'fluid', isBodyContent: true },
      { text: 'bolus', isBodyContent: true },
      { text: 'for', isBodyContent: true },
      { text: 'sepsis', isBodyContent: true },
      { text: 'shock.', isBodyContent: true },
    ];
    const chunks = buildPageSpeechChunks(1, tokens);
    const seenWords: number[] = [];

    const session = startHybridSpeechSession({
      chunks,
      prefs: { ...DEFAULT_SPEECH_PREFERENCES, engineMode: 'offline-only', rate: 1.0 },
      callbacks: {
        onWordChange: (_pg, idx) => {
          seenWords.push(idx);
        },
      },
    });

    await new Promise((r) => setTimeout(r, 35));
    assert.ok(seenWords.includes(4), `expected word index 4 in ${JSON.stringify(seenWords)}`);

    // Updating speed mid-sentence must immediately re-speak sliced remaining words at 1.75x
    session.updatePreferences({
      ...DEFAULT_SPEFERENCES_RATE_175,
    });

    await new Promise((r) => setTimeout(r, 45));
    assert.ok(cancelCount >= 1);
    assert.equal(spokenUtterances.length, 2);
    assert.equal(spokenUtterances[1].rate, 1.75);
    assert.match(spokenUtterances[1].text, /^sepsis shock\.$/);

    session.stop();
  } finally {
    stopAllActiveVadeSpeech();
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true });
    }
    if (prevUtt === undefined) {
      delete (globalThis as Record<string, unknown>).SpeechSynthesisUtterance;
    } else {
      Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', {
        value: prevUtt,
        configurable: true,
      });
    }
    if (prevNav !== undefined) {
      Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true });
    }
  }
});

const DEFAULT_SPEFERENCES_RATE_175 = {
  ...DEFAULT_SPEECH_PREFERENCES,
  engineMode: 'offline-only' as const,
  rate: 1.75,
};

test('splitTextIntoSpeechSegments subdivides oversized unpunctuated checklists within 240-char TTS chunks', () => {
  const longList = Array.from(
    { length: 24 },
    (_, i) => `medication dose step ${i + 1} milligrams IV`
  ).join(', ');
  assert.ok(longList.length > 600);

  const segments = splitTextIntoSpeechSegments(longList, 240);
  assert.ok(segments.length >= 3);
  for (const seg of segments) {
    assert.ok(seg.length <= 240, `Segment exceeded max 240 chars: ${seg.length}`);
  }
  assert.match(segments.join(' '), /medication dose step 1 .* medication dose step 24/);
});

