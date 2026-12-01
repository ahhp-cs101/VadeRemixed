/**
 * Bounded LRU in-memory page text cache + Persistent Full-Book Offline Search Engine (v2).
 *
 * Vade v3.0 upgrades:
 *  - Ligature normalization (ﬁ/ﬂ/ﬀ/ﬃ/ﬄ/ﬅ/ﬆ), soft-hyphen stripping, and wrapped-word de-hyphenation.
 *  - Column-aware span ordering (prevents scrambled 2-column lines during full-text indexing).
 *  - Heuristic reference/bibliography & back-of-book subject-index page detection so Cross-Book Lookup
 *    surfaces real clinical prose instead of citation noise.
 *  - Per-book index health & v1 -> v2 upgrade detection.
 */

export const CURRENT_INDEX_VERSION = 2;

export interface IndexedPageTextEntry {
  /** Composite key: `${bookId}::${pageNumber}` */
  id: string;
  bookId: string;
  pageNumber: number;
  text: string;
  updatedAt: number;
  /** Version 2 = ligature-normalized, de-hyphenated, column-ordered text. Undefined/1 = legacy v1. */
  indexVersion?: number;
  /** True when the page is overwhelmingly a reference bibliography or back-of-book subject index. */
  isReferencePage?: boolean;
}

export interface IndexableSpan {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BookIndexHealthSummary {
  indexedCount: number;
  totalPages: number;
  percent: number;
  v2Count: number;
  legacyCount: number;
  referencePageCount: number;
  approxBytes: number;
  needsUpgrade: boolean;
}

export function buildPageTextEntryId(bookId: string, pageNumber: number): string {
  return `${bookId}::${pageNumber}`;
}

/**
 * Normalizes PDF ligatures, soft hyphens, zero-width spaces, and weird Unicode spaces
 * so queries like "effect", "different", "flow", and "affinity" never miss indexed text.
 */
export function normalizePdfIndexLigatures(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/\uFB00/g, 'ff')
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/\uFB05/g, 'st')
    .replace(/\uFB06/g, 'st')
    .replace(/\u00AD/g, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
}

/**
 * De-hyphenates wrapped clinical terms across line breaks (e.g. "dantro-\nlene" -> "dantrolene",
 * "hyper-\nthermia" -> "hyperthermia") while preserving real compound hyphenated terms when
 * the right side starts with uppercase or a known standalone compound prefix.
 */
export function normalizeIndexedPageText(rawText: string): string {
  if (!rawText) return '';
  const cleaned = normalizePdfIndexLigatures(rawText)
    .replace(/\r\n?/g, '\n');

  const rawLines = cleaned.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim());
  const outLines: string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (!line) continue;
    // Skip pure dotted/dashed leader lines (TOC / footer rules)
    if (/^[.\u2024\u2026_\-–—\s]{6,}$/.test(line)) continue;

    if (outLines.length > 0) {
      const prev = outLines[outLines.length - 1];
      // De-hyphenate wrapped lowercase continuation across line breaks
      if (/[a-zA-Z]{2,}-$/.test(prev) && /^[a-z]{2,}/.test(line)) {
        outLines[outLines.length - 1] = prev.slice(0, -1) + line;
        continue;
      }
    }
    outLines.push(line);
  }

  return outLines.join('\n').trim();
}

