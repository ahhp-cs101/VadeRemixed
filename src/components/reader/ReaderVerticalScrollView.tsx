import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  HighlightColor,
  PdfAnnotation,
  PdfRect,
  ReaderPaperMode,
} from '../../types/vade';
import type { InDocPageMatch } from '../../lib/inDocSearch';
import type { PdfInternalLink } from '../../lib/pdfInternalLinks';
import { computeSafeCanvasDpr } from '../../lib/pdfZoom';
import {
  readEmbeddedPdfAnnotations,
  readPageInternalLinks,
} from '../../lib/pdfReaderEngine';
import { extractCanonicalPositionedTextItems } from '../../lib/pdfCoordinateTransform';
import type { PositionedPdfTextItem } from '../../lib/pdfTextExtract';
import {
  buildPageWordSpatialIndex,
  type PageWordSpatialIndex,
} from '../../lib/pdfWordSelection';
import { isNativeAndroid } from '../../lib/nativeSafBridge';
import {
  ReaderAnnotationLayer,
  type PageViewportMetrics,
} from './ReaderAnnotationLayer';
import {
  ReaderSelectionOverlay,
  type ReaderSelectionOverlayHandle,
} from './ReaderSelectionOverlay';
import type { ReaderTool } from './highlightPalette';

interface ReaderVerticalScrollViewProps {
  pdfDoc: PDFDocumentProxy;
  bookId: string;
  totalPages: number;
  currentPage: number;
  targetWidth: number;
  zoom: number;
  paperMode: ReaderPaperMode;
  annotations: PdfAnnotation[];
  searchMatchesByPage: Map<number, InDocPageMatch[]>;
  activeSearchMatchId?: string | null;
  highlightColor: HighlightColor;
  penStrokeWidth: number;
  tool?: ReaderTool;
  activeSelectionPage?: number | null;
  selectionClearNonce?: number;
  onVisiblePageChange: (pageNumber: number) => void;
  onSelectAnnotation: (annotationId: string) => void;
  onActivatePdfLink: (link: PdfInternalLink) => void;
  onToggleChrome: () => void;
  onSelectionCommit?: (draft: { text: string; rects: PdfRect[]; pageNumber: number } | null) => void;
  onSwipeAnnotationCommit?: (
    kind: 'highlight' | 'underline',
    draft: { text: string; rects: PdfRect[]; pageNumber: number }
  ) => void;
  onSelectionDraggingChange?: (dragging: boolean) => void;
}

interface VerticalPageTileProps {
  pdfDoc: PDFDocumentProxy;
  bookId: string;
  pageNumber: number;
  isScrolling: boolean;
  targetWidth: number;
  zoom: number;
  estWidth: number;
  estHeight: number;
  paperMode: ReaderPaperMode;
  annotations: PdfAnnotation[];
  searchMatches: InDocPageMatch[];
  activeSearchMatchId?: string | null;
  highlightColor: HighlightColor;
  penStrokeWidth: number;
  tool: ReaderTool;
  activeSelectionPage: number | null;
  selectionClearNonce: number;
  onSelectAnnotation: (annotationId: string) => void;
  onActivatePdfLink: (link: PdfInternalLink) => void;
  onSelectionCommit?: (draft: { text: string; rects: PdfRect[]; pageNumber: number } | null) => void;
  onSwipeAnnotationCommit?: (
    kind: 'highlight' | 'underline',
    draft: { text: string; rects: PdfRect[]; pageNumber: number }
  ) => void;
  onSelectionDraggingChange?: (dragging: boolean) => void;
  onSuppressContainerTap: (ms?: number) => void;
}

/**
 * Computes the strict sliding window of mounted page tiles `[startPage .. endPage]`
 * around `centerPage` so even 13,485-page textbooks mount at most `2 * overscan + 1`
 * DOM nodes and canvases (5 tiles when overscan = 2).
 */
export function computeVerticalWindowRange(
  centerPage: number,
  totalPages: number,
  overscan: number = 2
): { startPage: number; endPage: number } {
  const safeTotal = Math.max(1, totalPages);
  const clampedCenter = Math.max(1, Math.min(safeTotal, Math.round(centerPage)));
  const startPage = Math.max(1, clampedCenter - overscan);
  const endPage = Math.min(safeTotal, clampedCenter + overscan);
  return { startPage, endPage };
}

