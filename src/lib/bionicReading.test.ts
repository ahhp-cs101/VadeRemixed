import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BIONIC_READING_STORAGE_KEY,
  clampPacerWpm,
  computeBionicSplit,
  computeFixationLength,
  computePacerChunkDwellMs,
  DEFAULT_BIONIC_CONFIG,
  DEFAULT_PACER_WPM,
  DEFAULT_WORD_PACER_CONFIG,
  findFirstReadableWordIndex,
  findLastReadableChunkStartIndex,
  findNextReadableWordIndex,
  getWordGlowThemeSpec,
  isReadableWordToken,
  loadBionicConfig,
  loadWordPacerConfig,
  MAX_PACER_WPM,
  MIN_PACER_WPM,
  resolveReadableWordRange,
  sanitizeBionicConfig,
  sanitizeWordPacerConfig,
  saveBionicConfig,
  saveWordPacerConfig,
  splitTextIntoWordTokens,
  WORD_PACER_STORAGE_KEY,
} from './bionicReading';

test('bionicReading: computes fixation lengths scaling cleanly across subtle, balanced, and strong', () => {
  assert.equal(computeFixationLength(0, 'balanced'), 0);
  assert.equal(computeFixationLength(1, 'subtle'), 0);
  assert.equal(computeFixationLength(1, 'balanced'), 1);
  assert.equal(computeFixationLength(1, 'strong'), 1);

  const len = 10; // e.g. "myocardial"
  const s = computeFixationLength(len, 'subtle');
  const b = computeFixationLength(len, 'balanced');
  const st = computeFixationLength(len, 'strong');
  assert.ok(s >= 3);
  assert.ok(s <= b);
  assert.ok(b <= st);
  assert.ok(st < len);
});

test('bionicReading: splits plain, punctuated, and compound clinical terms losslessly', () => {
  const wrapped = computeBionicSplit('(tachycardia),', 'balanced');
  assert.equal(wrapped.isReadable, true);
  assert.equal(wrapped.leading, '(');
  assert.equal(wrapped.trailing, '),');
  assert.equal(wrapped.segments.length, 1);
  assert.equal(wrapped.segments[0].prefix + wrapped.segments[0].suffix, 'tachycardia');
  assert.ok(wrapped.segments[0].prefix.length >= 4);

  const compound = computeBionicSplit('beta-blocker', 'balanced');
  assert.equal(compound.isReadable, true);
  assert.equal(compound.segments.length, 2);
  assert.equal(compound.segments[0].sep, '-');
  assert.equal(compound.segments[0].prefix, 'be');
  assert.equal(compound.segments[0].suffix, 'ta');
  assert.ok(compound.segments[1].prefix.length >= 3);
  assert.equal(compound.segments[1].prefix + compound.segments[1].suffix, 'blocker');

  const slashDose = computeBionicSplit('mg/kg', 'strong');
  assert.equal(slashDose.segments.length, 2);
  assert.equal(slashDose.segments[0].sep, '/');

  const purePunct = computeBionicSplit('—', 'balanced');
  assert.equal(purePunct.isReadable, false);
  assert.equal(purePunct.segments.length, 0);
});

test('bionicReading: tokenizes mixed whitespace and clinical text losslessly', () => {
  const sample = 'Administer 5 mg/kg — STAT.';
  const tokens = splitTextIntoWordTokens(sample);
  assert.equal(tokens.map((t) => t.text).join(''), sample);
  assert.deepEqual(
    tokens.filter((t) => t.isReadable).map((t) => t.text),
    ['Administer', '5', 'mg/kg', 'STAT.']
  );
  assert.equal(isReadableWordToken('—'), false);
  assert.equal(isReadableWordToken('α-adrenergic'), true);
});

