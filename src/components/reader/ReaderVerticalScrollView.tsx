import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  HighlightColor,
  PdfAnnotation,
  PdfRect,
  ReaderPaperMode,
  TopicSection,
} from '../../types/vade';
import type { InDocPageMatch } from '../../lib/inDocSearch';
import type { PdfInternalLink } from '../../lib/pdfInternalLinks';
import {
  clampPdfZoom,
  computePinchZoom,
  computeSafeCanvasDpr,
  formatZoomPercent,
} from '../../lib/pdfZoom';
import {
  buildTopicBreakIndex,
  computeVerticalZoomScrollTargetWithBreaks,
  countTopicBreaksAtOrBefore,
  getVerticalPageAtContentY,
  getVerticalPageTopOffset,
  VERTICAL_TOPIC_DIVIDER_HEIGHT_PX,
} from '../../lib/topicBreaks';
import { findTopicForPage } from '../../lib/topicEngine';
import {
  readEmbeddedPdfAnnotations,
  readPageInternalLinks,
} from '../../lib/pdfReaderEngine';
import { extractCanonicalPositionedTextItems } from '../../lib/pdfCoordinateTransform';
import type { PositionedPdfTextItem } from '../../lib/pdfTextExtract';
import {
  buildPageWordSpatialIndex,
  hitTestWordAtPdfPoint,
  type IndexedPdfWord,
  type PageWordSpatialIndex,
} from '../../lib/pdfWordSelection';
import type {
  BionicReadingConfig,
  PacerChunkSize,
} from '../../lib/bionicReading';
import type { PacerCursorStore } from '../../lib/pacerCursorStore';
import { isNativeAndroid } from '../../lib/nativeSafBridge';
import { sharedPdfDocumentPool } from '../../lib/pdfDocumentPool';
import {
  renderNativePdfPageToCanvas,
  triggerNativePdfPrerender,
} from '../../lib/pdfEngineAdapter';
import {
  ReaderAnnotationLayer,
  type PageViewportMetrics,
} from './ReaderAnnotationLayer';
import { ReaderPdfBionicOverlay } from './ReaderPdfBionicOverlay';
import { ReaderPdfWordGlowOverlay } from './ReaderPdfWordGlowOverlay';
import {
  ReaderSelectionOverlay,
  type ReaderSelectionOverlayHandle,
} from './ReaderSelectionOverlay';
import type { ReaderTool } from './highlightPalette';
import { ReaderTopicDivider } from './ReaderTopicDivider';

const EMPTY_TOPICS: TopicSection[] = [];
const EMPTY_ANNOTATIONS: PdfAnnotation[] = [];
const EMPTY_SEARCH_MATCHES: InDocPageMatch[] = [];

