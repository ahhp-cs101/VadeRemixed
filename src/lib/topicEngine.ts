import type {
  ConfidenceLevel,
  DetectionMethod,
  HeadingCandidate,
  LengthPreference,
  PageTextSample,
  QuarantineReason,
  RawOutlineNode,
  ReviewRating,
  StudyCard,
  TextbookMeta,
  TopicSection,
} from '../types/vade';

/**
 * Cleans outline/bookmark titles by stripping ASCII control characters and decoding
 * byte-swapped UTF-16LE CJK-range mojibake sequences occasionally emitted by publisher PDFs.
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
      buf += isSwappedAsciiUnit(code) ? String.fromCharCode(code >> 8) : raw[i];
    }
    decoded = buf;
  }

  return decoded
    .replace(/\u0000/g, '')
    .replace(/[\u0001-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeBoilerplateHeading(sanitized: string): string {
  return sanitized
    .replace(/^(?:appendix\s+[a-z0-9]+|chapter\s+\d+|section\s+[ivxlcdm\d]+|\d{1,4})\s*[:.–-]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const FRONT_MATTER_TITLE_PATTERNS: RegExp[] = [
  /^cover$/i,
  /half[\s-]?title/i,
  /^title(?:\s*page)?$/i,
  /copyright/i,
  /imprint/i,
  /dedication/i,
  /^(?:list\s+of\s+)?(?:contributors?|contributing\s+authors?)\b/i,
  /^founding\s+editors?\b/i,
  /editorial\s+(board|advisors?|committee)/i,
  /^preface/i,
  /^foreword/i,
  /^acknowledg(?:e)?ments?/i,
  /how\s+to\s+use\s+this/i,
  /about\s+the\s+(author|editor)/i,
  /\bcontents$/i,
  /^(table\s+of\s+)?contents?$/i,
  /^brief\s+contents?$/i,
  /^detailed\s+contents?$/i,
  /^list\s+of\s+(figures|tables|videos|boxes|abbreviations|contributors)/i,
  /^(common\s+)?abbreviations$/i,
  /expert\s*consult|ebook|inkling|access\s*code|bonus\s+content/i,
  /^blank\s*page$/i,
];

const BACK_MATTER_TITLE_PATTERNS: RegExp[] = [
  /^(selected\s+|key\s+)?references?$/i,
  /^bibliography$/i,
  /^(suggested|further|additional|recommended)\s+readings?$/i,
  /^resources$/i,
  /^(subject\s+|author\s+|drug\s+|general\s+)?index$/i,
  /^index\s+of\b/i,
  /^glossary$/i,
  /^colophon$/i,
  /^answers?\s+to\s+(review|self[- ]assessment|study)/i,
  /^credits?$/i,
  /^(online|web|digital)\s+resources?$/i,
  /^video\s+(contents?|library|list)$/i,
];

const DIVIDER_TITLE_PATTERNS: RegExp[] = [
  /^[A-Z]$/, // Single A-Z alphabetical divider (e.g. Drugs in Anaesthesia)
  /^[A-Z]\s*[–-]\s*[A-Z]$/, // Letter range divider ("A–C")
  /^[A-Z]\s*[–-]\s*[A-Z]\s*:\s*[A-Z](?:\s*[–-]\s*[A-Z])?$/, // "A–Z: G"
  /^drugs?\s*:\s*[A-Z](?:\s*[–-]\s*[A-Z])?$/i,
  /^section\s+[ivxlcdm\d]+$/i, // Bare unlabeled "Section I"
  /^part\s+[ivxlcdm\d]+$/i, // Bare unlabeled "Part 1"
  /^volume\s+[ivxlcdm\d]+$/i,
  /^tabs?\s+index$/i,
];

function isAlphaLetterDividerTitle(cleanTitle: string): boolean {
  return (
    /^[A-Z]$/.test(cleanTitle) ||
    /^[A-Z]\s*[–-]\s*[A-Z]$/.test(cleanTitle) ||
    /^[A-Z]\s*[–-]\s*[A-Z]\s*:\s*[A-Z](?:\s*[–-]\s*[A-Z])?$/.test(cleanTitle) ||
    /^drugs?\s*:\s*[A-Z](?:\s*[–-]\s*[A-Z])?$/i.test(cleanTitle)
  );
}

/**
 * Classifies an outline/bookmark title to deterministically exclude front-matter,
 * back-matter (including per-chapter References/Resources tails), and empty A-Z/part dividers.
 * Strips leading numeric labels ("004 - Preface") and appendix prefixes ("Appendix M: Abbreviations")
 * before matching universal patterns.
 */
export function classifyBoilerplateTitle(rawTitle: string): QuarantineReason | null {
  const sanitized = sanitizeOutlineTitle(rawTitle);
  if (!sanitized) return 'front_matter_title';
  const title = normalizeBoilerplateHeading(sanitized);

  if (
    /^(table\s+of\s+)?contents?$/i.test(title) ||
    /^(brief|detailed)\s+contents?$/i.test(title) ||
    /\bcontents$/i.test(title)
  ) {
    return 'front_matter_toc';
  }
  if (
    /^(selected\s+|key\s+)?references?$/i.test(title) ||
    /^bibliography$/i.test(title) ||
    /^(suggested|further|additional|recommended)\s+readings?$/i.test(title) ||
    /^resources$/i.test(title)
  ) {
    return 'back_matter_references';
  }
  if (
    /^(subject\s+|author\s+|drug\s+|general\s+)?index$/i.test(title) ||
    /^index\s+of\b/i.test(title)
  ) {
    return 'back_matter_index';
  }

  for (const rx of FRONT_MATTER_TITLE_PATTERNS) {
    if (rx.test(title)) return 'front_matter_title';
  }
  for (const rx of BACK_MATTER_TITLE_PATTERNS) {
    if (rx.test(title)) return 'back_matter_title';
  }
  for (const rx of DIVIDER_TITLE_PATTERNS) {
    if (rx.test(sanitized) || rx.test(title)) return 'divider_or_wrapper';
  }

  return null;
}

/**
 * Returns true if a sparse (<18 word) single-page text sample looks like an
 * all-caps or Section/Part splash divider (e.g. "SECTION I\nVENTILATION AND AIRWAY").
 */
export function isSectionSplashPageSample(sample: PageTextSample): boolean {
  const text = sample.text.trim();
  if (!text) return false;
  const wordCount =
    sample.wordCount > 0 ? sample.wordCount : text.split(/\s+/).filter(Boolean).length;
  if (wordCount <= 0 || wordCount >= 18) return false;

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0 || lines.length > 6) return false;

  if (/^(?:section|part|unit|module|volume)\s+[ivxlcdm\d]+\b/i.test(lines[0])) {
    return true;
  }

  const letters = text.match(/[A-Za-z]/g) ?? [];
  if (letters.length < 4) return false;
  const upperLetters = letters.filter((ch) => ch >= 'A' && ch <= 'Z').length;
  return upperLetters / letters.length >= 0.8 && !/[.!?]\s+[a-z]/.test(text);
}

/**
 * Content-layout classifier for catching unbookmarked or mislabeled Preface,
 * TOC, mid-book per-chapter Reference, Index, and section-splash divider pages
 * using structural text signatures.
 */
