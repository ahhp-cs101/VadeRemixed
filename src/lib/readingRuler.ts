import type { ReaderPaperMode } from '../types/vade';

export type RulerLineCount = 1 | 2 | 3;
export type RulerDimLevel = 'soft' | 'medium' | 'deep';

export interface ReadingRulerConfig {
  enabled: boolean;
  lines: RulerLineCount;
  dimLevel: RulerDimLevel;
  locked: boolean;
  /** Normalized vertical center (0..1) relative to the reader viewport height */
  centerYRatio: number;
}

export interface ReflowTypographyMetrics {
  fontSize: number;
  lineHeight: number;
}

export type RulerHandleSide = 'below' | 'above';

export interface RulerBounds {
  windowTop: number;
  windowHeight: number;
  windowBottom: number;
  centerY: number;
  clampedRatio: number;
  handleSide: RulerHandleSide;
}

export interface RulerThemePalette {
  curtainBg: string;
  guideLineColor: string;
  guideLineHeightPx: number;
  isEink: boolean;
}

export const READING_RULER_STORAGE_KEY = 'vade_reading_ruler_v1';

export const DEFAULT_READING_RULER_CONFIG: ReadingRulerConfig = {
  enabled: false,
  lines: 2,
  dimLevel: 'soft',
  locked: false,
  centerYRatio: 0.42,
};

export const RULER_DIM_LABELS: Record<RulerDimLevel, string> = {
  soft: 'Soft',
  medium: 'Medium',
  deep: 'Deep',
};

const DIM_ORDER: readonly RulerDimLevel[] = ['soft', 'medium', 'deep'];

const DIM_ALPHA_BY_MODE: Record<ReaderPaperMode, Record<RulerDimLevel, number>> = {
  paper: { soft: 0.28, medium: 0.44, deep: 0.62 },
  night: { soft: 0.36, medium: 0.54, deep: 0.72 },
  eink: { soft: 0.14, medium: 0.24, deep: 0.36 },
  'eink-dark': { soft: 0.26, medium: 0.42, deep: 0.58 },
};

const MIN_WINDOW_HEIGHT_PX = 28;
const MAX_WINDOW_HEIGHT_PX = 220;
const WINDOW_BREATHING_PAD_PX = 10;
const BASE_PDF_LINE_PX = 25;
export const RULER_HANDLE_CLEARANCE_PX = 54;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

export function cycleRulerDimLevel(current: RulerDimLevel): RulerDimLevel {
  const idx = DIM_ORDER.indexOf(current);
  return DIM_ORDER[(idx + 1) % DIM_ORDER.length];
}

/**
 * Computes the clear focus window height (px) calibrated to 1–3 lines of text
 * in either Reflow typography mode or zoomed PDF page modes.
 */
export function computeRulerWindowHeightPx(params: {
  lines: RulerLineCount;
  reflowMode: boolean;
  zoom: number;
  reflowMetrics?: ReflowTypographyMetrics;
}): number {
  const { lines, reflowMode, zoom, reflowMetrics } = params;
  if (reflowMode) {
    const fontSize = clamp(reflowMetrics?.fontSize ?? 17, 12, 32);
    const lineHeight = clamp(reflowMetrics?.lineHeight ?? 1.68, 1.15, 2.4);
    const raw = lines * fontSize * lineHeight + WINDOW_BREATHING_PAD_PX;
    return Math.round(clamp(raw, MIN_WINDOW_HEIGHT_PX, MAX_WINDOW_HEIGHT_PX));
  }
  const safeZoom = clamp(zoom, 0.55, 3.0);
  const raw = lines * BASE_PDF_LINE_PX * safeZoom + WINDOW_BREATHING_PAD_PX;
  return Math.round(clamp(raw, MIN_WINDOW_HEIGHT_PX, MAX_WINDOW_HEIGHT_PX));
}

/**
 * Computes clamped pixel bounds for the clear focus window inside the active
 * reader viewport, respecting top/bottom chrome safe insets.
 */
export function computeRulerBounds(params: {
  viewportHeight: number;
  centerYRatio: number;
  windowHeight: number;
  topInset?: number;
  bottomInset?: number;
}): RulerBounds {
  const viewportHeight = Math.max(1, params.viewportHeight);
  const topInset = clamp(params.topInset ?? 0, 0, Math.max(0, viewportHeight - 40));
  const bottomInset = clamp(
    params.bottomInset ?? 0,
    0,
    Math.max(0, viewportHeight - topInset - 40)
  );
  const availableHeight = Math.max(MIN_WINDOW_HEIGHT_PX, viewportHeight - topInset - bottomInset);
  const effectiveWindowHeight = Math.round(
    clamp(params.windowHeight, MIN_WINDOW_HEIGHT_PX, Math.max(MIN_WINDOW_HEIGHT_PX, availableHeight - 8))
  );

  const rawCenterY = clamp(params.centerYRatio, 0, 1) * viewportHeight;
  const minTop = topInset;
  const maxTop = Math.max(minTop, viewportHeight - bottomInset - effectiveWindowHeight);
  const windowTop = Math.round(clamp(rawCenterY - effectiveWindowHeight / 2, minTop, maxTop));
  const windowBottom = windowTop + effectiveWindowHeight;
  const centerY = windowTop + effectiveWindowHeight / 2;
  const clampedRatio = clamp(centerY / viewportHeight, 0, 1);

  const spaceBelow = viewportHeight - bottomInset - windowBottom;
  const spaceAbove = windowTop - topInset;
  const handleSide: RulerHandleSide =
    spaceBelow >= RULER_HANDLE_CLEARANCE_PX || spaceBelow >= spaceAbove ? 'below' : 'above';

  return {
    windowTop,
    windowHeight: effectiveWindowHeight,
    windowBottom,
    centerY,
    clampedRatio,
    handleSide,
  };
}

