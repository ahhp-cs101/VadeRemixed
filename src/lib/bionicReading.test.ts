import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BIONIC_READING_STORAGE_KEY,
  buildPdfBionicSvgRectPath,
  clampPacerWpm,
  computeBionicSplit,
  computeFixationLength,
  computePacerChunkDwellMs,
  computePdfWordsBionicGeometry,
  DEFAULT_BIONIC_CONFIG,
  DEFAULT_PACER_WPM,
  DEFAULT_WORD_PACER_CONFIG,
  findFirstReadableWordIndex,
  findLastReadableChunkStartIndex,
  findNextReadableWordIndex,
  getPdfBionicThemeSpec,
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

test('pdfBionicGeometry: computes ordered stem/suffix rects, compound splits, and Word Glow suffix exemptions', () => {
  const words = [
    { text: '—', x1: 40, y1: 700, x2: 48, y2: 712 },
    { text: 'myocardial', x1: 60, y1: 700, x2: 140, y2: 712 },
    { text: 'beta-blocker', x1: 150, y1: 700, x2: 240, y2: 712 },
  ];

  // With dimSuffix = true and no exemption: 1 stem + 1 suffix for 'myocardial', 2 stems + 2 suffixes for 'beta-blocker'
  const full = computePdfWordsBionicGeometry(words, 'balanced', true);
  assert.equal(full.stemRects.length, 3);
  assert.equal(full.suffixRects.length, 3);
  assert.equal(full.stemRects[0].wordIndex, 1);
  assert.ok(full.stemRects[0].x1 >= 60 && full.stemRects[0].x2 < full.suffixRects[0].x2);
  assert.ok(Math.abs(full.stemRects[0].x2 - full.suffixRects[0].x1) < 0.01);

  // Exempting active Word Glow index 1 ('myocardial') skips its suffix softening while keeping stems darkened
  const exemptGlow = computePdfWordsBionicGeometry(words, 'balanced', true, new Set([1]));
  assert.equal(exemptGlow.stemRects.length, 3);
  assert.equal(exemptGlow.suffixRects.length, 2);
  assert.ok(exemptGlow.suffixRects.every((r) => r.wordIndex !== 1));

  // Disabling dimSuffix suppresses all suffix veils while retaining darkened stems
  const stemsOnly = computePdfWordsBionicGeometry(words, 'strong', false);
  assert.equal(stemsOnly.stemRects.length, 3);
  assert.equal(stemsOnly.suffixRects.length, 0);

  // SVG rect path serialization flips Y cleanly from PDF bottom-up space to top-down CSS pixels
  const pathD = buildPdfBionicSvgRectPath(
    [{ x1: 100, y1: 688, x2: 140, y2: 700, wordIndex: 0 }],
    { pdfHeight: 800, scale: 2 },
    0,
    0
  );
  assert.equal(pathD, 'M200.0,200.0h80.0v24.0h-80.0z');
});

test('pdfBionicThemeSpec: adapts blend modes, suffix veils, and stem passes across all 4 themes', () => {
  const paper = getPdfBionicThemeSpec('paper', 'balanced');
  const night = getPdfBionicThemeSpec('night', 'balanced');
  const eink = getPdfBionicThemeSpec('eink', 'subtle');
  const einkDark = getPdfBionicThemeSpec('eink-dark', 'strong');

  assert.equal(paper.blendMode, 'darken');
  assert.equal(paper.isEink, false);
  assert.equal(eink.blendMode, 'darken');
  assert.equal(eink.isEink, true);
  assert.equal(night.blendMode, 'lighten');
  assert.equal(night.isEink, false);
  assert.equal(einkDark.blendMode, 'lighten');
  assert.equal(einkDark.isEink, true);

  assert.ok(eink.stemAlpha < paper.stemAlpha);
  assert.ok(paper.stemAlpha < einkDark.stemAlpha);
  assert.ok(eink.stemOffsetsCssPx.length < einkDark.stemOffsetsCssPx.length);
});