export function classifyPageLayout(
  sample: PageTextSample,
  totalPages: number
): QuarantineReason | null {
  const text = sample.text.trim();
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    return sample.pageNumber <= Math.max(3, Math.floor(totalPages * 0.08))
      ? 'front_matter_low_prose'
      : null;
  }

  const head = lines.slice(0, 5).join(' ');
  const isFrontZone = sample.pageNumber <= Math.max(8, Math.ceil(totalPages * 0.14));
  const isBackZone = sample.pageNumber >= Math.max(2, Math.floor(totalPages * 0.78));

  // 1. Explicit header match on the page itself
  if (
    isFrontZone &&
    /\b(table of contents|contents|preface|foreword|contributors|contributing authors|acknowledg(?:e)?ments)\b/i.test(
      head
    )
  ) {
    return /\bcontents\b/i.test(head) ? 'front_matter_toc' : 'front_matter_title';
  }
  if (
    isFrontZone &&
    /\b(isbn|all rights reserved|library of congress|published by|elsevier|wolters kluwer|mcgraw-hill|copyright\s*©?)\b/i.test(
      text
    )
  ) {
    return 'front_matter_title';
  }

  // 2. TOC signature: dotted leaders or many lines ending in page numbers in front zone
  if (isFrontZone && lines.length >= 4) {
    const tocLikeLines = lines.filter(
      (l) => /\.{3,}\s*\d+\s*$/.test(l) || /\s+\d{1,4}\s*$/.test(l)
    ).length;
    if (tocLikeLines / lines.length >= 0.45) {
      return 'front_matter_toc';
    }
  }

  // 3. Mid-book OR back-matter per-chapter References / Suggested Readings at ANY page position
  const refHeadingAny =
    /\b(references|bibliography|suggested readings?|further readings?)\b/i.test(head) ||
    lines.some((l) =>
      /^(?:selected\s+|key\s+)?(?:references|bibliography|suggested\s+readings?|further\s+readings?)\s*$/i.test(
        l
      )
    );
  const numberedJournalCitations = lines.filter((l) =>
    /^\d{1,3}\.\s+[A-Z].*(?:19|20)\d{2}\s*[;:]/.test(l)
  ).length;
  const citationLines = lines.filter(
    (l) =>
      /^\d{1,3}\.\s+[A-Z]/.test(l) ||
      /\bet\s+al\.?\b/i.test(l) ||
      /\b(19|20)\d{2}\s*[;:]\s*\d+/.test(l) ||
      /\bdoi:\s*10\./i.test(l)
  ).length;

  if (numberedJournalCitations >= 3) {
    return 'back_matter_references';
  }
  if (refHeadingAny && citationLines >= 2 && citationLines / lines.length >= 0.25) {
    return 'back_matter_references';
  }

  // 4. Back-matter Index signature: lines ending in comma-separated page numbers (e.g. "Propofol, 412, 415-418, 892t")
  if (isBackZone && lines.length >= 5) {
    const indexHeading = /\b(subject\s+)?index\b/i.test(head);
    const indexLikeLines = lines.filter(
      (l) =>
        /,\s*\d{1,4}(\s*[–-]\s*\d{1,4})?[tfb]?(\s*,\s*\d{1,4}(\s*[–-]\s*\d{1,4})?[tfb]?)*\s*$/.test(l) ||
        /\bsee\s+also\b/i.test(l)
    ).length;
    if (indexHeading || indexLikeLines / lines.length >= 0.35) {
      return 'back_matter_index';
    }
  }

  // 5. Back-matter broader References fallback
  if (isBackZone && lines.length >= 4) {
    if (refHeadingAny || citationLines / lines.length >= 0.4) {
      return 'back_matter_references';
    }
  }

  // 6. Sparse 1-page section splash divider (e.g. "SECTION I\nVENTILATION AND AIRWAY", < 18 words)
  if (isSectionSplashPageSample(sample)) {
    return 'divider_or_wrapper';
  }

  // 7. Very sparse front-matter cover/title page
  if (sample.pageNumber <= Math.max(3, Math.floor(totalPages * 0.06)) && sample.wordCount < 55) {
    return 'front_matter_low_prose';
  }

  return null;
}

interface FlattenedOutlineEntry {
  title: string;
  chapterTitle?: string;
  contextBreadcrumb?: string[];
  startPage: number;
  endPage: number;
  depth: number;
  quarantineReason?: QuarantineReason;
}

const MAX_COHERENT_CHAPTER_PAGES = 16;

function normalizePage(page: number, totalPages: number): number {
  return Math.max(1, Math.min(totalPages, Math.round(page)));
}

/**
 * Resolves a hierarchical PDF Outline tree into balanced, coherent study topics.
 * Drops boilerplate subtrees (Preface, TOC, per-chapter References, Index, A-Z dividers).
 */
export function buildTopicsFromOutline(
  bookId: string,
  outlineNodes: RawOutlineNode[],
  totalPages: number,
  pageSamples: Map<number, PageTextSample> = new Map()
): {
  topics: TopicSection[];
  coreStartPage: number;
  coreEndPage: number;
  detectionMethod: DetectionMethod;
} {
  const maxCoherentPages = MAX_COHERENT_CHAPTER_PAGES;
  const entries: FlattenedOutlineEntry[] = [];

  function walk(
    nodes: RawOutlineNode[],
    depth: number,
    parentEndPage: number,
    inheritedChapter?: string,
    inheritedQuarantine?: QuarantineReason,
    ancestorTrail: string[] = []
  ) {
    const valid = nodes
      .filter(
        (n) =>
          sanitizeOutlineTitle(n.title).length > 0 &&
          n.pageNumber >= 1 &&
          n.pageNumber <= totalPages
      )
      .sort((a, b) => a.pageNumber - b.pageNumber);

    for (let i = 0; i < valid.length; i++) {
      const node = valid[i];
      const nextSibling = valid[i + 1];
      const startPage = normalizePage(node.pageNumber, totalPages);
      const rawEnd = nextSibling
        ? Math.max(
            startPage,
            normalizePage(nextSibling.pageNumber, totalPages) -
              (nextSibling.pageNumber > node.pageNumber ? 1 : 0)
          )
        : parentEndPage;
      const endPage = Math.max(startPage, Math.min(parentEndPage, rawEnd));
      const span = endPage - startPage + 1;

      const cleanTitle = sanitizeOutlineTitle(node.title);
      const isAlphaLetterWrapper = isAlphaLetterDividerTitle(cleanTitle);

      if (isAlphaLetterWrapper && node.children.length > 0 && !inheritedQuarantine) {
        walk(
          node.children,
          depth + 1,
          endPage,
          inheritedChapter,
          undefined,
          ancestorTrail
        );
        continue;
      }

      const titleReason = inheritedQuarantine ?? classifyBoilerplateTitle(cleanTitle) ?? undefined;
      const isPartWrapper =
        (depth === 0 || isAlphaLetterWrapper) &&
        node.children.length > 0 &&
        (isAlphaLetterWrapper ||
          /^(part|section|unit|volume)\b/i.test(cleanTitle) ||
          span > maxCoherentPages);

      const effectiveChapter = inheritedChapter;
      const effectiveBreadcrumb = ancestorTrail;

      const shouldDescend =
        !titleReason &&
        node.children.length > 0 &&
        (isPartWrapper || span > maxCoherentPages);

      if (shouldDescend) {
        walk(
          node.children,
          depth + 1,
          endPage,
          isPartWrapper ? cleanTitle : effectiveChapter ?? cleanTitle,
          titleReason,
          [...effectiveBreadcrumb, cleanTitle]
        );
      } else {
        entries.push({
          title: cleanTitle,
          chapterTitle: effectiveChapter,
          contextBreadcrumb: effectiveBreadcrumb.length > 0 ? effectiveBreadcrumb : undefined,
          startPage,
          endPage,
          depth,
          quarantineReason: titleReason,
        });
      }
    }
  }

  walk(outlineNodes, 0, totalPages, undefined, undefined, []);

  // Post-pass: verify sampled page layouts and convert into TopicSections
  const topics: TopicSection[] = entries.map((entry, idx) => {
    const pageCount = Math.max(1, entry.endPage - entry.startPage + 1);
    let reason = entry.quarantineReason;
    if (!reason) {
      const sample = pageSamples.get(entry.startPage);
      if (sample) {
        reason = classifyPageLayout(sample, totalPages) ?? undefined;
        if (!reason && pageCount === 1 && isSectionSplashPageSample(sample)) {
          reason = 'divider_or_wrapper';
        }
      }
    }

    return {
      id: `${bookId}_t_${idx + 1}`,
      bookId,
      title: entry.title,
      chapterTitle: entry.chapterTitle,
      ...(entry.contextBreadcrumb && entry.contextBreadcrumb.length > 0
        ? { contextBreadcrumb: entry.contextBreadcrumb }
        : {}),
      startPage: entry.startPage,
      endPage: entry.endPage,
      pageCount,
      depth: entry.depth,
      excluded: Boolean(reason),
      quarantineReason: reason,
      status: 'unread',
      readCount: 0,
    };
  });

  const active = topics.filter((t) => !t.excluded);
  const coreStartPage = active.length > 0 ? Math.min(...active.map((t) => t.startPage)) : 1;
  const coreEndPage = active.length > 0 ? Math.max(...active.map((t) => t.endPage)) : totalPages;

  return {
    topics,
    coreStartPage,
    coreEndPage,
    detectionMethod: 'outline',
  };
}

