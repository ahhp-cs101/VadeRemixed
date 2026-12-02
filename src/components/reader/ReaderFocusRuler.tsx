import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  GripVertical,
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
 * so text selection, scrolling, pinch-zoom, links, ink drawing, and E-Ink tap zones
 * pass straight through untouched. Only the edge drag handle and its expandable
 * micro-controls capture pointer input.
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

        if (moved) {
          latestClientY = ev.clientY;
          flushFrame();
          setIsDragging(false);
          onChangeConfig((prev) => ({ ...prev, centerYRatio: latestRatio }));
        } else {
          // Crisp single tap on handle toggles inline micro-controls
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

      {/* Active Clear Focus Window Frame + Edge Drag Handle Rail */}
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
        {/* Handedness-Aware Side Handle & Expandable Micro-Controls */}
        <div
          ref={handleRailRef}
          className={`pointer-events-auto absolute top-1/2 -translate-y-1/2 flex items-center gap-1.5 ${
            isLeftHanded ? 'left-1.5 flex-row' : 'right-1.5 flex-row-reverse'
          }`}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Side Drag Handle (44px+ touch hitbox, drags when unlocked, opens controls on tap) */}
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
            className={`min-h-[44px] min-w-[44px] flex items-center justify-center touch-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#1E4D45] dark:focus-visible:outline-[#5EEAD4] ${
              config.locked
                ? 'cursor-pointer'
                : isDragging
                ? 'cursor-grabbing'
                : 'cursor-grab'
            }`}
          >
            <span
              className={`inline-flex flex-col items-center justify-center gap-0.5 w-7 min-h-[40px] rounded-xl ${chromeCardClass} ${
                isDragging && !isEink ? 'scale-105' : ''
              } ${isEink ? '' : 'transition-transform duration-100'}`}
            >
              {config.locked ? (
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <GripVertical className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span className="text-[9px] font-mono-num font-semibold leading-none opacity-80">
                {config.lines}L
              </span>
            </span>
          </button>

          {/* Compact Expandable On-Ruler Controls (1L/2L/3L, Dim, Lock, Close) */}
          {controlsExpanded ? (
            <div
              role="toolbar"
              aria-label="Reading ruler quick controls"
              data-testid="reader-focus-ruler-controls"
              className={`inline-flex items-center gap-0.5 p-1 rounded-xl ${chromeCardClass}`}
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
                    className={`min-h-[38px] min-w-[34px] px-1.5 rounded-lg text-[11px] font-mono-num ${
                      active ? activeChipClass : idleChipClass
                    }`}
                  >
                    {lineCount}L
                  </button>
                );
              })}

              <span
                aria-hidden="true"
                className="w-px h-5 mx-0.5 bg-current opacity-20"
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
                className={`min-h-[38px] px-2 rounded-lg inline-flex items-center gap-1 text-[11px] font-medium whitespace-nowrap ${idleChipClass}`}
              >
                <SunMedium className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden xs:inline">{RULER_DIM_LABELS[config.dimLevel]}</span>
              </button>

              <button
                type="button"
                aria-pressed={config.locked}
                aria-label={config.locked ? 'Unlock ruler position' : 'Lock ruler position'}
                data-testid="ruler-lock-toggle"
                onClick={() => onChangeConfig((prev) => ({ ...prev, locked: !prev.locked }))}
                className={`min-h-[38px] min-w-[38px] rounded-lg inline-flex items-center justify-center ${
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
                className={`min-h-[38px] min-w-[38px] rounded-lg inline-flex items-center justify-center ${idleChipClass}`}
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
              className="sr-only focus:not-sr-only min-h-[38px] min-w-[38px] rounded-lg inline-flex items-center justify-center"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