function buildOrderedLinesFromSpans(spans: IndexableSpan[]): string[] {
  if (spans.length === 0) return [];
  // Cluster spans into horizontal lines by baseline Y proximity.
  // Because `sorted` is strictly descending in Y, matching rows can only live near the tail of `rows`,
  // turning dense 10,000+ span index/table pages from O(N^2) stalls into O(N) linear time.
  const sorted = [...spans].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: { y: number; h: number; items: IndexableSpan[] }[] = [];

  for (const sp of sorted) {
    const text = normalizePdfIndexLigatures(sp.str).trim();
    if (!text) continue;
    const h = Math.max(6, Math.min(120, Number.isFinite(sp.height) ? sp.height : 10));
    const tol = Math.max(3.5, h * 0.42);
    let target: { y: number; h: number; items: IndexableSpan[] } | undefined;
    // Walk backwards from the most recent row; stop once baseline gap exceeds max possible tolerance.
    const maxWindowGap = Math.max(tol, 52);
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      const dy = r.y - sp.y;
      if (dy > maxWindowGap) break;
      if (Math.abs(dy) <= Math.max(tol, r.h * 0.42)) {
        target = r;
        break;
      }
    }
    if (!target) {
      target = { y: sp.y, h, items: [] };
      rows.push(target);
    }
    target.items.push({ ...sp, str: text, height: h });
  }

  rows.sort((a, b) => b.y - a.y);

  const lines: string[] = [];
  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);
    let buf = '';
    let prevRight = -Infinity;
    for (const sp of row.items) {
      if (!buf) {
        buf = sp.str;
      } else {
        const gap = sp.x - prevRight;
        const spaceThreshold = Math.max(1.2, sp.height * 0.14);
        const endsWithPunct = /[;:,.\])]$/.test(buf) && /^[a-zA-Z0-9(]/.test(sp.str);
        const needsSpace =
          gap >= spaceThreshold ||
          (endsWithPunct && gap >= 0.4);
        buf += (needsSpace ? ' ' : '') + sp.str;
      }
      const effWidth = sp.width > 0 ? sp.width : sp.str.length * sp.height * 0.48;
      prevRight = Math.max(prevRight, sp.x + effWidth);
    }
    const trimmed = buf.replace(/[ \t]+/g, ' ').trim();
    if (trimmed) lines.push(trimmed);
  }
  return lines;
}

/**
 * Builds clean, normalized, reading-order page text from raw positioned PDF spans.
 * Detects true 2-column pages via a clear central vertical gutter so left-column prose
 * is indexed before right-column prose instead of scrambling words across columns.
 */
export function buildCleanIndexedPageTextFromSpans(
  spans: IndexableSpan[],
  pageWidth: number
): string {
  const valid: IndexableSpan[] = [];
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
    if (normalizePdfIndexLigatures(s.str).trim().length === 0) continue;
    valid.push({
      str: s.str,
      x: s.x,
      y: s.y,
      width: Number.isFinite(s.width) ? s.width : 0,
      height: Number.isFinite(s.height) && s.height > 0 ? s.height : 10,
    });
  }
  if (valid.length === 0) return '';

  // Check for a genuine 2-column vertical gutter in the middle 42%..58% band of the page
  if (Number.isFinite(pageWidth) && pageWidth >= 260 && valid.length >= 14) {
    const mid = pageWidth * 0.5;
    const minLeftSpanEnd = pageWidth * 0.54;
    const maxRightSpanStart = pageWidth * 0.46;

    // Group roughly by baseline Y to verify multiple rows have distinct left & right columns
    const yBuckets = new Map<number, { hasLeft: boolean; hasRight: boolean; crossesCenter: boolean }>();
    for (const sp of valid) {
      const bucket = Math.round(sp.y / 6) * 6;
      const right = sp.x + Math.max(sp.width, 4);
      const entry = yBuckets.get(bucket) ?? { hasLeft: false, hasRight: false, crossesCenter: false };
      if (sp.x < maxRightSpanStart && right > minLeftSpanEnd) {
        entry.crossesCenter = true;
      } else if (right <= mid + pageWidth * 0.025) {
        entry.hasLeft = true;
      } else if (sp.x >= mid - pageWidth * 0.025) {
        entry.hasRight = true;
      }
      yBuckets.set(bucket, entry);
    }

    let dualColRows = 0;
    let crossingRows = 0;
    for (const b of yBuckets.values()) {
      if (b.crossesCenter) crossingRows++;
      else if (b.hasLeft && b.hasRight) dualColRows++;
    }

    if (dualColRows >= 6 && dualColRows > crossingRows * 1.5) {
      const topFull: IndexableSpan[] = [];
      const leftCol: IndexableSpan[] = [];
      const rightCol: IndexableSpan[] = [];

      // Partition spans: full-width headers stay at top; split body into left then right column.
      // Use an iterative loop (never Math.max(...spread)) to avoid RangeError stack overflows on dense pages.
      let maxY = -Infinity;
      for (let i = 0; i < valid.length; i++) {
        if (valid[i].y > maxY) maxY = valid[i].y;
      }
      for (const sp of valid) {
        const right = sp.x + Math.max(sp.width, 4);
        const crosses = sp.x < maxRightSpanStart && right > minLeftSpanEnd;
        if (crosses && sp.y >= maxY - 120) {
          topFull.push(sp);
        } else if (sp.x + Math.max(sp.width, 2) * 0.5 < mid) {
          leftCol.push(sp);
        } else {
          rightCol.push(sp);
        }
      }

      const combinedLines = [
        ...buildOrderedLinesFromSpans(topFull),
        ...buildOrderedLinesFromSpans(leftCol),
        ...buildOrderedLinesFromSpans(rightCol),
      ];
      return normalizeIndexedPageText(combinedLines.join('\n'));
    }
  }

  return normalizeIndexedPageText(buildOrderedLinesFromSpans(valid).join('\n'));
}