/**
 * Fallback structure builder for PDFs without embedded bookmarks.
 * Uses typography-detected headings (font size >= 1.32x body size) plus
 * layout-based Front/Back matter quarantine.
 */
export function buildTopicsFromHeadings(
  bookId: string,
  candidates: HeadingCandidate[],
  totalPages: number,
  pageSamples: Map<number, PageTextSample> = new Map()
): {
  topics: TopicSection[];
  coreStartPage: number;
  coreEndPage: number;
  detectionMethod: DetectionMethod;
} {
  // Deduplicate by page, keeping strongest heading per page
  const byPage = new Map<number, HeadingCandidate>();
  for (const c of candidates) {
    if (c.pageNumber < 1 || c.pageNumber > totalPages) continue;
    const existing = byPage.get(c.pageNumber);
    if (!existing || c.fontSizeRatio > existing.fontSizeRatio) {
      byPage.set(c.pageNumber, c);
    }
  }

  const sorted = Array.from(byPage.values()).sort((a, b) => a.pageNumber - b.pageNumber);

  if (sorted.length === 0) {
    return buildScannedFallbackTopics(bookId, totalPages, pageSamples);
  }

  const topics: TopicSection[] = sorted.map((heading, idx) => {
    const startPage = heading.pageNumber;
    const nextPage = sorted[idx + 1]?.pageNumber;
    const endPage = nextPage ? Math.max(startPage, nextPage - 1) : totalPages;
    const cleanTitle = sanitizeOutlineTitle(heading.title);
    const titleReason = classifyBoilerplateTitle(cleanTitle);
    const sample = pageSamples.get(startPage);
    const layoutReason = sample ? classifyPageLayout(sample, totalPages) : null;
    const reason = titleReason ?? layoutReason ?? undefined;

    return {
      id: `${bookId}_h_${idx + 1}`,
      bookId,
      title: cleanTitle,
      startPage,
      endPage,
      pageCount: Math.max(1, endPage - startPage + 1),
      depth: 0,
      excluded: Boolean(reason),
      quarantineReason: reason,
      status: 'unread',
      readCount: 0,
    };
  });

  const active = topics.filter((t) => !t.excluded);
  const coreStartPage = active.length > 0 ? Math.min(...active.map((t) => t.startPage)) : 1;
  const coreEndPage = active.length > 0 ? Math.max(...active.map((t) => t.endPage)) : totalPages;

  return {
    topics,
    coreStartPage,
    coreEndPage,
    detectionMethod: 'typography',
  };
}

/**
 * Honest fallback for pure image-scanned PDFs that have neither bookmarks nor a text layer.
 * Quarantines conservative front/back margins and creates clean, labeled reading blocks
 * that the user can refine via the Core Page Range inspector.
 */
export function buildScannedFallbackTopics(
  bookId: string,
  totalPages: number,
  pageSamples: Map<number, PageTextSample> = new Map()
): {
  topics: TopicSection[];
  coreStartPage: number;
  coreEndPage: number;
  detectionMethod: DetectionMethod;
} {
  const frontEnd = totalPages >= 20 ? Math.min(12, Math.floor(totalPages * 0.05)) : 0;
  const backStart = totalPages >= 20 ? Math.max(frontEnd + 1, Math.ceil(totalPages * 0.92)) : totalPages + 1;
  const topics: TopicSection[] = [];
  let idx = 1;

  if (frontEnd >= 1) {
    topics.push({
      id: `${bookId}_s_${idx++}`,
      bookId,
      title: `Front Matter (pp. 1–${frontEnd})`,
      startPage: 1,
      endPage: frontEnd,
      pageCount: frontEnd,
      depth: 0,
      excluded: true,
      quarantineReason: 'front_matter_low_prose',
      status: 'unread',
      readCount: 0,
    });
  }

  const chunkSize = totalPages > 120 ? 10 : Math.max(3, Math.min(8, Math.ceil(totalPages / 6)));
  const coreStart = frontEnd + 1;
  const coreEnd = Math.min(totalPages, backStart - 1);

  for (let p = coreStart; p <= coreEnd; p += chunkSize) {
    const end = Math.min(coreEnd, p + chunkSize - 1);
    const sample = pageSamples.get(p);
    const layoutReason = sample ? classifyPageLayout(sample, totalPages) : undefined;
    topics.push({
      id: `${bookId}_s_${idx++}`,
      bookId,
      title: `Reading Section · Pages ${p}–${end}`,
      startPage: p,
      endPage: end,
      pageCount: end - p + 1,
      depth: 0,
      excluded: Boolean(layoutReason),
      quarantineReason: layoutReason ?? undefined,
      status: 'unread',
      readCount: 0,
    });
  }

  if (backStart <= totalPages) {
    topics.push({
      id: `${bookId}_s_${idx++}`,
      bookId,
      title: `Back Matter / Index (pp. ${backStart}–${totalPages})`,
      startPage: backStart,
      endPage: totalPages,
      pageCount: totalPages - backStart + 1,
      depth: 0,
      excluded: true,
      quarantineReason: 'back_matter_index',
      status: 'unread',
      readCount: 0,
    });
  }

  return {
    topics,
    coreStartPage: coreStart,
    coreEndPage: coreEnd,
    detectionMethod: 'scanned_fallback',
  };
}

/**
 * Applies a user-adjusted Core Page Range to a textbook, automatically excluding
 * any topic outside [coreStartPage, coreEndPage].
 */
export function applyCorePageRange(
  book: TextbookMeta,
  coreStartPage: number,
  coreEndPage: number
): TextbookMeta {
  const safeStart = Math.max(1, Math.min(book.totalPages, coreStartPage));
  const safeEnd = Math.max(safeStart, Math.min(book.totalPages, coreEndPage));

  const topics = book.topics.map((topic) => {
    if (topic.startPage < safeStart) {
      return { ...topic, excluded: true, quarantineReason: topic.quarantineReason ?? ('front_matter_title' as QuarantineReason) };
    }
    if (topic.startPage > safeEnd) {
      return { ...topic, excluded: true, quarantineReason: topic.quarantineReason ?? ('back_matter_index' as QuarantineReason) };
    }
    if (topic.quarantineReason === 'user_excluded') {
      return topic;
    }
    return { ...topic, excluded: false, quarantineReason: undefined };
  });

  return {
    ...book,
    coreStartPage: safeStart,
    coreEndPage: safeEnd,
    topics,
  };
}