const TILE_LABEL_AND_GAP_PX = 38;
const SCROLL_SETTLE_DELAY_MS = 240;

const VerticalPageTile: React.FC<VerticalPageTileProps> = React.memo(
  ({
    pdfDoc,
    bookId,
    pageNumber,
    isScrolling,
    targetWidth,
    zoom,
    estWidth,
    estHeight,
    paperMode,
    annotations,
    searchMatches,
    activeSearchMatchId,
    highlightColor,
    penStrokeWidth,
    tool,
    activeSelectionPage,
    selectionClearNonce,
    onSelectAnnotation,
    onActivatePdfLink,
    onSelectionCommit,
    onSwipeAnnotationCommit,
    onSelectionDraggingChange,
    onSuppressContainerTap,
  }) => {
    const tileRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const swipeOverlayRef = useRef<HTMLDivElement>(null);
    const selectionOverlayRef = useRef<ReaderSelectionOverlayHandle | null>(null);
    const [viewport, setViewport] = useState<PageViewportMetrics | null>(null);
    const viewportRef = useRef<PageViewportMetrics | null>(null);
    viewportRef.current = viewport;
    const [embeddedAnnots, setEmbeddedAnnots] = useState<PdfAnnotation[]>([]);
    const [links, setLinks] = useState<PdfInternalLink[]>([]);

    const renderedCrispKeyRef = useRef<string | null>(null);
    const pageTextItemsRef = useRef<PositionedPdfTextItem[]>([]);
    const spatialIndexCacheRef = useRef<{
      itemsRef: PositionedPdfTextItem[];
      pdfWidth: number;
      index: PageWordSpatialIndex;
    } | null>(null);
    const longPressTimerRef = useRef<number | null>(null);
    const longPressOriginRef = useRef<{
      pointerId: number;
      clientX: number;
      clientY: number;
    } | null>(null);
    const activeSwipePointerRef = useRef<number | null>(null);
    const suppressNextDoubleClickUntilRef = useRef<number>(0);
    const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
    const nativeAndroid = useMemo(() => isNativeAndroid(), []);

    const isEinkLight = paperMode === 'eink';
    const isEinkDark = paperMode === 'eink-dark';
    const isEinkReader = isEinkLight || isEinkDark;
    const nightPaper = paperMode === 'night';
    const isSwipeTool = tool === 'highlight' || tool === 'underline';

    const cancelPendingLongPress = useCallback(() => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      longPressOriginRef.current = null;
    }, []);

    // Release live canvas GPU backing store immediately when this tile leaves the virtual window
    useEffect(() => {
      return () => {
        cancelPendingLongPress();
        pageTextItemsRef.current = [];
        spatialIndexCacheRef.current = null;
        const liveCanvas = canvasRef.current;
        if (liveCanvas) {
          liveCanvas.width = 0;
          liveCanvas.height = 0;
        }
      };
    }, [cancelPendingLongPress]);

    // Clear this tile's handles whenever another page owns selection or parent clears
    useEffect(() => {
      if (activeSelectionPage !== pageNumber && selectionOverlayRef.current?.isActive()) {
        selectionOverlayRef.current.clear();
      }
    }, [activeSelectionPage, pageNumber, selectionClearNonce]);

    const visibleAnnots = useMemo(() => {
      const local = annotations.filter((a) => a.pageNumber === pageNumber);
      return [...embeddedAnnots, ...local];
    }, [annotations, embeddedAnnots, pageNumber]);

    const getSpatialIndex = useCallback((): PageWordSpatialIndex => {
      const vp = viewportRef.current;
      const pdfWidth = vp?.pdfWidth ?? 612;
      const items = pageTextItemsRef.current;
      const cached = spatialIndexCacheRef.current;
      if (cached && cached.itemsRef === items && cached.pdfWidth === pdfWidth) {
        return cached.index;
      }
      const index = buildPageWordSpatialIndex(items, pdfWidth);
      spatialIndexCacheRef.current = { itemsRef: items, pdfWidth, index };
      return index;
    }, []);

    useEffect(() => {
      const crispKey = `${bookId}|${pageNumber}|${targetWidth}|${zoom.toFixed(3)}`;
      // Skip redundant re-render if already rendered crisply & hydrated for this geometry
      if (!isScrolling && renderedCrispKeyRef.current === crispKey) {
        return;
      }

      let cancelled = false;
      let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;
      let hydrateTimer: number | null = null;

      void (async () => {
        let page: Awaited<ReturnType<PDFDocumentProxy['getPage']>> | null = null;
        const offscreen = document.createElement('canvas');
        try {
          page = await pdfDoc.getPage(pageNumber);
          if (cancelled) return;

          const baseViewport = page.getViewport({ scale: 1 });
          const fitScale = Math.max(0.45, targetWidth / baseViewport.width);
          const effectiveScale = fitScale * zoom;
          const vp = page.getViewport({ scale: effectiveScale });
          const dpr = computeSafeCanvasDpr(
            vp.width,
            vp.height,
            window.devicePixelRatio || 1,
            nativeAndroid ? 5_000_000 : 8_000_000,
            { preview: isScrolling, maxDpr: 2.0 }
          );

          const canvas = canvasRef.current;
          if (!canvas || cancelled) return;

          const pixelW = Math.max(1, Math.floor(vp.width * dpr));
          const pixelH = Math.max(1, Math.floor(vp.height * dpr));

          offscreen.width = pixelW;
          offscreen.height = pixelH;
          const offCtx = offscreen.getContext('2d');
          if (!offCtx) return;
          offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

          renderTask = page.render({ canvasContext: offCtx, viewport: vp, canvas: offscreen });
          await renderTask.promise;
          if (cancelled) return;

          const liveCanvas = canvasRef.current;
          if (!liveCanvas) return;
          liveCanvas.width = pixelW;
          liveCanvas.height = pixelH;
          liveCanvas.style.width = `${vp.width}px`;
          liveCanvas.style.height = `${vp.height}px`;
          const liveCtx = liveCanvas.getContext('2d');
          if (liveCtx) {
            liveCtx.setTransform(1, 0, 0, 1, 0, 0);
            liveCtx.clearRect(0, 0, pixelW, pixelH);
            liveCtx.drawImage(offscreen, 0, 0);
          }

          setViewport({
            width: vp.width,
            height: vp.height,
            scale: effectiveScale,
            pdfWidth: baseViewport.width,
            pdfHeight: baseViewport.height,
          });

          // Skip non-visual text/annotation/link extraction while user is actively scrolling
          if (isScrolling) {
            return;
          }

          renderedCrispKeyRef.current = crispKey;

          // Defer non-visual metadata hydration slightly so visible canvases paint first
          hydrateTimer = window.setTimeout(() => {
            void (async () => {
              if (cancelled) return;
              let metaPage: Awaited<ReturnType<PDFDocumentProxy['getPage']>> | null = null;
              try {
                metaPage = await pdfDoc.getPage(pageNumber);
                if (cancelled) return;
                const metaBaseVp = metaPage.getViewport({ scale: 1 });
                const [emb, pageLinks, textContent] = await Promise.all([
                  readEmbeddedPdfAnnotations(metaPage, bookId, pageNumber),
                  readPageInternalLinks(pdfDoc, metaPage, pageNumber),
                  metaPage.getTextContent(),
                ]);
                if (cancelled) return;
                setEmbeddedAnnots(emb);
                setLinks(pageLinks);
                pageTextItemsRef.current = extractCanonicalPositionedTextItems(
                  metaBaseVp,
                  textContent.items
                );
                spatialIndexCacheRef.current = null;
              } catch {
                // Ignore cancelled metadata reads on fast scroll
              } finally {
                metaPage?.cleanup();
              }
            })();
          }, 120);
        } catch {
          // Ignore cancelled renders on rapid scroll
        } finally {
          // Always free temporary offscreen GPU backing store immediately
          offscreen.width = 0;
          offscreen.height = 0;
          page?.cleanup();
        }
      })();

      return () => {
        cancelled = true;
        if (hydrateTimer !== null) window.clearTimeout(hydrateTimer);
        renderTask?.cancel();
      };
    }, [pdfDoc, bookId, pageNumber, isScrolling, targetWidth, zoom, nativeAndroid]);

    useEffect(() => {
      const overlay = swipeOverlayRef.current;
      if (!overlay || !isSwipeTool) return;
      const preventTouch = (e: TouchEvent) => {
        if (e.touches.length === 1) e.preventDefault();
      };
      overlay.addEventListener('touchstart', preventTouch, { passive: false });
      overlay.addEventListener('touchmove', preventTouch, { passive: false });
      return () => {
        overlay.removeEventListener('touchstart', preventTouch);
        overlay.removeEventListener('touchmove', preventTouch);
      };
    }, [isSwipeTool]);

    const handleSelectionCommit = useCallback(
      (draft: { text: string; rects: PdfRect[] } | null) => {
        onSelectionCommit?.(draft ? { ...draft, pageNumber } : null);
      },
      [onSelectionCommit, pageNumber]
    );

    const handleSwipeCommit = useCallback(
      (kind: 'highlight' | 'underline', draft: { text: string; rects: PdfRect[] }) => {
        onSwipeAnnotationCommit?.(kind, { ...draft, pageNumber });
      },
      [onSwipeAnnotationCommit, pageNumber]
    );

    const handleDraggingChange = useCallback(
      (dragging: boolean) => {
        if (!dragging) {
          onSuppressContainerTap(420);
        }
        onSelectionDraggingChange?.(dragging);
      },
      [onSelectionDraggingChange, onSuppressContainerTap]
    );

    const handleTilePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (tool !== 'read' || !viewportRef.current) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, a, input, textarea, [data-selection-handle]')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      cancelPendingLongPress();
      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      longPressOriginRef.current = { pointerId, clientX: startX, clientY: startY };
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        const origin = longPressOriginRef.current;
        longPressOriginRef.current = null;
        if (!origin || origin.pointerId !== pointerId) return;
        const rect = tileRef.current?.getBoundingClientRect();
        if (!rect) return;
        const started = selectionOverlayRef.current?.startLongPressWordSelection(
          pointerId,
          origin.clientX,
          origin.clientY,
          rect
        );
        if (started) {
          onSuppressContainerTap(550);
        }
      }, 320);
    };

    const handleTilePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const origin = longPressOriginRef.current;
      if (!origin || origin.pointerId !== e.pointerId) return;
      if (Math.hypot(e.clientX - origin.clientX, e.clientY - origin.clientY) > 10) {
        cancelPendingLongPress();
      }
    };

    const handleTilePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
      if (longPressOriginRef.current?.pointerId === e.pointerId) {
        cancelPendingLongPress();
      }
    };

    const trySnapWordAtClientPoint = (clientX: number, clientY: number): boolean => {
      if (tool !== 'read' || !viewportRef.current || !tileRef.current) return false;
      cancelPendingLongPress();
      const rect = tileRef.current.getBoundingClientRect();
      const relX = Math.max(0, Math.min(rect.width, clientX - rect.left));
      const relY = Math.max(0, Math.min(rect.height, clientY - rect.top));
      const pdfX = relX / viewportRef.current.scale;
      const pdfY = viewportRef.current.pdfHeight - relY / viewportRef.current.scale;
      const snapped = selectionOverlayRef.current?.selectWordAtPdfPoint(pdfX, pdfY, 22) ?? false;
      if (snapped) {
        onSuppressContainerTap(480);
      }
      return snapped;
    };

    const handleTileDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, a, [data-selection-handle]')) return;
      if (Date.now() < suppressNextDoubleClickUntilRef.current) {
        e.stopPropagation();
        return;
      }
      lastTapRef.current = null;
      if (trySnapWordAtClientPoint(e.clientX, e.clientY)) {
        e.stopPropagation();
      }
    };

    const handleTileClick = (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, a, [data-selection-handle]')) {
        e.stopPropagation();
        return;
      }
      const now = Date.now();
      const prevTap = lastTapRef.current;
      const isDoubleTap =
        prevTap !== null &&
        now - prevTap.time <= 320 &&
        Math.hypot(e.clientX - prevTap.x, e.clientY - prevTap.y) <= 44;

      if (isDoubleTap) {
        lastTapRef.current = null;
        suppressNextDoubleClickUntilRef.current = now + 450;
        if (trySnapWordAtClientPoint(e.clientX, e.clientY)) {
          e.stopPropagation();
          return;
        }
      } else {
        lastTapRef.current = { time: now, x: e.clientX, y: e.clientY };
      }

      if (selectionOverlayRef.current?.isActive()) {
        e.stopPropagation();
        selectionOverlayRef.current.clear();
        onSelectionCommit?.(null);
      }
    };

    const handleSwipePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isSwipeTool || !tileRef.current) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      const rect = tileRef.current.getBoundingClientRect();
      const started = selectionOverlayRef.current?.startSwipeSelection(
        tool,
        e.pointerId,
        e.clientX,
        e.clientY,
        rect
      );
      if (started) {
        activeSwipePointerRef.current = e.pointerId;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }
    };

    const handleSwipePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      if (activeSwipePointerRef.current !== e.pointerId) return;
      e.stopPropagation();
      e.preventDefault();
      selectionOverlayRef.current?.updateSwipeSelection(e.pointerId, e.clientX, e.clientY);
    };

    const handleSwipePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
      if (activeSwipePointerRef.current !== e.pointerId) return;
      e.stopPropagation();
      activeSwipePointerRef.current = null;
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      selectionOverlayRef.current?.finishSwipeSelection(e.pointerId);
      onSuppressContainerTap(450);
    };

    const paperFilterClass = isEinkDark
      ? 'vade-pdf-eink-dark-paper'
      : isEinkLight
      ? 'vade-pdf-eink-paper'
      : nightPaper
      ? 'vade-pdf-night-paper'
      : '';

    const frameClass = isEinkDark
      ? 'bg-black border border-white'
      : isEinkLight
      ? 'bg-white border border-black'
      : nightPaper
      ? 'bg-[#1C1F22] shadow-md'
      : 'bg-white shadow-md';

    return (
      <div
        ref={tileRef}
        data-vertical-page={pageNumber}
        data-testid={`pdf-vertical-page-${pageNumber}`}
        onPointerDown={handleTilePointerDown}
        onPointerMove={handleTilePointerMove}
        onPointerUp={handleTilePointerEnd}
        onPointerCancel={handleTilePointerEnd}
        onDoubleClick={handleTileDoubleClick}
        onClick={handleTileClick}
        onContextMenu={(e) => {
          if (nativeAndroid || selectionOverlayRef.current?.isActive()) {
            e.preventDefault();
          }
        }}
        className={`relative isolate mx-auto shrink-0 rounded-sm select-none ${frameClass}`}
        style={{
          width: `${viewport ? viewport.width : estWidth}px`,
          height: `${viewport ? viewport.height : estHeight}px`,
        }}
      >
        <canvas ref={canvasRef} className={`block rounded-sm ${paperFilterClass}`} />
        {viewport && (
          <ReaderAnnotationLayer
            pageViewport={viewport}
            annotations={visibleAnnots}
            searchMatches={searchMatches}
            activeSearchMatchId={activeSearchMatchId}
            pageLinks={links}
            liveInkStroke={null}
            highlightColor={highlightColor}
            penStrokeWidth={penStrokeWidth}
            tool={tool}
            isEinkReader={isEinkReader}
            isDarkEink={isEinkDark}
            nightPaper={nightPaper}
            onSelectAnnotation={onSelectAnnotation}
            onActivatePdfLink={onActivatePdfLink}
          />
        )}
        {viewport && (
          <ReaderSelectionOverlay
            ref={selectionOverlayRef}
            pageViewport={viewport}
            pageContainerRef={tileRef}
            pdfCanvasRef={canvasRef}
            getSpatialIndex={getSpatialIndex}
            highlightColor={highlightColor}
            isEinkReader={isEinkReader}
            isDarkEink={isEinkDark}
            nightPaper={nightPaper}
            onSelectionCommit={handleSelectionCommit}
            onSwipeAnnotationCommit={handleSwipeCommit}
            onDraggingChange={handleDraggingChange}
          />
        )}
        {isSwipeTool && viewport && (
          <div
            ref={swipeOverlayRef}
            data-testid={`pdf-vertical-drag-overlay-${pageNumber}`}
            onPointerDown={handleSwipePointerDown}
            onPointerMove={handleSwipePointerMove}
            onPointerUp={handleSwipePointerEnd}
            onPointerCancel={handleSwipePointerEnd}
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-0 z-20 cursor-crosshair touch-none"
          />
        )}
      </div>
    );
  }
);