test('wordPacer: skips non-readable separators cleanly in forward, backward, and multi-word chunk steps', () => {
  const words = [
    { text: '•' },
    { text: 'Acute' },
    { text: 'myocardial' },
    { text: '—' },
    { text: 'infarction.' },
    { text: 'Treat' },
    { text: 'early' },
  ];

  assert.equal(findFirstReadableWordIndex(words), 1);
  assert.equal(findFirstReadableWordIndex([{ text: '—' }, { text: '•' }]), null);

  // 1-word chunking
  assert.equal(findNextReadableWordIndex(words, 1, 1, 1), 2);
  assert.equal(findNextReadableWordIndex(words, 2, 1, 1), 4); // skips '—' at index 3
  assert.equal(findNextReadableWordIndex(words, 6, 1, 1), null); // end of page
  assert.equal(findNextReadableWordIndex(words, 4, -1, 1), 2); // skips '—' backward
  assert.equal(findNextReadableWordIndex(words, 1, -1, 1), null); // start of page

  // 2-word and 3-word chunking
  assert.deepEqual(resolveReadableWordRange(words, 2, 2), [2, 4]);
  assert.equal(findNextReadableWordIndex(words, 1, 1, 2), 4);
  assert.equal(findNextReadableWordIndex(words, 5, -1, 2), 2);
  assert.equal(findLastReadableChunkStartIndex(words, 2), 5);
  assert.equal(findLastReadableChunkStartIndex(words, 3), 4);
});

test('wordPacer: computes calibrated dwell durations with punctuation and long-word scaling', () => {
  const baseMs = computePacerChunkDwellMs(['treat', 'now'], 300, false);
  assert.equal(baseMs, 400); // 2 words * (60000 / 300)

  const commaMs = computePacerChunkDwellMs(['treat,'], 300, true);
  const periodMs = computePacerChunkDwellMs(['treat.'], 300, true);
  const noPauseMs = computePacerChunkDwellMs(['treat.'], 300, false);
  assert.equal(noPauseMs, 200);
  assert.ok(commaMs > noPauseMs);
  assert.ok(periodMs > commaMs);

  const longTermMs = computePacerChunkDwellMs(['electrocardiography'], 300, true);
  assert.ok(longTermMs > 200);
});

test('bionicReading & wordPacer: clamps WPM, sanitizes configs, and round-trips storage cleanly', () => {
  assert.equal(clampPacerWpm(40), MIN_PACER_WPM);
  assert.equal(clampPacerWpm(999), MAX_PACER_WPM);
  assert.equal(clampPacerWpm(Number.NaN), DEFAULT_PACER_WPM);

  assert.deepEqual(sanitizeBionicConfig(null), DEFAULT_BIONIC_CONFIG);
  assert.deepEqual(
    sanitizeBionicConfig({ enabled: true, strength: 'invalid', dimSuffix: 'nope' }),
    {
      enabled: true,
      strength: 'balanced',
      dimSuffix: true,
    }
  );

  assert.deepEqual(sanitizeWordPacerConfig({ enabled: true, wpm: 900, chunkSize: 5 }), {
    enabled: true,
    wpm: MAX_PACER_WPM,
    chunkSize: DEFAULT_WORD_PACER_CONFIG.chunkSize,
    punctuationPauses: true,
  });

  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v);
    },
  };

  saveBionicConfig({ enabled: true, strength: 'strong', dimSuffix: false }, storage);
  assert.equal(mem.has(BIONIC_READING_STORAGE_KEY), true);
  assert.deepEqual(loadBionicConfig(storage), {
    enabled: true,
    strength: 'strong',
    dimSuffix: false,
  });

  saveWordPacerConfig(
    { enabled: true, wpm: 340, chunkSize: 3, punctuationPauses: false },
    storage
  );
  assert.equal(mem.has(WORD_PACER_STORAGE_KEY), true);
  assert.deepEqual(loadWordPacerConfig(storage), {
    enabled: true,
    wpm: 340,
    chunkSize: 3,
    punctuationPauses: false,
  });
});

test('wordGlowThemeSpec: uses luminous halo on Daylight/Night and blur-free high-contrast frames on E-Ink', () => {
  const paper = getWordGlowThemeSpec('paper');
  const night = getWordGlowThemeSpec('night');
  const eink = getWordGlowThemeSpec('eink');
  const einkDark = getWordGlowThemeSpec('eink-dark');

  assert.equal(paper.isEink, false);
  assert.ok(paper.shadowCss.includes('drop-shadow'));
  assert.equal(night.isEink, false);
  assert.ok(night.shadowCss.includes('drop-shadow'));

  assert.equal(eink.isEink, true);
  assert.equal(eink.strokeColor, '#000000');
  assert.equal(eink.shadowCss, 'none');

  assert.equal(einkDark.isEink, true);
  assert.equal(einkDark.strokeColor, '#FFFFFF');
  assert.equal(einkDark.shadowCss, 'none');
});