/**
 * Detects chapter-opener printed mini-TOC blocks (dotted leaders or >40% lines ending in page numbers)
 * so they are never treated as clinical prose passages or local excerpts.
 */
export function isDottedMiniTocText(text: string): boolean {
  if (!text) return false;
  // Direct dotted leader followed by page number (e.g. "Bronchospasm .......... 118")
  if (/\.{4,}\s*\d{1,5}\b/.test(text)) return true;
  const dottedMatches = text.match(/\.{3,}\s*\d{1,5}\b/g);
  if (dottedMatches && dottedMatches.length >= 2) return true;

  const lines = text
    .split(/\r?\n|;\s+/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 4);
  if (lines.length < 4) return false;

  const pageEndLines = lines.filter(
    (l) =>
      /(?:\.{2,}|\s{2,}|\t)\s*\d{1,4}\s*$/.test(l) ||
      (/^[A-Za-z0-9(][^.!?;]{3,75}\s+\d{1,4}\s*$/.test(l) &&
        !/\b(?:mg|mcg|µg|ug|mL|ml|kg|min|hr|mmHg|cmH2O|%|IU|U)\s+\d{1,4}\s*$/i.test(l))
  ).length;
  return pageEndLines / lines.length > 0.4;
}

const VALID_MEDICAL_CAMEL_RX =
  /^(?:pKa|pKb|pH|mEq|mOsm|mmHg|cmH2O|mL|dL|kPa|iGel|SpO2|EtCO2|PaCO2|PaO2|FiO2|SaO2|SvO2|NaCl|CaCl|MgSO4|KCl|cAMP|cGMP|tPA|aPTT|dP|mBar|nM|uM|mM|kDa|pO2|pCO2|hCG|mRNA|cDNA|rRNA|tRNA|sBP|dBP|mPAP|pRBCs?)$/;

/**
 * Detects rotated or scrambled landscape table pages (common in handbook drug formularies):
 *  - High ratio of broken 1–2 char vertical lines
 *  - Dense merged lowercase-uppercase word collisions (e.g. "propofolInduction")
 *  - Excessive isolated unit/number tokens with minimal prose grammar
 */
export function isRotatedOrGarbledTableText(text: string): boolean {
  if (!text || text.length < 30) return false;
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  // 1. Vertical/rotated text extracted as many 1-2 character fragments per line
  if (lines.length >= 8) {
    const tinyLines = lines.filter((l) => l.length <= 2).length;
    if (tinyLines / lines.length >= 0.35) {
      return true;
    }
  }

  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length < 10) return false;

  // 2. Merged lowercase->uppercase word collisions across scrambled table cells
  let collisionCount = 0;
  for (const tok of tokens) {
    const cleanTok = tok.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '');
    if (cleanTok.length < 6 || VALID_MEDICAL_CAMEL_RX.test(cleanTok)) continue;
    if (/[a-z]{2,}[A-Z][a-z]{2,}/.test(cleanTok)) {
      collisionCount += 1;
    }
  }
  if (collisionCount >= 4 && collisionCount / tokens.length >= 0.08) {
    return true;
  }

  // 3. Excessive isolated unit/numeric tokens without prose grammar
  const isolatedUnitOrNumRx =
    /^(?:\d+(?:\.\d+)?(?:[–-]\d+(?:\.\d+)?)?|mg|mcg|ug|µg|ml|mL|kg|min|hr|hrs|h|sec|s|IV|IM|PO|SC|SL|PR|IN|q\d+h|tid|bid|qid|prn|max|min|—|-|–|\/|±|\+|%|h\/|\/kg|\/min|\/hr)$/i;
  let isolatedCount = 0;
  for (const tok of tokens) {
    const cleanTok = tok.replace(/^[,;()[\]]+|[,;()[\]]+$/g, '');
    if (isolatedUnitOrNumRx.test(cleanTok)) {
      isolatedCount += 1;
    }
  }
  const hasProseVerbs =
    /\b(?:is|are|was|were|should|must|causes?|inhibits?|reduces?|increases?|administered|recommended|contraindicated|prevents?|results?)\b/i.test(
      text
    );
  if (tokens.length >= 12 && isolatedCount / tokens.length >= 0.5 && !hasProseVerbs) {
    return true;
  }
  if (tokens.length >= 14 && isolatedCount / tokens.length >= 0.62) {
    return true;
  }

  return false;
}

