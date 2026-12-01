/**
 * Pure layout & page-pairing logic for Optional 2-Page Landscape Spread on tablets & desktops.
 */

export const TWO_PAGE_SPREAD_MIN_WIDTH = 900;

export interface SpreadPagePair {
  leftPage: number;
  rightPage: number | null;
  isSpreadActive: boolean;
}

/**
 * Returns true when the viewport is wide enough (tablet/desktop landscape) to display
 * two textbook pages side by side cleanly without cramped typography.
 */
export function canUseTwoPageSpread(viewportWidth: number, viewportHeight?: number): boolean {
  if (!Number.isFinite(viewportWidth) || viewportWidth < TWO_PAGE_SPREAD_MIN_WIDTH) {
    return false;
  }
  if (typeof viewportHeight === 'number' && Number.isFinite(viewportHeight) && viewportHeight > 0) {
    return viewportWidth >= viewportHeight;
  }
  return true;
}

/**
 * Computes the visible [leftPage, rightPage] pair for the active page.
 * Keeps page 1 as cover/opening left page and pairs subsequent pages cleanly
 * so jumping directly to any page always keeps that page visible on screen.
 */
export function computeSpreadPages(
  currentPage: number,
  totalPages: number,
  spreadActive: boolean
): SpreadPagePair {
  const safeTotal = Math.max(1, Math.floor(totalPages));
  const clamped = Math.max(1, Math.min(safeTotal, Math.floor(currentPage)));

  if (!spreadActive || safeTotal < 2) {
    return {
      leftPage: clamped,
      rightPage: null,
      isSpreadActive: false,
    };
  }

  // Pair pages as (1,2), (3,4), (5,6)... so navigating to either page shows its natural spread
  const leftPage = clamped % 2 === 1 ? clamped : Math.max(1, clamped - 1);
  const rightPage = leftPage + 1 <= safeTotal ? leftPage + 1 : null;

  return {
    leftPage,
    rightPage,
    isSpreadActive: true,
  };
}

/**
 * Steps forward or backward by 2 pages in 2-Page Spread mode (or 1 page in single-page mode).
 */
export function stepSpreadPage(
  currentPage: number,
  direction: -1 | 1,
  totalPages: number,
  spreadActive: boolean
): number {
  const safeTotal = Math.max(1, Math.floor(totalPages));
  const clamped = Math.max(1, Math.min(safeTotal, Math.floor(currentPage)));
  if (!spreadActive || safeTotal < 2) {
    return Math.max(1, Math.min(safeTotal, clamped + direction));
  }
  const pair = computeSpreadPages(clamped, safeTotal, true);
  const nextLeft = pair.leftPage + direction * 2;
  if (nextLeft < 1) return 1;
  if (nextLeft > safeTotal) {
    // Land on the last valid left-page anchor
    return safeTotal % 2 === 1 ? safeTotal : Math.max(1, safeTotal - 1);
  }
  return nextLeft;
}

/**
 * Formats the folio label for either single-page or 2-page spread display.
 */
export function formatSpreadPageLabel(pair: SpreadPagePair, totalPages: number): string {
  if (pair.isSpreadActive && pair.rightPage !== null) {
    return `pp. ${pair.leftPage}–${pair.rightPage} / ${totalPages}`;
  }
  return `p. ${pair.leftPage} / ${totalPages}`;
}

/**
 * Partitions page-keyed items (such as in-document search matches) accurately between
 * the primary left canvas and optional companion right canvas in 2-Page Spread mode.
 */
export function partitionSpreadMatches<T extends { pageNumber: number }>(
  items: readonly T[],
  pair: SpreadPagePair
): { primary: T[]; secondary: T[] } {
  const primary: T[] = [];
  const secondary: T[] = [];
  for (const item of items) {
    if (item.pageNumber === pair.leftPage) {
      primary.push(item);
    } else if (pair.isSpreadActive && pair.rightPage !== null && item.pageNumber === pair.rightPage) {
      secondary.push(item);
    }
  }
  return { primary, secondary };
}
