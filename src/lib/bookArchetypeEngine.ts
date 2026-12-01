/**
 * Vade v4.3 — Archetype-Aware Clinical Textbook Classifier, Policy Engine,
 * Word-Budget Calibration & Tier-1 In-Memory Topic Re-Optimizer.
 *
 * Classifies any medical textbook into one of 8 universal structural archetypes
 * using title/filename signals, outline geometry, and Clean v2 indexed page
 * layout telemetry—generalizing seamlessly across diverse anesthesia & critical
 * care libraries without hardcoding individual titles.
 */

import type {
  BookArchetype,
  BookStructuralProfile,
  LengthPreference,
  QuarantineReason,
  TextbookMeta,
  TopicSection,
} from '../types/vade';
import { detectReferenceOrIndexPage } from './searchIndexEngine';

export type ArchetypePassageStrategy =
  | 'prose'
  | 'perioperative_prose'
  | 'procedure_template'
  | 'case_qa'
  | 'monograph_kv'
  | 'bullet_cluster'
  | 'error_pearls'
  | 'crisis_checklist';

export interface ArchetypePolicy {
  id: BookArchetype;
  label: string;
  shortLabel: string;
  description: string;
  examples: string;
  /** Target prose word budget per coherent study chunk (normalizes EPUB-to-PDF vs dense print). */
  targetChunkWords: number;
  /** Baseline max pages per coherent topic at standard ~450 wpp density before descending. */
  baseMaxCoherentPages: number;
  /** Hard ceiling on pages per chunk even on sparse reflowed mega-PDFs. */
  maxCoherentPagesCeiling: number;
  /** Minimum pages before descending even on ultra-dense print pages. */
  minCoherentPagesFloor: number;
  /**
   * When true, keep atomic entries intact (e.g., a single drug monograph, surgical procedure,
   * crisis checklist, or pitfall essay) rather than splitting Preop/Intraop or Kinetics/Toxicity.
   */
  preserveAtomicUnits: boolean;
  /** Max page span eligible for atomic sub-entry merging during Tier-1 in-memory re-optimization. */
  atomicMergeMaxPages: number;
  /** Both encyclopedic_reference and disease_textbook share the identical word-budget prose chunker. */
  usesSharedProseChunker: boolean;
  passageStrategy: ArchetypePassageStrategy;
  defaultCardMode: 'cloze' | 'qa';
  /** Whether Today's Read previews should hide Answer/Discussion/Key Points spoilers. */
  spoilerSensitive: boolean;
  /** Preferred reading pace in words per minute (dense checklists/monographs read slower per word). */
  wordsPerMinute: number;
}

export const BOOK_ARCHETYPE_CATALOG: Record<BookArchetype, ArchetypePolicy> = {
  encyclopedic_reference: {
    id: 'encyclopedic_reference',
    label: 'Encyclopedic Reference',
    shortLabel: 'Reference',
    description: 'Comprehensive multi-volume reference with deep chapter hierarchies and heavy citation tails.',
    examples: "e.g., Miller's Anesthesia, Barash",
    targetChunkWords: 3800,
    baseMaxCoherentPages: 12,
    maxCoherentPagesCeiling: 28,
    minCoherentPagesFloor: 6,
    preserveAtomicUnits: false,
    atomicMergeMaxPages: 0,
    usesSharedProseChunker: true,
    passageStrategy: 'prose',
    defaultCardMode: 'cloze',
    spoilerSensitive: false,
    wordsPerMinute: 170,
  },
  disease_textbook: {
    id: 'disease_textbook',
    label: 'Disease & System Textbook',
    shortLabel: 'Textbook',
    description: 'Disease, physiology, or pharmacology chapters emphasizing pathophysiology and perioperative management.',
    examples: "e.g., Stoelting's Co-Existing Disease, Peck & Hill, Ventilator Book",
    targetChunkWords: 3600,
    baseMaxCoherentPages: 12,
    maxCoherentPagesCeiling: 26,
    minCoherentPagesFloor: 6,
    preserveAtomicUnits: false,
    atomicMergeMaxPages: 0,
    usesSharedProseChunker: true,
    passageStrategy: 'perioperative_prose',
    defaultCardMode: 'cloze',
    spoilerSensitive: false,
    wordsPerMinute: 165,
  },
  procedure_manual: {
    id: 'procedure_manual',
    label: 'Procedure & Technique Manual',
    shortLabel: 'Procedure',
    description: 'Procedure-by-procedure perioperative templates (Surgical/Anesthetic Considerations, Preop/Intraop/Postop).',
    examples: "e.g., Jaffe's Manual of Surgical Procedures, Techniques in Anesthesia",
    targetChunkWords: 3200,
    baseMaxCoherentPages: 10,
    maxCoherentPagesCeiling: 20,
    minCoherentPagesFloor: 4,
    preserveAtomicUnits: true,
    atomicMergeMaxPages: 12,
    usesSharedProseChunker: false,
    passageStrategy: 'procedure_template',
    defaultCardMode: 'cloze',
    spoilerSensitive: false,
    wordsPerMinute: 150,
  },
  case_qa: {
    id: 'case_qa',
    label: 'Case & Problem Q&A',
    shortLabel: 'Case Q&A',
    description: 'Case vignettes followed by structured clinical questions and discussion answers.',
    examples: "e.g., Yao & Artusio's Problem-Oriented Patient Management",
    targetChunkWords: 3400,
    baseMaxCoherentPages: 12,
    maxCoherentPagesCeiling: 22,
    minCoherentPagesFloor: 5,
    preserveAtomicUnits: false,
    atomicMergeMaxPages: 0,
    usesSharedProseChunker: false,
    passageStrategy: 'case_qa',
    defaultCardMode: 'qa',
    spoilerSensitive: true,
    wordsPerMinute: 155,
  },
  drug_monograph: {
    id: 'drug_monograph',
    label: 'A–Z Drug Monograph',
    shortLabel: 'Monograph',
    description: 'Uniform 1–3 page drug profiles structured by Uses, Mode of Action, Routes/Doses, Kinetics, and Toxicity.',
    examples: 'e.g., Drugs in Anaesthesia and Intensive Care',
    targetChunkWords: 1600,
    baseMaxCoherentPages: 4,
    maxCoherentPagesCeiling: 8,
    minCoherentPagesFloor: 2,
    preserveAtomicUnits: true,
    atomicMergeMaxPages: 6,
    usesSharedProseChunker: false,
    passageStrategy: 'monograph_kv',
    defaultCardMode: 'cloze',
    spoilerSensitive: false,
    wordsPerMinute: 125,
  },
  pocket_handbook: {
    id: 'pocket_handbook',
    label: 'Pocket & Bullet Handbook',
    shortLabel: 'Handbook',
    description: 'Dense 1–4 page bulleted bedside summaries, rapid criteria, and shorthand checklists.',
    examples: 'e.g., Oxford Handbook of Anaesthesia, Pocket Anesthesia',
    targetChunkWords: 1800,
    baseMaxCoherentPages: 6,
    maxCoherentPagesCeiling: 12,
    minCoherentPagesFloor: 2,
    preserveAtomicUnits: true,
    atomicMergeMaxPages: 6,
    usesSharedProseChunker: false,
    passageStrategy: 'bullet_cluster',
    defaultCardMode: 'cloze',
    spoilerSensitive: false,
    wordsPerMinute: 130,
  },
  error_pearls: {
    id: 'error_pearls',
    label: 'Error & Pitfall Compendium',
    shortLabel: 'Pitfalls',
    description: 'Standalone short chapters highlighting clinical traps, myths, and high-yield error prevention.',
    examples: 'e.g., Avoiding Common Anesthesia Errors',
    targetChunkWords: 2200,
    baseMaxCoherentPages: 8,
    maxCoherentPagesCeiling: 14,
    minCoherentPagesFloor: 3,
    preserveAtomicUnits: true,
    atomicMergeMaxPages: 8,
    usesSharedProseChunker: false,
    passageStrategy: 'error_pearls',
    defaultCardMode: 'qa',
    spoilerSensitive: true,
    wordsPerMinute: 155,
  },
  crisis_manual: {
    id: 'crisis_manual',
    label: 'Crisis Cognitive Aid',
    shortLabel: 'Crisis Aid',
    description: 'Ultra-compact 1–3 page emergency checklists, recognition signs, and timed rescue drug protocols.',
    examples: 'e.g., Anaesthetic Crisis Manual, Emergencies in Anaesthesia',
    targetChunkWords: 1400,
    baseMaxCoherentPages: 5,
    maxCoherentPagesCeiling: 8,
    minCoherentPagesFloor: 2,
    preserveAtomicUnits: true,
    atomicMergeMaxPages: 5,
    usesSharedProseChunker: false,
    passageStrategy: 'crisis_checklist',
    defaultCardMode: 'qa',
    spoilerSensitive: false,
    wordsPerMinute: 115,
  },
};