const STANDALONE_REF_HEADING_RX =
  /^(?:selected\s+|key\s+|recommended\s+)?(?:references|bibliography|suggested\s+readings?|further\s+readings?|works\s+cited)\s*:?\s*$/i;

const JOURNAL_CITATION_RX =
  /\b(?:19|20)\d{2}\s*[;:]\s*\d+(?:\s*\([^)]+\))?(?:\s*[:–-]\s*\d+)?/;

const PUBLISHER_BOOK_CITATION_RX =
  /(?:New York|Philadelphia|London|Cambridge|Oxford|Baltimore|Boston|Edinburgh|St\.?\s*Louis|Toronto|Chicago|Elsevier|Springer|McGraw[- ]?Hill|Lippincott|Williams\s*&\s*Wilkins|Churchill(?:\s+Livingstone)?|Saunders|Mosby|Wiley|Wolters\s+Kluwer)[^.\n]{0,90}[;:,]\s*(?:19|20)\d{2}\b/i;

const HYBRID_CLINICAL_BODY_RX =
  /\b(?:surgical\s+time|estimated\s+blood\s+loss|\bebl\b|mortality|morbidity|pain\s+score|age\s+range|postop(?:erative)?\s+care|an(?:a)?esthetic\s+considerations|patient\s+population(?:\s+characteristics)?|preoperative|intraoperative|postoperative|management\s+of\s+an(?:a)?esthesia|differential\s+diagnosis|physical\s+exam|pathophysiology|indications|contraindications|complications|dosage|mg\/kg|mcg\/kg)\b/i;

const NON_INDEX_TRAILING_WORD_RX =
  /\b(?:mg|mcg|ug|µg|ml|kg|min|hr|hrs|sec|mmhg|cmh2o|kpa|meq|mmol|iu|u|l|ph|pka|age|grade|stage|class|type|asa|mac|fio2|peep|spo2|etco2|map|hr|bp|cvp|table|fig|figure|box|chapter|section|part|step|dose|level|score|of|to|in|at|for|or|and|with|per|q|every|day|days|hours|weeks|months|years|times|approx|about|over|under|above|below|between|than|is|are|was|were|be|been|may|can|should|must|will)$/i;

