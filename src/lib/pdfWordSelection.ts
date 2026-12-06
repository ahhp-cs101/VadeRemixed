import type { PdfRect } from '../types/vade';
import type { PositionedPdfTextItem } from './pdfTextExtract';
import { normalizeHighlightRects } from './annotationGeometry';
import { classifyPageMarginChromeLines } from './pdfMarginChrome';

/**
 * A word-level token in unscaled PDF user-space coordinates (origin bottom-left),
 * sorted into natural reading order (respecting 2-column medical textbook gutters).
 */
export interface IndexedPdfWord {
  index: number;
  text: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** 0 = full-width/single-column, 1 = left column, 2 = right column */
  column: 0 | 1 | 2;
  lineIndex: number;
  /** True for page body text/headings; false for top/bottom running headers, footers, page numbers, watermarks */
  isBodyContent?: boolean;
}

export interface PdfWordIndexOptions {
  pdfHeight?: number;
  bookTitle?: string;
  topicTitle?: string;
}

export interface SelectionHandleAnchor {
  /** PDF user-space X coordinate of the handle caret edge */
  x: number;
  /** PDF user-space top Y (higher value = higher on page) */
  yTop: number;
  /** PDF user-space bottom Y (lower value = lower on page) */
  yBottom: number;
}

export interface CustomWordSelectionResult {
  startIndex: number;
  endIndex: number;
  text: string;
  rects: PdfRect[];
  startHandle: SelectionHandleAnchor;
  endHandle: SelectionHandleAnchor;
}

interface RawWordBox {
  text: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  fontHeight: number;
  isBodyContent?: boolean;
}

interface WordLine {
  words: RawWordBox[];
  midY: number;
  y1: number;
  y2: number;
  x1: number;
  x2: number;
  column: 0 | 1 | 2;
}

/**
 * Approximate proportional glyph advance widths for standard serif/sans textbook fonts
 * (Times, Helvetica, Sabon, Garamond). Scaling cumulative weights onto PDF.js's exact
 * `rawItem.width` snaps per-word highlight quads tightly onto printed glyphs.
 */
export function estimateCharAdvanceWeight(ch: string): number {
  if (ch === ' ' || ch === '\u00A0') return 0.28;
  if (ch === 'i' || ch === 'l' || ch === 'I' || ch === '.' || ch === ',' || ch === ':' || ch === ';' || ch === '\'' || ch === '!' || ch === '|') {
    return 0.30;
  }
  if (ch === 'f' || ch === 'j' || ch === 'r' || ch === 't' || ch === '(' || ch === ')' || ch === '[' || ch === ']' || ch === '-' || ch === '/') {
    return 0.38;
  }
  if (ch === 'm' || ch === 'w') return 0.80;
  if (ch === 'M' || ch === 'W' || ch === '—' || ch === '%') return 0.92;
  if (ch >= 'A' && ch <= 'Z') return 0.72;
  return 0.52;
}

/**
 * Splits multi-word PDF.js text runs into proportional per-word bounding boxes,
 * then merges kerning-split sub-word fragments (e.g. "Suga" + "mmadex") that touch
 * on the same baseline without whitespace.
 */