export const BOOK_ARCHETYPE_IDS: BookArchetype[] = [
  'encyclopedic_reference',
  'disease_textbook',
  'procedure_manual',
  'case_qa',
  'drug_monograph',
  'pocket_handbook',
  'error_pearls',
  'crisis_manual',
];

export function getArchetypePolicy(archetype?: BookArchetype | null): ArchetypePolicy {
  if (archetype && BOOK_ARCHETYPE_CATALOG[archetype]) {
    return BOOK_ARCHETYPE_CATALOG[archetype];
  }
  return BOOK_ARCHETYPE_CATALOG.disease_textbook;
}

export function getBookArchetype(
  book?: Pick<TextbookMeta, 'structuralProfile'> | null
): BookArchetype {
  return book?.structuralProfile?.archetype ?? 'disease_textbook';
}

export function resolveBookArchetype(
  book?: Pick<TextbookMeta, 'structuralProfile' | 'title' | 'fileName' | 'totalPages' | 'topics'> | null
): BookArchetype {
  if (book?.structuralProfile?.archetype) {
    return book.structuralProfile.archetype;
  }
  if (book && book.title && typeof book.totalPages === 'number') {
    return classifyBookArchetype({
      title: book.title,
      fileName: book.fileName,
      totalPages: book.totalPages,
      topics: book.topics,
    }).archetype;
  }
  return 'disease_textbook';
}

export interface PageLayoutTelemetry {
  sampleCount: number;
  medianWordsPerPage: number;
  avgLinesPerPage: number;
  bulletLineRatio: number; // 0..1
  questionMarksPerPage: number;
  colonFieldRatio: number; // 0..1
  perioperativePhaseHits: number;
  procedureTemplateHits: number;
  monographFieldHits: number;
  crisisImperativeHits: number;
  errorPitfallHits: number;
  referencePageRatio: number;
}

export function stripLineControlChars(raw: string): string {
  if (!raw) return '';
  return raw.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
}

/**
 * Cleans outline/bookmark titles by stripping ASCII control characters (\u0000–\u001F)
 * and decoding byte-swapped UTF-16LE CJK-range mojibake sequences where each code unit
 * has low byte 0x00 and high byte in printable ASCII 0x20..0x7E
 * (e.g. "\u0000⠀䠀䘀一䌀)" -> "(HFNC)", "⠀倀愀爀琀 ㈀)" -> "(Part 2)").
 */
