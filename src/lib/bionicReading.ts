import type { ReaderPaperMode } from '../types/vade';

export type BionicStrength = 'subtle' | 'balanced' | 'strong';
export type PacerChunkSize = 1 | 2 | 3;

export interface BionicReadingConfig {
  enabled: boolean;
  strength: BionicStrength;
  dimSuffix: boolean;
}

export interface WordPacerConfig {
  enabled: boolean;
  wpm: number;
  chunkSize: PacerChunkSize;
  punctuationPauses: boolean;
}

export interface BionicWordSegment {
  prefix: string;
  suffix: string;
  sep: string;
}

export interface BionicWordSplit {
  leading: string;
  segments: BionicWordSegment[];
  trailing: string;
  isReadable: boolean;
}

export interface TextWordToken {
  text: string;
  isSpace: boolean;
  isReadable: boolean;
}

export interface WordGlowThemeSpec {
  fillRgba: string;
  strokeColor: string;
  strokeWidthPx: number;
  shadowCss: string;
  isEink: boolean;
}

export const BIONIC_READING_STORAGE_KEY = 'vade_bionic_reading_v1';
export const WORD_PACER_STORAGE_KEY = 'vade_word_pacer_v1';

export const MIN_PACER_WPM = 120;
export const MAX_PACER_WPM = 600;
export const DEFAULT_PACER_WPM = 260;
export const PACER_WPM_STEP = 25;

export const BIONIC_STRENGTH_LABELS: Record<BionicStrength, string> = {
  subtle: 'Subtle',
  balanced: 'Balanced',
  strong: 'Strong',
};

export const DEFAULT_BIONIC_CONFIG: BionicReadingConfig = {
  enabled: false,
  strength: 'balanced',
  dimSuffix: true,
};

export const DEFAULT_WORD_PACER_CONFIG: WordPacerConfig = {
  enabled: false,
  wpm: DEFAULT_PACER_WPM,
  chunkSize: 1,
  punctuationPauses: true,
};

const READABLE_CHAR_RE = /[A-Za-z0-9\u00C0-\u024F\u0370-\u03FF]/;
const LEADING_PUNCT_RE = /^[^A-Za-z0-9\u00C0-\u024F\u0370-\u03FF]+/;
const TRAILING_PUNCT_RE = /[^A-Za-z0-9\u00C0-\u024F\u0370-\u03FF]+$/;
const SENTENCE_END_RE = /[.!?]["')\]]*$/;
const CLAUSE_END_RE = /[,;:—–]["')\]]*$/;

export function clampPacerWpm(wpm: number): number {
  if (!Number.isFinite(wpm)) return DEFAULT_PACER_WPM;
  return Math.round(Math.min(MAX_PACER_WPM, Math.max(MIN_PACER_WPM, wpm)));
}

export function sanitizeBionicConfig(raw: unknown): BionicReadingConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_BIONIC_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  const strength: BionicStrength =
    obj.strength === 'subtle' || obj.strength === 'balanced' || obj.strength === 'strong'
      ? obj.strength
      : DEFAULT_BIONIC_CONFIG.strength;
  return {
    enabled:
      typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_BIONIC_CONFIG.enabled,
    strength,
    dimSuffix:
      typeof obj.dimSuffix === 'boolean'
        ? obj.dimSuffix
        : DEFAULT_BIONIC_CONFIG.dimSuffix,
  };
}

export function sanitizeWordPacerConfig(raw: unknown): WordPacerConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_WORD_PACER_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  const chunkSize: PacerChunkSize =
    obj.chunkSize === 1 || obj.chunkSize === 2 || obj.chunkSize === 3
      ? obj.chunkSize
      : DEFAULT_WORD_PACER_CONFIG.chunkSize;
  const wpm =
    typeof obj.wpm === 'number'
      ? clampPacerWpm(obj.wpm)
      : DEFAULT_WORD_PACER_CONFIG.wpm;
  return {
    enabled:
      typeof obj.enabled === 'boolean'
        ? obj.enabled
        : DEFAULT_WORD_PACER_CONFIG.enabled,
    wpm,
    chunkSize,
    punctuationPauses:
      typeof obj.punctuationPauses === 'boolean'
        ? obj.punctuationPauses
        : DEFAULT_WORD_PACER_CONFIG.punctuationPauses,
  };
}