function extractRawWordBoxes(items: PositionedPdfTextItem[]): RawWordBox[] {
  const splitBoxes: RawWordBox[] = [];

  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    const rawStr = item.str;
    const totalLen = rawStr.length;
    const spanX1 = Math.min(item.x1, item.x2);
    const spanX2 = Math.max(item.x1, item.x2);
    const spanY1 = Math.min(item.y1, item.y2);
    const spanY2 = Math.max(item.y1, item.y2);
    const spanW = Math.max(1, spanX2 - spanX1);
    const fontHeight = Math.max(4, spanY2 - spanY1);

    const cumWeights = new Float64Array(totalLen + 1);
    for (let i = 0; i < totalLen; i++) {
      cumWeights[i + 1] = cumWeights[i] + estimateCharAdvanceWeight(rawStr[i]);
    }
    const totalWeight = cumWeights[totalLen] || 1;

    const tokenRx = /\S+/g;
    let match: RegExpExecArray | null;
    while ((match = tokenRx.exec(rawStr)) !== null) {
      const token = match[0];
      const startFrac = cumWeights[match.index] / totalWeight;
      const endFrac = cumWeights[match.index + token.length] / totalWeight;
      const wx1 = spanX1 + spanW * startFrac;
      const wx2 = Math.max(wx1 + 1.5, spanX1 + spanW * endFrac);
      splitBoxes.push({
        text: token,
        x1: wx1,
        y1: spanY1,
        x2: wx2,
        y2: spanY2,
        fontHeight,
      });
    }
  }

  if (splitBoxes.length <= 1) return splitBoxes;

  // Sort roughly by line (top-to-bottom) then left-to-right to merge touching kerning fragments
  splitBoxes.sort((a, b) => {
    const aMidY = (a.y1 + a.y2) / 2;
    const bMidY = (b.y1 + b.y2) / 2;
    const lineTol = Math.max(3, Math.min(a.fontHeight, b.fontHeight) * 0.45);
    if (Math.abs(aMidY - bMidY) > lineTol) return bMidY - aMidY;
    return a.x1 - b.x1;
  });

  const merged: RawWordBox[] = [splitBoxes[0]];
  for (let i = 1; i < splitBoxes.length; i++) {
    const cur = splitBoxes[i];
    const prev = merged[merged.length - 1];
    const prevMidY = (prev.y1 + prev.y2) / 2;
    const curMidY = (cur.y1 + cur.y2) / 2;
    const minH = Math.min(prev.fontHeight, cur.fontHeight);
    const sameBaseline = Math.abs(curMidY - prevMidY) <= Math.max(2.5, minH * 0.42);
    const gap = cur.x1 - prev.x2;
    // Kerning split threshold: touching or slightly overlapping horizontally on same baseline
    const isKerningJoin = sameBaseline && gap >= -minH * 0.25 && gap <= Math.max(0.9, minH * 0.14);

    if (isKerningJoin) {
      merged[merged.length - 1] = {
        text: prev.text + cur.text,
        x1: Math.min(prev.x1, cur.x1),
        y1: Math.min(prev.y1, cur.y1),
        x2: Math.max(prev.x2, cur.x2),
        y2: Math.max(prev.y2, cur.y2),
        fontHeight: Math.max(prev.fontHeight, cur.fontHeight),
      };
    } else {
      merged.push(cur);
    }
  }

  return merged;
}

/**
 * Detects whether a PDF page uses a 2-column layout (common in medical textbooks like
 * Miller's, Barash, Harrison's, Sabiston) and returns the gutter X coordinate in PDF points.
 */