function isCitationBlockText(blockText: string): boolean {
  if (JOURNAL_CITATION_RX.test(blockText)) return true;
  if (PUBLISHER_BOOK_CITATION_RX.test(blockText)) return true;
  if (/\bdoi\s*:\s*10\./i.test(blockText)) return true;
  if (/\bet\s+al\./i.test(blockText) && /\b(?:19|20)\d{2}\b/.test(blockText)) return true;
  if (/\bIn:\s+[A-Z]/.test(blockText) && /\b(?:19|20)\d{2}\b/.test(blockText)) return true;
  if (/\bpp?\.\s*\d+\s*[–-]\s*\d+/.test(blockText) && /\b(?:19|20)\d{2}\b/.test(blockText)) return true;
  return false;
}

function isSubjectIndexEntryLine(line: string): boolean {
  if (line.length < 5 || line.length > 78) return false;
  if (/[.!?]$/.test(line)) return false;

  // Classic comma-separated subject index: "Dantrolene, 45, 62–64, 118t" or "Hyperthermia, malignant, 60f"
  if (
    /,\s*\d{1,4}(?:\s*[–-]\s*\d{1,4})?[ft]?(?:\s*,\s*\d{1,4}(?:\s*[–-]\s*\d{1,4})?[ft]?)+$/i.test(line) ||
    /^[A-Za-z][A-Za-z0-9\s/-]{2,46},\s*\d{1,4}(?:\s*[–-]\s*\d{1,4})?[ft]?$/i.test(line)
  ) {
    return true;
  }

  // Space-separated comma-free subject index: "heart block 196", "headache 25", "migraine 72, 106–107"
  if (!/^[A-Za-z]/.test(line)) return false;
  const spaceMatch = line.match(
    /^([A-Za-z][A-Za-z0-9,'’()/&-]{1,56}(?:\s+[A-Za-z][A-Za-z0-9,'’()/&-]{0,28}){0,5})\s+(\d{1,4}(?:\s*[–-]\s*\d{1,4})?[ft]?(?:\s*,\s*\d{1,4}(?:\s*[–-]\s*\d{1,4})?[ft]?)*)$/i
  );
  if (!spaceMatch) return false;

  const prefix = spaceMatch[1].trim();
  const pagePart = spaceMatch[2].trim();
  if (prefix.length < 3 || /[=<>±%:]/.test(prefix)) return false;
  if (NON_INDEX_TRAILING_WORD_RX.test(prefix)) return false;
  // Avoid matching standalone years (1900-2099) unless accompanied by comma/range page list
  if (/^(?:19|20)\d{2}$/.test(pagePart)) return false;
  // Avoid sentences containing finite prose verbs
  if (/\b(?:is|are|was|were|should|must|causes?|reduces?|increases?|administered|recommended)\b/i.test(prefix)) {
    return false;
  }
  return true;
}

/**
 * Strips a trailing `Suggested Readings` / `References` / `Further Reading` tail from a
 * hybrid clinical page so clinical fact extraction ignores bibliography entries while
 * still indexing the clinical body content above the heading.
 */
export function stripTrailingReferencesTail(text: string): string {
  if (!text) return '';
  const rawLines = text.replace(/\r\n?/g, '\n').split('\n');
  let nonEmptyBefore = 0;
  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim();
    if (!trimmed) continue;
    if (nonEmptyBefore >= 3 && STANDALONE_REF_HEADING_RX.test(trimmed)) {
      return rawLines.slice(0, i).join('\n').trim();
    }
    nonEmptyBefore++;
  }
  return text;
}

/**
 * Heuristically identifies dense bibliography/references pages (both mid-book per-chapter
 * reference tails with multi-line wrapped citations and back-of-book bibliographies) and
 * subject index pages (both comma-separated and comma-free) while avoiding false positives
 * on hybrid clinical/procedure pages that only have a short Suggested Readings tail.
 */
