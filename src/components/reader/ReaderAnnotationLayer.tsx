import React from 'react';
import type { HighlightColor, PdfAnnotation, PdfInkPoint, PdfRect } from '../../types/vade';
import { getEinkHighlightStyle } from '../../lib/displayTheme';
import {
  computePressureStrokeWidth,
  inkStrokeToSvgPath,
  normalizeHighlightRects,
} from '../../lib/annotationGeometry';
import {
  projectPdfLinkRectToViewport,
  type PdfInternalLink,
} from '../../lib/pdfInternalLinks';
import type { InDocPageMatch } from '../../lib/inDocSearch';
import { HIGHLIGHT_STYLES, type ReaderTool } from './highlightPalette';

export interface PageViewportMetrics {
  width: number;
  height: number;
  scale: number;
  pdfWidth: number;
  pdfHeight: number;
}

interface ReaderAnnotationLayerProps {
  pageViewport: PageViewportMetrics;
  annotations: PdfAnnotation[];
  searchMatches: InDocPageMatch[];
  activeSearchMatchId?: string | null;
  pageLinks: PdfInternalLink[];
  liveInkStroke: PdfInkPoint[] | null;
  highlightColor: HighlightColor;
  penStrokeWidth: number;
  tool: ReaderTool;
  isEinkReader: boolean;
  isDarkEink?: boolean;
  nightPaper: boolean;
  onSelectAnnotation: (annotationId: string) => void;
  onActivatePdfLink: (link: PdfInternalLink) => void;
}

/**
 * Isolated, memoized SVG + Links annotation layer.
 * Keeps pointer-move ink strokes & highlight taps decoupled from ReaderTopBar, TOC,
 * and bottom dock state so stylus/finger drawing stays smooth on mid-range tablets and E-Ink.
 */