export function detectTwoColumnGutterX(
  words: RawWordBox[],
  pdfWidth: number
): number | null {
  if (words.length < 16 || pdfWidth < 200) return null;

  const bodyWords = words.filter((w) => w.x2 - w.x1 < pdfWidth * 0.46);
  if (bodyWords.length < 14) return null;

  // Group body words into horizontal bands first so a single full-width chapter heading
  // never distorts or steals the gutter away from the true 2-column whitespace corridor.
  const lineBuckets = new Map<number, RawWordBox[]>();
  for (const w of bodyWords) {
    const yBucket = Math.round(((w.y1 + w.y2) / 2) / 9);
    const bucket = lineBuckets.get(yBucket);
    if (bucket) {
      bucket.push(w);
    } else {
      lineBuckets.set(yBucket, [w]);
    }
  }
  const lines = Array.from(lineBuckets.values());
  if (lines.length < 4) return null;

  // Compute median intra-line word gap & font height so narrow gutters (~7-10pt) stand out
  // clearly against normal ~2.5-4pt inter-word spaces without false positives on single-column prose.
  const intraGaps: number[] = [];
  let fontHSum = 0;
  for (const lineWords of lines) {
    lineWords.sort((a, b) => a.x1 - b.x1);
    for (let i = 0; i < lineWords.length; i++) {
      fontHSum += lineWords[i].fontHeight;
      if (i > 0) {
        const g = lineWords[i].x1 - lineWords[i - 1].x2;
        if (g > 0.5 && g < pdfWidth * 0.12) {
          intraGaps.push(g);
        }
      }
    }
  }
  intraGaps.sort((a, b) => a - b);
  const medianWordGap =
    intraGaps.length > 0 ? intraGaps[Math.floor(intraGaps.length * 0.5)] : 3.2;
  const avgFontH = fontHSum / Math.max(1, bodyWords.length);
  const minColumnGapPt = Math.max(6.2, Math.min(10, Math.max(avgFontH * 0.58, medianWordGap * 1.65)));
  const minHalfGutterPt = 1.8;

  // Build fine candidate X grid (0.25% steps = ~1.5pt on 612pt page) plus exact large-gap midpoints
  const candidateXs: number[] = [];
  for (let frac = 0.38; frac <= 0.6201; frac += 0.0025) {
    candidateXs.push(pdfWidth * frac);
  }
  for (const lineWords of lines) {
    for (let i = 1; i < lineWords.length; i++) {
      const gap = lineWords[i].x1 - lineWords[i - 1].x2;
      if (gap >= minColumnGapPt) {
        const mid = (lineWords[i - 1].x2 + lineWords[i].x1) * 0.5;
        if (mid >= pdfWidth * 0.36 && mid <= pdfWidth * 0.64) {
          candidateXs.push(mid);
        }
      }
    }
  }

  let bestGutter: number | null = null;
  let bestScore = -1;

  for (const gx of candidateXs) {
    let pairedLines = 0;
    let singleSideLines = 0;
    let straddlingLines = 0;
    let minClearance = Number.POSITIVE_INFINITY;
    let minGapAcrossGutter = Number.POSITIVE_INFINITY;
    let gapSum = 0;

    for (const lineWords of lines) {
      let leftMaxX2 = Number.NEGATIVE_INFINITY;
      let rightMinX1 = Number.POSITIVE_INFINITY;
      let lineStraddles = false;

      for (const w of lineWords) {
        if (w.x2 <= gx - minHalfGutterPt) {
          if (w.x2 > leftMaxX2) leftMaxX2 = w.x2;
        } else if (w.x1 >= gx + minHalfGutterPt) {
          if (w.x1 < rightMinX1) rightMinX1 = w.x1;
        } else {
          lineStraddles = true;
          break;
        }
      }

      if (lineStraddles) {
        straddlingLines += 1;
      } else if (Number.isFinite(leftMaxX2) && Number.isFinite(rightMinX1)) {
        const gap = rightMinX1 - leftMaxX2;
        if (gap >= minColumnGapPt) {
          pairedLines += 1;
          gapSum += gap;
          if (gap < minGapAcrossGutter) minGapAcrossGutter = gap;
          const clearance = Math.min(gx - leftMaxX2, rightMinX1 - gx);
          if (clearance < minClearance) minClearance = clearance;
        } else {
          // A narrow space smaller than minColumnGapPt right across gx indicates continuous prose
          straddlingLines += 1;
        }
      } else if (Number.isFinite(leftMaxX2) || Number.isFinite(rightMinX1)) {
        singleSideLines += 1;
      }
    }

    const totalEvaluated = pairedLines + singleSideLines + straddlingLines;
    const straddleRatio = straddlingLines / Math.max(1, totalEvaluated);
    const minPairedRequired = lines.length >= 6 ? 4 : 3;
    const avgGap = pairedLines > 0 ? gapSum / pairedLines : 0;

    if (
      pairedLines >= minPairedRequired &&
      straddleRatio <= 0.25 &&
      avgGap >= Math.max(minColumnGapPt, medianWordGap * 1.75)
    ) {
      const effectiveClearance = Number.isFinite(minClearance) ? Math.min(minClearance, 40) : 0;
      const frac = gx / pdfWidth;
      const centerBias = 1 - Math.abs(frac - 0.5) * 3.5;
      const score =
        pairedLines * 14 -
        straddlingLines * 8 +
        effectiveClearance * 0.75 +
        Math.min(minGapAcrossGutter, 36) * 0.35 +
        centerBias * 2;
      if (score > bestScore) {
        bestScore = score;
        bestGutter = gx;
      }
    }
  }

  return bestGutter;
}

