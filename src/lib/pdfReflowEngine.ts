import type { HighlightColor } from '../types/vade';
import { splitTextIntoWordTokens } from './bionicReading';
import { classifyPageMarginChromeLines } from './pdfMarginChrome';

export interface ReflowExtractionOptions {
  bookTitle?: string;
  topicTitle?: string;
}

/** Positioned text span extracted from a PDF page (origin bottom-left in PDF points). */
export interface PositionedSpan {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  fontName?: string;
  fontKey?: string;
  spaceBefore?: boolean;
}

export interface PositionedPageInput {
  pageNumber: number;
  pageWidth: number;
  pageHeight: number;
  spans: PositionedSpan[];
  viewBoxOffsetX?: number;
  viewBoxOffsetY?: number;
}

export type ReflowBlockKind = 'heading' | 'paragraph' | 'list-item' | 'callout' | 'figure' | 'table';
export type ReflowMediaKind = 'figure' | 'table';

export interface ReflowPdfRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface ReflowVectorPrimitive extends ReflowPdfRect {
  /** True for thin horizontal/vertical rules or divider strokes */
  isRule?: boolean;
}

export interface ReflowInlineSpan {
  text: string;
  bold?: boolean;
  italic?: boolean;
}

export interface ReflowInlineAnnotation {
  id: string;
  kind: 'highlight' | 'underline' | 'note' | 'ink';
  color: HighlightColor;
  selectedText?: string;
  noteText?: string;
}

export interface AnnotatedReflowSegment {
  text: string;
  bold?: boolean;
  italic?: boolean;
  annotation?: ReflowInlineAnnotation;
  /** True on the final segment of an annotation that has a clinical note */
  showNoteIcon?: boolean;
}

export interface ReflowFigureInput {
  id: string;
  pageNumber: number;
  /** Semantic type of visual snapshot */
  kind?: ReflowMediaKind;
  /** Top edge in normalized 0..1 page coordinates (0 = top of page, 1 = bottom) */
  yFraction: number;
  width: number;
  height: number;
  dataUrl: string;
  caption?: string;
  /** Exact PDF page coordinates (bottom-left origin) for on-demand high-DPI lightbox re-render */
  pdfRect?: ReflowPdfRect;
  /** When true, text spans inside pdfRect are omitted from flattened prose to prevent duplication */
  suppressText?: boolean;
}

export interface ReflowBlock {
  id: string;
  pageNumber: number;
  kind: ReflowBlockKind;
  headingLevel?: 1 | 2 | 3;
  text: string;
  runs?: ReflowInlineSpan[];
  yFraction: number;
  figure?: ReflowFigureInput;
}

export interface ClassifiedVisualRegion {
  rect: ReflowPdfRect;
  kind: ReflowMediaKind;
  caption?: string;
  suppressText: boolean;
}

interface ReflowLine {
  yPdf: number;
  yFraction: number;
  xLeft: number;
  xRight: number;
  fontSize: number;
  text: string;
  runs: ReflowInlineSpan[];
  isBold: boolean;
  isItalic: boolean;
  dominantFontKey?: string;
  column: 'full' | 'left' | 'right';
  spans: PositionedSpan[];
}

interface SpanRow {
  yAvg: number;
  yMin: number;
  yMax: number;
  xMin: number;
  xMax: number;
  maxFont: number;
  text: string;
  spans: PositionedSpan[];
  cells: Array<{ x1: number; x2: number; text: string }>;
}

const TABLE_CAPTION_RE = /^\s*(?:table|tab\.?|box)\s+\d+(?:[.-]\d+)?(?:[a-z])?(?:[:.\s\-–—]|$)/i;
const FIGURE_CAPTION_RE =
  /^\s*(?:figure|fig\.?|algorithm|diagram|flowchart|chart|scheme|ecg|graph)\s+\d*(?:[.-]\d+)?(?:[a-z])?(?:[:.\s\-–—]|$)/i;
const DOTTED_LEADER_RE = /^[.\u00B7\u2022…_\-–—\s'`,:;]{6,}$/;

/**
 * Expands Unicode typographic ligatures (ff, fi, fl, ffi, ffl, st) and non-breaking spaces
 * commonly emitted by Cambridge, Elsevier, and LaTeX medical PDFs.
 */
export function normalizePdfTextLigatures(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/\uFB00/g, 'ff')
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/\uFB05/g, 'st')
    .replace(/\uFB06/g, 'st')
    .replace(/\u00A0/g, ' ')
    .replace(/\u00AD/g, '');
}

function getEffectiveSpanWidth(sp: PositionedSpan, textLen?: number): number {
  if (typeof sp.width === 'number' && Number.isFinite(sp.width) && sp.width > 0) {
    return sp.width;
  }
  const len = textLen ?? normalizePdfTextLigatures(sp.str).trim().length;
  return Math.max(sp.fontSize * 0.35, len * sp.fontSize * 0.45);
}

function isFontBold(fontName?: string): boolean {
  return Boolean(fontName && /bold|black|heavy|demi|semibold|medi/i.test(fontName));
}

function isFontItalic(fontName?: string): boolean {
  return Boolean(fontName && /italic|oblique|slant/i.test(fontName));
}

function resolveSpanFontKey(sp: PositionedSpan): string | undefined {
  if (sp.fontKey && sp.fontKey.trim()) return sp.fontKey.trim();
  if (!sp.fontName) return undefined;
  const firstToken = sp.fontName.trim().split(/\s+/)[0];
  return firstToken || undefined;
}

function normalizeInlineRuns(runs: ReflowInlineSpan[]): ReflowInlineSpan[] {
  const merged: ReflowInlineSpan[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && Boolean(prev.bold) === Boolean(run.bold) && Boolean(prev.italic) === Boolean(run.italic)) {
      prev.text += run.text;
    } else {
      merged.push({ ...run });
    }
  }
  return merged;
}

function clampRect(r: ReflowPdfRect, pageWidth: number, pageHeight: number): ReflowPdfRect {
  const x1 = Math.max(0, Math.min(pageWidth, Math.min(r.x1, r.x2)));
  const x2 = Math.max(0, Math.min(pageWidth, Math.max(r.x1, r.x2)));
  const y1 = Math.max(0, Math.min(pageHeight, Math.min(r.y1, r.y2)));
  const y2 = Math.max(0, Math.min(pageHeight, Math.max(r.y1, r.y2)));
  return { x1, y1, x2, y2 };
}

function rectsOverlapOrNear(a: ReflowPdfRect, b: ReflowPdfRect, pad: number): boolean {
  return (
    a.x1 <= b.x2 + pad &&
    a.x2 >= b.x1 - pad &&
    a.y1 <= b.y2 + pad &&
    a.y2 >= b.y1 - pad
  );
}

function unionRects(a: ReflowPdfRect, b: ReflowPdfRect): ReflowPdfRect {
  return {
    x1: Math.min(a.x1, b.x1),
    y1: Math.min(a.y1, b.y1),
    x2: Math.max(a.x2, b.x2),
    y2: Math.max(a.y2, b.y2),
  };
}

function spanCenterInRect(sp: PositionedSpan, rect: ReflowPdfRect, margin = 2): boolean {
  const w = Math.max(sp.width, sp.str.trim().length * sp.fontSize * 0.42);
  const cx = sp.x + w * 0.5;
  const cy = sp.y + sp.fontSize * 0.35;
  return (
    cx >= rect.x1 - margin &&
    cx <= rect.x2 + margin &&
    cy >= rect.y1 - margin &&
    cy <= rect.y2 + margin
  );
}