export function loadBionicConfig(
  storage?: Pick<Storage, 'getItem'>
): BionicReadingConfig {
  try {
    const store =
      storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    const raw = store?.getItem(BIONIC_READING_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_BIONIC_CONFIG };
    return sanitizeBionicConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_BIONIC_CONFIG };
  }
}

export function saveBionicConfig(
  config: BionicReadingConfig,
  storage?: Pick<Storage, 'setItem'>
): void {
  try {
    const store =
      storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    store?.setItem(
      BIONIC_READING_STORAGE_KEY,
      JSON.stringify(sanitizeBionicConfig(config))
    );
  } catch {
    // Ignore private mode / storage quota restrictions
  }
}

export function loadWordPacerConfig(
  storage?: Pick<Storage, 'getItem'>
): WordPacerConfig {
  try {
    const store =
      storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    const raw = store?.getItem(WORD_PACER_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_WORD_PACER_CONFIG };
    return sanitizeWordPacerConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_WORD_PACER_CONFIG };
  }
}

export function saveWordPacerConfig(
  config: WordPacerConfig,
  storage?: Pick<Storage, 'setItem'>
): void {
  try {
    const store =
      storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    store?.setItem(
      WORD_PACER_STORAGE_KEY,
      JSON.stringify(sanitizeWordPacerConfig(config))
    );
  } catch {
    // Ignore private mode / storage quota restrictions
  }
}

/**
 * True when a non-whitespace token carries alphanumeric or Greek clinical text
 * rather than standalone punctuation (e.g. "—", "•", "|").
 */
export function isReadableWordToken(token: string): boolean {
  return Boolean(token) && READABLE_CHAR_RE.test(token);
}

/**
 * Deterministic Bionic fixation stem length tuned for clinical readability.
 */
export function computeFixationLength(
  coreLength: number,
  strength: BionicStrength
): number {
  if (coreLength <= 0) return 0;
  if (coreLength === 1) {
    return strength === 'subtle' ? 0 : 1;
  }
  if (strength === 'subtle') {
    if (coreLength <= 3) return 1;
    if (coreLength <= 6) return 2;
    if (coreLength <= 9) return 3;
    return Math.min(coreLength - 1, Math.max(3, Math.round(coreLength * 0.34)));
  }
  if (strength === 'strong') {
    if (coreLength <= 2) return 1;
    if (coreLength === 3) return 2;
    if (coreLength <= 5) return 3;
    if (coreLength <= 7) return 4;
    return Math.min(coreLength - 1, Math.ceil(coreLength * 0.58));
  }
  // Balanced (~45% fixation)
  if (coreLength <= 2) return 1;
  if (coreLength <= 4) return 2;
  if (coreLength <= 7) return 3;
  if (coreLength <= 9) return 4;
  return Math.min(coreLength - 1, Math.max(4, Math.round(coreLength * 0.45)));
}

/**
 * Splits a single word token into leading punctuation, hyphen/slash-aware
 * fixation prefix/suffix segments, and trailing punctuation.
 */