/**
 * Groups words within a single column (or single-column page) into horizontal lines,
 * ordered top-to-bottom (descending PDF Y) and left-to-right within each line.
 */
function groupWordsIntoLines(words: RawWordBox[], column: 0 | 1 | 2): WordLine[] {
  if (words.length === 0) return [];
  const sorted = [...words].sort((a, b) => (b.y1 + b.y2) / 2 - (a.y1 + a.y2) / 2 || a.x1 - b.x1);
  const lines: WordLine[] = [];

  for (const w of sorted) {
    const midY = (w.y1 + w.y2) / 2;
    let targetLine: WordLine | null = null;
    for (const line of lines) {
      const lineH = Math.max(4, line.y2 - line.y1);
      const tol = Math.max(3.5, Math.min(lineH, w.fontHeight) * 0.55);
      if (Math.abs(midY - line.midY) <= tol) {
        targetLine = line;
        break;
      }
    }
    if (targetLine) {
      targetLine.words.push(w);
      targetLine.y1 = Math.min(targetLine.y1, w.y1);
      targetLine.y2 = Math.max(targetLine.y2, w.y2);
      targetLine.x1 = Math.min(targetLine.x1, w.x1);
      targetLine.x2 = Math.max(targetLine.x2, w.x2);
      targetLine.midY = (targetLine.y1 + targetLine.y2) / 2;
    } else {
      lines.push({
        words: [w],
        midY,
        y1: w.y1,
        y2: w.y2,
        x1: w.x1,
        x2: w.x2,
        column,
      });
    }
  }

  for (const line of lines) {
    line.words.sort((a, b) => a.x1 - b.x1);
  }
  lines.sort((a, b) => b.midY - a.midY);
  return lines;
}

/**
 * Builds a complete reading-order word index for a PDF page from PDF.js `positionedItems`.
 * Automatically detects 2-column medical textbook layouts so word-by-word selection flows
 * cleanly down Column 1 before moving to Column 2 (preventing browser Range gutter-jumping).
 */