interface ReaderVerticalScrollViewProps {
  pdfDoc: PDFDocumentProxy;
  bookId: string;
  bookTitle?: string;
  nativeSafUri?: string;
  totalPages: number;
  currentPage: number;
  initialScrollTop?: number;
  targetWidth: number;
  zoom: number;
  paperMode: ReaderPaperMode;
  topics?: TopicSection[];
  annotations: PdfAnnotation[];
  searchMatchesByPage: Map<number, InDocPageMatch[]>;
  activeSearchMatchId?: string | null;
  highlightColor: HighlightColor;
  penStrokeWidth: number;
  tool?: ReaderTool;
  activeSelectionPage?: number | null;
  selectionClearNonce?: number;
  bionicReading?: BionicReadingConfig;
  pacerEnabled?: boolean;
  pacerChunkSize?: PacerChunkSize;
  pacerActivePage?: number | null;
  pacerActiveWordIndex?: number | null;
  pacerFocusNonce?: number;
  pacerCursorStore?: PacerCursorStore;
  topChromeOffsetPx?: number | null;
  onVisiblePageChange: (pageNumber: number) => void;
  onScrollTopChange?: (scrollTop: number) => void;
  onScrollChromeIntent?: (intent: 'hide' | 'show') => void;
  onPinchZoomCommit?: (nextZoom: number) => void;
  onSelectAnnotation: (annotationId: string) => void;
  onActivatePdfLink: (link: PdfInternalLink) => void;
  onToggleChrome: () => void;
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

interface VerticalPageTileProps {
  pdfDoc: PDFDocumentProxy;
  bookId: string;
  bookTitle?: string;
  topicTitle?: string;
  nativeSafUri?: string;
  pageNumber: number;
  windowCenterPageRef: React.MutableRefObject<number>;
  isFastScrollingRef: React.MutableRefObject<boolean>;
  settleTick: number;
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
  bionicReading?: BionicReadingConfig;
  pacerEnabled: boolean;
  pacerChunkSize: PacerChunkSize;
  pacerActiveWordIndex: number | null;
  pacerFocusNonce: number;
  pacerCursorStore?: PacerCursorStore;
  onSelectAnnotation: (annotationId: string) => void;
  onActivatePdfLink: (link: PdfInternalLink) => void;
  onPacerPageWordsChange?: (pageNumber: number, words: IndexedPdfWord[]) => void;
  onPacerSelectWord?: (pageNumber: number, wordIndex: number) => void;
  onRequestEnsureWordVisible?: (
    pageNumber: number,
    topOffsetPx: number,
    bottomOffsetPx: number,
    forceCenter?: boolean
  ) => void;
  onSelectionCommit?: (
    draft: { text: string; rects: PdfRect[]; pageNumber: number; anchorRect?: DOMRect } | null
  ) => void;
  onSwipeAnnotationCommit?: (
    kind: 'highlight' | 'underline',
    draft: { text: string; rects: PdfRect[]; pageNumber: number }
  ) => void;
  onSelectionDraggingChange?: (dragging: boolean) => void;
  onSuppressContainerTap: (ms?: number) => void;
  onPreviewPendingChange: (pageNumber: number, pending: boolean) => void;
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
const SCROLL_SETTLE_DELAY_MS = 190;
const TOUCH_LONG_PRESS_MS = 200;
const MOUSE_DRAG_THRESHOLD_PX = 5;

function scheduleIdleWork(cb: () => void, fallbackMs = 45): () => void {
  const win = typeof window !== 'undefined'
    ? (window as Window & {
        requestIdleCallback?: (fn: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (handle: number) => void;
      })
    : null;
  if (win && typeof win.requestIdleCallback === 'function') {
    const id = win.requestIdleCallback(cb, { timeout: Math.max(fallbackMs, 120) });
    return () => {
      win.cancelIdleCallback?.(id);
    };
  }
  const timer = globalThis.setTimeout(cb, fallbackMs);
  return () => globalThis.clearTimeout(timer);
}

const VerticalPageTile: React.FC<VerticalPageTileProps> = React.memo(
  ({
    pdfDoc,
    bookId,
    bookTitle,
    topicTitle,
    nativeSafUri,
    pageNumber,
    windowCenterPageRef,
    isFastScrollingRef,
    settleTick,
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
    bionicReading,
    pacerEnabled,
    pacerChunkSize,
    pacerActiveWordIndex,
    pacerFocusNonce,
    pacerCursorStore,
    onSelectAnnotation,
    onActivatePdfLink,
    onPacerPageWordsChange,
    onPacerSelectWord,
    onRequestEnsureWordVisible,
    onSelectionCommit,
    onSwipeAnnotationCommit,
    onSelectionDraggingChange,
    onSuppressContainerTap,
    onPreviewPendingChange,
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
    const [coldPainted, setColdPainted] = useState<boolean>(false);
    const [textVersion, setTextVersion] = useState<number>(0);
    const [bitmapRevision, setBitmapRevision] = useState<number>(0);
    const [pacerWords, setPacerWords] = useState<IndexedPdfWord[]>([]);

    const renderedCrispKeyRef = useRef<string | null>(null);
    const hasPaintedBitmapRef = useRef<boolean>(false);
    const hydratedKeyRef = useRef<string | null>(null);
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
    const mouseDragOriginRef = useRef<{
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
      mouseDragOriginRef.current = null;
    }, []);

    // Release live tile canvas GPU backing store immediately when this tile leaves the virtual window
    useEffect(() => {
      return () => {
        onPreviewPendingChange(pageNumber, false);
        cancelPendingLongPress();
        pageTextItemsRef.current = [];
        spatialIndexCacheRef.current = null;
        const liveCanvas = canvasRef.current;
        if (liveCanvas) {
          liveCanvas.width = 0;
          liveCanvas.height = 0;
        }
      };
    }, [cancelPendingLongPress, onPreviewPendingChange, pageNumber]);

    // Clear this tile's handles whenever another page owns selection or parent clears
    useEffect(() => {
      if (activeSelectionPage !== pageNumber && selectionOverlayRef.current?.isActive()) {
        selectionOverlayRef.current.clear();
      }
    }, [activeSelectionPage, pageNumber, selectionClearNonce]);

    // Immediate layout dimensions matching current zoom & targetWidth so zoomed pages
    // never snap back to an older zoom's CSS box while crisp async rendering runs.
    const displayViewport = useMemo<PageViewportMetrics | null>(() => {
      if (!viewport) return null;
      const fitScale = Math.max(0.45, targetWidth / Math.max(1, viewport.pdfWidth));
      const effectiveScale = fitScale * zoom;
      return {
        width: viewport.pdfWidth * effectiveScale,
        height: viewport.pdfHeight * effectiveScale,
        scale: effectiveScale,
        pdfWidth: viewport.pdfWidth,
        pdfHeight: viewport.pdfHeight,
      };
    }, [viewport, targetWidth, zoom]);

    const visibleAnnots = useMemo(() => {
      if (embeddedAnnots.length === 0) return annotations;
      return [...embeddedAnnots, ...annotations];
    }, [annotations, embeddedAnnots]);

    const getSpatialIndex = useCallback((): PageWordSpatialIndex => {
      const vp = displayViewport ?? viewportRef.current;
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
    }, [displayViewport, bookTitle, topicTitle]);

    useEffect(() => {
      const geometryKey = `${targetWidth}|${zoom.toFixed(3)}`;
      const crispKey = `${bookId}|${pageNumber}|${geometryKey}`;

      // Already rendered crisply for this exact geometry -> ZERO work on scroll settle!
      if (renderedCrispKeyRef.current === crispKey) {
        onPreviewPendingChange(pageNumber, false);
        return;
      }

      const initialDistanceFromCenter = Math.abs(pageNumber - windowCenterPageRef.current);
      let cancelled = false;
      let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;
      let startTimer: number | null = null;
      let cancelIdleHydrate: (() => void) | null = null;
      let cancelIdleWarmIndex: (() => void) | null = null;

      const scheduleMetadataAndSpatialWarmup = (pdfWidthHint: number, pdfHeightHint: number) => {
        const hydrateId = `${bookId}|${pageNumber}`;
        if (hydratedKeyRef.current === hydrateId) {
          // Still ensure spatial index is pre-warmed if needed
          if (!spatialIndexCacheRef.current && pageTextItemsRef.current.length > 0) {
            cancelIdleWarmIndex = scheduleIdleWork(() => {
              if (cancelled) return;
              const items = pageTextItemsRef.current;
              if (items.length > 0 && !spatialIndexCacheRef.current) {
                spatialIndexCacheRef.current = {
                  itemsRef: items,
                  pdfWidth: pdfWidthHint,
                  pdfHeight: pdfHeightHint,
                  bookTitle,
                  topicTitle,
                  index: buildPageWordSpatialIndex(items, pdfWidthHint, {
                    pdfHeight: pdfHeightHint,
                    bookTitle,
                    topicTitle,
                  }),
                };
              }
            }, 35);
          }
          return;
        }

        const hydrateDelay = initialDistanceFromCenter === 0 ? 35 : 110;
        cancelIdleHydrate = scheduleIdleWork(() => {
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
              const items = extractCanonicalPositionedTextItems(metaBaseVp, textContent.items);
              pageTextItemsRef.current = items;
              spatialIndexCacheRef.current = null;
              hydratedKeyRef.current = hydrateId;
              setTextVersion((v) => v + 1);

              // Pre-warm spatial word index during idle for the visible page so first click/drag is 0ms
              if (Math.abs(pageNumber - windowCenterPageRef.current) <= 1 && items.length > 0) {
                cancelIdleWarmIndex = scheduleIdleWork(() => {
                  if (cancelled) return;
                  if (pageTextItemsRef.current === items) {
                    spatialIndexCacheRef.current = {
                      itemsRef: items,
                      pdfWidth: metaBaseVp.width,
                      pdfHeight: metaBaseVp.height,
                      bookTitle,
                      topicTitle,
                      index: buildPageWordSpatialIndex(items, metaBaseVp.width, {
                        pdfHeight: metaBaseVp.height,
                        bookTitle,
                        topicTitle,
                      }),
                    };
                  }
                }, 40);
              }
            } catch {
              // Ignore cancelled metadata reads on fast scroll
            } finally {
              metaPage?.cleanup();
            }
          })();
        }, hydrateDelay);
      };

      // 1. Instant <2ms synchronous warm bitmap cache hit from sharedPdfDocumentPool
      const warmHit = sharedPdfDocumentPool.getCachedBitmap(bookId, pageNumber, geometryKey);
      if (warmHit && canvasRef.current) {
        const liveCanvas = canvasRef.current;
        liveCanvas.width = warmHit.canvas.width;
        liveCanvas.height = warmHit.canvas.height;
        const liveCtx = liveCanvas.getContext('2d');
        if (liveCtx) {
          liveCtx.setTransform(1, 0, 0, 1, 0, 0);
          liveCtx.clearRect(0, 0, liveCanvas.width, liveCanvas.height);
          liveCtx.drawImage(warmHit.canvas, 0, 0);
        }
        hasPaintedBitmapRef.current = true;
        setBitmapRevision((v) => v + 1);
        setViewport({
          width: warmHit.viewportWidth,
          height: warmHit.viewportHeight,
          scale: warmHit.scale,
          pdfWidth: warmHit.pdfWidth,
          pdfHeight: warmHit.pdfHeight,
        });
        setColdPainted(false);

        if (!warmHit.isPreview) {
          renderedCrispKeyRef.current = crispKey;
          onPreviewPendingChange(pageNumber, false);
          scheduleMetadataAndSpatialWarmup(warmHit.pdfWidth, warmHit.pdfHeight);
          return () => {
            cancelled = true;
            cancelIdleHydrate?.();
            cancelIdleWarmIndex?.();
          };
        }
        onPreviewPendingChange(pageNumber, true);
        // If warmHit was a fast-scroll preview and scroll hasn't settled yet, hold until settleTick
        if (isFastScrollingRef.current) {
          return () => {
            cancelled = true;
          };
        }
      }

      // 2. Priority-scheduled cold PDF.js / NativePdf canvas render (center = 0ms, ±1 = 65ms, ±2 = 150ms)
      // Staggering ±1/±2 keeps Android NativePdfPlugin from encoding 5 simultaneous bitmaps on zoom commits.
      const priorityDelayMs =
        initialDistanceFromCenter === 0 ? 0 : initialDistanceFromCenter === 1 ? 65 : 150;

      const executeRender = () => {
        void (async () => {
          if (cancelled) return;
          let page: Awaited<ReturnType<PDFDocumentProxy['getPage']>> | null = null;
          const offscreen = document.createElement('canvas');
          let storedInPool = false;
          try {
            const previewRender = isFastScrollingRef.current;
            const estCssWidth = Math.max(160, targetWidth * zoom);
            const estAspectRatio = estHeight / Math.max(1, estWidth);

            // Stage 1 Fast Path: Native Android PdfRenderer -> zero-Base64 WebP -> offscreen canvas
            const nativeRendered = await renderNativePdfPageToCanvas({
              nativeSafUri,
              pageNumber,
              targetWidthCss: estCssWidth,
              estAspectRatio,
              isPreview: previewRender,
              targetCanvas: offscreen,
            });
            if (cancelled) return;

            let vpWidth = 0;
            let vpHeight = 0;
            let baseW = 0;
            let baseH = 0;
            let effectiveScale = 1;
            let pixelW = 0;
            let pixelH = 0;
            let dpr = 1;

            if (nativeRendered) {
              baseW = nativeRendered.pdfWidthPts;
              baseH = nativeRendered.pdfHeightPts;
              const fitScale = Math.max(0.45, targetWidth / Math.max(1, baseW));
              effectiveScale = fitScale * zoom;
              vpWidth = baseW * effectiveScale;
              vpHeight = baseH * effectiveScale;
              pixelW = nativeRendered.pixelWidth;
              pixelH = nativeRendered.pixelHeight;
              dpr = Math.max(0.5, pixelW / Math.max(1, vpWidth));
            } else {
              page = await pdfDoc.getPage(pageNumber);
              if (cancelled) return;

              const baseViewport = page.getViewport({ scale: 1 });
              const fitScale = Math.max(0.45, targetWidth / baseViewport.width);
              effectiveScale = fitScale * zoom;
              const vp = page.getViewport({ scale: effectiveScale });
              dpr = computeSafeCanvasDpr(
                vp.width,
                vp.height,
                window.devicePixelRatio || 1,
                nativeAndroid ? 5_000_000 : 8_000_000,
                { preview: previewRender, maxDpr: 2.0 }
              );

              const canvasCheck = canvasRef.current;
              if (!canvasCheck || cancelled) return;

              pixelW = Math.max(1, Math.floor(vp.width * dpr));
              pixelH = Math.max(1, Math.floor(vp.height * dpr));

              offscreen.width = pixelW;
              offscreen.height = pixelH;
              const offCtx = offscreen.getContext('2d');
              if (!offCtx) return;
              offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

              renderTask = page.render({ canvasContext: offCtx, viewport: vp, canvas: offscreen });
              await renderTask.promise;
              if (cancelled) return;

              vpWidth = vp.width;
              vpHeight = vp.height;
              baseW = baseViewport.width;
              baseH = baseViewport.height;
            }

            const liveCanvas = canvasRef.current;
            if (!liveCanvas) return;
            liveCanvas.width = pixelW;
            liveCanvas.height = pixelH;
            const liveCtx = liveCanvas.getContext('2d');
            if (liveCtx) {
              liveCtx.setTransform(1, 0, 0, 1, 0, 0);
              liveCtx.clearRect(0, 0, pixelW, pixelH);
              liveCtx.drawImage(offscreen, 0, 0);
            }
            const hadBitmapBefore = hasPaintedBitmapRef.current;
            hasPaintedBitmapRef.current = true;
            setBitmapRevision((v) => v + 1);

            // Store offscreen bitmap inside warm pool LRU (pool now owns its GPU lifecycle)
            sharedPdfDocumentPool.putCachedBitmap(bookId, {
              pageNumber,
              geometryKey,
              canvas: offscreen,
              viewportWidth: vpWidth,
              viewportHeight: vpHeight,
              pdfWidth: baseW,
              pdfHeight: baseH,
              scale: effectiveScale,
              dpr,
              isPreview: previewRender,
            });
            storedInPool = true;

            setViewport({
              width: vpWidth,
              height: vpHeight,
              scale: effectiveScale,
              pdfWidth: baseW,
              pdfHeight: baseH,
            });
            if (!warmHit && !hadBitmapBefore) {
              setColdPainted(true);
            }

            if (previewRender) {
              onPreviewPendingChange(pageNumber, true);
            } else {
              renderedCrispKeyRef.current = crispKey;
              onPreviewPendingChange(pageNumber, false);
              scheduleMetadataAndSpatialWarmup(baseW, baseH);
              if (pageNumber === windowCenterPageRef.current && nativeRendered) {
                triggerNativePdfPrerender({
                  nativeSafUri,
                  centerPage: pageNumber,
                  radius: 2,
                  targetWidthCss: vpWidth,
                  estAspectRatio: baseH / Math.max(1, baseW),
                });
              }
            }
          } catch {
            // Ignore cancelled renders on rapid scroll
          } finally {
            if (!storedInPool) {
              offscreen.width = 0;
              offscreen.height = 0;
            }
            page?.cleanup();
          }
        })();
      };

      if (priorityDelayMs === 0) {
        executeRender();
      } else {
        startTimer = window.setTimeout(executeRender, priorityDelayMs);
      }

      return () => {
        cancelled = true;
        if (startTimer !== null) window.clearTimeout(startTimer);
        cancelIdleHydrate?.();
        cancelIdleWarmIndex?.();
        renderTask?.cancel();
      };
    }, [
      pdfDoc,
      bookId,
      nativeSafUri,
      pageNumber,
      windowCenterPageRef,
      onPreviewPendingChange,
      settleTick,
      targetWidth,
      zoom,
      estWidth,
      estHeight,
      nativeAndroid,
      isFastScrollingRef,
      bookTitle,
      topicTitle,
    ]);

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