export interface DiscoveryPick {
  book: TextbookMeta;
  topic: TopicSection;
  reasonLabel: string;
}


function mergeDetectedSections(
  book: TextbookMeta,
  detected: Array<{
    title: string;
    chapterTitle?: string;
    startPage: number;
    endPage: number;
    excluded?: boolean;
  }>,
  detectionMethod: DetectionMethod,
  idPrefix: string
): TextbookMeta {
  const valid = detected
    .map((sec) => {
      const startPage = normalizePage(sec.startPage, book.totalPages);
      const endPage = Math.max(startPage, normalizePage(sec.endPage, book.totalPages));
      const cleanTitle = sanitizeOutlineTitle(sec.title);
      const titleQuarantine = classifyBoilerplateTitle(cleanTitle);
      const excluded = Boolean(sec.excluded || titleQuarantine);
      return {
        title: cleanTitle,
        chapterTitle: sec.chapterTitle ? sanitizeOutlineTitle(sec.chapterTitle) || undefined : undefined,
        startPage,
        endPage,
        excluded,
        quarantineReason: excluded
          ? (titleQuarantine ?? (startPage <= Math.ceil(book.totalPages * 0.15) ? 'front_matter_title' : 'back_matter_title'))
          : undefined,
      };
    })
    .filter((s) => s.title.length >= 2)
    .sort((a, b) => a.startPage - b.startPage);

  if (valid.length === 0) return book;

  const topics: TopicSection[] = valid.map((sec, idx) => {
    const prior = book.topics.find(
      (old) =>
        old.startPage === sec.startPage ||
        old.title.toLowerCase() === sec.title.toLowerCase()
    );
    return {
      id: `${book.id}_${idPrefix}_${idx + 1}`,
      bookId: book.id,
      title: sec.title,
      chapterTitle: sec.chapterTitle,
      ...(sec.chapterTitle ? { contextBreadcrumb: [sec.chapterTitle] } : prior?.contextBreadcrumb ? { contextBreadcrumb: prior.contextBreadcrumb } : {}),
      startPage: sec.startPage,
      endPage: sec.endPage,
      pageCount: Math.max(1, sec.endPage - sec.startPage + 1),
      depth: 0,
      excluded: sec.excluded,
      quarantineReason: sec.quarantineReason,
      status: prior?.status ?? 'unread',
      confidence: prior?.confidence,
      lastReadAt: prior?.lastReadAt,
      nextDueAt: prior?.nextDueAt,
      readCount: prior?.readCount ?? 0,
      rotationTags: prior?.rotationTags,
      passages: prior?.passages,
      subSections: prior?.subSections,
      medicalContext: prior?.medicalContext,
      clinicalDensityScore: prior?.clinicalDensityScore,
      aiBrief: prior?.aiBrief,
      localExcerpt: prior?.localExcerpt,
    };
  });

  const active = topics.filter((t) => !t.excluded);
  const coreStartPage = active.length > 0 ? Math.min(...active.map((t) => t.startPage)) : 1;
  const coreEndPage = active.length > 0 ? Math.max(...active.map((t) => t.endPage)) : book.totalPages;

  return {
    ...book,
    detectionMethod,
    coreStartPage,
    coreEndPage,
    topics,
  };
}

/**
 * Merges offline Deep Scan discovered sections (printed TOC + typography headings)
 * into an existing textbook while preserving study progress, cached passages, and confidence.
 */
export function mergeDeepScannedTopics(
  book: TextbookMeta,
  detected: Array<{
    title: string;
    chapterTitle?: string;
    startPage: number;
    endPage: number;
    excluded?: boolean;
  }>
): TextbookMeta {
  return mergeDetectedSections(book, detected, 'deep_scan', 'ds');
}

/**
 * Backwards-compatible alias preserving prior topic merger behavior for existing tests/backups.
 */
export function mergeAiDetectedTopics(
  book: TextbookMeta,
  detected: Array<{
    title: string;
    chapterTitle?: string;
    startPage: number;
    endPage: number;
    excluded?: boolean;
  }>
): TextbookMeta {
  return mergeDetectedSections(book, detected, 'ai_detected', 'ai');
}

/**
 * Anti-paralysis clinical topic picker.
 * When `activeBookId` is provided, draws strictly from that single selected textbook.
 * When unscoped across multiple books, applies Two-Stage Stratified Book-Fair Sampling
 * so a 13,000-page reference with 1,200 topics never drowns out a 63-page crisis manual.
 * Uses per-book relative length calibration (Quick / Standard / Deep).
 * Never picks excluded/quarantined topics (Preface, TOC, References, Index, A-Z dividers).
 */
