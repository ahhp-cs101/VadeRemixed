import type { PdfRect } from '../types/vade';

export interface SearchableTextSpan {
  str: string;
  x: number;      // PDF user-space left X
  y: number;      // PDF user-space baseline/bottom Y
  width: number;  // PDF user-space width
  height: number; // PDF user-space height
}

export interface InDocPageMatch {
  id: string;
  pageNumber: number;
  matchIndexInPage: number;
  excerpt: string;
  rects: PdfRect[];
}

/**
 * Finds all case-insensitive occurrences of `query` inside a page's PDF text spans
 * and returns exact PDF user-space highlight bounding rectangles for each match.
 */
export function findMatchesInPageTextItems(
  spans: SearchableTextSpan[],
  query: string,
  pageNumber: number
): InDocPageMatch[] {
  const needle = query.trim().toLowerCase();
  if (needle.length < 2 || spans.length === 0) return [];

  // Build normalized concatenated string with span char offsets so cross-span matches work too
  const segments: {
    span: SearchableTextSpan;
    startChar: number;
    endChar: number;
  }[] = [];

  let fullText = '';
  for (const span of spans) {
    if (!span.str) continue;
    const needsSpace =
      fullText.length > 0 &&
      !/\s$/.test(fullText) &&
      !/^\s/.test(span.str);
    if (needsSpace) {
      fullText += ' ';
    }
    const startChar = fullText.length;
    fullText += span.str;
    const endChar = fullText.length;
    segments.push({ span, startChar, endChar });
  }

  const lowerFull = fullText.toLowerCase();
  const matches: InDocPageMatch[] = [];
  let cursor = 0;
  let matchIndexInPage = 0;

  while (cursor < lowerFull.length) {
    const foundAt = lowerFull.indexOf(needle, cursor);
    if (foundAt < 0) break;
    const foundEnd = foundAt + needle.length;

    const rects: PdfRect[] = [];
    for (const seg of segments) {
      if (seg.endChar <= foundAt || seg.startChar >= foundEnd) continue;
      const segLen = Math.max(1, seg.endChar - seg.startChar);
      const overlapStart = Math.max(foundAt, seg.startChar) - seg.startChar;
      const overlapEnd = Math.min(foundEnd, seg.endChar) - seg.startChar;
      const fracStart = overlapStart / segLen;
      const fracEnd = overlapEnd / segLen;

      const x1 = seg.span.x + seg.span.width * fracStart;
      const x2 = Math.max(x1 + 2, seg.span.x + seg.span.width * fracEnd);
      const h = Math.max(8, seg.span.height);
      const y1 = seg.span.y - h * 0.18;
      const y2 = seg.span.y + h * 1.02;

      rects.push({ x1, y1, x2, y2 });
    }

    if (rects.length > 0) {
      const ctxStart = Math.max(0, foundAt - 32);
      const ctxEnd = Math.min(fullText.length, foundEnd + 42);
      const excerpt = fullText.slice(ctxStart, ctxEnd).replace(/\s+/g, ' ').trim();
      matches.push({
        id: `m-${pageNumber}-${matchIndexInPage}`,
        pageNumber,
        matchIndexInPage,
        excerpt,
        rects,
      });
      matchIndexInPage++;
    }

    cursor = foundEnd;
  }

  return matches;
}
