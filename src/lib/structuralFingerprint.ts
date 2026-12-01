/**
 * Vade v4.3 — Lightweight Offline Structural Fingerprint Exporter.
 *
 * Generates a compact, privacy-safe diagnostic JSON and clipboard summary of a user's
 * textbook library directly from saved `TextbookMeta` and Vade's canonical `Clean v2`
 * IndexedDB `page_text_index` store (Web & Android).
 *
 * - Samples 6 stratified pages per book with 900–1,000 char structural snippets
 *   (~80–160 KB total JSON for 14 books — zero full-PDF uploads).
 * - Reports exact missing/failed page telemetry (e.g., pinpointing page 891 of 890/891).
 */

import type {
  BookStructuralProfile,
  QuarantineReason,
  TextbookMeta,
  TopicSection,
} from '../types/vade';
import {
  BOOK_ARCHETYPE_CATALOG,
  BULLET_OR_CHECKLIST_LINE_RX,
  classifyBookArchetype,
  COLON_FREE_MONOGRAPH_LEADIN_RX,
  COLON_FREE_PROCEDURE_LEADIN_RX,
  computePageLayoutTelemetry,
  stripLineControlChars,
  type PageLayoutTelemetry,
} from './bookArchetypeEngine';
import {
  detectReferenceOrIndexPage,
  type IndexedPageTextEntry,
} from './searchIndexEngine';

export const STRUCTURAL_FINGERPRINT_SCHEMA_VERSION = 1 as const;
export const FINGERPRINT_SNIPPET_MAX_CHARS = 960;
export const MAX_REPRESENTATIVE_TOPICS = 35;
export const MAX_MISSING_PAGE_SAMPLES = 20;

export interface BookPageIndexScanSummary {
  indexedPages: number;
  v2Pages: number;
  legacyPages: number;
  missingOrFailedPagesCount: number;
  missingPageSamples: number[];
  lowTextPagesCount: number;
  referencePagesCount: number;
  medianWordsPerPage: number;
  /** Exact 1-based page numbers actually present in page_text_index (used to pick valid stratified samples). */
  sampledTargetPages: number[];
}

export interface FingerprintPageSample {
  pageNumber: number;
  wordCount: number;
  lineCount: number;
  bulletLineRatio: number;
  questionCount: number;
  colonHeaders: string[];
  isReferencePage: boolean;
  indexVersion: number;
  /** 900–1,000 char normalized structural snippet showing headings, bullets, and layout turns. */
  snippet: string;
}

export interface FingerprintTopicSample {
  title: string;
  chapterTitle?: string;
  breadcrumb?: string[];
  startPage: number;
  endPage: number;
  pageCount: number;
  depth: number;
  excluded: boolean;
  quarantineReason?: QuarantineReason;
}

export interface BookStructuralFingerprint {
  bookId: string;
  title: string;
  fileName: string;
  totalPages: number;
  fileSizeBytes: number;
  detectionMethod: TextbookMeta['detectionMethod'];
  coreStartPage: number;
  coreEndPage: number;
  structuralProfile: BookStructuralProfile;
  indexTelemetry: {
    indexedPages: number;
    v2Pages: number;
    legacyPages: number;
    coveragePercent: number;
    missingOrFailedPagesCount: number;
    missingPageSamples: number[];
    lowTextPagesCount: number;
    referencePagesCount: number;
    medianWordsPerPage: number;
  };
  topicStats: {
    totalTopics: number;
    activeTopics: number;
    excludedTopics: number;
    quarantineBreakdown: Record<string, number>;
    depthHistogram: Record<string, number>;
    spanPercentiles: {
      p10: number;
      p25: number;
      p50: number;
      p75: number;
      p90: number;
      max: number;
    };
  };
  layoutTelemetry: PageLayoutTelemetry;
  representativeTopics: FingerprintTopicSample[];
  pageSamples: FingerprintPageSample[];
}

