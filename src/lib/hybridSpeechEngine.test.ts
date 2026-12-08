import test from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateUtteranceDurationMs,
  resolveWebSpeechVoiceAndLang,
  splitTextIntoSpeechSegments,
  startHybridSpeechSession,
  stopAllActiveVadeSpeech,
  type WebVoiceLike,
} from './hybridSpeechEngine.ts';
import { buildPageSpeechChunks } from './clinicalSpeechNormalizer.ts';
import { DEFAULT_SPEECH_PREFERENCES } from './speechPreferences.ts';

test('resolveWebSpeechVoiceAndLang honors selected voice and falls back cleanly beyond US English', () => {
  const voices: WebVoiceLike[] = [
    { voiceURI: 'uri-es', name: 'Monica', lang: 'es-ES', localService: true },
    { voiceURI: 'uri-gb-net', name: 'Google UK Network', lang: 'en-GB', localService: false },
    { voiceURI: 'uri-gb-local', name: 'Daniel', lang: 'en-GB', localService: true },
  ];

  // 1. User-selected voice wins even if non-US
  const pickedExplicit = resolveWebSpeechVoiceAndLang(voices, 'uri-es', 'en-US');
  assert.equal(pickedExplicit.voice?.name, 'Monica');
  assert.equal(pickedExplicit.lang, 'es-ES');

  // 2. When US English is missing, falls back to local en-GB voice cleanly
  const pickedFallbackEnglish = resolveWebSpeechVoiceAndLang(voices, null, 'es-ES');
  assert.equal(pickedFallbackEnglish.voice?.name, 'Daniel');
  assert.equal(pickedFallbackEnglish.lang, 'en-GB');

  // 3. When only a non-English device locale voice is installed, selects it instead of failing
  const pickedDeviceOnly = resolveWebSpeechVoiceAndLang(
    [{ voiceURI: 'uri-es', name: 'Monica', lang: 'es-ES', localService: true }],
    null,
    'es-ES'
  );
  assert.equal(pickedDeviceOnly.voice?.name, 'Monica');
  assert.equal(pickedDeviceOnly.lang, 'es-ES');
});

test('estimateUtteranceDurationMs scales accurately with playback rate and spaced acronyms', () => {
  const text = 'Check S P O 2 and give 250 milligrams.';
  const d1 = estimateUtteranceDurationMs(text, 1.0);
  const d2 = estimateUtteranceDurationMs(text, 2.0);
  const dSlow = estimateUtteranceDurationMs(text, 0.75);

  assert.ok(Math.abs(d2 - d1 / 2) <= 20);
  assert.ok(dSlow > d1);
});

test('startHybridSpeechSession applies device voice & pitch, ignores sentence-only boundaries, and restarts on live speed/pitch changes', async () => {
  const spokenUtterances: Array<{ text: string; rate: number; pitch: number; voiceName?: string }> = [];
  let cancelCount = 0;

  const ukVoice = { voiceURI: 'uk-voice', name: 'Daniel', lang: 'en-GB', localService: true, default: false };
  const auVoice = { voiceURI: 'au-voice', name: 'Karen', lang: 'en-AU', localService: true, default: false };

  class MockUtterance {
    text: string;
    rate = 1;
    pitch = 1;
    lang = '';
    voice: WebVoiceLike | null = null;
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
      getVoices() {
        return [ukVoice, auVoice];
      },
      speak(utt: MockUtterance) {
        spokenUtterances.push({
          text: utt.text,
          rate: utt.rate,
          pitch: utt.pitch,
          voiceName: utt.voice?.name,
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

    const session = startHybridSpeechSession({
      chunks,
      prefs: {
        ...DEFAULT_SPEECH_PREFERENCES,
        voiceId: 'au-voice',
        rate: 1.0,
        pitch: 1.1,
      },
      callbacks: {
        onWordChange: (_pg, idx) => {
          seenWords.push(idx);
        },
      },
    });

    await new Promise((r) => setTimeout(r, 35));
    assert.ok(seenWords.includes(4), `expected word index 4 in ${JSON.stringify(seenWords)}`);
    assert.equal(spokenUtterances[0].voiceName, 'Karen');
    assert.equal(spokenUtterances[0].pitch, 1.1);

    // Updating speed & pitch mid-sentence immediately re-speaks sliced remaining words
    session.updatePreferences({
      ...DEFAULT_SPEECH_PREFERENCES,
      voiceId: 'uk-voice',
      rate: 1.75,
      pitch: 0.9,
    });

    await new Promise((r) => setTimeout(r, 45));
    assert.ok(cancelCount >= 1);
    assert.equal(spokenUtterances.length, 2);
    assert.equal(spokenUtterances[1].rate, 1.75);
    assert.equal(spokenUtterances[1].pitch, 0.9);
    assert.equal(spokenUtterances[1].voiceName, 'Daniel');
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
