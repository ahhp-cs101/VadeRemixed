import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { HighlightColor, PdfAnnotation, PdfRect } from '../../types/vade';
import type { InDocPageMatch } from '../../lib/inDocSearch';
import { computeSafeCanvasDpr } from '../../lib/pdfZoom';
import { readEmbeddedPdfAnnotations, readPageInternalLinks } from '../../lib/pdfReaderEngine';
import type { PdfInternalLink } from '../../lib/pdfInternalLinks';
import { extractCanonicalPositionedTextItems } from '../../lib/pdfCoordinateTransform';
import type { PositionedPdfTextItem } from '../../lib/pdfTextExtract';
import {
  buildPageWordSpatialIndex,
  hitTestWordAtPdfPoint,
  type IndexedPdfWord,
  type PageWordSpatialIndex,
} from '../../lib/pdfWordSelection';
import type { BionicReadingConfig, PacerChunkSize } from '../../lib/bionicReading';
import type { PacerCursorStore } from '../../lib/pacerCursorStore';
import { isNativeAndroid } from '../../lib/nativeSafBridge';
import { ReaderAnnotationLayer, type PageViewportMetrics } from './ReaderAnnotationLayer';
import { ReaderPdfBionicOverlay } from './ReaderPdfBionicOverlay';
import { ReaderPdfWordGlowOverlay } from './ReaderPdfWordGlowOverlay';
import {
  ReaderSelectionOverlay,
  type ReaderSelectionOverlayHandle,
} from './ReaderSelectionOverlay';
import type { ReaderTool } from './highlightPalette';

interface ReaderSpreadSecondaryPageProps {
  pdfDoc: PDFDocumentProxy;
  bookId: string;
  bookTitle?: string;
  topicTitle?: string;
  pageNumber: number;
  targetWidth: number;
  zoom: number;
  annotations: PdfAnnotation[];
  searchMatches: InDocPageMatch[];
  activeSearchMatchId?: string | null;
  highlightColor: HighlightColor;
  penStrokeWidth: number;
  tool?: ReaderTool;
  activeSelectionPage?: number | null;
  selectionClearNonce?: number;
  isEinkReader: boolean;
  isDarkEink?: boolean;
  nightPaper: boolean;
  bionicReading?: BionicReadingConfig;
  pacerEnabled?: boolean;
  pacerChunkSize?: PacerChunkSize;
  pacerActiveWordIndex?: number | null;
  pacerCursorStore?: PacerCursorStore;
  onSelectAnnotation: (annotationId: string) => void;
  onActivatePdfLink: (link: PdfInternalLink) => void;
  onFocusPage: (pageNumber: number) => void;
  onEmbeddedAnnotsChange?: (annots: PdfAnnotation[]) => void;
  onPacerPageWordsChange?: (pageNumber: number, words: IndexedPdfWord[]) => void;
  onPacerSelectWord?: (pageNumber: number, wordIndex: number) => void;
  onSelectionCommit?: (
    draft: { text: string; rects: PdfRect[]; pageNumber: number; anchorRect?: DOMRect } | null
  ) => void;
  onSwipeAnnotationCommit?: (
    kind: 'highlight' | 'underline',
    draft: { text: string; rects: PdfRect[]; pageNumber: number }
  ) => void;
  onSelectionDraggingChange?: (dragging: boolean) => void;
}

/**
 * Renders the companion right-hand page in Optional 2-Page Landscape Spread mode on tablets/desktops,
 * with full custom word-snap selection (double-tap, 320ms long-press + loupe, 1-swipe Highlight/Underline).
 */
