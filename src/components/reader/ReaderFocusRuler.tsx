import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  GripHorizontal,
  Lock,
  SlidersHorizontal,
  SunMedium,
  Unlock,
  X,
} from 'lucide-react';
import type { ReaderPaperMode } from '../../types/vade';
import type { ReaderHandedness } from '../../lib/ergonomicsPreferences';
import {
  computeRulerBounds,
  computeRulerWindowHeightPx,
  cycleRulerDimLevel,
  getRulerThemePalette,
  nudgeRulerCenterRatio,
  RULER_DIM_LABELS,
  type ReadingRulerConfig,
  type ReflowTypographyMetrics,
  type RulerHandleSide,
  type RulerLineCount,
} from '../../lib/readingRuler';

interface ReaderFocusRulerProps {
  config: ReadingRulerConfig;
  paperMode: ReaderPaperMode;
  readerHandedness: ReaderHandedness;
  reflowMode: boolean;
  zoom: number;
  reflowMetrics?: ReflowTypographyMetrics;
  topInset: number;
  bottomInset: number;
  onChangeConfig: (updater: (prev: ReadingRulerConfig) => ReadingRulerConfig) => void;
}

const DRAG_TAP_SLOP_PX = 5;

/**
 * Viewport-anchored Reading Ruler / Focus Mask working seamlessly across
 * Continuous Scroll PDF, Horizontal Page Flip PDF, and Text Reflow modes.
 *
 * Both dimming curtains and the clear focus band are strictly `pointer-events-none`
 * with zero UI widgets inside the reading window so active text is never covered.
 * The tucked drag clip and expandable quick controls ride cleanly outside the
 * active lines inside the dimmed curtain (below by default, flipping above near
 * the bottom dock).
 */