export function computeBionicSplit(
  word: string,
  strength: BionicStrength
): BionicWordSplit {
  if (!word || !isReadableWordToken(word)) {
    return {
      leading: word,
      segments: [],
      trailing: '',
      isReadable: false,
    };
  }

  const leadingMatch = word.match(LEADING_PUNCT_RE);
  const leading = leadingMatch ? leadingMatch[0] : '';
  const withoutLeading = leading ? word.slice(leading.length) : word;

  const trailingMatch = withoutLeading.match(TRAILING_PUNCT_RE);
  const trailing = trailingMatch ? trailingMatch[0] : '';
  const core = trailing
    ? withoutLeading.slice(0, withoutLeading.length - trailing.length)
    : withoutLeading;

  if (!core) {
    return {
      leading: word,
      segments: [],
      trailing: '',
      isReadable: false,
    };
  }

  // Split compound clinical terms on hyphens or slashes (e.g. "beta-blocker", "mg/kg")
  const parts = core.split(/([-–/])/);
  const segments: BionicWordSegment[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const sub = parts[i] ?? '';
    const sep = parts[i + 1] ?? '';
    const fixLen = computeFixationLength(sub.length, strength);
    segments.push({
      prefix: sub.slice(0, fixLen),
      suffix: sub.slice(fixLen),
      sep,
    });
  }

  return {
    leading,
    segments,
    trailing,
    isReadable: true,
  };
}

/**
 * Splits a text run cleanly into alternating whitespace and non-whitespace tokens
 * while preserving exact character order.
 */
export function splitTextIntoWordTokens(text: string): TextWordToken[] {
  if (!text) return [];
  const matches = text.match(/\S+|\s+/g);
  if (!matches) return [];
  return matches.map((part) => {
    const isSpace = /^\s+$/.test(part);
    return {
      text: part,
      isSpace,
      isReadable: !isSpace && isReadableWordToken(part),
    };
  });
}

export interface PacerWordTokenLike {
  text: string;
  isBodyContent?: boolean;
}

/**
 * True when a token represents genuine page body content rather than standalone
 * punctuation or running margin chrome (headers, footers, page numbers, watermarks).
 */
export function isPacerBodyWord(token: PacerWordTokenLike): boolean {
  return token.isBodyContent !== false && isReadableWordToken(token.text);
}

/**
 * Finds the first readable body content word index on a page, or null if scanned / margin-only.
 */
export function findFirstReadableWordIndex(
  tokens: ReadonlyArray<PacerWordTokenLike>
): number | null {
  for (let i = 0; i < tokens.length; i++) {
    if (isPacerBodyWord(tokens[i])) return i;
  }
  return null;
}

/**
 * Resolves up to `chunkSize` readable body words starting at `startIndex`.
 * If `startIndex` explicitly targets a filtered margin word via manual tap override,
 * returns `[safeStart]` so the user sees immediate visual glow feedback there.
 */
export function resolveReadableWordRange(
  tokens: ReadonlyArray<PacerWordTokenLike>,
  startIndex: number,
  chunkSize: PacerChunkSize
): number[] {
  if (tokens.length === 0) return [];
  const safeStart = Math.max(0, Math.min(tokens.length - 1, Math.round(startIndex)));
  if (tokens[safeStart].isBodyContent === false && isReadableWordToken(tokens[safeStart].text)) {
    return [safeStart];
  }
  const out: number[] = [];
  for (let i = safeStart; i < tokens.length && out.length < chunkSize; i++) {
    if (isPacerBodyWord(tokens[i])) {
      out.push(i);
    }
  }
  return out;
}

/**
 * Computes the next readable body chunk start index in forward (+1) or backward (-1)
 * reading order, skipping non-readable punctuation and filtered margin chrome and
 * returning `null` when crossing a page boundary.
 */