function groupSpansIntoRows(spans: PositionedSpan[]): SpanRow[] {
  const valid = spans.filter((s) => normalizePdfTextLigatures(s.str).trim().length > 0);
  if (valid.length === 0) return [];
  const sorted = [...valid].sort((a, b) => b.y - a.y || a.x - b.x);
  const rawGroups: PositionedSpan[][] = [];

  for (const sp of sorted) {
    const last = rawGroups[rawGroups.length - 1];
    const tol = Math.max(3.2, sp.fontSize * 0.45);
    if (last && Math.abs(last[0].y - sp.y) <= tol) {
      last.push(sp);
    } else {
      rawGroups.push([sp]);
    }
  }

  const rows: SpanRow[] = [];
  for (const group of rawGroups) {
    group.sort((a, b) => a.x - b.x);
    const cells: Array<{ x1: number; x2: number; text: string }> = [];
    let fullText = '';
    let maxFont = 0;
    let prevRight: number | null = null;

    for (const sp of group) {
      const clean = normalizePdfTextLigatures(sp.str).replace(/\s+/g, ' ').trim();
      if (!clean) continue;
      const estW = getEffectiveSpanWidth(sp, clean.length);
      const spRight = sp.x + estW;
      maxFont = Math.max(maxFont, sp.fontSize);

      const gap = prevRight !== null ? sp.x - prevRight : 0;
      const isCellBreak = prevRight !== null && gap >= Math.max(18, sp.fontSize * 1.9);

      if (cells.length === 0 || isCellBreak) {
        cells.push({ x1: sp.x, x2: spRight, text: clean });
      } else {
        const cur = cells[cells.length - 1];
        const needSpace = Boolean(sp.spaceBefore) || gap > Math.max(1.0, sp.fontSize * 0.12);
        cur.text = needSpace ? `${cur.text} ${clean}` : `${cur.text}${clean}`;
        cur.x2 = Math.max(cur.x2, spRight);
      }

      if (fullText) {
        const needSpace = Boolean(sp.spaceBefore) || gap > Math.max(1.0, sp.fontSize * 0.12);
        fullText += needSpace ? ` ${clean}` : clean;
      } else {
        fullText = clean;
      }
      prevRight = spRight;
    }

    if (cells.length === 0) continue;
    const yAvg = group.reduce((sum, g) => sum + g.y, 0) / group.length;
    const yMin = Math.min(...group.map((g) => g.y - g.fontSize * 0.25));
    const yMax = Math.max(...group.map((g) => g.y + g.fontSize * 0.95));
    rows.push({
      yAvg,
      yMin,
      yMax,
      xMin: cells[0].x1,
      xMax: cells[cells.length - 1].x2,
      maxFont: maxFont || 10,
      text: fullText.replace(/\s+/g, ' ').trim(),
      spans: group,
      cells,
    });
  }
  return rows;
}

/**
 * Detects borderless or minimal-rule multi-column clinical tables purely from positioned text spans.
 * Carefully distinguishes structured tables (e.g. dosing regimens, lab reference grids) from
 * ordinary 2-column textbook body prose.
 */
export function detectTabularRegionsFromSpans(
  page: PositionedPageInput
): Array<{ rect: ReflowPdfRect; caption?: string }> {
  const { pageWidth, pageHeight, spans } = page;
  if (pageWidth <= 0 || pageHeight <= 0 || spans.length < 4) return [];

  const rows = groupSpansIntoRows(spans).filter((r) => {
    const yFrac = 1 - r.yAvg / pageHeight;
    return yFrac >= 0.055 && yFrac <= 0.945;
  });
  if (rows.length < 2) return [];

  // Guard against misclassifying a standard 2-column textbook page as one giant table:
  // In 2-column prose, both halves contain long running prose sentences (> 36 chars per side).
  const isLikelyTwoColumnProseRow = (row: SpanRow): boolean => {
    if (row.cells.length !== 2) return false;
    const [c0, c1] = row.cells;
    const c0Words = c0.text.split(/\s+/).filter(Boolean).length;
    const c1Words = c1.text.split(/\s+/).filter(Boolean).length;
    const mid = pageWidth * 0.5;
    const symmetricHalves = c0.x1 < mid * 0.45 && c0.x2 > mid * 0.82 && c1.x1 > mid * 0.95 && c1.x2 > pageWidth * 0.8;
    return symmetricHalves && c0Words >= 6 && c1Words >= 6 && c0.text.length >= 36 && c1.text.length >= 36;
  };

  const results: Array<{ rect: ReflowPdfRect; caption?: string }> = [];
  let i = 0;

  while (i < rows.length) {
    let captionRow: SpanRow | null = null;
    let startIdx = i;

    if (TABLE_CAPTION_RE.test(rows[i].text) && i + 1 < rows.length) {
      captionRow = rows[i];
      startIdx = i + 1;
    }

    const firstRow = rows[startIdx];
    if (!firstRow || firstRow.cells.length < 2 || isLikelyTwoColumnProseRow(firstRow)) {
      i++;
      continue;
    }

    // Collect contiguous tabular rows with consistent vertical spacing & aligned columns
    const run: SpanRow[] = [firstRow];
    let j = startIdx + 1;
    while (j < rows.length) {
      const prev = run[run.length - 1];
      const cur = rows[j];
      const vGap = prev.yAvg - cur.yAvg;
      if (vGap < 0 || vGap > Math.max(36, prev.maxFont * 3.4)) break;
      if (cur.cells.length < 2 || isLikelyTwoColumnProseRow(cur)) break;

      // Check that at least 2 column start positions align reasonably with the first row or previous row
      const refCols = prev.cells.map((c) => c.x1);
      const alignedCount = cur.cells.filter((c) =>
        refCols.some((rx) => Math.abs(c.x1 - rx) <= 28)
      ).length;
      if (alignedCount < 2 && cur.cells.length < 3) break;

      run.push(cur);
      j++;
    }

    // Require >= 2 rows when anchored by a "Table X" caption, or >= 3 rows (with >= 3 cols or tabular structure) otherwise
    const hasThreePlusCols = run.filter((r) => r.cells.length >= 3).length >= 2;
    const hasCompactValues =
      run.filter((r) => r.cells.some((c) => /\d|mg|mcg|mL|mmHg|cmH2O|%|>=|<=|IV|PO/i.test(c.text))).length >= 2;

    const qualifies =
      (captionRow !== null && run.length >= 2) ||
      (run.length >= 3 && (hasThreePlusCols || hasCompactValues));

    if (qualifies) {
      // Check if an immediate preceding row (not yet captured) is a "Table X" title
      if (!captionRow && startIdx > 0) {
        const prevRow = rows[startIdx - 1];
        const gapToCaption = prevRow.yAvg - firstRow.yAvg;
        if (gapToCaption >= 0 && gapToCaption <= 34 && TABLE_CAPTION_RE.test(prevRow.text)) {
          captionRow = prevRow;
        }
      }

      const includedRows = captionRow ? [captionRow, ...run] : run;
      const rawRect: ReflowPdfRect = {
        x1: Math.min(...includedRows.map((r) => r.xMin)) - 8,
        x2: Math.max(...includedRows.map((r) => r.xMax)) + 8,
        y1: Math.min(...includedRows.map((r) => r.yMin)) - 6,
        y2: Math.max(...includedRows.map((r) => r.yMax)) + 6,
      };
      const clamped = clampRect(rawRect, pageWidth, pageHeight);
      if (clamped.x2 - clamped.x1 >= 120 && clamped.y2 - clamped.y1 >= 34) {
        results.push({
          rect: clamped,
          caption: captionRow?.text,
        });
      }
      i = j;
    } else {
      i++;
    }
  }

  return results;
}

function findCaptionNearRect(
  rows: SpanRow[],
  rect: ReflowPdfRect,
  preferredKind: ReflowMediaKind
): string | undefined {
  const insideRows = rows.filter(
    (r) =>
      r.xMax >= rect.x1 - 8 &&
      r.xMin <= rect.x2 + 8 &&
      r.yAvg >= rect.y1 - 4 &&
      r.yAvg <= rect.y2 + 6
  );
  const adjacentRows = rows.filter(
    (r) =>
      r.xMax >= rect.x1 - 12 &&
      r.xMin <= rect.x2 + 12 &&
      ((r.yAvg > rect.y2 && r.yAvg <= rect.y2 + 30) ||
        (r.yAvg < rect.y1 && r.yAvg >= rect.y1 - 30))
  );

  const candidates = [...insideRows, ...adjacentRows];
  const primaryRe = preferredKind === 'table' ? TABLE_CAPTION_RE : FIGURE_CAPTION_RE;
  const secondaryRe = preferredKind === 'table' ? FIGURE_CAPTION_RE : TABLE_CAPTION_RE;

  const primaryMatch = candidates.find((r) => primaryRe.test(r.text));
  if (primaryMatch) return primaryMatch.text;
  const secondaryMatch = candidates.find((r) => secondaryRe.test(r.text));
  if (secondaryMatch) return secondaryMatch.text;
  return undefined;
}

