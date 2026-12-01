export type PdfNamedAction =
  | 'FirstPage'
  | 'PrevPage'
  | 'NextPage'
  | 'LastPage'
  | 'GoBack';

export interface PdfInternalLink {
  id: string;
  kind: 'internal' | 'named_action' | 'external';
  /** Raw PDF user-space bounding box [x1, y1, x2, y2] with bottom-left origin. */
  rect: [number, number, number, number];
  /** 1-based destination page number for internal links. */
  targetPage?: number;
  /** Raw PDF top Y-coordinate from /XYZ, /FitH, /FitBH, or /FitR (bottom-left origin). */
  destTopPdfY?: number;
  /** Optional precomputed 0..1 vertical fraction from top of destination page. */
  targetYFraction?: number;
  /** Standard PDF named action for navigation links. */
  namedAction?: PdfNamedAction;
  /** Sanitized external URL (https:, http:, or mailto: only). */
  url?: string;
  /** Accessible descriptive label for screen readers and tooltips. */
  label: string;
}

export interface PdfJumpHistoryEntry {
  pageNumber: number;
  scrollTop: number;
  scrollLeft: number;
  fromLabel?: string;
}

export interface ViewportLinkBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ParsedPdfDestination {
  pageNumber: number;
  destTopPdfY?: number;
  targetYFraction?: number;
}

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);