export function buildReadingOrderWords(
  items: PositionedPdfTextItem[],
  pdfWidth: number,
  options?: PdfWordIndexOptions
): IndexedPdfWord[] {
  const rawWords = extractRawWordBoxes(items);
  if (rawWords.length === 0) return [];

  // Pre-classify full-page horizontal baseline bands so split top/bottom margin lines
  // (e.g. left running book title + right page number) are evaluated together and tagged
  // non-destructively with `isBodyContent = false`.
  const preBaselineLines = groupWordsIntoLines(rawWords, 0);
  const chromeLineIndices = classifyPageMarginChromeLines(
    preBaselineLines.map((line) => ({
      y1: line.y1,
      y2: line.y2,
      text: line.words.map((w) => w.text).join(' '),
      fontSize:
        line.words.reduce((sum, w) => sum + w.fontHeight, 0) /
        Math.max(1, line.words.length),
    })),
    {
      pageHeight: options?.pdfHeight,
      bookTitle: options?.bookTitle,
      topicTitle: options?.topicTitle,
    }
  );
  for (let li = 0; li < preBaselineLines.length; li++) {
    const isChrome = chromeLineIndices.has(li);
    for (const w of preBaselineLines[li].words) {
      w.isBodyContent = !isChrome;
    }
  }

  const gutterSourceWords = rawWords.filter((w) => w.isBodyContent !== false);
  const gutterX = detectTwoColumnGutterX(
    gutterSourceWords.length >= 16 ? gutterSourceWords : rawWords,
    pdfWidth
  );
  const orderedLines: WordLine[] = [];

  if (gutterX === null) {
    orderedLines.push(...preBaselineLines);
  } else {
    // Use grouped full-page horizontal baselines to identify full-width titles/banners/captions
    const fullWidthBands: WordLine[] = [];
    const columnWords: RawWordBox[] = [];

    for (const line of preBaselineLines) {
      const crossesGutterWord = line.words.some((w) => w.x1 < gutterX - 2 && w.x2 > gutterX + 2);
      const hasLeft = line.words.some((w) => (w.x1 + w.x2) / 2 < gutterX);
      const hasRight = line.words.some((w) => (w.x1 + w.x2) / 2 >= gutterX);

      // Measure exact horizontal gap across gutterX on this baseline
      let gapAroundGutter = 0;
      if (hasLeft && hasRight && !crossesGutterWord) {
        let maxLeftX2 = -Infinity;
        let minRightX1 = Infinity;
        for (const w of line.words) {
          if ((w.x1 + w.x2) / 2 < gutterX) {
            if (w.x2 > maxLeftX2) maxLeftX2 = w.x2;
          } else {
            if (w.x1 < minRightX1) minRightX1 = w.x1;
          }
        }
        gapAroundGutter = minRightX1 - maxLeftX2;
      }

      const avgFontH =
        line.words.reduce((sum, w) => sum + w.fontHeight, 0) / Math.max(1, line.words.length);
      // Only treat a baseline as a full-width banner when a word physically spans the gutter
      // OR the gap across the gutter is a normal inter-word space (~<= 5pt), never a 6.5-10pt narrow column gutter.
      const normalSpaceThreshold = Math.min(5.5, Math.max(3.4, avgFontH * 0.44));
      const isFullWidthBanner =
        crossesGutterWord || (hasLeft && hasRight && gapAroundGutter < normalSpaceThreshold);

      if (isFullWidthBanner) {
        fullWidthBands.push({ ...line, column: 0 });
      } else {
        columnWords.push(...line.words);
      }
    }

    // Partition vertical Y intervals by full-width banners (top -> bottom)
    fullWidthBands.sort((a, b) => b.midY - a.midY);

    const pushTwoColumnBand = (bandWords: RawWordBox[]) => {
      if (bandWords.length === 0) return;
      const leftWords = bandWords.filter((w) => (w.x1 + w.x2) / 2 < gutterX);
      const rightWords = bandWords.filter((w) => (w.x1 + w.x2) / 2 >= gutterX);
      orderedLines.push(...groupWordsIntoLines(leftWords, 1));
      orderedLines.push(...groupWordsIntoLines(rightWords, 2));
    };

    let remaining = columnWords;
    for (const banner of fullWidthBands) {
      const aboveBanner: RawWordBox[] = [];
      const belowBanner: RawWordBox[] = [];
      for (const w of remaining) {
        if ((w.y1 + w.y2) / 2 > banner.midY) aboveBanner.push(w);
        else belowBanner.push(w);
      }
      pushTwoColumnBand(aboveBanner);
      orderedLines.push(banner);
      remaining = belowBanner;
    }
    pushTwoColumnBand(remaining);
  }

  const indexed: IndexedPdfWord[] = [];
  for (let lineIdx = 0; lineIdx < orderedLines.length; lineIdx++) {
    const line = orderedLines[lineIdx];
    for (const w of line.words) {
      indexed.push({
        index: indexed.length,
        text: w.text,
        x1: w.x1,
        y1: w.y1,
        x2: w.x2,
        y2: w.y2,
        column: line.column,
        lineIndex: lineIdx,
        isBodyContent: w.isBodyContent !== false,
      });
    }
  }

  return indexed;
}

/**
 * Hit-tests the nearest word at a PDF user-space point `(pdfX, pdfY)`.
 * Uses direct bounding-box containment first, then falls back to weighted distance
 * (slightly penalizing vertical jumps so horizontal handle drags stay on-line).
 */