export function findNextReadableWordIndex(
  tokens: ReadonlyArray<PacerWordTokenLike>,
  currentStartIndex: number,
  direction: 1 | -1,
  chunkSize: PacerChunkSize
): number | null {
  if (tokens.length === 0) return null;
  if (direction === 1) {
    const clampedCur = Math.max(0, Math.min(tokens.length - 1, Math.round(currentStartIndex)));
    const curIsFilteredOverride = tokens[clampedCur]?.isBodyContent === false;
    const curChunk = curIsFilteredOverride
      ? [clampedCur]
      : resolveReadableWordRange(tokens, clampedCur, chunkSize);
    const searchFrom =
      curChunk.length > 0
        ? curChunk[curChunk.length - 1] + 1
        : Math.max(0, clampedCur + 1);
    for (let i = searchFrom; i < tokens.length; i++) {
      if (isPacerBodyWord(tokens[i])) {
        return i;
      }
    }
    return null;
  }

  // Backward step: collect up to `chunkSize` readable body words strictly before `currentStartIndex`
  const clampedStart = Math.min(tokens.length, Math.max(0, currentStartIndex));
  const collected: number[] = [];
  for (let i = clampedStart - 1; i >= 0 && collected.length < chunkSize; i--) {
    if (isPacerBodyWord(tokens[i])) {
      collected.push(i);
    }
  }
  if (collected.length === 0) return null;
  return collected[collected.length - 1];
}

/**
 * Resolves the starting index of the final body chunk on a page (used when stepping
 * backward onto the previous page).
 */
export function findLastReadableChunkStartIndex(
  tokens: ReadonlyArray<PacerWordTokenLike>,
  chunkSize: PacerChunkSize
): number | null {
  if (tokens.length === 0) return null;
  const collected: number[] = [];
  for (let i = tokens.length - 1; i >= 0 && collected.length < chunkSize; i--) {
    if (isPacerBodyWord(tokens[i])) {
      collected.push(i);
    }
  }
  if (collected.length === 0) return null;
  return collected[collected.length - 1];
}

/**
 * Computes natural adaptive dwell duration (ms) for an active chunk of words
 * at the target WPM, giving subtle breathing room at clauses, sentence boundaries,
 * and long pharmacological/clinical terms.
 */
export function computePacerChunkDwellMs(
  wordsChunk: ReadonlyArray<string>,
  wpm: number,
  punctuationPauses: boolean
): number {
  const safeWpm = clampPacerWpm(wpm);
  const wordMs = 60_000 / safeWpm;
  const count = Math.max(1, wordsChunk.length);
  let multiplier = count;

  if (punctuationPauses && wordsChunk.length > 0) {
    let longWordBonus = 0;
    for (const raw of wordsChunk) {
      const alphaLen = raw.replace(/[^A-Za-z0-9\u00C0-\u024F\u0370-\u03FF]/g, '').length;
      if (alphaLen >= 10) {
        longWordBonus += 0.16;
      }
    }
    multiplier += Math.min(0.45, longWordBonus);

    const lastWord = wordsChunk[wordsChunk.length - 1].trim();
    if (SENTENCE_END_RE.test(lastWord)) {
      multiplier += 0.65;
    } else if (CLAUSE_END_RE.test(lastWord)) {
      multiplier += 0.28;
    }
  }

  return Math.max(45, Math.round(wordMs * multiplier));
}

/**
 * Returns theme-accurate Word Glow visual styling across Daylight, Night Call,
 * E-Ink Light, and E-Ink Dark (high-contrast border frame with zero blur on E-Ink).
 */
export function getWordGlowThemeSpec(paperMode: ReaderPaperMode): WordGlowThemeSpec {
  if (paperMode === 'eink') {
    return {
      fillRgba: 'rgba(0, 0, 0, 0.12)',
      strokeColor: '#000000',
      strokeWidthPx: 2,
      shadowCss: 'none',
      isEink: true,
    };
  }
  if (paperMode === 'eink-dark') {
    return {
      fillRgba: 'rgba(255, 255, 255, 0.20)',
      strokeColor: '#FFFFFF',
      strokeWidthPx: 2,
      shadowCss: 'none',
      isEink: true,
    };
  }
  if (paperMode === 'night') {
    return {
      fillRgba: 'rgba(102, 191, 175, 0.28)',
      strokeColor: 'rgba(124, 208, 191, 0.85)',
      strokeWidthPx: 1.5,
      shadowCss:
        'drop-shadow(0 0 8px rgba(102, 191, 175, 0.72)) drop-shadow(0 0 3px rgba(124, 208, 191, 0.5))',
      isEink: false,
    };
  }
  return {
    fillRgba: 'rgba(77, 168, 151, 0.24)',
    strokeColor: 'rgba(30, 77, 69, 0.72)',
    strokeWidthPx: 1.4,
    shadowCss:
      'drop-shadow(0 0 7px rgba(77, 168, 151, 0.62)) drop-shadow(0 0 2px rgba(30, 77, 69, 0.35))',
    isEink: false,
  };
}

