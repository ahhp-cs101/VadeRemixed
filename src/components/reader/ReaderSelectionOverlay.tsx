import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react';
import { createPortal } from 'react-dom';
import type { HighlightColor, PdfRect } from '../../types/vade';
import { getEinkHighlightStyle } from '../../lib/displayTheme';
import {
  computeCustomSelectionDraft,
  computeGrabOffsetY,
  computeSelectionPreviewGeometry,
  hitTestWordFast,
  type PageWordSpatialIndex,
  type SelectionPreviewGeometry,
} from '../../lib/pdfWordSelection';
import { HIGHLIGHT_STYLES } from './highlightPalette';
import type { PageViewportMetrics } from './ReaderAnnotationLayer';

const SVG_NS = 'http://www.w3.org/2000/svg';
const LOUPE_CSS_W = 120;
const LOUPE_CSS_H = 54;
const LOUPE_ZOOM = 1.65;

export interface ReaderSelectionOverlayHandle {
  /** Instant double-tap word selection at PDF user-space point. Returns true if a word was hit. */
  selectWordAtPdfPoint: (pdfX: number, pdfY: number, maxDistancePt?: number) => boolean;
  /**
   * 200ms long-press word selection in Read mode (touch).
   * Snaps the word under the finger, shows the 1.65x magnifier loupe, and lets the user either
   * lift immediately (keeping the single word selected with teardrop handles) or keep sliding
   * seamlessly across words at 60fps.
   */
  startLongPressWordSelection: (
    pointerId: number,
    clientX: number,
    clientY: number,
    pageRect: DOMRect
  ) => boolean;
  /**
   * Direct click-and-drag word selection for mouse/pen pointers (no loupe, 60fps imperative quads,
   * commits selection with teardrop handles on pointerup).
   */
  startMouseDragWordSelection: (
    pointerId: number,
    clientX: number,
    clientY: number,
    pageRect: DOMRect
  ) => boolean;
  /** Starts 1-finger swipe-to-highlight or swipe-to-underline in tool mode. Returns false if no word hit (caller falls back to box). */
  startSwipeSelection: (
    kind: 'highlight' | 'underline',
    pointerId: number,
    clientX: number,
    clientY: number,
    pageRect: DOMRect
  ) => boolean;
  updateSwipeSelection: (pointerId: number, clientX: number, clientY: number) => void;
  finishSwipeSelection: (pointerId: number) => boolean;
  getSelectionViewportBounds: () => DOMRect | null;
  clear: () => void;
  isActive: () => boolean;
  isDragging: () => boolean;
}

interface ReaderSelectionOverlayProps {
  pageViewport: PageViewportMetrics;
  pageContainerRef: React.RefObject<HTMLDivElement | null>;
  pdfCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  getSpatialIndex: () => PageWordSpatialIndex;
  highlightColor: HighlightColor;
  isEinkReader: boolean;
  isDarkEink?: boolean;
  nightPaper: boolean;
  onSelectionCommit: (
    draft: { text: string; rects: PdfRect[]; anchorRect?: DOMRect } | null
  ) => void;
  onSwipeAnnotationCommit: (
    kind: 'highlight' | 'underline',
    draft: { text: string; rects: PdfRect[] }
  ) => void;
  onDraggingChange: (dragging: boolean) => void;
}

interface ActiveSelectionData {
  spatial: PageWordSpatialIndex;
  anchorIndex: number;
  focusIndex: number;
  geometry: SelectionPreviewGeometry;
  kind: 'highlight' | 'underline';
}

interface ActiveSwipeData {
  kind: 'highlight' | 'underline';
  pointerId: number;
  spatial: PageWordSpatialIndex;
  cachedRect: DOMRect;
  fixedIndex: number;
  focusIndex: number;
  geometry: SelectionPreviewGeometry;
  latestClientX: number;
  latestClientY: number;
  rafId: number | null;
}

/**
 * Isolated 60fps imperative direct-DOM PDF text selection overlay + 1.65x Canvas Thumb Magnifier Loupe.
 *
 * Key architectural guarantees:
 * 1. ZERO React re-renders during pointermove (SVG rects, handle transforms, and canvas loupe
 *    all mutate imperatively inside requestAnimationFrame).
 * 2. Static `touch-action: none` on handles + `setPointerCapture` + initial vertical grab offset
 *    eliminate Android WebView scroll hijacking and downward line-jump drift.
 * 3. Supports both double-tap Read-mode teardrop handles and instant 1-swipe Highlight/Underline mode.
 */