export const ReaderFocusRuler: React.FC<ReaderFocusRulerProps> = ({
  config,
  paperMode,
  readerHandedness,
  reflowMode,
  zoom,
  reflowMetrics,
  topInset,
  bottomInset,
  onChangeConfig,
}) => {
  const overlayRef = useRef<HTMLDivElement>(null);
  const topCurtainRef = useRef<HTMLDivElement>(null);
  const bottomCurtainRef = useRef<HTMLDivElement>(null);
  const bandRef = useRef<HTMLDivElement>(null);
  const handleRailRef = useRef<HTMLDivElement>(null);

  const [viewportHeight, setViewportHeight] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerHeight : 800
  );
  const [controlsExpanded, setControlsExpanded] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const dragLockedSideRef = useRef<RulerHandleSide | null>(null);

  const viewportHeightRef = useRef(viewportHeight);
  viewportHeightRef.current = viewportHeight;

  useEffect(() => {
    const node = overlayRef.current;
    if (!node) return;
    const measure = () => {
      const h = node.clientHeight;
      if (h > 0) setViewportHeight(h);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  }, [config.enabled]);

  // Collapse inline controls whenever ruler turns off
  useEffect(() => {
    if (!config.enabled) {
      setControlsExpanded(false);
    }
  }, [config.enabled]);

  // Close expanded micro-controls when clicking anywhere outside the rail
  useEffect(() => {
    if (!controlsExpanded) return;
    const onPointerDownOutside = (e: PointerEvent) => {
      const rail = handleRailRef.current;
      if (rail && e.target instanceof Node && !rail.contains(e.target)) {
        setControlsExpanded(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDownOutside, { capture: true });
    return () =>
      window.removeEventListener('pointerdown', onPointerDownOutside, { capture: true });
  }, [controlsExpanded]);

  const windowHeightPx = useMemo(
    () =>
      computeRulerWindowHeightPx({
        lines: config.lines,
        reflowMode,
        zoom,
        reflowMetrics,
      }),
    [config.lines, reflowMode, zoom, reflowMetrics]
  );

  const bounds = useMemo(
    () =>
      computeRulerBounds({
        viewportHeight,
        centerYRatio: config.centerYRatio,
        windowHeight: windowHeightPx,
        topInset,
        bottomInset,
      }),
    [viewportHeight, config.centerYRatio, windowHeightPx, topInset, bottomInset]
  );

  const palette = useMemo(
    () => getRulerThemePalette(paperMode, config.dimLevel),
    [paperMode, config.dimLevel]
  );

  const applyDirectTransforms = useCallback(
    (nextWindowTop: number, nextWindowHeight: number, nextViewportHeight: number) => {
      const nextBottom = nextWindowTop + nextWindowHeight;
      if (topCurtainRef.current) {
        topCurtainRef.current.style.transform = `translate3d(0, ${
          nextWindowTop - nextViewportHeight
        }px, 0)`;
      }
      if (bottomCurtainRef.current) {
        bottomCurtainRef.current.style.transform = `translate3d(0, ${nextBottom}px, 0)`;
      }
      if (bandRef.current) {
        bandRef.current.style.transform = `translate3d(0, ${nextWindowTop}px, 0)`;
      }
    },
    []
  );

  // Smooth 60fps imperative drag via pointer capture + rAF (commits final ratio on release)
  const handleGripPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      e.stopPropagation();

      if (config.locked) {
        setControlsExpanded((open) => !open);
        return;
      }

      e.preventDefault();
      const target = e.currentTarget;
      const pointerId = e.pointerId;
      dragLockedSideRef.current = bounds.handleSide;
      try {
        target.setPointerCapture(pointerId);
      } catch {
        // Synthetic pointer in test environments
      }

      const startClientY = e.clientY;
      const startCenterY = bounds.centerY;
      const curHeight = viewportHeightRef.current;
      const curWindowHeight = bounds.windowHeight;
      let latestClientY = startClientY;
      let moved = false;
      let rafId: number | null = null;
      let latestRatio = bounds.clampedRatio;

      const flushFrame = () => {
        rafId = null;
        const deltaY = latestClientY - startClientY;
        const candidateRatio = (startCenterY + deltaY) / Math.max(1, curHeight);
        const nextBounds = computeRulerBounds({
          viewportHeight: curHeight,
          centerYRatio: candidateRatio,
          windowHeight: curWindowHeight,
          topInset,
          bottomInset,
        });
        latestRatio = nextBounds.clampedRatio;
        applyDirectTransforms(nextBounds.windowTop, nextBounds.windowHeight, curHeight);
      };

      const onPointerMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        ev.preventDefault();
        latestClientY = ev.clientY;
        if (!moved && Math.abs(ev.clientY - startClientY) > DRAG_TAP_SLOP_PX) {
          moved = true;
          setIsDragging(true);
          setControlsExpanded(false);
        }
        if (moved && rafId === null) {
          rafId = window.requestAnimationFrame(flushFrame);
        }
      };

      const finishDrag = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', finishDrag);
        window.removeEventListener('pointercancel', finishDrag);
        try {
          if (target.hasPointerCapture(pointerId)) {
            target.releasePointerCapture(pointerId);
          }
        } catch {
          // ignore
        }

        dragLockedSideRef.current = null;
        if (moved) {
          latestClientY = ev.clientY;
          flushFrame();
          setIsDragging(false);
          onChangeConfig((prev) => ({ ...prev, centerYRatio: latestRatio }));
        } else {
          // Crisp single tap on tucked clip toggles quick controls in the dimmed zone
          setControlsExpanded((open) => !open);
        }
      };

      window.addEventListener('pointermove', onPointerMove, { passive: false });
      window.addEventListener('pointerup', finishDrag);
      window.addEventListener('pointercancel', finishDrag);
    },
    [
      applyDirectTransforms,
      bottomInset,
      bounds.centerY,
      bounds.clampedRatio,
      bounds.handleSide,
      bounds.windowHeight,
      config.locked,
      onChangeConfig,
      topInset,
    ]
  );

  const handleGripKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (controlsExpanded) {
          setControlsExpanded(false);
        } else {
          onChangeConfig((prev) => ({ ...prev, enabled: false }));
        }
        return;
      }
      if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        onChangeConfig((prev) => ({ ...prev, locked: !prev.locked }));
        return;
      }
      if (config.locked) return;
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const step = e.shiftKey ? 8 : Math.max(18, Math.round(bounds.windowHeight / config.lines));
        const deltaPx = e.key === 'ArrowUp' ? -step : step;
        const nextRatio = nudgeRulerCenterRatio({
          currentRatio: config.centerYRatio,
          viewportHeight,
          deltaPx,
          windowHeight: bounds.windowHeight,
          topInset,
          bottomInset,
        });
        onChangeConfig((prev) => ({ ...prev, centerYRatio: nextRatio }));
      }
    },
    [
      bottomInset,
      bounds.windowHeight,
      config.centerYRatio,
      config.lines,
      config.locked,
      controlsExpanded,
      onChangeConfig,
      topInset,
      viewportHeight,
    ]
  );

  if (!config.enabled) return null;

  const isLeftHanded = readerHandedness === 'left';
  const effectiveHandleSide: RulerHandleSide =
    isDragging && dragLockedSideRef.current ? dragLockedSideRef.current : bounds.handleSide;
  const isAbove = effectiveHandleSide === 'above';

  const isEink = palette.isEink;
  const isEinkDark = paperMode === 'eink-dark';
  const isNight = paperMode === 'night';

  const chromeCardClass = isEinkDark
    ? 'bg-black text-white border-[1.5px] border-white'
    : isEink
    ? 'bg-white text-black border-[1.5px] border-black'
    : isNight
    ? 'bg-[#14191F]/95 text-[#E6ECF2] border border-[#2B3744] shadow-lg backdrop-blur-md'
    : 'bg-white/95 text-slate-800 border border-slate-200/90 shadow-lg backdrop-blur-md';

  const clipFlushClass = isAbove
    ? 'rounded-t-xl border-b-0'
    : 'rounded-b-xl border-t-0';

  const activeChipClass = isEinkDark
    ? 'bg-white text-black font-semibold'
    : isEink
    ? 'bg-black text-white font-semibold'
    : isNight
    ? 'bg-[#4DA897]/25 text-[#7CD0BF] font-semibold'
    : 'bg-[#1E4D45]/12 text-[#1E4D45] font-semibold';

  const idleChipClass = isEinkDark
    ? 'text-white hover:bg-white/15'
    : isEink
    ? 'text-black hover:bg-black/10'
    : isNight
    ? 'text-slate-300 hover:bg-white/10'
    : 'text-slate-600 hover:bg-slate-100';

  return (
    <div
      ref={overlayRef}
      data-testid="reader-focus-ruler"
      data-ruler-lines={config.lines}
      data-ruler-dim={config.dimLevel}
      data-ruler-locked={config.locked ? 'true' : 'false'}
      data-ruler-handle-side={effectiveHandleSide}
      aria-label="Reading ruler focus mask"
      className="pointer-events-none select-none absolute inset-0 z-[25] overflow-hidden"
    >
      {/* Top Dimming Curtain — GPU-composited transform, strictly pointer-events-none */}
      <div
        ref={topCurtainRef}
        aria-hidden="true"
        data-testid="reader-focus-ruler-top-curtain"
        className="pointer-events-none absolute left-0 right-0 top-0 will-change-transform"
        style={{
          height: `${viewportHeight}px`,
          backgroundColor: palette.curtainBg,
          transform: `translate3d(0, ${bounds.windowTop - viewportHeight}px, 0)`,
        }}
      />

      {/* Bottom Dimming Curtain — GPU-composited transform, strictly pointer-events-none */}
      <div
        ref={bottomCurtainRef}
        aria-hidden="true"
        data-testid="reader-focus-ruler-bottom-curtain"
        className="pointer-events-none absolute left-0 right-0 top-0 will-change-transform"
        style={{
          height: `${viewportHeight}px`,
          backgroundColor: palette.curtainBg,
          transform: `translate3d(0, ${bounds.windowBottom}px, 0)`,
        }}
      />

      {/* Active Clear Focus Window Frame — 100% unobstructed edge-to-edge */}
      <div
        ref={bandRef}
        data-testid="reader-focus-ruler-window"
        className="pointer-events-none absolute left-0 right-0 top-0 will-change-transform"
        style={{
          height: `${bounds.windowHeight}px`,
          transform: `translate3d(0, ${bounds.windowTop}px, 0)`,
          borderTop: `${palette.guideLineHeightPx}px solid ${palette.guideLineColor}`,
          borderBottom: `${palette.guideLineHeightPx}px solid ${palette.guideLineColor}`,
        }}
      >
        {/*
          Outer-Perimeter Handle Clip & Expandable Quick Controls:
          Positioned strictly outside the active clear window inside the dimmed curtain
          (tucked below the bottom guide line by default, flipping above the top guide
          line when near the bottom bar).
        */}
        <div
          ref={handleRailRef}
          className={`pointer-events-none absolute left-0 right-0 flex gap-1.5 px-2 ${
            isAbove ? 'bottom-full items-end' : 'top-full items-start'
          } ${isLeftHanded ? 'flex-row' : 'flex-row-reverse'}`}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Tucked Side Edge Clip Handle (>=44px hitbox strictly outside focus lines) */}
          <button
            type="button"
            role="slider"
            aria-orientation="vertical"
            aria-label={
              config.locked
                ? 'Reading ruler locked. Press to open ruler controls.'
                : 'Drag to move reading ruler. Press to open ruler controls.'
            }
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(bounds.clampedRatio * 100)}
            data-testid="reader-focus-ruler-handle"
            onPointerDown={handleGripPointerDown}
            onKeyDown={handleGripKeyDown}
            className={`pointer-events-auto min-h-[44px] min-w-[52px] flex justify-center touch-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#1E4D45] dark:focus-visible:outline-[#5EEAD4] ${
              isAbove ? 'items-end' : 'items-start'
            } ${
              config.locked
                ? 'cursor-pointer'
                : isDragging
                ? 'cursor-grabbing'
                : 'cursor-grab'
            }`}
          >
            <span
              className={`inline-flex items-center justify-center gap-1 h-8 px-2.5 ${clipFlushClass} ${chromeCardClass} ${
                isDragging && !isEink ? 'scale-105' : ''
              } ${isEink ? '' : 'transition-transform duration-100'}`}
            >
              {config.locked ? (
                <Lock className="w-3 h-3 shrink-0" aria-hidden="true" />
              ) : (
                <GripHorizontal className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              )}
              <span className="text-[10px] font-mono-num font-semibold leading-none">
                {config.lines}L
              </span>
            </span>
          </button>

          {/* Compact Expandable Quick Controls inside the dimmed zone */}
          {controlsExpanded ? (
            <div
              role="toolbar"
              aria-label="Reading ruler quick controls"
              data-testid="reader-focus-ruler-controls"
              className={`pointer-events-auto inline-flex items-center gap-0.5 p-1 max-w-[calc(100vw-76px)] overflow-x-auto ${clipFlushClass} ${chromeCardClass}`}
            >
              {([1, 2, 3] as RulerLineCount[]).map((lineCount) => {
                const active = config.lines === lineCount;
                return (
                  <button
                    key={lineCount}
                    type="button"
                    aria-pressed={active}
                    aria-label={`${lineCount} ${lineCount === 1 ? 'line' : 'lines'} focus window`}
                    data-testid={`ruler-lines-${lineCount}`}
                    onClick={() => onChangeConfig((prev) => ({ ...prev, lines: lineCount }))}
                    className={`min-h-[40px] min-w-[38px] px-1.5 rounded-xl text-[11px] font-mono-num shrink-0 ${
                      active ? activeChipClass : idleChipClass
                    }`}
                  >
                    {lineCount}L
                  </button>
                );
              })}

              <span
                aria-hidden="true"
                className="w-px h-5 mx-0.5 bg-current opacity-20 shrink-0"
              />

              <button
                type="button"
                aria-label={`Dim strength ${RULER_DIM_LABELS[config.dimLevel]}. Tap to cycle.`}
                data-testid="ruler-dim-cycle"
                onClick={() =>
                  onChangeConfig((prev) => ({
                    ...prev,
                    dimLevel: cycleRulerDimLevel(prev.dimLevel),
                  }))
                }
                className={`min-h-[40px] px-2.5 rounded-xl inline-flex items-center gap-1 text-[11px] font-medium whitespace-nowrap shrink-0 ${idleChipClass}`}
              >
                <SunMedium className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{RULER_DIM_LABELS[config.dimLevel]}</span>
              </button>

              <button
                type="button"
                aria-pressed={config.locked}
                aria-label={config.locked ? 'Unlock ruler position' : 'Lock ruler position'}
                data-testid="ruler-lock-toggle"
                onClick={() => onChangeConfig((prev) => ({ ...prev, locked: !prev.locked }))}
                className={`min-h-[40px] min-w-[40px] rounded-xl inline-flex items-center justify-center shrink-0 ${
                  config.locked ? activeChipClass : idleChipClass
                }`}
              >
                {config.locked ? (
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
                )}
              </button>

              <button
                type="button"
                aria-label="Turn off reading ruler"
                data-testid="ruler-close-btn"
                onClick={() => onChangeConfig((prev) => ({ ...prev, enabled: false }))}
                className={`min-h-[40px] min-w-[40px] rounded-xl inline-flex items-center justify-center shrink-0 ${idleChipClass}`}
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              aria-label="Open reading ruler controls"
              data-testid="reader-focus-ruler-expand"
              onClick={() => setControlsExpanded(true)}
              className="sr-only focus:not-sr-only pointer-events-auto min-h-[38px] min-w-[38px] rounded-xl inline-flex items-center justify-center"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
