import React, { useMemo } from 'react';
import type { ReaderPaperMode } from '../../types/vade';
import type { IndexedPdfWord } from '../../lib/pdfWordSelection';
import {
  getWordGlowThemeSpec,
  resolveReadableWordRange,
  type PacerChunkSize,
} from '../../lib/bionicReading';
import {
  usePacerPageWordIndex,
  type PacerCursorStore,
} from '../../lib/pacerCursorStore';
import type { PageViewportMetrics } from './ReaderAnnotationLayer';

interface ReaderPdfWordGlowOverlayProps {
  pageViewport: PageViewportMetrics;
  words: IndexedPdfWord[];
  activeWordIndex?: number | null;
  pacerCursorStore?: PacerCursorStore;
  pageNumber?: number;
  enabled?: boolean;
  chunkSize: PacerChunkSize;
  paperMode: ReaderPaperMode;
}

/**
 * High-precision SVG Word-by-Word Glow overlay rendered directly over PDF pages
 * in Vertical Scroll, Horizontal Page Flip, and Two-Page Spread views.
 * Merges consecutive active words on the same logical line so 1-3 word chunks
 * glow cleanly without covering underlying bitmap glyphs.
 */
export const ReaderPdfWordGlowOverlay: React.FC<ReaderPdfWordGlowOverlayProps> = React.memo(
  ({
    pageViewport,
    words,
    activeWordIndex: activeWordIndexProp = null,
    pacerCursorStore,
    pageNumber,
    enabled = true,
    chunkSize,
    paperMode,
  }) => {
    const resolvedActiveWordIndex = usePacerPageWordIndex(
      pacerCursorStore,
      pageNumber,
      enabled,
      activeWordIndexProp
    );

    const glowBoxes = useMemo(() => {
      if (!enabled || resolvedActiveWordIndex === null || words.length === 0) return [];
      const activeIndices = resolveReadableWordRange(words, resolvedActiveWordIndex, chunkSize);
      if (activeIndices.length === 0) return [];

      const boxes: Array<{
        x1: number;
        y1: number;
        x2: number;
        y2: number;
        lineIndex: number;
        column: number;
      }> = [];

      for (const idx of activeIndices) {
        const w = words[idx];
        if (!w) continue;
        const last = boxes[boxes.length - 1];
        if (last && last.lineIndex === w.lineIndex && last.column === w.column) {
          last.x1 = Math.min(last.x1, w.x1);
          last.y1 = Math.min(last.y1, w.y1);
          last.x2 = Math.max(last.x2, w.x2);
          last.y2 = Math.max(last.y2, w.y2);
        } else {
          boxes.push({
            x1: w.x1,
            y1: w.y1,
            x2: w.x2,
            y2: w.y2,
            lineIndex: w.lineIndex,
            column: w.column,
          });
        }
      }
      return boxes;
    }, [enabled, words, resolvedActiveWordIndex, chunkSize]);

    if (glowBoxes.length === 0) return null;

    const spec = getWordGlowThemeSpec(paperMode);
    const padX = 3;
    const padY = 2;

    return (
      <svg
        data-testid="pdf-word-glow-overlay"
        aria-hidden="true"
        viewBox={`0 0 ${pageViewport.width} ${pageViewport.height}`}
        className="pointer-events-none select-none absolute inset-0 w-full h-full z-15 overflow-visible"
        style={{
          filter: spec.isEink || spec.shadowCss === 'none' ? undefined : spec.shadowCss,
        }}
      >
        {glowBoxes.map((b, i) => {
          const left = b.x1 * pageViewport.scale - padX;
          const top = (pageViewport.pdfHeight - b.y2) * pageViewport.scale - padY;
          const width = Math.max(8, (b.x2 - b.x1) * pageViewport.scale + padX * 2);
          const height = Math.max(10, (b.y2 - b.y1) * pageViewport.scale + padY * 2);
          return (
            <rect
              key={`${b.lineIndex}_${i}`}
              data-testid="pdf-word-glow-rect"
              x={left.toFixed(1)}
              y={top.toFixed(1)}
              width={width.toFixed(1)}
              height={height.toFixed(1)}
              rx={spec.isEink ? 2 : 5}
              fill={spec.fillRgba}
              stroke={spec.strokeColor}
              strokeWidth={spec.strokeWidthPx}
            />
          );
        })}
      </svg>
    );
  }
);