export function detectReferenceOrIndexPage(text: string): boolean {
  if (!text) return false;
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 3) return false;

  const firstLines = lines.slice(0, 6).join(' ').toLowerCase();
  const refHeadingIdx = lines.findIndex((l) => STANDALONE_REF_HEADING_RX.test(l));
  const hasRefHeading =
    refHeadingIdx !== -1 ||
    /\b(?:references|bibliography|further reading|suggested readings?|works cited|key readings?|selected readings?)\b/.test(
      firstLines
    );
  const hasIndexHeading =
    /^(?:subject\s+)?index\b|\bindex\s+\d+\s*$/.test(lines[0].toLowerCase()) ||
    /\bsubject index\b/.test(firstLines);

  let numberedCitationBlocks = 0;
  let citationLineCount = 0;
  let indexEntryLineCount = 0;
  const countedAsCitationLine = new Set<number>();

  // Pass 1: Evaluate multi-line wrapped numbered citation blocks (1..5 lines each) as a whole
  for (let i = 0; i < lines.length; i++) {
    if (!/^\d{1,3}\.\s+[A-Z]/.test(lines[i])) continue;
    let end = i + 1;
    while (
      end < lines.length &&
      end - i < 5 &&
      !/^\d{1,3}\.\s+[A-Z]/.test(lines[end]) &&
      !STANDALONE_REF_HEADING_RX.test(lines[end])
    ) {
      end++;
    }
    const blockText = lines.slice(i, end).join(' ');
    if (isCitationBlockText(blockText)) {
      numberedCitationBlocks++;
      for (let k = i; k < end; k++) {
        countedAsCitationLine.add(k);
      }
      i = end - 1;
    }
  }

  // Pass 2: Evaluate remaining individual lines for unnumbered citations & subject index entries
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (countedAsCitationLine.has(i)) {
      citationLineCount++;
    } else if (
      isCitationBlockText(line) ||
      /(?:et\s+al\.|\b(?:19|20)\d{2}\s*[;:,]\s*\d+|^\d{1,3}\.\s+[A-Z][a-z]+(?:-[A-Z][a-z]+)?\s+[A-Z]{1,3}\b)/.test(
        line
      )
    ) {
      citationLineCount++;
    }

    if (isSubjectIndexEntryLine(line)) {
      indexEntryLineCount++;
    }
  }

  const citationRatio = citationLineCount / lines.length;
  const indexRatio = indexEntryLineCount / lines.length;

  // Hybrid clinical + short Suggested Readings tail guard:
  // If substantial clinical body or procedure-template fields appear BEFORE the References/Suggested Readings
  // heading and citations account for < 45% of the page's lines, do NOT suppress the whole page.
  if (refHeadingIdx >= 4) {
    const preHeadingText = lines.slice(0, refHeadingIdx).join('\n');
    const preHeadingWords = preHeadingText.split(/\s+/).filter(Boolean).length;
    const hasSubstantialClinicalBodyBeforeRef =
      preHeadingWords >= 55 ||
      (preHeadingWords >= 30 && HYBRID_CLINICAL_BODY_RX.test(preHeadingText));
    if (hasSubstantialClinicalBodyBeforeRef && citationRatio < 0.45) {
      return false;
    }
  }

  // Catch mid-book per-chapter reference pages at ANY position when >= 3 numbered citation blocks exist
  if (numberedCitationBlocks >= 3) return true;

  if (lines.length < 5) {
    return hasRefHeading && citationLineCount >= 2;
  }

  if (hasRefHeading && (citationRatio >= 0.2 || numberedCitationBlocks >= 2)) return true;
  if (citationRatio >= 0.45 && citationLineCount >= 6) return true;
  if (hasIndexHeading && indexRatio >= 0.3) return true;
  if (indexRatio >= 0.4 && indexEntryLineCount >= 6) return true;

  return false;
}

/**
 * Summarizes index coverage, quality version (v2 vs legacy v1), and byte footprint for a single textbook.
 */
