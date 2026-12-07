/**
 * Persistent preferences and user-extensible Custom Pronunciation Dictionary
 * for Vade Smart Medical Text-to-Speech.
 */

export type NeuralTtsVoice = 'Kore' | 'Zephyr' | 'Charon' | 'Puck' | 'Fenrir';
export type SpeechEngineMode = 'hybrid' | 'offline-only';
export type WordGlowDockMode = 'pacer' | 'speech';

export interface CustomPronunciationRule {
  id: string;
  pattern: string;
  spoken: string;
  matchCase: boolean;
  wholeWord: boolean;
}

export interface SpeechPreferences {
  engineMode: SpeechEngineMode;
  neuralVoice: NeuralTtsVoice;
  rate: number;
  autoAdvancePages: boolean;
  autoReadReviewCards: boolean;
  expandClinicalNotation: boolean;
  dockMode: WordGlowDockMode;
  customPronunciations: CustomPronunciationRule[];
}

export const SPEECH_PREFERENCES_STORAGE_KEY = 'vade_speech_preferences_v1';

export const MIN_SPEECH_RATE = 0.75;
export const MAX_SPEECH_RATE = 2.0;
export const SPEECH_RATE_OPTIONS: ReadonlyArray<number> = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0];

export const NEURAL_VOICE_OPTIONS: ReadonlyArray<{
  id: NeuralTtsVoice;
  label: string;
  description: string;
}> = [
  { id: 'Kore', label: 'Kore', description: 'Calm, clear clinical lecturer' },
  { id: 'Zephyr', label: 'Zephyr', description: 'Bright, natural conversational' },
  { id: 'Charon', label: 'Charon', description: 'Warm, grounded baritone' },
  { id: 'Puck', label: 'Puck', description: 'Crisp, brisk study cadence' },
  { id: 'Fenrir', label: 'Fenrir', description: 'Steady, resonant narrator' },
];

export const DEFAULT_SPEECH_PREFERENCES: SpeechPreferences = {
  engineMode: 'hybrid',
  neuralVoice: 'Kore',
  rate: 1.0,
  autoAdvancePages: true,
  autoReadReviewCards: false,
  expandClinicalNotation: true,
  dockMode: 'pacer',
  customPronunciations: [],
};

const VALID_VOICES = new Set<NeuralTtsVoice>(['Kore', 'Zephyr', 'Charon', 'Puck', 'Fenrir']);

export function clampSpeechRate(rate: number): number {
  if (!Number.isFinite(rate)) return DEFAULT_SPEECH_PREFERENCES.rate;
  const clamped = Math.min(MAX_SPEECH_RATE, Math.max(MIN_SPEECH_RATE, rate));
  return Math.round(clamped * 100) / 100;
}

export function stepSpeechRate(currentRate: number): number {
  const safe = clampSpeechRate(currentRate);
  for (const opt of SPEECH_RATE_OPTIONS) {
    if (opt > safe + 0.04) return opt;
  }
  return SPEECH_RATE_OPTIONS[0];
}

export function sanitizeCustomPronunciationRules(
  raw: unknown
): CustomPronunciationRule[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: CustomPronunciationRule[] = [];

  for (let i = 0; i < raw.length && out.length < 250; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const pattern = typeof rec.pattern === 'string' ? rec.pattern.trim().slice(0, 80) : '';
    const spoken = typeof rec.spoken === 'string' ? rec.spoken.trim().slice(0, 160) : '';
    if (!pattern || !spoken) continue;

    const matchCase = typeof rec.matchCase === 'boolean' ? rec.matchCase : true;
    const wholeWord = typeof rec.wholeWord === 'boolean' ? rec.wholeWord : true;
    const dedupeKey = `${matchCase ? pattern : pattern.toLowerCase()}::${wholeWord ? '1' : '0'}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const id =
      typeof rec.id === 'string' && rec.id.trim().length > 0
        ? rec.id.trim().slice(0, 64)
        : `pron_${i}_${pattern.slice(0, 12).replace(/[^a-zA-Z0-9]/g, '')}`;

    out.push({
      id,
      pattern,
      spoken,
      matchCase,
      wholeWord,
    });
  }

  return out;
}

export function sanitizeSpeechPreferences(raw: unknown): SpeechPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SPEECH_PREFERENCES, customPronunciations: [] };
  }
  const obj = raw as Record<string, unknown>;
  const engineMode: SpeechEngineMode =
    obj.engineMode === 'offline-only' ? 'offline-only' : 'hybrid';
  const neuralVoice: NeuralTtsVoice =
    typeof obj.neuralVoice === 'string' && VALID_VOICES.has(obj.neuralVoice as NeuralTtsVoice)
      ? (obj.neuralVoice as NeuralTtsVoice)
      : DEFAULT_SPEECH_PREFERENCES.neuralVoice;
  const dockMode: WordGlowDockMode =
    obj.dockMode === 'speech' ? 'speech' : 'pacer';

  return {
    engineMode,
    neuralVoice,
    rate:
      typeof obj.rate === 'number'
        ? clampSpeechRate(obj.rate)
        : DEFAULT_SPEECH_PREFERENCES.rate,
    autoAdvancePages:
      typeof obj.autoAdvancePages === 'boolean'
        ? obj.autoAdvancePages
        : DEFAULT_SPEECH_PREFERENCES.autoAdvancePages,
    autoReadReviewCards:
      typeof obj.autoReadReviewCards === 'boolean'
        ? obj.autoReadReviewCards
        : DEFAULT_SPEECH_PREFERENCES.autoReadReviewCards,
    expandClinicalNotation:
      typeof obj.expandClinicalNotation === 'boolean'
        ? obj.expandClinicalNotation
        : DEFAULT_SPEECH_PREFERENCES.expandClinicalNotation,
    dockMode,
    customPronunciations: sanitizeCustomPronunciationRules(obj.customPronunciations),
  };
}

export function loadSpeechPreferences(
  storage?: Pick<Storage, 'getItem'>
): SpeechPreferences {
  try {
    const store =
      storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    const raw = store?.getItem(SPEECH_PREFERENCES_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SPEECH_PREFERENCES, customPronunciations: [] };
    return sanitizeSpeechPreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SPEECH_PREFERENCES, customPronunciations: [] };
  }
}

export function saveSpeechPreferences(
  prefs: SpeechPreferences,
  storage?: Pick<Storage, 'setItem'>
): SpeechPreferences {
  const sanitized = sanitizeSpeechPreferences(prefs);
  try {
    const store =
      storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    store?.setItem(SPEECH_PREFERENCES_STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota / private mode failures
  }
  return sanitized;
}

export function mergeCustomPronunciationLists(
  existing: ReadonlyArray<CustomPronunciationRule>,
  incoming: ReadonlyArray<CustomPronunciationRule>
): CustomPronunciationRule[] {
  return sanitizeCustomPronunciationRules([...incoming, ...existing]);
}
