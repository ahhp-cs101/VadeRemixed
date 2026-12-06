export interface MarginChromeLineInput {
  y1: number;
  y2: number;
  text: string;
  fontSize?: number;
}

export interface MarginChromeContext {
  pageHeight?: number;
  bookTitle?: string;
  topicTitle?: string;
}

const DOTTED_DIVIDER_RE = /^[.\-_·•—–=\s]{4,}$/;
const BARE_PAGE_NUM_RE = /^\d{1,5}$/;
const LABELED_PAGE_NUM_RE = /^(?:page|pg\.?|p\.?)\s*\d{1,5}(?:\s*(?:of|\/)\s*\d{1,5})?$/i;
const ROMAN_PAGE_NUM_RE = /^[ivxlcdm]{1,7}$/i;
const DECORATED_PAGE_NUM_RE = /^[-–—|•·[\]()\s]*\d{1,5}[-–—|•·[\]()\s]*$/;
const WATERMARK_RE =
  /©|\bcopyright\b|\ball rights reserved\b|\bdownloaded\s+(?:from|for|by)\b|\bprinted\s+(?:from|for|by)\b|\blicensed\s+to\b|\bpersonal use only\b|\bsingle user\b|\bclinicalkey\b|\baccessmedicine\b|\bovid\b|\bwolters kluwer\b|\belsevier\b|\bmcgraw[\s-]*hill\b|\blippincott\b|\bspringer\b|\buptodate\b|^\s*(?:isbn|issn|doi)\b[:\s]/i;
const URL_RE = /https?:\/\/\S+/i;
const RUNNING_LABEL_PREFIX_RE = /^(?:chapter|section|part|unit|appendix|module)\s+(?:\d+|[ivxlcdm]+)\b/i;
const FLANKING_PAGE_NUM_RE = /(?:^\d{1,5}\s+\S)|(?:\S\s+\d{1,5}$)/;
const BODY_NUM_FALSE_POSITIVE_RE =
  /\b(?:mg|mcg|ug|ml|kg|mmhg|cmh2o|meq|iu|hours?|hrs?|days?|minutes?|mins?|seconds?|years?|patients?|table|figure|fig\.?)\s+\d+$/i;

const TITLE_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'from',
  'with',
  'edition',
  'textbook',
  'handbook',
  'clinical',
  'guide',
  'manual',
  'volume',
  'vol',
  'part',
  'chapter',
  'section',
  'page',
  'pages',
  'press',
  'medical',
  'medicine',
]);