/**
 * Steps the normalized vertical center ratio by a pixel delta (e.g. keyboard nudge),
 * returning a viewport-safe clamped ratio.
 */
export function nudgeRulerCenterRatio(params: {
  currentRatio: number;
  viewportHeight: number;
  deltaPx: number;
  windowHeight: number;
  topInset?: number;
  bottomInset?: number;
}): number {
  const current = computeRulerBounds({
    viewportHeight: params.viewportHeight,
    centerYRatio: params.currentRatio,
    windowHeight: params.windowHeight,
    topInset: params.topInset,
    bottomInset: params.bottomInset,
  });
  const nextRatio = (current.centerY + params.deltaPx) / Math.max(1, params.viewportHeight);
  return computeRulerBounds({
    viewportHeight: params.viewportHeight,
    centerYRatio: nextRatio,
    windowHeight: params.windowHeight,
    topInset: params.topInset,
    bottomInset: params.bottomInset,
  }).clampedRatio;
}

/**
 * Returns theme-matched curtain shading and hairline guide colors across
 * Daylight, Night Call, E-Ink Light, and E-Ink Dark display modes.
 */
export function getRulerThemePalette(
  paperMode: ReaderPaperMode,
  dimLevel: RulerDimLevel
): RulerThemePalette {
  const alpha = DIM_ALPHA_BY_MODE[paperMode]?.[dimLevel] ?? DIM_ALPHA_BY_MODE.paper.soft;
  if (paperMode === 'eink') {
    return {
      curtainBg: `rgba(0, 0, 0, ${alpha})`,
      guideLineColor: '#000000',
      guideLineHeightPx: 1.5,
      isEink: true,
    };
  }
  if (paperMode === 'eink-dark') {
    return {
      curtainBg: `rgba(0, 0, 0, ${alpha})`,
      guideLineColor: '#FFFFFF',
      guideLineHeightPx: 1.5,
      isEink: true,
    };
  }
  if (paperMode === 'night') {
    return {
      curtainBg: `rgba(4, 7, 11, ${alpha})`,
      guideLineColor: 'rgba(77, 168, 151, 0.55)',
      guideLineHeightPx: 1,
      isEink: false,
    };
  }
  return {
    curtainBg: `rgba(15, 23, 32, ${alpha})`,
    guideLineColor: 'rgba(30, 77, 69, 0.45)',
    guideLineHeightPx: 1,
    isEink: false,
  };
}

export function sanitizeReadingRulerConfig(raw: unknown): ReadingRulerConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_READING_RULER_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  const lines: RulerLineCount =
    obj.lines === 1 || obj.lines === 2 || obj.lines === 3
      ? obj.lines
      : DEFAULT_READING_RULER_CONFIG.lines;
  const dimLevel: RulerDimLevel =
    obj.dimLevel === 'soft' || obj.dimLevel === 'medium' || obj.dimLevel === 'deep'
      ? obj.dimLevel
      : DEFAULT_READING_RULER_CONFIG.dimLevel;
  const centerYRatio =
    typeof obj.centerYRatio === 'number' && Number.isFinite(obj.centerYRatio)
      ? clamp(obj.centerYRatio, 0.08, 0.92)
      : DEFAULT_READING_RULER_CONFIG.centerYRatio;

  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_READING_RULER_CONFIG.enabled,
    lines,
    dimLevel,
    locked: typeof obj.locked === 'boolean' ? obj.locked : DEFAULT_READING_RULER_CONFIG.locked,
    centerYRatio,
  };
}

export function loadReadingRulerConfig(storage?: Pick<Storage, 'getItem'>): ReadingRulerConfig {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    const raw = store?.getItem(READING_RULER_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_READING_RULER_CONFIG };
    return sanitizeReadingRulerConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_READING_RULER_CONFIG };
  }
}

export function saveReadingRulerConfig(
  config: ReadingRulerConfig,
  storage?: Pick<Storage, 'setItem'>
): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    store?.setItem(READING_RULER_STORAGE_KEY, JSON.stringify(sanitizeReadingRulerConfig(config)));
  } catch {
    // Ignore storage quota / private mode restrictions
  }
}