/**
 * Unifies raster embedded images, clustered vector diagrams/shaded tables, and
 * text-detected borderless tables into clean, non-overlapping crop regions with captions.
 */
export function classifyAndMergeVisualRegions(input: {
  page: PositionedPageInput;
  rasterRects: ReflowPdfRect[];
  vectorPrimitives: ReflowVectorPrimitive[];
}): ClassifiedVisualRegion[] {
  const { page, rasterRects, vectorPrimitives } = input;
  const { pageWidth, pageHeight, spans } = page;
  if (pageWidth <= 0 || pageHeight <= 0) return [];

  const pageArea = Math.max(1, pageWidth * pageHeight);
  const rows = groupSpansIntoRows(spans);

  // 1. Filter out edge rules (running header/footer hairlines) and full-page background frames
  const usableVectors = vectorPrimitives
    .map((v) => ({ ...clampRect(v, pageWidth, pageHeight), isRule: v.isRule }))
    .filter((v) => {
      const w = v.x2 - v.x1;
      const h = v.y2 - v.y1;
      const areaFrac = (w * h) / pageArea;
      if (areaFrac >= 0.86) return false;
      const yCenterFrac = 1 - (v.y1 + v.y2) * 0.5 / pageHeight;
      if (h <= 3 && (yCenterFrac < 0.08 || yCenterFrac > 0.92)) return false;
      if (w < 8 && h < 8) return false;
      return true;
    });

  // Cluster overlapping/adjacent vector primitives into cohesive boxes/diagrams/tables
  interface VectorCluster {
    rect: ReflowPdfRect;
    shapeCount: number;
    ruleCount: number;
  }
  const clusters: VectorCluster[] = [];
  for (const prim of usableVectors) {
    // Find all existing clusters that touch this primitive (within 14pt)
    const touchingIndices: number[] = [];
    for (let idx = 0; idx < clusters.length; idx++) {
      if (rectsOverlapOrNear(clusters[idx].rect, prim, 14)) {
        touchingIndices.push(idx);
      }
    }
    if (touchingIndices.length === 0) {
      clusters.push({
        rect: { x1: prim.x1, y1: prim.y1, x2: prim.x2, y2: prim.y2 },
        shapeCount: prim.isRule ? 0 : 1,
        ruleCount: prim.isRule ? 1 : 0,
      });
    } else {
      const primary = clusters[touchingIndices[0]];
      primary.rect = unionRects(primary.rect, prim);
      primary.shapeCount += prim.isRule ? 0 : 1;
      primary.ruleCount += prim.isRule ? 1 : 0;
      // Merge any additional clusters bridged by this primitive
      for (let k = touchingIndices.length - 1; k >= 1; k--) {
        const other = clusters[touchingIndices[k]];
        primary.rect = unionRects(primary.rect, other.rect);
        primary.shapeCount += other.shapeCount;
        primary.ruleCount += other.ruleCount;
        clusters.splice(touchingIndices[k], 1);
      }
    }
  }

  const candidates: ClassifiedVisualRegion[] = [];

  // 2. Add raster image regions (embedded photographs, radiology, scanned figures)
  const mergedRasters: ReflowPdfRect[] = [];
  for (const raw of rasterRects) {
    const r = clampRect(raw, pageWidth, pageHeight);
    const w = r.x2 - r.x1;
    const h = r.y2 - r.y1;
    if (w < 48 || h < 40) continue;
    if ((w * h) / pageArea >= 0.88) continue;

    const existing = mergedRasters.find((m) => rectsOverlapOrNear(m, r, 12));
    if (existing) {
      Object.assign(existing, unionRects(existing, r));
    } else {
      mergedRasters.push(r);
    }
  }

  for (const r of mergedRasters) {
    const caption = findCaptionNearRect(rows, r, 'figure');
    const isTableCaption = Boolean(caption && TABLE_CAPTION_RE.test(caption));
    candidates.push({
      rect: r,
      kind: isTableCaption ? 'table' : 'figure',
      caption,
      suppressText: isTableCaption,
    });
  }

  // 3. Evaluate vector clusters (bordered/shaded tables, vector flowcharts/algorithms, charts)
  for (const cluster of clusters) {
    const { rect, shapeCount, ruleCount } = cluster;
    const w = rect.x2 - rect.x1;
    const h = rect.y2 - rect.y1;
    if (w < 68 || h < 46) continue;
    if ((w * h) / pageArea >= 0.86) continue;

    const insideRows = rows.filter(
      (r) =>
        r.xMax >= rect.x1 - 4 &&
        r.xMin <= rect.x2 + 4 &&
        r.yAvg >= rect.y1 - 4 &&
        r.yAvg <= rect.y2 + 4
    );
    const multiColRows = insideRows.filter((r) => r.cells.length >= 2).length;
    const hasTableLabel =
      insideRows.some((r) => TABLE_CAPTION_RE.test(r.text)) ||
      Boolean(findCaptionNearRect(rows, rect, 'table') && TABLE_CAPTION_RE.test(findCaptionNearRect(rows, rect, 'table')!));
    const hasFigureLabel =
      insideRows.some((r) => FIGURE_CAPTION_RE.test(r.text)) ||
      Boolean(findCaptionNearRect(rows, rect, 'figure') && FIGURE_CAPTION_RE.test(findCaptionNearRect(rows, rect, 'figure')!));

    const isVectorTable =
      hasTableLabel ||
      (multiColRows >= 2 && (shapeCount >= 1 || ruleCount >= 2)) ||
      (ruleCount >= 3 && insideRows.length >= 3);

    const isVectorDiagram =
      !isVectorTable &&
      (hasFigureLabel ||
        (shapeCount >= 3 && h >= 72) ||
        (shapeCount + ruleCount >= 6 && h >= 72));

    if (isVectorTable) {
      const caption = findCaptionNearRect(rows, rect, 'table');
      candidates.push({
        rect,
        kind: 'table',
        caption,
        suppressText: true,
      });
    } else if (isVectorDiagram) {
      const caption = findCaptionNearRect(rows, rect, 'figure');
      candidates.push({
        rect,
        kind: 'figure',
        caption,
        suppressText: true,
      });
    }
  }

  // 4. Add borderless text-detected tables (if not already covered by a vector/raster region)
  const textTables = detectTabularRegionsFromSpans(page);
  for (const tbl of textTables) {
    const alreadyCovered = candidates.some((c) => rectsOverlapOrNear(c.rect, tbl.rect, 8));
    if (!alreadyCovered) {
      candidates.push({
        rect: tbl.rect,
        kind: 'table',
        caption: tbl.caption ?? findCaptionNearRect(rows, tbl.rect, 'table'),
        suppressText: true,
      });
    }
  }

  // 5. Merge any overlapping candidates cleanly
  const merged: ClassifiedVisualRegion[] = [];
  for (const cand of candidates) {
    const existing = merged.find((m) => rectsOverlapOrNear(m.rect, cand.rect, 10));
    if (existing) {
      existing.rect = unionRects(existing.rect, cand.rect);
      if (cand.kind === 'table') existing.kind = 'table';
      if (cand.suppressText) existing.suppressText = true;
      if (!existing.caption && cand.caption) existing.caption = cand.caption;
    } else {
      merged.push({ ...cand, rect: { ...cand.rect } });
    }
  }

  // 6. Add subtle visual padding and sort top-to-bottom in reading order
  return merged
    .map((m) => ({
      ...m,
      rect: clampRect(
        {
          x1: m.rect.x1 - 5,
          y1: m.rect.y1 - 5,
          x2: m.rect.x2 + 5,
          y2: m.rect.y2 + 5,
        },
        pageWidth,
        pageHeight
      ),
    }))
    .sort((a, b) => b.rect.y2 - a.rect.y2)
    .slice(0, 8);
}

/**
 * Joins wrapped lines into flowing prose while repairing end-of-line hyphenation
 * (e.g. "hyper-\ntension" -> "hypertension", preserving explicit compound words like "beta-blocker").
 */
