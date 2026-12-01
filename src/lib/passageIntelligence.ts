import type {
  BookArchetype,
  FocusedPassage,
  LengthPreference,
  ReadingGranularity,
  TextbookMeta,
  TopicSection,
  TopicSubSection,
} from '../types/vade';
import {
  BULLET_OR_CHECKLIST_LINE_RX,
  COLON_FREE_MONOGRAPH_LEADIN_RX,
  COLON_FREE_PROCEDURE_LEADIN_RX,
  computeMedian,
  getArchetypePolicy,
  matchesBookRelativeLength,
  stripLineControlChars,
} from './bookArchetypeEngine';
import {
  isDottedMiniTocText,
  isRotatedOrGarbledTableText,
} from './searchIndexEngine';

export { isDottedMiniTocText, isRotatedOrGarbledTableText };

/**
 * Positioned text span extracted from a PDF page (origin bottom-left in PDF points).
 */
export interface PositionedSpan {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  fontName?: string;
  /** Raw PDF.js internal font identifier (e.g. "g_d0_f3") for distinguishing obfuscated bold/subheading fonts */
  fontKey?: string;
  /** True when the PDF text stream contained explicit whitespace immediately preceding this span */
  spaceBefore?: boolean;
}

export interface PositionedPageInput {
  pageNumber: number;
  pageWidth: number;
  pageHeight: number;
  spans: PositionedSpan[];
  /** CropBox origin offsets (viewBox[0], viewBox[1]) if page origin was shifted */
  viewBoxOffsetX?: number;
  viewBoxOffsetY?: number;
}

export interface ReconstructedBlock {
  pageNumber: number;
  kind: 'heading' | 'paragraph';
  text: string;
  yFraction: number; // 0..1 from top of page
  fontSize: number;
  isBold: boolean;
  column: 0 | 1;
  wordCount: number;
}

export interface PrintedTocEntry {
  title: string;
  printedPage: number;
  chapterTitle?: string;
}

const GENERIC_HEADINGS = new Set([
  'overview',
  'introduction',
  'background',
  'summary',
  'conclusion',
  'key points',
  'clinical pearls',
  'treatment',
  'management',
  'therapy',
  'diagnosis',
  'evaluation',
  'assessment',
  'mechanism',
  'mechanism of action',
  'pharmacology',
  'pharmacokinetics',
  'pharmacodynamics',
  'dosing',
  'dosage',
  'administration',
  'indications',
  'contraindications',
  'side effects',
  'adverse effects',
  'complications',
  'monitoring',
  'prevention',
  'prognosis',
  'pathophysiology',
  'etiology',
  'epidemiology',
  'clinical presentation',
  'signs and symptoms',
  'differential diagnosis',
  'preoperative assessment',
  'intraoperative management',
  'postoperative care',
  'special considerations',
]);

const DOSE_UNIT_REGEX =
  /\b\d+(?:\.\d+)?(?:\s*[–-]\s*\d+(?:\.\d+)?)?\s*(?:mg\/kg(?:\/min|\/hr|\/h)?|mcg\/kg(?:\/min|\/hr|\/h)?|µg\/kg(?:\/min)?|ug\/kg|mL\/kg|ml\/kg|mg|mcg|µg|mEq\/L|mmol\/L|mm\s*Hg|mmHg|cm\s*H2O|cmH2O|L\/min|mL\/min|U\/kg|IU|MAC|%|ms|sec|min|hr|h)\b/gi;

const THRESHOLD_REGEX =
  /(?:>=|<=|≥|≤|>|<|\btarget\b|\bmaintain\b|\bthreshold\b|\bcutoff\b|\bminimum\b|\bmaximum\b|\bwithin\s+\d+)/gi;

const CLINICAL_DECISION_PATTERNS: Array<{ rx: RegExp; weight: number; label: string }> = [
  { rx: /\b(first[- ]line|gold standard|drug of choice|initial bolus|loading dose|maintenance infusion)\b/i, weight: 14, label: 'dosing' },
  { rx: /\b(contraindicat\w*|avoid|never wait|red flag|black box|fatal|life[- ]threatening|emergency|emergent|crisis|immediate\w*)\b/i, weight: 15, label: 'crisis' },
  { rx: /\b(revers\w*|antidote|antagonist|protocol|algorithm|guideline|rescue|stabiliz\w*)\b/i, weight: 11, label: 'protocol' },
  { rx: /\b(mechanism|receptor|inhibits?|activates?|encapsulates?|depolariz\w*|hyperpolariz\w*|sarcoplasmic|adrenergic|cholinergic|gaba)\b/i, weight: 9, label: 'mechanism' },
  { rx: /\b(complication|toxicity|arrhythmia|hypotension|hypoxemia|hypercapnia|acidosis|aspiration|laryngospasm|bronchospasm|anaphylaxis|hyperthermia)\b/i, weight: 10, label: 'complication' },
  { rx: /\b(monitor\w*|etco2|spo2|tof|train[- ]of[- ]four|pao2|fio2|peep|map|cvp|svr|tee|pocus|ecg|bis)\b/i, weight: 10, label: 'monitoring' },
  { rx: /\b(key point|clinical pearl|box\s+\d+|caution|warning|note:)\b/i, weight: 12, label: 'callout' },
];

const STRUCTURED_FIELD_LABEL_RX =
  /^(?:uses?|chemical|presentation|main\s+action|mode\s+of\s+action|mechanism(?:\s+of\s+action)?|routes?\s*[/&]\s*doses?|dosage|dosing|effects?|cvs|rs|cns|gi|renal|toxicity|kinetics|absorption|distribution|metabolism|excretion|special\s+points|surgical\s+(?:considerations|time)|an(?:a)?esthetic\s+considerations|patient\s+population\s+characteristics|preoperative|intraoperative|postoperative|postop\s+care|position(?:ing)?|blood\s+loss|ebl|mortality|morbidity|pain\s+score|age\s+range|duration|monitors?|complications?|immediate\s+management|subsequent\s+management|recognition|differentials?)\b.{0,26}:/i;

function isStructuredFieldLine(line: string): boolean {
  const cleaned = stripLineControlChars(line).trim();
  if (!cleaned) return false;
  return (
    STRUCTURED_FIELD_LABEL_RX.test(cleaned) ||
    COLON_FREE_MONOGRAPH_LEADIN_RX.test(cleaned) ||
    COLON_FREE_PROCEDURE_LEADIN_RX.test(cleaned)
  );
}

const ARCHETYPE_BONUS_RULES: Partial<
  Record<BookArchetype, Array<{ rx: RegExp; weight: number; label: string }>>
> = {
  disease_textbook: [
    { rx: /\b(management of an(?:a)?esthesia|an(?:a)?esthetic management|preoperative (?:evaluation|assessment|optimization)|intraoperative (?:management|goals|monitoring)|postoperative (?:care|management)|hemodynamic goals)\b/i, weight: 15, label: 'protocol' },
    { rx: /\b(pathophysiology|co[- ]existing|autoregulation|afterload|preload|compliance|shunt|ventilation[- ]perfusion)\b/i, weight: 9, label: 'mechanism' },
  ],
  crisis_manual: [
    { rx: /\b(call for help|100%\s*o2|stop triggering|declare emergency|chest compressions|defibrillat|dantrolene|intralipid|epinephrine|adrenaline|cricothyrotomy|following rosc)\b/i, weight: 18, label: 'crisis' },
    { rx: /(?:^|\s)(?:\d{1,2}[.)]?\s+[A-Z]|[\uF0FE\uF0A7\uF0B7\uF0D8\uF0FC☑☐■▪→•]\s+\S)/, weight: 12, label: 'protocol' },
  ],
  drug_monograph: [
    { rx: /\b(mode of action|routes?\s*[/&]\s*doses?|main action|kinetics|absorption|distribution|elimination half[- ]life|protein binding|metabolism|excretion|toxicity|special points|presentation|uses|effects|cvs|rs|cns)\b/i, weight: 14, label: 'dosing' },
  ],
  procedure_manual: [
    { rx: /\b(preoperative|intraoperative|postoperative|postop care|positioning|estimated blood loss|ebl|surgical time|mortality|morbidity|pain score|age range|arterial line|extubation|disposition|surgical considerations|an(?:a)?esthetic considerations|patient population characteristics)\b/i, weight: 14, label: 'protocol' },
  ],
  error_pearls: [
    { rx: /\b(pitfall|common\s+.*error|myth|avoid\b|never\b|failure to|overlook|key point|take[- ]home)\b/i, weight: 16, label: 'callout' },
  ],
  case_qa: [
    { rx: /\?/, weight: 12, label: 'case_question' },
    { rx: /\b(differential diagnosis|preoperative evaluation|intraoperative management|postoperative management|discussion|answer)\b/i, weight: 10, label: 'protocol' },
  ],
  pocket_handbook: [
    { rx: /[\uF0FE\uF0A7\uF0B7\uF0D8\uF0FC☑☐■▪▸▹◦→•–—-]\s+/, weight: 10, label: 'checklist' },
  ],
};