export interface LibraryStructuralFingerprintPayload {
  app: 'vade';
  kind: 'structural_fingerprint';
  schemaVersion: typeof STRUCTURAL_FINGERPRINT_SCHEMA_VERSION;
  exportedAt: number;
  bookCount: number;
  totalLibraryPages: number;
  totalIndexedPages: number;
  books: BookStructuralFingerprint[];
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

/**
 * Selects 6 stratified page numbers across a textbook (front boundary, 20%, 40%, 60%, 80%, back boundary).
 * If an indexed page list is supplied, snaps each target to the nearest actually indexed page
 * so we never waste a sample slot on an unindexed page.
 */
export function selectStratifiedSamplePages(
  totalPages: number,
  coreStartPage: number,
  coreEndPage: number,
  indexedPageNumbers?: number[]
): number[] {
  const safeTotal = Math.max(1, totalPages);
  const start = Math.max(1, Math.min(safeTotal, coreStartPage || 1));
  const end = Math.max(start, Math.min(safeTotal, coreEndPage || safeTotal));
  const coreSpan = Math.max(1, end - start);

  const rawTargets = [
    Math.min(safeTotal, Math.max(1, start)),
    Math.min(safeTotal, Math.round(start + coreSpan * 0.2)),
    Math.min(safeTotal, Math.round(start + coreSpan * 0.4)),
    Math.min(safeTotal, Math.round(start + coreSpan * 0.6)),
    Math.min(safeTotal, Math.round(start + coreSpan * 0.8)),
    Math.min(safeTotal, Math.max(1, safeTotal - Math.max(1, Math.floor(safeTotal * 0.03)))),
  ];

  const sortedIndexed =
    indexedPageNumbers && indexedPageNumbers.length > 0
      ? [...indexedPageNumbers].sort((a, b) => a - b)
      : null;

  const snapToNearestIndexed = (target: number): number => {
    if (!sortedIndexed || sortedIndexed.length === 0) return target;
    let lo = 0;
    let hi = sortedIndexed.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sortedIndexed[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    const candA = sortedIndexed[lo];
    const candB = lo > 0 ? sortedIndexed[lo - 1] : candA;
    return Math.abs(candB - target) <= Math.abs(candA - target) ? candB : candA;
  };

  const chosen: number[] = [];
  for (const t of rawTargets) {
    const snapped = snapToNearestIndexed(t);
    if (!chosen.includes(snapped)) {
      chosen.push(snapped);
    }
  }

  // If snapping deduplicated targets on a tiny book, fill from available indexed pages
  if (sortedIndexed && chosen.length < Math.min(6, sortedIndexed.length)) {
    const step = Math.max(1, Math.floor(sortedIndexed.length / 6));
    for (let i = 0; i < sortedIndexed.length && chosen.length < 6; i += step) {
      if (!chosen.includes(sortedIndexed[i])) {
        chosen.push(sortedIndexed[i]);
      }
    }
  }

  return chosen.sort((a, b) => a - b).slice(0, 6);
}

/**
 * Formats a clean 900–1,000 character structural snippet preserving line breaks
 * so bullet nesting, monograph subfields, and Case→Discussion turns remain visible.
 */
export function buildStructuralPageSnippet(
  rawText: string,
  maxChars = FINGERPRINT_SNIPPET_MAX_CHARS
): string {
  const normalizedLines = rawText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0);
  const joined = normalizedLines.join('\n');
  if (joined.length <= maxChars) return joined;
  const slice = joined.slice(0, maxChars - 1);
  const lastBreak = Math.max(slice.lastIndexOf('\n'), slice.lastIndexOf(' '));
  return `${(lastBreak > maxChars * 0.7 ? slice.slice(0, lastBreak) : slice).trimEnd()}…`;
}

function summarizePageSample(entry: IndexedPageTextEntry): FingerprintPageSample {
  const raw = entry.text || '';
  const isRef = Boolean(entry.isReferencePage) || detectReferenceOrIndexPage(raw);
  const lines = raw
    .split(/\r?\n/)
    .map((l) => stripLineControlChars(l).trim())
    .filter((l) => l.length > 0);
  const wordCount = raw.split(/\s+/).filter(Boolean).length;
  const bulletLines = isRef ? 0 : lines.filter((l) => BULLET_OR_CHECKLIST_LINE_RX.test(l)).length;
  const questionCount = (raw.match(/\?/g) ?? []).length;

  const colonHeaders: string[] = [];
  for (const line of lines) {
    let headerLabel: string | null = null;
    const colonMatch = line.match(/^([A-Z][A-Za-z0-9/&\s-]{2,26}):\s+\S/);
    if (colonMatch) {
      headerLabel = colonMatch[1].trim();
    } else {
      const monoMatch = line.match(COLON_FREE_MONOGRAPH_LEADIN_RX);
      if (monoMatch?.[1]) {
        headerLabel = monoMatch[1].trim();
      } else {
        const procMatch = line.match(COLON_FREE_PROCEDURE_LEADIN_RX);
        if (procMatch?.[1]) {
          headerLabel = procMatch[1].trim();
        }
      }
    }
    if (headerLabel && !colonHeaders.includes(headerLabel)) {
      colonHeaders.push(headerLabel);
      if (colonHeaders.length >= 8) break;
    }
  }

  return {
    pageNumber: entry.pageNumber,
    wordCount,
    lineCount: lines.length,
    bulletLineRatio: !isRef && lines.length > 0 ? Number((bulletLines / lines.length).toFixed(3)) : 0,
    questionCount,
    colonHeaders,
    isReferencePage: isRef,
    indexVersion: entry.indexVersion ?? 1,
    snippet: buildStructuralPageSnippet(raw, FINGERPRINT_SNIPPET_MAX_CHARS),
  };
}

function selectRepresentativeTopics(topics: TopicSection[]): FingerprintTopicSample[] {
  if (topics.length === 0) return [];

  const toSample = (t: TopicSection): FingerprintTopicSample => ({
    title: t.title.slice(0, 120),
    ...(t.chapterTitle ? { chapterTitle: t.chapterTitle.slice(0, 90) } : {}),
    ...(t.contextBreadcrumb && t.contextBreadcrumb.length > 0
      ? { breadcrumb: t.contextBreadcrumb.slice(-3).map((b) => b.slice(0, 80)) }
      : {}),
    startPage: t.startPage,
    endPage: t.endPage,
    pageCount: t.pageCount,
    depth: t.depth,
    excluded: t.excluded,
    ...(t.quarantineReason ? { quarantineReason: t.quarantineReason } : {}),
  });

  if (topics.length <= MAX_REPRESENTATIVE_TOPICS) {
    return topics.map(toSample);
  }

  const pickedIndices = new Set<number>();
  // Opening 8 (captures front-matter + first clinical chapters)
  for (let i = 0; i < Math.min(8, topics.length); i++) pickedIndices.add(i);
  // Closing 6 (captures back-matter, references, indexes)
  for (let i = Math.max(0, topics.length - 6); i < topics.length; i++) pickedIndices.add(i);

  // Longest 5 & shortest 4 active topics (captures chunking outliers)
  const activeWithIdx = topics
    .map((t, idx) => ({ t, idx }))
    .filter((x) => !x.t.excluded);
  const byLongest = [...activeWithIdx].sort((a, b) => b.t.pageCount - a.t.pageCount);
  for (const item of byLongest.slice(0, 5)) pickedIndices.add(item.idx);
  const byShortest = [...activeWithIdx].sort((a, b) => a.t.pageCount - b.t.pageCount);
  for (const item of byShortest.slice(0, 4)) pickedIndices.add(item.idx);

  // Evenly fill remaining slots across middle of book
  const remaining = MAX_REPRESENTATIVE_TOPICS - pickedIndices.size;
  if (remaining > 0) {
    const step = Math.max(1, Math.floor(topics.length / (remaining + 1)));
    for (let i = step; i < topics.length && pickedIndices.size < MAX_REPRESENTATIVE_TOPICS; i += step) {
      pickedIndices.add(i);
    }
  }

  return Array.from(pickedIndices)
    .sort((a, b) => a - b)
    .slice(0, MAX_REPRESENTATIVE_TOPICS)
    .map((idx) => toSample(topics[idx]));
}

/**
 * Pure builder for a single textbook's structural fingerprint from metadata + index scan + stratified samples.
 */
export function buildBookStructuralFingerprint(
  book: TextbookMeta,
  scanSummary: BookPageIndexScanSummary,
  sampledEntries: IndexedPageTextEntry[],
  nowMs = Date.now()
): BookStructuralFingerprint {
  const layoutTelemetry = computePageLayoutTelemetry(
    sampledEntries.map((e) => ({ text: e.text, isReferencePage: e.isReferencePage }))
  );

  // Prefer scanned medianWordsPerPage (computed across all indexed pages) when available
  const effectiveTelemetry: PageLayoutTelemetry = {
    ...layoutTelemetry,
    medianWordsPerPage:
      scanSummary.medianWordsPerPage > 0
        ? scanSummary.medianWordsPerPage
        : layoutTelemetry.medianWordsPerPage,
  };

  const autoClassified = classifyBookArchetype({
    title: book.title,
    fileName: book.fileName,
    totalPages: book.totalPages,
    topics: book.topics,
    telemetry: effectiveTelemetry,
    nowMs,
  });

  const structuralProfile: BookStructuralProfile =
    book.structuralProfile?.source === 'manual'
      ? {
          ...book.structuralProfile,
          medianWordsPerPage:
            effectiveTelemetry.medianWordsPerPage || book.structuralProfile.medianWordsPerPage,
        }
      : {
          ...autoClassified,
          medianWordsPerPage:
            effectiveTelemetry.medianWordsPerPage || autoClassified.medianWordsPerPage,
        };

  const activeTopics = book.topics.filter((t) => !t.excluded);
  const excludedTopics = book.topics.filter((t) => t.excluded);
  const quarantineBreakdown: Record<string, number> = {};
  for (const t of excludedTopics) {
    const key = t.quarantineReason ?? 'excluded';
    quarantineBreakdown[key] = (quarantineBreakdown[key] ?? 0) + 1;
  }

  const depthHistogram: Record<string, number> = {};
  for (const t of book.topics) {
    const key = `d${t.depth}`;
    depthHistogram[key] = (depthHistogram[key] ?? 0) + 1;
  }

  const sortedSpans = activeTopics.map((t) => Math.max(1, t.pageCount)).sort((a, b) => a - b);
  const coveragePercent =
    book.totalPages > 0
      ? Math.min(100, Math.round((scanSummary.indexedPages / book.totalPages) * 100))
      : 0;

  return {
    bookId: book.id,
    title: book.title,
    fileName: book.fileName,
    totalPages: book.totalPages,
    fileSizeBytes: book.fileSizeBytes,
    detectionMethod: book.detectionMethod,
    coreStartPage: book.coreStartPage,
    coreEndPage: book.coreEndPage,
    structuralProfile,
    indexTelemetry: {
      indexedPages: scanSummary.indexedPages,
      v2Pages: scanSummary.v2Pages,
      legacyPages: scanSummary.legacyPages,
      coveragePercent,
      missingOrFailedPagesCount: scanSummary.missingOrFailedPagesCount,
      missingPageSamples: scanSummary.missingPageSamples.slice(0, MAX_MISSING_PAGE_SAMPLES),
      lowTextPagesCount: scanSummary.lowTextPagesCount,
      referencePagesCount: scanSummary.referencePagesCount,
      medianWordsPerPage: effectiveTelemetry.medianWordsPerPage,
    },
    topicStats: {
      totalTopics: book.topics.length,
      activeTopics: activeTopics.length,
      excludedTopics: excludedTopics.length,
      quarantineBreakdown,
      depthHistogram,
      spanPercentiles: {
        p10: percentile(sortedSpans, 0.1),
        p25: percentile(sortedSpans, 0.25),
        p50: percentile(sortedSpans, 0.5),
        p75: percentile(sortedSpans, 0.75),
        p90: percentile(sortedSpans, 0.9),
        max: sortedSpans.length > 0 ? sortedSpans[sortedSpans.length - 1] : 0,
      },
    },
    layoutTelemetry: effectiveTelemetry,
    representativeTopics: selectRepresentativeTopics(book.topics),
    pageSamples: sampledEntries
      .slice()
      .sort((a, b) => a.pageNumber - b.pageNumber)
      .map(summarizePageSample),
  };
}

/**
 * Orchestrates library-wide fingerprint generation across all textbooks with progress reporting.
 */
export async function buildLibraryStructuralFingerprint(
  books: TextbookMeta[],
  loadBookData: (book: TextbookMeta) => Promise<{
    scanSummary: BookPageIndexScanSummary;
    sampledEntries: IndexedPageTextEntry[];
  }>,
  onProgress?: (done: number, total: number, currentTitle: string) => void,
  nowMs = Date.now()
): Promise<LibraryStructuralFingerprintPayload> {
  const results: BookStructuralFingerprint[] = [];
  let totalLibraryPages = 0;
  let totalIndexedPages = 0;

  for (let i = 0; i < books.length; i++) {
    const book = books[i];
    onProgress?.(i, books.length, book.title);
    const { scanSummary, sampledEntries } = await loadBookData(book);
    const fp = buildBookStructuralFingerprint(book, scanSummary, sampledEntries, nowMs);
    results.push(fp);
    totalLibraryPages += book.totalPages;
    totalIndexedPages += scanSummary.indexedPages;
  }
  onProgress?.(books.length, books.length, 'Complete');

  return {
    app: 'vade',
    kind: 'structural_fingerprint',
    schemaVersion: STRUCTURAL_FINGERPRINT_SCHEMA_VERSION,
    exportedAt: nowMs,
    bookCount: results.length,
    totalLibraryPages,
    totalIndexedPages,
    books: results,
  };
}

/**
 * Formats a concise, paste-ready Markdown summary (~6–14 KB for 14 books)
 * suitable for copying directly to clipboard and sharing in chat.
 */
export function formatCompactFingerprintSummary(
  payload: LibraryStructuralFingerprintPayload
): string {
  const lines: string[] = [
    `# Vade Library Structural Fingerprint (${payload.bookCount} books · ${payload.totalIndexedPages.toLocaleString()}/${payload.totalLibraryPages.toLocaleString()} pp indexed)`,
    '',
  ];

  for (const b of payload.books) {
    const archLabel = BOOK_ARCHETYPE_CATALOG[b.structuralProfile.archetype]?.label ?? b.structuralProfile.archetype;
    const sp = b.topicStats.spanPercentiles;
    const missingNote =
      b.indexTelemetry.missingOrFailedPagesCount > 0
        ? ` | missing ${b.indexTelemetry.missingOrFailedPagesCount} pp (${b.indexTelemetry.missingPageSamples.slice(0, 8).join(', ')})`
        : '';
    lines.push(`## ${b.title} (${b.totalPages} pp · ${b.detectionMethod})`);
    const signalsText = Array.isArray(b.structuralProfile.signals)
      ? b.structuralProfile.signals.join(' · ')
      : String(b.structuralProfile.signals ?? '');
    lines.push(
      `- Archetype: ${archLabel} (${b.structuralProfile.source}/${b.structuralProfile.confidence}) — ${signalsText}`
    );
    lines.push(
      `- Index: ${b.indexTelemetry.indexedPages}/${b.totalPages} pp (${b.indexTelemetry.coveragePercent}% · v2:${b.indexTelemetry.v2Pages} · legacy:${b.indexTelemetry.legacyPages} · ~${b.indexTelemetry.medianWordsPerPage} wpp${missingNote})`
    );
    lines.push(
      `- Topics: ${b.topicStats.activeTopics} active / ${b.topicStats.excludedTopics} excluded | spans p25:${sp.p25} p50:${sp.p50} p75:${sp.p75} p90:${sp.p90} max:${sp.max}`
    );
    lines.push(
      `- Layout: bullets ${Math.round(b.layoutTelemetry.bulletLineRatio * 100)}% · Q/p ${b.layoutTelemetry.questionMarksPerPage} · colons ${Math.round(b.layoutTelemetry.colonFieldRatio * 100)}% · periop:${b.layoutTelemetry.perioperativePhaseHits} · monograph:${b.layoutTelemetry.monographFieldHits} · crisis:${b.layoutTelemetry.crisisImperativeHits}`
    );

    const sampleTitles = b.representativeTopics
      .filter((t) => !t.excluded)
      .slice(0, 6)
      .map((t) => `${t.title} (${t.startPage}–${t.endPage})`);
    if (sampleTitles.length > 0) {
      lines.push(`- Sample topics: ${sampleTitles.join(' | ')}`);
    }
    lines.push('');
  }

  return lines.join('\n').trim();
}