export function hitTestWordAtPdfPoint(
  words: IndexedPdfWord[],
  pdfX: number,
  pdfY: number,
  options?: { maxDistancePt?: number; preferReadingEdge?: 'start' | 'end' }
): IndexedPdfWord | null {
  if (words.length === 0) return null;
  const maxDistancePt = options?.maxDistancePt ?? 30;

  // 1. Direct containment (with 2pt touch forgiveness)
  let containedBest: IndexedPdfWord | null = null;
  let containedDist = Infinity;
  for (const w of words) {
    if (pdfX >= w.x1 - 2 && pdfX <= w.x2 + 2 && pdfY >= w.y1 - 2 && pdfY <= w.y2 + 2) {
      const cx = (w.x1 + w.x2) / 2;
      const cy = (w.y1 + w.y2) / 2;
      const d = Math.hypot(pdfX - cx, pdfY - cy);
      if (d < containedDist) {
        containedDist = d;
        containedBest = w;
      }
    }
  }
  if (containedBest) return containedBest;

  // 2. Nearest bounding box distance with vertical bias so line tracking feels crisp
  let bestWord: IndexedPdfWord | null = null;
  let bestWeighted = Infinity;
  let bestEuclidean = Infinity;

  for (const w of words) {
    const dx = pdfX < w.x1 ? w.x1 - pdfX : pdfX > w.x2 ? pdfX - w.x2 : 0;
    const dy = pdfY < w.y1 ? w.y1 - pdfY : pdfY > w.y2 ? pdfY - w.y2 : 0;
    const euclidean = Math.hypot(dx, dy);
    const weighted = Math.hypot(dx, dy * 1.45);
    if (weighted < bestWeighted) {
      bestWeighted = weighted;
      bestEuclidean = euclidean;
      bestWord = w;
    }
  }

  if (!bestWord || bestEuclidean > maxDistancePt) return null;
  return bestWord;
}

/**
 * Computes the merged per-line highlight quads, clean de-hyphenated passage text,
 * and start/end drag handle anchors for a reading-order word range `[anchorIndex..focusIndex]`.
 * Automatically normalizes reversed ranges so dragging Start past End (or vice versa) is seamless.
 */
export function computeCustomSelectionDraft(
  words: IndexedPdfWord[],
  anchorIndex: number,
  focusIndex: number
): CustomWordSelectionResult | null {
  if (words.length === 0) return null;
  const clampedA = Math.max(0, Math.min(words.length - 1, anchorIndex));
  const clampedB = Math.max(0, Math.min(words.length - 1, focusIndex));
  const startIndex = Math.min(clampedA, clampedB);
  const endIndex = Math.max(clampedA, clampedB);

  const slice = words.slice(startIndex, endIndex + 1);
  if (slice.length === 0) return null;

  // Reconstruct clean clinical passage text with hyphenated line-wrap rejoining
  let text = '';
  let prev: IndexedPdfWord | null = null;
  for (const w of slice) {
    if (!prev) {
      text = w.text;
    } else if (w.lineIndex === prev.lineIndex && w.column === prev.column) {
      text += ' ' + w.text;
    } else if (
      text.endsWith('-') &&
      !text.endsWith(' -') &&
      /^[a-z]/.test(w.text)
    ) {
      // Rejoin soft line-break hyphenation (e.g. "bupiva-" + "caine" -> "bupivacaine")
      text = text.slice(0, -1) + w.text;
    } else {
      text += ' ' + w.text;
    }
    prev = w;
  }
  const cleanText = text.replace(/\s+/g, ' ').trim();
  if (!cleanText) return null;

  // Merge consecutive selected words on the same logical line & column into crisp quads
  const perLineRects: PdfRect[] = [];
  let curRect: PdfRect | null = null;
  let curLine = -1;
  let curCol: 0 | 1 | 2 = 0;

  for (const w of slice) {
    if (curRect && w.lineIndex === curLine && w.column === curCol) {
      curRect = {
        x1: Math.min(curRect.x1, w.x1),
        y1: Math.min(curRect.y1, w.y1),
        x2: Math.max(curRect.x2, w.x2),
        y2: Math.max(curRect.y2, w.y2),
      };
    } else {
      if (curRect) perLineRects.push(curRect);
      curRect = { x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2 };
      curLine = w.lineIndex;
      curCol = w.column;
    }
  }
  if (curRect) perLineRects.push(curRect);

  const rects = normalizeHighlightRects(perLineRects);
  if (rects.length === 0) return null;

  const first = slice[0];
  const last = slice[slice.length - 1];

  return {
    startIndex,
    endIndex,
    text: cleanText,
    rects,
    startHandle: {
      x: first.x1,
      yTop: first.y2,
      yBottom: first.y1,
    },
    endHandle: {
      x: last.x2,
      yTop: last.y2,
      yBottom: last.y1,
    },
  };
}

