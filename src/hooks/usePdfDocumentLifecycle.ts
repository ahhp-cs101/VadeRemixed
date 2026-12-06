import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  PdfAnnotation,
  ReaderScrollMode,
  TextbookMeta,
  TopicSection,
} from '../types/vade';
import {
  findHeadingYFraction,
  openPdfDocumentFromBlob,
  openPdfDocumentFromSafUri,
  persistPassivePageIndex,
  readEmbeddedPdfAnnotations,
  readPageInternalLinks,
} from '../lib/pdfReaderEngine';
import {
  pdfTopYToFraction,
  type PdfInternalLink,
} from '../lib/pdfInternalLinks';
import {
  getIndexedPagesForBook,
  getPdfBlob,
  savePageTextEntries,
} from '../lib/vadeStorage';
import { isNativeAndroid } from '../lib/nativeSafBridge';
import { computeSafeCanvasDpr } from '../lib/pdfZoom';
import type { PositionedPdfTextItem } from '../lib/pdfTextExtract';
import {
  extractCanonicalPositionedTextItems,
  rawPdfTextItemToCanonicalBox,
} from '../lib/pdfCoordinateTransform';
import { PagePrerenderCache } from '../lib/pagePrerenderCache';
import {
  detectContentBoundsFromRgba,
  type ColumnSnapState,
  type NormalizedMarginCrop,
} from '../lib/pdfSmartViewport';
import {
  findMatchesInPageTextItems,
  type InDocPageMatch,
  type SearchableTextSpan,
} from '../lib/inDocSearch';
import {
  buildCleanIndexedPageTextFromSpans,
  CURRENT_INDEX_VERSION,
  detectReferenceOrIndexPage,
  matchesPageTextQuery,
  normalizeSearchQuery,
  sharedPageTextLruCache,
  type IndexableSpan,
  type IndexedPageTextEntry,
} from '../lib/searchIndexEngine';
import { computeSpreadPages, partitionSpreadMatches } from '../lib/readerSpread';
import { logPageFlipTiming, nowPerfMs } from '../lib/pageFlipPerf';
import { sharedPdfDocumentPool } from '../lib/pdfDocumentPool';
import {
  renderNativePdfPageToCanvas,
  triggerNativePdfPrerender,
} from '../lib/pdfEngineAdapter';

export interface CachedPdfPage {
  pageNumber: number;
  canvas: HTMLCanvasElement;
  viewportWidth: number;
  viewportHeight: number;
  pdfWidth: number;
  pdfHeight: number;
  scale: number;
  dpr: number;
  /** True when rendered at fast low-res preview DPR during rapid page flips */
  isPreview: boolean;
  /** True once text items, embedded annotations, and internal links have been hydrated */
  hydrated: boolean;
  positionedItems: PositionedPdfTextItem[];
  embeddedAnnots: PdfAnnotation[];
  links: PdfInternalLink[];
}

export interface PdfPageViewport {
  width: number;
  height: number;
  pdfWidth: number;
  pdfHeight: number;
  scale: number;
}

export interface ActiveLinkLanding {
  pageNumber: number;
  destTopPdfY?: number;
  yFraction?: number;
  label: string;
  nonce: number;
}

export interface UsePdfDocumentLifecycleOptions {
  book: TextbookMeta;
  initialPage: number;
  pageNumber: number;
  setPageNumber: React.Dispatch<React.SetStateAction<number>>;
  pageNumberRef: React.MutableRefObject<number>;
  pageFlipRequestedAtRef?: React.MutableRefObject<number>;
  effectiveTwoPageSpread: boolean;
  zoom: number;
  containerWidth: number;
  currentTopic: TopicSection | undefined;
  autoCropMargins: boolean;
  columnSnap: ColumnSnapState;
  targetYFraction?: number;
  isEinkReader: boolean;
  reflowMode: boolean;
  scrollMode: ReaderScrollMode;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  textLayerRef: React.RefObject<HTMLDivElement | null>;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  pageTextItemsRef: React.MutableRefObject<PositionedPdfTextItem[]>;
  pendingScrollRestoreRef: React.MutableRefObject<{
    scrollLeft: number;
    scrollTop: number;
  } | null>;
  lastScrollTopRef: React.MutableRefObject<number>;
  ignoreScrollHideUntilRef: React.MutableRefObject<number>;
  lastAutoScrolledKeyRef: React.MutableRefObject<string | null>;
  activeLinkLandingRef: React.MutableRefObject<ActiveLinkLanding | null>;
  setActiveLinkLanding: React.Dispatch<React.SetStateAction<ActiveLinkLanding | null>>;
  eagerTextHydration?: boolean;
  onPassivePageIndexed?: (bookId: string, pageNumber: number) => void;
}

const RAPID_FLIP_WINDOW_MS = 380;
const NON_VISUAL_SETTLE_DELAY_MS = 280;
const PRERENDER_IDLE_DELAY_MS = 420;