export function joinReflowLines(lines: string[]): string {
  let out = '';
  for (const raw of lines) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    if (!out) {
      out = line;
      continue;
    }
    if (/[a-z]{2,}-$/.test(out) && /^[a-z]/.test(line)) {
      out = `${out.slice(0, -1)}${line}`;
    } else {
      out = `${out} ${line}`;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

function mergeLineRuns(lines: ReflowLine[]): ReflowInlineSpan[] {
  const allRuns: ReflowInlineSpan[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i > 0 && allRuns.length > 0) {
      const prevRun = allRuns[allRuns.length - 1];
      const nextText = line.runs[0]?.text ?? '';
      if (/[a-z]{2,}-$/.test(prevRun.text) && /^[a-z]/.test(nextText.trimStart())) {
        prevRun.text = prevRun.text.slice(0, -1);
      } else {
        allRuns.push({ text: ' ' });
      }
    }
    for (const r of line.runs) {
      allRuns.push({ ...r });
    }
  }
  return normalizeInlineRuns(allRuns);
}

function computeMedianSpanFont(spans: PositionedSpan[]): number {
  const sizes = spans
    .filter((s) => normalizePdfTextLigatures(s.str).trim().length >= 3)
    .map((s) => s.fontSize)
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  return sizes.length > 0 ? sizes[Math.floor(sizes.length * 0.5)] : 10;
}

function shouldInsertSpaceBetweenSpans(
  fullText: string,
  clean: string,
  sp: PositionedSpan,
  prevRight: number | null,
  lineBaseFont: number,
  lineBaseY: number
): boolean {
  if (prevRight === null || !fullText || fullText.endsWith(' ') || clean.startsWith(' ')) {
    return false;
  }

  const trimmedClean = clean.trimStart();
  if (!trimmedClean) return false;

  // Never insert a stray space right before a tiny vertically offset superscript/subscript (e.g. mmol.L⁻¹)
  const isTinyScript =
    sp.fontSize <= lineBaseFont * 0.84 &&
    Math.abs(sp.y - lineBaseY) >= 1.4 &&
    trimmedClean.length <= 5;
  const gap = sp.x - prevRight;
  if (isTinyScript && gap < sp.fontSize * 0.55) {
    return false;
  }

  // Explicit whitespace item or leading/trailing space in the PDF text stream
  if (sp.spaceBefore) {
    return true;
  }

  // Clear horizontal word gap (using exact glyph advance width so narrow chars don't swallow spaces)
  if (gap > Math.max(1.0, sp.fontSize * 0.12)) {
    return true;
  }

  // Punctuation followed immediately by a word or opening delimiter across span/font boundary
  // e.g. "equal;" + italic "bolus" -> "equal; bolus", "isos," + "equal" -> "isos, equal"
  const prevChar = fullText[fullText.length - 1];
  const nextChar = trimmedClean[0];
  if (prevChar === ';' || prevChar === ':' || prevChar === ')') {
    if (/[A-Za-z0-9(\[]/.test(nextChar) && gap > -2.5) {
      return true;
    }
  }
  if (prevChar === ',') {
    const prevPrevChar = fullText.length >= 2 ? fullText[fullText.length - 2] : '';
    const isNumericComma = /\d/.test(prevPrevChar) && /\d/.test(nextChar);
    if (!isNumericComma && /[A-Za-z0-9(\[]/.test(nextChar) && gap > -2.5) {
      return true;
    }
  }

  return false;
}

function buildLinesFromSpans(
  spans: PositionedSpan[],
  pageHeight: number,
  column: 'full' | 'left' | 'right',
  medianSpanFont?: number
): ReflowLine[] {
  if (spans.length === 0) return [];
  const baseFontRef = medianSpanFont ?? computeMedianSpanFont(spans);
  const sorted = [...spans].sort((a, b) => b.y - a.y || a.x - b.x);
  const rawGroups: PositionedSpan[][] = [];

  for (const sp of sorted) {
    const lastGroup = rawGroups[rawGroups.length - 1];
    const groupBaseY =
      lastGroup && lastGroup.length > 0
        ? lastGroup.reduce((sum, g) => sum + g.y, 0) / lastGroup.length
        : 0;
    const groupMaxFont =
      lastGroup && lastGroup.length > 0 ? Math.max(...lastGroup.map((g) => g.fontSize)) : sp.fontSize;
    const tolerance = Math.max(3.2, Math.max(sp.fontSize, groupMaxFont) * 0.42);
    if (lastGroup && Math.abs(groupBaseY - sp.y) <= tolerance) {
      lastGroup.push(sp);
    } else {
      rawGroups.push([sp]);
    }
  }

  // Merge isolated tiny superscript/subscript groups (e.g. "−1" in "mmol.L⁻¹") back onto their parent line
  const mergedGroups: PositionedSpan[][] = [];
  const consumed = new Set<number>();

  const groupMetrics = rawGroups.map((g) => {
    const text = g
      .map((s) => normalizePdfTextLigatures(s.str).trim())
      .join('')
      .trim();
    const maxFont = Math.max(...g.map((s) => s.fontSize));
    const avgY = g.reduce((sum, s) => sum + s.y, 0) / g.length;
    const xLeft = Math.min(...g.map((s) => s.x));
    const xRight = Math.max(...g.map((s) => s.x + getEffectiveSpanWidth(s)));
    return { text, maxFont, avgY, xLeft, xRight };
  });

  for (let idx = 0; idx < rawGroups.length; idx++) {
    const m = groupMetrics[idx];
    const isTinyScriptGroup =
      m.maxFont <= baseFontRef * 0.84 && m.text.length > 0 && m.text.length <= 8;
    if (!isTinyScriptGroup) continue;

    let bestTarget = -1;
    let bestDist = Infinity;
    const maxVerticalOffset = Math.max(7.5, baseFontRef * 0.72);

    for (const candidate of [idx - 1, idx + 1]) {
      if (candidate < 0 || candidate >= rawGroups.length || consumed.has(candidate)) continue;
      const cm = groupMetrics[candidate];
      if (cm.maxFont <= baseFontRef * 0.84 && cm.text.length <= 8) continue;
      const dist = Math.abs(cm.avgY - m.avgY);
      const horizNear = m.xLeft >= cm.xLeft - 8 && m.xRight <= cm.xRight + 20;
      if (dist <= maxVerticalOffset && horizNear && dist < bestDist) {
        bestDist = dist;
        bestTarget = candidate;
      }
    }

    if (bestTarget !== -1) {
      rawGroups[bestTarget].push(...rawGroups[idx]);
      consumed.add(idx);
    }
  }

  for (let idx = 0; idx < rawGroups.length; idx++) {
    if (!consumed.has(idx)) {
      mergedGroups.push(rawGroups[idx]);
    }
  }

  const lines: ReflowLine[] = [];
  for (const group of mergedGroups) {
    group.sort((a, b) => a.x - b.x);
    const runs: ReflowInlineSpan[] = [];
    let fullText = '';
    let maxFont = 0;
    let boldChars = 0;
    let italicChars = 0;
    let totalChars = 0;
    let prevRight: number | null = null;
    const fontKeyCounts = new Map<string, number>();

    // Determine primary line baseline & font size (ignoring tiny superscripts/subscripts)
    const primarySpans = group.filter((g) => g.fontSize >= baseFontRef * 0.84);
    const baselineSource = primarySpans.length > 0 ? primarySpans : group;
    const lineBaseY = baselineSource.reduce((sum, g) => sum + g.y, 0) / baselineSource.length;
    const lineBaseFont = Math.max(...baselineSource.map((g) => g.fontSize));

    for (const sp of group) {
      const normalized = normalizePdfTextLigatures(sp.str);
      const clean = normalized.replace(/\s+/g, ' ');
      if (!clean.trim()) continue;

      const needSpace = shouldInsertSpaceBetweenSpans(
        fullText,
        clean,
        sp,
        prevRight,
        lineBaseFont,
        lineBaseY
      );

      const piece = needSpace ? ` ${clean.trimStart()}` : clean;
      const bold = isFontBold(sp.fontName);
      const italic = isFontItalic(sp.fontName);
      runs.push({ text: piece, bold: bold || undefined, italic: italic || undefined });
      fullText += piece;
      maxFont = Math.max(maxFont, sp.fontSize);

      const trimmedLen = clean.trim().length;
      totalChars += trimmedLen;
      if (bold) boldChars += trimmedLen;
      if (italic) italicChars += trimmedLen;

      const fk = resolveSpanFontKey(sp);
      if (fk && sp.fontSize >= lineBaseFont * 0.85) {
        fontKeyCounts.set(fk, (fontKeyCounts.get(fk) ?? 0) + trimmedLen);
      }

      prevRight = sp.x + getEffectiveSpanWidth(sp, trimmedLen);
    }

    const trimmed = fullText.replace(/\s+/g, ' ').trim();
    if (!trimmed) continue;

    // Filter decorative dotted/dashed leader rules (e.g. footer divider dots in medical textbooks)
    if (DOTTED_LEADER_RE.test(trimmed)) {
      continue;
    }

    const xLeft = Math.min(...group.map((g) => g.x));
    const xRight = Math.max(...group.map((g) => g.x + getEffectiveSpanWidth(g)));
    const yFraction = pageHeight > 0 ? Math.max(0, Math.min(1, 1 - lineBaseY / pageHeight)) : 0;

    let dominantFontKey: string | undefined;
    let bestFkCount = 0;
    for (const [fk, count] of fontKeyCounts.entries()) {
      if (count > bestFkCount) {
        bestFkCount = count;
        dominantFontKey = fk;
      }
    }

    lines.push({
      yPdf: lineBaseY,
      yFraction,
      xLeft,
      xRight,
      fontSize: maxFont || 10,
      text: trimmed,
      runs: normalizeInlineRuns(runs),
      isBold: totalChars > 0 && boldChars / totalChars >= 0.65,
      isItalic: totalChars > 0 && italicChars / totalChars >= 0.65,
      dominantFontKey,
      column,
      spans: group,
    });
  }

  return lines;
}

interface TwoColumnLayoutAnalysis {
  isTwoColumn: boolean;
  gutterX: number;
}

/**
 * Gutter-based 2-column page layout detector.
 * Groups spans into full-page horizontal rows first and verifies whether a genuine vertical
 * whitespace gutter (>= 12-14pt) consistently separates left & right text clusters down the
 * central band (42%-58% of page width). Completely immune to single-column publisher PDFs
 * that fragment each line into narrow spans at ligatures (ff/fi), italics, or kerning shifts.
 */
function detectTwoColumnLayout(
  spans: PositionedSpan[],
  pageWidth: number,
  pageHeight: number
): TwoColumnLayoutAnalysis {
  const defaultMid = pageWidth * 0.5;
  if (pageWidth <= 0 || pageHeight <= 0 || spans.length < 12) {
    return { isTwoColumn: false, gutterX: defaultMid };
  }

  const rows = groupSpansIntoRows(spans).filter((r) => {
    const yFrac = 1 - r.yAvg / pageHeight;
    return yFrac >= 0.06 && yFrac <= 0.94;
  });
  if (rows.length < 6) {
    return { isTwoColumn: false, gutterX: defaultMid };
  }

  const minGutterWidth = Math.max(12, pageWidth * 0.022);
  const centerBandLeft = pageWidth * 0.42;
  const centerBandRight = pageWidth * 0.58;
  const gutterCenters: number[] = [];
  let gutterRowCount = 0;
  let crossingRowCount = 0;

  for (const row of rows) {
    if (row.xMax - row.xMin < pageWidth * 0.42) continue;
    const words = row.text.split(/\s+/).filter(Boolean);
    if (words.length < 4) continue;

    const sorted = [...row.spans].sort((a, b) => a.x - b.x);
    let bestGutter: { mid: number; width: number; leftChars: number; rightChars: number } | null = null;
    let runningRight = -Infinity;
    let leftCharAccum = 0;
    const totalRowChars = sorted.reduce(
      (sum, s) => sum + normalizePdfTextLigatures(s.str).trim().length,
      0
    );

    for (let i = 0; i < sorted.length; i++) {
      const sp = sorted[i];
      const spTextLen = normalizePdfTextLigatures(sp.str).trim().length;
      const spRight = sp.x + getEffectiveSpanWidth(sp, spTextLen);

      if (i > 0 && runningRight > -Infinity) {
        const gap = sp.x - runningRight;
        const gapMid = (runningRight + sp.x) * 0.5;
        if (
          gap >= minGutterWidth &&
          gapMid >= centerBandLeft &&
          gapMid <= centerBandRight &&
          runningRight <= pageWidth * 0.56 &&
          sp.x >= pageWidth * 0.44
        ) {
          const rightChars = totalRowChars - leftCharAccum;
          if (leftCharAccum >= 10 && rightChars >= 10) {
            if (!bestGutter || gap > bestGutter.width) {
              bestGutter = { mid: gapMid, width: gap, leftChars: leftCharAccum, rightChars };
            }
          }
        }
      }

      leftCharAccum += spTextLen;
      runningRight = Math.max(runningRight, spRight);
    }

    if (bestGutter) {
      gutterRowCount++;
      gutterCenters.push(bestGutter.mid);
    } else if (row.xMin < pageWidth * 0.44 && row.xMax > pageWidth * 0.56) {
      crossingRowCount++;
    }
  }

  const evaluatedRows = gutterRowCount + crossingRowCount;
  if (gutterRowCount < 6 || evaluatedRows === 0) {
    return { isTwoColumn: false, gutterX: defaultMid };
  }

  const gutterShare = gutterRowCount / evaluatedRows;
  const crossingShare = crossingRowCount / evaluatedRows;
  const isTwoColumn = gutterShare >= 0.55 && crossingShare < 0.25;

  gutterCenters.sort((a, b) => a - b);
  const gutterX =
    gutterCenters.length > 0
      ? gutterCenters[Math.floor(gutterCenters.length * 0.5)]
      : defaultMid;

  return { isTwoColumn, gutterX };
}

function buildOrderedLinesForPage(
  validSpans: PositionedSpan[],
  pageWidth: number,
  pageHeight: number,
  options?: ReflowExtractionOptions
): ReflowLine[] {
  if (validSpans.length === 0) return [];
  const fullPageRows = groupSpansIntoRows(validSpans);
  const chromeRowIndices = classifyPageMarginChromeLines(
    fullPageRows.map((row) => ({
      y1: row.yMin,
      y2: row.yMax,
      text: row.text,
      fontSize: row.maxFont,
    })),
    {
      pageHeight,
      bookTitle: options?.bookTitle,
      topicTitle: options?.topicTitle,
    }
  );
  const chromeSpans = new Set<PositionedSpan>();
  for (const rowIdx of chromeRowIndices) {
    const row = fullPageRows[rowIdx];
    if (!row) continue;
    for (const sp of row.spans) {
      chromeSpans.add(sp);
    }
  }
  const bodySpans =
    chromeSpans.size > 0 ? validSpans.filter((sp) => !chromeSpans.has(sp)) : validSpans;
  if (bodySpans.length === 0) return [];

  const medianSpanFont = computeMedianSpanFont(bodySpans);
  const layout = detectTwoColumnLayout(bodySpans, pageWidth, pageHeight);

  if (!layout.isTwoColumn) {
    return buildLinesFromSpans(bodySpans, pageHeight, 'full', medianSpanFont);
  }

  // Split row-by-row using the verified vertical gutter so full-width headers/banners stay intact
  // while left & right columns read cleanly top-to-bottom.
  const rows = groupSpansIntoRows(bodySpans);
  const minGutterWidth = Math.max(11, pageWidth * 0.018);
  const topFullSpans: PositionedSpan[] = [];
  const bottomFullSpans: PositionedSpan[] = [];
  const leftSpans: PositionedSpan[] = [];
  const rightSpans: PositionedSpan[] = [];

  interface ClassifiedRow {
    kind: 'full' | 'split';
    yAvg: number;
    spans: PositionedSpan[];
  }

  const classified: ClassifiedRow[] = [];
  for (const row of rows) {
    const sorted = [...row.spans].sort((a, b) => a.x - b.x);
    let hasGutterGap = false;
    let runRight = -Infinity;
    for (let i = 0; i < sorted.length; i++) {
      const sp = sorted[i];
      const spRight = sp.x + getEffectiveSpanWidth(sp);
      if (i > 0) {
        const gap = sp.x - runRight;
        if (
          gap >= minGutterWidth &&
          runRight <= layout.gutterX + 12 &&
          sp.x >= layout.gutterX - 12
        ) {
          hasGutterGap = true;
          break;
        }
      }
      runRight = Math.max(runRight, spRight);
    }

    const crossesGutterWithoutGap =
      !hasGutterGap &&
      row.xMin < layout.gutterX - pageWidth * 0.05 &&
      row.xMax > layout.gutterX + pageWidth * 0.05;

    classified.push({
      kind: crossesGutterWithoutGap ? 'full' : 'split',
      yAvg: row.yAvg,
      spans: row.spans,
    });
  }

  const splitRows = classified.filter((r) => r.kind === 'split');
  const firstSplitY = splitRows.length > 0 ? Math.max(...splitRows.map((r) => r.yAvg)) : -Infinity;

  for (const row of classified) {
    if (row.kind === 'full') {
      if (row.yAvg >= firstSplitY) {
        topFullSpans.push(...row.spans);
      } else {
        bottomFullSpans.push(...row.spans);
      }
    } else {
      for (const sp of row.spans) {
        const cx = sp.x + getEffectiveSpanWidth(sp) * 0.5;
        if (cx < layout.gutterX) {
          leftSpans.push(sp);
        } else {
          rightSpans.push(sp);
        }
      }
    }
  }

  return [
    ...buildLinesFromSpans(topFullSpans, pageHeight, 'full', medianSpanFont),
    ...buildLinesFromSpans(leftSpans, pageHeight, 'left', medianSpanFont),
    ...buildLinesFromSpans(rightSpans, pageHeight, 'right', medianSpanFont),
    ...buildLinesFromSpans(bottomFullSpans, pageHeight, 'full', medianSpanFont),
  ];
}

function isBulletOrNumberedList(text: string): boolean {
  return /^(?:[•●▪▸◦\-–—]|\d{1,2}[.)]|[a-zA-Z][.)])\s+\S/.test(text);
}

function isCalloutPrefix(text: string): boolean {
  return /^(?:key\s+points?|clinical\s+pearl|warning|caution|note|box\s+\d+|table\s+\d+|summary|pearls?)\b[:.\s-]/i.test(
    text
  );
}

/**
 * Pure semantic PDF text & inline figure/table reflow engine.
 * Converts positioned PDF text spans + extracted visual snapshots into clean,
 * responsive, EPUB-like reading blocks in true 1-column or 2-column reading order,
 * suppressing duplicated flattened prose inside cropped table/diagram regions.
 */
export function buildReflowBlocksFromPositionedPage(
  page: PositionedPageInput,
  figures: ReflowFigureInput[] = [],
  options?: ReflowExtractionOptions
): ReflowBlock[] {
  const { pageNumber, pageWidth, pageHeight, spans } = page;
  const suppressedRects = figures
    .filter((f) => f.suppressText && f.pdfRect)
    .map((f) => f.pdfRect!);

  const validSpans = spans.filter((s) => {
    if (normalizePdfTextLigatures(s.str).trim().length === 0) return false;
    if (suppressedRects.length > 0 && suppressedRects.some((r) => spanCenterInRect(s, r))) {
      return false;
    }
    return true;
  });

  const orderedLines = buildOrderedLinesForPage(validSpans, pageWidth, pageHeight, options);

  // Compute median body font size, dominant body font key, body right edge, and typical line leading
  const bodyLines = orderedLines.filter((l) => l.text.length >= 24);
  const bodyFontSamples = bodyLines.map((l) => l.fontSize).sort((a, b) => a - b);
  const medianFont =
    bodyFontSamples.length > 0
      ? bodyFontSamples[Math.floor(bodyFontSamples.length * 0.5)]
      : 10.5;

  const bodyFontKeyFreq = new Map<string, number>();
  for (const bl of bodyLines) {
    if (bl.dominantFontKey) {
      bodyFontKeyFreq.set(
        bl.dominantFontKey,
        (bodyFontKeyFreq.get(bl.dominantFontKey) ?? 0) + bl.text.length
      );
    }
  }
  let dominantBodyFontKey: string | undefined;
  let maxBodyKeyWeight = 0;
  for (const [fk, weight] of bodyFontKeyFreq.entries()) {
    if (weight > maxBodyKeyWeight) {
      maxBodyKeyWeight = weight;
      dominantBodyFontKey = fk;
    }
  }

  const bodyWidths = bodyLines.map((l) => l.xRight - l.xLeft).sort((a, b) => a - b);
  const typicalBodyWidth =
    bodyWidths.length > 0
      ? bodyWidths[Math.floor(bodyWidths.length * 0.7)]
      : pageWidth * 0.65;

  const lineSteps: number[] = [];
  for (let i = 1; i < orderedLines.length; i++) {
    const a = orderedLines[i - 1];
    const b = orderedLines[i];
    if (a.column === b.column) {
      const step = a.yPdf - b.yPdf;
      if (step > 4 && step < medianFont * 2.4) {
        lineSteps.push(step);
      }
    }
  }
  lineSteps.sort((a, b) => a - b);
  const medianLineStep =
    lineSteps.length > 0 ? lineSteps[Math.floor(lineSteps.length * 0.5)] : medianFont * 1.25;

  const attachedCaptions = new Set(
    figures
      .map((f) => f.caption?.trim().toLowerCase())
      .filter((c): c is string => Boolean(c && c.length >= 8))
  );

  const textBlocks: ReflowBlock[] = [];
  let paraBuffer: ReflowLine[] = [];
  let blockSeq = 0;

  const flushParagraph = () => {
    if (paraBuffer.length === 0) return;
    const text = joinReflowLines(paraBuffer.map((l) => l.text));
    if (text && !attachedCaptions.has(text.trim().toLowerCase())) {
      const first = paraBuffer[0];
      const kind: ReflowBlockKind = isCalloutPrefix(text) ? 'callout' : 'paragraph';
      textBlocks.push({
        id: `p${pageNumber}-b${blockSeq++}`,
        pageNumber,
        kind,
        text,
        runs: mergeLineRuns(paraBuffer),
        yFraction: first.yFraction,
      });
    }
    paraBuffer = [];
  };

  for (let i = 0; i < orderedLines.length; i++) {
    const line = orderedLines[i];
    if (attachedCaptions.has(line.text.trim().toLowerCase())) {
      flushParagraph();
      continue;
    }

    const ratio = line.fontSize / Math.max(6, medianFont);
    const prev = paraBuffer[paraBuffer.length - 1];
    const prevOrdered = i > 0 ? orderedLines[i - 1] : null;
    const nextOrdered = i + 1 < orderedLines.length ? orderedLines[i + 1] : null;

    const prevGap =
      prevOrdered && prevOrdered.column === line.column ? prevOrdered.yPdf - line.yPdf : Infinity;
    const lineWidth = line.xRight - line.xLeft;
    const wordCount = line.text.split(/\s+/).filter(Boolean).length;

    // Detect standalone subheadings even when PDF.js emits obfuscated font keys without "Bold" in the name
    // (e.g. "Isobologram" in Cambridge/Elsevier pharmacology textbooks)
    const hasDistinctSubheadingFont =
      Boolean(dominantBodyFontKey) &&
      Boolean(line.dominantFontKey) &&
      line.dominantFontKey !== dominantBodyFontKey &&
      !line.isItalic;
    const precededByBreak =
      !prevOrdered ||
      prevOrdered.column !== line.column ||
      prevGap > medianLineStep * 1.18 ||
      /[.?!:"”]$/.test(prevOrdered.text);
    const followedByBodyStart =
      Boolean(nextOrdered) &&
      nextOrdered!.column === line.column &&
      nextOrdered!.xRight - nextOrdered!.xLeft >= typicalBodyWidth * 0.6 &&
      /^[A-Z0-9(\[]/.test(nextOrdered!.text);
    const looksLikeStandaloneSubheading =
      ratio >= 0.92 &&
      ratio < 1.18 &&
      line.text.length >= 3 &&
      line.text.length <= 65 &&
      wordCount <= 8 &&
      lineWidth < typicalBodyWidth * 0.62 &&
      /^[A-Z0-9]/.test(line.text) &&
      !/[.,;:?!]$/.test(line.text) &&
      precededByBreak &&
      (hasDistinctSubheadingFont || followedByBodyStart);

    // Check semantic heading
    const looksLikeHeading =
      line.text.length <= 135 &&
      !isBulletOrNumberedList(line.text) &&
      (ratio >= 1.18 ||
        (line.isBold &&
          ratio >= 0.95 &&
          line.text.length <= 90 &&
          !/[.;,]$/.test(line.text)) ||
        looksLikeStandaloneSubheading);

    if (looksLikeHeading) {
      flushParagraph();
      const headingLevel: 1 | 2 | 3 = ratio >= 1.48 ? 1 : ratio >= 1.18 ? 2 : 3;
      textBlocks.push({
        id: `p${pageNumber}-b${blockSeq++}`,
        pageNumber,
        kind: 'heading',
        headingLevel,
        text: line.text,
        runs: line.runs,
        yFraction: line.yFraction,
      });
      continue;
    }

    // Check bulleted / numbered list item
    if (isBulletOrNumberedList(line.text)) {
      flushParagraph();
      const itemLines: ReflowLine[] = [line];
      while (i + 1 < orderedLines.length) {
        const nxt = orderedLines[i + 1];
        const vGap = Math.abs(itemLines[itemLines.length - 1].yPdf - nxt.yPdf);
        const nxtRatio = nxt.fontSize / Math.max(6, medianFont);
        if (
          nxt.column === line.column &&
          !isBulletOrNumberedList(nxt.text) &&
          nxtRatio < 1.18 &&
          vGap <= line.fontSize * 1.85 &&
          nxt.xLeft >= line.xLeft - 8
        ) {
          itemLines.push(nxt);
          i++;
        } else {
          break;
        }
      }
      textBlocks.push({
        id: `p${pageNumber}-b${blockSeq++}`,
        pageNumber,
        kind: 'list-item',
        text: joinReflowLines(itemLines.map((l) => l.text)),
        runs: mergeLineRuns(itemLines),
        yFraction: line.yFraction,
      });
      continue;
    }

    // Decide whether to start a new paragraph (column change, large vertical gap, or first-line indent)
    if (prev) {
      const vGap = Math.abs(prev.yPdf - line.yPdf);
      const colChanged = prev.column !== line.column;
      const largeGap = vGap > Math.max(prev.fontSize, line.fontSize) * 1.65;
      const indentBreak =
        line.xLeft - prev.xLeft > line.fontSize * 0.85 &&
        /[.?!:"”]$/.test(prev.text);
      const prevShortLineEnded =
        prev.xRight - prev.xLeft < typicalBodyWidth * 0.72 &&
        /[.?!:"”]$/.test(prev.text) &&
        /^[A-Z0-9(\[]/.test(line.text);
      if (colChanged || largeGap || indentBreak || prevShortLineEnded) {
        flushParagraph();
      }
    }

    paraBuffer.push(line);
  }

  flushParagraph();

  if (figures.length === 0) {
    return textBlocks;
  }

  const figureBlocks: ReflowBlock[] = figures.map((fig, idx) => {
    const mediaKind: ReflowMediaKind = fig.kind === 'table' ? 'table' : 'figure';
    return {
      id: `p${pageNumber}-${mediaKind}-${idx}`,
      pageNumber,
      kind: mediaKind,
      text: fig.caption || (mediaKind === 'table' ? `Table on page ${pageNumber}` : `Figure on page ${pageNumber}`),
      yFraction: Math.max(0, Math.min(1, fig.yFraction)),
      figure: { ...fig, kind: mediaKind },
    };
  });

  if (textBlocks.length === 0) {
    return figureBlocks;
  }

  // Interleave figures & tables smoothly at their natural vertical reading position
  const combined: ReflowBlock[] = [];
  const remainingFigs = [...figureBlocks].sort((a, b) => a.yFraction - b.yFraction);

  for (const tb of textBlocks) {
    while (remainingFigs.length > 0 && remainingFigs[0].yFraction <= tb.yFraction) {
      combined.push(remainingFigs.shift()!);
    }
    combined.push(tb);
  }
  while (remainingFigs.length > 0) {
    combined.push(remainingFigs.shift()!);
  }

  return combined;
}

// ---------------------------------------------------------------------------
// Bidirectional Reading Mode <-> Page View Annotation Helpers
// ---------------------------------------------------------------------------

function normalizeAlphaNum(text: string): { norm: string; toOrig: number[] } {
  let norm = '';
  const toOrig: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i].toLowerCase();
    if (/[a-z0-9]/.test(ch)) {
      norm += ch;
      toOrig.push(i);
    }
  }
  return { norm, toOrig };
}

/**
 * Aligns a text selection made inside Reading Mode back to exact per-line PDF bounding boxes
 * (`PdfRect[]` in bottom-left PDF user space), proportionally slicing partial start/end spans.
 * Enables full two-way sync so Reading Mode highlights render accurately in Page View & Save PDF.
 */
export function matchSelectedTextToPdfRects(
  page: PositionedPageInput,
  selectedText: string,
  contextText?: string
): ReflowPdfRect[] {
  const { pageWidth, pageHeight, spans } = page;
  if (pageWidth <= 0 || pageHeight <= 0 || spans.length === 0) return [];

  const cleanNeedle = normalizePdfTextLigatures(selectedText).trim();
  const { norm: normNeedle } = normalizeAlphaNum(cleanNeedle);
  if (normNeedle.length < 2) return [];

  const validSpans = spans.filter((s) => normalizePdfTextLigatures(s.str).trim().length > 0);
  const orderedLines = buildOrderedLinesForPage(validSpans, pageWidth, pageHeight);
  if (orderedLines.length === 0) return [];

  interface CharCoordRef {
    lineIdx: number;
    span: PositionedSpan;
    charIdxInSpan: number;
    spanTextLen: number;
  }

  let normStream = '';
  const normRefs: CharCoordRef[] = [];

  for (let lineIdx = 0; lineIdx < orderedLines.length; lineIdx++) {
    const line = orderedLines[lineIdx];
    const sortedLineSpans = [...line.spans].sort((a, b) => a.x - b.x);
    for (const sp of sortedLineSpans) {
      const spText = normalizePdfTextLigatures(sp.str);
      const spanTextLen = Math.max(1, spText.length);
      for (let c = 0; c < spText.length; c++) {
        const ch = spText[c].toLowerCase();
        if (/[a-z0-9]/.test(ch)) {
          normStream += ch;
          normRefs.push({
            lineIdx,
            span: sp,
            charIdxInSpan: c,
            spanTextLen,
          });
        }
      }
    }
  }

  if (normStream.length < normNeedle.length) return [];

  // Find all exact occurrences in the normalized alphanumeric stream
  const matches: number[] = [];
  let searchFrom = 0;
  while (searchFrom <= normStream.length - normNeedle.length) {
    const idx = normStream.indexOf(normNeedle, searchFrom);
    if (idx === -1) break;
    matches.push(idx);
    searchFrom = idx + 1;
  }

  if (matches.length === 0) return [];

  let chosenIdx = matches[0];
  if (matches.length > 1 && contextText) {
    const { norm: normContext } = normalizeAlphaNum(normalizePdfTextLigatures(contextText));
    if (normContext.length >= normNeedle.length) {
      let bestScore = -1;
      for (const mIdx of matches) {
        const winStart = Math.max(0, mIdx - 60);
        const winEnd = Math.min(normStream.length, mIdx + normNeedle.length + 60);
        const windowStr = normStream.slice(winStart, winEnd);
        // Score overlap with surrounding context window
        let score = 0;
        const step = Math.max(4, Math.floor(normContext.length / 10));
        for (let k = 0; k + 8 <= normContext.length; k += step) {
          const gram = normContext.slice(k, k + 8);
          if (windowStr.includes(gram)) score++;
        }
        if (score > bestScore) {
          bestScore = score;
          chosenIdx = mIdx;
        }
      }
    }
  }

  const matchedRefs = normRefs.slice(chosenIdx, chosenIdx + normNeedle.length);
  if (matchedRefs.length === 0) return [];

  // Group matched character coordinates by line and proportionally slice partial spans
  const byLine = new Map<
    number,
    Map<PositionedSpan, { minChar: number; maxChar: number; spanTextLen: number }>
  >();

  for (const ref of matchedRefs) {
    let lineMap = byLine.get(ref.lineIdx);
    if (!lineMap) {
      lineMap = new Map();
      byLine.set(ref.lineIdx, lineMap);
    }
    const existing = lineMap.get(ref.span);
    if (existing) {
      existing.minChar = Math.min(existing.minChar, ref.charIdxInSpan);
      existing.maxChar = Math.max(existing.maxChar, ref.charIdxInSpan);
    } else {
      lineMap.set(ref.span, {
        minChar: ref.charIdxInSpan,
        maxChar: ref.charIdxInSpan,
        spanTextLen: ref.spanTextLen,
      });
    }
  }

  const rects: ReflowPdfRect[] = [];
  const sortedLineIndices = Array.from(byLine.keys()).sort((a, b) => a - b);

  for (const lineIdx of sortedLineIndices) {
    const spanMap = byLine.get(lineIdx)!;
    let x1 = Infinity;
    let x2 = -Infinity;
    let y1 = Infinity;
    let y2 = -Infinity;

    for (const [sp, range] of spanMap.entries()) {
      const spW = getEffectiveSpanWidth(sp, range.spanTextLen);
      const fracStart = Math.max(0, Math.min(1, range.minChar / range.spanTextLen));
      const fracEnd = Math.max(fracStart, Math.min(1, (range.maxChar + 1) / range.spanTextLen));
      const sx1 = sp.x + fracStart * spW;
      const sx2 = sp.x + fracEnd * spW;
      const sy1 = sp.y - sp.fontSize * 0.22;
      const sy2 = sp.y + sp.fontSize * 0.92;

      x1 = Math.min(x1, sx1);
      x2 = Math.max(x2, sx2);
      y1 = Math.min(y1, sy1);
      y2 = Math.max(y2, sy2);
    }

    if (Number.isFinite(x1) && Number.isFinite(x2) && x2 > x1) {
      rects.push(clampRect({ x1, y1, x2, y2 }, pageWidth, pageHeight));
    }
  }

  return rects;
}

/**
 * Resolves the underlying text of rect-only annotations (such as pre-existing embedded PDF
 * highlights or Page View drag highlights) from positioned spans so they display inline in Reading Mode.
 */
export function extractTextForPositionedRects(
  page: PositionedPageInput,
  rects: ReflowPdfRect[]
): string {
  if (!rects || rects.length === 0 || page.spans.length === 0) return '';
  const hitPieces: Array<{ y: number; x: number; text: string }> = [];

  for (const sp of page.spans) {
    const text = normalizePdfTextLigatures(sp.str);
    if (!text.trim()) continue;
    const spW = getEffectiveSpanWidth(sp, text.length);
    const spX1 = sp.x;
    const spX2 = sp.x + spW;
    const spY1 = sp.y - sp.fontSize * 0.2;
    const spY2 = sp.y + sp.fontSize * 0.9;
    const spMidY = (spY1 + spY2) * 0.5;

    for (const rc of rects) {
      if (spMidY < rc.y1 - 2 || spMidY > rc.y2 + 2) continue;
      const ox1 = Math.max(spX1, rc.x1);
      const ox2 = Math.min(spX2, rc.x2);
      if (ox2 - ox1 <= Math.min(3, spW * 0.2)) continue;

      const fracStart = Math.max(0, Math.min(1, (ox1 - spX1) / Math.max(1, spW)));
      const fracEnd = Math.max(fracStart, Math.min(1, (ox2 - spX1) / Math.max(1, spW)));
      const cStart = Math.floor(fracStart * text.length);
      const cEnd = Math.ceil(fracEnd * text.length);
      const slice = text.slice(cStart, cEnd).trim();
      if (slice) {
        hitPieces.push({ y: sp.y, x: ox1, text: slice });
        break;
      }
    }
  }

  if (hitPieces.length === 0) return '';
  hitPieces.sort((a, b) => (Math.abs(a.y - b.y) > 4 ? b.y - a.y : a.x - b.x));
  return hitPieces
    .map((p) => p.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Splits a block's styled inline runs against active page annotations (highlights, underlines, notes)
 * so Reading Mode renders inline marks while preserving bold/italic typography cleanly.
 */
export function segmentRunsWithAnnotations(
  runs: ReflowInlineSpan[],
  annotations: ReflowInlineAnnotation[]
): AnnotatedReflowSegment[] {
  if (runs.length === 0) return [];
  const activeAnnots = annotations.filter(
    (a) =>
      (a.kind === 'highlight' || a.kind === 'underline' || a.kind === 'note') &&
      Boolean(a.selectedText && a.selectedText.trim().length >= 2)
  );
  if (activeAnnots.length === 0) {
    return runs.map((r) => ({ text: r.text, bold: r.bold, italic: r.italic }));
  }

  let fullText = '';
  const charBold: boolean[] = [];
  const charItalic: boolean[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    for (let i = 0; i < r.text.length; i++) {
      fullText += r.text[i];
      charBold.push(Boolean(r.bold));
      charItalic.push(Boolean(r.italic));
    }
  }
  if (!fullText) return [];

  const lowerFull = fullText.toLowerCase();
  const { norm: normFull, toOrig } = normalizeAlphaNum(fullText);
  const charAnn: Array<ReflowInlineAnnotation | undefined> = new Array(fullText.length);
  const annEndPos = new Map<string, number>();

  for (const ann of activeAnnots) {
    const needleRaw = normalizePdfTextLigatures(ann.selectedText ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (needleRaw.length < 2) continue;

    let matchStart = -1;
    let matchEnd = -1;

    // 1. Fast exact case-insensitive substring match
    const exactIdx = lowerFull.indexOf(needleRaw.toLowerCase());
    if (exactIdx !== -1) {
      matchStart = exactIdx;
      matchEnd = exactIdx + needleRaw.length;
    } else {
      // 2. Normalized alphanumeric match (handles hyphenation / smart quotes / whitespace drift)
      const { norm: normNeedle } = normalizeAlphaNum(needleRaw);
      if (normNeedle.length >= 2) {
        const normIdx = normFull.indexOf(normNeedle);
        if (normIdx !== -1) {
          matchStart = toOrig[normIdx];
          matchEnd = toOrig[normIdx + normNeedle.length - 1] + 1;
        } else if (normFull.length >= 12 && normNeedle.includes(normFull)) {
          // 3. Cross-block selection covering this entire block
          matchStart = 0;
          matchEnd = fullText.length;
        }
      }
    }

    if (matchStart >= 0 && matchEnd > matchStart) {
      for (let pos = matchStart; pos < matchEnd && pos < fullText.length; pos++) {
        charAnn[pos] = ann;
      }
      annEndPos.set(ann.id, Math.min(fullText.length - 1, matchEnd - 1));
    }
  }

  // Coalesce consecutive characters with identical (bold, italic, annotation.id)
  const segments: AnnotatedReflowSegment[] = [];
  for (let i = 0; i < fullText.length; i++) {
    const bold = charBold[i] || undefined;
    const italic = charItalic[i] || undefined;
    const ann = charAnn[i];
    const prev = segments[segments.length - 1];

    if (
      prev &&
      Boolean(prev.bold) === Boolean(bold) &&
      Boolean(prev.italic) === Boolean(italic) &&
      prev.annotation?.id === ann?.id &&
      !prev.showNoteIcon
    ) {
      prev.text += fullText[i];
    } else {
      segments.push({
        text: fullText[i],
        bold,
        italic,
        annotation: ann,
      });
    }

    if (ann && ann.noteText && ann.noteText.trim().length > 0 && annEndPos.get(ann.id) === i) {
      segments[segments.length - 1].showNoteIcon = true;
    }
  }

  return segments;
}

/**
 * Extracts the exact sequence of visible Reflow word tokens matching `ReaderReflowView`
 * so Read Aloud & Word Glow stay aligned even for prefetched or off-window Reflow pages.
 */
export function extractReflowPageWordTokens(
  blocks: ReadonlyArray<ReflowBlock>
): Array<{ text: string }> {
  const words: Array<{ text: string }> = [];
  for (const block of blocks) {
    if ((block.kind === 'figure' || block.kind === 'table') && block.figure) {
      continue;
    }
    const runs =
      block.runs && block.runs.length > 0 ? block.runs : [{ text: block.text }];
    const fullText = runs.map((r) => r.text).join('');
    if (!fullText) continue;
    const tokens = splitTextIntoWordTokens(fullText);
    for (const tok of tokens) {
      if (!tok.isSpace) {
        words.push({ text: tok.text });
      }
    }
  }
  return words;
}