export interface PdfBionicRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  wordIndex: number;
}

export interface PdfBionicPageGeometry {
  stemRects: PdfBionicRect[];
  suffixRects: PdfBionicRect[];
}

export interface PdfBionicThemeSpec {
  suffixVeilRgba: string;
  stemAlpha: number;
  stemOffsetsCssPx: ReadonlyArray<{ dx: number; dy: number }>;
  blendMode: 'darken' | 'lighten';
  isEink: boolean;
}

export interface PdfBionicWordLike {
  text: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  isBodyContent?: boolean;
}

function estimateBionicCharWeight(ch: string): number {
  if (ch === ' ' || ch === '\u00A0') return 0.28;
  if (
    ch === 'i' ||
    ch === 'l' ||
    ch === 'I' ||
    ch === '.' ||
    ch === ',' ||
    ch === ':' ||
    ch === ';' ||
    ch === '\'' ||
    ch === '!' ||
    ch === '|'
  ) {
    return 0.30;
  }
  if (
    ch === 'f' ||
    ch === 'j' ||
    ch === 'r' ||
    ch === 't' ||
    ch === '(' ||
    ch === ')' ||
    ch === '[' ||
    ch === ']' ||
    ch === '-' ||
    ch === '/'
  ) {
    return 0.38;
  }
  if (ch === 'm' || ch === 'w') return 0.80;
  if (ch === 'M' || ch === 'W' || ch === '—' || ch === '%') return 0.92;
  if (ch >= 'A' && ch <= 'Z') return 0.72;
  return 0.52;
}

/**
 * Computes proportional PDF user-space bounding rectangles for Bionic word stems
 * and optional softened word endings across every readable word on a PDF page.
 * Exempt word indices (e.g. active Word Glow chunk) skip suffix softening so
 * the illuminated phrase always stays at full crispness.
 */
export function computePdfWordsBionicGeometry(
  words: ReadonlyArray<PdfBionicWordLike>,
  strength: BionicStrength,
  dimSuffix: boolean,
  exemptIndices?: ReadonlySet<number>
): PdfBionicPageGeometry {
  if (words.length === 0) {
    return { stemRects: [], suffixRects: [] };
  }

  const stemRects: PdfBionicRect[] = [];
  const suffixRects: PdfBionicRect[] = [];

  for (let wordIdx = 0; wordIdx < words.length; wordIdx++) {
    const w = words[wordIdx];
    if (w.isBodyContent === false) continue;
    const spanW = w.x2 - w.x1;
    const spanH = w.y2 - w.y1;
    if (!w.text || spanW <= 0.5 || spanH <= 0.5) continue;

    const split = computeBionicSplit(w.text, strength);
    if (!split.isReadable || split.segments.length === 0) continue;

    const totalLen = w.text.length;
    const cumWeights = new Float64Array(totalLen + 1);
    for (let i = 0; i < totalLen; i++) {
      cumWeights[i + 1] = cumWeights[i] + estimateBionicCharWeight(w.text[i]);
    }
    const totalWeight = cumWeights[totalLen] || 1;
    const isExempt = Boolean(exemptIndices?.has(wordIdx));

    let cursor = split.leading.length;
    for (const seg of split.segments) {
      if (seg.prefix.length > 0) {
        const nextCursor = cursor + seg.prefix.length;
        const rx1 = w.x1 + spanW * (cumWeights[cursor] / totalWeight);
        const rx2 = w.x1 + spanW * (cumWeights[nextCursor] / totalWeight);
        if (rx2 - rx1 > 0.4) {
          stemRects.push({
            x1: rx1,
            y1: w.y1,
            x2: rx2,
            y2: w.y2,
            wordIndex: wordIdx,
          });
        }
        cursor = nextCursor;
      }

      if (seg.suffix.length > 0) {
        const nextCursor = cursor + seg.suffix.length;
        if (dimSuffix && !isExempt) {
          const rx1 = w.x1 + spanW * (cumWeights[cursor] / totalWeight);
          const rx2 = w.x1 + spanW * (cumWeights[nextCursor] / totalWeight);
          if (rx2 - rx1 > 0.4) {
            suffixRects.push({
              x1: rx1,
              y1: w.y1,
              x2: rx2,
              y2: w.y2,
              wordIndex: wordIdx,
            });
          }
        }
        cursor = nextCursor;
      }

      if (seg.sep.length > 0) {
        cursor += seg.sep.length;
      }
    }
  }

  return { stemRects, suffixRects };
}

