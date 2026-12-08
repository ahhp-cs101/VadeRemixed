/**
 * 3-Tier Deterministic Clinical Speech Normalizer.
 *
 * Layer 1: User-defined Custom Pronunciation Dictionary (highest precedence).
 * Layer 2: Structural Clinical Grammar Parser (numeric ranges, dilution ratios,
 *          parametric dosing schedules q<N>h, and compositional unit/rate chains).
 * Layer 3: Curated Built-in Clinical Lexicon + Context Guards + Safe Passthrough
 *          (preserving ambiguous prose words, Roman-numeral stages, and unseen terms).
 */

import { isPacerBodyWord, type PacerWordTokenLike } from './bionicReading';
import type { CustomPronunciationRule } from './speechPreferences';

export interface NormalizeSpeechOptions {
  expandClinicalNotation?: boolean;
  customRules?: ReadonlyArray<CustomPronunciationRule>;
  /** Controls whether unmasked text vs pre-reveal cloze blanks are spoken as ", blank, ". */
  maskCloze?: boolean;
  /** Enables gentle consonant-acronym spacing when targeting simpler offline device voices. */
  targetEngine?: 'device' | 'standard';
}

export interface SpeechWordWeight {
  wordIndex: number;
  weight: number;
  charWeight?: number;
}

export interface SpeechSentenceChunk {
  chunkIndex: number;
  pageNumber: number;
  displayText: string;
  spokenText: string;
  startWordIndex: number;
  endWordIndex: number;
  wordWeights: SpeechWordWeight[];
  wordTexts?: string[];
}

interface UnitSpec {
  singular: string;
  plural: string;
  /** Units like "g", "L", "h", "d", "U", "s" are ambiguous alone in prose and require numeric/slash context. */
  strictContext?: boolean;
}

const UNIT_SPECS: Record<string, UnitSpec> = {
  mcg: { singular: 'microgram', plural: 'micrograms' },
  ug: { singular: 'microgram', plural: 'micrograms' },
  'μg': { singular: 'microgram', plural: 'micrograms' },
  'µg': { singular: 'microgram', plural: 'micrograms' },
  mg: { singular: 'milligram', plural: 'milligrams' },
  ng: { singular: 'nanogram', plural: 'nanograms' },
  pg: { singular: 'picogram', plural: 'picograms' },
  gm: { singular: 'gram', plural: 'grams' },
  gms: { singular: 'gram', plural: 'grams' },
  g: { singular: 'gram', plural: 'grams', strictContext: true },
  kg: { singular: 'kilogram', plural: 'kilograms' },
  meq: { singular: 'milliequivalent', plural: 'milliequivalents' },
  mmol: { singular: 'millimole', plural: 'millimoles' },
  umol: { singular: 'micromole', plural: 'micromoles' },
  'μmol': { singular: 'micromole', plural: 'micromoles' },
  mol: { singular: 'mole', plural: 'moles' },
  mosm: { singular: 'milliosmole', plural: 'milliosmoles' },
  iu: { singular: 'international unit', plural: 'international units' },
  u: { singular: 'unit', plural: 'units', strictContext: true },
  ml: { singular: 'milliliter', plural: 'milliliters' },
  cc: { singular: 'cubic centimeter', plural: 'cubic centimeters' },
  dl: { singular: 'deciliter', plural: 'deciliters' },
  ul: { singular: 'microliter', plural: 'microliters' },
  'μl': { singular: 'microliter', plural: 'microliters' },
  l: { singular: 'liter', plural: 'liters', strictContext: true },
  mmhg: { singular: 'millimeter of mercury', plural: 'millimeters of mercury' },
  cmh2o: { singular: 'centimeter of water', plural: 'centimeters of water' },
  kpa: { singular: 'kilopascal', plural: 'kilopascals' },
  min: { singular: 'minute', plural: 'minutes' },
  mins: { singular: 'minute', plural: 'minutes' },
  hr: { singular: 'hour', plural: 'hours' },
  hrs: { singular: 'hour', plural: 'hours' },
  h: { singular: 'hour', plural: 'hours', strictContext: true },
  sec: { singular: 'second', plural: 'seconds' },
  s: { singular: 'second', plural: 'seconds', strictContext: true },
  day: { singular: 'day', plural: 'days' },
  d: { singular: 'day', plural: 'days', strictContext: true },
  wk: { singular: 'week', plural: 'weeks' },
  wks: { singular: 'week', plural: 'weeks' },
  m2: { singular: 'square meter', plural: 'square meters' },
  'm²': { singular: 'square meter', plural: 'square meters' },
  bpm: { singular: 'beat per minute', plural: 'beats per minute' },
  kcal: { singular: 'kilocalorie', plural: 'kilocalories' },
};