export function sanitizeOutlineTitle(raw: string): string {
  if (!raw) return '';

  const isSwappedAsciiUnit = (code: number): boolean => {
    if ((code & 0xff) !== 0) return false;
    const hi = code >> 8;
    return hi >= 0x20 && hi <= 0x7e;
  };

  let swappedCount = 0;
  let realCjkCount = 0;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (isSwappedAsciiUnit(code)) {
      swappedCount += 1;
    } else if (code >= 0x3000 && code <= 0x9fff) {
      realCjkCount += 1;
    }
  }

  let decoded = raw;
  const shouldDecodeAllSwapped =
    realCjkCount === 0 && (swappedCount >= 2 || (swappedCount >= 1 && raw.includes('\u0000')));

  if (shouldDecodeAllSwapped) {
    let buf = '';
    for (let i = 0; i < raw.length; i++) {
      const code = raw.charCodeAt(i);
      if (isSwappedAsciiUnit(code)) {
        buf += String.fromCharCode(code >> 8);
      } else {
        buf += raw[i];
      }
    }
    decoded = buf;
  } else if (swappedCount >= 2) {
    // Decode only contiguous runs of >=2 swapped code units (with optional \u0000 or ASCII spaces)
    let buf = '';
    let i = 0;
    while (i < raw.length) {
      if (isSwappedAsciiUnit(raw.charCodeAt(i))) {
        let j = i;
        let runSwapped = 0;
        while (j < raw.length) {
          const c = raw.charCodeAt(j);
          if (isSwappedAsciiUnit(c)) {
            runSwapped += 1;
            j += 1;
          } else if (c === 0x00 || c === 0x20) {
            j += 1;
          } else {
            break;
          }
        }
        if (runSwapped >= 2) {
          for (let k = i; k < j; k++) {
            const c = raw.charCodeAt(k);
            if (isSwappedAsciiUnit(c)) {
              buf += String.fromCharCode(c >> 8);
            } else if (c !== 0x00) {
              buf += raw[k];
            }
          }
        } else {
          buf += raw.slice(i, j);
        }
        i = j;
      } else {
        buf += raw[i];
        i += 1;
      }
    }
    decoded = buf;
  }

  return decoded
    .replace(/\u0000/g, '')
    .replace(/[\u0001-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const BULLET_OR_CHECKLIST_LINE_RX =
  /^(?:[•●▪▸▹◦‣⁃*–—■□☑☐→\uF06E\uF076\uF0A7\uF0B7\uF0D8\uF0FC\uF0FE]\s*\S|\-\s+\S|\(?\d{1,2}[.)]\s+\S|[a-zA-Z]\)\s+\S|(?:[1-9]|1\d|2[0-5])\s+(?:[A-Z][a-z]{2,}|[A-Z]{2,}))/;

export const COLON_FREE_MONOGRAPH_LEADIN_RX =
  /^(?:Uses|Effects|CVS|RS|CNS|Kinetics|Absorption|Distribution|Metabolism|Excretion|Toxicity|Special\s+points|Presentation|Dose|Route|Mechanism)\s+[A-Z]/;

export const COLON_FREE_PROCEDURE_LEADIN_RX =
  /^(?:Surgical\s+time|EBL|Mortality|Morbidity|Pain\s+score|Age\s+range|Positioning|Postop\s+care|ANESTHETIC\s+CONSIDERATIONS|PATIENT\s+POPULATION\s+CHARACTERISTICS|PREOPERATIVE|INTRAOPERATIVE|POSTOPERATIVE)\b/;

const BULLET_LINE_RX = BULLET_OR_CHECKLIST_LINE_RX;
const COLON_FIELD_RX = /^[A-Z][A-Za-z0-9/&\s-]{2,28}:\s+\S/;
const PERIOP_PHASE_RX =
  /\b(management of anesthesia|anesthetic management|preoperative (?:evaluation|assessment|preparation|optimization)|intraoperative (?:management|considerations|monitoring)|postoperative (?:care|management|considerations)|pathophysiology)\b/gi;
const PROCEDURE_TEMPLATE_RX =
  /\b(surgical considerations|anesthetic considerations|estimated blood loss|\bebl\b|patient positioning|surgical duration|surgical time|pain score|age range|postop care|patient population characteristics|surgeon'?s? view|postop(?:erative)? disposition|unique intraoperative|induction and maintenance)\b/gi;
const MONOGRAPH_FIELD_RX =
  /\b(uses:|chemical:|presentation:|main action:|mode of action:|routes(?:\/|\s+and\s+)doses:|route(?:s)?\s+of\s+administration:|kinetics:|metabolism:|excretion:|toxicity:|effects:|special points:|cvs:|rs:|cns:)\b/gi;
const CRISIS_IMPERATIVE_RX =
  /\b(call for help|100%\s*o2|fi?o2\s*1\.?0|stop (?:triggering|volatile|infusion|surgery)|immediate management|subsequent management|confirm (?:diagnosis|endotracheal)|cpr|chest compressions|defibrillat|dantrolene|intralipid|lipid emulsion|cricothyrotomy|declare emergency|following rosc)\b/gi;
const ERROR_PITFALL_RX =
  /\b(common (?:anesthesia )?error|pitfall|key points?|clinical pearl|myth|reality|never assume|avoiding|failure to recognize|lesson learned|take[- ]home)\b/gi;

function percentileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

export function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return percentileSorted(sorted, 0.5);
}

/**
 * Computes compact, privacy-safe layout telemetry across a set of page texts
 * (used identically during import classification, lazy startup classification,
 * and Structural Fingerprint export).
 */
export function computePageLayoutTelemetry(
  pageTexts: Array<{ text: string; isReferencePage?: boolean }>
): PageLayoutTelemetry {
  if (pageTexts.length === 0) {
    return {
      sampleCount: 0,
      medianWordsPerPage: 0,
      avgLinesPerPage: 0,
      bulletLineRatio: 0,
      questionMarksPerPage: 0,
      colonFieldRatio: 0,
      perioperativePhaseHits: 0,
      procedureTemplateHits: 0,
      monographFieldHits: 0,
      crisisImperativeHits: 0,
      errorPitfallHits: 0,
      referencePageRatio: 0,
    };
  }

  const wordCounts: number[] = [];
  let totalLines = 0;
  let nonRefLines = 0;
  let bulletLines = 0;
  let colonLines = 0;
  let questionMarks = 0;
  let periopHits = 0;
  let procHits = 0;
  let monographHits = 0;
  let crisisHits = 0;
  let errorHits = 0;
  let refPages = 0;

  for (const entry of pageTexts) {
    const raw = entry.text || '';
    const words = raw.split(/\s+/).filter(Boolean).length;
    wordCounts.push(words);

    const isRef = Boolean(entry.isReferencePage) || detectReferenceOrIndexPage(raw);
    if (isRef) refPages += 1;

    const lines = raw
      .split(/\r?\n/)
      .map((l) => stripLineControlChars(l).trim())
      .filter((l) => l.length > 0);
    totalLines += lines.length;
    if (!isRef) nonRefLines += lines.length;

    for (const line of lines) {
      if (!isRef && BULLET_LINE_RX.test(line)) bulletLines += 1;
      const isColonField = COLON_FIELD_RX.test(line);
      const isColonFreeMonograph = COLON_FREE_MONOGRAPH_LEADIN_RX.test(line);
      const isColonFreeProcedure = COLON_FREE_PROCEDURE_LEADIN_RX.test(line);
      if (isColonField || isColonFreeMonograph || isColonFreeProcedure) {
        colonLines += 1;
      }
      if (isColonFreeMonograph) {
        monographHits += 1;
      }
      if (isColonFreeProcedure) {
        procHits += 1;
      }
    }

    questionMarks += (raw.match(/\?/g) ?? []).length;
    periopHits += (raw.match(PERIOP_PHASE_RX) ?? []).length;
    procHits += (raw.match(PROCEDURE_TEMPLATE_RX) ?? []).length;
    monographHits += (raw.match(MONOGRAPH_FIELD_RX) ?? []).length;
    crisisHits += (raw.match(CRISIS_IMPERATIVE_RX) ?? []).length;
    errorHits += (raw.match(ERROR_PITFALL_RX) ?? []).length;
  }

  const n = pageTexts.length;
  return {
    sampleCount: n,
    medianWordsPerPage: Math.round(computeMedian(wordCounts)),
    avgLinesPerPage: Number((totalLines / n).toFixed(1)),
    bulletLineRatio: nonRefLines > 0 ? Number((bulletLines / nonRefLines).toFixed(3)) : 0,
    questionMarksPerPage: Number((questionMarks / n).toFixed(2)),
    colonFieldRatio: totalLines > 0 ? Number((colonLines / totalLines).toFixed(3)) : 0,
    perioperativePhaseHits: periopHits,
    procedureTemplateHits: procHits,
    monographFieldHits: monographHits,
    crisisImperativeHits: crisisHits,
    errorPitfallHits: errorHits,
    referencePageRatio: Number((refPages / n).toFixed(3)),
  };
}

export interface ArchetypeClassificationInput {
  title: string;
  fileName?: string;
  totalPages: number;
  topics?: Array<Pick<TopicSection, 'title' | 'chapterTitle' | 'contextBreadcrumb' | 'pageCount' | 'depth' | 'excluded'>>;
  telemetry?: PageLayoutTelemetry;
  nowMs?: number;
}

/**
 * Multi-signal deterministic classifier that identifies a textbook's structural archetype
 * from title/filename cues, outline/topic geometry, and indexed page layout telemetry.
 */
export function classifyBookArchetype(
  input: ArchetypeClassificationInput
): BookStructuralProfile {
  const nowMs = input.nowMs ?? Date.now();
  const titleText = `${input.title} ${input.fileName ?? ''}`.toLowerCase();
  const allTopics = input.topics ?? [];
  const activeTopics = allTopics.filter((t) => !t.excluded);
  const spans = activeTopics.map((t) => Math.max(1, t.pageCount));
  const medianTopicPages = spans.length > 0 ? Math.round(computeMedian(spans)) : undefined;
  const maxDepth = allTopics.reduce((m, t) => Math.max(m, t.depth ?? 0), 0);
  const tel = input.telemetry;

  const scores: Record<BookArchetype, number> = {
    encyclopedic_reference: 10,
    disease_textbook: 14,
    procedure_manual: 8,
    case_qa: 8,
    drug_monograph: 8,
    pocket_handbook: 8,
    error_pearls: 8,
    crisis_manual: 8,
  };
  const reasons: Record<BookArchetype, string[]> = {
    encyclopedic_reference: [],
    disease_textbook: [],
    procedure_manual: [],
    case_qa: [],
    drug_monograph: [],
    pocket_handbook: [],
    error_pearls: [],
    crisis_manual: [],
  };

  const add = (arch: BookArchetype, pts: number, reason?: string) => {
    scores[arch] += pts;
    if (reason && !reasons[arch].includes(reason)) {
      reasons[arch].push(reason);
    }
  };

  // 1. High-signal structural title & format cues (generic genre words, not brittle single-book hardcoding)
  if (/\b(crisis\s+manual|emergencies\s+in|emergency\s+manual|cognitive\s+aid|critical\s+events)\b/i.test(titleText)) {
    add('crisis_manual', 48, 'Crisis & emergency protocol format');
  }
  if (/\b(avoiding\s+common|common\s+.*errors|clinical\s+pitfalls|pearls\s+and\s+pitfalls|mistakes\s+in)\b/i.test(titleText)) {
    add('error_pearls', 52, 'Error & pitfall compendium format');
  }
  if (/\b(drugs\s+in\s+an(?:a)?esthe\w*|drug\s+handbook|drug\s+monograph|formulary|pharmacopoeia)\b/i.test(titleText)) {
    add('drug_monograph', 48, 'A–Z drug monograph reference');
  }
  if (/\b(oxford\s+handbook|pocket\s+an(?:a)?esthe\w*|handbook\s+of|quick\s+reference|bedside\s+guide)\b/i.test(titleText)) {
    add('pocket_handbook', 42, 'Compact bedside handbook format');
  }
  if (/\b(problem[- ]oriented|case[- ]based|clinical\s+cases|oral\s+board\s+cases|case\s+studies|questions?\s+and\s+answers?)\b/i.test(titleText)) {
    add('case_qa', 48, 'Problem-oriented case Q&A structure');
  }
  if (/\b(manual\s+of\s+surgical\s+procedures|surgical\s+procedures|techniques\s+in|procedural\s+atlas|atlas\s+of\s+.*(?:blocks?|procedures?|techniques?))\b/i.test(titleText)) {
    add('procedure_manual', 46, 'Procedure & technique manual structure');
  }
  if (/\b(co[- ]existing\s+disease|pharmacology\s+for|essentials\s+of\s+pharmacology|ventilator\s+book|physiology\s+for|intensive\s+care\s+medicine)\b/i.test(titleText)) {
    add('disease_textbook', 34, 'Disease, physiology & pharmacology text');
  }
  if (/\b(2[- ]volume|two[- ]volume|multi[- ]volume|miller'?s\s+anesthesia|barash|comprehensive\s+textbook|encyclopedia)\b/i.test(titleText)) {
    add('encyclopedic_reference', 44, 'Multi-volume comprehensive reference');
  }

  // 2. Volume scale & outline geometry signals
  if (input.totalPages >= 2200) {
    add('encyclopedic_reference', 18, `${input.totalPages.toLocaleString()}-page comprehensive volume`);
  } else if (input.totalPages <= 180) {
    add('crisis_manual', 10, `Compact ${input.totalPages}-page manual`);
    add('pocket_handbook', 6);
  }

  if (maxDepth >= 2 && input.totalPages >= 1400) {
    add('encyclopedic_reference', 12, 'Deep multi-level outline hierarchy');
  }

  if (activeTopics.length >= 4) {
    const singleLetterDividers = allTopics.filter((t) => /^[A-Z](?:\s*[–-]\s*[A-Z])?$/.test(t.title.trim())).length;
    if (singleLetterDividers >= 4) {
      add('drug_monograph', 26, 'Alphabetical A–Z monograph dividers');
    }

    const shortTopicsRatio = spans.filter((s) => s <= 3).length / Math.max(1, spans.length);
    const mediumLongRatio = spans.filter((s) => s >= 10).length / Math.max(1, spans.length);

    if (shortTopicsRatio >= 0.72) {
      add('drug_monograph', 10, 'Uniform 1–3p entries');
      add('pocket_handbook', 12, 'Short 1–3p handbook topics');
      add('crisis_manual', 12, 'Compact 1–3p protocols');
    } else if (mediumLongRatio >= 0.35 && input.totalPages >= 500) {
      add('disease_textbook', 10, 'Multi-page chapter structure');
      add('encyclopedic_reference', 10, 'Long comprehensive chapters');
    }

    // Topic heading vocabulary cues
    const titlesJoined = activeTopics.slice(0, 120).map((t) => `${t.title} ${t.chapterTitle ?? ''}`).join(' | ');
    const caseHeadingMatches = (titlesJoined.match(/\b(case\s+\d+|patient\s+with|problem\s+\d+|a\s+\d+[- ]year[- ]old)\b/gi) ?? []).length;
    if (caseHeadingMatches >= 3) {
      add('case_qa', 24, 'Case-vignette chapter headings');
    }

    const errorHeadingMatches = (titlesJoined.match(/\b(never\b|avoid\b|don'?t\b|do not\b|failure to|error|pitfall|misconception)\b/gi) ?? []).length;
    if (errorHeadingMatches >= 3) {
      add('error_pearls', 26, 'Pitfall & avoidance chapter titles');
    }

    const periopHeadingMatches = (titlesJoined.match(/\b(management of anesthesia|co-existing|cardiovascular|pulmonary|renal|hepatic|endocrine|neurologic|pharmacology|ventilat)\b/gi) ?? []).length;
    if (periopHeadingMatches >= 3) {
      add('disease_textbook', 14, 'Organ-system & perioperative chapter structure');
    }

    const procHeadingMatches = (titlesJoined.match(/\b(surgery|resection|arthroplasty|bypass|craniotomy|transplant|endarterectomy|laparoscop|catheterization|nerve block|intubation|cannulation)\b/gi) ?? []).length;
    if (procHeadingMatches >= 4) {
      add('procedure_manual', 18, 'Procedure-oriented chapter list');
    }

    const crisisHeadingMatches = (titlesJoined.match(/\b(anaphylaxis|malignant hyperthermia|cardiac arrest|laryngospasm|bronchospasm|local anaesthetic toxicity|last\b|massive haemorrhage|massive hemorrhage|difficult airway|cico|embolism)\b/gi) ?? []).length;
    if (crisisHeadingMatches >= 3) {
      add('crisis_manual', 18, 'Emergency crisis protocol index');
    }

    const refNodeCount = allTopics.filter((t) => /\breferences?\b/i.test(t.title)).length;
    if (refNodeCount >= 5) {
      add('encyclopedic_reference', 12, 'Frequent per-chapter reference tails');
    }
  }

  // 3. Indexed page layout telemetry (Clean v2)
  if (tel && tel.sampleCount > 0) {
    if (tel.monographFieldHits >= 4) {
      add('drug_monograph', 34, 'Recurring Uses/Kinetics/Doses monograph fields');
    } else if (tel.monographFieldHits >= 2) {
      add('drug_monograph', 16, 'Monograph-style drug fields');
    }

    if (tel.procedureTemplateHits >= 3) {
      add('procedure_manual', 28, 'Recurring Surgical/Anesthetic Considerations template');
    }

    if (tel.crisisImperativeHits >= 4) {
      add('crisis_manual', 26, 'High imperative crisis-action density');
    }

    if (tel.errorPitfallHits >= 4) {
      add('error_pearls', 22, 'Recurring Pitfall / Key Point callouts');
    }

    if (tel.questionMarksPerPage >= 1.5) {
      add('case_qa', 28, `High Q&A density (${tel.questionMarksPerPage} questions/p)`);
    } else if (tel.questionMarksPerPage >= 0.8) {
      add('case_qa', 12, 'Structured clinical Q&A blocks');
    }

    if (tel.bulletLineRatio >= 0.24) {
      add('pocket_handbook', 24, `High bullet density (${Math.round(tel.bulletLineRatio * 100)}% lines)`);
      add('crisis_manual', 10);
    } else if (tel.bulletLineRatio >= 0.14) {
      add('pocket_handbook', 12, 'Bulleted bedside layout');
    }

    if (tel.colonFieldRatio >= 0.18) {
      add('drug_monograph', 14, 'Structured label-value layout');
      add('procedure_manual', 10);
    }

    if (tel.perioperativePhaseHits >= 3) {
      add('disease_textbook', 22, 'Perioperative management phase structure');
    }

    if (tel.referencePageRatio >= 0.14 && input.totalPages >= 1000) {
      add('encyclopedic_reference', 14, 'Heavy academic citation density');
    }
  }

  // Pick winning archetype + confidence margin
  const ranked = BOOK_ARCHETYPE_IDS.map((id) => ({ id, score: scores[id] })).sort(
    (a, b) => b.score - a.score
  );
  const best = ranked[0];
  const second = ranked[1];
  const margin = best.score - (second?.score ?? 0);

  const confidence: 'high' | 'medium' | 'low' =
    best.score >= 52 && margin >= 14
      ? 'high'
      : best.score >= 30 && margin >= 6
        ? 'medium'
        : 'low';

  const topSignals = reasons[best.id].slice(0, 3);
  const signals =
    topSignals.length > 0 ? topSignals : [BOOK_ARCHETYPE_CATALOG[best.id].description];

  return {
    archetype: best.id,
    source: 'auto',
    confidence,
    signals,
    ...(tel && tel.medianWordsPerPage > 0 ? { medianWordsPerPage: tel.medianWordsPerPage } : {}),
    ...(medianTopicPages !== undefined ? { medianTopicPages } : {}),
    detectedAt: nowMs,
  };
}

/**
 * Word-budget normalization: converts an archetype's target word budget into an
 * effective max-coherent-pages ceiling for a specific PDF's prose density.
 * E.g. a 13,485-page EPUB-to-PDF (~145 wpp) gets a higher page ceiling (~24p ≈ 3,500 words)
 * than a dense 2-column print PDF (~700 wpp → ~6p).
 */
export function computeEffectiveMaxCoherentPages(
  archetype?: BookArchetype | null,
  medianWordsPerPage?: number
): number {
  const policy = getArchetypePolicy(archetype);
  if (!medianWordsPerPage || !Number.isFinite(medianWordsPerPage) || medianWordsPerPage < 40) {
    return policy.baseMaxCoherentPages;
  }
  const scaled = Math.round(policy.targetChunkWords / Math.max(80, medianWordsPerPage));
  return Math.max(
    policy.minCoherentPagesFloor,
    Math.min(policy.maxCoherentPagesCeiling, scaled)
  );
}

/**
 * Estimates calm clinical reading minutes for a topic/section using the book's
 * measured words-per-page density and archetype reading pace.
 */
export function estimateReadingMinutes(
  pageCount: number,
  options?: {
    medianWordsPerPage?: number;
    archetype?: BookArchetype | null;
  }
): number {
  const pages = Math.max(1, pageCount);
  const policy = getArchetypePolicy(options?.archetype);
  const wpp =
    options?.medianWordsPerPage && options.medianWordsPerPage >= 40
      ? options.medianWordsPerPage
      : 380;
  const rawMinutes = (pages * wpp) / Math.max(80, policy.wordsPerMinute);
  return Math.max(2, Math.min(90, Math.round(rawMinutes)));
}

/**
 * Computes calibrated per-book page cutoffs for Quick / Standard / Deep filters,
 * combining estimated reading minutes (from medianWordsPerPage) with the book's
 * active topic span percentiles so every filter remains useful on both 63-page
 * crisis manuals and 13,485-page EPUB-converted references.
 */
export function computeBookLengthThresholds(
  book?: Pick<TextbookMeta, 'topics' | 'structuralProfile'> | null
): { shortMaxPages: number; standardMinPages: number; standardMaxPages: number; deepMinPages: number } {
  if (!book) {
    return { shortMaxPages: 4, standardMinPages: 3, standardMaxPages: 12, deepMinPages: 8 };
  }

  const archetype = book.structuralProfile?.archetype;
  const policy = getArchetypePolicy(archetype);
  const wpp = book.structuralProfile?.medianWordsPerPage;

  const activeSpans = book.topics
    .filter((t) => !t.excluded)
    .map((t) => Math.max(1, t.pageCount))
    .sort((a, b) => a - b);

  // Word-budget target pages for ~8 min (short), ~20 min (standard), ~25+ min (deep)
  const effectiveWpp = wpp && wpp >= 40 ? wpp : 380;
  const wordShortMax = Math.max(1, Math.round((policy.wordsPerMinute * 8) / effectiveWpp));
  const wordStdMax = Math.max(wordShortMax + 1, Math.round((policy.wordsPerMinute * 22) / effectiveWpp));
  const wordDeepMin = Math.max(wordShortMax + 1, Math.round((policy.wordsPerMinute * 16) / effectiveWpp));

  if (activeSpans.length < 6) {
    return {
      shortMaxPages: Math.min(24, wordShortMax),
      standardMinPages: Math.max(1, Math.floor(wordShortMax * 0.7)),
      standardMaxPages: Math.min(48, wordStdMax),
      deepMinPages: Math.min(36, wordDeepMin),
    };
  }

  const p35 = percentileSorted(activeSpans, 0.35);
  const p70 = percentileSorted(activeSpans, 0.7);
  const p85 = percentileSorted(activeSpans, 0.85);

  // Blend percentile reality with word-budget ceiling so handbooks (mostly 1-3p) and mega-PDFs (15-40p) both partition cleanly
  const shortMaxPages = Math.max(1, Math.round((p35 + wordShortMax) / 2));
  const standardMinPages = Math.max(1, Math.min(shortMaxPages, Math.floor(p35)));
  const standardMaxPages = Math.max(shortMaxPages + 1, Math.round((p85 + wordStdMax) / 2));
  const deepMinPages = Math.max(2, Math.round((p70 + wordDeepMin) / 2));

  return {
    shortMaxPages,
    standardMinPages,
    standardMaxPages,
    deepMinPages,
  };
}

export function matchesBookLengthPreference(
  pageCount: number,
  pref: LengthPreference,
  book?: Pick<TextbookMeta, 'topics' | 'structuralProfile'> | null
): boolean {
  if (pref === 'any') return true;
  const t = computeBookLengthThresholds(book);
  if (pref === 'short') return pageCount <= t.shortMaxPages;
  if (pref === 'standard') return pageCount >= t.standardMinPages && pageCount <= t.standardMaxPages;
  return pageCount >= t.deepMinPages;
}

export function matchesBookRelativeLength(
  topicOrPageCount: Pick<TopicSection, 'pageCount'> | number,
  book: Pick<TextbookMeta, 'topics' | 'structuralProfile'> | null | undefined,
  pref: LengthPreference
): boolean {
  const pageCount =
    typeof topicOrPageCount === 'number'
      ? topicOrPageCount
      : Math.max(1, topicOrPageCount.pageCount);
  return matchesBookLengthPreference(pageCount, pref, book);
}

export function normalizeBoilerplateHeading(rawTitle: string): string {
  const sanitized = sanitizeOutlineTitle(rawTitle);
  if (!sanitized) return '';
  // Strip leading numeric labels ("004 - Preface", "005 - Contributors") and appendix prefixes ("Appendix M: Abbreviations")
  const withoutAppendix = sanitized.replace(/^appendix\s+[a-z0-9]+\s*:\s*/i, '');
  const withoutLeadingNum = withoutAppendix.replace(/^\d+(?:\.\d+)*\s*[-–:.]\s*/, '');
  return withoutLeadingNum.trim() || sanitized;
}

/**
 * Archetype-aware structural boilerplate / divider detector.
 * Catches A–Z letter dividers in drug monographs, per-chapter References tails,
 * Review Answer keys, and empty Part wrappers.
 */
export function classifyArchetypeDividerTitle(
  rawTitle: string,
  archetype?: BookArchetype | null
): QuarantineReason | null {
  const sanitized = sanitizeOutlineTitle(rawTitle);
  if (!sanitized) return 'front_matter_title';
  const title = normalizeBoilerplateHeading(sanitized);

  // Single-letter or range A–Z alphabetical dividers (including "A–Z: G", "Drugs: G")
  if (
    /^(?:drugs?\s*:\s*)?[A-Z](?:\s*[–-]\s*[A-Z])?$/.test(sanitized) ||
    /^[A-Z]\s*[–-]\s*[A-Z]\s*:\s*[A-Z](?:\s*[–-]\s*[A-Z])?$/.test(sanitized)
  ) {
    return 'divider_or_wrapper';
  }
  if (/^(?:section|part)\s+[A-Z]$/i.test(sanitized)) {
    return 'divider_or_wrapper';
  }

  // Per-chapter references, bibliographies, suggested/further readings, and bare "Resources"
  if (
    /^(?:chapter\s+\d+\s*[.:–-]?\s*)?(?:key\s+|selected\s+|general\s+)?references?(?:\s+and\s+(?:further|suggested)\s+readings?)?$/i.test(
      title
    ) ||
    /^(?:suggested|further|additional|recommended)\s+readings?$/i.test(title) ||
    /^bibliography$/i.test(title) ||
    /^resources$/i.test(title)
  ) {
    return 'back_matter_references';
  }

  // Indexes of drugs/tables/figures/boxes/derivation/medical uses
  if (
    /^index\s+of\b/i.test(title) ||
    /^(?:drug|subject|author|general)\s+index$/i.test(title)
  ) {
    return 'back_matter_index';
  }

  // Front-matter credits, contributors, founding editors, acknowledg(e)ments, bare title, and "* Contents"
  if (/\bcontents$/i.test(title)) {
    return 'front_matter_toc';
  }
  if (
    /^(?:title|preface|foreword|dedication|copyright|imprint|(?:common\s+)?abbreviations)$/i.test(
      title
    ) ||
    /^(?:list\s+of\s+)?(?:contributors?|contributing\s+authors?)\b/i.test(title) ||
    /^founding\s+editors?\b/i.test(title) ||
    /^acknowledg(?:e)?ments?\b/i.test(title)
  ) {
    return 'front_matter_title';
  }

  // Answer keys (separate from active case Q&A chapters)
  if (/^(?:answers?\s+(?:to\s+)?(?:review|self[- ]assessment|study|chapter)\s+questions?|self[- ]assessment\s+answers?)$/i.test(title)) {
    return 'back_matter_title';
  }

  // Quick-reference tab pages in crisis manuals
  if (archetype === 'crisis_manual' && /^(?:quick\s+index|emergency\s+index|contents\s+at\s+a\s+glance|how\s+to\s+use)$/i.test(title)) {
    return 'front_matter_toc';
  }

  return null;
}

export function isCaseQaQuestionTitle(rawTitle: string): boolean {
  const title = sanitizeOutlineTitle(rawTitle);
  if (!title) return false;
  return (
    /^[A-Z]\.\d+(?:\.\d+)?[.)]?\s+/.test(title) ||
    /^Q\.?\s*\d+[.)]?\s+/i.test(title) ||
    title.endsWith('?')
  );
}

export interface InMemoryReoptimizeResult {
  book: TextbookMeta;
  quarantinedCount: number;
  mergedCount: number;
  activeTopicsCount: number;
}

/**
 * Tier-1 Always-Safe In-Memory Topic Re-Optimizer.
 * Operates strictly on saved `TextbookMeta.topics` without requiring the raw PDF file:
 *  1. Re-runs archetype-aware boilerplate & A–Z divider quarantine (respecting `user_excluded`).
 *  2. For atomic archetypes (drug_monograph, procedure_manual, crisis_manual, error_pearls),
 *     merges over-split sub-entries sharing the same `contextBreadcrumb` / `chapterTitle`
 *     when the combined span fits within `policy.atomicMergeMaxPages`.
 *  3. Recalculates `coreStartPage`, `coreEndPage`, and `structuralProfile.medianTopicPages`,
 *     clears stale cached passages so they re-hydrate under the new archetype, and preserves
 *     100% of reading progress, confidence, readCount, and rotationTags.
 */
export function reoptimizeBookTopicsInMemory(
  book: TextbookMeta,
  targetArchetype: BookArchetype,
  options?: {
    source?: 'auto' | 'manual';
    nowMs?: number;
  }
): InMemoryReoptimizeResult {
  const nowMs = options?.nowMs ?? Date.now();
  const policy = getArchetypePolicy(targetArchetype);
  let quarantinedCount = 0;
  let mergedCount = 0;

  // Step 1: Sanitize outline titles & re-evaluate structural dividers/boilerplate while respecting manual user exclusions
  const step1Topics: TopicSection[] = book.topics.map((topic) => {
    const cleanTitle = sanitizeOutlineTitle(topic.title) || topic.title;
    const cleanChapter = topic.chapterTitle ? sanitizeOutlineTitle(topic.chapterTitle) : undefined;
    const cleanBreadcrumb = topic.contextBreadcrumb
      ? topic.contextBreadcrumb.map((b) => sanitizeOutlineTitle(b)).filter(Boolean)
      : undefined;

    const sanitizedTopic: TopicSection = {
      ...topic,
      title: cleanTitle,
      ...(cleanChapter ? { chapterTitle: cleanChapter } : {}),
      ...(cleanBreadcrumb && cleanBreadcrumb.length > 0
        ? { contextBreadcrumb: cleanBreadcrumb }
        : {}),
      passages: undefined,
    };

    if (sanitizedTopic.quarantineReason === 'user_excluded') {
      return sanitizedTopic;
    }
    const dividerReason = classifyArchetypeDividerTitle(sanitizedTopic.title, targetArchetype);
    if (dividerReason) {
      if (!sanitizedTopic.excluded) quarantinedCount += 1;
      return {
        ...sanitizedTopic,
        excluded: true,
        quarantineReason: dividerReason,
      };
    }
    // If previously quarantined purely as divider_or_wrapper but no longer matches under new archetype, restore
    if (sanitizedTopic.excluded && sanitizedTopic.quarantineReason === 'divider_or_wrapper') {
      return {
        ...sanitizedTopic,
        excluded: false,
        quarantineReason: undefined,
      };
    }
    return sanitizedTopic;
  });

  // Step 1b: For case_qa, carry flat sibling Case/Chapter headers into subsequent question items
  const contextEnrichedTopics: TopicSection[] =
    targetArchetype === 'case_qa'
      ? (() => {
          let activeCaseHeader: string | undefined;
          let activeDepth: number | undefined;
          let activeParentKey: string | undefined;
          return step1Topics.map((t) => {
            if (t.excluded) return t;
            const parentKey = (t.contextBreadcrumb ?? []).join('||');
            if (t.depth !== activeDepth || parentKey !== activeParentKey) {
              activeCaseHeader = undefined;
              activeDepth = t.depth;
              activeParentKey = parentKey;
            }
            if (isCaseQaQuestionTitle(t.title)) {
              if (activeCaseHeader) {
                const baseCrumb = t.contextBreadcrumb ?? [];
                const alreadyHas = baseCrumb.some(
                  (b) => b.toLowerCase() === activeCaseHeader!.toLowerCase()
                );
                const nextCrumb = alreadyHas ? baseCrumb : [...baseCrumb, activeCaseHeader];
                return {
                  ...t,
                  chapterTitle: activeCaseHeader,
                  contextBreadcrumb: nextCrumb,
                };
              }
              return t;
            }
            if (!/^(?:part|section|unit|volume)\b/i.test(t.title)) {
              activeCaseHeader = t.title;
            }
            return t;
          });
        })()
      : step1Topics;

  // Step 2: For atomic archetypes, merge contiguous active sibling sub-entries that share a parent topic
  let finalTopics: TopicSection[] = contextEnrichedTopics;
  if (policy.preserveAtomicUnits && policy.atomicMergeMaxPages > 0) {
    const merged: TopicSection[] = [];
    let i = 0;
    while (i < contextEnrichedTopics.length) {
      const cur = contextEnrichedTopics[i];
      const parentKey =
        !cur.excluded && cur.depth > 0
          ? (cur.contextBreadcrumb && cur.contextBreadcrumb.length > 0
              ? cur.contextBreadcrumb[cur.contextBreadcrumb.length - 1]
              : cur.chapterTitle)?.trim()
          : undefined;

      // Never merge top-level "Part / Section / Unit" wrappers
      const isGenericPart =
        !parentKey || /^(?:part|section|unit|volume|module)\b/i.test(parentKey);

      if (!parentKey || isGenericPart) {
        merged.push(cur);
        i += 1;
        continue;
      }

      // Gather consecutive active siblings with identical parentKey
      const group: TopicSection[] = [cur];
      let j = i + 1;
      while (j < contextEnrichedTopics.length) {
        const nxt = contextEnrichedTopics[j];
        const nxtParent =
          !nxt.excluded && nxt.depth > 0
            ? (nxt.contextBreadcrumb && nxt.contextBreadcrumb.length > 0
                ? nxt.contextBreadcrumb[nxt.contextBreadcrumb.length - 1]
                : nxt.chapterTitle)?.trim()
            : undefined;
        if (nxtParent && nxtParent.toLowerCase() === parentKey.toLowerCase()) {
          group.push(nxt);
          j += 1;
        } else {
          break;
        }
      }

      const startPage = Math.min(...group.map((g) => g.startPage));
      const endPage = Math.max(...group.map((g) => g.endPage));
      const span = Math.max(1, endPage - startPage + 1);

      if (group.length >= 2 && span <= policy.atomicMergeMaxPages) {
        mergedCount += group.length - 1;
        const anyCompleted = group.some((g) => g.status === 'completed');
        const readCount = group.reduce((acc, g) => Math.max(acc, g.readCount), 0);
        const lastReadAt = group.reduce<number | undefined>(
          (acc, g) => (g.lastReadAt && (!acc || g.lastReadAt > acc) ? g.lastReadAt : acc),
          undefined
        );
        const nextDueAt = group.reduce<number | undefined>(
          (acc, g) => (g.nextDueAt && (!acc || g.nextDueAt < acc) ? g.nextDueAt : acc),
          undefined
        );
        const confidence =
          group.find((g) => g.confidence === 'shaky')?.confidence ??
          group.find((g) => g.confidence === 'solid')?.confidence ??
          group.find((g) => g.confidence === 'mastered')?.confidence;
        const tags = Array.from(new Set(group.flatMap((g) => g.rotationTags ?? [])));
        const trimmedBreadcrumb =
          cur.contextBreadcrumb && cur.contextBreadcrumb.length > 1
            ? cur.contextBreadcrumb.slice(0, -1)
            : undefined;

        merged.push({
          ...cur,
          title: parentKey,
          chapterTitle: trimmedBreadcrumb?.[trimmedBreadcrumb.length - 1],
          contextBreadcrumb: trimmedBreadcrumb,
          startPage,
          endPage,
          pageCount: span,
          depth: Math.max(0, cur.depth - 1),
          status: anyCompleted ? 'completed' : 'unread',
          confidence,
          readCount,
          lastReadAt,
          nextDueAt,
          ...(tags.length > 0 ? { rotationTags: tags } : {}),
          passages: undefined,
          subSections: undefined,
        });
        i = j;
      } else {
        merged.push(...group);
        i = j;
      }
    }
    finalTopics = merged;
  }

  const active = finalTopics.filter((t) => !t.excluded);
  const coreStartPage = active.length > 0 ? Math.min(...active.map((t) => t.startPage)) : 1;
  const coreEndPage = active.length > 0 ? Math.max(...active.map((t) => t.endPage)) : book.totalPages;
  const medianTopicPages =
    active.length > 0 ? Math.round(computeMedian(active.map((t) => t.pageCount))) : undefined;

  const prevProfile = book.structuralProfile;
  const nextProfile: BookStructuralProfile = {
    archetype: targetArchetype,
    source: options?.source ?? prevProfile?.source ?? 'manual',
    confidence: options?.source === 'manual' ? 'high' : prevProfile?.confidence ?? 'medium',
    signals:
      options?.source === 'manual'
        ? [`Manually set to ${policy.label}`]
        : prevProfile?.signals && prevProfile.signals.length > 0
          ? prevProfile.signals
          : [policy.description],
    medianWordsPerPage: prevProfile?.medianWordsPerPage,
    medianTopicPages,
    detectedAt: nowMs,
  };

  return {
    book: {
      ...book,
      coreStartPage,
      coreEndPage,
      topics: finalTopics,
      structuralProfile: nextProfile,
    },
    quarantinedCount,
    mergedCount,
    activeTopicsCount: active.length,
  };
}

/**
 * Preserves 100% of existing reading progress (`status`, `confidence`, `readCount`,
 * `lastReadAt`, `nextDueAt`), `rotationTags`, and explicit `user_excluded` choices when
 * rebuilding a textbook's topic list from an outline or printed TOC.
 * Matches by sanitized normalized title first (surviving mojibake decoding), then falls back
 * to page-range overlap for remaining progressed topics.
 */
export function preserveTopicStudyProgress(
  oldTopics: TopicSection[],
  freshTopics: TopicSection[]
): TopicSection[] {
  const normalizeKey = (s: string) =>
    sanitizeOutlineTitle(s)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();

  const existingByTitle = new Map<string, TopicSection>();
  for (const old of oldTopics) {
    const key = normalizeKey(old.title);
    if (!key) continue;
    const prev = existingByTitle.get(key);
    if (
      !prev ||
      (old.status === 'completed' && prev.status !== 'completed') ||
      old.readCount > prev.readCount
    ) {
      existingByTitle.set(key, old);
    }
  }

  const directlyMatchedOldIds = new Set<string>();
  const directMatches = freshTopics.map((fresh) => {
    const m = existingByTitle.get(normalizeKey(fresh.title));
    if (m) directlyMatchedOldIds.add(m.id);
    return m ?? null;
  });

  return freshTopics.map((fresh, idx) => {
    const directMatch = directMatches[idx];
    const overlapMatch =
      directMatch ??
      oldTopics.find(
        (old) =>
          !directlyMatchedOldIds.has(old.id) &&
          old.startPage <= fresh.endPage &&
          old.endPage >= fresh.startPage &&
          (old.status === 'completed' ||
            old.readCount > 0 ||
            Boolean(old.confidence) ||
            (old.rotationTags?.length ?? 0) > 0)
      );

    if (!overlapMatch) return fresh;

    const userExcluded =
      overlapMatch.quarantineReason === 'user_excluded' && directMatch === overlapMatch;

    return {
      ...fresh,
      status: overlapMatch.status,
      confidence: overlapMatch.confidence,
      readCount: overlapMatch.readCount,
      lastReadAt: overlapMatch.lastReadAt,
      nextDueAt: overlapMatch.nextDueAt,
      ...(overlapMatch.rotationTags && overlapMatch.rotationTags.length > 0
        ? { rotationTags: overlapMatch.rotationTags }
        : {}),
      ...(userExcluded ? { excluded: true, quarantineReason: 'user_excluded' } : {}),
      passages: undefined,
      subSections: undefined,
    };
  });
}

export type ReoptimizeTier = 'pdf_outline' | 'printed_toc' | 'in_memory';

export interface ReoptimizeSingleBookResult {
  book: TextbookMeta;
  tier: ReoptimizeTier;
  activeTopicsCount: number;
  quarantinedCount: number;
  mergedCount: number;
}

export interface ReoptimizeLibrarySummary {
  totalBooks: number;
  fullOutlineCount: number;
  printedTocCount: number;
  inMemoryCount: number;
  totalQuarantinedBoilerplate: number;
  totalNewlyQuarantined: number;
  totalMerged: number;
  updatedBooks: TextbookMeta[];
  summaryText: string;
}

/**
 * Pure library-wide two-tier topic re-optimization orchestrator.
 * Iterates through every textbook using the supplied single-book runner (Tier-2 PDF outline
 * or printed TOC when PDF is accessible, Tier-1 in-memory fallback otherwise), tallies counts,
 * and builds an inline human-readable completion summary.
 */
export async function reoptimizeLibraryBooks(
  books: TextbookMeta[],
  reoptimizeSingleBook: (
    book: TextbookMeta,
    targetArchetype: BookArchetype
  ) => Promise<ReoptimizeSingleBookResult>,
  onProgress?: (done: number, total: number, currentTitle: string) => void
): Promise<ReoptimizeLibrarySummary> {
  let fullOutlineCount = 0;
  let printedTocCount = 0;
  let inMemoryCount = 0;
  let totalQuarantinedBoilerplate = 0;
  let totalNewlyQuarantined = 0;
  let totalMerged = 0;
  const updatedBooks: TextbookMeta[] = [];

  for (let i = 0; i < books.length; i++) {
    const book = books[i];
    onProgress?.(i, books.length, book.title);
    const prevBoilerplate = book.topics.filter(
      (t) => t.excluded && t.quarantineReason !== 'user_excluded'
    ).length;

    const targetArchetype = resolveBookArchetype(book);
    const res = await reoptimizeSingleBook(book, targetArchetype);

    if (res.tier === 'pdf_outline') fullOutlineCount += 1;
    else if (res.tier === 'printed_toc') printedTocCount += 1;
    else inMemoryCount += 1;

    const nextBoilerplate = res.book.topics.filter(
      (t) => t.excluded && t.quarantineReason !== 'user_excluded'
    ).length;
    totalQuarantinedBoilerplate += nextBoilerplate;
    totalNewlyQuarantined += Math.max(0, nextBoilerplate - prevBoilerplate);
    totalMerged += res.mergedCount;
    updatedBooks.push(res.book);
  }

  onProgress?.(books.length, books.length, 'Complete');

  const tierParts: string[] = [];
  if (fullOutlineCount > 0) tierParts.push(`${fullOutlineCount} full outline`);
  if (printedTocCount > 0) tierParts.push(`${printedTocCount} printed TOC`);
  if (inMemoryCount > 0) tierParts.push(`${inMemoryCount} metadata-only`);
  const tierSegment = tierParts.length > 0 ? ` · ${tierParts.join(' + ')}` : '';
  const summaryText = `Re-optimized ${books.length} ${books.length === 1 ? 'book' : 'books'}${tierSegment} · ${totalQuarantinedBoilerplate} boilerplate ${totalQuarantinedBoilerplate === 1 ? 'topic' : 'topics'} quarantined`;

  return {
    totalBooks: books.length,
    fullOutlineCount,
    printedTocCount,
    inMemoryCount,
    totalQuarantinedBoilerplate,
    totalNewlyQuarantined,
    totalMerged,
    updatedBooks,
    summaryText,
  };
}