VerticalPageTile.displayName = 'VerticalPageTile';

/**
 * Strictly Virtualized Continuous Vertical Scroll PDF view.
 * Mounts ONLY `[visiblePage - 2 .. visiblePage + 2]` (max 5 tiles total!) using O(1)
 * spacer math and a rAF-throttled passive scroll listener—never mounting DOM nodes or
 * IntersectionObservers for all 13,485 pages at once.
 */
export const ReaderVerticalScrollView: React.FC<ReaderVerticalScrollViewProps> = ({
  pdfDoc,
  bookId,
  totalPages,
  currentPage,
  targetWidth,
  zoom,
  paperMode,
  annotations,
  searchMatchesByPage,
  activeSearchMatchId,
  highlightColor,
  penStrokeWidth,
  tool = 'read',
  activeSelectionPage = null,
  selectionClearNonce = 0,
  onVisiblePageChange,
  onSelectAnnotation,
  onActivatePdfLink,
  onToggleChrome,
  onSelectionCommit,
  onSwipeAnnotationCommit,
  onSelectionDraggingChange,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const lastReportedPageRef = useRef<number>(currentPage);
  const selfReportedPagesRef = useRef<Set<number>>(new Set());
  const isSelectionDraggingRef = useRef(false);
  const suppressTapUntilRef = useRef(0);
  const scrollRafRef = useRef<number | null>(null);
  const scrollSettleTimerRef = useRef<number | null>(null);
  const [defaultAspectRatio, setDefaultAspectRatio] = useState(1.32);
  const [windowCenterPage, setWindowCenterPage] = useState<number>(currentPage);
  const [isScrolling, setIsScrolling] = useState<boolean>(false);

  const estWidth = Math.max(240, Math.floor(targetWidth * zoom));
  const estHeight = Math.max(320, Math.floor(estWidth * defaultAspectRatio));
  const slotHeight = estHeight + TILE_LABEL_AND_GAP_PX;
  const slotHeightRef = useRef<number>(slotHeight);
  slotHeightRef.current = slotHeight;

  const suppressContainerTap = useCallback((ms = 420) => {
    suppressTapUntilRef.current = Math.max(suppressTapUntilRef.current, Date.now() + ms);
  }, []);

  const handleTileDraggingChange = useCallback(
    (dragging: boolean) => {
      isSelectionDraggingRef.current = dragging;
      if (!dragging) {
        suppressContainerTap(420);
      }
      onSelectionDraggingChange?.(dragging);
    },
    [onSelectionDraggingChange, suppressContainerTap]
  );

  // Lock vertical container scroll while dragging selection handles or swiping highlights
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 1 && isSelectionDraggingRef.current) {
        e.preventDefault();
      }
    };
    container.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => container.removeEventListener('touchmove', onTouchMove);
  }, []);

  // Measure first page aspect ratio once so virtual slot height matches real page geometry
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let p: Awaited<ReturnType<PDFDocumentProxy['getPage']>> | null = null;
      try {
        p = await pdfDoc.getPage(Math.max(1, Math.min(totalPages, currentPage)));
        if (cancelled) return;
        const vp = p.getViewport({ scale: 1 });
        if (vp.width > 0 && vp.height > 0) {
          setDefaultAspectRatio(vp.height / vp.width);
        }
      } catch {
        // Keep standard textbook aspect ratio
      } finally {
        p?.cleanup();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, totalPages]);

  // Programmatic jump (TOC, scrubber, Next/Prev, Search)
  useEffect(() => {
    if (selfReportedPagesRef.current.has(currentPage)) {
      selfReportedPagesRef.current.delete(currentPage);
      lastReportedPageRef.current = currentPage;
      setWindowCenterPage(currentPage);
      return;
    }
    if (lastReportedPageRef.current !== currentPage) {
      selfReportedPagesRef.current.clear();
      lastReportedPageRef.current = currentPage;
      setWindowCenterPage(currentPage);
      const container = containerRef.current;
      if (container) {
        container.scrollTop = Math.max(0, (currentPage - 1) * slotHeightRef.current);
      }
    }
  }, [currentPage]);

  // Initial scroll to currentPage on mount
  useEffect(() => {
    const container = containerRef.current;
    if (container && currentPage > 1) {
      container.scrollTop = Math.max(0, (currentPage - 1) * slotHeightRef.current);
    }
    return () => {
      if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current);
      if (scrollSettleTimerRef.current !== null) window.clearTimeout(scrollSettleTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // O(1) passive rAF-throttled scroll tracker (zero per-page DOM observers)
  const handleScroll = useCallback(() => {
    setIsScrolling(true);
    if (scrollSettleTimerRef.current !== null) {
      window.clearTimeout(scrollSettleTimerRef.current);
    }
    scrollSettleTimerRef.current = window.setTimeout(() => {
      scrollSettleTimerRef.current = null;
      setIsScrolling(false);
    }, SCROLL_SETTLE_DELAY_MS);

    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const container = containerRef.current;
      if (!container) return;
      const sh = Math.max(1, slotHeightRef.current);
      const focusY = container.scrollTop + container.clientHeight * 0.35;
      const nextPage = Math.max(1, Math.min(totalPages, Math.floor(focusY / sh) + 1));
      setWindowCenterPage((prev) => (prev === nextPage ? prev : nextPage));
      if (nextPage !== lastReportedPageRef.current) {
        lastReportedPageRef.current = nextPage;
        selfReportedPagesRef.current.add(nextPage);
        onVisiblePageChange(nextPage);
      }
    });
  }, [totalPages, onVisiblePageChange]);

  const { startPage, endPage } = useMemo(
    () => computeVerticalWindowRange(windowCenterPage, totalPages, 2),
    [windowCenterPage, totalPages]
  );

  const visiblePageNumbers = useMemo(() => {
    const pages: number[] = [];
    for (let p = startPage; p <= endPage; p++) {
      pages.push(p);
    }
    return pages;
  }, [startPage, endPage]);

  const topSpacerHeight = Math.max(0, (startPage - 1) * slotHeight);
  const bottomSpacerHeight = Math.max(0, (totalPages - endPage) * slotHeight);

  const handleContainerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (Date.now() < suppressTapUntilRef.current) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('[data-selection-handle], button, a')) return;
    if (activeSelectionPage !== null) {
      onSelectionCommit?.(null);
      return;
    }
    onToggleChrome();
  };

  return (
    <div
      ref={containerRef}
      data-testid="pdf-vertical-scroll-view"
      onScroll={handleScroll}
      onClick={handleContainerClick}
      className="flex-1 overflow-auto px-2 sm:px-6 py-4 min-h-0"
    >
      {topSpacerHeight > 0 && (
        <div aria-hidden="true" style={{ height: `${topSpacerHeight}px`, width: '1px' }} />
      )}
      {visiblePageNumbers.map((p) => (
        <div
          key={p}
          data-vertical-page-wrapper={p}
          className="flex flex-col items-center gap-1.5 mb-4"
        >
          <VerticalPageTile
            pdfDoc={pdfDoc}
            bookId={bookId}
            pageNumber={p}
            isScrolling={isScrolling}
            targetWidth={targetWidth}
            zoom={zoom}
            estWidth={estWidth}
            estHeight={estHeight}
            paperMode={paperMode}
            annotations={annotations}
            searchMatches={searchMatchesByPage.get(p) ?? []}
            activeSearchMatchId={activeSearchMatchId}
            highlightColor={highlightColor}
            penStrokeWidth={penStrokeWidth}
            tool={tool}
            activeSelectionPage={activeSelectionPage}
            selectionClearNonce={selectionClearNonce}
            onSelectAnnotation={onSelectAnnotation}
            onActivatePdfLink={onActivatePdfLink}
            onSelectionCommit={onSelectionCommit}
            onSwipeAnnotationCommit={onSwipeAnnotationCommit}
            onSelectionDraggingChange={handleTileDraggingChange}
            onSuppressContainerTap={suppressContainerTap}
          />
          <span className="text-[10px] font-mono-num opacity-55">
            p. {p} / {totalPages}
          </span>
        </div>
      ))}
      {bottomSpacerHeight > 0 && (
        <div aria-hidden="true" style={{ height: `${bottomSpacerHeight}px`, width: '1px' }} />
      )}
    </div>
  );
};