const UNIT_ALTERNATION = Object.keys(UNIT_SPECS)
  .sort((a, b) => b.length - a.length)
  .map(escapeRegExp)
  .join('|');

const UNIT_START_BOUNDARY = '(?<![A-Za-z0-9_μµ²])';
const UNIT_END_BOUNDARY = '(?![A-Za-z0-9_μµ²])';

const UNIT_CHAIN_RE = new RegExp(
  `(?:(\\d+(?:,\\d{3})*(?:\\.\\d+)?(?:\\s+to\\s+\\d+(?:,\\d{3})*(?:\\.\\d+)?)?)\\s*)?${UNIT_START_BOUNDARY}(${UNIT_ALTERNATION})((?:\\/(?:${UNIT_ALTERNATION}))+)${UNIT_END_BOUNDARY}`,
  'gi'
);

const NUMERIC_SINGLE_UNIT_RE = new RegExp(
  `\\b(\\d+(?:,\\d{3})*(?:\\.\\d+)?(?:\\s+to\\s+\\d+(?:,\\d{3})*(?:\\.\\d+)?)?)\\s*(${UNIT_ALTERNATION})${UNIT_END_BOUNDARY}`,
  'gi'
);

const STANDALONE_EXPLICIT_UNIT_RE = new RegExp(
  `${UNIT_START_BOUNDARY}(${Object.entries(UNIT_SPECS)
    .filter(([, spec]) => !spec.strictContext)
    .map(([k]) => escapeRegExp(k))
    .sort((a, b) => b.length - a.length)
    .join('|')})${UNIT_END_BOUNDARY}`,
  'gi'
);

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isSingularQuantity(qtyText: string | undefined): boolean {
  if (!qtyText) return false;
  const trimmed = qtyText.trim();
  if (/\bto\b/i.test(trimmed)) return false;
  const num = Number(trimmed.replace(/,/g, ''));
  return Number.isFinite(num) && Math.abs(num - 1) < 1e-9;
}

function lookupUnit(rawUnit: string): UnitSpec | undefined {
  return UNIT_SPECS[rawUnit.toLowerCase()];
}

// Words after which "IV", "II", "III", "V", "VI" represent Roman numerals rather than "intravenous"
const ROMAN_NUMERAL_HEAD_NOUN_RE =
  /\b(?:stage|grade|class|type|phase|chapter|section|part|factor|nerve|cn|craniotomy|asa|mallampati|nyha|forrest|rockwood|le\s*fort)\s+$/i;