const NAMED_ACTION_MAP: Record<string, PdfNamedAction> = {
  firstpage: 'FirstPage',
  prevpage: 'PrevPage',
  nextpage: 'NextPage',
  lastpage: 'LastPage',
  goback: 'GoBack',
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Converts a PDF top Y-coordinate (origin bottom-left) into a 0..0.94 vertical
 * fraction from the top of the page. Returns undefined if coordinates are invalid.
 */
export function pdfTopYToFraction(
  destTopPdfY: number | undefined,
  pagePdfHeight: number | undefined
): number | undefined {
  if (
    typeof destTopPdfY !== 'number' ||
    !Number.isFinite(destTopPdfY) ||
    typeof pagePdfHeight !== 'number' ||
    !Number.isFinite(pagePdfHeight) ||
    pagePdfHeight <= 0
  ) {
    return undefined;
  }
  const rawFraction = (pagePdfHeight - destTopPdfY) / pagePdfHeight;
  return Number(clamp(rawFraction, 0, 0.94).toFixed(4));
}

/**
 * Parses an explicit PDF destination array (e.g. [pageRef, { name: 'XYZ' }, left, top, zoom])
 * into a 1-based page number and optional vertical landing coordinate.
 */
export async function parsePdfDestArray(
  destArray: unknown,
  resolvePageIndex: (ref: unknown) => Promise<number | null> | number | null,
  options?: {
    totalPages?: number;
    getPageHeight?: (pageNumber: number) => Promise<number | undefined> | number | undefined;
  }
): Promise<ParsedPdfDestination | null> {
  if (!Array.isArray(destArray) || destArray.length === 0) return null;

  const targetRef = destArray[0];
  let zeroBasedIndex: number | null = null;
  if (typeof targetRef === 'number' && Number.isInteger(targetRef) && targetRef >= 0) {
    zeroBasedIndex = targetRef;
  } else if (targetRef && typeof targetRef === 'object') {
    zeroBasedIndex = await resolvePageIndex(targetRef);
  }

  if (zeroBasedIndex === null || !Number.isInteger(zeroBasedIndex) || zeroBasedIndex < 0) {
    return null;
  }

  const pageNumber = zeroBasedIndex + 1;
  if (
    typeof options?.totalPages === 'number' &&
    options.totalPages > 0 &&
    pageNumber > options.totalPages
  ) {
    return null;
  }

  const rawFit = destArray[1];
  const fitName =
    typeof rawFit === 'string'
      ? rawFit.replace(/^\//, '')
      : rawFit && typeof rawFit === 'object' && 'name' in rawFit
      ? String((rawFit as { name?: unknown }).name ?? '').replace(/^\//, '')
      : '';

  let destTopPdfY: number | undefined;
  if (fitName === 'XYZ' && typeof destArray[3] === 'number' && Number.isFinite(destArray[3])) {
    destTopPdfY = destArray[3];
  } else if (
    (fitName === 'FitH' || fitName === 'FitBH') &&
    typeof destArray[2] === 'number' &&
    Number.isFinite(destArray[2])
  ) {
    destTopPdfY = destArray[2];
  } else if (
    fitName === 'FitR' &&
    typeof destArray[5] === 'number' &&
    Number.isFinite(destArray[5])
  ) {
    destTopPdfY = destArray[5];
  }

  let targetYFraction: number | undefined;
  if (destTopPdfY !== undefined && options?.getPageHeight) {
    const height = await options.getPageHeight(pageNumber);
    targetYFraction = pdfTopYToFraction(destTopPdfY, height);
  }

  return {
    pageNumber,
    ...(destTopPdfY !== undefined ? { destTopPdfY } : {}),
    ...(targetYFraction !== undefined ? { targetYFraction } : {}),
  };
}

/**
 * Validates and normalizes an external PDF URI annotation.
 * Strictly allows only https:, http:, and mailto: schemes to block javascript:/data: injection.
 */
export function sanitizeExternalLinkUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Normalizes supported ISO 32000 PDF Named navigation actions.
 */
export function normalizeNamedAction(rawAction: unknown): PdfNamedAction | null {
  if (typeof rawAction !== 'string') return null;
  const key = rawAction.trim().replace(/^\//, '').toLowerCase();
  return NAMED_ACTION_MAP[key] ?? null;
}

/**
 * Resolves a PDF Named action into a concrete page target or jump-back instruction.
 */
export function resolveNamedAction(
  action: PdfNamedAction,
  currentPage: number,
  totalPages: number
): { type: 'page'; pageNumber: number } | { type: 'back' } | null {
  if (totalPages < 1) return null;
  const safeCurrent = clamp(Math.floor(currentPage), 1, totalPages);
  switch (action) {
    case 'FirstPage':
      return { type: 'page', pageNumber: 1 };
    case 'PrevPage':
      return { type: 'page', pageNumber: Math.max(1, safeCurrent - 1) };
    case 'NextPage':
      return { type: 'page', pageNumber: Math.min(totalPages, safeCurrent + 1) };
    case 'LastPage':
      return { type: 'page', pageNumber: totalPages };
    case 'GoBack':
      return { type: 'back' };
    default:
      return null;
  }
}

/**
 * Projects a PDF user-space link rectangle [x1, y1, x2, y2] (bottom-left origin)
 * into CSS pixel coordinates (top-left origin) within the rendered page surface.
 * Ensures tiny superscript links remain comfortably tappable without overflowing page bounds.
 */
export function projectPdfLinkRectToViewport(
  rect: [number, number, number, number],
  pdfWidth: number,
  pdfHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  minHitSizePx = 12
): ViewportLinkBox | null {
  if (pdfWidth <= 0 || pdfHeight <= 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return null;
  }
  const [rx1, ry1, rx2, ry2] = rect;
  if (![rx1, ry1, rx2, ry2].every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return null;
  }

  const xMin = Math.min(rx1, rx2);
  const xMax = Math.max(rx1, rx2);
  const yMin = Math.min(ry1, ry2);
  const yMax = Math.max(ry1, ry2);

  const scaleX = viewportWidth / pdfWidth;
  const scaleY = viewportHeight / pdfHeight;

  let left = xMin * scaleX;
  let width = (xMax - xMin) * scaleX;
  let top = (pdfHeight - yMax) * scaleY;
  let height = (yMax - yMin) * scaleY;

  if (width <= 0.5 || height <= 0.5) return null;

  if (width < minHitSizePx) {
    const pad = (minHitSizePx - width) / 2;
    left -= pad;
    width = minHitSizePx;
  }
  if (height < minHitSizePx) {
    const pad = (minHitSizePx - height) / 2;
    top -= pad;
    height = minHitSizePx;
  }

  left = clamp(left, 0, Math.max(0, viewportWidth - 2));
  top = clamp(top, 0, Math.max(0, viewportHeight - 2));
  width = clamp(width, 2, viewportWidth - left);
  height = clamp(height, 2, viewportHeight - top);

  return {
    left: Number(left.toFixed(2)),
    top: Number(top.toFixed(2)),
    width: Number(width.toFixed(2)),
    height: Number(height.toFixed(2)),
  };
}

/**
 * Formats an accessible tooltip / aria-label for a PDF link annotation.
 */
export function formatPdfLinkLabel(params: {
  kind: PdfInternalLink['kind'];
  targetPage?: number;
  namedAction?: PdfNamedAction;
  url?: string;
}): string {
  if (params.kind === 'internal' && typeof params.targetPage === 'number') {
    return `Jump to page ${params.targetPage}`;
  }
  if (params.kind === 'named_action' && params.namedAction) {
    switch (params.namedAction) {
      case 'FirstPage':
        return 'Go to first page';
      case 'PrevPage':
        return 'Go to previous page';
      case 'NextPage':
        return 'Go to next page';
      case 'LastPage':
        return 'Go to last page';
      case 'GoBack':
        return 'Return to previous location';
    }
  }
  if (params.kind === 'external' && params.url) {
    try {
      const host = new URL(params.url).hostname;
      return host ? `Open external link (${host})` : 'Open external link';
    } catch {
      return 'Open external link';
    }
  }
  return 'Follow link';
}

/**
 * Pushes a reader location onto the jump-back history stack, deduplicating
 * consecutive identical locations and capping history depth.
 */
export function pushJumpHistory(
  stack: PdfJumpHistoryEntry[],
  entry: PdfJumpHistoryEntry,
  maxDepth = 20
): PdfJumpHistoryEntry[] {
  const sanitized: PdfJumpHistoryEntry = {
    pageNumber: Math.max(1, Math.floor(entry.pageNumber)),
    scrollTop: Math.max(0, Math.round(entry.scrollTop)),
    scrollLeft: Math.max(0, Math.round(entry.scrollLeft)),
    ...(entry.fromLabel ? { fromLabel: entry.fromLabel } : {}),
  };

  const top = stack[stack.length - 1];
  if (
    top &&
    top.pageNumber === sanitized.pageNumber &&
    Math.abs(top.scrollTop - sanitized.scrollTop) < 24
  ) {
    return stack;
  }

  const next = [...stack, sanitized];
  return next.length > maxDepth ? next.slice(next.length - maxDepth) : next;
}

/**
 * Pops the most recent origin entry from the jump-back history stack.
 */
export function popJumpHistory(
  stack: PdfJumpHistoryEntry[]
): { entry: PdfJumpHistoryEntry | null; nextStack: PdfJumpHistoryEntry[] } {
  if (stack.length === 0) {
    return { entry: null, nextStack: stack };
  }
  return {
    entry: stack[stack.length - 1],
    nextStack: stack.slice(0, -1),
  };
}
