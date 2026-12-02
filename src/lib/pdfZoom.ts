export const MIN_PDF_ZOOM = 0.75;
export const MAX_PDF_ZOOM = 3.0;
export const PDF_ZOOM_STEP = 0.25;

/**
 * Clamps a zoom factor cleanly into [0.75, 3.0] with 2-decimal precision.
 */
export function clampPdfZoom(value: number): number {
  if (!Number.isFinite(value)) return 1.0;
  const clamped = Math.max(MIN_PDF_ZOOM, Math.min(MAX_PDF_ZOOM, value));
  return Math.round(clamped * 100) / 100;
}

/**
 * Steps zoom in or out along predictable 25% clinical increments.
 */
export function stepPdfZoom(current: number, direction: 'in' | 'out'): number {
  const delta = direction === 'in' ? PDF_ZOOM_STEP : -PDF_ZOOM_STEP;
  // Snap cleanly to nearest 0.25 step when stepping from a custom pinch ratio
  const rawNext = current + delta;
  const snapped =
    direction === 'in'
      ? Math.ceil((rawNext - 0.001) / PDF_ZOOM_STEP) * PDF_ZOOM_STEP
      : Math.floor((rawNext + 0.001) / PDF_ZOOM_STEP) * PDF_ZOOM_STEP;
  return clampPdfZoom(snapped);
}

/**
 * Computes both the target committed zoom factor and the relative CSS preview
 * transform scale during a live 2-finger pinch gesture.
 */
export function computePinchZoom(
  initialZoom: number,
  initialDistance: number,
  currentDistance: number
): { targetZoom: number; previewScale: number } {
  const safeInitialZoom = clampPdfZoom(initialZoom);
  if (!Number.isFinite(initialDistance) || initialDistance <= 1 || !Number.isFinite(currentDistance) || currentDistance <= 0) {
    return { targetZoom: safeInitialZoom, previewScale: 1 };
  }
  const rawRatio = currentDistance / initialDistance;
  const targetZoom = clampPdfZoom(safeInitialZoom * rawRatio);
  const previewScale = targetZoom / safeInitialZoom;
  return { targetZoom, previewScale };
}

/**
 * Preserves the user's focal reading point inside the scroll container when zoom
 * transitions from previousZoom to nextZoom.
 */
export function computeFocalScrollPosition(params: {
  scrollLeft: number;
  scrollTop: number;
  focalX: number;
  focalY: number;
  previousZoom: number;
  nextZoom: number;
}): { scrollLeft: number; scrollTop: number } {
  const { scrollLeft, scrollTop, focalX, focalY, previousZoom, nextZoom } = params;
  if (previousZoom <= 0 || nextZoom <= 0) {
    return { scrollLeft: Math.max(0, scrollLeft), scrollTop: Math.max(0, scrollTop) };
  }
  const scaleRatio = nextZoom / previousZoom;
  const contentFocalX = scrollLeft + focalX;
  const contentFocalY = scrollTop + focalY;
  return {
    scrollLeft: Math.max(0, Math.round(contentFocalX * scaleRatio - focalX)),
    scrollTop: Math.max(0, Math.round(contentFocalY * scaleRatio - focalY)),
  };
}

/**
 * Computes a safe canvas devicePixelRatio so 3x-DPI mobile screens and high zoom (up to 300%)
 * never allocate huge 15–25 MB GPU textures per page on Android WebView.
 * Clamps normal reading DPR to `Math.min(dpr, 2)` and active flipping/scrolling preview to `1.15`.
 */
export function computeSafeCanvasDpr(
  viewportWidth: number,
  viewportHeight: number,
  devicePixelRatio: number,
  maxCanvasPixels: number = 8_000_000,
  options?: { preview?: boolean; maxDpr?: number }
): number {
  const ceiling = options?.preview ? 1.15 : (options?.maxDpr ?? 2.0);
  const baseDpr = Math.max(1, Math.min(devicePixelRatio || 1, ceiling));
  const area = Math.max(1, viewportWidth * viewportHeight);
  const maxDprForBudget = Math.sqrt(maxCanvasPixels / area);
  return Math.max(1, Math.min(baseDpr, maxDprForBudget));
}

export function formatZoomPercent(zoom: number): string {
  return `${Math.round(clampPdfZoom(zoom) * 100)}%`;
}

/**
 * Computes exact scrollLeft and scrollTop targets after a zoom change in
 * virtualized vertical scroll mode so the pinched/focal spot remains locked
 * on the same page and intra-page coordinates without jumping page numbers.
 */
export function computeVerticalZoomScrollTarget(params: {
  scrollTop: number;
  focalX: number;
  focalY: number;
  paddingTop: number;
  paddingLeft: number;
  viewportClientWidth: number;
  oldSlotHeight: number;
  newSlotHeight: number;
  oldTileWidth: number;
  newTileWidth: number;
  tileLeftInViewport: number;
  totalPages: number;
}): { scrollLeft: number; scrollTop: number; anchoredPage: number } {
  const {
    scrollTop,
    focalX,
    focalY,
    paddingTop,
    paddingLeft,
    viewportClientWidth,
    oldSlotHeight,
    newSlotHeight,
    oldTileWidth,
    newTileWidth,
    tileLeftInViewport,
    totalPages,
  } = params;

  const safeOldSlot = Math.max(1, oldSlotHeight);
  const safeNewSlot = Math.max(1, newSlotHeight);
  const contentFocalY = Math.max(0, scrollTop + focalY - paddingTop);
  const pageZeroIdx = Math.max(
    0,
    Math.min(Math.max(0, totalPages - 1), Math.floor(contentFocalY / safeOldSlot))
  );
  const intraRatio = Math.max(
    0,
    Math.min(0.9999, (contentFocalY - pageZeroIdx * safeOldSlot) / safeOldSlot)
  );
  const nextContentFocalY = (pageZeroIdx + intraRatio) * safeNewSlot;
  const maxScrollTop = Math.max(0, totalPages * safeNewSlot + paddingTop);
  const nextScrollTop = Math.max(
    0,
    Math.min(maxScrollTop, Math.round(paddingTop + nextContentFocalY - focalY))
  );

  // Preserve exact horizontal reading column under focalX, including centered -> panned transition
  const safeOldTileW = Math.max(1, oldTileWidth);
  const focalXRatio = Math.max(
    0,
    Math.min(1, (focalX - tileLeftInViewport) / safeOldTileW)
  );
  const innerTrackW = Math.max(1, viewportClientWidth - paddingLeft * 2);
  let nextScrollLeft = 0;
  if (newTileWidth > innerTrackW) {
    const contentFocalX = paddingLeft + focalXRatio * newTileWidth;
    const maxScrollLeft = Math.max(0, paddingLeft * 2 + newTileWidth - viewportClientWidth);
    nextScrollLeft = Math.max(
      0,
      Math.min(maxScrollLeft, Math.round(contentFocalX - focalX))
    );
  }

  return {
    scrollLeft: nextScrollLeft,
    scrollTop: nextScrollTop,
    anchoredPage: pageZeroIdx + 1,
  };
}