// Built-in default lexicon (applied in Tier 3 after grammar & user rules)
const CASE_SENSITIVE_LEXICON: Readonly<Record<string, string>> = {
  PRN: 'as needed',
  prn: 'as needed',
  STAT: 'immediately',
  BID: 'twice daily',
  bid: 'twice daily',
  TID: 'three times daily',
  tid: 'three times daily',
  QID: 'four times daily',
  qid: 'four times daily',
  PO: 'by mouth',
  po: 'by mouth',
  IVP: 'intravenous push',
  IVPB: 'intravenous piggyback',
  IM: 'intramuscular',
  SC: 'subcutaneous',
  SQ: 'subcutaneous',
  SubQ: 'subcutaneous',
  subQ: 'subcutaneous',
  subq: 'subcutaneous',
  SL: 'sublingual',
  IO: 'intraosseous',
  ETT: 'endotracheal tube',
  LMA: 'laryngeal mask airway',
  NPO: 'nothing by mouth',
  ACLS: 'A C L S',
  BLS: 'B L S',
  PALS: 'P A L S',
  RSI: 'rapid sequence intubation',
  SpO2: 'S P O 2',
  SaO2: 'S a O 2',
  EtCO2: 'end-tidal C O 2',
  ETCO2: 'end-tidal C O 2',
  PaO2: 'P a O 2',
  PaCO2: 'P a C O 2',
  FiO2: 'F i O 2',
  HCO3: 'bicarbonate',
  MAP: 'mean arterial pressure',
  CVP: 'central venous pressure',
  ICP: 'intracranial pressure',
  CPP: 'cerebral perfusion pressure',
  SVR: 'systemic vascular resistance',
  PVR: 'pulmonary vascular resistance',
  ABG: 'arterial blood gas',
  VBG: 'venous blood gas',
  COPD: 'C O P D',
  ARDS: 'A R D S',
  ECG: 'E C G',
  EKG: 'E K G',
  CSF: 'cerebrospinal fluid',
  DVT: 'D V T',
  PE: 'pulmonary embolism',
  MI: 'myocardial infarction',
  STEMI: 'STEMI',
  NSTEMI: 'non-STEMI',
  CAD: 'coronary artery disease',
  CHF: 'heart failure',
  CKD: 'chronic kidney disease',
  AKI: 'acute kidney injury',
  OSA: 'obstructive sleep apnea',
  PONV: 'postoperative nausea and vomiting',
  PACU: 'pack-you',
  ICU: 'I C U',
  OR: 'operating room',
  MH: 'malignant hyperthermia',
  LAST: 'local anesthetic systemic toxicity',
  NSAIDs: 'N-saids',
  NSAID: 'N-said',
  BMI: 'B M I',
  BSA: 'body surface area',
  GFR: 'G F R',
  INR: 'I N R',
  PTT: 'P T T',
  aPTT: 'a P T T',
  WBC: 'white blood cell count',
  RBC: 'red blood cell count',
  Hgb: 'hemoglobin',
  Hct: 'hematocrit',
  Plt: 'platelets',
  Cr: 'creatinine',
  BUN: 'B U N',
  AST: 'A S T',
  ALT: 'A L T',
  'Na+': 'sodium',
  'K+': 'potassium',
  'Ca2+': 'calcium',
  'Mg2+': 'magnesium',
  'Cl-': 'chloride',
  qHS: 'every bedtime',
  QHS: 'every bedtime',
  qhs: 'every bedtime',
  qAM: 'every morning',
  QAM: 'every morning',
  qam: 'every morning',
  qPM: 'every evening',
  QPM: 'every evening',
  qpm: 'every evening',
  qOD: 'every other day',
  QOD: 'every other day',
  qod: 'every other day',
};

// Simple device-only consonant-acronym helper for unseen abbreviations (e.g. "SVT" -> "S V T")
const DEVICE_CONSONANT_ACRONYM_RE = /\b[BCDFGHJKLMNPQRSTVWXZ]{2,5}\b/g;

function normalizeClozeForSpeech(text: string, maskCloze: boolean): string {
  if (!text.includes('{{')) return text;
  if (maskCloze) {
    return text.replace(
      /\{\{c\d+::([^:}]+)(?:::([^}]+))?\}\}/gi,
      (_full, _answer, hint) => {
        const cleanedHint = typeof hint === 'string' ? hint.trim() : '';
        return cleanedHint ? `, blank (${cleanedHint}), ` : ', blank, ';
      }
    );
  }
  return text.replace(/\{\{c\d+::([^:}]+)(?:::[^}]+)?\}\}/gi, '$1');
}

function applyCustomPronunciationRules(
  text: string,
  rules: ReadonlyArray<CustomPronunciationRule>
): { text: string; protectedSegments: Array<{ token: string; value: string }> } {
  const protectedSegments: Array<{ token: string; value: string }> = [];
  if (rules.length === 0) {
    return { text, protectedSegments };
  }

  // Sort longest patterns first so multi-word local terms win cleanly
  const sorted = [...rules].sort((a, b) => b.pattern.length - a.pattern.length);
  let working = text;

  for (const rule of sorted) {
    const escaped = escapeRegExp(rule.pattern);
    const hasWordStart = /^\w/.test(rule.pattern);
    const hasWordEnd = /\w$/.test(rule.pattern);
    const prefix = rule.wholeWord && hasWordStart ? '\\b' : '';
    const suffix = rule.wholeWord && hasWordEnd ? '\\b' : '';
    const flags = rule.matchCase ? 'g' : 'gi';
    const re = new RegExp(`${prefix}${escaped}${suffix}`, flags);
    working = working.replace(re, () => {
      const placeholder = `\uE000CUSTOM_${protectedSegments.length}\uE001`;
      protectedSegments.push({ token: placeholder, value: rule.spoken });
      return placeholder;
    });
  }

  return { text: working, protectedSegments };
}