function extractSignificantTokens(raw?: string): string[] {
  if (!raw) return [];
  const clean = raw
    .toLowerCase()
    .replace(/['’]s\b/g, '')
    .replace(/[^a-z0-9\s]/g, ' ');
  const out: string[] = [];
  for (const part of clean.split(/\s+/)) {
    if (part.length >= 3 && !TITLE_STOPWORDS.has(part) && !/^\d+$/.test(part)) {
      out.push(part);
    }
  }
  return Array.from(new Set(out));
}

function lineMatchesTitleTokens(lineText: string, titleTokens: string[]): boolean {
  if (titleTokens.length === 0) return false;
  const lineTokens = new Set(extractSignificantTokens(lineText));
  if (lineTokens.size === 0) return false;
  let hits = 0;
  for (const tk of titleTokens) {
    if (lineTokens.has(tk)) hits++;
  }
  if (titleTokens.length === 1) return hits >= 1 && lineTokens.size <= 6;
  if (titleTokens.length === 2) return hits >= 2 || (hits >= 1 && lineTokens.size <= 4);
  return hits >= 2 || hits / titleTokens.length >= 0.5;
}

export function isStandaloneWatermarkOrPageNumberLine(rawText: string): boolean {
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (!text) return false;
  if (DOTTED_DIVIDER_RE.test(text)) return true;
  if (
    BARE_PAGE_NUM_RE.test(text) ||
    LABELED_PAGE_NUM_RE.test(text) ||
    DECORATED_PAGE_NUM_RE.test(text)
  ) {
    return true;
  }
  if (text.length <= 160 && WATERMARK_RE.test(text)) return true;
  return false;
}

/**
 * Classifies top/bottom PDF margin chrome lines (running book/chapter titles,
 * headers, footers, bare/labeled page numbers, copyright/download watermarks)
 * while safeguarding genuine body prose and larger in-page section headings.
 *
 * Expects PDF user-space coordinates (bottom-left origin, higher Y = higher on page).
 * Returns a Set containing the 0-based indices into `lines` flagged as chrome.
 */
export function classifyPageMarginChromeLines<T extends MarginChromeLineInput>(
  lines: ReadonlyArray<T>,
  context?: MarginChromeContext
): Set<number> {
  const chromeIndices = new Set<number>();
  if (lines.length === 0) return chromeIndices;

  let maxY2 = 0;
  for (const line of lines) {
    if (line.y2 > maxY2) maxY2 = line.y2;
  }
  const pageHeight =
    context?.pageHeight && context.pageHeight > 100
      ? context.pageHeight
      : Math.max(792, maxY2 + 36);

  const meta = lines.map((line, idx) => {
    const midY = (line.y1 + line.y2) * 0.5;
    const yFraction = Math.max(0, Math.min(1, 1 - midY / pageHeight));
    const font = Math.max(4, line.fontSize ?? Math.max(4, line.y2 - line.y1));
    const text = line.text.replace(/\s+/g, ' ').trim();
    return { idx, midY, yFraction, font, text };
  });

  // Always drop decorative divider rules anywhere on the page
  for (const m of meta) {
    if (m.text && DOTTED_DIVIDER_RE.test(m.text)) {
      chromeIndices.add(m.idx);
    }
  }

  // Sort top-to-bottom (ascending yFraction / descending midY)
  const topToBottom = [...meta].sort((a, b) => b.midY - a.midY);

  const interiorBody = topToBottom.filter(
    (m) => m.yFraction >= 0.105 && m.yFraction <= 0.895 && m.text.length >= 16
  );
  const fontPool =
    interiorBody.length > 0
      ? interiorBody
      : topToBottom.filter((m) => m.text.length >= 16);
  const fontSamples = (fontPool.length > 0 ? fontPool : topToBottom)
    .map((m) => m.font)
    .sort((a, b) => a - b);
  const medianBodyFont =
    fontSamples.length > 0 ? fontSamples[Math.floor(fontSamples.length * 0.5)] : 10.5;

  const lineSteps: number[] = [];
  for (let i = 1; i < interiorBody.length; i++) {
    const step = interiorBody[i - 1].midY - interiorBody[i].midY;
    if (step > 4 && step < medianBodyFont * 2.6) {
      lineSteps.push(step);
    }
  }
  lineSteps.sort((a, b) => a - b);
  const medianLineStep =
    lineSteps.length > 0
      ? lineSteps[Math.floor(lineSteps.length * 0.5)]
      : medianBodyFont * 1.35;

  const bookTokens = extractSignificantTokens(context?.bookTitle);
  const topicTokens = extractSignificantTokens(context?.topicTitle);

  const isEdgeChromeCandidate = (
    m: (typeof meta)[number],
    edge: 'top' | 'bottom',
    inwardGap: number
  ): boolean => {
    const text = m.text;
    if (!text) return false;
    if (chromeIndices.has(m.idx)) return true;

    const yf = m.yFraction;
    const inExtendedEdge = edge === 'top' ? yf <= 0.115 : yf >= 0.885;
    if (!inExtendedEdge) return false;

    // 1. Publisher watermarks / copyright / download stamps / ISBN / URLs in margin band
    if (text.length <= 160 && WATERMARK_RE.test(text)) {
      return true;
    }
    if ((edge === 'top' ? yf <= 0.095 : yf >= 0.905) && text.length <= 120 && URL_RE.test(text)) {
      return true;
    }

    const inChromeBand = edge === 'top' ? yf <= 0.095 : yf >= 0.905;
    if (!inChromeBand) return false;

    // 2. Bare, Roman, decorated, or "Page N" page numbers
    if (
      BARE_PAGE_NUM_RE.test(text) ||
      LABELED_PAGE_NUM_RE.test(text) ||
      DECORATED_PAGE_NUM_RE.test(text)
    ) {
      return true;
    }
    if ((edge === 'top' ? yf <= 0.088 : yf >= 0.912) && ROMAN_PAGE_NUM_RE.test(text)) {
      return true;
    }

    // Protect large genuine chapter/section headings (unless caught by watermark/page-num above)
    if (m.font >= medianBodyFont * 1.16) {
      return false;
    }

    // Protect clear mid-sentence continuations unless explicitly matched as footer/watermark above
    if (/[,;\-]$/.test(text) || /^[a-z]/.test(text)) {
      return false;
    }

    // 3. Running title paired with a flanking page number (e.g. "412  Miller's Anesthesia" or "Chapter 3  42")
    if (
      (edge === 'top' ? yf <= 0.092 : yf >= 0.908) &&
      text.length <= 100 &&
      m.font <= medianBodyFont * 1.12 &&
      FLANKING_PAGE_NUM_RE.test(text) &&
      !/^\d{1,2}\.\s+[A-Z]/.test(text) &&
      !BODY_NUM_FALSE_POSITIVE_RE.test(text)
    ) {
      return true;
    }

    const inOuterBand = edge === 'top' ? yf <= 0.088 : yf >= 0.912;
    if (!inOuterBand) return false;

    // 4. Edge-band match against current book title or running section/chapter title
    if (text.length <= 105 && m.font <= medianBodyFont * 1.08) {
      if (
        lineMatchesTitleTokens(text, bookTokens) ||
        lineMatchesTitleTokens(text, topicTokens)
      ) {
        return true;
      }
      if (
        RUNNING_LABEL_PREFIX_RE.test(text) &&
        ((edge === 'top' ? yf <= 0.075 : yf >= 0.925) || inwardGap >= medianLineStep * 1.18)
      ) {
        return true;
      }
    }

    // 5. Smaller typography running header/footer cleanly gapped from body text
    if (
      text.length <= 90 &&
      m.font <= medianBodyFont * 0.92 &&
      ((edge === 'top' ? yf <= 0.062 : yf >= 0.938) || inwardGap >= medianLineStep * 1.12)
    ) {
      return true;
    }

    // 6. Very outermost short non-sentence header/footer separated from body prose
    const isOuterMargin = edge === 'top' ? yf <= 0.062 : yf >= 0.938;
    const isIsolatedFromBody =
      interiorBody.length === 0 || inwardGap >= medianLineStep * 1.24;
    if (
      isOuterMargin &&
      isIsolatedFromBody &&
      text.length <= 72 &&
      m.font <= medianBodyFont * 1.05 &&
      !/[.?!]$/.test(text)
    ) {
      return true;
    }

    return false;
  };

  // Walk strictly inward from top edge, stopping at first real body line
  for (let i = 0; i < topToBottom.length; i++) {
    const cur = topToBottom[i];
    if (cur.yFraction > 0.115) break;
    const next = i + 1 < topToBottom.length ? topToBottom[i + 1] : null;
    const inwardGap = next ? cur.midY - next.midY : Number.POSITIVE_INFINITY;
    if (isEdgeChromeCandidate(cur, 'top', inwardGap)) {
      chromeIndices.add(cur.idx);
    } else {
      break;
    }
  }

  // Walk strictly inward from bottom edge, stopping at first real body line
  for (let i = topToBottom.length - 1; i >= 0; i--) {
    const cur = topToBottom[i];
    if (cur.yFraction < 0.885) break;
    const prev = i - 1 >= 0 ? topToBottom[i - 1] : null;
    const inwardGap = prev ? prev.midY - cur.midY : Number.POSITIVE_INFINITY;
    if (isEdgeChromeCandidate(cur, 'bottom', inwardGap)) {
      chromeIndices.add(cur.idx);
    } else {
      break;
    }
  }

  return chromeIndices;
}
