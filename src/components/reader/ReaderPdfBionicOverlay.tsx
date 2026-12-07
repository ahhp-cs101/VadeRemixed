import React, { useEffect, useMemo, useRef } from 'react';
import type { ReaderPaperMode } from '../../types/vade';
import type { IndexedPdfWord } from '../../lib/pdfWordSelection';
import {
  buildPdfBionicSvgRectPath,
  computePdfWordsBionicGeometry,
  getPdfBionicThemeSpec,
  resolveReadableWordRange,
  type BionicReadingConfig,
  type PacerChunkSize,
} from '../../lib/bionicReading';
import {
  usePacerPageWordIndex,
  type PacerCursorStore,
} from '../../lib/pacerCursorStore';
import type { PageViewportMetrics } from './ReaderAnnotationLayer';

interface ReaderPdfBionicOverlayProps {
  pageViewport: PageViewportMetrics;
  pdfCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  words: IndexedPdfWord[];
  bionicConfig: BionicReadingConfig;
  paperMode: ReaderPaperMode;
  bitmapRevision?: number;
  pacerEnabled?: boolean;
  pacerActiveWordIndex?: number | null;
  pacerCursorStore?: PacerCursorStore;
  pageNumber?: number;
  pacerChunkSize?: PacerChunkSize;
}

/**
 * Pixel-calibrated Bionic Reading overlay rendered directly over PDF page canvases
 * in Vertical Scroll, Horizontal Page Flip, and 2-Page Spread views:
 * - Darkens/thickens leading fixation stems directly from the underlying PDF glyphs
 *   using sub-pixel synthetic bolding clipped strictly to each stem box (zero boxes/bars).
 * - Softens trailing word endings via a single paper-matched SVG veil path
 *   while exempting active Word Glow chunks so paced words remain 100% crisp.
 */