export function pickTodaysRead(
  books: TextbookMeta[],
  options: {
    lengthPreference: LengthPreference;
    activeBookId?: string | null;
    excludeTopicIds?: Set<string>;
    nowMs?: number;
    seed?: number;
  }
): DiscoveryPick | null {
  const nowMs = options.nowMs ?? Date.now();
  const excludeIds = options.excludeTopicIds ?? new Set<string>();

  const scopedBooks = options.activeBookId
    ? books.filter((b) => b.id === options.activeBookId)
    : books;

  interface ScoredCandidate {
    book: TextbookMeta;
    topic: TopicSection;
    weight: number;
    reasonLabel: string;
  }

  const allActive: { book: TextbookMeta; topic: TopicSection }[] = [];
  for (const book of scopedBooks) {
    for (const topic of book.topics) {
      if (!topic.excluded) {
        allActive.push({ book, topic });
      }
    }
  }

  if (allActive.length === 0) return null;

  const matchesLength = (topic: TopicSection, pref: LengthPreference): boolean => {
    if (pref === 'any') return true;
    if (pref === 'short') return topic.pageCount <= 4;
    if (pref === 'standard') return topic.pageCount >= 4 && topic.pageCount <= 12;
    return topic.pageCount >= 10;
  };

  let pool = allActive.filter(
    ({ topic }) => !excludeIds.has(topic.id) && matchesLength(topic, options.lengthPreference)
  );

  if (pool.length === 0) {
    pool = allActive.filter(({ topic }) => !excludeIds.has(topic.id));
  }
  if (pool.length === 0) {
    pool = allActive;
  }

  const scoreTopicInBook = (book: TextbookMeta, topic: TopicSection): ScoredCandidate => {
    let weight = 1.0;
    let reasonLabel = 'Unread clinical topic';

    const daysSinceBookOpened = book.lastOpenedAt
      ? (nowMs - book.lastOpenedAt) / (1000 * 60 * 60 * 24)
      : 30;

    if (topic.status === 'unread') {
      weight *= 1.8;
      if (!options.activeBookId && daysSinceBookOpened >= 14) {
        reasonLabel = 'Unexplored textbook pick';
      }
    } else if (topic.nextDueAt && topic.nextDueAt <= nowMs) {
      if (topic.confidence === 'shaky') {
        weight *= 2.6;
        reasonLabel = 'Due for revisit · shaky';
      } else if (topic.confidence === 'solid') {
        weight *= 1.2;
        reasonLabel = 'Scheduled revisit';
      } else {
        weight *= 0.35;
        reasonLabel = 'Long-term refresher';
      }
    } else {
      weight *= topic.confidence === 'mastered' ? 0.15 : 0.45;
      reasonLabel = 'Reinforcement read';
    }

    if (topic.pageCount >= 2 && topic.pageCount <= 12) {
      weight *= 1.25;
    }

    return { book, topic, weight, reasonLabel };
  };

  // Group pool by book so multi-book sampling can normalize fairly across huge vs short books
  const byBook = new Map<string, { book: TextbookMeta; items: ScoredCandidate[] }>();
  for (const { book, topic } of pool) {
    const entry = byBook.get(book.id);
    const scoredItem = scoreTopicInBook(book, topic);
    if (entry) {
      entry.items.push(scoredItem);
    } else {
      byBook.set(book.id, { book, items: [scoredItem] });
    }
  }

  const randFromSeed = (salt: number): number =>
    options.seed !== undefined
      ? Math.abs(Math.sin((options.seed + salt) * 9301 + 49297)) % 1
      : Math.random();

  let chosenItems: ScoredCandidate[];

  if (!options.activeBookId && byBook.size > 1) {
    // Stage 1: Book-fair stratified selection (each book starts with equal base weight 1.0,
    // modulated gently by neglect & due-shaky presence rather than raw topic count)
    const bookEntries = Array.from(byBook.values()).map(({ book, items }) => {
      const daysSinceOpened = book.lastOpenedAt
        ? (nowMs - book.lastOpenedAt) / (1000 * 60 * 60 * 24)
        : 30;
      let bookWeight = 1.0;
      if (daysSinceOpened >= 7) bookWeight *= 1.4;
      const hasShakyDue = items.some(
        (i) => i.topic.confidence === 'shaky' && i.topic.nextDueAt && i.topic.nextDueAt <= nowMs
      );
      if (hasShakyDue) bookWeight *= 1.5;
      const unreadRatio = items.filter((i) => i.topic.status === 'unread').length / Math.max(1, items.length);
      bookWeight *= 0.8 + unreadRatio * 0.4;
      return { book, items, bookWeight };
    });

    const totalBookWeight = bookEntries.reduce((acc, b) => acc + b.bookWeight, 0);
    let bCursor = randFromSeed(17) * totalBookWeight;
    let pickedBook = bookEntries[bookEntries.length - 1];
    for (const entry of bookEntries) {
      bCursor -= entry.bookWeight;
      if (bCursor <= 0) {
        pickedBook = entry;
        break;
      }
    }
    chosenItems = pickedBook.items;
  } else {
    chosenItems = Array.from(byBook.values())[0]?.items ?? [];
  }

  if (chosenItems.length === 0) return null;

  // Stage 2: Weighted pick within the chosen book
  const totalWeight = chosenItems.reduce((acc, s) => acc + s.weight, 0);
  let cursor = randFromSeed(0) * totalWeight;

  for (const item of chosenItems) {
    cursor -= item.weight;
    if (cursor <= 0) {
      return {
        book: item.book,
        topic: item.topic,
        reasonLabel: item.reasonLabel,
      };
    }
  }

  const last = chosenItems[chosenItems.length - 1];
  return {
    book: last.book,
    topic: last.topic,
    reasonLabel: last.reasonLabel,
  };
}

/**
 * Schedules next topic resurfacing interval based on 3-tier clinical confidence.
 */
export function scheduleTopicResurface(
  topic: TopicSection,
  confidence: ConfidenceLevel,
  nowMs: number = Date.now()
): TopicSection {
  const daysByConfidence: Record<ConfidenceLevel, number> = {
    shaky: 3,
    solid: 14,
    mastered: 45,
  };
  const multiplier = Math.min(2.5, 1 + topic.readCount * 0.35);
  const intervalDays = Math.round(daysByConfidence[confidence] * multiplier);

  return {
    ...topic,
    status: 'completed',
    confidence,
    lastReadAt: nowMs,
    nextDueAt: nowMs + intervalDays * 24 * 60 * 60 * 1000,
    readCount: topic.readCount + 1,
  };
}

/**
 * Resets a completed or partially read/in-progress topic cleanly back to unread.
 */
export function markTopicUnread(topic: TopicSection): TopicSection {
  return {
    ...topic,
    status: 'unread',
    confidence: undefined,
    lastReadAt: undefined,
    nextDueAt: undefined,
    readCount: 0,
  };
}

/**
 * Returns true when a topic is completed, in progress, or has tracked reading/page activity
 * that can be reset back to unread.
 */
export function hasTopicReadingActivity(
  topic: TopicSection,
  visitedPages?: number[]
): boolean {
  const rawStatus = topic.status as string;
  if (rawStatus === 'completed' || rawStatus === 'in_progress') return true;
  if (topic.readCount > 0 || topic.lastReadAt !== undefined || topic.nextDueAt !== undefined || topic.confidence !== undefined) {
    return true;
  }
  if (!visitedPages || visitedPages.length === 0) return false;
  for (let i = 0; i < visitedPages.length; i++) {
    const p = visitedPages[i];
    if (p >= topic.startPage && p <= topic.endPage) return true;
    if (p > topic.endPage) break;
  }
  return false;
}

/**
 * Marks a single topic unread inside a textbook and clears visited page marks inside its span
 * (unless covered by another still-completed topic).
 */
export function markTopicUnreadInBook(book: TextbookMeta, topicId: string): TextbookMeta {
  const target = book.topics.find((t) => t.id === topicId);
  if (!target) return book;

  const updatedTopics = book.topics.map((t) => (t.id === topicId ? markTopicUnread(t) : t));
  const otherCompleted = updatedTopics.filter(
    (t) => t.id !== topicId && !t.excluded && (t.status as string) === 'completed'
  );
  const nextVisited = (book.visitedPages ?? []).filter((p) => {
    if (p < target.startPage || p > target.endPage) return true;
    return otherCompleted.some((other) => p >= other.startPage && p <= other.endPage);
  });

  return {
    ...book,
    topics: updatedTopics,
    visitedPages: nextVisited,
  };
}

/**
 * Marks every topic in a textbook unread and clears visited page markers cleanly.
 */
export function markAllTopicsUnreadInBook(book: TextbookMeta): TextbookMeta {
  return {
    ...book,
    topics: book.topics.map((t) => markTopicUnread(t)),
    visitedPages: [],
  };
}

/**
 * Explicitly marks a topic completed or resets it back to unread when toggled by the user.
 */
export function toggleTopicCompleted(
  topic: TopicSection,
  confidence: ConfidenceLevel = 'solid',
  nowMs: number = Date.now()
): TopicSection {
  if ((topic.status as string) === 'completed') {
    return markTopicUnread(topic);
  }
  return scheduleTopicResurface(topic, confidence, nowMs);
}

/**
 * FSRS-inspired lightweight spaced repetition scheduling for built-in study cards.
 */