const NOISE_BLOCK_PATTERNS: RegExp[] = [
  /^(?:fig(?:ure)?|table|box|video)\s+\d+(?:\.\d+)?[.:]?\s/i,
  /\bet\s+al\.?\b/i,
  /\b(?:19|20)\d{2}\s*;\s*\d+\s*[:(]/,
  /\bdoi:\s*10\./i,
  /^(?:references?|bibliography|suggested reading|index|copyright|all rights reserved)\b/i,
  /^chapter\s+\d+\s*[·|•-]\s*.+\s+\d{1,4}$/i,
];

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function cleanSpaces(text: string): string {
  return stripLineControlChars(text).replace(/\s+/g, ' ').trim();
}

function stripNumberPrefix(title: string): string {
  return title
    .replace(/^(?:chapter|section|unit|part)\s+[ivxlcdm\d]+[:.\s–-]*/i, '')
    .replace(/^\d+(?:\.\d+)*[:.\s–-]*/, '')
    .replace(/\s*\(Part\s+\d+\)\s*$/i, '')
    .trim();
}

function isBoldFontName(fontName?: string): boolean {
  if (!fontName) return false;
  return /bold|black|heavy|demi|semibold|medi|blk|-b$/i.test(fontName);
}

/**
 * Detects whether a PDF page uses a two-column academic layout by inspecting
 * horizontal span distributions across left vs. right halves of the page.
 */
export function detectTwoColumnSplitX(
  spans: PositionedSpan[],
  pageWidth: number
): number | null {
  if (spans.length < 8 || pageWidth <= 0) return null;

  const mid = pageWidth * 0.5;
  let leftOnly = 0;
  let rightOnly = 0;
  let crossingCenter = 0;

  for (const s of spans) {
    const trimmed = s.str.trim();
    if (trimmed.length < 3) continue;
    const x0 = s.x;
    const x1 = s.x + (s.width > 0 ? s.width : trimmed.length * s.fontSize * 0.45);
    if (x1 <= pageWidth * 0.505) {
      leftOnly++;
    } else if (x0 >= pageWidth * 0.495) {
      rightOnly++;
    } else if (x0 < mid - pageWidth * 0.03 && x1 > mid + pageWidth * 0.03) {
      crossingCenter++;
    }
  }

  const totalBody = leftOnly + rightOnly + crossingCenter;
  if (totalBody < 6) return null;

  if (
    leftOnly >= 3 &&
    rightOnly >= 3 &&
    crossingCenter / totalBody <= 0.16
  ) {
    return mid;
  }

  return null;
}

interface TextLine {
  y: number;
  x: number;
  text: string;
  fontSize: number;
  isBold: boolean;
  column: 0 | 1;
}

/**
 * Reconstructs ordered headings and paragraphs (plus bullet clusters and structured
 * monograph/procedure blocks) from positioned PDF spans, handling two-column academic pages,
 * running headers/footers, and line-break hyphenation.
 */
export function reconstructPageBlocks(
  page: PositionedPageInput,
  archetype?: BookArchetype
): ReconstructedBlock[] {
  const { pageNumber, pageWidth, pageHeight, spans } = page;
  if (!spans || spans.length === 0 || pageHeight <= 0 || pageWidth <= 0) return [];
  const strategy = archetype ? getArchetypePolicy(archetype).passageStrategy : 'prose';
  const mergeStructuredClusters =
    strategy === 'bullet_cluster' ||
    strategy === 'crisis_checklist' ||
    strategy === 'monograph_kv';

  // Filter out running headers/footers (top 6.5% / bottom 6.5% if short or purely numeric)
  const filtered = spans.filter((s) => {
    const str = s.str.trim();
    if (!str) return false;
    const fracFromTop = 1 - s.y / pageHeight;
    if (fracFromTop < 0.06 || fracFromTop > 0.945) {
      if (str.length <= 60 || /^\d{1,5}$/.test(str)) {
        return false;
      }
    }
    return true;
  });

  if (filtered.length === 0) return [];

  // Compute median body font size weighted by text length
  const fontSamples: number[] = [];
  for (const s of filtered) {
    if (s.str.trim().length >= 8 && s.fontSize > 4) {
      fontSamples.push(s.fontSize);
    }
  }
  fontSamples.sort((a, b) => a - b);
  const medianFont =
    fontSamples.length > 0 ? fontSamples[Math.floor(fontSamples.length * 0.5)] : 10.5;

  const splitX = detectTwoColumnSplitX(filtered, pageWidth);

  const columns: Array<{ col: 0 | 1; items: PositionedSpan[] }> =
    splitX !== null
      ? [
          { col: 0, items: filtered.filter((s) => s.x + s.width * 0.35 < splitX) },
          { col: 1, items: filtered.filter((s) => s.x + s.width * 0.35 >= splitX) },
        ]
      : [{ col: 0, items: filtered }];

  const allLines: TextLine[] = [];

  for (const { col, items } of columns) {
    if (items.length === 0) continue;
    // Bucket spans onto visual lines (tolerance = max(3, medianFont * 0.42))
    const bucketTol = Math.max(3, medianFont * 0.42);
    const sortedByY = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
    const lineGroups: PositionedSpan[][] = [];

    for (const span of sortedByY) {
      const lastGroup = lineGroups[lineGroups.length - 1];
      if (lastGroup && Math.abs(lastGroup[0].y - span.y) <= bucketTol) {
        lastGroup.push(span);
      } else {
        lineGroups.push([span]);
      }
    }

    for (const group of lineGroups) {
      group.sort((a, b) => a.x - b.x);
      let lineText = '';
      let maxFont = 0;
      let boldChars = 0;
      let totalChars = 0;
      for (let i = 0; i < group.length; i++) {
        const span = group[i];
        const piece = span.str;
        if (i > 0) {
          const prev = group[i - 1];
          const gap = span.x - (prev.x + prev.width);
          const needsSpace =
            gap > Math.max(1.2, span.fontSize * 0.14) &&
            !lineText.endsWith(' ') &&
            !piece.startsWith(' ');
          if (needsSpace) lineText += ' ';
        }
        lineText += piece;
        maxFont = Math.max(maxFont, span.fontSize);
        const len = piece.trim().length;
        totalChars += len;
        if (isBoldFontName(span.fontName)) boldChars += len;
      }

      const cleaned = cleanSpaces(lineText);
      if (!cleaned) continue;

      allLines.push({
        y: group[0].y,
        x: group[0].x,
        text: cleaned,
        fontSize: maxFont || medianFont,
        isBold: totalChars > 0 && boldChars / totalChars >= 0.55,
        column: col,
      });
    }
  }

  // Group adjacent lines into headings and paragraphs
  const blocks: ReconstructedBlock[] = [];
  let curLines: TextLine[] = [];

  const isHeadingLine = (line: TextLine): boolean => {
    const ratio = line.fontSize / medianFont;
    if (line.text.length < 3 || line.text.length > 125) return false;
    if (/^\d{1,5}$/.test(line.text)) return false;
    if (/^(?:fig(?:ure)?|table)\s+\d+/i.test(line.text)) return false;
    // Structured monograph/procedure key-value rows ("Routes/doses: 1.5-2.5 mg/kg IV" or colon-free "Absorption Well absorbed...") are content, not headings
    const hasColonContent =
      STRUCTURED_FIELD_LABEL_RX.test(line.text) &&
      line.text.includes(':') &&
      line.text.split(':').slice(1).join(':').trim().length >= 8;
    const hasColonFreeContent =
      (COLON_FREE_MONOGRAPH_LEADIN_RX.test(line.text) ||
        (COLON_FREE_PROCEDURE_LEADIN_RX.test(line.text) && !/^[A-Z\s]{4,40}$/.test(line.text))) &&
      line.text.length >= 20 &&
      ratio < 1.22;
    if (hasColonContent || hasColonFreeContent) {
      return false;
    }
    // Numbered crisis steps ("1. Call for help" or dotless "1 Call for help") & Wingdings checkboxes are checklist content, not headings
    if (BULLET_OR_CHECKLIST_LINE_RX.test(line.text) && ratio < 1.25) {
      return false;
    }
    if (ratio >= 1.18) return true;
    if (line.isBold && line.text.length <= 85 && !/[.!?]\s+[A-Z]/.test(line.text) && !line.text.endsWith('.')) {
      return true;
    }
    if (/^(?:chapter|section|part)\s+\d+/i.test(line.text) && line.text.length <= 90) {
      return true;
    }
    return false;
  };

  const flushParagraph = () => {
    if (curLines.length === 0) return;
    let joined = '';
    for (let i = 0; i < curLines.length; i++) {
      const t = curLines[i].text;
      if (i === 0) {
        joined = t;
      } else if (/[a-zA-Z]-$/.test(joined) && /^[a-z]/.test(t)) {
        // De-hyphenate wrapped clinical words (e.g., "neuromus-\ncular" -> "neuromuscular")
        joined = joined.slice(0, -1) + t;
      } else if (BULLET_OR_CHECKLIST_LINE_RX.test(t) || isStructuredFieldLine(t)) {
        // Preserve clean separation between merged bullets or structured monograph/procedure rows
        joined += (/[.;:!?]$/.test(joined) ? ' ' : '; ') + t;
      } else {
        joined += ' ' + t;
      }
    }
    const text = cleanSpaces(joined);
    const first = curLines[0];
    const wordCount = text.split(/\s+/).filter(Boolean).length;
    const yTop = first.y + first.fontSize * 1.15;
    const yFraction = clamp(1 - yTop / pageHeight, 0.02, 0.94);

    if (text.length >= 12) {
      blocks.push({
        pageNumber,
        kind: 'paragraph',
        text,
        yFraction,
        fontSize: first.fontSize,
        isBold: first.isBold,
        column: first.column,
        wordCount,
      });
    }
    curLines = [];
  };

  for (let i = 0; i < allLines.length; i++) {
    const line = allLines[i];
    if (isHeadingLine(line)) {
      flushParagraph();
      // Merge consecutive heading lines of matching size & close vertical distance
      const headingParts = [line.text];
      let j = i + 1;
      while (j < allLines.length) {
        const next = allLines[j];
        const dy = line.y - next.y;
        if (
          next.column === line.column &&
          isHeadingLine(next) &&
          Math.abs(next.fontSize - line.fontSize) <= 1.5 &&
          dy > 0 &&
          dy <= line.fontSize * 1.85 &&
          headingParts.join(' ').length + next.text.length <= 130
        ) {
          headingParts.push(next.text);
          j++;
        } else {
          break;
        }
      }
      i = j - 1;
      const headingText = cleanSpaces(headingParts.join(' '));
      const yTop = line.y + line.fontSize * 1.2;
      blocks.push({
        pageNumber,
        kind: 'heading',
        text: headingText,
        yFraction: clamp(1 - yTop / pageHeight, 0.02, 0.92),
        fontSize: line.fontSize,
        isBold: line.isBold,
        column: line.column,
        wordCount: headingText.split(/\s+/).filter(Boolean).length,
      });
      continue;
    }

    if (curLines.length > 0) {
      const prev = curLines[curLines.length - 1];
      const dy = prev.y - line.y;
      const avgFont = (prev.fontSize + line.fontSize) * 0.5;
      const sameCol = prev.column === line.column;
      const bothStructured =
        sameCol &&
        dy > 0 &&
        dy <= Math.max(avgFont * 2.55, 24) &&
        (mergeStructuredClusters ||
          BULLET_OR_CHECKLIST_LINE_RX.test(line.text) ||
          BULLET_OR_CHECKLIST_LINE_RX.test(prev.text) ||
          isStructuredFieldLine(line.text)) &&
        curLines.reduce((w, l) => w + l.text.split(/\s+/).length, 0) < 120;

      const isParagraphGap =
        !sameCol ||
        dy < 0 ||
        (!bothStructured && dy > Math.max(avgFont * 1.65, 16));
      if (isParagraphGap) {
        flushParagraph();
      }
    }
    curLines.push(line);
  }
  flushParagraph();

  return blocks;
}

/**
 * Splits clinical prose into clean sentences while preserving decimal numbers (0.90, 2.5, 7.35).
 */
export function splitClinicalSentences(text: string): string[] {
  const cleaned = cleanSpaces(text);
  if (!cleaned) return [];
  const matches = cleaned.match(/(?:[^.!?]|\.(?=\d)|(?<=\b(?:Dr|Fig|vs|e\.g|i\.e|et\s+al))\.)+[.!?]+(?=\s|$)/g);
  if (!matches || matches.length === 0) return [cleaned];
  return matches.map((s) => cleanSpaces(s)).filter((s) => s.length >= 16);
}

/**
 * Scores a single paragraph, bullet cluster, monograph entry, or checklist on clinical
 * high-yield information density (0..100), tuned to the textbook's structural archetype.
 */
export function scoreClinicalParagraph(
  text: string,
  wordCount: number,
  archetype?: BookArchetype
): { score: number; clinicalTerms: string[]; matchedCategories: string[] } {
  const isCompactFormat =
    archetype === 'crisis_manual' ||
    archetype === 'drug_monograph' ||
    archetype === 'pocket_handbook' ||
    archetype === 'procedure_manual';
  const minWords = isCompactFormat ? 8 : 14;
  if (wordCount < minWords) return { score: 0, clinicalTerms: [], matchedCategories: [] };

  // Demote dotted-leader chapter mini-TOCs & rotated/garbled landscape tables immediately
  if (isDottedMiniTocText(text) || isRotatedOrGarbledTableText(text)) {
    return { score: 2, clinicalTerms: [], matchedCategories: [] };
  }

  for (const noiseRx of NOISE_BLOCK_PATTERNS) {
    if (noiseRx.test(text)) {
      return { score: 5, clinicalTerms: [], matchedCategories: [] };
    }
  }

  let score = 20;
  const categories = new Set<string>();
  const terms = new Set<string>();

  // Length sweet-spot adapts to compact checklists/monographs vs long prose textbooks
  if (isCompactFormat) {
    if (wordCount >= 16 && wordCount <= 180) {
      score += 14;
    } else if (wordCount >= 8 && wordCount < 16) {
      score += 8;
    }
  } else {
    if (wordCount >= 35 && wordCount <= 220) {
      score += 14;
    } else if (wordCount >= 20 && wordCount < 35) {
      score += 7;
    } else if (wordCount > 280) {
      score -= 6;
    }
  }

  // Quantitative doses & physiological units
  const doseMatches = text.match(DOSE_UNIT_REGEX) ?? [];
  if (doseMatches.length > 0) {
    score += Math.min(24, doseMatches.length * 9);
    categories.add('dosing');
    for (const m of doseMatches.slice(0, 4)) terms.add(cleanSpaces(m));
  }

  // Clinical thresholds & targets
  const thresholdMatches = text.match(THRESHOLD_REGEX) ?? [];
  if (thresholdMatches.length > 0) {
    score += Math.min(14, thresholdMatches.length * 5);
    categories.add('thresholds');
  }

  // Decision markers, crisis cues, pharmacology mechanisms
  for (const rule of CLINICAL_DECISION_PATTERNS) {
    const m = text.match(rule.rx);
    if (m) {
      score += rule.weight;
      categories.add(rule.label);
      if (m[0]) terms.add(cleanSpaces(m[0]));
    }
  }

  // Archetype-specific structural boosts (bullet checklists, monograph fields, crisis steps, case Q&A, errors)
  const archetypeRules = archetype ? ARCHETYPE_BONUS_RULES[archetype] : undefined;
  if (archetypeRules) {
    for (const rule of archetypeRules) {
      const m = text.match(rule.rx);
      if (m) {
        score += rule.weight;
        categories.add(rule.label);
      }
    }
  }

  // Mild penalty if paragraph looks like mostly parenthetical numbers / citations
  const digitRatio = (text.match(/\d/g)?.length ?? 0) / Math.max(1, text.length);
  if (digitRatio > (isCompactFormat ? 0.36 : 0.28)) {
    score -= 15;
  }

  return {
    score: clamp(Math.round(score), 0, 100),
    clinicalTerms: Array.from(terms).slice(0, 6),
    matchedCategories: Array.from(categories),
  };
}

/**
 * Extracts 2-3 verbatim high-yield clinical pearl sentences from passage prose.
 */
export function extractClinicalPearls(text: string, maxPearls = 3): string[] {
  const sentences = splitClinicalSentences(text);
  if (sentences.length === 0) return [];

  const ranked = sentences.map((sentence, idx) => {
    const words = sentence.split(/\s+/).filter(Boolean).length;
    const { score } = scoreClinicalParagraph(sentence, Math.max(words, 18));
    const idealLen = sentence.length >= 35 && sentence.length <= 185 ? 8 : 0;
    return { sentence, score: score + idealLen, idx };
  });

  ranked.sort((a, b) => b.score - a.score || a.idx - b.idx);

  const selected: { sentence: string; idx: number }[] = [];
  for (const item of ranked) {
    if (selected.length >= maxPearls) break;
    let clean = item.sentence;
    if (clean.length > 180) {
      const cut = clean.slice(0, 176);
      const lastSpace = cut.lastIndexOf(' ');
      clean = `${(lastSpace > 110 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
    }
    if (!selected.some((s) => s.sentence.toLowerCase() === clean.toLowerCase())) {
      selected.push({ sentence: clean, idx: item.idx });
    }
  }

  return selected.sort((a, b) => a.idx - b.idx).map((s) => s.sentence);
}

function extractVerbatimQuestionFromText(text: string): string | undefined {
  const matches = text.match(/[^.!?\n]{14,175}\?/g);
  if (!matches || matches.length === 0) return undefined;
  for (const raw of matches) {
    const cleaned = cleanSpaces(raw.replace(/^(?:[A-Z]\.|[0-9]{1,2}[.)]|Q\d*[:.])\s*/i, ''));
    if (cleaned.length >= 16 && /[a-zA-Z]{4,}/.test(cleaned)) {
      return cleaned;
    }
  }
  return undefined;
}

/**
 * Generates an archetype-tailored active-recall self-check cue directly from extracted
 * clinical features (or lifts verbatim textbook questions from Case Q&A books)
 * without any cloud LLM call or hallucination risk.
 */
export function buildClinicalFocusQuestion(
  heading: string,
  text: string,
  matchedCategories: string[],
  archetype?: BookArchetype
): string | undefined {
  const subject = stripNumberPrefix(heading) || 'this section';
  const shortSubject = subject.length > 52 ? `${subject.slice(0, 49).trimEnd()}…` : subject;

  // Case & Problem Q&A books: lift real clinical questions directly from the text or heading!
  if (archetype === 'case_qa') {
    const headingQuestion = extractVerbatimQuestionFromText(heading);
    if (headingQuestion) return headingQuestion;
    const textQuestion = extractVerbatimQuestionFromText(text);
    if (textQuestion) return textQuestion;
    return `For this clinical case (${shortSubject}), what is your differential, preop workup, and anesthetic plan?`;
  }

  if (archetype === 'crisis_manual') {
    return `60-second crisis drill for ${shortSubject}: what are the immediate recognition signs, first-line rescue drugs/doses, and escalation steps?`;
  }

  if (archetype === 'drug_monograph') {
    return `Recall ${shortSubject}'s mechanism of action, IV/infusion dosing, major CVS/RS effects, kinetics, and key toxicity.`;
  }

  if (archetype === 'procedure_manual') {
    return `Perioperative checklist for ${shortSubject}: key preop optimization, monitors/access, positioning/EBL risks, and postop disposition?`;
  }

  if (archetype === 'error_pearls') {
    return `What is the common clinical trap in ${shortSubject}, why does it occur, and what concrete rule prevents it?`;
  }

  if (archetype === 'pocket_handbook') {
    return `Rapid checklist recall for ${shortSubject}: which key criteria, first-line doses, and red flags must you verify at the bedside?`;
  }

  if (archetype === 'disease_textbook') {
    if (matchedCategories.includes('dosing')) {
      return `In ${shortSubject}, which key anesthetic drugs, doses, or targets should you modify or avoid?`;
    }
    return `How does the pathophysiology of ${shortSubject} alter preop evaluation, hemodynamic goals, and intraoperative management?`;
  }

  if (matchedCategories.includes('dosing') && matchedCategories.includes('crisis')) {
    return `What is the immediate trigger, initial bolus dose, and rescue sequence for ${shortSubject}?`;
  }
  if (matchedCategories.includes('dosing')) {
    return `Which key doses, targets, or thresholds should you recall from ${shortSubject}?`;
  }
  if (matchedCategories.includes('crisis') || matchedCategories.includes('protocol')) {
    return `What are the earliest warning signs and first-line interventions in ${shortSubject}?`;
  }
  if (matchedCategories.includes('monitoring')) {
    return `Which quantitative monitoring targets guide safe management in ${shortSubject}?`;
  }
  if (matchedCategories.includes('mechanism')) {
    return `How does the core physiologic mechanism in ${shortSubject} govern bedside management?`;
  }
  if (text.length >= 90) {
    return `What single clinical decision rule or threshold matters most in ${shortSubject}?`;
  }
  return undefined;
}

/**
 * Extracts top non-overlapping high-yield clinical passages with exact page & Y coordinates
 * from 1..N streamed PDF pages of a topic, tailored to the book's structural archetype.
 */
export function extractFocusedPassagesFromPages(
  topic: Pick<TopicSection, 'id' | 'title' | 'startPage' | 'endPage'>,
  pages: PositionedPageInput[],
  maxPassages = 3,
  archetype?: BookArchetype
): {
  passages: FocusedPassage[];
  localExcerpt: string;
  clinicalDensityScore: number;
} {
  const allBlocks: ReconstructedBlock[] = [];
  for (const page of pages) {
    allBlocks.push(...reconstructPageBlocks(page, archetype));
  }

  let currentHeading = stripNumberPrefix(topic.title) || topic.title;
  const candidates: Array<{
    heading: string;
    block: ReconstructedBlock;
    score: number;
    clinicalTerms: string[];
    matchedCategories: string[];
    order: number;
  }> = [];

  const prosePieces: string[] = [];

  for (let i = 0; i < allBlocks.length; i++) {
    const block = allBlocks[i];
    if (block.kind === 'heading') {
      const cleaned = stripNumberPrefix(block.text);
      if (cleaned.length >= 3 && !/^(?:chapter|section|part)\s+\d+$/i.test(block.text)) {
        currentHeading = block.text;
      }
      continue;
    }

    if (isDottedMiniTocText(block.text) || isRotatedOrGarbledTableText(block.text)) {
      continue;
    }

    if (prosePieces.join('\n').length < 1400) {
      prosePieces.push(block.text);
    }

    // Combine a short lead-in paragraph with the immediately following paragraph on same page/column
    let combinedText = block.text;
    let combinedWords = block.wordCount;
    const next = allBlocks[i + 1];
    if (
      combinedWords < 45 &&
      next &&
      next.kind === 'paragraph' &&
      next.pageNumber === block.pageNumber &&
      next.column === block.column &&
      combinedWords + next.wordCount <= 185
    ) {
      combinedText = `${block.text} ${next.text}`;
      combinedWords += next.wordCount;
    }

    const { score, clinicalTerms, matchedCategories } = scoreClinicalParagraph(
      combinedText,
      combinedWords,
      archetype
    );
    if (score >= 22) {
      candidates.push({
        heading: currentHeading,
        block: { ...block, text: combinedText, wordCount: combinedWords },
        score,
        clinicalTerms,
        matchedCategories,
        order: i,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.order - b.order);

  const selected: FocusedPassage[] = [];
  for (const cand of candidates) {
    if (selected.length >= maxPassages) break;
    const tooClose = selected.some(
      (existing) =>
        existing.pageNumber === cand.block.pageNumber &&
        Math.abs(existing.yFraction - cand.block.yFraction) < 0.14
    );
    if (tooClose) continue;

    const sentences = splitClinicalSentences(cand.block.text);
    const truncateAtWord = (raw: string, maxLen: number): string => {
      if (raw.length <= maxLen) return raw;
      const cut = raw.slice(0, maxLen - 3);
      const lastSpace = cut.lastIndexOf(' ');
      return `${(lastSpace > maxLen * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
    };

    let excerpt = cand.block.text;
    if (sentences.length > 0) {
      excerpt = truncateAtWord(sentences.slice(0, 2).join(' '), 310);
    } else {
      excerpt = truncateAtWord(excerpt, 310);
    }

    const excerptNorm = cleanSpaces(excerpt).toLowerCase();
    const isRedundantWithExcerpt = (pearl: string): boolean => {
      const pNorm = cleanSpaces(pearl.replace(/…$/, '')).toLowerCase();
      if (!pNorm) return true;
      const stem = pNorm.slice(0, Math.min(48, pNorm.length));
      return excerptNorm.includes(stem) || pNorm.includes(excerptNorm.slice(0, Math.min(48, excerptNorm.length)));
    };

    // Pull non-redundant pearls from the candidate block first, then from other prose blocks in this topic
    const candidatePearls = extractClinicalPearls(cand.block.text, 4).filter(
      (p) => !isRedundantWithExcerpt(p)
    );
    const topicWidePool =
      candidatePearls.length < 2
        ? extractClinicalPearls(prosePieces.join(' '), 5).filter(
            (p) =>
              !isRedundantWithExcerpt(p) &&
              !candidatePearls.some((c) => c.toLowerCase() === p.toLowerCase())
          )
        : [];
    const finalPearls = [...candidatePearls, ...topicWidePool].slice(0, 2);

    selected.push({
      id: `${topic.id}_p_${selected.length + 1}`,
      heading: cand.heading,
      excerpt,
      pearls: finalPearls,
      focusQuestion: buildClinicalFocusQuestion(
        cand.heading,
        cand.block.text,
        cand.matchedCategories,
        archetype
      ),
      pageNumber: cand.block.pageNumber,
      yFraction: Number(cand.block.yFraction.toFixed(3)),
      score: cand.score,
      clinicalTerms: cand.clinicalTerms,
      wordCount: cand.block.wordCount,
    });
  }

  const clinicalDensityScore =
    selected.length > 0
      ? Math.round(selected.reduce((sum, p) => sum + p.score, 0) / selected.length)
      : 0;

  return {
    passages: selected,
    localExcerpt: prosePieces.join('\n').slice(0, 1400),
    clinicalDensityScore,
  };
}

/**
 * Determines whether a textbook (or a specific topic within it) has a coarse chapter-only
 * outline where Today's Read should auto-drill down to subsections or focused passages.
 */
export function isCoarseChapterOutline(
  book: Pick<TextbookMeta, 'topics' | 'structuralProfile'>,
  topic?: Pick<TopicSection, 'pageCount'>
): boolean {
  const wpp = book.structuralProfile?.medianWordsPerPage;
  const wordScale = typeof wpp === 'number' && wpp >= 40 ? wpp / 450 : 1;
  if (topic) {
    const printEquivalentPages = Math.max(1, topic.pageCount) * wordScale;
    if (printEquivalentPages > 25) return true;
  }
  const activeSpans = book.topics
    .filter((t) => !t.excluded)
    .map((t) => Math.max(1, t.pageCount));
  if (activeSpans.length === 0) return false;
  return computeMedian(activeSpans) >= 14;
}

function extractOrderedPageLines(page: PositionedPageInput): Array<{ text: string; yFraction: number }> {
  if (!page.spans || page.spans.length === 0 || page.pageHeight <= 0) return [];
  const sorted = [...page.spans]
    .filter((s) => stripLineControlChars(s.str).trim().length > 0)
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const groups: PositionedSpan[][] = [];
  for (const span of sorted) {
    const tol = Math.max(3, (span.fontSize || 10) * 0.45);
    const last = groups[groups.length - 1];
    if (last && Math.abs(last[0].y - span.y) <= tol) {
      last.push(span);
    } else {
      groups.push([span]);
    }
  }
  const lines: Array<{ text: string; yFraction: number }> = [];
  for (const group of groups) {
    group.sort((a, b) => a.x - b.x);
    let text = '';
    for (let i = 0; i < group.length; i++) {
      const piece = group[i].str;
      if (i > 0) {
        const prev = group[i - 1];
        const gap = group[i].x - (prev.x + prev.width);
        if (gap > Math.max(1.2, group[i].fontSize * 0.14) && !text.endsWith(' ') && !piece.startsWith(' ')) {
          text += ' ';
        }
      }
      text += piece;
    }
    const cleaned = cleanSpaces(text);
    if (cleaned.length >= 4) {
      lines.push({
        text: cleaned,
        yFraction: clamp(1 - (group[0].y + group[0].fontSize) / page.pageHeight, 0.02, 0.94),
      });
    }
  }
  return lines;
}

/**
 * Parses an in-chapter printed mini-TOC on the opening 1–2 pages of a long coarse chapter
 * (e.g. "Preoperative Evaluation ..... 242\nIntraoperative Management ..... 249") into
 * navigable `TopicSubSection[]` entries mapped inside `[topic.startPage, topic.endPage]`.
 */
export function parseInChapterMiniToc(
  pages: PositionedPageInput[],
  topic: Pick<TopicSection, 'id' | 'title' | 'startPage' | 'endPage'>
): TopicSubSection[] {
  const openerPages = [...pages]
    .sort((a, b) => a.pageNumber - b.pageNumber)
    .filter((p) => p.pageNumber <= topic.startPage + 1)
    .slice(0, 2);
  if (openerPages.length === 0) return [];

  const cleanTopicTitle = stripNumberPrefix(topic.title).toLowerCase();
  const rawItems: Array<{ title: string; printedPage: number }> = [];

  for (const page of openerPages) {
    const lines = extractOrderedPageLines(page);
    const joinedText = lines.map((l) => l.text).join('\n');
    const dottedLines = lines.filter((l) => /\.{3,}\s*\d{1,5}\s*$/.test(l.text)).length;
    const pageNumLines = lines.filter((l) => /(?:\.{3,}|\s{2,})\d{1,5}\s*$/.test(l.text)).length;
    const looksLikeMiniToc =
      isDottedMiniTocText(joinedText) ||
      dottedLines >= 2 ||
      (lines.length >= 4 && pageNumLines >= 3 && pageNumLines / lines.length >= 0.25);

    if (!looksLikeMiniToc) continue;

    for (const line of lines) {
      const m = line.text.match(/^(.+?)(?:\.{3,}\s*|\s{2,})(\d{1,5})\s*$/);
      if (!m) continue;
      const title = cleanSpaces(m[1].replace(/[.\s–-]+$/, ''));
      const printedPage = Number(m[2]);
      if (
        title.length < 4 ||
        title.length > 96 ||
        !Number.isFinite(printedPage) ||
        printedPage < 1 ||
        /^(?:chapter|section|part|contents|chapter contents|outline)\b$/i.test(title) ||
        stripNumberPrefix(title).toLowerCase() === cleanTopicTitle
      ) {
        continue;
      }
      if (!rawItems.some((r) => r.title.toLowerCase() === title.toLowerCase())) {
        rawItems.push({ title, printedPage });
      }
    }
  }

  if (rawItems.length < 2) return [];

  // Calibrate printed-to-PDF offset so mini-TOC entries land cleanly inside [topic.startPage, topic.endPage]
  const inRangeDirect = rawItems.filter(
    (r) => r.printedPage >= topic.startPage && r.printedPage <= topic.endPage
  ).length;
  const minPrinted = Math.min(...rawItems.map((r) => r.printedPage));
  let offset = 0;
  if (minPrinted < topic.startPage || inRangeDirect < Math.ceil(rawItems.length * 0.7)) {
    const candidateOffset = topic.startPage - minPrinted;
    const shiftedInRange = rawItems.filter(
      (r) =>
        r.printedPage + candidateOffset >= topic.startPage &&
        r.printedPage + candidateOffset <= topic.endPage
    ).length;
    if (shiftedInRange >= Math.ceil(rawItems.length * 0.7) && shiftedInRange > inRangeDirect) {
      offset = candidateOffset;
    } else if (inRangeDirect < Math.ceil(rawItems.length * 0.7)) {
      return [];
    }
  }

  const valid = rawItems
    .map((r) => ({
      title: r.title,
      startPage: r.printedPage + offset,
    }))
    .filter((r) => r.startPage >= topic.startPage && r.startPage <= topic.endPage)
    .sort((a, b) => a.startPage - b.startPage);

  if (valid.length < 2) return [];

  return valid.slice(0, 12).map((item, idx) => {
    const next = valid[idx + 1];
    const endPage = next
      ? Math.max(
          item.startPage,
          next.startPage > item.startPage ? next.startPage - 1 : item.startPage
        )
      : topic.endPage;
    const span = Math.max(1, endPage - item.startPage + 1);
    return {
      id: `${topic.id}_sub_${idx + 1}`,
      title: item.title,
      startPage: item.startPage,
      endPage,
      yFraction: 0.08,
      estimatedMinutes: Math.max(2, Math.min(18, span * 3)),
    };
  });
}

/**
 * Discovers cohesive internal subsections within a multi-page topic using in-chapter
 * printed mini-TOCs first (for coarse chapters), falling back to typography/bold headings.
 */
export function extractSubSectionsFromPages(
  topic: Pick<TopicSection, 'id' | 'title' | 'startPage' | 'endPage'>,
  pages: PositionedPageInput[]
): TopicSubSection[] {
  const miniTocSubs = parseInChapterMiniToc(pages, topic);
  if (miniTocSubs.length >= 2) {
    return miniTocSubs;
  }

  const cleanTopicTitle = stripNumberPrefix(topic.title).toLowerCase();
  const headings: Array<{ title: string; pageNumber: number; yFraction: number }> = [];

  for (const page of pages) {
    const blocks = reconstructPageBlocks(page);
    for (const block of blocks) {
      if (block.kind !== 'heading') continue;
      if (isDottedMiniTocText(block.text) || isRotatedOrGarbledTableText(block.text)) continue;
      const cleaned = stripNumberPrefix(block.text);
      if (cleaned.length < 4 || cleaned.length > 96) continue;
      if (/^(?:chapter|part|unit)\s+\d+$/i.test(block.text)) continue;
      if (cleaned.toLowerCase() === cleanTopicTitle) continue;
      const dup = headings.some(
        (h) =>
          h.title.toLowerCase() === block.text.toLowerCase() &&
          Math.abs(h.pageNumber - block.pageNumber) <= 1
      );
      if (!dup) {
        headings.push({
          title: block.text,
          pageNumber: block.pageNumber,
          yFraction: Number(block.yFraction.toFixed(3)),
        });
      }
    }
  }

  if (headings.length === 0) return [];

  return headings.slice(0, 12).map((h, idx) => {
    const next = headings[idx + 1];
    const endPage = next
      ? Math.max(h.pageNumber, next.pageNumber > h.pageNumber ? next.pageNumber - 1 : h.pageNumber)
      : topic.endPage;
    const span = Math.max(1, endPage - h.pageNumber + 1);
    return {
      id: `${topic.id}_sub_${idx + 1}`,
      title: h.title,
      startPage: h.pageNumber,
      endPage,
      yFraction: h.yFraction,
      estimatedMinutes: Math.max(2, Math.min(18, span * 3)),
    };
  });
}

function joinWrappedTocLines(lines: string[]): string[] {
  const merged: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cur = lines[i];
    const next = lines[i + 1];
    const curEndsWithPage = /\d{1,5}\s*$/.test(cur);
    const curIsDividerOrHeader =
      /^(?:part|section|unit|volume)\s+[ivxlcdm\d]+(?:\b|[:.\s–-])/i.test(cur) ||
      /^(?:table\s+of\s+)?contents\b/i.test(cur);

    if (
      !curEndsWithPage &&
      !curIsDividerOrHeader &&
      cur.length >= 4 &&
      cur.length <= 95 &&
      next
    ) {
      const nextMatch = next.match(/^(.+?)(?:\.{2,}|\s{1,})(\d{1,5})\s*$/);
      if (nextMatch) {
        const nextPrefix = cleanSpaces(nextMatch[1].replace(/[.\s–-]+$/, ''));
        const nextStartsNewNumberedChapter = /^(?:chapter\s+\d+|\d{1,3}[.)]\s+)/i.test(nextPrefix);
        if (
          !nextStartsNewNumberedChapter &&
          nextPrefix.length >= 2 &&
          nextPrefix.length <= 56 &&
          cur.length + next.length <= 135
        ) {
          const combined =
            /[a-zA-Z]-$/.test(cur) && /^[a-z]/.test(next)
              ? `${cur.slice(0, -1)}${next}`
              : `${cur} ${next}`;
          merged.push(combined);
          i += 1;
          continue;
        }
      }
    }
    merged.push(cur);
  }
  return merged;
}

/**
 * Parses a printed Table of Contents from front-matter PDF page text samples
 * and calibrates the printed-page-to-PDF-page offset automatically.
 */
export function parsePrintedTocEntries(
  frontPages: Array<{ pageNumber: number; text: string }>,
  bodySamples: Array<{ pageNumber: number; text: string }>,
  totalPages: number
): {
  entries: Array<{ title: string; startPage: number; endPage: number; chapterTitle?: string }>;
  detectedOffset: number;
} {
  const rawEntries: PrintedTocEntry[] = [];
  let currentPart: string | undefined;

  for (const fp of frontPages) {
    const rawLines = fp.text
      .split(/\r?\n/)
      .map((l) => cleanSpaces(l))
      .filter((l) => l.length >= 3);
    const lines = joinWrappedTocLines(rawLines);

    // Check if this page looks like a printed TOC
    const tocLineCount = lines.filter(
      (l) => /\.{2,}\s*\d{1,5}\s*$/.test(l) || /\s+\d{1,5}\s*$/.test(l)
    ).length;
    const hasContentsHeader = rawLines
      .slice(0, 4)
      .some((l) => /\b(table of contents|contents)\b/i.test(l));

    if (!hasContentsHeader && (lines.length < 5 || tocLineCount / lines.length < 0.35)) {
      continue;
    }

    for (const line of lines) {
      if (/^(?:part|section|unit)\s+[ivxlcdm\d]+[:.\s–-]/i.test(line) && !/\d{1,5}\s*$/.test(line)) {
        currentPart = line.slice(0, 90);
        continue;
      }

      const match = line.match(/^(.+?)(?:\.{2,}|\s{1,})(\d{1,5})\s*$/);
      if (!match) continue;
      const title = cleanSpaces(match[1].replace(/[.\s–-]+$/, ''));
      const printedPage = Number(match[2]);

      if (
        title.length < 3 ||
        title.length > 120 ||
        !Number.isFinite(printedPage) ||
        printedPage < 1 ||
        printedPage > totalPages
      ) {
        continue;
      }

      if (!rawEntries.some((e) => e.title.toLowerCase() === title.toLowerCase() && e.printedPage === printedPage)) {
        rawEntries.push({ title, printedPage, chapterTitle: currentPart });
      }
    }
  }

  if (rawEntries.length < 3) {
    return { entries: [], detectedOffset: 0 };
  }

  // Calibrate offset: PDF page = printedPage + offset
  const offsetVotes = new Map<number, number>();
  const positiveDiffs: number[] = [];
  const maxPlausibleOffset = Math.min(80, Math.ceil(totalPages * 0.25));

  for (const entry of rawEntries.slice(0, 24)) {
    const needle = stripNumberPrefix(entry.title).toLowerCase();
    if (needle.length < 5) continue;
    for (const sample of bodySamples) {
      const headText = sample.text.slice(0, 450).toLowerCase();
      if (headText.includes(needle)) {
        const diff = sample.pageNumber - entry.printedPage;
        if (diff >= -5 && diff <= maxPlausibleOffset) {
          offsetVotes.set(diff, (offsetVotes.get(diff) ?? 0) + 1);
          if (diff >= 0) positiveDiffs.push(diff);
        }
      }
    }
  }

  const medianPositiveDiff =
    positiveDiffs.length > 0 ? Math.round(computeMedian(positiveDiffs)) : 0;

  let detectedOffset = 0;
  let bestVotes = 0;
  for (const [offset, votes] of offsetVotes.entries()) {
    if (
      votes > bestVotes ||
      (votes === bestVotes &&
        votes > 0 &&
        Math.abs(offset - medianPositiveDiff) < Math.abs(detectedOffset - medianPositiveDiff))
    ) {
      bestVotes = votes;
      detectedOffset = offset;
    }
  }

  // Validate detectedOffset so a bogus high offset cannot push >25% of entries past totalPages
  const countInRange = (offset: number): number =>
    rawEntries.filter((e) => {
      const p = e.printedPage + offset;
      return p >= 1 && p <= totalPages;
    }).length;

  if (countInRange(detectedOffset) < Math.ceil(rawEntries.length * 0.75)) {
    if (
      positiveDiffs.length > 0 &&
      countInRange(medianPositiveDiff) >= Math.ceil(rawEntries.length * 0.75)
    ) {
      detectedOffset = medianPositiveDiff;
    } else if (countInRange(0) >= Math.ceil(rawEntries.length * 0.75)) {
      detectedOffset = 0;
    }
  }

  // Reject entries whose mapped page falls outside [1, totalPages] instead of clamping tail chapters onto totalPages
  const mapped = rawEntries
    .map((e) => ({
      title: e.title,
      chapterTitle: e.chapterTitle,
      startPage: e.printedPage + detectedOffset,
    }))
    .filter((e) => e.startPage >= 1 && e.startPage <= totalPages)
    .sort((a, b) => a.startPage - b.startPage);

  if (mapped.length < 3) {
    return { entries: [], detectedOffset };
  }

  const entries = mapped.map((item, idx) => {
    const next = mapped[idx + 1];
    const endPage = next
      ? Math.max(item.startPage, next.startPage > item.startPage ? next.startPage - 1 : item.startPage)
      : totalPages;
    return {
      title: item.title,
      chapterTitle: item.chapterTitle,
      startPage: item.startPage,
      endPage,
    };
  });

  return { entries, detectedOffset };
}

/**
 * Extracts ISBN-13 or ISBN-10 from front-matter copyright text for Open Library lookups.
 */
export function extractIsbnFromText(text: string): string | undefined {
  if (!text) return undefined;
  const isbn13 = text.match(/\b(97[89][-\s]?(?:\d[-\s]?){9}\d)\b/);
  if (isbn13) {
    const digits = isbn13[1].replace(/\D/g, '');
    if (digits.length === 13) return digits;
  }
  const isbn10 = text.match(/\bISBN(?:-10)?[:\s]+((?:\d[-\s]?){9}[\dX])\b/i);
  if (isbn10) {
    const clean = isbn10[1].replace(/[^0-9X]/gi, '').toUpperCase();
    if (clean.length === 10) return clean;
  }
  return undefined;
}

/**
 * Determines whether a heading is generic/context-free (e.g., "Treatment", "Dosing")
 * and builds an informative query string for free public medical APIs.
 */
export function buildPublicMedicalQuery(
  topicTitle: string,
  contextBreadcrumb?: string[],
  chapterTitle?: string
): string {
  const leaf = stripNumberPrefix(topicTitle);
  const leafLower = leaf.toLowerCase();

  const parents = [
    ...(contextBreadcrumb ?? []),
    ...(chapterTitle ? [chapterTitle] : []),
  ]
    .map((p) => stripNumberPrefix(p))
    .filter((p) => p.length >= 3 && !/^(?:part|section|unit|volume)\b/i.test(p));

  const nearestParent = parents[parents.length - 1];

  const isGeneric =
    leaf.length < 4 ||
    GENERIC_HEADINGS.has(leafLower) ||
    Array.from(GENERIC_HEADINGS).some((g) => leafLower === g || leafLower.startsWith(`${g} of `));

  if (isGeneric && nearestParent) {
    return cleanSpaces(nearestParent);
  }

  // Strip overly long trailing subtitles and parenthetical acronyms for cleaner API search hits
  const primarySegment = (leaf.split(/\s*[—–:|]\s*/)[0]?.trim() || leaf)
    .replace(/\s*\([A-Z0-9/-]{2,10}\)\s*$/g, '')
    .trim();
  return cleanSpaces(primarySegment.length >= 4 ? primarySegment : leaf);
}

/**
 * Formats the quiet unboxed breadcrumb path above the Today's Read heading.
 */
export function formatTopicContextBreadcrumb(
  topic: Pick<TopicSection, 'title' | 'chapterTitle' | 'contextBreadcrumb'>
): string | null {
  const rawParts =
    topic.contextBreadcrumb && topic.contextBreadcrumb.length > 0
      ? topic.contextBreadcrumb
      : topic.chapterTitle
      ? [topic.chapterTitle]
      : [];

  const cleanTopic = stripNumberPrefix(topic.title).toLowerCase();
  const deduped: string[] = [];
  for (const part of rawParts) {
    const trimmed = cleanSpaces(part);
    if (!trimmed) continue;
    if (stripNumberPrefix(trimmed).toLowerCase() === cleanTopic) continue;
    if (!deduped.some((d) => d.toLowerCase() === trimmed.toLowerCase())) {
      deduped.push(trimmed);
    }
  }

  if (deduped.length === 0) return null;
  return deduped.slice(-2).join(' · ');
}

export interface AimedPickResult {
  topic: TopicSection;
  score: number;
  reasonLabel: string;
  priorityScores: Record<string, number>;
}

/**
 * 100% On-Device Aimed Pick ranker (zero cost, works offline & online).
 * Ranks eligible candidates inside the active textbook using:
 *  - Weak-topic radar lapses & shaky confidence
 *  - Active rotation focus keyword overlap across titles, breadcrumbs & extracted terms
 *  - Unread freshness & clinical density score
 *  - Reading length / granularity fit
 */
export function selectAimedPick(params: {
  book: TextbookMeta;
  candidates: TopicSection[];
  weakTopicIds?: Set<string>;
  weakTopicTitles?: string[];
  rotationTag?: string | null;
  lengthPreference: LengthPreference;
  granularity: ReadingGranularity;
  nowMs?: number;
}): AimedPickResult | null {
  const {
    candidates,
    weakTopicIds = new Set(),
    weakTopicTitles = [],
    rotationTag,
    lengthPreference,
    granularity,
    nowMs = Date.now(),
  } = params;

  if (candidates.length === 0) return null;

  const rotationTokens = rotationTag
    ? rotationTag
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 3 && !['and', 'the', 'prep', 'care', 'medicine'].includes(t))
    : [];

  const weakLower = weakTopicTitles.map((t) => t.toLowerCase());

  const scored = candidates.map((topic, idx) => {
    let score = 35;
    let primaryReason = 'Core unread section';
    const reasons: string[] = [];

    const haystack = [
      topic.title,
      topic.chapterTitle ?? '',
      ...(topic.contextBreadcrumb ?? []),
      ...(topic.rotationTags ?? []),
      ...(topic.passages?.flatMap((p) => p.clinicalTerms) ?? []),
      topic.localExcerpt?.slice(0, 300) ?? '',
    ]
      .join(' ')
      .toLowerCase();

    // 1. Weak topic radar / shaky revisit
    const isWeak =
      weakTopicIds.has(topic.id) ||
      topic.confidence === 'shaky' ||
      weakLower.some((w) => w.length >= 5 && topic.title.toLowerCase().includes(w));
    if (isWeak) {
      score += 36;
      reasons.push('Weak-topic revisit');
    } else if (topic.status === 'unread') {
      score += 20;
      reasons.push('Unread section');
    } else if (topic.nextDueAt && topic.nextDueAt <= nowMs) {
      score += 18;
      reasons.push('Due for revisit');
    } else if (topic.confidence === 'mastered') {
      score -= 18;
    }

    // 2. Rotation focus match
    const taggedDirect =
      Boolean(rotationTag) &&
      (topic.rotationTags ?? []).some((t) => t.toLowerCase() === rotationTag!.toLowerCase());
    const tokenHits = rotationTokens.filter((tok) => haystack.includes(tok)).length;
    if (taggedDirect || tokenHits > 0) {
      score += taggedDirect ? 28 : Math.min(24, tokenHits * 12);
      if (rotationTag) {
        const focusLabel = `${rotationTag} focus`;
        if (reasons[0] === 'Unread section') {
          reasons.unshift(focusLabel);
        } else {
          reasons.push(focusLabel);
        }
      }
    }

    // 3. Clinical high-yield density (cached passages or high-yield medical keywords in title)
    const density = topic.clinicalDensityScore ?? topic.passages?.[0]?.score ?? 0;
    if (density >= 55) {
      score += 16;
      reasons.unshift(granularity === 'passage' ? 'High-yield clinical passage' : 'High clinical density');
    } else if (
      /\b(crisis|protocol|airway|shock|block|reversal|dosing|pharmacology|ventilat|hemodynamic|toxicity|arrest|sepsis|trauma|cardiac|obstetric|pediatric|neuro|bleeding|coagul)\b/i.test(
        topic.title
      )
    ) {
      score += 11;
      if (reasons.length === 0 || reasons[0] === 'Unread section') {
        reasons.unshift(granularity === 'passage' ? 'High-yield passage target' : 'High-yield clinical topic');
      }
    }

    // 4. Relative per-book length & granularity fit
    const fitsLength = matchesBookRelativeLength(topic, params.book, lengthPreference);
    if (fitsLength) {
      score += 10;
    }
    if (granularity === 'passage' && topic.pageCount >= 1 && topic.pageCount <= 20) {
      score += 5;
    } else if (granularity === 'subsection' && topic.pageCount >= 3) {
      score += 6;
    }

    // Deterministic slight tie-breaker preferring earlier unstudied topics slightly
    score += Math.max(0, 3 - idx * 0.05);

    const clamped = clamp(Math.round(score), 1, 100);
    if (reasons.length >= 2) {
      primaryReason = `${reasons[0]} · ${reasons[1]}`;
    } else if (reasons.length === 1) {
      primaryReason = reasons[0];
    }

    return { topic, score: clamped, reasonLabel: primaryReason };
  });

  scored.sort((a, b) => b.score - a.score);

  const priorityScores: Record<string, number> = {};
  for (const item of scored.slice(0, 12)) {
    priorityScores[item.topic.id] = item.score;
  }

  const best = scored[0];
  return {
    topic: best.topic,
    score: best.score,
    reasonLabel: best.reasonLabel,
    priorityScores,
  };
}

export interface SmartNextPickResult {
  pick: AimedPickResult;
  nextSkippedTopicIds: Set<string>;
  wrappedAround: boolean;
}

/**
 * Unified "Next Pick" selector combining sequential session skip-memory (Next Topic)
 * with on-device clinical priority scoring (Aimed Pick).
 * Always advances to a different topic when another eligible section exists, respects
 * the active length filter when available, and resets the skip history once all
 * eligible topics in the active textbook have been cycled through.
 */
export function pickNextSmartTopic(params: {
  book: TextbookMeta;
  currentTopicId?: string | null;
  skippedTopicIds: Set<string>;
  weakTopicIds?: Set<string>;
  weakTopicTitles?: string[];
  rotationTag?: string | null;
  lengthPreference: LengthPreference;
  granularity: ReadingGranularity;
  nowMs?: number;
}): SmartNextPickResult | null {
  const {
    book,
    currentTopicId,
    skippedTopicIds,
    weakTopicIds,
    weakTopicTitles,
    rotationTag,
    lengthPreference,
    granularity,
    nowMs,
  } = params;

  const allEligible = book.topics.filter((t) => !t.excluded);
  if (allEligible.length === 0) return null;

  const nextSkipped = new Set(skippedTopicIds);
  if (currentTopicId) nextSkipped.add(currentTopicId);

  let remaining = allEligible.filter((t) => !nextSkipped.has(t.id));
  let wrappedAround = false;
  if (remaining.length === 0) {
    wrappedAround = true;
    nextSkipped.clear();
    if (currentTopicId && allEligible.length > 1) {
      nextSkipped.add(currentTopicId);
    }
    remaining = allEligible.filter((t) => !nextSkipped.has(t.id));
    if (remaining.length === 0) {
      remaining = allEligible;
    }
  }

  // Prefer topics matching the book-calibrated length filter when available
  const lengthMatched = remaining.filter((t) =>
    matchesBookRelativeLength(t, book, lengthPreference)
  );
  const pool = lengthMatched.length > 0 ? lengthMatched : remaining;

  const aimed = selectAimedPick({
    book,
    candidates: pool,
    weakTopicIds,
    weakTopicTitles,
    rotationTag,
    lengthPreference,
    granularity,
    nowMs,
  });

  if (!aimed) return null;

  return {
    pick: aimed,
    nextSkippedTopicIds: nextSkipped,
    wrappedAround,
  };
}