/**
 * Serializes axis-aligned PDF bounding rects into a single SVG `<path d="..." />`
 * string in viewport CSS pixels so hundreds of words render in one composited node.
 */
export function buildPdfBionicSvgRectPath(
  rects: ReadonlyArray<PdfBionicRect>,
  pageViewport: { pdfHeight: number; scale: number },
  padX = 0.4,
  padY = 0.3
): string {
  if (rects.length === 0) return '';
  const { pdfHeight, scale } = pageViewport;
  const parts: string[] = [];
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    const x = r.x1 * scale - padX;
    const y = (pdfHeight - r.y2) * scale - padY;
    const w = Math.max(1, (r.x2 - r.x1) * scale + padX * 2);
    const h = Math.max(2, (r.y2 - r.y1) * scale + padY * 2);
    parts.push(
      `M${x.toFixed(1)},${y.toFixed(1)}h${w.toFixed(1)}v${h.toFixed(1)}h${(-w).toFixed(1)}z`
    );
  }
  return parts.join('');
}

/**
 * Theme-accurate Bionic PDF rendering spec across all 4 display themes:
 * Daylight (`paper`), Night Call (`night`), Light E-Ink (`eink`), and Dark E-Ink (`eink-dark`).
 */
export function getPdfBionicThemeSpec(
  paperMode: ReaderPaperMode,
  strength: BionicStrength
): PdfBionicThemeSpec {
  const stemOffsetsCssPx =
    strength === 'strong'
      ? [
          { dx: 0.62, dy: 0 },
          { dx: 0.34, dy: 0.24 },
          { dx: -0.18, dy: 0 },
        ]
      : strength === 'subtle'
      ? [{ dx: 0.32, dy: 0 }]
      : [
          { dx: 0.46, dy: 0 },
          { dx: -0.14, dy: 0.16 },
        ];

  const stemAlpha = strength === 'strong' ? 0.96 : strength === 'subtle' ? 0.72 : 0.88;

  if (paperMode === 'eink') {
    return {
      suffixVeilRgba: 'rgba(255, 255, 255, 0.34)',
      stemAlpha,
      stemOffsetsCssPx,
      blendMode: 'darken',
      isEink: true,
    };
  }
  if (paperMode === 'eink-dark') {
    return {
      suffixVeilRgba: 'rgba(0, 0, 0, 0.42)',
      stemAlpha,
      stemOffsetsCssPx,
      blendMode: 'lighten',
      isEink: true,
    };
  }
  if (paperMode === 'night') {
    return {
      suffixVeilRgba: 'rgba(28, 31, 34, 0.46)',
      stemAlpha,
      stemOffsetsCssPx,
      blendMode: 'lighten',
      isEink: false,
    };
  }
  return {
    suffixVeilRgba: 'rgba(255, 255, 255, 0.44)',
    stemAlpha,
    stemOffsetsCssPx,
    blendMode: 'darken',
    isEink: false,
  };
}