export function scheduleFsrsCard(
  card: StudyCard,
  rating: ReviewRating,
  nowMs: number = Date.now()
): { updated: StudyCard; intervalLabel: string } {
  const prevStability = Math.max(0.5, card.stabilityDays || 1);
  let nextDifficulty = card.difficulty || 5.0;
  let nextStability = prevStability;
  let reps = card.reps;
  let lapses = card.lapses;
  let intervalMs: number;
  let intervalLabel: string;

  if (rating === 'again') {
    lapses += 1;
    nextDifficulty = Math.min(10, nextDifficulty + 1.1);
    nextStability = Math.max(0.4, prevStability * 0.35);
    intervalMs = 10 * 60 * 1000; // 10 minutes
    intervalLabel = '10 min';
  } else if (rating === 'hard') {
    reps += 1;
    nextDifficulty = Math.min(10, nextDifficulty + 0.45);
    nextStability = Math.max(1, prevStability * 1.25);
    const days = Math.max(1, Math.round(nextStability));
    intervalMs = days * 24 * 60 * 60 * 1000;
    intervalLabel = `${days}d`;
  } else if (rating === 'good') {
    reps += 1;
    nextDifficulty = Math.max(1, nextDifficulty - 0.15);
    const factor = reps === 1 ? 2.5 : Math.max(1.5, 2.6 - nextDifficulty * 0.12);
    nextStability = Math.max(2, prevStability * factor);
    const days = Math.max(2, Math.round(nextStability));
    intervalMs = days * 24 * 60 * 60 * 1000;
    intervalLabel = `${days}d`;
  } else {
    // easy
    reps += 1;
    nextDifficulty = Math.max(1, nextDifficulty - 0.65);
    const factor = reps === 1 ? 4.0 : Math.max(2.1, 3.4 - nextDifficulty * 0.12);
    nextStability = Math.max(4, prevStability * factor);
    const days = Math.max(4, Math.round(nextStability));
    intervalMs = days * 24 * 60 * 60 * 1000;
    intervalLabel = `${days}d`;
  }

  return {
    updated: {
      ...card,
      stabilityDays: Number(nextStability.toFixed(2)),
      difficulty: Number(nextDifficulty.toFixed(2)),
      reps,
      lapses,
      lastReviewedAt: nowMs,
      dueAt: nowMs + intervalMs,
    },
    intervalLabel,
  };
}

export function previewFsrsIntervals(card: StudyCard, nowMs: number = Date.now()): Record<ReviewRating, string> {
  return {
    again: scheduleFsrsCard(card, 'again', nowMs).intervalLabel,
    hard: scheduleFsrsCard(card, 'hard', nowMs).intervalLabel,
    good: scheduleFsrsCard(card, 'good', nowMs).intervalLabel,
    easy: scheduleFsrsCard(card, 'easy', nowMs).intervalLabel,
  };
}

export function formatQuarantineReason(reason?: QuarantineReason): string {
  switch (reason) {
    case 'front_matter_title':
      return 'Front matter (Title / Preface / Copyright)';
    case 'front_matter_toc':
      return 'Table of contents';
    case 'front_matter_low_prose':
      return 'Cover / sparse front page';
    case 'back_matter_references':
      return 'References / Bibliography';
    case 'back_matter_index':
      return 'Subject index';
    case 'back_matter_title':
      return 'Back matter / Glossary';
    case 'divider_or_wrapper':
      return 'Section or A–Z divider';
    case 'user_excluded':
      return 'Excluded by you';
    default:
      return 'Excluded';
  }
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
}

export interface TopicProgress {
  pagesRead: number;
  totalPages: number;
  percent: number;
  state: 'completed' | 'in_progress' | 'unread';
}

/**
 * Records a 1-based visited PDF page into a sorted, deduplicated list.
 * Returns changed: false when the page is already recorded to avoid redundant writes.
 */
export function recordVisitedPage(
  visitedPages: number[] | undefined,
  pageNumber: number
): { next: number[]; changed: boolean } {
  const safePage = Math.floor(pageNumber);
  const current = visitedPages ?? [];
  if (!Number.isFinite(safePage) || safePage < 1) {
    return { next: current, changed: false };
  }
  // Binary search since visitedPages is maintained sorted
  let lo = 0;
  let hi = current.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const val = current[mid];
    if (val === safePage) {
      return { next: current, changed: false };
    }
    if (val < safePage) lo = mid + 1;
    else hi = mid - 1;
  }
  // Insert at exact sorted position `lo` in O(N) without sorting
  const next = current.slice();
  next.splice(lo, 0, safePage);
  return { next, changed: true };
}

/**
 * Merges a batch of 1-based visited pages into a sorted, deduplicated list in one pass.
 * Used when flushing buffered page flips after settling or closing the reader.
 */
export function recordVisitedPagesBatch(
  visitedPages: number[] | undefined,
  pages: Iterable<number>
): { next: number[]; changed: boolean } {
  const current = visitedPages ?? [];
  const existing = new Set<number>(current);
  const additions: number[] = [];
  for (const raw of pages) {
    const safePage = Math.floor(raw);
    if (!Number.isFinite(safePage) || safePage < 1) continue;
    if (!existing.has(safePage)) {
      existing.add(safePage);
      additions.push(safePage);
    }
  }
  if (additions.length === 0) {
    return { next: current, changed: false };
  }
  const next = [...current, ...additions].sort((a, b) => a - b);
  return { next, changed: true };
}

/**
 * Computes reading status for a single textbook topic strictly from explicit user completion.
 * Scrolling through PDF pages (`visitedPages`) does not mark a topic as read or completed.
 */
export function computeTopicProgress(
  topic: TopicSection,
  _visitedPages?: number[]
): TopicProgress {
  const totalPages = Math.max(1, topic.endPage - topic.startPage + 1);
  if (topic.status === 'completed') {
    return {
      pagesRead: totalPages,
      totalPages,
      percent: 100,
      state: 'completed',
    };
  }

  return {
    pagesRead: 0,
    totalPages,
    percent: 0,
    state: 'unread',
  };
}

/**
 * Computes aggregate progress across all non-excluded study topics in a textbook.
 */
export function computeBookProgress(book: TextbookMeta): {
  completedCount: number;
  totalTopics: number;
  overallPercent: number;
} {
  const activeTopics = book.topics.filter((t) => !t.excluded);
  if (activeTopics.length === 0) {
    return { completedCount: 0, totalTopics: 0, overallPercent: 0 };
  }
  let completedCount = 0;
  let sumPercent = 0;
  for (const topic of activeTopics) {
    const progress = computeTopicProgress(topic, book.visitedPages);
    if (progress.state === 'completed') {
      completedCount += 1;
    }
    sumPercent += progress.percent;
  }
  return {
    completedCount,
    totalTopics: activeTopics.length,
    overallPercent: Math.round(sumPercent / activeTopics.length),
  };
}

interface TopicPageLookupIndex {
  byId: Map<string, TopicSection>;
  /** Active (non-excluded) topics sorted by startPage ASC, preserving original order on ties */
  activeSorted: TopicSection[];
  /** prefixMaxEnd[i] = max(activeSorted[0..i].endPage) for early termination during binary search */
  prefixMaxEnd: number[];
}

const topicPageIndexCache = new WeakMap<TopicSection[], TopicPageLookupIndex>();

function getTopicPageLookupIndex(topics: TopicSection[]): TopicPageLookupIndex {
  const cached = topicPageIndexCache.get(topics);
  if (cached) return cached;

  const byId = new Map<string, TopicSection>();
  const activeWithOrder: Array<{ topic: TopicSection; order: number }> = [];
  for (let i = 0; i < topics.length; i++) {
    const t = topics[i];
    byId.set(t.id, t);
    if (!t.excluded) {
      activeWithOrder.push({ topic: t, order: i });
    }
  }
  activeWithOrder.sort((a, b) =>
    a.topic.startPage !== b.topic.startPage
      ? a.topic.startPage - b.topic.startPage
      : a.order - b.order
  );

  const activeSorted = activeWithOrder.map((x) => x.topic);
  const prefixMaxEnd = new Array<number>(activeSorted.length);
  let maxEnd = -Infinity;
  for (let i = 0; i < activeSorted.length; i++) {
    if (activeSorted[i].endPage > maxEnd) {
      maxEnd = activeSorted[i].endPage;
    }
    prefixMaxEnd[i] = maxEnd;
  }

  const index: TopicPageLookupIndex = { byId, activeSorted, prefixMaxEnd };
  topicPageIndexCache.set(topics, index);
  return index;
}