export const ReaderPdfBionicOverlay: React.FC<ReaderPdfBionicOverlayProps> = React.memo(
  ({
    pageViewport,
    pdfCanvasRef,
    words,
    bionicConfig,
    paperMode,
    bitmapRevision = 0,
    pacerEnabled = false,
    pacerActiveWordIndex = null,
    pacerCursorStore,
    pageNumber,
    pacerChunkSize = 1,
  }) => {
    const stemCanvasRef = useRef<HTMLCanvasElement>(null);

    const activeWordIndex = usePacerPageWordIndex(
      pacerCursorStore,
      pageNumber,
      Boolean(bionicConfig.enabled && bionicConfig.dimSuffix && pacerEnabled),
      pacerActiveWordIndex
    );

    const exemptIndices = useMemo(() => {
      if (!pacerEnabled || activeWordIndex === null || words.length === 0) {
        return undefined;
      }
      const indices = resolveReadableWordRange(words, activeWordIndex, pacerChunkSize);
      return indices.length > 0 ? new Set<number>(indices) : undefined;
    }, [pacerEnabled, activeWordIndex, pacerChunkSize, words]);

    // Static page-level bionic geometry (stemRects NEVER change on WPM pacer ticks)
    const baseGeometry = useMemo(() => {
      if (!bionicConfig.enabled || words.length === 0) {
        return { stemRects: [], suffixRects: [] };
      }
      return computePdfWordsBionicGeometry(
        words,
        bionicConfig.strength,
        bionicConfig.dimSuffix
      );
    }, [bionicConfig.enabled, bionicConfig.strength, bionicConfig.dimSuffix, words]);

    const activeSuffixRects = useMemo(() => {
      if (!bionicConfig.enabled || !bionicConfig.dimSuffix || baseGeometry.suffixRects.length === 0) {
        return [];
      }
      if (!exemptIndices) {
        return baseGeometry.suffixRects;
      }
      return baseGeometry.suffixRects.filter((r) => !exemptIndices.has(r.wordIndex));
    }, [bionicConfig.enabled, bionicConfig.dimSuffix, baseGeometry.suffixRects, exemptIndices]);

    const suffixPathD = useMemo(() => {
      if (activeSuffixRects.length === 0) {
        return '';
      }
      return buildPdfBionicSvgRectPath(activeSuffixRects, pageViewport, 0.35, 0.35);
    }, [activeSuffixRects, pageViewport]);

    const themeSpec = useMemo(
      () => getPdfBionicThemeSpec(paperMode, bionicConfig.strength),
      [paperMode, bionicConfig.strength]
    );

    const paperFilterClass =
      paperMode === 'eink-dark'
        ? 'vade-pdf-eink-dark-paper'
        : paperMode === 'eink'
        ? 'vade-pdf-eink-paper'
        : paperMode === 'night'
        ? 'vade-pdf-night-paper'
        : '';

    // Stamp bolded stem glyph passes directly onto the synced overlay canvas whenever
    // the underlying PDF bitmap, bionic strength, or viewport updates.
    useEffect(() => {
      const overlay = stemCanvasRef.current;
      if (!overlay) return;
      if (!bionicConfig.enabled || baseGeometry.stemRects.length === 0) {
        overlay.width = 0;
        overlay.height = 0;
        return;
      }

      const src = pdfCanvasRef.current;
      if (!src || src.width <= 0 || src.height <= 0) {
        return;
      }

      const cw = src.width;
      const ch = src.height;
      if (overlay.width !== cw || overlay.height !== ch) {
        overlay.width = cw;
        overlay.height = ch;
      }

      const ctx = overlay.getContext('2d');
      if (!ctx) return;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, cw, ch);

      const scaleX = cw / Math.max(1, pageViewport.pdfWidth);
      const scaleY = ch / Math.max(1, pageViewport.pdfHeight);
      const dprFactor = Math.max(1, cw / Math.max(1, pageViewport.width));

      ctx.save();
      if (typeof Path2D !== 'undefined') {
        const clipPath = new Path2D();
        for (let i = 0; i < baseGeometry.stemRects.length; i++) {
          const r = baseGeometry.stemRects[i];
          const px = r.x1 * scaleX - 0.6 * dprFactor;
          const py = (pageViewport.pdfHeight - r.y2) * scaleY - 0.5 * dprFactor;
          const pw = Math.max(1, (r.x2 - r.x1) * scaleX + 1.2 * dprFactor);
          const ph = Math.max(1, (r.y2 - r.y1) * scaleY + 1.0 * dprFactor);
          clipPath.rect(px, py, pw, ph);
        }
        ctx.clip(clipPath);
      } else {
        ctx.beginPath();
        for (let i = 0; i < baseGeometry.stemRects.length; i++) {
          const r = baseGeometry.stemRects[i];
          const px = r.x1 * scaleX - 0.6 * dprFactor;
          const py = (pageViewport.pdfHeight - r.y2) * scaleY - 0.5 * dprFactor;
          const pw = Math.max(1, (r.x2 - r.x1) * scaleX + 1.2 * dprFactor);
          const ph = Math.max(1, (r.y2 - r.y1) * scaleY + 1.0 * dprFactor);
          ctx.rect(px, py, pw, ph);
        }
        ctx.clip();
      }

      ctx.globalAlpha = themeSpec.stemAlpha;
      for (const offset of themeSpec.stemOffsetsCssPx) {
        ctx.drawImage(src, offset.dx * dprFactor, offset.dy * dprFactor, cw, ch);
      }
      ctx.restore();
    }, [
      bionicConfig.enabled,
      baseGeometry.stemRects,
      pageViewport,
      pdfCanvasRef,
      themeSpec,
      bitmapRevision,
    ]);

    useEffect(() => {
      const overlay = stemCanvasRef.current;
      return () => {
        if (overlay) {
          overlay.width = 0;
          overlay.height = 0;
        }
      };
    }, []);

    if (!bionicConfig.enabled || words.length === 0 || baseGeometry.stemRects.length === 0) {
      return null;
    }

    return (
      <div
        data-testid="pdf-bionic-overlay"
        data-bionic-active="true"
        data-bionic-strength={bionicConfig.strength}
        data-bionic-dim={bionicConfig.dimSuffix ? 'true' : 'false'}
        data-bionic-stems={baseGeometry.stemRects.length}
        aria-hidden="true"
        className="pointer-events-none select-none absolute inset-0 w-full h-full z-[5] overflow-hidden"
      >
        <canvas
          ref={stemCanvasRef}
          data-testid="pdf-bionic-stem-canvas"
          className={`block w-full h-full ${paperFilterClass}`}
          style={{ mixBlendMode: themeSpec.blendMode }}
        />
        {suffixPathD && (
          <svg
            data-testid="pdf-bionic-suffix-overlay"
            viewBox={`0 0 ${pageViewport.width} ${pageViewport.height}`}
            className="pointer-events-none select-none absolute inset-0 w-full h-full"
          >
            <path
              data-testid="pdf-bionic-suffix-path"
              d={suffixPathD}
              fill={themeSpec.suffixVeilRgba}
            />
          </svg>
        )}
      </div>
    );
  }
);

ReaderPdfBionicOverlay.displayName = 'ReaderPdfBionicOverlay';