export const ReaderSelectionOverlay = React.memo(
  forwardRef<ReaderSelectionOverlayHandle, ReaderSelectionOverlayProps>(
    (
      {
        pageViewport,
        pageContainerRef,
        pdfCanvasRef,
        getSpatialIndex,
        highlightColor,
        isEinkReader,
        isDarkEink = false,
        nightPaper,
        onSelectionCommit,
        onSwipeAnnotationCommit,
        onDraggingChange,
      },
      ref
    ) => {
      const quadsGroupRef = useRef<SVGGElement>(null);
      const handlesSvgRef = useRef<SVGSVGElement>(null);
      const startGroupRef = useRef<SVGGElement>(null);
      const endGroupRef = useRef<SVGGElement>(null);
      const startStemHaloRef = useRef<SVGLineElement>(null);
      const startStemRef = useRef<SVGLineElement>(null);
      const startTeardropRef = useRef<SVGPathElement>(null);
      const endStemHaloRef = useRef<SVGLineElement>(null);
      const endStemRef = useRef<SVGLineElement>(null);
      const endTeardropRef = useRef<SVGPathElement>(null);

      const loupeWrapRef = useRef<HTMLDivElement>(null);
      const loupeCanvasRef = useRef<HTMLCanvasElement>(null);

      // Pooled SVG <rect> nodes to eliminate GC churn on 120Hz drags
      const rectPoolRef = useRef<SVGRectElement[]>([]);

      // Mutable imperative state (never triggers React renders during drag)
      const selectionRef = useRef<ActiveSelectionData | null>(null);
      const swipeRef = useRef<ActiveSwipeData | null>(null);
      const isDraggingRef = useRef(false);
      const handleDragCleanupRef = useRef<(() => void) | null>(null);

      // Keep latest props in refs so rAF callbacks never close over stale values
      const viewportRef = useRef(pageViewport);
      viewportRef.current = pageViewport;
      const colorRef = useRef(highlightColor);
      colorRef.current = highlightColor;
      const themeRef = useRef({ isEinkReader, isDarkEink, nightPaper });
      themeRef.current = { isEinkReader, isDarkEink, nightPaper };
      const callbacksRef = useRef({
        onSelectionCommit,
        onSwipeAnnotationCommit,
        onDraggingChange,
      });
      callbacksRef.current = {
        onSelectionCommit,
        onSwipeAnnotationCommit,
        onDraggingChange,
      };

      const resolveStyleTokens = useCallback(() => {
        const col = colorRef.current;
        const { isEinkReader: eink, isDarkEink: darkEink, nightPaper: night } = themeRef.current;
        const styleInfo = HIGHLIGHT_STYLES[col] ?? HIGHLIGHT_STYLES.amber;
        const einkStyle = getEinkHighlightStyle(col, darkEink);
        const fill = eink
          ? einkStyle.fill
          : night
          ? styleInfo.nightFill
          : styleInfo.daylightFill;
        const stroke = eink
          ? darkEink
            ? '#FFFFFF'
            : '#000000'
          : night
          ? styleInfo.nightStroke
          : styleInfo.daylightStroke;
        const opacity = eink ? '0.45' : night ? '0.62' : '0.56';
        return { fill, stroke, opacity };
      }, []);

      const hideLoupe = useCallback(() => {
        const wrap = loupeWrapRef.current;
        if (wrap) {
          wrap.style.display = 'none';
          wrap.setAttribute('data-visible', 'false');
        }
      }, []);

      const computeViewportBoundsForRects = useCallback(
        (rects: PdfRect[]): DOMRect | undefined => {
          const containerEl = pageContainerRef.current;
          const vp = viewportRef.current;
          if (!containerEl || rects.length === 0) return undefined;
          const cRect = containerEl.getBoundingClientRect();
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const rc of rects) {
            const left = cRect.left + rc.x1 * vp.scale;
            const right = cRect.left + rc.x2 * vp.scale;
            const top = cRect.top + (vp.pdfHeight - rc.y2) * vp.scale;
            const bottom = cRect.top + (vp.pdfHeight - rc.y1) * vp.scale;
            if (left < minX) minX = left;
            if (right > maxX) maxX = right;
            if (top < minY) minY = top;
            if (bottom > maxY) maxY = bottom;
          }
          if (!Number.isFinite(minX) || !Number.isFinite(minY)) return undefined;
          const w = Math.max(1, maxX - minX);
          const h = Math.max(1, maxY - minY);
          if (typeof DOMRect !== 'undefined') {
            return new DOMRect(minX, minY, w, h);
          }
          return {
            x: minX,
            y: minY,
            width: w,
            height: h,
            top: minY,
            left: minX,
            right: maxX,
            bottom: maxY,
            toJSON: () => ({ x: minX, y: minY, width: w, height: h }),
          } as DOMRect;
        },
        [pageContainerRef]
      );

      const paintLoupe = useCallback(
        (anchorClientX: number, anchorClientY: number, focusPdfX: number, focusPdfY: number) => {
          const { isEinkReader: eink } = themeRef.current;
          const wrap = loupeWrapRef.current;
          const loupeCanvas = loupeCanvasRef.current;
          const srcCanvas = pdfCanvasRef.current;
          const vp = viewportRef.current;
          if (eink || !wrap || !loupeCanvas || !srcCanvas || srcCanvas.width === 0 || srcCanvas.height === 0) {
            hideLoupe();
            return;
          }

          const ctx = loupeCanvas.getContext('2d');
          if (!ctx) return;

          // Position loupe cleanly 76px above finger, clamped inside viewport edges (flip below if near top)
          const vw = typeof window !== 'undefined' ? window.innerWidth : 400;
          const lx = Math.max(12, Math.min(vw - LOUPE_CSS_W - 12, Math.round(anchorClientX - LOUPE_CSS_W / 2)));
          const preferredTop = Math.round(anchorClientY - LOUPE_CSS_H - 42);
          const ly = preferredTop >= 14 ? preferredTop : Math.round(anchorClientY + 34);

          wrap.style.display = 'block';
          wrap.style.transform = `translate3d(${lx}px, ${ly}px, 0)`;
          wrap.setAttribute('data-visible', 'true');

          const dprX = srcCanvas.width / Math.max(1, vp.width);
          const dprY = srcCanvas.height / Math.max(1, vp.height);

          const focusCssX = focusPdfX * vp.scale;
          const focusCssY = (vp.pdfHeight - focusPdfY) * vp.scale;
          const srcCenterX = focusCssX * dprX;
          const srcCenterY = focusCssY * dprY;

          const srcW = (LOUPE_CSS_W / LOUPE_ZOOM) * dprX;
          const srcH = (LOUPE_CSS_H / LOUPE_ZOOM) * dprY;
          const sx = srcCenterX - srcW / 2;
          const sy = srcCenterY - srcH / 2;

          ctx.save();
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, loupeCanvas.width, loupeCanvas.height);
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(
            srcCanvas,
            sx,
            sy,
            srcW,
            srcH,
            0,
            0,
            loupeCanvas.width,
            loupeCanvas.height
          );
          ctx.restore();
        },
        [hideLoupe, pdfCanvasRef]
      );

      const paintGeometry = useCallback(
        (
          geometry: SelectionPreviewGeometry | null,
          options: {
            kind: 'highlight' | 'underline';
            showHandles: boolean;
            activeHandle?: 'start' | 'end' | null;
          }
        ) => {
          const group = quadsGroupRef.current;
          const handlesSvg = handlesSvgRef.current;
          const vp = viewportRef.current;

          if (!group || !geometry || geometry.rects.length === 0) {
            const pool = rectPoolRef.current;
            for (let i = 0; i < pool.length; i++) {
              pool[i].style.display = 'none';
            }
            if (group) {
              group.setAttribute('data-active-count', '0');
            }
            if (handlesSvg) {
              handlesSvg.style.display = 'none';
            }
            return;
          }

          const { fill, stroke, opacity } = resolveStyleTokens();
          const pool = rectPoolRef.current;
          const count = geometry.rects.length;

          // Grow SVG rect pool only when selection spans more lines than previously seen
          while (pool.length < count) {
            const el = document.createElementNS(SVG_NS, 'rect');
            el.setAttribute('data-testid', 'pdf-custom-selection-rect');
            el.setAttribute('rx', '2');
            el.setAttribute('ry', '2');
            group.appendChild(el);
            pool.push(el);
          }

          for (let i = 0; i < count; i++) {
            const rc = geometry.rects[i];
            const el = pool[i];
            const left = rc.x1 * vp.scale;
            const top = (vp.pdfHeight - rc.y2) * vp.scale;
            const width = Math.max(4, (rc.x2 - rc.x1) * vp.scale);
            const height = Math.max(6, (rc.y2 - rc.y1) * vp.scale);

            el.style.display = '';
            if (options.kind === 'underline') {
              const barH = Math.max(2.2, Math.min(3.5, vp.scale * 2.1));
              el.setAttribute('x', left.toFixed(1));
              el.setAttribute('y', (top + height - barH * 0.7).toFixed(1));
              el.setAttribute('width', width.toFixed(1));
              el.setAttribute('height', barH.toFixed(1));
              el.setAttribute('fill', stroke);
              el.setAttribute('opacity', '0.92');
            } else {
              el.setAttribute('x', left.toFixed(1));
              el.setAttribute('y', top.toFixed(1));
              el.setAttribute('width', width.toFixed(1));
              el.setAttribute('height', height.toFixed(1));
              el.setAttribute('fill', fill);
              el.setAttribute('opacity', opacity);
            }
          }

          for (let i = count; i < pool.length; i++) {
            pool[i].style.display = 'none';
          }
          group.setAttribute('data-active-count', String(count));

          if (!handlesSvg) return;
          if (!options.showHandles) {
            handlesSvg.style.display = 'none';
            return;
          }

          handlesSvg.style.display = '';
          const sx = geometry.startHandle.x * vp.scale;
          const sTop = (vp.pdfHeight - geometry.startHandle.yTop) * vp.scale;
          const sBot = (vp.pdfHeight - geometry.startHandle.yBottom) * vp.scale;
          const sStemLen = Math.max(8, sBot - sTop);

          const ex = geometry.endHandle.x * vp.scale;
          const eTop = (vp.pdfHeight - geometry.endHandle.yTop) * vp.scale;
          const eBot = (vp.pdfHeight - geometry.endHandle.yBottom) * vp.scale;
          const eStemLen = Math.max(8, eBot - eTop);

          if (startGroupRef.current) {
            startGroupRef.current.setAttribute('transform', `translate(${sx.toFixed(1)}, ${sBot.toFixed(1)})`);
            startGroupRef.current.setAttribute(
              'data-active',
              options.activeHandle === 'start' ? 'true' : 'false'
            );
          }
          if (startStemHaloRef.current) {
            startStemHaloRef.current.setAttribute('y1', (-sStemLen).toFixed(1));
          }
          if (startStemRef.current) {
            startStemRef.current.setAttribute('y1', (-sStemLen).toFixed(1));
          }
          if (startTeardropRef.current) {
            startTeardropRef.current.setAttribute(
              'transform',
              options.activeHandle === 'start'
                ? 'translate(-5 10) scale(1.16) translate(5 -10)'
                : ''
            );
          }

          if (endGroupRef.current) {
            endGroupRef.current.setAttribute('transform', `translate(${ex.toFixed(1)}, ${eBot.toFixed(1)})`);
            endGroupRef.current.setAttribute(
              'data-active',
              options.activeHandle === 'end' ? 'true' : 'false'
            );
          }
          if (endStemHaloRef.current) {
            endStemHaloRef.current.setAttribute('y1', (-eStemLen).toFixed(1));
          }
          if (endStemRef.current) {
            endStemRef.current.setAttribute('y1', (-eStemLen).toFixed(1));
          }
          if (endTeardropRef.current) {
            endTeardropRef.current.setAttribute(
              'transform',
              options.activeHandle === 'end'
                ? 'translate(5 10) scale(1.16) translate(-5 -10)'
                : ''
            );
          }
        },
        [resolveStyleTokens]
      );

      // Re-sync SVG fill/coordinates when user picks a different swatch color or resizes/zooms
      useEffect(() => {
        if (selectionRef.current) {
          paintGeometry(selectionRef.current.geometry, {
            kind: selectionRef.current.kind,
            showHandles: true,
            activeHandle: null,
          });
        } else if (swipeRef.current) {
          paintGeometry(swipeRef.current.geometry, {
            kind: swipeRef.current.kind,
            showHandles: false,
          });
        }
      }, [highlightColor, isEinkReader, isDarkEink, nightPaper, pageViewport, paintGeometry]);

      const clearAll = useCallback(() => {
        handleDragCleanupRef.current?.();
        handleDragCleanupRef.current = null;
        if (swipeRef.current?.rafId != null) {
          window.cancelAnimationFrame(swipeRef.current.rafId);
        }
        swipeRef.current = null;
        selectionRef.current = null;
        const wasDragging = isDraggingRef.current;
        isDraggingRef.current = false;
        hideLoupe();
        paintGeometry(null, { kind: 'highlight', showHandles: false });
        if (wasDragging) {
          callbacksRef.current.onDraggingChange(false);
        }
      }, [hideLoupe, paintGeometry]);

      // Cleanup listeners & rAF on unmount
      useEffect(() => {
        return () => {
          handleDragCleanupRef.current?.();
          handleDragCleanupRef.current = null;
          if (swipeRef.current?.rafId != null) {
            window.cancelAnimationFrame(swipeRef.current.rafId);
          }
        };
      }, []);

      // 60fps imperative handle drag (pointer capture + cached rect + initial grabOffsetY + rAF)
      const handleTeardropPointerDown = useCallback(
        (handle: 'start' | 'end', e: React.PointerEvent<SVGGElement>) => {
          e.stopPropagation();
          e.preventDefault();
          const sel = selectionRef.current;
          const containerEl = pageContainerRef.current;
          const vp = viewportRef.current;
          if (!sel || !containerEl) return;

          handleDragCleanupRef.current?.();
          handleDragCleanupRef.current = null;

          const targetEl = e.currentTarget;
          const pointerId = e.pointerId;
          try {
            targetEl.setPointerCapture(pointerId);
          } catch {
            // Synthetic or test pointer id without active browser capture table
          }

          const cachedRect = containerEl.getBoundingClientRect();
          const spatial = sel.spatial;
          const fixedIndex = handle === 'start' ? sel.geometry.endIndex : sel.geometry.startIndex;
          let currentFocus = handle === 'start' ? sel.geometry.startIndex : sel.geometry.endIndex;
          let currentGeometry = sel.geometry;

          const activeAnchor =
            handle === 'start' ? currentGeometry.startHandle : currentGeometry.endHandle;
          const anchorMidPdfY = (activeAnchor.yTop + activeAnchor.yBottom) * 0.5;
          const anchorClientY =
            cachedRect.top + (vp.pdfHeight - anchorMidPdfY) * vp.scale;
          const grabOffsetY = computeGrabOffsetY(anchorClientY, e.clientY, 44);

          isDraggingRef.current = true;
          callbacksRef.current.onDraggingChange(true);

          paintGeometry(currentGeometry, {
            kind: 'highlight',
            showHandles: true,
            activeHandle: handle,
          });
          paintLoupe(e.clientX, e.clientY, activeAnchor.x, anchorMidPdfY);

          let latestClientX = e.clientX;
          let latestClientY = e.clientY;
          let rafId: number | null = null;

          const flushFrame = () => {
            rafId = null;
            const liveVp = viewportRef.current;
            const relX = Math.max(0, Math.min(cachedRect.width, latestClientX - cachedRect.left));
            const relY = Math.max(
              0,
              Math.min(cachedRect.height, latestClientY + grabOffsetY - cachedRect.top)
            );
            const pdfX = relX / liveVp.scale;
            const pdfY = liveVp.pdfHeight - relY / liveVp.scale;

            const hit = hitTestWordFast(spatial, pdfX, pdfY, { maxDistancePt: 220 });
            let liveActive: 'start' | 'end' = handle;

            if (hit && hit.index !== currentFocus) {
              const nextGeo = computeSelectionPreviewGeometry(spatial.words, fixedIndex, hit.index);
              if (nextGeo) {
                currentFocus = hit.index;
                currentGeometry = nextGeo;
                liveActive =
                  hit.index < fixedIndex ? 'start' : hit.index > fixedIndex ? 'end' : handle;
                selectionRef.current = {
                  spatial,
                  anchorIndex: fixedIndex,
                  focusIndex: currentFocus,
                  geometry: currentGeometry,
                  kind: 'highlight',
                };
                paintGeometry(currentGeometry, {
                  kind: 'highlight',
                  showHandles: true,
                  activeHandle: liveActive,
                });
              }
            } else {
              liveActive =
                currentFocus < fixedIndex ? 'start' : currentFocus > fixedIndex ? 'end' : handle;
            }

            const loupeAnchor =
              liveActive === 'start' ? currentGeometry.startHandle : currentGeometry.endHandle;
            const loupeMidPdfY = (loupeAnchor.yTop + loupeAnchor.yBottom) * 0.5;
            paintLoupe(latestClientX, latestClientY, loupeAnchor.x, loupeMidPdfY);
          };

          const onWindowMove = (ev: PointerEvent) => {
            if (ev.pointerId !== pointerId) return;
            ev.preventDefault();
            latestClientX = ev.clientX;
            latestClientY = ev.clientY;
            if (rafId === null) {
              rafId = window.requestAnimationFrame(flushFrame);
            }
          };

          const cleanupListeners = () => {
            if (rafId !== null) {
              window.cancelAnimationFrame(rafId);
              rafId = null;
            }
            window.removeEventListener('pointermove', onWindowMove);
            window.removeEventListener('pointerup', onWindowEnd);
            window.removeEventListener('pointercancel', onWindowEnd);
            try {
              if (targetEl.hasPointerCapture(pointerId)) {
                targetEl.releasePointerCapture(pointerId);
              }
            } catch {
              // ignore
            }
          };

          const onWindowEnd = (ev: PointerEvent) => {
            if (ev.pointerId !== pointerId) return;
            // Flush final position synchronously before committing so quick flicks land accurately
            latestClientX = ev.clientX;
            latestClientY = ev.clientY;
            if (rafId !== null) {
              window.cancelAnimationFrame(rafId);
              rafId = null;
            }
            flushFrame();

            cleanupListeners();
            handleDragCleanupRef.current = null;
            isDraggingRef.current = false;
            hideLoupe();

            paintGeometry(currentGeometry, {
              kind: 'highlight',
              showHandles: true,
              activeHandle: null,
            });

            const finalDraft = computeCustomSelectionDraft(spatial.words, fixedIndex, currentFocus);
            callbacksRef.current.onDraggingChange(false);
            if (finalDraft) {
              callbacksRef.current.onSelectionCommit({
                text: finalDraft.text,
                rects: finalDraft.rects,
                anchorRect: computeViewportBoundsForRects(finalDraft.rects),
              });
            }
          };

          window.addEventListener('pointermove', onWindowMove, { passive: false });
          window.addEventListener('pointerup', onWindowEnd);
          window.addEventListener('pointercancel', onWindowEnd);
          handleDragCleanupRef.current = cleanupListeners;
        },
        [hideLoupe, pageContainerRef, paintGeometry, paintLoupe]
      );

      useImperativeHandle(
        ref,
        () => ({
          selectWordAtPdfPoint(pdfX: number, pdfY: number, maxDistancePt = 18): boolean {
            const spatial = getSpatialIndex();
            if (spatial.words.length === 0) return false;
            const hit = hitTestWordFast(spatial, pdfX, pdfY, { maxDistancePt });
            if (!hit) return false;

            const geometry = computeSelectionPreviewGeometry(spatial.words, hit.index, hit.index);
            const draft = computeCustomSelectionDraft(spatial.words, hit.index, hit.index);
            if (!geometry || !draft) return false;

            handleDragCleanupRef.current?.();
            handleDragCleanupRef.current = null;
            swipeRef.current = null;
            isDraggingRef.current = false;
            hideLoupe();

            selectionRef.current = {
              spatial,
              anchorIndex: hit.index,
              focusIndex: hit.index,
              geometry,
              kind: 'highlight',
            };
            paintGeometry(geometry, {
              kind: 'highlight',
              showHandles: true,
              activeHandle: null,
            });
            callbacksRef.current.onSelectionCommit({
              text: draft.text,
              rects: draft.rects,
              anchorRect: computeViewportBoundsForRects(draft.rects),
            });
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
              try {
                navigator.vibrate(10);
              } catch {
                // Ignore haptic restriction
              }
            }
            return true;
          },

          startLongPressWordSelection(
            pointerId: number,
            clientX: number,
            clientY: number,
            pageRect: DOMRect
          ): boolean {
            const spatial = getSpatialIndex();
            if (spatial.words.length === 0) return false;
            const vp = viewportRef.current;
            const relX = Math.max(0, Math.min(pageRect.width, clientX - pageRect.left));
            const relY = Math.max(0, Math.min(pageRect.height, clientY - pageRect.top));
            const pdfX = relX / vp.scale;
            const pdfY = vp.pdfHeight - relY / vp.scale;

            const hit = hitTestWordFast(spatial, pdfX, pdfY, { maxDistancePt: 22 });
            if (!hit) return false;

            const initialGeometry = computeSelectionPreviewGeometry(
              spatial.words,
              hit.index,
              hit.index
            );
            const initialDraft = computeCustomSelectionDraft(spatial.words, hit.index, hit.index);
            if (!initialGeometry || !initialDraft) return false;

            handleDragCleanupRef.current?.();
            handleDragCleanupRef.current = null;
            if (swipeRef.current?.rafId != null) {
              window.cancelAnimationFrame(swipeRef.current.rafId);
            }
            swipeRef.current = null;

            const fixedIndex = hit.index;
            let currentFocus = hit.index;
            let currentGeometry = initialGeometry;

            selectionRef.current = {
              spatial,
              anchorIndex: fixedIndex,
              focusIndex: currentFocus,
              geometry: currentGeometry,
              kind: 'highlight',
            };

            isDraggingRef.current = true;
            callbacksRef.current.onDraggingChange(true);
            callbacksRef.current.onSelectionCommit({
              text: initialDraft.text,
              rects: initialDraft.rects,
              anchorRect: computeViewportBoundsForRects(initialDraft.rects),
            });

            paintGeometry(currentGeometry, {
              kind: 'highlight',
              showHandles: true,
              activeHandle: 'end',
            });
            const initMidY = (currentGeometry.endHandle.yTop + currentGeometry.endHandle.yBottom) * 0.5;
            paintLoupe(clientX, clientY, currentGeometry.endHandle.x, initMidY);

            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
              try {
                navigator.vibrate(12);
              } catch {
                // Ignore haptic restriction
              }
            }

            let latestClientX = clientX;
            let latestClientY = clientY;
            let rafId: number | null = null;

            const flushFrame = () => {
              rafId = null;
              const liveVp = viewportRef.current;
              const curRelX = Math.max(0, Math.min(pageRect.width, latestClientX - pageRect.left));
              const curRelY = Math.max(0, Math.min(pageRect.height, latestClientY - pageRect.top));
              const curPdfX = curRelX / liveVp.scale;
              const curPdfY = liveVp.pdfHeight - curRelY / liveVp.scale;

              const moveHit = hitTestWordFast(spatial, curPdfX, curPdfY, { maxDistancePt: 220 });
              let liveActive: 'start' | 'end' =
                currentFocus < fixedIndex ? 'start' : 'end';

              if (moveHit && moveHit.index !== currentFocus) {
                const nextGeo = computeSelectionPreviewGeometry(
                  spatial.words,
                  fixedIndex,
                  moveHit.index
                );
                if (nextGeo) {
                  currentFocus = moveHit.index;
                  currentGeometry = nextGeo;
                  liveActive = currentFocus < fixedIndex ? 'start' : 'end';
                  selectionRef.current = {
                    spatial,
                    anchorIndex: fixedIndex,
                    focusIndex: currentFocus,
                    geometry: currentGeometry,
                    kind: 'highlight',
                  };
                  paintGeometry(currentGeometry, {
                    kind: 'highlight',
                    showHandles: true,
                    activeHandle: liveActive,
                  });
                }
              }

              const loupeAnchor =
                liveActive === 'start' ? currentGeometry.startHandle : currentGeometry.endHandle;
              const loupeMidPdfY = (loupeAnchor.yTop + loupeAnchor.yBottom) * 0.5;
              paintLoupe(latestClientX, latestClientY, loupeAnchor.x, loupeMidPdfY);
            };

            const onWindowMove = (ev: PointerEvent) => {
              if (ev.pointerId !== pointerId) return;
              ev.preventDefault();
              latestClientX = ev.clientX;
              latestClientY = ev.clientY;
              if (rafId === null) {
                rafId = window.requestAnimationFrame(flushFrame);
              }
            };

            const cleanupListeners = () => {
              if (rafId !== null) {
                window.cancelAnimationFrame(rafId);
                rafId = null;
              }
              window.removeEventListener('pointermove', onWindowMove);
              window.removeEventListener('pointerup', onWindowEnd);
              window.removeEventListener('pointercancel', onWindowEnd);
            };

            const onWindowEnd = (ev: PointerEvent) => {
              if (ev.pointerId !== pointerId) return;
              latestClientX = ev.clientX;
              latestClientY = ev.clientY;
              if (rafId !== null) {
                window.cancelAnimationFrame(rafId);
                rafId = null;
              }
              flushFrame();

              cleanupListeners();
              handleDragCleanupRef.current = null;
              isDraggingRef.current = false;
              hideLoupe();

              paintGeometry(currentGeometry, {
                kind: 'highlight',
                showHandles: true,
                activeHandle: null,
              });

              const finalDraft = computeCustomSelectionDraft(
                spatial.words,
                fixedIndex,
                currentFocus
              );
              callbacksRef.current.onDraggingChange(false);
              if (finalDraft) {
                callbacksRef.current.onSelectionCommit({
                  text: finalDraft.text,
                  rects: finalDraft.rects,
                  anchorRect: computeViewportBoundsForRects(finalDraft.rects),
                });
              }
            };

            window.addEventListener('pointermove', onWindowMove, { passive: false });
            window.addEventListener('pointerup', onWindowEnd);
            window.addEventListener('pointercancel', onWindowEnd);
            handleDragCleanupRef.current = cleanupListeners;
            return true;
          },

          startMouseDragWordSelection(
            pointerId: number,
            clientX: number,
            clientY: number,
            pageRect: DOMRect
          ): boolean {
            const spatial = getSpatialIndex();
            if (spatial.words.length === 0) return false;
            const vp = viewportRef.current;
            const relX = Math.max(0, Math.min(pageRect.width, clientX - pageRect.left));
            const relY = Math.max(0, Math.min(pageRect.height, clientY - pageRect.top));
            const pdfX = relX / vp.scale;
            const pdfY = vp.pdfHeight - relY / vp.scale;

            const hit = hitTestWordFast(spatial, pdfX, pdfY, { maxDistancePt: 20 });
            if (!hit) return false;

            const initialGeometry = computeSelectionPreviewGeometry(
              spatial.words,
              hit.index,
              hit.index
            );
            const initialDraft = computeCustomSelectionDraft(spatial.words, hit.index, hit.index);
            if (!initialGeometry || !initialDraft) return false;

            handleDragCleanupRef.current?.();
            handleDragCleanupRef.current = null;
            if (swipeRef.current?.rafId != null) {
              window.cancelAnimationFrame(swipeRef.current.rafId);
            }
            swipeRef.current = null;

            const fixedIndex = hit.index;
            let currentFocus = hit.index;
            let currentGeometry = initialGeometry;

            selectionRef.current = {
              spatial,
              anchorIndex: fixedIndex,
              focusIndex: currentFocus,
              geometry: currentGeometry,
              kind: 'highlight',
            };

            isDraggingRef.current = true;
            callbacksRef.current.onDraggingChange(true);
            hideLoupe();

            paintGeometry(currentGeometry, {
              kind: 'highlight',
              showHandles: false,
              activeHandle: null,
            });

            let latestClientX = clientX;
            let latestClientY = clientY;
            let rafId: number | null = null;

            const flushFrame = () => {
              rafId = null;
              const liveVp = viewportRef.current;
              const liveRect = pageContainerRef.current?.getBoundingClientRect() ?? pageRect;
              const curRelX = Math.max(0, Math.min(liveRect.width, latestClientX - liveRect.left));
              const curRelY = Math.max(0, Math.min(liveRect.height, latestClientY - liveRect.top));
              const curPdfX = curRelX / liveVp.scale;
              const curPdfY = liveVp.pdfHeight - curRelY / liveVp.scale;

              const moveHit = hitTestWordFast(spatial, curPdfX, curPdfY, { maxDistancePt: 220 });
              if (moveHit && moveHit.index !== currentFocus) {
                const nextGeo = computeSelectionPreviewGeometry(
                  spatial.words,
                  fixedIndex,
                  moveHit.index
                );
                if (nextGeo) {
                  currentFocus = moveHit.index;
                  currentGeometry = nextGeo;
                  selectionRef.current = {
                    spatial,
                    anchorIndex: fixedIndex,
                    focusIndex: currentFocus,
                    geometry: currentGeometry,
                    kind: 'highlight',
                  };
                  paintGeometry(currentGeometry, {
                    kind: 'highlight',
                    showHandles: false,
                    activeHandle: null,
                  });
                }
              }
            };

            const onWindowMove = (ev: PointerEvent) => {
              if (ev.pointerId !== pointerId) return;
              ev.preventDefault();
              latestClientX = ev.clientX;
              latestClientY = ev.clientY;
              if (rafId === null) {
                rafId = window.requestAnimationFrame(flushFrame);
              }
            };

            const cleanupListeners = () => {
              if (rafId !== null) {
                window.cancelAnimationFrame(rafId);
                rafId = null;
              }
              window.removeEventListener('pointermove', onWindowMove);
              window.removeEventListener('pointerup', onWindowEnd);
              window.removeEventListener('pointercancel', onWindowEnd);
            };

            const onWindowEnd = (ev: PointerEvent) => {
              if (ev.pointerId !== pointerId) return;
              latestClientX = ev.clientX;
              latestClientY = ev.clientY;
              if (rafId !== null) {
                window.cancelAnimationFrame(rafId);
                rafId = null;
              }
              flushFrame();

              cleanupListeners();
              handleDragCleanupRef.current = null;
              isDraggingRef.current = false;
              hideLoupe();

              paintGeometry(currentGeometry, {
                kind: 'highlight',
                showHandles: true,
                activeHandle: null,
              });

              const finalDraft = computeCustomSelectionDraft(
                spatial.words,
                fixedIndex,
                currentFocus
              );
              callbacksRef.current.onDraggingChange(false);
              if (finalDraft) {
                callbacksRef.current.onSelectionCommit({
                  text: finalDraft.text,
                  rects: finalDraft.rects,
                  anchorRect: computeViewportBoundsForRects(finalDraft.rects),
                });
              }
            };

            window.addEventListener('pointermove', onWindowMove, { passive: false });
            window.addEventListener('pointerup', onWindowEnd);
            window.addEventListener('pointercancel', onWindowEnd);
            handleDragCleanupRef.current = cleanupListeners;
            return true;
          },

          startSwipeSelection(
            kind: 'highlight' | 'underline',
            pointerId: number,
            clientX: number,
            clientY: number,
            pageRect: DOMRect
          ): boolean {
            const spatial = getSpatialIndex();
            if (spatial.words.length === 0) return false;
            const vp = viewportRef.current;
            const relX = Math.max(0, Math.min(pageRect.width, clientX - pageRect.left));
            const relY = Math.max(0, Math.min(pageRect.height, clientY - pageRect.top));
            const pdfX = relX / vp.scale;
            const pdfY = vp.pdfHeight - relY / vp.scale;

            const hit = hitTestWordFast(spatial, pdfX, pdfY, { maxDistancePt: 26 });
            if (!hit) return false;

            const geometry = computeSelectionPreviewGeometry(spatial.words, hit.index, hit.index);
            if (!geometry) return false;

            selectionRef.current = null;
            swipeRef.current = {
              kind,
              pointerId,
              spatial,
              cachedRect: pageRect,
              fixedIndex: hit.index,
              focusIndex: hit.index,
              geometry,
              latestClientX: clientX,
              latestClientY: clientY,
              rafId: null,
            };
            isDraggingRef.current = true;
            callbacksRef.current.onDraggingChange(true);

            paintGeometry(geometry, { kind, showHandles: false });
            const midY = (geometry.endHandle.yTop + geometry.endHandle.yBottom) * 0.5;
            paintLoupe(clientX, clientY, geometry.endHandle.x, midY);
            return true;
          },

          updateSwipeSelection(pointerId: number, clientX: number, clientY: number): void {
            const swipe = swipeRef.current;
            if (!swipe || swipe.pointerId !== pointerId) return;
            swipe.latestClientX = clientX;
            swipe.latestClientY = clientY;
            if (swipe.rafId !== null) return;

            swipe.rafId = window.requestAnimationFrame(() => {
              const cur = swipeRef.current;
              if (!cur) return;
              cur.rafId = null;
              const vp = viewportRef.current;
              const relX = Math.max(
                0,
                Math.min(cur.cachedRect.width, cur.latestClientX - cur.cachedRect.left)
              );
              const relY = Math.max(
                0,
                Math.min(cur.cachedRect.height, cur.latestClientY - cur.cachedRect.top)
              );
              const pdfX = relX / vp.scale;
              const pdfY = vp.pdfHeight - relY / vp.scale;

              const hit = hitTestWordFast(cur.spatial, pdfX, pdfY, { maxDistancePt: 200 });
              if (hit && hit.index !== cur.focusIndex) {
                const nextGeo = computeSelectionPreviewGeometry(
                  cur.spatial.words,
                  cur.fixedIndex,
                  hit.index
                );
                if (nextGeo) {
                  cur.focusIndex = hit.index;
                  cur.geometry = nextGeo;
                  paintGeometry(nextGeo, { kind: cur.kind, showHandles: false });
                }
              }

              const focusAnchor =
                cur.focusIndex < cur.fixedIndex
                  ? cur.geometry.startHandle
                  : cur.geometry.endHandle;
              const midY = (focusAnchor.yTop + focusAnchor.yBottom) * 0.5;
              paintLoupe(cur.latestClientX, cur.latestClientY, focusAnchor.x, midY);
            });
          },

          finishSwipeSelection(pointerId: number): boolean {
            const swipe = swipeRef.current;
            if (!swipe || swipe.pointerId !== pointerId) return false;

            if (swipe.rafId !== null) {
              window.cancelAnimationFrame(swipe.rafId);
              swipe.rafId = null;
            }
            // Final hit-test at release coordinates so brisk swipes include the last word
            const vp = viewportRef.current;
            const relX = Math.max(
              0,
              Math.min(swipe.cachedRect.width, swipe.latestClientX - swipe.cachedRect.left)
            );
            const relY = Math.max(
              0,
              Math.min(swipe.cachedRect.height, swipe.latestClientY - swipe.cachedRect.top)
            );
            const finalHit = hitTestWordFast(
              swipe.spatial,
              relX / vp.scale,
              vp.pdfHeight - relY / vp.scale,
              { maxDistancePt: 180 }
            );
            const finalFocus = finalHit ? finalHit.index : swipe.focusIndex;
            const draft = computeCustomSelectionDraft(
              swipe.spatial.words,
              swipe.fixedIndex,
              finalFocus
            );

            const committedKind = swipe.kind;
            swipeRef.current = null;
            isDraggingRef.current = false;
            hideLoupe();
            paintGeometry(null, { kind: 'highlight', showHandles: false });
            callbacksRef.current.onDraggingChange(false);

            if (draft) {
              callbacksRef.current.onSwipeAnnotationCommit(committedKind, {
                text: draft.text,
                rects: draft.rects,
              });
            }
            return true;
          },

          getSelectionViewportBounds(): DOMRect | null {
            const sel = selectionRef.current;
            if (!sel) return null;
            return computeViewportBoundsForRects(sel.geometry.rects) ?? null;
          },
          clear: clearAll,
          isActive: () => selectionRef.current !== null || swipeRef.current !== null,
          isDragging: () => isDraggingRef.current,
        }),
        [clearAll, computeViewportBoundsForRects, getSpatialIndex, hideLoupe, pageContainerRef, paintGeometry, paintLoupe]
      );

      const handleAccent = isDarkEink
        ? '#FFFFFF'
        : isEinkReader
        ? '#000000'
        : nightPaper
        ? '#5EEAD4'
        : '#1E4D45';
      const handleHalo = isDarkEink ? '#000000' : '#FFFFFF';
      const knobRadius = 8.5;

      return (
        <>
          {/* Pooled Direct-DOM Selection Highlight / Underline Preview Layer */}
          <svg
            data-testid="pdf-custom-selection-overlay"
            width={pageViewport.width}
            height={pageViewport.height}
            viewBox={`0 0 ${pageViewport.width} ${pageViewport.height}`}
            className="absolute inset-0 z-[19] pointer-events-none select-none"
            style={{
              mixBlendMode: nightPaper || isDarkEink ? 'screen' : 'multiply',
            }}
          >
            <g ref={quadsGroupRef} data-active-count="0" />
          </svg>

          {/* Imperative 60fps Teardrop Drag Handles (static touch-action: none + 48x48px hit targets) */}
          <svg
            ref={handlesSvgRef}
            data-testid="pdf-custom-selection-handles"
            width={pageViewport.width}
            height={pageViewport.height}
            viewBox={`0 0 ${pageViewport.width} ${pageViewport.height}`}
            overflow="visible"
            style={{ display: 'none' }}
            className="absolute inset-0 z-[26] pointer-events-none select-none"
          >
            {/* Start Handle (anchored at local origin 0,0 -> translated to sx, sBot) */}
            <g
              ref={startGroupRef}
              data-testid="pdf-selection-handle-start"
              data-selection-handle="start"
              data-active="false"
              role="slider"
              aria-label="Selection start handle"
              className="pointer-events-auto touch-none cursor-grab active:cursor-grabbing"
              onPointerDown={(e) => handleTeardropPointerDown('start', e)}
              onClick={(e) => e.stopPropagation()}
            >
              <line
                ref={startStemHaloRef}
                x1={0}
                y1={-14}
                x2={0}
                y2={2}
                stroke={handleHalo}
                strokeWidth={4.2}
                strokeLinecap="round"
              />
              <line
                ref={startStemRef}
                x1={0}
                y1={-14}
                x2={0}
                y2={2}
                stroke={handleAccent}
                strokeWidth={2.4}
                strokeLinecap="round"
              />
              <path
                ref={startTeardropRef}
                d={`M 0 0 L 0 9.5 A ${knobRadius} ${knobRadius} 0 1 1 ${(-knobRadius * 1.1).toFixed(2)} ${(9.5 - knobRadius * 0.45).toFixed(2)} Z`}
                fill={handleAccent}
                stroke={handleHalo}
                strokeWidth={2}
                strokeLinejoin="round"
              />
              {/* 48x48px invisible thumb touch target */}
              <circle cx={-5} cy={10} r={24} fill="transparent" />
            </g>

            {/* End Handle (anchored at local origin 0,0 -> translated to ex, eBot) */}
            <g
              ref={endGroupRef}
              data-testid="pdf-selection-handle-end"
              data-selection-handle="end"
              data-active="false"
              role="slider"
              aria-label="Selection end handle"
              className="pointer-events-auto touch-none cursor-grab active:cursor-grabbing"
              onPointerDown={(e) => handleTeardropPointerDown('end', e)}
              onClick={(e) => e.stopPropagation()}
            >
              <line
                ref={endStemHaloRef}
                x1={0}
                y1={-14}
                x2={0}
                y2={2}
                stroke={handleHalo}
                strokeWidth={4.2}
                strokeLinecap="round"
              />
              <line
                ref={endStemRef}
                x1={0}
                y1={-14}
                x2={0}
                y2={2}
                stroke={handleAccent}
                strokeWidth={2.4}
                strokeLinecap="round"
              />
              <path
                ref={endTeardropRef}
                d={`M 0 0 L 0 9.5 A ${knobRadius} ${knobRadius} 0 1 0 ${(knobRadius * 1.1).toFixed(2)} ${(9.5 - knobRadius * 0.45).toFixed(2)} Z`}
                fill={handleAccent}
                stroke={handleHalo}
                strokeWidth={2}
                strokeLinejoin="round"
              />
              {/* 48x48px invisible thumb touch target */}
              <circle cx={5} cy={10} r={24} fill="transparent" />
            </g>
          </svg>

          {/* 1.65x Live Canvas Thumb Magnifier Loupe (portaled to body so never clipped by scroll/stacking contexts) */}
          {typeof document !== 'undefined' &&
            createPortal(
              <div
                ref={loupeWrapRef}
                data-testid="pdf-selection-loupe"
                data-visible="false"
                aria-hidden="true"
                style={{ display: 'none', willChange: 'transform' }}
                className={`fixed top-0 left-0 z-[70] pointer-events-none select-none overflow-hidden rounded-xl border-[1.5px] shadow-xl ${
                  nightPaper
                    ? 'bg-[#1C1F22] border-[#4DA897]/80'
                    : 'bg-white border-[#1E4D45]/75'
                }`}
              >
                <canvas
                  ref={loupeCanvasRef}
                  width={LOUPE_CSS_W * 2}
                  height={LOUPE_CSS_H * 2}
                  className={`block w-[120px] h-[54px] ${
                    nightPaper ? 'vade-pdf-night-paper' : ''
                  }`}
                />
                <div
                  className={`pointer-events-none absolute inset-y-1.5 left-1/2 -translate-x-1/2 w-[2px] rounded-full ${
                    nightPaper ? 'bg-[#5EEAD4]' : 'bg-[#1E4D45]'
                  }`}
                />
              </div>,
              document.body
            )}
        </>
      );
    }
  )
);

ReaderSelectionOverlay.displayName = 'ReaderSelectionOverlay';
