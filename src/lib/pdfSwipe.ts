export interface SwipeEvaluationInput {
  deltaX: number;
  deltaY: number;
  durationMs: number;
  zoom: number;
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
}

export type SwipeDirection = 'next' | 'prev' | null;

const MIN_DISTANCE_PX = 56;
const QUICK_FLICK_DISTANCE_PX = 40;
const QUICK_FLICK_VELOCITY = 0.35; // px/ms
const MAX_SWIPE_DURATION_MS = 700;
const HORIZONTAL_DOMINANCE_RATIO = 1.45;
const EDGE_TOLERANCE_PX = 6;

/**
 * Determines whether a single-finger horizontal drag should flip to the next or previous PDF page.
 * Protects vertical scrolling and zoomed-in horizontal panning so gestures feel natural.
 */
export function evaluatePageSwipe(input: SwipeEvaluationInput): SwipeDirection {
  const { deltaX, deltaY, durationMs, zoom, scrollLeft, scrollWidth, clientWidth } = input;
  const absX = Math.abs(deltaX);
  const absY = Math.abs(deltaY);

  if (durationMs <= 0 || durationMs > MAX_SWIPE_DURATION_MS) return null;
  if (absX <= absY * HORIZONTAL_DOMINANCE_RATIO) return null;

  const velocity = absX / Math.max(1, durationMs);
  const meetsThreshold =
    absX >= MIN_DISTANCE_PX ||
    (absX >= QUICK_FLICK_DISTANCE_PX && velocity >= QUICK_FLICK_VELOCITY);
  if (!meetsThreshold) return null;

  const direction: SwipeDirection = deltaX < 0 ? 'next' : 'prev';

  // When zoomed in and horizontal panning is possible, only flip pages once at the scroll boundary
  const maxScrollLeft = Math.max(0, scrollWidth - clientWidth);
  if (zoom > 1.02 && maxScrollLeft > EDGE_TOLERANCE_PX) {
    if (direction === 'next' && scrollLeft < maxScrollLeft - EDGE_TOLERANCE_PX) {
      return null;
    }
    if (direction === 'prev' && scrollLeft > EDGE_TOLERANCE_PX) {
      return null;
    }
  }

  return direction;
}