function restoreProtectedSegments(
  text: string,
  protectedSegments: ReadonlyArray<{ token: string; value: string }>
): string {
  if (protectedSegments.length === 0) return text;
  let working = text;
  for (let i = 0; i < protectedSegments.length; i++) {
    const seg = protectedSegments[i];
    working = working.split(seg.token).join(seg.value);
  }
  return working;
}

/**
 * Normalizes clinical text into natural spoken prose using Vade's 3-tier
 * deterministic pipeline (user custom rules -> structural grammar -> built-in lexicon).
 */
export function normalizeClinicalTextForSpeech(
  rawText: string,
  options: NormalizeSpeechOptions = {}
): string {
  if (!rawText) return '';
  const {
    expandClinicalNotation = true,
    customRules = [],
    maskCloze = false,
    targetEngine = 'device',
  } = options;

  let text = normalizeClozeForSpeech(rawText, maskCloze)
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return '';

  // Tier 1: User Custom Pronunciation Dictionary always runs first
  const customApplied = applyCustomPronunciationRules(text, customRules);
  text = customApplied.text;

  if (!expandClinicalNotation) {
    return restoreProtectedSegments(text, customApplied.protectedSegments)
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Tier 2: Structural Clinical Grammar & Templates
  // 2a. Blood gas / ratio slash combinations (handle PaO2/FiO2 before unit chains)
  text = text.replace(/\bPaO2\s*\/\s*FiO2\b/gi, 'P a O 2 to F i O 2 ratio');

  // 2b. Electrolyte ion labels with sign suffixes before numeric range rules touch +/-
  text = text
    .replace(/\bNa\+(?=\s|$|[,.;:)/\]])/g, 'sodium')
    .replace(/\bK\+(?=\s|$|[,.;:)/\]])/g, 'potassium')
    .replace(/\bCa2\+(?=\s|$|[,.;:)/\]])/g, 'calcium')
    .replace(/\bMg2\+(?=\s|$|[,.;:)/\]])/g, 'magnesium')
    .replace(/\bCl-(?=\s|$|[,.;:)/\]])/g, 'chloride')
    .replace(/\bHCO3-?(?=\s|$|[,.;:)/\]])/gi, 'bicarbonate');

  // 2c. Temperatures & unicode symbols
  text = text
    .replace(/(\d+(?:\.\d+)?)\s*°\s*C\b/gi, '$1 degrees Celsius')
    .replace(/(\d+(?:\.\d+)?)\s*°\s*F\b/gi, '$1 degrees Fahrenheit')
    .replace(/(>=|≥)\s*/g, 'greater than or equal to ')
    .replace(/(<=|≤)\s*/g, 'less than or equal to ')
    .replace(/±/g, ' plus or minus ')
    .replace(/[≈~](?=\s*\d)/g, 'approximately ')
    .replace(/\s*(?:→|->)\s*/g, ' to ')
    .replace(/(\d+(?:\.\d+)?)\s*%/g, '$1 percent');

  // 2d. Numeric ranges (e.g. "0.5–1.5", "10-20") -> "0.5 to 1.5"
  text = text.replace(
    /(\d+(?:,\d{3})*(?:\.\d+)?)\s*[–—-]\s*(\d+(?:,\d{3})*(?:\.\d+)?)/g,
    '$1 to $2'
  );

  // 2e. Clinical dilutions & multi-part ratios (e.g. "1:10,000", "1:1:1")
  text = text.replace(/\b(\d+(?:,\d{3})*):(\d+(?:,\d{3})*):(\d+(?:,\d{3})*)\b/g, '$1 to $2 to $3');
  text = text.replace(
    /\b1:(\d{1,3}(?:,\d{3})+|\d{3,}|100)\b/g,
    (_m, denom) => `1 in ${denom}`
  );

  // 2f. Parametric schedules q<N>h / q<N>min / q<N>d / q<N>wks (arbitrary numbers)
  text = text.replace(/\bq\s*(\d+)\s*(h|hr|hrs|min|mins|d|wk|wks)\b/gi, (_m, numStr, unitStr) => {
    const num = Number(numStr);
    const u = unitStr.toLowerCase();
    const plural = num !== 1;
    if (u.startsWith('h')) return `every ${num} ${plural ? 'hours' : 'hour'}`;
    if (u.startsWith('m')) return `every ${num} ${plural ? 'minutes' : 'minute'}`;
    if (u.startsWith('d')) return `every ${num} ${plural ? 'days' : 'day'}`;
    return `every ${num} ${plural ? 'weeks' : 'week'}`;
  });

  // 2g. Compositional compound units with slashes (e.g. "0.5 to 1.5 mcg/kg/min", "mEq/L", "U/L")
  text = text.replace(UNIT_CHAIN_RE, (_m, qty: string | undefined, head: string, tail: string) => {
    const headSpec = lookupUnit(head);
    if (!headSpec) return _m;
    const singularHead = isSingularQuantity(qty);
    const headWord = singularHead ? headSpec.singular : headSpec.plural;
    const denomParts = tail
      .slice(1)
      .split('/')
      .map((part) => lookupUnit(part)?.singular ?? part);
    const spokenChain = `${headWord} per ${denomParts.join(' per ')}`;
    return qty ? `${qty.trim()} ${spokenChain}` : spokenChain;
  });

  // 2h. Single numeric + unit (handles both "2.5 mg" and strict-context "5 g", "2 L", "10 U")
  text = text.replace(
    NUMERIC_SINGLE_UNIT_RE,
    (_m, qty: string, unit: string) => {
      const spec = lookupUnit(unit);
      if (!spec) return _m;
      const word = isSingularQuantity(qty) ? spec.singular : spec.plural;
      return `${qty.trim()} ${word}`;
    }
  );

  // 2i. Standalone unambiguous units without explicit preceding number (e.g. "dosed in mcg")
  text = text.replace(STANDALONE_EXPLICIT_UNIT_RE, (m) => {
    const spec = lookupUnit(m);
    return spec ? spec.plural : m;
  });

  // 2j. "cm H2O" with space
  text = text.replace(/(\d+(?:\.\d+)?(?:\s+to\s+\d+(?:\.\d+)?)?)\s*cm\s+H2O\b/gi, '$1 centimeters of water');

  // Tier 3: Built-in Clinical Lexicon + Context Guards
  // Guarded "IV" (intravenous unless preceded by Roman-numeral noun like Stage IV / Factor IV)
  text = text.replace(/\bIV\b/g, (match, offset: number, full: string) => {
    const before = full.slice(Math.max(0, offset - 28), offset);
    if (ROMAN_NUMERAL_HEAD_NOUN_RE.test(before)) {
      return 'four';
    }
    return 'intravenous';
  });

  // Guarded "po" only when following a dose/number/frequency (e.g. "500 milligrams po")
  text = text.replace(
    /\b(milligram|milligrams|microgram|micrograms|gram|grams|tablet|tablets|unit|units|\d+)\s+po\b/g,
    '$1 by mouth'
  );

  // Exact clinical acronyms & routes
  text = text.replace(/\b[A-Za-z0-9+]+\b/g, (tok) => {
    const replacement = CASE_SENSITIVE_LEXICON[tok];
    if (replacement) return replacement;
    return tok;
  });

  // Unseen consonant-only uppercase hospital acronyms on simpler device TTS engines
  if (targetEngine === 'device') {
    text = text.replace(DEVICE_CONSONANT_ACRONYM_RE, (abbr) => {
      return abbr.split('').join(' ');
    });
  }

  // Restore any Tier-1 user overrides cleanly
  text = restoreProtectedSegments(text, customApplied.protectedSegments);

  return text
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const SENTENCE_TERMINATOR_RE = /[.!?]["')\]]*$/;
const MAX_WORDS_PER_TTS_CHUNK = 28;
const MAX_CHARS_PER_TTS_CHUNK = 240;

function estimateNumberSpokenChars(numStr: string): number {
  const hasDecimal = numStr.includes('.');
  const cleanDigits = numStr.replace(/[.,]/g, '');
  if (hasDecimal) {
    // e.g. "0.5" -> "zero point five" (~15 chars), "12.5" -> ~19 chars
    return Math.max(12, 7 + cleanDigits.length * 4);
  }
  const len = cleanDigits.length;
  if (len <= 1) return 4; // "one".."nine"
  if (len === 2) return 10; // "twenty five"
  if (len === 3) return 14; // "five hundred"
  return Math.min(26, 8 + len * 4);
}

function normalizeTokenWithContext(
  tokenText: string,
  prevTokenText: string,
  options: NormalizeSpeechOptions
): string {
  if (options.expandClinicalNotation !== false && prevTokenText) {
    const trimmedPrev = prevTokenText.replace(/[,;:()[\]]+$/g, '');
    if (ROMAN_NUMERAL_HEAD_NOUN_RE.test(`${trimmedPrev} `)) {
      const romanMatch = tokenText.match(/^IV([.,;:!?)'"\]]*)$/i);
      if (romanMatch && tokenText.slice(0, 2) === 'IV') {
        return `four${romanMatch[1] ?? ''}`;
      }
    }
    if (
      /^po([.,;:!?)'"\]]*)$/i.test(tokenText) &&
      tokenText.slice(0, 2) === 'po' &&
      /\b(?:mg|mcg|g|gm|gms|ml|l|u|iu|tablet|tablets|dose|daily|qd|bid|tid|qid|\d+)\b/i.test(
        trimmedPrev
      )
    ) {
      const m = tokenText.match(/^po([.,;:!?)'"\]]*)$/);
      return `by mouth${m?.[1] ?? ''}`;
    }
  }
  return normalizeClinicalTextForSpeech(tokenText, options);
}

function computeChunkWordWeights(
  bucket: ReadonlyArray<{ wordIndex: number; text: string }>,
  options: NormalizeSpeechOptions
): SpeechWordWeight[] {
  return bucket.map((b, idx) => {
    const prevText = idx > 0 ? bucket[idx - 1].text : '';
    const normalizedWord = normalizeTokenWithContext(b.text, prevText, options);
    // Acoustic duration expands digits ("0.5" -> "zero point five") & adds natural punctuation pauses
    const durationText = normalizedWord.replace(/\d+(?:,\d{3})*(?:\.\d+)?/g, (numStr) =>
      'x'.repeat(estimateNumberSpokenChars(numStr))
    );
    const punctBonus = SENTENCE_TERMINATOR_RE.test(b.text)
      ? 5
      : /[,;:—–]$/.test(b.text)
      ? 2.5
      : 0;
    return {
      wordIndex: b.wordIndex,
      weight: Math.max(1, durationText.length + punctBonus),
      charWeight: Math.max(1, normalizedWord.length + 1),
    };
  });
}

/**
 * Groups page body word tokens into natural sentence-bounded chunks and computes
 * each original token's relative spoken character weight for Word Glow alignment.
 */
export function buildPageSpeechChunks(
  pageNumber: number,
  tokens: ReadonlyArray<PacerWordTokenLike>,
  options: NormalizeSpeechOptions = {},
  startFromWordIndex = 0
): SpeechSentenceChunk[] {
  if (!tokens || tokens.length === 0) return [];

  const bodyEntries: Array<{ wordIndex: number; text: string }> = [];
  const safeStart = Math.max(0, startFromWordIndex);
  for (let i = safeStart; i < tokens.length; i++) {
    if (isPacerBodyWord(tokens[i])) {
      bodyEntries.push({ wordIndex: i, text: tokens[i].text.trim() });
    }
  }
  if (bodyEntries.length === 0) return [];

  const chunks: SpeechSentenceChunk[] = [];
  let bucket: Array<{ wordIndex: number; text: string }> = [];
  let bucketChars = 0;

  const flushBucket = () => {
    if (bucket.length === 0) return;
    const wordTexts = bucket.map((b) => b.text);
    const rawJoined = wordTexts.join(' ');
    const spokenText = normalizeClinicalTextForSpeech(rawJoined, options);
    if (!spokenText) {
      bucket = [];
      bucketChars = 0;
      return;
    }

    const wordWeights = computeChunkWordWeights(bucket, options);

    chunks.push({
      chunkIndex: chunks.length,
      pageNumber,
      displayText: rawJoined,
      spokenText,
      startWordIndex: bucket[0].wordIndex,
      endWordIndex: bucket[bucket.length - 1].wordIndex,
      wordWeights,
      wordTexts,
    });

    bucket = [];
    bucketChars = 0;
  };

  for (let i = 0; i < bodyEntries.length; i++) {
    const entry = bodyEntries[i];
    bucket.push(entry);
    bucketChars += entry.text.length + 1;

    const hitSentenceEnd = SENTENCE_TERMINATOR_RE.test(entry.text);
    const hitSoftMax =
      bucket.length >= MAX_WORDS_PER_TTS_CHUNK || bucketChars >= MAX_CHARS_PER_TTS_CHUNK;
    const isSoftBreak =
      hitSoftMax && (/[,;:—–]$/.test(entry.text) || bucket.length >= MAX_WORDS_PER_TTS_CHUNK + 10);

    if (hitSentenceEnd || isSoftBreak || bucketChars >= MAX_CHARS_PER_TTS_CHUNK + 60) {
      flushBucket();
    }
  }
  flushBucket();

  return chunks;
}

/**
 * Resolves the active display wordIndex inside a SpeechSentenceChunk given
 * normalized audio progress ratio [0..1].
 */
export function resolveChunkWordIndexAtProgress(
  chunk: SpeechSentenceChunk,
  progressRatio: number
): number {
  const weights = chunk.wordWeights;
  if (weights.length === 0) return chunk.startWordIndex;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(progressRatio) ? progressRatio : 0));
  if (clamped >= 0.999) {
    return weights[weights.length - 1].wordIndex;
  }

  let totalWeight = 0;
  for (let i = 0; i < weights.length; i++) {
    totalWeight += weights[i].weight;
  }
  if (totalWeight <= 0) return weights[0].wordIndex;

  const target = clamped * totalWeight;
  let accum = 0;
  for (let i = 0; i < weights.length; i++) {
    accum += weights[i].weight;
    if (accum >= target) {
      return weights[i].wordIndex;
    }
  }
  return weights[weights.length - 1].wordIndex;
}

/**
 * Maps an exact character offset from SpeechSynthesis `onboundary` / Android `onRangeStart`
 * onto the corresponding PDF/Reflow wordIndex using punctuation-neutral `charWeight` spans.
 */
export function resolveChunkWordIndexAtCharOffset(
  chunk: SpeechSentenceChunk,
  charIndex: number,
  totalSpokenChars: number
): number {
  const weights = chunk.wordWeights;
  if (weights.length === 0) return chunk.startWordIndex;
  const safeTotal = Math.max(1, totalSpokenChars);
  const ratio = Math.max(0, Math.min(1, charIndex / safeTotal));
  if (ratio >= 0.999) {
    return weights[weights.length - 1].wordIndex;
  }

  let totalChars = 0;
  for (let i = 0; i < weights.length; i++) {
    totalChars += weights[i].charWeight ?? weights[i].weight;
  }
  if (totalChars <= 0) return weights[0].wordIndex;

  const target = ratio * totalChars;
  let accum = 0;
  for (let i = 0; i < weights.length; i++) {
    accum += weights[i].charWeight ?? weights[i].weight;
    if (accum > target) {
      return weights[i].wordIndex;
    }
  }
  return weights[weights.length - 1].wordIndex;
}

/**
 * Produces a clean sub-chunk starting from `fromWordIndex` while preserving original wordIndex
 * mappings, used when playback speed or pause/resume resumes mid-sentence on Device TTS.
 */
export function sliceSpeechChunkFromWord(
  chunk: SpeechSentenceChunk,
  fromWordIndex: number,
  options: NormalizeSpeechOptions = {}
): SpeechSentenceChunk | null {
  if (!chunk.wordTexts || chunk.wordTexts.length !== chunk.wordWeights.length) {
    return null;
  }
  const slicePos = chunk.wordWeights.findIndex((w) => w.wordIndex >= fromWordIndex);
  if (slicePos <= 0) {
    return null;
  }
  const remainingWeights = chunk.wordWeights.slice(slicePos);
  const remainingTexts = chunk.wordTexts.slice(slicePos);
  if (remainingWeights.length === 0 || remainingTexts.length === 0) {
    return null;
  }
  const displayText = remainingTexts.join(' ');
  const spokenText = normalizeClinicalTextForSpeech(displayText, options);
  if (!spokenText) {
    return null;
  }
  return {
    chunkIndex: chunk.chunkIndex,
    pageNumber: chunk.pageNumber,
    displayText,
    spokenText,
    startWordIndex: remainingWeights[0].wordIndex,
    endWordIndex: remainingWeights[remainingWeights.length - 1].wordIndex,
    wordWeights: remainingWeights,
    wordTexts: remainingTexts,
  };
}