export interface WordLineBand {
  lineIndex: number;
  column: 0 | 1 | 2;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
  midY: number;
  startIdx: number;
  endIdx: number;
}

export interface PageWordSpatialIndex {
  words: IndexedPdfWord[];
  bands: WordLineBand[];
}

export interface SelectionPreviewGeometry {
  startIndex: number;
  endIndex: number;
  rects: PdfRect[];
  startHandle: SelectionHandleAnchor;
  endHandle: SelectionHandleAnchor;
}

/**
 * Builds a cached spatial line-band index on top of `buildReadingOrderWords`
 * so 60/120Hz handle dragging and 1-swipe highlighting test only 1-3 nearby lines (<0.05ms).
 */
export function buildPageWordSpatialIndex(
  items: PositionedPdfTextItem[],
  pdfWidth: number,
  options?: PdfWordIndexOptions
): PageWordSpatialIndex {
  const words = buildReadingOrderWords(items, pdfWidth, options);
  if (words.length === 0) return { words, bands: [] };

  const bands: WordLineBand[] = [];
  let cur: WordLineBand | null = null;

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (cur && cur.lineIndex === w.lineIndex && cur.column === w.column) {
      if (w.x1 < cur.x1) cur.x1 = w.x1;
      if (w.x2 > cur.x2) cur.x2 = w.x2;
      if (w.y1 < cur.y1) cur.y1 = w.y1;
      if (w.y2 > cur.y2) cur.y2 = w.y2;
      cur.midY = (cur.y1 + cur.y2) / 2;
      cur.endIdx = i;
    } else {
      if (cur) bands.push(cur);
      cur = {
        lineIndex: w.lineIndex,
        column: w.column,
        x1: w.x1,
        x2: w.x2,
        y1: w.y1,
        y2: w.y2,
        midY: (w.y1 + w.y2) / 2,
        startIdx: i,
        endIdx: i,
      };
    }
  }
  if (cur) bands.push(cur);
  return { words, bands };
}

/**
 * Fast band-pruned word hit-tester for 60/120Hz touch/pointer drag loops.
 * Produces identical nearest-word accuracy to `hitTestWordAtPdfPoint` while pruning
 * distant horizontal line bands before inspecting individual words.
 */
export function hitTestWordFast(
  index: PageWordSpatialIndex,
  pdfX: number,
  pdfY: number,
  options?: { maxDistancePt?: number }
): IndexedPdfWord | null {
  const { words, bands } = index;
  if (words.length === 0 || bands.length === 0) return null;
  const maxDistancePt = options?.maxDistancePt ?? 30;

  let containedBest: IndexedPdfWord | null = null;
  let containedDist = Infinity;

  // 1. Direct containment check restricted to bands overlapping pdfY +/- 2pt
  for (let b = 0; b < bands.length; b++) {
    const band = bands[b];
    if (pdfY < band.y1 - 2 || pdfY > band.y2 + 2) continue;
    if (pdfX < band.x1 - 2 || pdfX > band.x2 + 2) continue;
    for (let i = band.startIdx; i <= band.endIdx; i++) {
      const w = words[i];
      if (pdfX >= w.x1 - 2 && pdfX <= w.x2 + 2 && pdfY >= w.y1 - 2 && pdfY <= w.y2 + 2) {
        const cx = (w.x1 + w.x2) * 0.5;
        const cy = (w.y1 + w.y2) * 0.5;
        const d = Math.hypot(pdfX - cx, pdfY - cy);
        if (d < containedDist) {
          containedDist = d;
          containedBest = w;
        }
      }
    }
  }
  if (containedBest) return containedBest;

  // 2. Vertically biased nearest-word search with band lower-bound pruning
  let bestWord: IndexedPdfWord | null = null;
  let bestWeighted = Infinity;
  let bestEuclidean = Infinity;

  for (let b = 0; b < bands.length; b++) {
    const band = bands[b];
    const bandDy = pdfY < band.y1 ? band.y1 - pdfY : pdfY > band.y2 ? pdfY - band.y2 : 0;
    if (bandDy > maxDistancePt || bandDy * 1.45 >= bestWeighted) continue;

    const bandDx = pdfX < band.x1 ? band.x1 - pdfX : pdfX > band.x2 ? pdfX - band.x2 : 0;
    if (bandDx > maxDistancePt) continue;
    if (Math.hypot(bandDx, bandDy * 1.45) >= bestWeighted) continue;

    for (let i = band.startIdx; i <= band.endIdx; i++) {
      const w = words[i];
      const dx = pdfX < w.x1 ? w.x1 - pdfX : pdfX > w.x2 ? pdfX - w.x2 : 0;
      const dy = pdfY < w.y1 ? w.y1 - pdfY : pdfY > w.y2 ? pdfY - w.y2 : 0;
      const weighted = Math.hypot(dx, dy * 1.45);
      if (weighted < bestWeighted) {
        const euclidean = Math.hypot(dx, dy);
        bestWeighted = weighted;
        bestEuclidean = euclidean;
        bestWord = w;
      }
    }
  }

  if (!bestWord || bestEuclidean > maxDistancePt) return null;
  return bestWord;
}