export const ReaderSpreadSecondaryPage: React.FC<ReaderSpreadSecondaryPageProps> = React.memo(
  ({
    pdfDoc,
    bookId,
    bookTitle,
    topicTitle,
    pageNumber,
    targetWidth,
    zoom,
    annotations,
    searchMatches,
    activeSearchMatchId,
    highlightColor,
    penStrokeWidth,
    tool = 'read',
    activeSelectionPage = null,
    selectionClearNonce = 0,
    isEinkReader,
    isDarkEink = false,
    nightPaper,
    bionicReading,
    pacerEnabled = false,
    pacerChunkSize = 1,
    pacerActiveWordIndex = null,
    pacerCursorStore,
    onSelectAnnotation,
    onActivatePdfLink,
    onFocusPage,
    onEmbeddedAnnotsChange,
    onPacerPageWordsChange,
    onPacerSelectWord,
    onSelectionCommit,
    onSwipeAnnotationCommit,
    onSelectionDraggingChange,
  }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const swipeOverlayRef = useRef<HTMLDivElement>(null);
    const selectionOverlayRef = useRef<ReaderSelectionOverlayHandle | null>(null);
    const [viewport, setViewport] = useState<PageViewportMetrics | null>(null);
    const viewportRef = useRef<PageViewportMetrics | null>(null);
    viewportRef.current = viewport;
    const [embeddedAnnots, setEmbeddedAnnots] = useState<PdfAnnotation[]>([]);
    const [links, setLinks] = useState<PdfInternalLink[]>([]);
    const [textVersion, setTextVersion] = useState(0);
    const [bitmapRevision, setBitmapRevision] = useState(0);
    const [pacerWords, setPacerWords] = useState<IndexedPdfWord[]>([]);
    const eagerHydrateRef = useRef(Boolean(pacerEnabled || bionicReading?.enabled));
    eagerHydrateRef.current = Boolean(pacerEnabled || bionicReading?.enabled);

    const pageTextItemsRef = useRef<PositionedPdfTextItem[]>([]);
    const spatialIndexCacheRef = useRef<{
      itemsRef: PositionedPdfTextItem[];
      pdfWidth: number;
      pdfHeight: number;
      bookTitle?: string;
      topicTitle?: string;
      index: PageWordSpatialIndex;
    } | null>(null);
    const longPressTimerRef = useRef<number | null>(null);
    const longPressOriginRef = useRef<{
      pointerId: number;
      clientX: number;
      clientY: number;
    } | null>(null);
    const activeSwipePointerRef = useRef<number | null>(null);
    const suppressNextTapUntilRef = useRef<number>(0);
    const suppressNextDoubleClickUntilRef = useRef<number>(0);
    const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
    const nativeAndroid = useMemo(() => isNativeAndroid(), []);

    const cancelPendingLongPress = useCallback(() => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      longPressOriginRef.current = null;
    }, []);

    useEffect(() => {
      return () => {
        cancelPendingLongPress();
        const c = canvasRef.current;
        if (c) {
          c.width = 0;
          c.height = 0;
        }
      };
    }, [cancelPendingLongPress]);

    // Clear this page's handles when another page owns selection or parent clears selection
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
      const pdfHeight = vp?.pdfHeight ?? 792;
      const items = pageTextItemsRef.current;
      const cached = spatialIndexCacheRef.current;
      if (
        cached &&
        cached.itemsRef === items &&
        cached.pdfWidth === pdfWidth &&
        cached.pdfHeight === pdfHeight &&
        cached.bookTitle === bookTitle &&
        cached.topicTitle === topicTitle
      ) {
        return cached.index;
      }
      const index = buildPageWordSpatialIndex(items, pdfWidth, {
        pdfHeight,
        bookTitle,
        topicTitle,
      });
      spatialIndexCacheRef.current = {
        itemsRef: items,
        pdfWidth,
        pdfHeight,
        bookTitle,
        topicTitle,
        index,
      };
      return index;
    }, [bookTitle, topicTitle]);

    useEffect(() => {
      let cancelled = false;
      let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;
      let hydrateTimer: number | null = null;
      setEmbeddedAnnots([]);
      setLinks([]);
      setTextVersion(0);
      setPacerWords([]);
      pageTextItemsRef.current = [];
      spatialIndexCacheRef.current = null;
      selectionOverlayRef.current?.clear();
      onEmbeddedAnnotsChange?.([]);

      void (async () => {
        let page: Awaited<ReturnType<PDFDocumentProxy['getPage']>> | null = null;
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
            nativeAndroid ? 6_000_000 : 8_000_000,
            { maxDpr: 2.0 }
          );

          const canvas = canvasRef.current;
          if (!canvas || cancelled) return;

          canvas.width = Math.max(1, Math.floor(vp.width * dpr));
          canvas.height = Math.max(1, Math.floor(vp.height * dpr));
          canvas.style.width = `${vp.width}px`;
          canvas.style.height = `${vp.height}px`;

          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, vp.width, vp.height);

          renderTask = page.render({ canvasContext: ctx, viewport: vp, canvas });
          await renderTask.promise;
          if (cancelled) return;

          setBitmapRevision((v) => v + 1);
          setViewport({
            width: vp.width,
            height: vp.height,
            scale: effectiveScale,
            pdfWidth: baseViewport.width,
            pdfHeight: baseViewport.height,
          });

          // Defer non-visual text/annotation/link extraction behind settle debounce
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
                setTextVersion((v) => v + 1);
                onEmbeddedAnnotsChange?.(emb);
              } catch {
                // Ignore cancelled metadata reads
              } finally {
                metaPage?.cleanup();
              }
            })();
          }, eagerHydrateRef.current ? 16 : 280);
        } catch {
          // Ignore cancelled render tasks
        } finally {
          page?.cleanup();
        }
      })();

      return () => {
        cancelled = true;
        if (hydrateTimer !== null) window.clearTimeout(hydrateTimer);
        renderTask?.cancel();
      };
    }, [pdfDoc, bookId, pageNumber, targetWidth, zoom, nativeAndroid, onEmbeddedAnnotsChange]);

    useEffect(() => {
      const needsWords = pacerEnabled || Boolean(bionicReading?.enabled);
      if (!needsWords || !viewport) {
        setPacerWords([]);
        return;
      }
      if (textVersion === 0) return;
      const words = getSpatialIndex().words;
      setPacerWords(words);
      if (pacerEnabled || bionicReading?.enabled) {
        onPacerPageWordsChange?.(pageNumber, words);
      }
    }, [
      pacerEnabled,
      bionicReading?.enabled,
      textVersion,
      viewport,
      pageNumber,
      getSpatialIndex,
      onPacerPageWordsChange,
    ]);

    // Non-passive touch protection while dragging selection handles or swiping highlights
    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const onTouchMove = (e: TouchEvent) => {
        if (e.touches.length === 1 && selectionOverlayRef.current?.isDragging()) {
          e.preventDefault();
        }
      };
      el.addEventListener('touchmove', onTouchMove, { passive: false });
      return () => el.removeEventListener('touchmove', onTouchMove);
    }, []);

    const isSwipeTool = tool === 'highlight' || tool === 'underline';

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
      (draft: { text: string; rects: PdfRect[]; anchorRect?: DOMRect } | null) => {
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
          suppressNextTapUntilRef.current = Date.now() + 420;
        }
        onSelectionDraggingChange?.(dragging);
      },
      [onSelectionDraggingChange]
    );

    const handleSurfacePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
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
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;
        const started = selectionOverlayRef.current?.startLongPressWordSelection(
          pointerId,
          origin.clientX,
          origin.clientY,
          rect
        );
        if (started) {
          suppressNextTapUntilRef.current = Date.now() + 550;
        }
      }, 320);
    };

    const handleSurfacePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const origin = longPressOriginRef.current;
      if (!origin || origin.pointerId !== e.pointerId) return;
      if (Math.hypot(e.clientX - origin.clientX, e.clientY - origin.clientY) > 10) {
        cancelPendingLongPress();
      }
    };

    const handleSurfacePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
      if (longPressOriginRef.current?.pointerId === e.pointerId) {
        cancelPendingLongPress();
      }
    };

    const activateWordSnapOrFocus = (clientX: number, clientY: number) => {
      cancelPendingLongPress();
      if (tool === 'read' && viewportRef.current && containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const relX = Math.max(0, Math.min(rect.width, clientX - rect.left));
        const relY = Math.max(0, Math.min(rect.height, clientY - rect.top));
        const pdfX = relX / viewportRef.current.scale;
        const pdfY = viewportRef.current.pdfHeight - relY / viewportRef.current.scale;
        const snapped = selectionOverlayRef.current?.selectWordAtPdfPoint(pdfX, pdfY, 22);
        if (snapped) {
          suppressNextTapUntilRef.current = Date.now() + 450;
          return;
        }
      }
      onFocusPage(pageNumber);
    };

    const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      e.stopPropagation();
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, a, [data-selection-handle]')) return;
      if (Date.now() < suppressNextDoubleClickUntilRef.current) return;
      lastTapRef.current = null;
      activateWordSnapOrFocus(e.clientX, e.clientY);
    };

    const handleSurfaceClick = (e: React.MouseEvent<HTMLDivElement>) => {
      if (Date.now() < suppressNextTapUntilRef.current) {
        e.stopPropagation();
        return;
      }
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
        e.stopPropagation();
        lastTapRef.current = null;
        suppressNextDoubleClickUntilRef.current = now + 450;
        activateWordSnapOrFocus(e.clientX, e.clientY);
        return;
      }

      lastTapRef.current = { time: now, x: e.clientX, y: e.clientY };
      if (selectionOverlayRef.current?.isActive()) {
        e.stopPropagation();
        selectionOverlayRef.current.clear();
        onSelectionCommit?.(null);
        return;
      }
      if (
        pacerEnabled &&
        tool === 'read' &&
        onPacerSelectWord &&
        viewportRef.current &&
        containerRef.current &&
        pacerWords.length > 0
      ) {
        const rect = containerRef.current.getBoundingClientRect();
        const relX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        const relY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
        const pdfX = relX / viewportRef.current.scale;
        const pdfY = viewportRef.current.pdfHeight - relY / viewportRef.current.scale;
        const hit = hitTestWordAtPdfPoint(pacerWords, pdfX, pdfY, { maxDistancePt: 22 });
        if (hit) {
          e.stopPropagation();
          onPacerSelectWord(pageNumber, hit.index);
        }
      }
    };

    const handleSwipePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isSwipeTool || !containerRef.current) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      const rect = containerRef.current.getBoundingClientRect();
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
          // ignore synthetic pointer ids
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
      suppressNextTapUntilRef.current = Date.now() + 450;
    };

    return (
      <div
        ref={containerRef}
        data-testid="pdf-spread-secondary-page"
        data-page-number={pageNumber}
        onPointerDown={handleSurfacePointerDown}
        onPointerMove={handleSurfacePointerMove}
        onPointerUp={handleSurfacePointerEnd}
        onPointerCancel={handleSurfacePointerEnd}
        onDoubleClick={handleDoubleClick}
        onClick={handleSurfaceClick}
        onContextMenu={(e) => {
          if (nativeAndroid || selectionOverlayRef.current?.isActive()) {
            e.preventDefault();
          }
        }}
        className={`relative isolate shrink-0 rounded-sm select-none ${
          isDarkEink
            ? 'box-content bg-black border border-white'
            : isEinkReader
            ? 'box-content bg-white border border-black'
            : nightPaper
            ? 'bg-[#1C1F22] shadow-md'
            : 'bg-white shadow-md'
        }`}
        style={
          viewport
            ? { width: `${viewport.width}px`, height: `${viewport.height}px` }
            : { minHeight: '72dvh', width: `${Math.max(320, Math.floor(targetWidth))}px` }
        }
      >
        <canvas
          ref={canvasRef}
          className={`block ${
            isDarkEink
              ? 'vade-pdf-eink-dark-paper'
              : isEinkReader
              ? 'vade-pdf-eink-paper'
              : nightPaper
              ? 'vade-pdf-night-paper'
              : ''
          }`}
        />
        {viewport && bionicReading?.enabled && pacerWords.length > 0 && (
          <ReaderPdfBionicOverlay
            pageViewport={viewport}
            pdfCanvasRef={canvasRef}
            words={pacerWords}
            bionicConfig={bionicReading}
            paperMode={
              isDarkEink
                ? 'eink-dark'
                : isEinkReader
                ? 'eink'
                : nightPaper
                ? 'night'
                : 'paper'
            }
            bitmapRevision={bitmapRevision}
            pacerEnabled={pacerEnabled}
            pacerActiveWordIndex={pacerActiveWordIndex}
            pacerCursorStore={pacerCursorStore}
            pageNumber={pageNumber}
            pacerChunkSize={pacerChunkSize}
          />
        )}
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
            isDarkEink={isDarkEink}
            nightPaper={nightPaper}
            onSelectAnnotation={onSelectAnnotation}
            onActivatePdfLink={onActivatePdfLink}
          />
        )}
        {viewport && pacerEnabled && pacerWords.length > 0 && (
          <ReaderPdfWordGlowOverlay
            pageViewport={viewport}
            words={pacerWords}
            activeWordIndex={pacerActiveWordIndex}
            pacerCursorStore={pacerCursorStore}
            pageNumber={pageNumber}
            enabled={pacerEnabled}
            chunkSize={pacerChunkSize}
            paperMode={
              isDarkEink
                ? 'eink-dark'
                : isEinkReader
                ? 'eink'
                : nightPaper
                ? 'night'
                : 'paper'
            }
          />
        )}
        {viewport && (
          <ReaderSelectionOverlay
            ref={selectionOverlayRef}
            pageViewport={viewport}
            pageContainerRef={containerRef}
            pdfCanvasRef={canvasRef}
            getSpatialIndex={getSpatialIndex}
            highlightColor={highlightColor}
            isEinkReader={isEinkReader}
            isDarkEink={isDarkEink}
            nightPaper={nightPaper}
            onSelectionCommit={handleSelectionCommit}
            onSwipeAnnotationCommit={handleSwipeCommit}
            onDraggingChange={handleDraggingChange}
          />
        )}
        {isSwipeTool && viewport && (
          <div
            ref={swipeOverlayRef}
            data-testid="pdf-spread-secondary-drag-overlay"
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

ReaderSpreadSecondaryPage.displayName = 'ReaderSpreadSecondaryPage';