      // Desktop mouse / pen: direct click-and-drag word selection (>5px drag)
      if (e.pointerType === 'mouse' || e.pointerType === 'pen') {
        mouseDragOriginRef.current = { pointerId, clientX: startX, clientY: startY };
        return;
      }

      // Touch: snappy 200ms press-and-slide word selection (cancelled cleanly on >10px scroll motion)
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
      }, TOUCH_LONG_PRESS_MS);
    };

    const handleTilePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const mouseOrigin = mouseDragOriginRef.current;
      if (mouseOrigin && mouseOrigin.pointerId === e.pointerId) {
        if (
          Math.hypot(e.clientX - mouseOrigin.clientX, e.clientY - mouseOrigin.clientY) >=
          MOUSE_DRAG_THRESHOLD_PX
        ) {
          mouseDragOriginRef.current = null;
          const rect = tileRef.current?.getBoundingClientRect();
          if (rect) {
            const started = selectionOverlayRef.current?.startMouseDragWordSelection(
              mouseOrigin.pointerId,
              mouseOrigin.clientX,
              mouseOrigin.clientY,
              rect
            );
            if (started) {
              onSuppressContainerTap(500);
            }
          }
        }
        return;
      }

      const origin = longPressOriginRef.current;
      if (!origin || origin.pointerId !== e.pointerId) return;
      if (Math.hypot(e.clientX - origin.clientX, e.clientY - origin.clientY) > 10) {
        cancelPendingLongPress();
      }
    };

    const handleTilePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
      if (
        longPressOriginRef.current?.pointerId === e.pointerId ||
        mouseDragOriginRef.current?.pointerId === e.pointerId
      ) {
        cancelPendingLongPress();
      }
    };

    const trySnapWordAtClientPoint = (clientX: number, clientY: number): boolean => {
      const activeVp = displayViewport ?? viewportRef.current;
      if (tool !== 'read' || !activeVp || !tileRef.current) return false;
      cancelPendingLongPress();
      const rect = tileRef.current.getBoundingClientRect();
      const relX = Math.max(0, Math.min(rect.width, clientX - rect.left));
      const relY = Math.max(0, Math.min(rect.height, clientY - rect.top));
      const pdfX = relX / activeVp.scale;
      const pdfY = activeVp.pdfHeight - relY / activeVp.scale;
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
        return;
      }
      if (
        pacerEnabled &&
        tool === 'read' &&
        onPacerSelectWord &&
        displayViewport &&
        tileRef.current &&
        pacerWords.length > 0
      ) {
        const rect = tileRef.current.getBoundingClientRect();
        const relX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        const relY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
        const pdfX = relX / displayViewport.scale;
        const pdfY = displayViewport.pdfHeight - relY / displayViewport.scale;
        const hit = hitTestWordAtPdfPoint(pacerWords, pdfX, pdfY, { maxDistancePt: 22 });
        if (hit) {
          e.stopPropagation();
          onPacerSelectWord(pageNumber, hit.index);
        }
      }
    };

    useEffect(() => {
      const needsWords = pacerEnabled || Boolean(bionicReading?.enabled);
      if (!needsWords || !displayViewport) {
        setPacerWords([]);
        return;
      }

      const hydrateId = `${bookId}|${pageNumber}`;
      if (hydratedKeyRef.current !== hydrateId) {
        let cancelled = false;
        void (async () => {
          let metaPage: Awaited<ReturnType<PDFDocumentProxy['getPage']>> | null = null;
          try {
            metaPage = await pdfDoc.getPage(pageNumber);
            if (cancelled) return;
            const metaBaseVp = metaPage.getViewport({ scale: 1 });
            const textContent = await metaPage.getTextContent();
            if (cancelled) return;
            const items = extractCanonicalPositionedTextItems(metaBaseVp, textContent.items);
            if (hydratedKeyRef.current !== hydrateId) {
              pageTextItemsRef.current = items;
              spatialIndexCacheRef.current = null;
              hydratedKeyRef.current = hydrateId;
              setTextVersion((v) => v + 1);
            }
          } catch {
            // Ignore cancelled eager extraction on rapid scroll
          } finally {
            metaPage?.cleanup();
          }
        })();
        return () => {
          cancelled = true;
        };
      }

      const words = getSpatialIndex().words;
      setPacerWords(words);
      if (pacerEnabled || bionicReading?.enabled) {
        onPacerPageWordsChange?.(pageNumber, words);
      }
    }, [
      pacerEnabled,
      bionicReading?.enabled,
      textVersion,
      displayViewport,
      bookId,
      pageNumber,
      pdfDoc,
      getSpatialIndex,
      onPacerPageWordsChange,
    ]);

    const lastPacerFocusNonceRef = useRef<number>(pacerFocusNonce);

    useEffect(() => {
      if (!pacerEnabled || !displayViewport || !tileRef.current || !onRequestEnsureWordVisible) {
        return;
      }

      const syncEnsureVisible = () => {
        if (!tileRef.current || !displayViewport) return;
        const snap = pacerCursorStore?.getSnapshot();
        const wordIdx = pacerCursorStore
          ? snap && snap.activePage === pageNumber
            ? snap.wordIndex
            : null
          : pacerActiveWordIndex;
        const curFocusNonce = snap ? snap.focusNonce : pacerFocusNonce;
        if (wordIdx === null) return;

        const w = pacerWords[wordIdx];
        if (!w) return;
        const forceCenter = curFocusNonce !== lastPacerFocusNonceRef.current;
        lastPacerFocusNonceRef.current = curFocusNonce;
        const topOffsetPx = (displayViewport.pdfHeight - w.y2) * displayViewport.scale;
        const bottomOffsetPx = (displayViewport.pdfHeight - w.y1) * displayViewport.scale;
        onRequestEnsureWordVisible(pageNumber, topOffsetPx, bottomOffsetPx, forceCenter);
      };

      syncEnsureVisible();
      if (!pacerCursorStore) return;
      return pacerCursorStore.subscribe(syncEnsureVisible);
    }, [
      pageNumber,
      pacerEnabled,
      pacerActiveWordIndex,
      pacerFocusNonce,
      pacerCursorStore,
      pacerWords,
      displayViewport,
      onRequestEnsureWordVisible,
    ]);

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
        className={`relative isolate mx-auto shrink-0 rounded-sm select-none ${
          tool === 'read' ? 'cursor-text' : ''
        } ${frameClass}`}
        style={{
          width: `${displayViewport ? displayViewport.width : estWidth}px`,
          height: `${displayViewport ? displayViewport.height : estHeight}px`,
        }}
      >
        <canvas
          ref={canvasRef}
          className={`block w-full h-full rounded-sm ${paperFilterClass} ${
            coldPainted && !isEinkReader ? 'vade-page-reveal' : ''
          }`}
        />
        {displayViewport && bionicReading?.enabled && pacerWords.length > 0 && (
          <ReaderPdfBionicOverlay
            pageViewport={displayViewport}
            pdfCanvasRef={canvasRef}
            words={pacerWords}
            bionicConfig={bionicReading}
            paperMode={paperMode}
            bitmapRevision={bitmapRevision}
            pacerEnabled={pacerEnabled}
            pacerActiveWordIndex={pacerActiveWordIndex}
            pacerCursorStore={pacerCursorStore}
            pageNumber={pageNumber}
            pacerChunkSize={pacerChunkSize}
          />
        )}
        {displayViewport && (
          <ReaderAnnotationLayer
            pageViewport={displayViewport}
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
        {displayViewport && pacerEnabled && pacerWords.length > 0 && (
          <ReaderPdfWordGlowOverlay
            pageViewport={displayViewport}
            words={pacerWords}
            activeWordIndex={pacerActiveWordIndex}
            pacerCursorStore={pacerCursorStore}
            pageNumber={pageNumber}
            enabled={pacerEnabled}
            chunkSize={pacerChunkSize}
            paperMode={paperMode}
          />
        )}
        {displayViewport && (
          <ReaderSelectionOverlay
            ref={selectionOverlayRef}
            pageViewport={displayViewport}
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
        {isSwipeTool && displayViewport && (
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
 * Strictly Virtualized Zero-Lag Continuous Vertical Scroll PDF View.
 * - Mounts ONLY `[visiblePage - 2 .. visiblePage + 2]` (max 5 tiles total!) via O(1) spacer math.
 * - Blits warm page bitmaps synchronously in <2ms from `sharedPdfDocumentPool`.
 * - Never cancels or re-renders already-crisp tiles when scrolling starts or stops.
 * - Supports 2-finger GPU pinch-to-zoom preview, scroll-direction chrome auto-hide,
 *   exact scrollTop tab restoration, direct mouse drag-to-select, and 200ms touch word-snap.
 */
export const ReaderVerticalScrollView: React.FC<ReaderVerticalScrollViewProps> = React.memo(({
  pdfDoc,
  bookId,
  bookTitle,
  nativeSafUri,
  totalPages,
  currentPage,
  initialScrollTop,
  targetWidth,
  zoom,
  paperMode,
  topics = EMPTY_TOPICS,
  annotations,
  searchMatchesByPage,
  activeSearchMatchId,
  highlightColor,
  penStrokeWidth,
  tool = 'read',
  activeSelectionPage = null,
  selectionClearNonce = 0,
  bionicReading,
  pacerEnabled = false,
  pacerChunkSize = 1,
  pacerActivePage = null,
  pacerActiveWordIndex = null,
  pacerFocusNonce = 0,
  pacerCursorStore,
  topChromeOffsetPx = null,
  onVisiblePageChange,
  onScrollTopChange,
  onScrollChromeIntent,
  onPinchZoomCommit,
  onSelectAnnotation,
  onActivatePdfLink,
  onToggleChrome,
  onPacerPageWordsChange,
  onPacerSelectWord,
  onSelectionCommit,
  onSwipeAnnotationCommit,
  onSelectionDraggingChange,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const visibleClusterRef = useRef<HTMLDivElement>(null);
  const pinchBadgeRef = useRef<HTMLDivElement>(null);
  const lastReportedPageRef = useRef<number>(currentPage);
  const selfReportedPagesRef = useRef<Set<number>>(new Set());
  const isSelectionDraggingRef = useRef(false);
  const isPinchingRef = useRef(false);
  const isFastScrollingRef = useRef(false);
  const suppressTapUntilRef = useRef(0);
  const ignoreChromeScrollUntilRef = useRef(0);
  const ignoreFastScrollUntilRef = useRef(0);
  const scrollRafRef = useRef<number | null>(null);
  const scrollSettleTimerRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef<number>(initialScrollTop ?? 0);
  const scrollDeltaAccumRef = useRef<number>(0);
  const zoomRef = useRef<number>(zoom);
  zoomRef.current = zoom;
  const targetWidthRef = useRef<number>(targetWidth);
  targetWidthRef.current = targetWidth;
  const onPinchZoomCommitRef = useRef(onPinchZoomCommit);
  onPinchZoomCommitRef.current = onPinchZoomCommit;

  const topicBreaks = useMemo(
    () => buildTopicBreakIndex(topics, totalPages),
    [topics, totalPages]
  );
  const topicBreaksRef = useRef(topicBreaks);
  topicBreaksRef.current = topicBreaks;

  const [defaultAspectRatio, setDefaultAspectRatio] = useState<number>(
    () => sharedPdfDocumentPool.getBookAspectRatio(bookId) ?? 1.32
  );
  const [windowCenterPage, setWindowCenterPage] = useState<number>(currentPage);
  const windowCenterPageRef = useRef<number>(windowCenterPage);
  windowCenterPageRef.current = windowCenterPage;
  const previewTilePagesRef = useRef<Set<number>>(new Set());
  const [settleTick, setSettleTick] = useState<number>(0);

  const handlePreviewPendingChange = useCallback((pageNum: number, pending: boolean) => {
    if (pending) {
      previewTilePagesRef.current.add(pageNum);
    } else {
      previewTilePagesRef.current.delete(pageNum);
    }
  }, []);

  const estWidth = Math.max(240, Math.floor(targetWidth * zoom));
  const estHeight = Math.max(320, Math.floor(estWidth * defaultAspectRatio));
  const slotHeight = estHeight + TILE_LABEL_AND_GAP_PX;
  const slotHeightRef = useRef<number>(slotHeight);
  slotHeightRef.current = slotHeight;
  const estWidthRef = useRef<number>(estWidth);
  estWidthRef.current = estWidth;

  const prevLayoutMetricsRef = useRef<{
    zoom: number;
    targetWidth: number;
    slotHeight: number;
    estWidth: number;
  }>({
    zoom,
    targetWidth,
    slotHeight,
    estWidth,
  });

  const pendingZoomFocalRef = useRef<{
    focalX: number;
    focalY: number;
    tileLeftInViewport: number | null;
  } | null>(null);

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

  const pacerFollowRafRef = useRef<number | null>(null);

  const ensureWordRectVisible = useCallback(
    (
      targetPage: number,
      topOffsetPx: number,
      bottomOffsetPx: number,
      forceCenter = false
    ) => {
      if (pacerFollowRafRef.current !== null) {
        window.cancelAnimationFrame(pacerFollowRafRef.current);
      }
      pacerFollowRafRef.current = window.requestAnimationFrame(() => {
        pacerFollowRafRef.current = null;
        const container = containerRef.current;
        if (!container) return;
        const tileEl = container.querySelector<HTMLElement>(
          `[data-vertical-page="${targetPage}"]`
        );
        if (!tileEl) return;
        const containerRect = container.getBoundingClientRect();
        if (containerRect.height <= 0) return;

        const tileRect = tileEl.getBoundingClientRect();
        const clientTop = tileRect.top + topOffsetPx;
        const clientBottom = tileRect.top + bottomOffsetPx;

        const safeTop = containerRect.top + containerRect.height * (forceCenter ? 0.20 : 0.16);
        const safeBottom = containerRect.bottom - containerRect.height * (forceCenter ? 0.28 : 0.24);
        if (clientTop >= safeTop && clientBottom <= safeBottom) return;

        const delta =
          forceCenter || clientTop < safeTop
            ? clientTop - (containerRect.top + containerRect.height * 0.34)
            : clientBottom - (containerRect.bottom - containerRect.height * 0.34);

        if (Math.abs(delta) < 6) return;
        ignoreChromeScrollUntilRef.current = Date.now() + 550;
        ignoreFastScrollUntilRef.current = Date.now() + 350;
        const instant =
          paperMode === 'eink' ||
          paperMode === 'eink-dark' ||
          Math.abs(delta) > containerRect.height * 1.1;
        container.scrollTo({
          top: Math.max(0, container.scrollTop + delta),
          behavior: instant ? 'auto' : 'smooth',
        });
      });
    },
    [paperMode]
  );

  useEffect(() => {
    return () => {
      if (pacerFollowRafRef.current !== null) {
        window.cancelAnimationFrame(pacerFollowRafRef.current);
      }
    };
  }, []);

  // Pre-paint scroll & page conservation whenever zoom or width changes:
  // keeps exact page and intra-page coordinates anchored without page jumps or snap-back.
  useLayoutEffect(() => {
    const prev = prevLayoutMetricsRef.current;
    prevLayoutMetricsRef.current = { zoom, targetWidth, slotHeight, estWidth };

    if (prev.zoom === zoom && prev.targetWidth === targetWidth) {
      return;
    }

    const cluster = visibleClusterRef.current;
    if (cluster) {
      cluster.style.transform = '';
      cluster.style.transformOrigin = '';
      cluster.style.willChange = '';
    }
    if (pinchBadgeRef.current) {
      pinchBadgeRef.current.style.opacity = '0';
    }

    const container = containerRef.current;
    if (!container) {
      pendingZoomFocalRef.current = null;
      return;
    }

    const pendingFocal = pendingZoomFocalRef.current;
    pendingZoomFocalRef.current = null;

    const cs = typeof window !== 'undefined' ? window.getComputedStyle(container) : null;
    const paddingTop = cs ? parseFloat(cs.paddingTop) || 16 : 16;
    const paddingLeft = cs ? parseFloat(cs.paddingLeft) || 8 : 8;
    const focalX = pendingFocal?.focalX ?? container.clientWidth / 2;
    const focalY = pendingFocal?.focalY ?? container.clientHeight * 0.42;

    const innerW = Math.max(1, container.clientWidth - paddingLeft * 2);
    const fallbackTileLeft =
      prev.estWidth <= innerW
        ? Math.max(paddingLeft, (container.clientWidth - prev.estWidth) / 2)
        : paddingLeft - container.scrollLeft;

    const breaks = topicBreaksRef.current;
    const target = computeVerticalZoomScrollTargetWithBreaks({
      scrollTop: container.scrollTop,
      focalX,
      focalY,
      paddingTop,
      paddingLeft,
      viewportClientWidth: container.clientWidth,
      oldSlotHeight: prev.slotHeight,
      newSlotHeight: slotHeight,
      oldTileWidth: prev.estWidth,
      newTileWidth: estWidth,
      tileLeftInViewport: pendingFocal?.tileLeftInViewport ?? fallbackTileLeft,
      totalPages,
      breakPages: breaks.breakPages,
      topicByStartPage: breaks.topicByStartPage,
      dividerHeight: VERTICAL_TOPIC_DIVIDER_HEIGHT_PX,
    });

    ignoreChromeScrollUntilRef.current = Date.now() + 500;
    ignoreFastScrollUntilRef.current = Date.now() + 240;
    if (target.anchoredPage !== lastReportedPageRef.current) {
      lastReportedPageRef.current = target.anchoredPage;
      selfReportedPagesRef.current.add(target.anchoredPage);
      onVisiblePageChange(target.anchoredPage);
    }
    setWindowCenterPage(target.anchoredPage);

    container.scrollTop = target.scrollTop;
    container.scrollLeft = target.scrollLeft;
    lastScrollTopRef.current = target.scrollTop;
    onScrollTopChange?.(target.scrollTop);
  }, [zoom, targetWidth, slotHeight, estWidth, totalPages, onScrollTopChange, onVisiblePageChange]);

  // Lock vertical container scroll while dragging selection handles or pinching,
  // and drive smooth 60fps local-cluster GPU pinch preview via rAF without React churn.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let pinchRafId: number | null = null;
    let wheelCommitTimer: number | null = null;
    let wheelAccumZoom: number | null = null;
    let wheelOriginX = 0;
    let wheelOriginY = 0;
    let wheelFocalX = 0;
    let wheelFocalY = 0;
    let wheelTileLeft: number | null = null;

    let activePinch: {
      initialZoom: number;
      initialDistance: number;
      focalX: number;
      focalY: number;
      localOriginX: number;
      localOriginY: number;
      tileLeftInViewport: number | null;
      latestZoom: number;
      latestScale: number;
    } | null = null;

    const getTouchDist = (t1: Touch, t2: Touch) =>
      Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    const findTileLeftNearPoint = (clientX: number, clientY: number): number | null => {
      const containerRect = container.getBoundingClientRect();
      const tiles = container.querySelectorAll<HTMLElement>('[data-vertical-page]');
      for (const tile of tiles) {
        const rect = tile.getBoundingClientRect();
        if (clientY >= rect.top - 24 && clientY <= rect.bottom + 24) {
          return rect.left - containerRect.left;
        }
      }
      if (tiles.length > 0) {
        return tiles[0].getBoundingClientRect().left - containerRect.left;
      }
      void clientX;
      return null;
    };

    const applyClusterTransform = (
      scale: number,
      originX: number,
      originY: number,
      displayZoom: number
    ) => {
      const cluster = visibleClusterRef.current;
      if (cluster) {
        cluster.style.transformOrigin = `${originX}px ${originY}px`;
        cluster.style.willChange = 'transform';
        cluster.style.transform = `translate3d(0, 0, 0) scale(${scale})`;
      }
      const badge = pinchBadgeRef.current;
      if (badge) {
        badge.textContent = formatZoomPercent(displayZoom);
        badge.style.opacity = '1';
      }
    };

    const clearClusterTransform = () => {
      if (pinchRafId !== null) {
        window.cancelAnimationFrame(pinchRafId);
        pinchRafId = null;
      }
      const cluster = visibleClusterRef.current;
      if (cluster) {
        cluster.style.transform = '';
        cluster.style.transformOrigin = '';
        cluster.style.willChange = '';
      }
      if (pinchBadgeRef.current) {
        pinchBadgeRef.current.style.opacity = '0';
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const dist = getTouchDist(e.touches[0], e.touches[1]);
        if (dist >= 12) {
          const cluster = visibleClusterRef.current;
          const containerRect = container.getBoundingClientRect();
          const clusterRect = cluster?.getBoundingClientRect();
          const midClientX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
          const midClientY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
          const focalX = midClientX - containerRect.left;
          const focalY = midClientY - containerRect.top;
          const localOriginX = clusterRect ? midClientX - clusterRect.left : focalX;
          const localOriginY = clusterRect ? midClientY - clusterRect.top : focalY;

          isPinchingRef.current = true;
          activePinch = {
            initialZoom: zoomRef.current,
            initialDistance: dist,
            focalX,
            focalY,
            localOriginX,
            localOriginY,
            tileLeftInViewport: findTileLeftNearPoint(midClientX, midClientY),
            latestZoom: zoomRef.current,
            latestScale: 1,
          };
        }
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 1 && isSelectionDraggingRef.current) {
        e.preventDefault();
        return;
      }
      if (activePinch && e.touches.length === 2) {
        e.preventDefault();
        const dist = getTouchDist(e.touches[0], e.touches[1]);
        const { targetZoom, previewScale } = computePinchZoom(
          activePinch.initialZoom,
          activePinch.initialDistance,
          dist
        );
        activePinch.latestZoom = targetZoom;
        activePinch.latestScale = previewScale;

        if (pinchRafId === null) {
          pinchRafId = window.requestAnimationFrame(() => {
            pinchRafId = null;
            if (!activePinch) return;
            applyClusterTransform(
              activePinch.latestScale,
              activePinch.localOriginX,
              activePinch.localOriginY,
              activePinch.latestZoom
            );
          });
        }
      }
    };

    const finishPinch = () => {
      if (!activePinch) return;
      const done = activePinch;
      activePinch = null;
      isPinchingRef.current = false;
      suppressContainerTap(320);

      const clampedNext = clampPdfZoom(done.latestZoom);
      if (Math.abs(clampedNext - zoomRef.current) >= 0.02) {
        pendingZoomFocalRef.current = {
          focalX: done.focalX,
          focalY: done.focalY,
          tileLeftInViewport: done.tileLeftInViewport,
        };
        onPinchZoomCommitRef.current?.(clampedNext);
      } else {
        clearClusterTransform();
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (activePinch && e.touches.length < 2) {
        finishPinch();
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.004);
      const baseZoom = wheelAccumZoom ?? zoomRef.current;
      const nextZoom = clampPdfZoom(baseZoom * factor);
      wheelAccumZoom = nextZoom;

      const containerRect = container.getBoundingClientRect();
      const clusterRect = visibleClusterRef.current?.getBoundingClientRect();
      wheelFocalX = e.clientX - containerRect.left;
      wheelFocalY = e.clientY - containerRect.top;
      wheelOriginX = clusterRect ? e.clientX - clusterRect.left : wheelFocalX;
      wheelOriginY = clusterRect ? e.clientY - clusterRect.top : wheelFocalY;
      wheelTileLeft = findTileLeftNearPoint(e.clientX, e.clientY);

      const scale = nextZoom / Math.max(0.1, zoomRef.current);
      applyClusterTransform(scale, wheelOriginX, wheelOriginY, nextZoom);

      if (wheelCommitTimer !== null) {
        window.clearTimeout(wheelCommitTimer);
      }
      wheelCommitTimer = window.setTimeout(() => {
        wheelCommitTimer = null;
        const committed = wheelAccumZoom;
        wheelAccumZoom = null;
        if (committed !== null && Math.abs(committed - zoomRef.current) >= 0.02) {
          pendingZoomFocalRef.current = {
            focalX: wheelFocalX,
            focalY: wheelFocalY,
            tileLeftInViewport: wheelTileLeft,
          };
          onPinchZoomCommitRef.current?.(committed);
        } else {
          clearClusterTransform();
        }
      }, 110);
    };

    container.addEventListener('touchstart', onTouchStart, { passive: true });
    container.addEventListener('touchmove', onTouchMove, { passive: false });
    container.addEventListener('touchend', onTouchEnd, { passive: true });
    container.addEventListener('touchcancel', finishPinch, { passive: true });
    container.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      isPinchingRef.current = false;
      if (wheelCommitTimer !== null) window.clearTimeout(wheelCommitTimer);
      clearClusterTransform();
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('touchmove', onTouchMove);
      container.removeEventListener('touchend', onTouchEnd);
      container.removeEventListener('touchcancel', finishPinch);
      container.removeEventListener('wheel', onWheel);
    };
  }, [suppressContainerTap]);

  // Measure page aspect ratio once (or read cached from pool) so virtual slot heights match real geometry
  useEffect(() => {
    const cachedRatio = sharedPdfDocumentPool.getBookAspectRatio(bookId);
    if (cachedRatio) {
      setDefaultAspectRatio(cachedRatio);
      return;
    }
    let cancelled = false;
    void (async () => {
      let p: Awaited<ReturnType<PDFDocumentProxy['getPage']>> | null = null;
      try {
        p = await pdfDoc.getPage(Math.max(1, Math.min(totalPages, currentPage)));
        if (cancelled) return;
        const vp = p.getViewport({ scale: 1 });
        if (vp.width > 0 && vp.height > 0) {
          const ratio = vp.height / vp.width;
          sharedPdfDocumentPool.setBookAspectRatio(bookId, ratio);
          setDefaultAspectRatio(ratio);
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
  }, [pdfDoc, bookId, totalPages]);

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
      const pacerTileAlreadyMounted =
        pacerEnabled &&
        pacerActivePage === currentPage &&
        Boolean(container?.querySelector(`[data-vertical-page="${currentPage}"]`));
      if (container && !pacerTileAlreadyMounted) {
        ignoreChromeScrollUntilRef.current = Date.now() + 450;
        const targetTop = getVerticalPageTopOffset(
          currentPage,
          slotHeightRef.current,
          topicBreaksRef.current.breakPages,
          VERTICAL_TOPIC_DIVIDER_HEIGHT_PX
        );
        container.scrollTop = targetTop;
        lastScrollTopRef.current = targetTop;
        onScrollTopChange?.(targetTop);
      }
    }
  }, [currentPage, onScrollTopChange, pacerEnabled, pacerActivePage]);

  // Initial exact scroll restoration on mount (supports seamless multi-volume tab switching)
  useEffect(() => {
    const container = containerRef.current;
    if (container) {
      ignoreChromeScrollUntilRef.current = Date.now() + 400;
      const targetTop =
        typeof initialScrollTop === 'number' && initialScrollTop >= 0
          ? initialScrollTop
          : currentPage > 1
          ? getVerticalPageTopOffset(
              currentPage,
              slotHeightRef.current,
              topicBreaksRef.current.breakPages,
              VERTICAL_TOPIC_DIVIDER_HEIGHT_PX
            )
          : 0;
      if (targetTop > 0) {
        container.scrollTop = targetTop;
        lastScrollTopRef.current = targetTop;
      }
    }
    return () => {
      if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current);
      if (scrollSettleTimerRef.current !== null) window.clearTimeout(scrollSettleTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // O(1) passive rAF-throttled scroll tracker (zero React state churn during steady scroll!)
  const handleScroll = useCallback(() => {
    if (isPinchingRef.current) return;
    if (Date.now() >= ignoreFastScrollUntilRef.current) {
      isFastScrollingRef.current = true;
      if (scrollSettleTimerRef.current !== null) {
        window.clearTimeout(scrollSettleTimerRef.current);
      }
      scrollSettleTimerRef.current = window.setTimeout(() => {
        scrollSettleTimerRef.current = null;
        isFastScrollingRef.current = false;
        // Bump settleTick ONLY if at least one mounted tile painted at preview DPR
        if (previewTilePagesRef.current.size > 0) {
          setSettleTick((t) => t + 1);
        }
      }, SCROLL_SETTLE_DELAY_MS);
    }

    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const container = containerRef.current;
      if (!container || isPinchingRef.current) return;

      const curTop = container.scrollTop;
      onScrollTopChange?.(curTop);

      // Scroll-down chrome auto-hide (never auto-reveal on scroll-up so reading/selecting stays distraction-free)
      const delta = curTop - lastScrollTopRef.current;
      lastScrollTopRef.current = curTop;
      if (Date.now() >= ignoreChromeScrollUntilRef.current) {
        if (delta > 0) {
          scrollDeltaAccumRef.current = Math.max(0, scrollDeltaAccumRef.current) + delta;
          if (scrollDeltaAccumRef.current > 36 && curTop > 52) {
            scrollDeltaAccumRef.current = 0;
            onScrollChromeIntent?.('hide');
          }
        } else if (delta < 0) {
          scrollDeltaAccumRef.current = 0;
        }
      }

      const sh = Math.max(1, slotHeightRef.current);
      const focusY = Math.max(0, curTop + container.clientHeight * 0.35);
      const nextPage = getVerticalPageAtContentY(
        focusY,
        totalPages,
        sh,
        topicBreaksRef.current.breakPages,
        VERTICAL_TOPIC_DIVIDER_HEIGHT_PX
      );
      setWindowCenterPage((prev) => (prev === nextPage ? prev : nextPage));
      if (nextPage !== lastReportedPageRef.current) {
        lastReportedPageRef.current = nextPage;
        selfReportedPagesRef.current.add(nextPage);
        onVisiblePageChange(nextPage);
      }
    });
  }, [totalPages, onVisiblePageChange, onScrollTopChange, onScrollChromeIntent]);

  const { startPage, endPage } = useMemo(
    () => computeVerticalWindowRange(windowCenterPage, totalPages, 2),
    [windowCenterPage, totalPages]
  );

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, PdfAnnotation[]>();
    for (const ann of annotations) {
      let bucket = map.get(ann.pageNumber);
      if (!bucket) {
        bucket = [];
        map.set(ann.pageNumber, bucket);
      }
      bucket.push(ann);
    }
    return map;
  }, [annotations]);

  const visiblePageNumbers = useMemo(() => {
    const pages: number[] = [];
    for (let p = startPage; p <= endPage; p++) {
      pages.push(p);
    }
    return pages;
  }, [startPage, endPage]);

  const visibleTopicTitleByPage = useMemo(() => {
    const map = new Map<number, string | undefined>();
    for (const p of visiblePageNumbers) {
      map.set(p, findTopicForPage(topics, p)?.title);
    }
    return map;
  }, [topics, visiblePageNumbers]);

  const topSpacerHeight = getVerticalPageTopOffset(
    startPage,
    slotHeight,
    topicBreaks.breakPages,
    VERTICAL_TOPIC_DIVIDER_HEIGHT_PX
  );
  const totalBreaksInBook = countTopicBreaksAtOrBefore(topicBreaks.breakPages, totalPages);
  const breaksAtOrBeforeEnd = countTopicBreaksAtOrBefore(topicBreaks.breakPages, endPage);
  const bottomSpacerHeight = Math.max(
    0,
    (totalPages - endPage) * slotHeight +
      (totalBreaksInBook - breaksAtOrBeforeEnd) * VERTICAL_TOPIC_DIVIDER_HEIGHT_PX
  );

  const handleContainerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.detail > 1) return;
    if (Date.now() < suppressTapUntilRef.current) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('[data-selection-handle], button, a, input, textarea')) return;
    if (activeSelectionPage !== null) {
      onSelectionCommit?.(null);
      return;
    }
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
    onToggleChrome();
  };

  return (
    <div
      ref={containerRef}
      data-testid="pdf-vertical-scroll-view"
      onScroll={handleScroll}
      onClick={handleContainerClick}
      className="relative flex-1 overflow-auto px-1.5 sm:px-4 py-1 min-h-0"
    >
      <div
        ref={pinchBadgeRef}
        aria-live="polite"
        style={{
          opacity: 0,
          ...(topChromeOffsetPx && topChromeOffsetPx > 0
            ? { top: `${topChromeOffsetPx + 8}px` }
            : {}),
        }}
        className={`pointer-events-none fixed left-1/2 -translate-x-1/2 ${
          topChromeOffsetPx && topChromeOffsetPx > 0
            ? ''
            : 'top-[calc(16px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
        } z-40 px-3 py-1 rounded-full bg-[#14191F]/90 text-white font-mono-num text-xs font-medium shadow-md transition-opacity duration-100`}
      />
      <div className="w-fit min-w-full flex flex-col">
        {topSpacerHeight > 0 && (
          <div aria-hidden="true" style={{ height: `${topSpacerHeight}px`, width: '1px' }} />
        )}
        <div ref={visibleClusterRef} className="w-fit min-w-full flex flex-col items-center">
          {visiblePageNumbers.map((p) => {
            const openingTopic = topicBreaks.topicByStartPage.get(p);
            const activeTileTopicTitle = visibleTopicTitleByPage.get(p);
            return (
              <React.Fragment key={p}>
                {openingTopic && (
                  <ReaderTopicDivider
                    topic={openingTopic}
                    paperMode={paperMode}
                    variant="vertical"
                    pageNumber={p}
                    maxWidthPx={Math.max(240, Math.min(estWidth, 680))}
                  />
                )}
                <div
                  data-vertical-page-wrapper={p}
                  className="flex flex-col items-center gap-1 mb-2"
                >
                  <VerticalPageTile
                    pdfDoc={pdfDoc}
                    bookId={bookId}
                    bookTitle={bookTitle}
                    topicTitle={activeTileTopicTitle}
                    nativeSafUri={nativeSafUri}
                    pageNumber={p}
                    windowCenterPageRef={windowCenterPageRef}
                    isFastScrollingRef={isFastScrollingRef}
                    settleTick={settleTick}
                    targetWidth={targetWidth}
                    zoom={zoom}
                    estWidth={estWidth}
                    estHeight={estHeight}
                    paperMode={paperMode}
                    annotations={annotationsByPage.get(p) ?? EMPTY_ANNOTATIONS}
                    searchMatches={searchMatchesByPage.get(p) ?? EMPTY_SEARCH_MATCHES}
                    activeSearchMatchId={activeSearchMatchId}
                    highlightColor={highlightColor}
                    penStrokeWidth={penStrokeWidth}
                    tool={tool}
                    activeSelectionPage={activeSelectionPage}
                    selectionClearNonce={selectionClearNonce}
                    bionicReading={bionicReading}
                    pacerEnabled={pacerEnabled}
                    pacerChunkSize={pacerChunkSize}
                    pacerActiveWordIndex={pacerActivePage === p ? pacerActiveWordIndex : null}
                    pacerFocusNonce={pacerFocusNonce}
                    pacerCursorStore={pacerCursorStore}
                    onSelectAnnotation={onSelectAnnotation}
                    onActivatePdfLink={onActivatePdfLink}
                    onPacerPageWordsChange={onPacerPageWordsChange}
                    onPacerSelectWord={onPacerSelectWord}
                    onRequestEnsureWordVisible={ensureWordRectVisible}
                    onSelectionCommit={onSelectionCommit}
                    onSwipeAnnotationCommit={onSwipeAnnotationCommit}
                    onSelectionDraggingChange={handleTileDraggingChange}
                    onSuppressContainerTap={suppressContainerTap}
                    onPreviewPendingChange={handlePreviewPendingChange}
                  />
                  <span className="text-[10px] font-mono-num opacity-55">
                    p. {p} / {totalPages}
                  </span>
                </div>
              </React.Fragment>
            );
          })}
        </div>
        {bottomSpacerHeight > 0 && (
          <div aria-hidden="true" style={{ height: `${bottomSpacerHeight}px`, width: '1px' }} />
        )}
      </div>
    </div>
  );
});

ReaderVerticalScrollView.displayName = 'ReaderVerticalScrollView';