/**
 * Finds the active study topic covering `pageNumber` in O(log N) via a WeakMap-cached
 * sorted startPage + prefix-max-endPage index (eliminating linear scans on 2,600+ topic books).
 * If `preferredTopicId` is provided AND still covers `pageNumber`, it is preferred in O(1).
 */
export function findTopicForPage(
  topics: TopicSection[],
  pageNumber: number,
  preferredTopicId?: string
): TopicSection | undefined {
  if (topics.length === 0) return undefined;
  const index = getTopicPageLookupIndex(topics);

  if (preferredTopicId) {
    const preferred = index.byId.get(preferredTopicId);
    if (
      preferred &&
      pageNumber >= preferred.startPage &&
      pageNumber <= preferred.endPage
    ) {
      return preferred;
    }
  }

  const { activeSorted, prefixMaxEnd } = index;
  if (activeSorted.length === 0) return undefined;

  // Binary search for the rightmost active topic with startPage <= pageNumber
  let lo = 0;
  let hi = activeSorted.length - 1;
  let rightMost = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (activeSorted[mid].startPage <= pageNumber) {
      rightMost = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (rightMost < 0 || prefixMaxEnd[rightMost] < pageNumber) {
    return undefined;
  }

  // Walk backward only while prefixMaxEnd[i] >= pageNumber to preserve exact first-match semantics on ties
  let best: TopicSection | undefined;
  for (let i = rightMost; i >= 0; i--) {
    if (prefixMaxEnd[i] < pageNumber) break;
    const candidate = activeSorted[i];
    if (pageNumber >= candidate.startPage && pageNumber <= candidate.endPage) {
      best = candidate;
    }
  }
  return best;
}

export interface TopicTransition {
  fromTopic?: TopicSection;
  toTopic: TopicSection;
  direction: 'forward' | 'backward';
}

/**
 * Detects when page navigation moves from one study topic section into another.
 * Returns null if staying within the same topic or landing outside active topics.
 */
export function detectTopicTransition(
  topics: TopicSection[],
  prevPage: number,
  nextPage: number
): TopicTransition | null {
  if (prevPage === nextPage) return null;
  const fromTopic = findTopicForPage(topics, prevPage);
  const toTopic = findTopicForPage(topics, nextPage);
  if (!toTopic) return null;
  if (fromTopic && fromTopic.id === toTopic.id) return null;
  return {
    fromTopic,
    toTopic,
    direction: nextPage > prevPage ? 'forward' : 'backward',
  };
}

export interface ReviewQueueState {
  dueCards: StudyCard[];
  nextUpcomingCard: StudyCard | null;
  nextUpcomingMinutes: number | null;
  activeCard: StudyCard | null;
  isEarlyReview: boolean;
}

/**
 * Resolves the active Spaced Recall queue, any soon-due learning card (within 60 min, e.g. 10-min "Again"),
 * and an optional early-review override when the user chooses to practice an upcoming learning card early.
 */
export function resolveReviewQueueState(
  cards: StudyCard[],
  nowMs: number,
  earlyReviewCardId: string | null = null
): ReviewQueueState {
  const dueCards = cards
    .filter((c) => c.dueAt <= nowMs)
    .sort((a, b) => a.dueAt - b.dueAt);

  let nextUpcomingCard: StudyCard | null = null;
  let soonestFuture = Infinity;
  for (const c of cards) {
    if (c.dueAt > nowMs && c.dueAt < soonestFuture) {
      soonestFuture = c.dueAt;
      nextUpcomingCard = c;
    }
  }

  const deltaMs = soonestFuture - nowMs;
  const nextUpcomingMinutes =
    nextUpcomingCard && Number.isFinite(deltaMs) && deltaMs > 0 && deltaMs <= 3_600_000
      ? Math.max(1, Math.ceil(deltaMs / 60_000))
      : null;

  if (dueCards.length > 0) {
    return {
      dueCards,
      nextUpcomingCard: nextUpcomingMinutes !== null ? nextUpcomingCard : null,
      nextUpcomingMinutes,
      activeCard: dueCards[0],
      isEarlyReview: false,
    };
  }

  const earlyCard =
    earlyReviewCardId && nextUpcomingMinutes !== null
      ? cards.find((c) => c.id === earlyReviewCardId && c.dueAt > nowMs) ?? null
      : null;

  return {
    dueCards,
    nextUpcomingCard: nextUpcomingMinutes !== null ? nextUpcomingCard : null,
    nextUpcomingMinutes,
    activeCard: earlyCard,
    isEarlyReview: Boolean(earlyCard),
  };
}

export type ExploreTopicStatusFilter = 'all' | 'unread' | 'in_progress' | 'completed';
export type ExploreScopeMode = 'all' | 'multi' | 'single';

export interface ExploreTopicFeedItem {
  book: TextbookMeta;
  topic: TopicSection;
  visitedInTopic: number;
  progressPct: number;
  derivedStatus: 'unread' | 'in_progress' | 'completed';
  hasReadingActivity: boolean;
  resumePage: number;
}

function seededShuffle<T>(items: T[], seed: number): T[] {
  const out = items.slice();
  let s = (seed ^ 0x9e3779b9) >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

function resolveScopedBooks(
  books: TextbookMeta[],
  options?: {
    scopeMode?: ExploreScopeMode;
    bookId?: string | null;
    bookIds?: string[] | null;
  }
): TextbookMeta[] {
  const sortRecency = (list: TextbookMeta[]) =>
    list.slice().sort((a, b) => (b.lastOpenedAt ?? b.addedAt) - (a.lastOpenedAt ?? a.addedAt));

  if (options?.bookId) {
    return books.filter((b) => b.id === options.bookId);
  }

  const scopeMode = options?.scopeMode;
  const bookIds = options?.bookIds ?? null;

  if (scopeMode === 'single') {
    const firstId = bookIds?.[0];
    return firstId ? books.filter((b) => b.id === firstId) : [];
  }

  if (scopeMode === 'multi') {
    if (!bookIds || bookIds.length === 0) return [];
    const allowed = new Set(bookIds);
    return sortRecency(books.filter((b) => allowed.has(b.id)));
  }

  if (bookIds && bookIds.length > 0 && scopeMode !== 'all') {
    const allowed = new Set(bookIds);
    return sortRecency(books.filter((b) => allowed.has(b.id)));
  }

  return sortRecency(books);
}

function matchesTopicQuery(
  bookTitleLower: string,
  topic: TopicSection,
  queryTokens: string[]
): boolean {
  if (queryTokens.length === 0) return true;
  const haystack = [
    topic.title,
    topic.chapterTitle ?? '',
    topic.contextBreadcrumb?.join(' ') ?? '',
    bookTitleLower,
  ]
    .join(' ')
    .toLowerCase();
  return queryTokens.every((tok) => haystack.includes(tok));
}

/**
 * Builds the browseable cross-textbook topic feed for the Explore home screen.
 * Interleaves topics across textbooks round-robin so large 2,000+ topic books never
 * drown out concise handbooks. Topic completion reflects explicit user marking only.
 */
export function buildExploreTopicFeed(
  books: TextbookMeta[],
  options?: {
    scopeMode?: ExploreScopeMode;
    bookId?: string | null;
    bookIds?: string[] | null;
    status?: ExploreTopicStatusFilter;
    query?: string;
    shuffleSeed?: number;
  }
): {
  items: ExploreTopicFeedItem[];
  totalActiveTopics: number;
  countsByStatus: { all: number; unread: number; in_progress: number; completed: number };
} {
  const statusFilter: ExploreTopicStatusFilter = options?.status ?? 'all';
  const rawQuery = (options?.query ?? '').trim().toLowerCase();
  const queryTokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
  const shuffleSeed = options?.shuffleSeed ?? 0;

  const targetBooks = resolveScopedBooks(books, options);

  const countsByStatus = { all: 0, unread: 0, in_progress: 0, completed: 0 };
  const bucketsByBook: ExploreTopicFeedItem[][] = [];
  let totalActiveTopics = 0;

  for (const book of targetBooks) {
    const bookBucket: ExploreTopicFeedItem[] = [];
    const bookTitleLower = book.title.toLowerCase();

    for (const topic of book.topics) {
      if (topic.excluded) continue;
      totalActiveTopics += 1;

      if (!matchesTopicQuery(bookTitleLower, topic, queryTokens)) {
        continue;
      }

      const span = Math.max(1, topic.pageCount || topic.endPage - topic.startPage + 1);
      const isCompleted = (topic.status as string) === 'completed';
      const progressPct = isCompleted ? 100 : 0;
      const derivedStatus: 'unread' | 'in_progress' | 'completed' = isCompleted
        ? 'completed'
        : 'unread';
      const hasActivity = hasTopicReadingActivity(topic, book.visitedPages);

      countsByStatus.all += 1;
      countsByStatus[derivedStatus] += 1;

      if (statusFilter !== 'all' && derivedStatus !== statusFilter) {
        continue;
      }

      bookBucket.push({
        book,
        topic,
        visitedInTopic: isCompleted ? span : 0,
        progressPct,
        derivedStatus,
        hasReadingActivity: hasActivity,
        resumePage: topic.startPage,
      });
    }

    if (bookBucket.length > 0) {
      bucketsByBook.push(bookBucket);
    }
  }

  const items: ExploreTopicFeedItem[] = [];

  if (shuffleSeed > 0) {
    const shuffledBuckets = bucketsByBook.map((bucket, idx) =>
      seededShuffle(bucket, shuffleSeed + (idx + 1) * 7919)
    );
    const maxLen = shuffledBuckets.reduce((m, b) => Math.max(m, b.length), 0);
    for (let i = 0; i < maxLen; i++) {
      const roundBuckets = seededShuffle(
        shuffledBuckets.filter((b) => i < b.length),
        shuffleSeed + i * 997 + 13
      );
      for (const bucket of roundBuckets) {
        items.push(bucket[i]);
      }
    }
  } else {
    const maxLen = bucketsByBook.reduce((m, b) => Math.max(m, b.length), 0);
    for (let i = 0; i < maxLen; i++) {
      for (const bucket of bucketsByBook) {
        if (i < bucket.length) items.push(bucket[i]);
      }
    }
  }

  return {
    items,
    totalActiveTopics,
    countsByStatus,
  };
}

export interface BalancedRandomTopicsOptions {
  scopeMode: ExploreScopeMode;
  bookIds?: string[] | null;
  status?: ExploreTopicStatusFilter;
  query?: string;
  count?: number;
  seed?: number;
  excludeTopicKeys?: Set<string>;
}

/**
 * Picks a balanced set of random topics to read across:
 * 1. A single chosen textbook (`scopeMode: 'single'`)
 * 2. A multi-book subset (`scopeMode: 'multi'`)
 * 3. The entire library (`scopeMode: 'all'`)
 *
 * Uses Two-Stage Stratified Book-Fair Round-Robin so a 2,000-topic reference textbook
 * gets the exact same per-book suggestion quota as a 10-topic pocket manual and never
 * hijacks the random recommendations.
 */
export function pickBalancedRandomTopics(
  books: TextbookMeta[],
  options: BalancedRandomTopicsOptions
): {
  picks: ExploreTopicFeedItem[];
  contributingBookCount: number;
  totalMatchingPool: number;
} {
  const count = Math.max(1, options.count ?? 6);
  const seed = options.seed && options.seed > 0 ? options.seed : 1;
  const statusFilter: ExploreTopicStatusFilter = options.status ?? 'all';
  const rawQuery = (options.query ?? '').trim().toLowerCase();
  const queryTokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
  const excludeKeys = options.excludeTopicKeys ?? new Set<string>();

  const targetBooks = resolveScopedBooks(books, {
    scopeMode: options.scopeMode,
    bookIds: options.bookIds,
  });

  const bookQueues: ExploreTopicFeedItem[][] = [];
  let totalMatchingPool = 0;

  targetBooks.forEach((book, bookIdx) => {
    const bookTitleLower = book.title.toLowerCase();
    const freshUnread: ExploreTopicFeedItem[] = [];
    const freshOther: ExploreTopicFeedItem[] = [];
    const fallbackItems: ExploreTopicFeedItem[] = [];

    for (const topic of book.topics) {
      if (topic.excluded) continue;
      if (!matchesTopicQuery(bookTitleLower, topic, queryTokens)) continue;

      const isCompleted = (topic.status as string) === 'completed';
      const derivedStatus: 'unread' | 'in_progress' | 'completed' = isCompleted
        ? 'completed'
        : 'unread';

      if (statusFilter !== 'all' && derivedStatus !== statusFilter) {
        continue;
      }

      const span = Math.max(1, topic.pageCount || topic.endPage - topic.startPage + 1);
      const item: ExploreTopicFeedItem = {
        book,
        topic,
        visitedInTopic: isCompleted ? span : 0,
        progressPct: isCompleted ? 100 : 0,
        derivedStatus,
        hasReadingActivity: hasTopicReadingActivity(topic, book.visitedPages),
        resumePage: topic.startPage,
      };

      totalMatchingPool += 1;
      const key = `${book.id}:${topic.id}`;
      if (excludeKeys.has(key)) {
        fallbackItems.push(item);
      } else if (!isCompleted) {
        freshUnread.push(item);
      } else {
        freshOther.push(item);
      }
    }

    const orderedQueue = [
      ...seededShuffle(freshUnread, seed + (bookIdx + 1) * 7919),
      ...seededShuffle(freshOther, seed + (bookIdx + 1) * 4219),
      ...seededShuffle(fallbackItems, seed + (bookIdx + 1) * 1993),
    ];

    if (orderedQueue.length > 0) {
      bookQueues.push(orderedQueue);
    }
  });

  if (bookQueues.length === 0) {
    return {
      picks: [],
      contributingBookCount: 0,
      totalMatchingPool: 0,
    };
  }

  const picks: ExploreTopicFeedItem[] = [];
  const cursors = new Array<number>(bookQueues.length).fill(0);
  let round = 0;

  while (picks.length < count) {
    const activeIndices: number[] = [];
    for (let i = 0; i < bookQueues.length; i++) {
      if (cursors[i] < bookQueues[i].length) {
        activeIndices.push(i);
      }
    }
    if (activeIndices.length === 0) break;

    const roundOrder = seededShuffle(activeIndices, seed + round * 3571 + 101);
    for (const qIdx of roundOrder) {
      if (picks.length >= count) break;
      const item = bookQueues[qIdx][cursors[qIdx]];
      cursors[qIdx] += 1;
      picks.push(item);
    }
    round += 1;
  }

  return {
    picks,
    contributingBookCount: bookQueues.length,
    totalMatchingPool,
  };
}


