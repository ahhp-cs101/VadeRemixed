import test from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateUtteranceDurationMs,
  resolveWebSpeechVoice,
  splitTextIntoSpeechSegments,
  startOfflineSpeechSession,
  stopAllActiveVadeSpeech,
  type SpeechStatusSnapshot,
} from './hybridSpeechEngine.ts';
import { buildPageSpeechChunks } from './clinicalSpeechNormalizer.ts';
import { DEFAULT_SPEECH_PREFERENCES } from './speechPreferences.ts';

test('estimateUtteranceDurationMs scales accurately with playback rate and spaced acronyms', () => {
  const text = 'Check S P O 2 and give 250 milligrams.';
  const d1 = estimateUtteranceDurationMs(text, 1.0);
  const d2 = estimateUtteranceDurationMs(text, 2.0);
  const dSlow = estimateUtteranceDurationMs(text, 0.75);

  assert.ok(Math.abs(d2 - d1 / 2) <= 20);
  assert.ok(dSlow > d1);
});

test('resolveWebSpeechVoice prioritizes explicit voiceId, local offline English voices, and falls back across locales', () => {
  const voices = [
    {
      voiceURI: 'cloud-fr',
      name: 'Cloud French',
      lang: 'fr-FR',
      localService: false,
      default: false,
    },
    {
      voiceURI: 'local-de',
      name: 'Local German',
      lang: 'de-DE',
      localService: true,
      default: false,
    },
    {
      voiceURI: 'local-en-gb',
      name: 'Daniel',
      lang: 'en-GB',
      localService: true,
      default: false,
    },
  ] as unknown as SpeechSynthesisVoice[];

  // Auto-picks local English over cloud or non-English
  assert.equal(resolveWebSpeechVoice(voices, null)?.voiceURI, 'local-en-gb');
  // Explicit voice selection wins
  assert.equal(resolveWebSpeechVoice(voices, 'local-de')?.voiceURI, 'local-de');
  // Missing explicit ID falls back cleanly instead of returning null
  assert.equal(resolveWebSpeechVoice(voices, 'non-existent-id')?.voiceURI, 'local-en-gb');
  // Non-English-only device still returns an available local voice
  const nonEnOnly = voices.slice(0, 2);
  assert.equal(resolveWebSpeechVoice(nonEnOnly, null)?.voiceURI, 'local-de');
});

test('startOfflineSpeechSession applies voice + pitch + rate, ignores sentence boundaries, and restarts from current word on live rate/pitch change', async () => {
  const spokenUtterances: Array<{
    text: string;
    rate: number;
    pitch: number;
    voiceURI?: string;
  }> = [];
  let cancelCount = 0;

  const mockVoiceA = {
    voiceURI: 'offline-uk',
    name: 'English UK Offline',
    lang: 'en-GB',
    localService: true,
    default: false,
  } as unknown as SpeechSynthesisVoice;

  class MockUtterance {
    text: string;
    rate = 1;
    pitch = 1;
    lang = '';
    voice: SpeechSynthesisVoice | null = null;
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
      paused: false,
      getVoices() {
        return [mockVoiceA];
      },
      speak(utt: MockUtterance) {
        spokenUtterances.push({
          text: utt.text,
          rate: utt.rate,
          pitch: utt.pitch,
          voiceURI: utt.voice?.voiceURI,
        });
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
    value: { onLine: false, language: 'en-GB' },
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

    const session = startOfflineSpeechSession({
      chunks,
      prefs: {
        ...DEFAULT_SPEECH_PREFERENCES,
        voiceId: 'offline-uk',
        pitch: 1.15,
        rate: 1.0,
      },
      callbacks: {
        onWordChange: (_pg, idx) => {
          seenWords.push(idx);
        },
      },
    });

    await new Promise((r) => setTimeout(r, 35));
    assert.ok(seenWords.includes(4), `expected word index 4 in ${JSON.stringify(seenWords)}`);
    assert.equal(spokenUtterances[0].pitch, 1.15);
    assert.equal(spokenUtterances[0].voiceURI, 'offline-uk');

    // Updating speed & pitch mid-sentence must immediately re-speak sliced remaining words
    session.updatePreferences({
      ...DEFAULT_SPEECH_PREFERENCES,
      voiceId: 'offline-uk',
      pitch: 0.9,
      rate: 1.75,
    });

    await new Promise((r) => setTimeout(r, 45));
    assert.ok(cancelCount >= 1);
    assert.equal(spokenUtterances.length, 2);
    assert.equal(spokenUtterances[1].rate, 1.75);
    assert.equal(spokenUtterances[1].pitch, 0.9);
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

test('startOfflineSpeechSession reports unavailableReason cleanly when browser lacks speechSynthesis', async () => {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  Object.defineProperty(globalThis, 'window', {
    value: {
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      location: { origin: 'https://localhost' },
    },
    configurable: true,
  });

  try {
    const chunks = buildPageSpeechChunks(1, [{ text: 'Check airway.', isBodyContent: true }]);
    const snapshots: SpeechStatusSnapshot[] = [];

    const session = startOfflineSpeechSession({
      chunks,
      prefs: DEFAULT_SPEECH_PREFERENCES,
      callbacks: {
        onStatusChange: (snap) => snapshots.push(snap),
      },
    });

    await new Promise((r) => setTimeout(r, 25));
    const last = snapshots[snapshots.length - 1];
    assert.equal(last?.status, 'idle');
    assert.ok(last?.unavailableReason);
    session.stop();
  } finally {
    stopAllActiveVadeSpeech();
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true });
    }
  }
});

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