/**
 * Lightweight zero-string-allocation geometry calculator for 60/120fps drag frames.
 * Only builds merged per-line quads + handle anchors; text extraction runs once on release.
 */
export function computeSelectionPreviewGeometry(
  words: IndexedPdfWord[],
  anchorIndex: number,
  focusIndex: number
): SelectionPreviewGeometry | null {
  if (words.length === 0) return null;
  const maxIdx = words.length - 1;
  const a = anchorIndex < 0 ? 0 : anchorIndex > maxIdx ? maxIdx : anchorIndex;
  const b = focusIndex < 0 ? 0 : focusIndex > maxIdx ? maxIdx : focusIndex;
  const startIndex = a <= b ? a : b;
  const endIndex = a <= b ? b : a;

  const rects: PdfRect[] = [];
  let curX1 = 0;
  let curY1 = 0;
  let curX2 = 0;
  let curY2 = 0;
  let curLine = -1;
  let curCol: 0 | 1 | 2 = 0;
  let hasCur = false;

  for (let i = startIndex; i <= endIndex; i++) {
    const w = words[i];
    if (hasCur && w.lineIndex === curLine && w.column === curCol) {
      if (w.x1 < curX1) curX1 = w.x1;
      if (w.y1 < curY1) curY1 = w.y1;
      if (w.x2 > curX2) curX2 = w.x2;
      if (w.y2 > curY2) curY2 = w.y2;
    } else {
      if (hasCur) {
        rects.push({ x1: curX1, y1: curY1, x2: curX2, y2: curY2 });
      }
      curX1 = w.x1;
      curY1 = w.y1;
      curX2 = w.x2;
      curY2 = w.y2;
      curLine = w.lineIndex;
      curCol = w.column;
      hasCur = true;
    }
  }
  if (hasCur) {
    rects.push({ x1: curX1, y1: curY1, x2: curX2, y2: curY2 });
  }
  if (rects.length === 0) return null;

  const first = words[startIndex];
  const last = words[endIndex];
  return {
    startIndex,
    endIndex,
    rects,
    startHandle: {
      x: first.x1,
      yTop: first.y2,
      yBottom: first.y1,
    },
    endHandle: {
      x: last.x2,
      yTop: last.y2,
      yBottom: last.y1,
    },
  };
}

/**
 * Computes a clamped vertical grab offset (handle line midpoint minus initial finger Y)
 * so grabbing a teardrop knob below the baseline keeps the selection caret glued 1:1 to
 * the thumb with zero downward jump.
 */
export function computeGrabOffsetY(
  handleAnchorClientY: number,
  pointerClientY: number,
  maxOffsetPx = 42
): number {
  const raw = handleAnchorClientY - pointerClientY;
  if (!Number.isFinite(raw)) return 0;
  return Math.max(-maxOffsetPx, Math.min(maxOffsetPx, raw));
}

