import type { PdfRect } from '../types/vade';

/**
 * A positioned PDF text item in unscaled PDF user-space coordinates (origin bottom-left).
 */
export interface PositionedPdfTextItem {
  str: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function rectsOverlap(a: PositionedPdfTextItem, b: PdfRect, pad: number = 2): boolean {
  const bx1 = Math.min(b.x1, b.x2) - pad;
  const bx2 = Math.max(b.x1, b.x2) + pad;
  const by1 = Math.min(b.y1, b.y2) - pad;
  const by2 = Math.max(b.y1, b.y2) + pad;

  const overlapX = Math.min(a.x2, bx2) - Math.max(a.x1, bx1);
  const overlapY = Math.min(a.y2, by2) - Math.max(a.y1, by1);
  if (overlapX <= 0 || overlapY <= 0) return false;

  const itemW = Math.max(1, a.x2 - a.x1);
  const itemH = Math.max(1, a.y2 - a.y1);
  // Require meaningful vertical overlap (>= 30% of glyph height) and horizontal touch
  return overlapY / itemH >= 0.3 && overlapX / itemW >= 0.15;
}

/**
 * Extracts readable passage text from positioned PDF text items intersecting
 * one or more highlight rectangles, ordered top-to-bottom then left-to-right.
 */
export function extractTextForPdfRects(
  items: PositionedPdfTextItem[],
  rects: PdfRect[]
): string {
  if (!items.length || !rects.length) return '';

  const matched: PositionedPdfTextItem[] = [];
  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    if (rects.some((rc) => rectsOverlap(item, rc))) {
      matched.push(item);
    }
  }

  if (matched.length === 0) return '';

  // Sort top-to-bottom (higher y2 = higher on PDF page), grouping items on the same line
  matched.sort((a, b) => {
    const aMidY = (a.y1 + a.y2) / 2;
    const bMidY = (b.y1 + b.y2) / 2;
    const lineTol = Math.max(4, Math.min(a.y2 - a.y1, b.y2 - b.y1) * 0.55);
    if (Math.abs(aMidY - bMidY) > lineTol) {
      return bMidY - aMidY;
    }
    return a.x1 - b.x1;
  });

  // Join runs with natural spacing
  let out = '';
  let prev: PositionedPdfTextItem | null = null;
  for (const cur of matched) {
    const piece = cur.str.replace(/\s+/g, ' ');
    if (!prev) {
      out = piece.trimStart();
    } else {
      const sameLine = Math.abs((cur.y1 + cur.y2) / 2 - (prev.y1 + prev.y2) / 2) <= Math.max(4, (prev.y2 - prev.y1) * 0.6);
      if (sameLine) {
        const gap = cur.x1 - prev.x2;
        const needsSpace = gap > 1.5 && !out.endsWith(' ') && !piece.startsWith(' ');
        out += (needsSpace ? ' ' : '') + piece;
      } else {
        // Rejoin hyphenated line wraps cleanly
        if (out.endsWith('-')) {
          out = out.slice(0, -1) + piece.trimStart();
        } else {
          out += ' ' + piece.trimStart();
        }
      }
    }
    prev = cur;
  }

  return out.replace(/\s+/g, ' ').trim();
}