export function usePdfDocumentLifecycle({
  book,
  initialPage,
  pageNumber,
  setPageNumber,
  pageNumberRef,
  pageFlipRequestedAtRef,
  effectiveTwoPageSpread,
  zoom,
  containerWidth,
  currentTopic,
  autoCropMargins,
  columnSnap,
  targetYFraction,
  isEinkReader,
  reflowMode,
  scrollMode,
  canvasRef,
  textLayerRef,
  scrollContainerRef,
  pageTextItemsRef,
  pendingScrollRestoreRef,
  lastScrollTopRef,
  ignoreScrollHideUntilRef,
  lastAutoScrolledKeyRef,
  activeLinkLandingRef,
  setActiveLinkLanding,
  eagerTextHydration = false,
  onPassivePageIndexed,
}: UsePdfDocumentLifecycleOptions) {
  const sourceKey = `${book.nativeSafUri ?? 'idb'}|${book.fileSizeBytes}`;
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(() => {
    const warm = sharedPdfDocumentPool.getEntry(book.id);
    return warm && warm.sourceKey === sourceKey ? warm.pdfDoc : null;
  });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pageViewport, setPageViewport] = useState<PdfPageViewport | null>(null);
  const [embeddedPageAnnots, setEmbeddedPageAnnots] = useState<PdfAnnotation[]>([]);
  const [pageLinks, setPageLinks] = useState<PdfInternalLink[]>([]);
  const [headingMarkerFrac, setHeadingMarkerFrac] = useState<number | null>(null);
  const [marginCrop, setMarginCrop] = useState<NormalizedMarginCrop | null>(null);

  const totalPages = pdfDoc?.numPages ?? book.totalPages;
  const spreadPair = useMemo(
    () => computeSpreadPages(pageNumber, totalPages, effectiveTwoPageSpread),
    [pageNumber, totalPages, effectiveTwoPageSpread]
  );
  const primaryDisplayPage = spreadPair.isSpreadActive ? spreadPair.leftPage : pageNumber;

  const nativeAndroid = useMemo(() => isNativeAndroid(), []);
  const currentTopicRef = useRef<TopicSection | undefined>(currentTopic);
  currentTopicRef.current = currentTopic;

  const eagerTextHydrationRef = useRef<boolean>(eagerTextHydration);
  eagerTextHydrationRef.current = eagerTextHydration;

  // Bounded LRU adjacent-page pre-render cache: max 3 pages on Android WebView, 5 on desktop
  const [lastRenderCacheHit, setLastRenderCacheHit] = useState<boolean>(false);
  const [cachedPagesList, setCachedPagesList] = useState<number[]>([]);
  const [textItemsVersion, setTextItemsVersion] = useState<number>(0);
  const [textHydratedPage, setTextHydratedPage] = useState<number | null>(null);
  const [bitmapVersion, setBitmapVersion] = useState<number>(0);
  const prerenderCacheRef = useRef<PagePrerenderCache<CachedPdfPage> | null>(null);
  if (!prerenderCacheRef.current) {
    prerenderCacheRef.current = new PagePrerenderCache<CachedPdfPage>({
      radius: 1,
      maxEntries: nativeAndroid ? 3 : 5,
      onEvict: (entry) => {
        entry.canvas.width = 0;
        entry.canvas.height = 0;
      },
    });
  }

  // Strict per-slot render cancellation & rapid-flip tracking refs
  const renderGenerationRef = useRef<number>(0);
  const lastRenderTriggerAtRef = useRef<number>(0);
  const lastRenderedPageRef = useRef<number | null>(null);
  const activeRenderTaskRef = useRef<{ cancel: () => void; promise: Promise<void> } | null>(null);
  const bgRenderTaskRef = useRef<{ cancel: () => void; promise: Promise<void> } | null>(null);

  // In-Document Page Search & Match Highlighting
  const [showDocSearch, setShowDocSearch] = useState<boolean>(false);
  const [docSearchQuery, setDocSearchQuery] = useState<string>('');
  const [docSearchMatches, setDocSearchMatches] = useState<InDocPageMatch[]>([]);
  const [docSearchIdx, setDocSearchIdx] = useState<number>(0);
  const [docSearchScanning, setDocSearchScanning] = useState<boolean>(false);
  const docSearchInputRef = useRef<HTMLInputElement>(null);

  // Passive background v2 indexing: quietly persist clean text ONLY after settling 1.5s on a page
  useEffect(() => {
    if (!pdfDoc || pageNumber < 1 || pageNumber > pdfDoc.numPages) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void persistPassivePageIndex(book.id, pdfDoc, pageNumber).then((saved) => {
        if (!cancelled && saved) {
          onPassivePageIndexed?.(book.id, pageNumber);
        }
      });
    }, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pdfDoc, book.id, pageNumber, onPassivePageIndexed]);

  // Acquire PDF document from the Warm Multi-Volume Pool (instant <50ms hit when switching open tabs,
  // bounded LRU eviction of older handles with explicit GPU bitmap cleanup).
  useEffect(() => {
    let cancelled = false;
    const warm = sharedPdfDocumentPool.getEntry(book.id);
    if (warm && warm.sourceKey === sourceKey) {
      setPdfDoc(warm.pdfDoc);
      setLoadError(null);
      return;
    }

    setPdfDoc(null);
    setLoadError(null);

    const openTask = async () => {
      if (isNativeAndroid() && book.nativeSafUri) {
        return openPdfDocumentFromSafUri(book.nativeSafUri, book.fileSizeBytes);
      }
      const blob = await getPdfBlob(book.id);
      if (!blob) {
        throw new Error('Local PDF file not found in offline storage.');
      }
      return openPdfDocumentFromBlob(blob);
    };

    sharedPdfDocumentPool
      .acquire(book.id, sourceKey, openTask)
      .then((entry) => {
        if (!cancelled) {
          setPdfDoc(entry.pdfDoc);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Unable to open PDF.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [book.id, sourceKey, book.nativeSafUri, book.fileSizeBytes]);

  // Release all offscreen + live GPU canvas backing stores on unmount
  useEffect(() => {
    return () => {
      activeRenderTaskRef.current?.cancel();
      bgRenderTaskRef.current?.cancel();
      prerenderCacheRef.current?.clear();
      const liveCanvas = canvasRef.current;
      if (liveCanvas) {
        liveCanvas.width = 0;
        liveCanvas.height = 0;
      }
    };
  }, [canvasRef]);

  // Render active page with strict cancellation, fast preview during rapid flips,
  // deferred non-visual hydration (text layer / annots / links), and idle-only prerendering
  useEffect(() => {
    if (!pdfDoc || reflowMode || scrollMode === 'vertical') return;

    const effectStartMs = nowPerfMs();
    const flipRequestedAt = pageFlipRequestedAtRef?.current ?? effectStartMs;
    const reactCommitMs = Math.max(0, effectStartMs - flipRequestedAt);

    const pageChanged = lastRenderedPageRef.current !== primaryDisplayPage;
    lastRenderedPageRef.current = primaryDisplayPage;
    const prevTriggerAt = lastRenderTriggerAtRef.current;
    if (pageChanged) {
      lastRenderTriggerAtRef.current = effectStartMs;
    }
    const isRapidFlip =
      pageChanged && prevTriggerAt > 0 && effectStartMs - prevTriggerAt < RAPID_FLIP_WINDOW_MS;

    // Immediately cancel any superseded foreground or background PDF.js render tasks
    activeRenderTaskRef.current?.cancel();
    activeRenderTaskRef.current = null;
    bgRenderTaskRef.current?.cancel();
    bgRenderTaskRef.current = null;

    const abortController = new AbortController();
    const signal = abortController.signal;
    const myGen = ++renderGenerationRef.current;
    let settleTimer: number | null = null;
    let bgTimer: number | null = null;

    const isStale = () => signal.aborted || renderGenerationRef.current !== myGen;

    const populateTextLayerDom = (
      hydratedPg: number,
      items: PositionedPdfTextItem[],
      viewportHeight: number,
      effectiveScale: number
    ) => {
      const textLayer = textLayerRef.current;
      pageTextItemsRef.current = items;
      setTextItemsVersion((v) => v + 1);
      setTextHydratedPage(hydratedPg);
      if (!textLayer) return;
      textLayer.replaceChildren();
      if (items.length === 0) return;
      const frag = document.createDocumentFragment();
      for (const item of items) {
        const span = document.createElement('span');
        span.textContent = item.str;
        const fontHeight = Math.max(6, (item.y2 - item.y1) / 1.15);
        const scaledFont = fontHeight * effectiveScale;
        const left = item.x1 * effectiveScale;
        const baselineY = item.y1 + fontHeight * 0.2;
        const top = viewportHeight - baselineY * effectiveScale - scaledFont * 0.85;
        span.style.left = `${left}px`;
        span.style.top = `${top}px`;
        span.style.fontSize = `${scaledFont}px`;
        const w = item.x2 - item.x1;
        if (w > 0) {
          span.style.width = `${w * effectiveScale}px`;
        }
        frag.appendChild(span);
      }
      textLayer.appendChild(frag);
    };

    const blitToVisibleCanvas = (entry: CachedPdfPage) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      canvas.width = entry.canvas.width;
      canvas.height = entry.canvas.height;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(entry.canvas, 0, 0);
      setBitmapVersion((v) => v + 1);
    };

    /**
     * Renders ONLY the visual page bitmap (no getTextContent / links / embedded annotations)
     * so canvas paint completes as fast as possible and never blocks on non-visual metadata.
     */
    const renderVisualPageOnly = async (
      targetPageNum: number,
      targetWidth: number,
      options: { isBackground: boolean; preview: boolean }
    ): Promise<{
      entry: CachedPdfPage;
      pdfGetPageMs: number;
      canvasRenderMs: number;
    } | null> => {
      const tGet0 = nowPerfMs();
      const page = await pdfDoc.getPage(targetPageNum);
      const pdfGetPageMs = nowPerfMs() - tGet0;
      const offscreen = document.createElement('canvas');
      let ownershipTransferred = false;
      try {
        if (isStale()) return null;

        const baseViewport = page.getViewport({ scale: 1 });
        const fitScale = Math.max(0.5, targetWidth / baseViewport.width);
        const effectiveScale = fitScale * zoom;
        const viewport = page.getViewport({ scale: effectiveScale });
        const dpr = computeSafeCanvasDpr(
          viewport.width,
          viewport.height,
          window.devicePixelRatio || 1,
          nativeAndroid ? 6_000_000 : 8_000_000,
          { preview: options.preview, maxDpr: 2.0 }
        );

        offscreen.width = Math.max(1, Math.floor(viewport.width * dpr));
        offscreen.height = Math.max(1, Math.floor(viewport.height * dpr));

        const tRender0 = nowPerfMs();
        const nativeRendered = await renderNativePdfPageToCanvas({
          nativeSafUri: book.nativeSafUri,
          pageNumber: targetPageNum,
          targetWidthCss: viewport.width,
          estAspectRatio: baseViewport.height / Math.max(1, baseViewport.width),
          isPreview: options.preview,
          targetCanvas: offscreen,
          signal,
        });

        let canvasRenderMs = 0;
        if (nativeRendered) {
          canvasRenderMs = nowPerfMs() - tRender0;
        } else {
          if (isStale()) return null;
          const offCtx = offscreen.getContext('2d');
          if (!offCtx) return null;

          offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
          offCtx.clearRect(0, 0, viewport.width, viewport.height);

          const task = page.render({
            canvasContext: offCtx,
            viewport,
            canvas: offscreen,
          });
          if (options.isBackground) {
            bgRenderTaskRef.current = task;
          } else {
            activeRenderTaskRef.current = task;
          }
          await task.promise;
          canvasRenderMs = nowPerfMs() - tRender0;

          if (options.isBackground && bgRenderTaskRef.current === task) {
            bgRenderTaskRef.current = null;
          } else if (!options.isBackground && activeRenderTaskRef.current === task) {
            activeRenderTaskRef.current = null;
          }
        }

        if (isStale()) return null;

        ownershipTransferred = true;
        return {
          entry: {
            pageNumber: targetPageNum,
            canvas: offscreen,
            viewportWidth: viewport.width,
            viewportHeight: viewport.height,
            pdfWidth: baseViewport.width,
            pdfHeight: baseViewport.height,
            scale: effectiveScale,
            dpr,
            isPreview: options.preview,
            hydrated: false,
            positionedItems: [],
            embeddedAnnots: [],
            links: [],
          },
          pdfGetPageMs,
          canvasRenderMs,
        };
      } finally {
        if (!ownershipTransferred) {
          offscreen.width = 0;
          offscreen.height = 0;
        }
        page.cleanup();
      }
    };

    /**
     * Runs non-visual metadata extraction (text layer, embedded annotations, internal links,
     * topic heading marker) ONLY after the user settles on a page (~280 ms).
     */
    const hydrateSettledPageMetadata = async (
      safePage: number,
      entry: CachedPdfPage,
      renderKey: string
    ): Promise<number> => {
      if (isStale()) return 0;
      const tText0 = nowPerfMs();

      if (!entry.hydrated) {
        const page = await pdfDoc.getPage(safePage);
        try {
          if (isStale()) return 0;
          const baseViewport = page.getViewport({ scale: 1 });
          const textContent = await page.getTextContent();
          if (isStale()) return 0;

          const positionedItems = extractCanonicalPositionedTextItems(
            baseViewport,
            textContent.items
          );

          const [embeddedAnnots, links] = await Promise.all([
            readEmbeddedPdfAnnotations(page, book.id, safePage),
            readPageInternalLinks(pdfDoc, page, safePage),
          ]);
          if (isStale()) return 0;

          entry.positionedItems = positionedItems;
          entry.embeddedAnnots = embeddedAnnots;
          entry.links = links;
          entry.hydrated = true;

          // Topic start heading marker (reuse already-opened page without re-fetching)
          const topic = currentTopicRef.current;
          const linkLanding = activeLinkLandingRef.current;
          if (
            (!linkLanding || linkLanding.pageNumber !== safePage) &&
            !(safePage === initialPage && typeof targetYFraction === 'number') &&
            topic &&
            safePage === topic.startPage
          ) {
            const frac = await findHeadingYFraction(page, topic.title);
            if (!isStale()) {
              setHeadingMarkerFrac(frac);
              const autoScrollKey = `${book.id}_${safePage}_${topic.id}`;
              if (
                frac !== null &&
                frac > 0.12 &&
                scrollContainerRef.current &&
                lastAutoScrolledKeyRef.current !== autoScrollKey
              ) {
                lastAutoScrolledKeyRef.current = autoScrollKey;
                ignoreScrollHideUntilRef.current = Date.now() + 750;
                scrollContainerRef.current.scrollTo({
                  top: Math.max(0, frac * entry.viewportHeight - 24),
                  behavior: isEinkReader ? 'auto' : 'smooth',
                });
              }
            }
          }
        } finally {
          page.cleanup();
        }
      }

      if (isStale()) return 0;

      // Apply hydrated metadata to DOM & React state
      setEmbeddedPageAnnots(entry.embeddedAnnots);
      setPageLinks(entry.links);
      populateTextLayerDom(safePage, entry.positionedItems, entry.viewportHeight, entry.scale);
      setCachedPagesList(prerenderCacheRef.current?.getCachedPages(renderKey) ?? []);

      return nowPerfMs() - tText0;
    };

    const scheduleIdlePrerender = (renderKey: string, safePage: number, targetWidth: number) => {
      const cache = prerenderCacheRef.current!;
      const adjacentTargets = cache.getAdjacentTargetsToPrerender(
        renderKey,
        safePage,
        pdfDoc.numPages
      );
      if (adjacentTargets.length === 0 || isStale()) return;

      bgTimer = window.setTimeout(() => {
        void (async () => {
          for (const adjPage of adjacentTargets) {
            if (isStale()) return;
            if (cache.has(renderKey, adjPage)) continue;
            try {
              const pre = await renderVisualPageOnly(adjPage, targetWidth, {
                isBackground: true,
                preview: false,
              });
              if (pre && !isStale()) {
                cache.set(renderKey, adjPage, pre.entry, safePage);
                setCachedPagesList(cache.getCachedPages(renderKey));
              } else if (pre) {
                pre.entry.canvas.width = 0;
                pre.entry.canvas.height = 0;
              }
            } catch {
              // Ignore cancelled background pre-renders during fast flips
            }
          }
        })();
      }, PRERENDER_IDLE_DELAY_MS);
    };

    async function renderCurrentPageAndDeferNonVisual() {
      try {
        const safePage = Math.max(1, Math.min(pdfDoc!.numPages, primaryDisplayPage));
        const measuredWidth = scrollContainerRef.current
          ? scrollContainerRef.current.clientWidth
          : containerWidth;
        const targetWidth =
          spreadPair.isSpreadActive && spreadPair.rightPage !== null
            ? Math.max(260, Math.min(Math.floor((measuredWidth - 40) / 2), 680))
            : Math.max(260, Math.min(measuredWidth - 24, 1020));
        const renderKey = `${book.id}|${zoom.toFixed(3)}|${Math.round(targetWidth)}`;
        const cache = prerenderCacheRef.current!;
        cache.ensureRenderKey(renderKey);

        // Immediately clear stale text-layer DOM & page overlays when flipping to a new page
        if (pageChanged) {
          pageTextItemsRef.current = [];
          setTextItemsVersion((v) => v + 1);
          setTextHydratedPage(null);
          textLayerRef.current?.replaceChildren();
          setEmbeddedPageAnnots([]);
          setPageLinks([]);
        }

        let entry = cache.get(renderKey, safePage);
        const wasCacheHit = Boolean(entry);
        let pdfGetPageMs = 0;
        let canvasRenderMs = 0;

        if (!entry) {
          const rendered = await renderVisualPageOnly(safePage, targetWidth, {
            isBackground: false,
            preview: isRapidFlip,
          });
          if (!rendered || isStale()) {
            if (rendered) {
              rendered.entry.canvas.width = 0;
              rendered.entry.canvas.height = 0;
            }
            return;
          }
          entry = rendered.entry;
          pdfGetPageMs = rendered.pdfGetPageMs;
          canvasRenderMs = rendered.canvasRenderMs;
          // Store crisp renders in LRU cache; keep preview renders temporary until settle upgrade
          if (!entry.isPreview) {
            cache.set(renderKey, safePage, entry, safePage);
          } else {
            cache.pruneAround(safePage);
          }
        } else {
          cache.pruneAround(safePage);
        }

        if (isStale()) return;

        // Instantaneous blit onto the live visible canvas (FIRST PAINT — zero blocking on text/links)
        const tBlit0 = nowPerfMs();
        blitToVisibleCanvas(entry);
        if (wasCacheHit) {
          canvasRenderMs = nowPerfMs() - tBlit0;
        }

        // Release temporary preview offscreen canvas after blitting since it isn't retained in cache
        const paintedEntry = entry;
        if (paintedEntry.isPreview) {
          paintedEntry.canvas.width = 0;
          paintedEntry.canvas.height = 0;
        }

        // Automatic Margin Crop detection (only when enabled and not mid-rapid-flip)
        if (autoCropMargins && !paintedEntry.isPreview) {
          try {
            const sampleW = 160;
            const sampleH = Math.max(
              16,
              Math.round((paintedEntry.canvas.height / Math.max(1, paintedEntry.canvas.width)) * sampleW)
            );
            const probe = document.createElement('canvas');
            probe.width = sampleW;
            probe.height = sampleH;
            const pctx = probe.getContext('2d');
            if (pctx) {
              pctx.drawImage(paintedEntry.canvas, 0, 0, sampleW, sampleH);
              const imgData = pctx.getImageData(0, 0, sampleW, sampleH);
              const detected = detectContentBoundsFromRgba(imgData.data, sampleW, sampleH);
              setMarginCrop(detected);
              if (
                detected.left > 0.02 &&
                !pendingScrollRestoreRef.current &&
                scrollContainerRef.current &&
                columnSnap === 'full'
              ) {
                const targetLeft = Math.round(detected.left * paintedEntry.viewportWidth);
                requestAnimationFrame(() => {
                  if (scrollContainerRef.current) {
                    scrollContainerRef.current.scrollLeft = targetLeft;
                  }
                });
              }
            }
            probe.width = 0;
            probe.height = 0;
          } catch {
            // Safe fallback if canvas readback is unavailable
          }
        } else if (!autoCropMargins) {
          setMarginCrop(null);
        }

        setLastRenderCacheHit(wasCacheHit);
        setCachedPagesList(cache.getCachedPages(renderKey));
        setPageViewport({
          width: paintedEntry.viewportWidth,
          height: paintedEntry.viewportHeight,
          pdfWidth: paintedEntry.pdfWidth,
          pdfHeight: paintedEntry.pdfHeight,
          scale: paintedEntry.scale,
        });

        if (pendingScrollRestoreRef.current && scrollContainerRef.current) {
          const targetScroll = pendingScrollRestoreRef.current;
          pendingScrollRestoreRef.current = null;
          ignoreScrollHideUntilRef.current = Date.now() + 600;
          requestAnimationFrame(() => {
            if (scrollContainerRef.current) {
              scrollContainerRef.current.scrollLeft = targetScroll.scrollLeft;
              scrollContainerRef.current.scrollTop = targetScroll.scrollTop;
              lastScrollTopRef.current = targetScroll.scrollTop;
            }
          });
        }

        // Immediate link landing / explicit Y-fraction scroll (no extra PDF.js calls needed)
        const linkLanding = activeLinkLandingRef.current;
        if (linkLanding && linkLanding.pageNumber === safePage) {
          const computedFrac =
            pdfTopYToFraction(linkLanding.destTopPdfY, paintedEntry.pdfHeight) ??
            linkLanding.yFraction ??
            null;
          if (!isStale()) {
            setHeadingMarkerFrac(computedFrac);
            const autoScrollKey = `${book.id}_link_${safePage}_${linkLanding.nonce}`;
            if (
              computedFrac !== null &&
              computedFrac > 0.06 &&
              scrollContainerRef.current &&
              lastAutoScrolledKeyRef.current !== autoScrollKey
            ) {
              lastAutoScrolledKeyRef.current = autoScrollKey;
              ignoreScrollHideUntilRef.current = Date.now() + 750;
              scrollContainerRef.current.scrollTo({
                top: Math.max(0, computedFrac * paintedEntry.viewportHeight - 36),
                behavior: isEinkReader ? 'auto' : 'smooth',
              });
            }
          }
        } else {
          if (linkLanding && linkLanding.pageNumber !== safePage && !isStale()) {
            setActiveLinkLanding(null);
            activeLinkLandingRef.current = null;
          }
          if (safePage === initialPage && typeof targetYFraction === 'number') {
            if (!isStale()) {
              setHeadingMarkerFrac(targetYFraction);
              const autoScrollKey = `${book.id}_${safePage}_y_${targetYFraction.toFixed(3)}`;
              if (
                targetYFraction > 0.08 &&
                scrollContainerRef.current &&
                lastAutoScrolledKeyRef.current !== autoScrollKey
              ) {
                lastAutoScrolledKeyRef.current = autoScrollKey;
                ignoreScrollHideUntilRef.current = Date.now() + 750;
                scrollContainerRef.current.scrollTo({
                  top: Math.max(0, targetYFraction * paintedEntry.viewportHeight - 36),
                  behavior: isEinkReader ? 'auto' : 'smooth',
                });
              }
            }
          } else if (!isStale()) {
            setHeadingMarkerFrac(null);
          }
        }

        // Log fast initial preview timing immediately if in rapid-flip preview mode
        if (paintedEntry.isPreview) {
          logPageFlipTiming({
            pageNumber: safePage,
            cacheHit: wasCacheHit,
            rapidFlip: true,
            dpr: paintedEntry.dpr,
            reactCommitMs,
            pdfGetPageMs,
            canvasRenderMs,
            textLayerMs: 0,
            activeCacheCount: cache.size(),
          });
        }

        // Defer all non-visual work (crisp DPR upgrade if preview, text layer, links, embedded annots)
        // AND background prerendering behind a settle timer tied to AbortController + generation token
        const settleDelay =
          paintedEntry.hydrated && !isRapidFlip
            ? 16
            : eagerTextHydrationRef.current && !isRapidFlip
            ? 16
            : NON_VISUAL_SETTLE_DELAY_MS;
        settleTimer = window.setTimeout(() => {
          void (async () => {
            if (isStale()) return;
            let activeEntry = paintedEntry;
            let finalPdfGetPageMs = pdfGetPageMs;
            let finalCanvasRenderMs = canvasRenderMs;

            // If we painted a low-res preview during rapid flipping, upgrade to crisp DPR now
            if (activeEntry.isPreview) {
              const upgraded = await renderVisualPageOnly(safePage, targetWidth, {
                isBackground: false,
                preview: false,
              });
              if (!upgraded || isStale()) {
                if (upgraded) {
                  upgraded.entry.canvas.width = 0;
                  upgraded.entry.canvas.height = 0;
                }
                return;
              }
              activeEntry = upgraded.entry;
              finalPdfGetPageMs += upgraded.pdfGetPageMs;
              finalCanvasRenderMs += upgraded.canvasRenderMs;
              cache.set(renderKey, safePage, activeEntry, safePage);
              blitToVisibleCanvas(activeEntry);
            }

            if (isStale()) return;
            const textLayerMs = await hydrateSettledPageMetadata(safePage, activeEntry, renderKey);
            if (isStale()) return;

            logPageFlipTiming({
              pageNumber: safePage,
              cacheHit: wasCacheHit,
              rapidFlip: false,
              dpr: activeEntry.dpr,
              reactCommitMs,
              pdfGetPageMs: finalPdfGetPageMs,
              canvasRenderMs: finalCanvasRenderMs,
              textLayerMs,
              activeCacheCount: cache.size(),
            });

            // Only schedule adjacent page prerendering AFTER current page is painted & settled
            scheduleIdlePrerender(renderKey, safePage, targetWidth);
            triggerNativePdfPrerender({
              nativeSafUri: book.nativeSafUri,
              centerPage: safePage,
              radius: 2,
              targetWidthCss: activeEntry.viewportWidth,
              estAspectRatio: activeEntry.pdfHeight / Math.max(1, activeEntry.pdfWidth),
            });
          })();
        }, settleDelay);
      } catch (err) {
        if (!isStale() && (err as { name?: string })?.name !== 'RenderingCancelledException') {
          setLoadError('Could not render this page.');
        }
      }
    }

    void renderCurrentPageAndDeferNonVisual();

    return () => {
      abortController.abort();
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      if (bgTimer !== null) window.clearTimeout(bgTimer);
      activeRenderTaskRef.current?.cancel();
      activeRenderTaskRef.current = null;
      bgRenderTaskRef.current?.cancel();
      bgRenderTaskRef.current = null;
    };
  }, [
    pdfDoc,
    primaryDisplayPage,
    spreadPair.isSpreadActive,
    spreadPair.rightPage,
    zoom,
    containerWidth,
    book.id,
    autoCropMargins,
    columnSnap,
    initialPage,
    targetYFraction,
    isEinkReader,
    reflowMode,
    scrollMode,
    nativeAndroid,
    activeLinkLandingRef,
    canvasRef,
    ignoreScrollHideUntilRef,
    lastAutoScrolledKeyRef,
    lastScrollTopRef,
    pageFlipRequestedAtRef,
    pageTextItemsRef,
    pendingScrollRestoreRef,
    scrollContainerRef,
    setActiveLinkLanding,
    textLayerRef,
  ]);

  // In-Document Full-Book Search Scanner (uses persistent IndexedDB page text + bounded LRU cache)
  useEffect(() => {
    const query = docSearchQuery.trim();
    if (!showDocSearch || !pdfDoc || query.length < 2) {
      setDocSearchMatches([]);
      setDocSearchIdx(0);
      setDocSearchScanning(false);
      return;
    }

    let cancelled = false;
    setDocSearchScanning(true);

    const timer = window.setTimeout(() => {
      void (async () => {
        const collected: InDocPageMatch[] = [];
        const pageCount = pdfDoc.numPages;
        const { normalized, terms } = normalizeSearchQuery(query);

        const persistedByPage = new Map<number, string>();
        try {
          const persisted = await getIndexedPagesForBook(book.id);
          for (const entry of persisted) {
            persistedByPage.set(entry.pageNumber, entry.text);
          }
        } catch {
          // Graceful fallback to live PDF.js extraction
        }

        const pendingPersist: IndexedPageTextEntry[] = [];

        for (let p = 1; p <= pageCount; p++) {
          if (cancelled) return;
          let page: Awaited<ReturnType<PDFDocumentProxy['getPage']>> | null = null;
          try {
            const cachedText =
              persistedByPage.get(p) ?? sharedPageTextLruCache.get(book.id, p);
            if (
              cachedText !== undefined &&
              !matchesPageTextQuery(cachedText, normalized, terms)
            ) {
              continue;
            }

            page = await pdfDoc.getPage(p);
            const vp = page.getViewport({ scale: 1 });
            const tc = await page.getTextContent();
            if (cancelled) return;
            const spans: SearchableTextSpan[] = [];
            const indexSpans: IndexableSpan[] = [];
            for (const rawItem of tc.items) {
              if (!('str' in rawItem) || !rawItem.str) continue;
              const tx = rawItem.transform;
              const rawWidth =
                typeof rawItem.width === 'number' && Number.isFinite(rawItem.width)
                  ? rawItem.width
                  : 0;
              const canonicalBox = rawPdfTextItemToCanonicalBox(vp, {
                str: rawItem.str,
                transform: tx,
                width: rawWidth > 0 ? rawWidth : undefined,
                height: 'height' in rawItem ? rawItem.height : undefined,
              });
              const canonicalH = Math.max(4, canonicalBox.y2 - canonicalBox.y1);
              spans.push({
                str: rawItem.str,
                x: canonicalBox.x1,
                y: canonicalBox.y1 + canonicalH * 0.18,
                width: Math.max(1, canonicalBox.x2 - canonicalBox.x1),
                height: canonicalH / 1.15,
              });
              indexSpans.push({
                str: rawItem.str,
                x: canonicalBox.x1,
                y: canonicalBox.y1,
                width: Math.max(0, canonicalBox.x2 - canonicalBox.x1),
                height: canonicalH,
              });
            }

            if (cachedText === undefined) {
              const cleaned = buildCleanIndexedPageTextFromSpans(indexSpans, vp.width);
              const isReferencePage = detectReferenceOrIndexPage(cleaned);
              sharedPageTextLruCache.set(book.id, p, cleaned);
              pendingPersist.push({
                id: `${book.id}::${p}`,
                bookId: book.id,
                pageNumber: p,
                text: cleaned,
                updatedAt: Date.now(),
                indexVersion: CURRENT_INDEX_VERSION,
                ...(isReferencePage ? { isReferencePage: true } : {}),
              });
              if (pendingPersist.length >= 16) {
                const batch = pendingPersist.splice(0, pendingPersist.length);
                void savePageTextEntries(batch).catch(() => {});
              }
            }

            const pageMatches = findMatchesInPageTextItems(spans, query, p);
            if (pageMatches.length > 0) {
              collected.push(...pageMatches);
            }
          } catch {
            // Skip unreadable page safely
          } finally {
            page?.cleanup();
          }
        }
        if (pendingPersist.length > 0) {
          void savePageTextEntries(pendingPersist).catch(() => {});
        }
        if (cancelled) return;
        setDocSearchMatches(collected);
        setDocSearchScanning(false);
        if (collected.length > 0) {
          const cur = pageNumberRef.current;
          const firstOnOrAfter = collected.findIndex((m) => m.pageNumber >= cur);
          const nextIdx = firstOnOrAfter >= 0 ? firstOnOrAfter : 0;
          setDocSearchIdx(nextIdx);
          if (collected[nextIdx].pageNumber !== cur) {
            setPageNumber(collected[nextIdx].pageNumber);
          }
        } else {
          setDocSearchIdx(0);
        }
      })();
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [showDocSearch, docSearchQuery, pdfDoc, book.id, pageNumberRef, setPageNumber]);

  const activeDocSearchMatch = docSearchMatches[docSearchIdx] ?? null;
  const { primary: pageDocSearchMatches, secondary: secondaryDocSearchMatches } = useMemo(
    () =>
      showDocSearch
        ? partitionSpreadMatches(docSearchMatches, spreadPair)
        : { primary: [], secondary: [] },
    [showDocSearch, docSearchMatches, spreadPair]
  );
  const searchMatchesByPage = useMemo(() => {
    const map = new Map<number, InDocPageMatch[]>();
    if (!showDocSearch) return map;
    for (const m of docSearchMatches) {
      const arr = map.get(m.pageNumber);
      if (arr) arr.push(m);
      else map.set(m.pageNumber, [m]);
    }
    return map;
  }, [showDocSearch, docSearchMatches]);

  const handleStepDocSearchMatch = useCallback(
    (delta: 1 | -1) => {
      if (docSearchMatches.length === 0) return;
      const nextIdx =
        (docSearchIdx + delta + docSearchMatches.length) % docSearchMatches.length;
      setDocSearchIdx(nextIdx);
      const match = docSearchMatches[nextIdx];
      if (match && match.pageNumber !== pageNumberRef.current) {
        setPageNumber(match.pageNumber);
      }
    },
    [docSearchMatches, docSearchIdx, pageNumberRef, setPageNumber]
  );

  return {
    pdfDoc,
    totalPages,
    spreadPair,
    primaryDisplayPage,
    loadError,
    pageViewport,
    embeddedPageAnnots,
    pageLinks,
    headingMarkerFrac,
    setHeadingMarkerFrac,
    marginCrop,
    setMarginCrop,
    lastRenderCacheHit,
    cachedPagesList,
    showDocSearch,
    setShowDocSearch,
    docSearchQuery,
    setDocSearchQuery,
    docSearchMatches,
    docSearchIdx,
    docSearchScanning,
    docSearchInputRef,
    activeDocSearchMatch,
    pageDocSearchMatches,
    secondaryDocSearchMatches,
    searchMatchesByPage,
    handleStepDocSearchMatch,
    textItemsVersion,
    textHydratedPage,
    bitmapVersion,
  };
}