export function summarizeBookIndexHealth(
  entries: IndexedPageTextEntry[],
  totalPages: number
): BookIndexHealthSummary {
  const safeTotal = Math.max(0, Math.floor(totalPages));
  let v2Count = 0;
  let legacyCount = 0;
  let referencePageCount = 0;
  let approxBytes = 0;

  for (const e of entries) {
    if ((e.indexVersion ?? 1) >= CURRENT_INDEX_VERSION) {
      v2Count++;
    } else {
      legacyCount++;
    }
    if (e.isReferencePage) {
      referencePageCount++;
    }
    approxBytes += (e.text?.length ?? 0) + 48;
  }

  const indexedCount = safeTotal > 0 ? Math.min(safeTotal, entries.length) : entries.length;
  const percent =
    safeTotal > 0 ? Math.min(100, Math.round((indexedCount / safeTotal) * 100)) : 0;

  return {
    indexedCount,
    totalPages: safeTotal,
    percent,
    v2Count,
    legacyCount,
    referencePageCount,
    approxBytes,
    needsUpgrade: legacyCount > 0,
  };
}

export function normalizeSearchQuery(query: string): {
  normalized: string;
  terms: string[];
} {
  const normalized = normalizePdfIndexLigatures(query).replace(/\s+/g, ' ').trim().toLowerCase();
  const terms = normalized.split(' ').filter((t) => t.length >= 2);
  return { normalized, terms };
}

export function matchesPageTextQuery(
  text: string,
  normalizedQuery: string,
  terms: string[]
): boolean {
  if (!text || normalizedQuery.length < 2) return false;
  const lower = normalizePdfIndexLigatures(text).toLowerCase();
  if (lower.includes(normalizedQuery)) return true;
  if (terms.length > 1 && terms.every((t) => lower.includes(t))) return true;
  return false;
}

/**
 * Memory-bounded LRU cache for extracted PDF page text across all books.
 * Enforces BOTH a maximum entry count AND a maximum total character budget
 * so searching large libraries never balloons heap memory on Android tablets.
 */
export class BoundedPageTextLruCache {
  private readonly maxEntries: number;
  private readonly maxTotalChars: number;
  private readonly map = new Map<string, string>();
  private totalChars = 0;

  constructor(maxEntries = 320, maxTotalChars = 1_600_000) {
    this.maxEntries = Math.max(1, maxEntries);
    this.maxTotalChars = Math.max(256, maxTotalChars);
  }

  private key(bookId: string, pageNumber: number): string {
    return `${bookId}::${pageNumber}`;
  }

  get(bookId: string, pageNumber: number): string | undefined {
    const k = this.key(bookId, pageNumber);
    const val = this.map.get(k);
    if (val === undefined) return undefined;
    // Refresh recency (move to MRU tail)
    this.map.delete(k);
    this.map.set(k, val);
    return val;
  }

  has(bookId: string, pageNumber: number): boolean {
    return this.map.has(this.key(bookId, pageNumber));
  }

  set(bookId: string, pageNumber: number, text: string): void {
    const k = this.key(bookId, pageNumber);
    const safeText = text.length > this.maxTotalChars ? text.slice(0, this.maxTotalChars) : text;

    const existing = this.map.get(k);
    if (existing !== undefined) {
      this.totalChars -= existing.length;
      this.map.delete(k);
    }

    this.map.set(k, safeText);
    this.totalChars += safeText.length;
    this.evictIfNeeded();
  }

  deleteBook(bookId: string): void {
    const prefix = `${bookId}::`;
    for (const [k, v] of this.map.entries()) {
      if (k.startsWith(prefix)) {
        this.totalChars -= v.length;
        this.map.delete(k);
      }
    }
  }

  clear(): void {
    this.map.clear();
    this.totalChars = 0;
  }

  get size(): number {
    return this.map.size;
  }

  get charCount(): number {
    return this.totalChars;
  }

  private evictIfNeeded(): void {
    while (
      this.map.size > this.maxEntries ||
      (this.totalChars > this.maxTotalChars && this.map.size > 1)
    ) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestVal = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      if (oldestVal !== undefined) {
        this.totalChars -= oldestVal.length;
      }
    }
  }
}

export const sharedPageTextLruCache = new BoundedPageTextLruCache(320, 1_600_000);

