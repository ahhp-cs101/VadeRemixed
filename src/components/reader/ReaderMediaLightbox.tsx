import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  BookOpen,
  Eye,
  Loader2,
  Minus,
  Plus,
  RotateCcw,
  X,
} from 'lucide-react';
import type { ReaderPaperMode } from '../../types/vade';
import type { ReflowMediaKind, ReflowPdfRect } from '../../lib/pdfReflowEngine';
import { renderPdfPageRegionDataUrl } from '../../lib/pdfReaderEngine';
import { useBackHandler } from '../../lib/backNavigation';
import { useDialogFocus } from '../../lib/focusManagement';
import { useScrollLock } from '../../lib/scrollLock';

export interface ActiveReflowLightboxMedia {
  mode: 'crop' | 'full-page';
  pageNumber: number;
  totalPages: number;
  kind: ReflowMediaKind | 'page';
  title: string;
  caption?: string;
  previewUrl?: string;
  pdfRect?: ReflowPdfRect;
}

interface ReaderMediaLightboxProps {
  media: ActiveReflowLightboxMedia;
  pdfDoc: PDFDocumentProxy;
  paperMode: ReaderPaperMode;
  cachedFullPageUrl?: string;
  onCacheFullPageUrl?: (pageNumber: number, dataUrl: string) => void;
  onClose: () => void;
  onOpenInPageView?: (pageNumber: number) => void;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 3;
const ZOOM_STEPS = [1, 1.5, 2, 2.5, 3];

export const ReaderMediaLightbox: React.FC<ReaderMediaLightboxProps> = ({
  media,
  pdfDoc,
  paperMode,
  cachedFullPageUrl,
  onCacheFullPageUrl,
  onClose,
  onOpenInPageView,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef<{ x: number; y: number; scrollLeft: number; scrollTop: number } | null>(null);
  const pinchStartRef = useRef<{ dist: number; zoom: number } | null>(null);
  const lastTapAtRef = useRef<number>(0);

  const [hiResUrl, setHiResUrl] = useState<string | null>(() =>
    media.mode === 'full-page' && cachedFullPageUrl ? cachedFullPageUrl : null
  );
  const [loadingHiRes, setLoadingHiRes] = useState<boolean>(
    !(media.mode === 'full-page' && cachedFullPageUrl)
  );
  const [renderError, setRenderError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [zoom, setZoom] = useState<number>(1);
  const [showOriginalColors, setShowOriginalColors] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [imgFailed, setImgFailed] = useState<boolean>(false);

  const isEinkLight = paperMode === 'eink';
  const isEinkDark = paperMode === 'eink-dark';
  const isEink = isEinkLight || isEinkDark;
  const isNight = paperMode === 'night';
  const hasPaperFilter = isNight || isEink;

  const clampZoom = useCallback((next: number) => {
    return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(next * 100) / 100));
  }, []);

  const stepZoom = useCallback(
    (direction: -1 | 1) => {
      setZoom((prev) => {
        if (direction > 0) {
          const nextStep = ZOOM_STEPS.find((s) => s > prev + 0.05);
          return nextStep ?? MAX_ZOOM;
        }
        const prevSteps = ZOOM_STEPS.filter((s) => s < prev - 0.05);
        return prevSteps.length > 0 ? prevSteps[prevSteps.length - 1] : MIN_ZOOM;
      });
    },
    []
  );

  // Load on-demand high-DPI crop or full original page render
  useEffect(() => {
    if (media.mode === 'full-page' && cachedFullPageUrl && retryNonce === 0) {
      setHiResUrl(cachedFullPageUrl);
      setLoadingHiRes(false);
      setRenderError(null);
      return;
    }

    let cancelled = false;
    setLoadingHiRes(true);
    setRenderError(null);

    void (async () => {
      try {
        const rendered = await renderPdfPageRegionDataUrl(pdfDoc, media.pageNumber, {
          pdfRect: media.mode === 'crop' ? media.pdfRect : undefined,
          desiredScale: media.mode === 'crop' ? 2.75 : 2.1,
        });
        if (cancelled) return;
        setHiResUrl(rendered.dataUrl);
        setImgFailed(false);
        if (media.mode === 'full-page' && onCacheFullPageUrl) {
          onCacheFullPageUrl(media.pageNumber, rendered.dataUrl);
        }
      } catch (err) {
        if (cancelled) return;
        setRenderError(
          err instanceof Error ? err.message : 'Unable to render high-resolution preview.'
        );
      } finally {
        if (!cancelled) {
          setLoadingHiRes(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    pdfDoc,
    media.mode,
    media.pageNumber,
    media.pdfRect,
    cachedFullPageUrl,
    onCacheFullPageUrl,
    retryNonce,
  ]);

  useScrollLock(true);
  useDialogFocus(true, { containerRef: dialogRef });

  // Android hardware back & Escape close the lightbox without exiting the PDF reader
  useBackHandler(
    () => {
      onClose();
      return true;
    },
    true,
    { dismissOnEscape: true }
  );

  // Keyboard shortcuts (+, -, 0)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        stepZoom(1);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        stepZoom(-1);
      } else if (e.key === '0') {
        e.preventDefault();
        setZoom(1);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [stepZoom]);

  const activeImageSrc = hiResUrl ?? media.previewUrl ?? null;

  const imageFilterClass = showOriginalColors
    ? ''
    : isEinkDark
    ? 'vade-pdf-eink-dark-paper'
    : isEinkLight
    ? 'vade-pdf-eink-paper'
    : isNight
    ? 'vade-pdf-night-paper'
    : '';

  const handleImageClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    const now = Date.now();
    if (now - lastTapAtRef.current <= 300) {
      lastTapAtRef.current = 0;
      setZoom((z) => (z > 1.15 ? 1 : 2));
    } else {
      lastTapAtRef.current = now;
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.25 : -0.25;
      setZoom((prev) => clampZoom(prev + delta));
    }
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (zoom <= 1.01 || !viewportRef.current) return;
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      scrollLeft: viewportRef.current.scrollLeft,
      scrollTop: viewportRef.current.scrollTop,
    };
    setIsDragging(true);
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragStartRef.current || !viewportRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    viewportRef.current.scrollLeft = dragStartRef.current.scrollLeft - dx;
    viewportRef.current.scrollTop = dragStartRef.current.scrollTop - dy;
  };

  const handleMouseUp = () => {
    dragStartRef.current = null;
    setIsDragging(false);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      pinchStartRef.current = { dist: Math.max(1, dist), zoom };
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchStartRef.current) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      const scaleRatio = dist / pinchStartRef.current.dist;
      setZoom(clampZoom(pinchStartRef.current.zoom * scaleRatio));
    }
  };

  const handleTouchEnd = () => {
    pinchStartRef.current = null;
  };

  const chromeBarClass = isEinkDark
    ? 'bg-black text-white border-white'
    : isEinkLight
    ? 'bg-white text-black border-black'
    : isNight
    ? 'bg-[#11161C]/95 text-[#E4EAF0] border-[#26303B] backdrop-blur-md'
    : 'bg-white/95 text-slate-900 border-slate-200 backdrop-blur-md';

  const backdropClass = isEinkDark
    ? 'bg-black'
    : isEinkLight
    ? 'bg-white'
    : isNight
    ? 'bg-[#090C10]/94'
    : 'bg-slate-950/75 backdrop-blur-xs';

  const subtleBtnClass = isEinkDark
    ? 'border border-white text-white hover:bg-white hover:text-black'
    : isEinkLight
    ? 'border border-black text-black hover:bg-black hover:text-white'
    : isNight
    ? 'border border-[#2B3540] text-slate-200 hover:bg-[#1D252F]'
    : 'border border-slate-200 text-slate-700 hover:bg-slate-100';

  const primaryBtnClass = isEinkDark
    ? 'bg-white text-black border border-white'
    : isEinkLight
    ? 'bg-black text-white border border-black'
    : isNight
    ? 'bg-[#4DA897] text-[#0B0E11] hover:bg-[#60baa9]'
    : 'bg-[#1E4D45] text-white hover:bg-[#183f38]';

  const subtitleLabel =
    media.mode === 'full-page'
      ? `Original PDF layout · Page ${media.pageNumber} of ${media.totalPages}`
      : media.kind === 'table'
      ? `Clinical table · Page ${media.pageNumber} of ${media.totalPages}`
      : `Embedded figure · Page ${media.pageNumber} of ${media.totalPages}`;

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={media.title}
      data-testid="reflow-media-lightbox"
      data-lightbox-mode={media.mode}
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
      className={`fixed inset-0 z-50 flex flex-col overscroll-none ${backdropClass} transition-opacity duration-150`}
    >
      {/* Top Bar */}
      <div
        className={`shrink-0 flex items-center justify-between gap-3 px-4 pt-[calc(0.625rem+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))] pb-2.5 rounded-b-2xl border-b ${chromeBarClass}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold truncate leading-snug">{media.title}</p>
          <p className="text-xs opacity-70 truncate font-mono-num">
            {subtitleLabel}
            {loadingHiRes && activeImageSrc ? ' · Sharpening…' : ''}
          </p>
        </div>

        <button
          type="button"
          data-testid="lightbox-close-btn"
          onClick={onClose}
          aria-label="Close visual preview"
          className={`min-h-[44px] min-w-[44px] px-2.5 rounded-xl flex items-center justify-center gap-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E4D45] ${subtleBtnClass}`}
        >
          <X className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">Close</span>
        </button>
      </div>

      {/* Scrollable & Zoomable Inspection Canvas */}
      <div
        ref={viewportRef}
        data-testid="lightbox-viewport"
        data-vade-scroll-container="true"
        onClick={(e) => {
          e.stopPropagation();
          if (e.target === e.currentTarget) onClose();
        }}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        className={`flex-1 min-h-0 overflow-auto overscroll-contain p-4 sm:p-6 flex items-center justify-center ${
          zoom > 1.01 ? (isDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-zoom-in'
        }`}
      >
        {activeImageSrc && !imgFailed ? (
          <div
            className="m-auto flex flex-col items-center"
            style={{
              width: zoom > 1 ? `${Math.round(zoom * 100)}%` : 'auto',
              maxWidth: zoom > 1 ? 'none' : '100%',
            }}
          >
            <div
              className={`rounded-xl overflow-hidden border ${
                isEinkDark
                  ? 'border-white bg-black'
                  : isEinkLight
                  ? 'border-black bg-white'
                  : isNight
                  ? 'border-[#2B3540] bg-[#161B22] shadow-2xl'
                  : 'border-slate-200 bg-white shadow-2xl'
              }`}
            >
              <img
                src={activeImageSrc}
                alt={media.caption || media.title}
                referrerPolicy="no-referrer"
                draggable={false}
                onClick={handleImageClick}
                onError={() => setImgFailed(true)}
                data-testid="lightbox-image"
                className={`block select-none transition-opacity duration-150 ${imageFilterClass}`}
                style={{
                  width: zoom > 1 ? '100%' : 'auto',
                  maxWidth: zoom > 1 ? 'none' : 'min(100%, 960px)',
                  maxHeight: zoom > 1 ? 'none' : 'calc(100dvh - 190px)',
                  height: 'auto',
                }}
              />
            </div>

            {media.caption && media.caption !== media.title && zoom <= 1.05 && (
              <p
                className={`mt-3 max-w-2xl text-center text-xs leading-relaxed ${
                  isEink ? 'opacity-85' : 'text-slate-200'
                }`}
              >
                {media.caption}
              </p>
            )}
          </div>
        ) : loadingHiRes ? (
          <div
            className={`flex flex-col items-center gap-3 rounded-2xl border px-6 py-8 ${chromeBarClass}`}
          >
            <Loader2 className="w-6 h-6 animate-spin" aria-hidden="true" />
            <p className="text-sm font-medium">
              {media.mode === 'full-page'
                ? `Rendering original page ${media.pageNumber}…`
                : 'Rendering high-resolution visual…'}
            </p>
          </div>
        ) : (
          <div
            className={`max-w-sm w-full rounded-2xl border p-6 text-center space-y-3 ${chromeBarClass}`}
            onClick={(e) => e.stopPropagation()}
          >
            <p className="text-sm font-semibold">Preview unavailable</p>
            <p className="text-xs opacity-75">
              {renderError || 'This visual could not be rendered in lightbox view.'}
            </p>
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setImgFailed(false);
                  setRetryNonce((n) => n + 1);
                }}
                className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${subtleBtnClass}`}
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                Retry
              </button>
              {onOpenInPageView && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenInPageView(media.pageNumber);
                  }}
                  className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${primaryBtnClass}`}
                >
                  <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                  Open in Page View
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Thumb-Zone Control Bar */}
      <div
        className={`shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 pt-2.5 pb-[calc(0.625rem+max(0px,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] rounded-t-2xl border-t ${chromeBarClass}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="lightbox-zoom-out"
            disabled={zoom <= MIN_ZOOM + 0.01}
            onClick={() => stepZoom(-1)}
            aria-label="Zoom out"
            className={`min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center transition-colors disabled:opacity-35 whitespace-nowrap shrink-0 ${subtleBtnClass}`}
          >
            <Minus className="w-4 h-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            data-testid="lightbox-zoom-reset"
            onClick={() => setZoom(1)}
            aria-label="Reset zoom to fit"
            className={`min-h-[44px] px-3 rounded-xl text-xs font-mono-num font-semibold whitespace-nowrap shrink-0 transition-colors ${subtleBtnClass}`}
          >
            {Math.round(zoom * 100)}%
          </button>

          <button
            type="button"
            data-testid="lightbox-zoom-in"
            disabled={zoom >= MAX_ZOOM - 0.01}
            onClick={() => stepZoom(1)}
            aria-label="Zoom in"
            className={`min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center transition-colors disabled:opacity-35 whitespace-nowrap shrink-0 ${subtleBtnClass}`}
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
          </button>

          {hasPaperFilter && (
            <button
              type="button"
              data-testid="lightbox-original-colors-toggle"
              aria-pressed={showOriginalColors}
              onClick={() => setShowOriginalColors((v) => !v)}
              className={`min-h-[44px] px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                showOriginalColors ? primaryBtnClass : subtleBtnClass
              }`}
            >
              <Eye className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Original Colors</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 ml-auto">
          <span className="hidden md:inline text-[11px] opacity-65 whitespace-nowrap">
            Double-tap to zoom · Drag to pan
          </span>
          {onOpenInPageView && (
            <button
              type="button"
              data-testid="lightbox-open-page-view"
              onClick={() => {
                onClose();
                onOpenInPageView(media.pageNumber);
              }}
              className={`min-h-[44px] px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${primaryBtnClass}`}
            >
              <BookOpen className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Open in Page View</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