export const ReaderAnnotationLayer: React.FC<ReaderAnnotationLayerProps> = React.memo(
  ({
    pageViewport,
    annotations,
    searchMatches,
    activeSearchMatchId,
    pageLinks,
    liveInkStroke,
    highlightColor,
    penStrokeWidth,
    tool,
    isEinkReader,
    isDarkEink = false,
    nightPaper,
    onSelectAnnotation,
    onActivatePdfLink,
  }) => {
    return (
      <>
        {/* Unified Single-Pass SVG Highlight Layer (multiply on Daylight/E-Ink, screen on OLED Night) */}
        <svg
          data-testid="pdf-highlight-svg"
          width={pageViewport.width}
          height={pageViewport.height}
          viewBox={`0 0 ${pageViewport.width} ${pageViewport.height}`}
          className="absolute inset-0 z-10 pointer-events-none"
          style={{
            mixBlendMode: nightPaper || isDarkEink ? 'screen' : 'multiply',
          }}
        >
          {annotations
            .filter((ann) => ann.kind === 'highlight')
            .map((ann) => {
              const styleInfo = HIGHLIGHT_STYLES[ann.color] ?? HIGHLIGHT_STYLES.amber;
              const einkStyle = getEinkHighlightStyle(ann.color, isDarkEink);
              const mergedRects = normalizeHighlightRects(ann.rects);
              const fillColor = isEinkReader
                ? einkStyle.fill
                : nightPaper
                ? styleInfo.nightFill
                : styleInfo.daylightFill;
              const groupOpacity = isEinkReader
                ? einkStyle.opacity
                : nightPaper
                ? 0.78
                : 0.72;
              return (
                <g
                  key={ann.id}
                  data-testid="pdf-highlight-group"
                  data-annotation-id={ann.id}
                  data-annotation-color={ann.color}
                  opacity={groupOpacity}
                  className={
                    tool === 'read' ? 'pointer-events-auto cursor-pointer' : 'pointer-events-none'
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectAnnotation(ann.id);
                  }}
                >
                  {mergedRects.map((rc, idx) => {
                    const left = rc.x1 * pageViewport.scale;
                    const top = (pageViewport.pdfHeight - rc.y2) * pageViewport.scale;
                    const width = Math.max(6, (rc.x2 - rc.x1) * pageViewport.scale);
                    const height = Math.max(6, (rc.y2 - rc.y1) * pageViewport.scale);
                    return (
                      <rect
                        key={`${ann.id}_${idx}`}
                        x={left}
                        y={top}
                        width={width}
                        height={height}
                        rx={2}
                        ry={2}
                        fill={fillColor}
                      />
                    );
                  })}
                </g>
              );
            })}
        </svg>

        {/* In-Document Search Match Highlights directly over PDF text */}
        {searchMatches.length > 0 && (
          <svg
            data-testid="pdf-search-match-svg"
            width={pageViewport.width}
            height={pageViewport.height}
            viewBox={`0 0 ${pageViewport.width} ${pageViewport.height}`}
            className="absolute inset-0 z-14 pointer-events-none"
          >
            {searchMatches.map((m) => {
              const isActive = activeSearchMatchId === m.id;
              return (
                <g
                  key={m.id}
                  data-testid="in-doc-search-match"
                  data-active-match={isActive ? 'true' : 'false'}
                >
                  {m.rects.map((rc, rIdx) => {
                    const left = rc.x1 * pageViewport.scale;
                    const top = (pageViewport.pdfHeight - rc.y2) * pageViewport.scale;
                    const width = Math.max(6, (rc.x2 - rc.x1) * pageViewport.scale);
                    const height = Math.max(8, (rc.y2 - rc.y1) * pageViewport.scale);
                    return (
                      <rect
                        key={`${m.id}_${rIdx}`}
                        x={left - 1}
                        y={top - 1}
                        width={width + 2}
                        height={height + 2}
                        rx={2}
                        fill={
                          isDarkEink
                            ? isActive
                              ? 'rgba(255,255,255,0.34)'
                              : 'rgba(255,255,255,0.16)'
                            : isEinkReader
                            ? isActive
                              ? 'rgba(0,0,0,0.22)'
                              : 'rgba(0,0,0,0.08)'
                            : isActive
                            ? 'rgba(245, 158, 11, 0.42)'
                            : 'rgba(250, 204, 21, 0.24)'
                        }
                        stroke={
                          isDarkEink
                            ? '#FFFFFF'
                            : isEinkReader
                            ? '#000000'
                            : isActive
                            ? '#D97706'
                            : '#CA8A04'
                        }
                        strokeWidth={isActive ? 2 : 1}
                      />
                    );
                  })}
                </g>
              );
            })}
          </svg>
        )}

        {/* Crisp Normal-Blend SVG Layer for Underlines, Freehand Pen Ink, Note Badges & Live Stylus Strokes */}
        <svg
          data-testid="pdf-ink-underline-svg"
          width={pageViewport.width}
          height={pageViewport.height}
          viewBox={`0 0 ${pageViewport.width} ${pageViewport.height}`}
          className="absolute inset-0 z-15 pointer-events-none"
        >
          {annotations
            .filter((ann) => ann.kind === 'underline')
            .map((ann) => {
              const styleInfo = HIGHLIGHT_STYLES[ann.color] ?? HIGHLIGHT_STYLES.amber;
              const strokeColor = isEinkReader
                ? getEinkHighlightStyle(ann.color, isDarkEink).stroke
                : nightPaper
                ? styleInfo.nightStroke
                : styleInfo.daylightStroke;
              const mergedRects = normalizeHighlightRects(ann.rects);
              const sw = Math.max(1.8, 1.9 * pageViewport.scale);
              return (
                <g
                  key={ann.id}
                  data-testid="pdf-underline-group"
                  data-annotation-id={ann.id}
                  className={
                    tool === 'read' ? 'pointer-events-auto cursor-pointer' : 'pointer-events-none'
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectAnnotation(ann.id);
                  }}
                >
                  {mergedRects.map((rc, idx) => {
                    const x1 = rc.x1 * pageViewport.scale;
                    const x2 = Math.max(x1 + 6, rc.x2 * pageViewport.scale);
                    const yBottom = (pageViewport.pdfHeight - rc.y1) * pageViewport.scale + 1;
                    return (
                      <g key={`${ann.id}_ul_${idx}`}>
                        <line
                          x1={x1}
                          y1={yBottom}
                          x2={x2}
                          y2={yBottom}
                          stroke="transparent"
                          strokeWidth={14}
                        />
                        <line
                          x1={x1}
                          y1={yBottom}
                          x2={x2}
                          y2={yBottom}
                          stroke={strokeColor}
                          strokeWidth={sw}
                          strokeLinecap="round"
                        />
                      </g>
                    );
                  })}
                </g>
              );
            })}

          {/* Subtle note indicator dot on highlights/underlines that have attached clinical notes */}
          {annotations
            .filter((ann) => Boolean(ann.noteText) && ann.rects.length > 0)
            .map((ann) => {
              const first = ann.rects[0];
              const cx = Math.min(pageViewport.width - 8, first.x2 * pageViewport.scale + 4);
              const cy = Math.max(8, (pageViewport.pdfHeight - first.y2) * pageViewport.scale + 4);
              return (
                <circle
                  key={`${ann.id}_note_dot`}
                  cx={cx}
                  cy={cy}
                  r={4.5}
                  fill={isDarkEink ? '#FFFFFF' : isEinkReader ? '#000000' : '#1E4D45'}
                  stroke={isDarkEink ? '#000000' : '#FFFFFF'}
                  strokeWidth={1.5}
                  className={
                    tool === 'read' ? 'pointer-events-auto cursor-pointer' : 'pointer-events-none'
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectAnnotation(ann.id);
                  }}
                />
              );
            })}

          {annotations
            .filter((ann) => ann.kind === 'ink' && ann.strokes && ann.strokes.length > 0)
            .map((ann) => {
              const styleInfo = HIGHLIGHT_STYLES[ann.color] ?? HIGHLIGHT_STYLES.amber;
              const strokeColor = isEinkReader
                ? getEinkHighlightStyle(ann.color, isDarkEink).stroke
                : nightPaper
                ? styleInfo.nightStroke
                : styleInfo.daylightStroke;
              const sw = computePressureStrokeWidth(ann.strokeWidth ?? 2.2, pageViewport.scale);
              return (
                <g
                  key={ann.id}
                  data-testid="pdf-ink-group"
                  data-annotation-id={ann.id}
                  className={
                    tool === 'read' ? 'pointer-events-auto cursor-pointer' : 'pointer-events-none'
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectAnnotation(ann.id);
                  }}
                >
                  {ann.strokes!.map((stroke, idx) => {
                    const d = inkStrokeToSvgPath(
                      stroke,
                      pageViewport.pdfHeight,
                      pageViewport.scale
                    );
                    if (!d) return null;
                    return (
                      <g key={`${ann.id}_st_${idx}`}>
                        <path
                          d={d}
                          fill="none"
                          stroke="transparent"
                          strokeWidth={Math.max(14, sw + 10)}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        <path
                          d={d}
                          fill="none"
                          stroke={strokeColor}
                          strokeWidth={sw}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          opacity={0.94}
                        />
                      </g>
                    );
                  })}
                </g>
              );
            })}

          {/* Active live stylus/pen stroke preview */}
          {liveInkStroke && liveInkStroke.length >= 2 && (
            <path
              data-testid="pdf-live-ink-path"
              d={inkStrokeToSvgPath(liveInkStroke, pageViewport.pdfHeight, pageViewport.scale)}
              fill="none"
              stroke={
                isEinkReader
                  ? getEinkHighlightStyle(highlightColor, isDarkEink).stroke
                  : nightPaper
                  ? HIGHLIGHT_STYLES[highlightColor].nightStroke
                  : HIGHLIGHT_STYLES[highlightColor].daylightStroke
              }
              strokeWidth={computePressureStrokeWidth(penStrokeWidth, pageViewport.scale)}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={0.9}
            />
          )}
        </svg>

        {/* Interactive PDF Internal Hyperlinks & Safe External Link Layer (Read mode only) */}
        {pageLinks.length > 0 && (
          <div
            data-testid="pdf-links-layer"
            data-links-active={tool === 'read' ? 'true' : 'false'}
            className="absolute inset-0 z-[18] pointer-events-none"
          >
            {pageLinks.map((link) => {
              const box = projectPdfLinkRectToViewport(
                link.rect,
                pageViewport.pdfWidth,
                pageViewport.pdfHeight,
                pageViewport.width,
                pageViewport.height
              );
              if (!box) return null;
              const interactiveClass =
                tool === 'read' ? 'pointer-events-auto cursor-pointer' : 'pointer-events-none';
              const visualClass = isDarkEink
                ? 'border-b border-dotted border-white/80 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-white'
                : isEinkReader
                ? 'border-b border-dotted border-black/75 hover:bg-black/10 focus-visible:outline-2 focus-visible:outline-black'
                : nightPaper
                ? 'border-b border-dotted border-[#66BFAF]/50 hover:bg-[#4DA897]/18 focus-visible:outline-2 focus-visible:outline-[#66BFAF]'
                : 'border-b border-dotted border-[#1E4D45]/40 hover:bg-[#1E4D45]/12 focus-visible:outline-2 focus-visible:outline-[#1E4D45]';

              if (link.kind === 'external' && link.url) {
                return (
                  <a
                    key={link.id}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="pdf-external-link"
                    data-link-kind="external"
                    aria-label={link.label}
                    title={link.label}
                    onClick={(e) => {
                      e.stopPropagation();
                      const sel = window.getSelection();
                      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
                        e.preventDefault();
                      }
                    }}
                    className={`absolute block rounded-[2px] transition-colors ${interactiveClass} ${visualClass}`}
                    style={{
                      left: `${box.left}px`,
                      top: `${box.top}px`,
                      width: `${box.width}px`,
                      height: `${box.height}px`,
                    }}
                  />
                );
              }

              return (
                <button
                  key={link.id}
                  type="button"
                  data-testid="pdf-internal-link"
                  data-link-kind={link.kind}
                  data-target-page={link.targetPage ?? ''}
                  aria-label={link.label}
                  title={link.label}
                  tabIndex={tool === 'read' ? 0 : -1}
                  onClick={(e) => {
                    e.stopPropagation();
                    const sel = window.getSelection();
                    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
                      return;
                    }
                    onActivatePdfLink(link);
                  }}
                  className={`absolute block rounded-[2px] bg-transparent transition-colors ${interactiveClass} ${visualClass}`}
                  style={{
                    left: `${box.left}px`,
                    top: `${box.top}px`,
                    width: `${box.width}px`,
                    height: `${box.height}px`,
                  }}
                />
              );
            })}
          </div>
        )}
      </>
    );
  }
);

ReaderAnnotationLayer.displayName = 'ReaderAnnotationLayer';