export interface SearchIndexedPagesResult {
  bookId: string;
  bookTitle: string;
  pageNumber: number;
  text: string;
}

/**
 * Pure search over a collection of IndexedDB-persisted page text entries for a single book.
 * Scans EVERY indexed page (no 180-page cap) in ascending page order.
 */
export function searchPersistedBookPages(
  bookId: string,
  bookTitle: string,
  entries: IndexedPageTextEntry[],
  query: string,
  maxHits = 25
): SearchIndexedPagesResult[] {
  const { normalized, terms } = normalizeSearchQuery(query);
  if (normalized.length < 2 || entries.length === 0) return [];

  const sorted = [...entries].sort((a, b) => a.pageNumber - b.pageNumber);
  const hits: SearchIndexedPagesResult[] = [];

  for (const entry of sorted) {
    if (hits.length >= maxHits) break;
    if (matchesPageTextQuery(entry.text, normalized, terms)) {
      hits.push({
        bookId,
        bookTitle,
        pageNumber: entry.pageNumber,
        text: entry.text,
      });
    }
  }

  return hits;
}

/**
 * Pure helper that determines which page numbers in [1..totalPages] are missing from the persistent index.
 */
export function computeUnindexedPages(
  totalPages: number,
  indexedPageNumbers: Set<number>
): number[] {
  const missing: number[] = [];
  const safeTotal = Math.max(0, Math.floor(totalPages));
  for (let p = 1; p <= safeTotal; p++) {
    if (!indexedPageNumbers.has(p)) {
      missing.push(p);
    }
  }
  return missing;
}

/**
 * Returns true when `pageNumber` is within the trailing 1–2 pages of a PDF
 * (commonly a blank/corrupt EOF back cover that stalls indexing at e.g. 890/891 pp).
 */
export function isTrailingBookPage(pageNumber: number, totalPages: number): boolean {
  if (!Number.isFinite(pageNumber) || !Number.isFinite(totalPages) || totalPages < 2) {
    return false;
  }
  return pageNumber >= totalPages - 1 && pageNumber <= totalPages;
}

/**
 * Creates a Clean v2 empty placeholder marker for an unextractable/blank trailing EOF page
 * after retry so books reach 100% Clean v2 instead of staying permanently stuck on Partial v2.
 */
export function createEmptyCleanV2PageEntry(
  bookId: string,
  pageNumber: number,
  nowMs = Date.now()
): IndexedPageTextEntry {
  return {
    id: buildPageTextEntryId(bookId, pageNumber),
    bookId,
    pageNumber,
    text: '',
    updatedAt: nowMs,
    indexVersion: CURRENT_INDEX_VERSION,
  };
}

/**
 * Partitions retry-failed pages into:
 *  - `trailingPlaceholders`: Clean v2 empty markers for failed trailing 1–2 EOF pages (totalPages-1..totalPages)
 *  - `remainingSkippedPages`: genuine mid-book skipped pages that should still be reported to the user
 */
export function resolveTrailingFailedPages(params: {
  bookId: string;
  totalPages: number;
  failedPages: Array<{ pageNumber: number; reason: string }>;
  nowMs?: number;
}): {
  trailingPlaceholders: IndexedPageTextEntry[];
  remainingSkippedPages: number[];
  remainingSkippedReasons: Record<number, string>;
} {
  const nowMs = params.nowMs ?? Date.now();
  const trailingPlaceholders: IndexedPageTextEntry[] = [];
  const remainingSkippedPages: number[] = [];
  const remainingSkippedReasons: Record<number, string> = {};

  for (const item of params.failedPages) {
    if (isTrailingBookPage(item.pageNumber, params.totalPages)) {
      trailingPlaceholders.push(
        createEmptyCleanV2PageEntry(params.bookId, item.pageNumber, nowMs)
      );
    } else {
      remainingSkippedPages.push(item.pageNumber);
      remainingSkippedReasons[item.pageNumber] = item.reason;
    }
  }

  return {
    trailingPlaceholders,
    remainingSkippedPages,
    remainingSkippedReasons,
  };
}
