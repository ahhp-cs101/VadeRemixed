import type { PdfAnnotation, PdfInkPoint } from '../types/vade';

export interface NormalizedMarginCrop {
  left: number;   // 0..0.35
  right: number;  // 0..0.35
  top: number;    // 0..0.35
  bottom: number; // 0..0.35
  effectiveWidthRatio: number; // 1 - left - right
}

export type ColumnSnapState = 'full' | 'left' | 'right';

export interface ColumnSnapResult {
  column: ColumnSnapState;
  targetZoom: number;
  scrollLeftFraction: number; // 0..1 fraction of scrollable width
}

/**
 * Fast, deterministic bounding-box margin detector over raw RGBA pixel data
 * from a rendered PDF canvas. Automatically trims wide textbook margins
 * (e.g. Miller, Morgan & Mikhail, Marino) while preserving breathing padding.
 */
export function detectContentBoundsFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options?: {
    luminanceThreshold?: number;
    paddingFraction?: number;
    maxTrimFraction?: number;
  }
): NormalizedMarginCrop {
  const defaultCrop: NormalizedMarginCrop = {
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    effectiveWidthRatio: 1,
  };
  if (width <= 8 || height <= 8 || rgba.length < width * height * 4) {
    return defaultCrop;
  }

  const lumThreshold = options?.luminanceThreshold ?? 242;
  const padFrac = options?.paddingFraction ?? 0.025;
  const maxTrim = options?.maxTrimFraction ?? 0.28;

  // Sample stride keeps execution < 3ms even on 1400x2000 high-DPI pages
  const stepX = Math.max(1, Math.floor(width / 180));
  const stepY = Math.max(1, Math.floor(height / 240));

  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;

  for (let y = 0; y < height; y += stepY) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += stepX) {
      const idx = rowOffset + x * 4;
      const a = rgba[idx + 3];
      if (a < 16) continue;
      // Fast perceived luminance
      const lum = (rgba[idx] * 299 + rgba[idx + 1] * 587 + rgba[idx + 2] * 114) / 1000;
      if (lum < lumThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  // Blank or near-blank page -> do not crop
  if (maxX <= minX || maxY <= minY) {
    return defaultCrop;
  }

  const left = Math.max(0, Math.min(maxTrim, minX / width - padFrac));
  const right = Math.max(0, Math.min(maxTrim, 1 - maxX / width - padFrac));
  const top = Math.max(0, Math.min(maxTrim, minY / height - padFrac));
  const bottom = Math.max(0, Math.min(maxTrim, 1 - maxY / height - padFrac));

  const effectiveWidthRatio = Math.max(0.44, 1 - left - right);

  return {
    left: Number(left.toFixed(4)),
    right: Number(right.toFixed(4)),
    top: Number(top.toFixed(4)),
    bottom: Number(bottom.toFixed(4)),
    effectiveWidthRatio: Number(effectiveWidthRatio.toFixed(4)),
  };
}

/**
 * Computes smart 2-column zoom target for multi-column medical reference PDFs.
 * Double-tapping the left or right column zooms cleanly to fit that column to screen width;
 * tapping the same column again returns to full-page width.
 */
export function computeColumnSnapTarget(params: {
  tapXRatio: number; // 0..1 across PDF page width
  currentlySnapped: ColumnSnapState;
  autoCropWidthRatio?: number; // e.g. 0.84 when auto-crop is active
  maxZoom?: number;
}): ColumnSnapResult {
  const {
    tapXRatio,
    currentlySnapped,
    autoCropWidthRatio = 1,
    maxZoom = 3.0,
  } = params;

  const desiredColumn: 'left' | 'right' = tapXRatio < 0.5 ? 'left' : 'right';

  // Double-tapping the already-snapped column resets cleanly to Full Page view
  if (currentlySnapped === desiredColumn) {
    return {
      column: 'full',
      targetZoom: 1.0,
      scrollLeftFraction: 0,
    };
  }

  // A 2-column page needs ~1.88x zoom (adjusted slightly if margins are already cropped)
  const rawZoom = 1.88 * Math.min(1, Math.max(0.65, autoCropWidthRatio));
  const targetZoom = Math.min(maxZoom, Math.max(1.45, Number(rawZoom.toFixed(2))));

  return {
    column: desiredColumn,
    targetZoom,
    scrollLeftFraction: desiredColumn === 'left' ? 0 : 1,
  };
}

/**
 * Computes shortest Euclidean distance from point P to line segment AB.
 */
export function pointToSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return Math.hypot(px - projX, py - projY);
}

/**
 * Single-stroke hit-tester for the Freehand Pen Eraser tool.
 * Returns the ID of the topmost Vade `ink` annotation on `pageNumber` whose
 * stroke passes within `tolerancePts` PDF user-space points of `point`.
 */
export function findHitInkStrokeAnnotation(
  annotations: PdfAnnotation[],
  pageNumber: number,
  point: PdfInkPoint,
  tolerancePts: number = 14
): string | null {
  for (let i = annotations.length - 1; i >= 0; i--) {
    const ann = annotations[i];
    if (ann.kind !== 'ink' || ann.source !== 'vade' || ann.pageNumber !== pageNumber) {
      continue;
    }
    const strokes = ann.strokes ?? [];
    const hitRadius = Math.max(tolerancePts, (ann.strokeWidth ?? 2) * 3.5);
    for (const stroke of strokes) {
      if (stroke.length === 1) {
        if (Math.hypot(point.x - stroke[0].x, point.y - stroke[0].y) <= hitRadius) {
          return ann.id;
        }
        continue;
      }
      for (let j = 1; j < stroke.length; j++) {
        const dist = pointToSegmentDistance(
          point.x,
          point.y,
          stroke[j - 1].x,
          stroke[j - 1].y,
          stroke[j].x,
          stroke[j].y
        );
        if (dist <= hitRadius) {
          return ann.id;
        }
      }
    }
  }
  return null;
}

/**
 * Straight-line highlighter helper: snaps a free drag box to a crisp horizontal
 * single-line band centered on the starting Y coordinate (with configurable height).
 */
export function buildStraightLineHighlightBox(params: {
  startX: number;
  startY: number;
  currentX: number;
  lineHeightPx?: number;
}): { x: number; y: number; width: number; height: number } {
  const height = Math.max(10, params.lineHeightPx ?? 16);
  const x = Math.min(params.startX, params.currentX);
  const width = Math.abs(params.currentX - params.startX);
  const y = params.startY - height / 2;
  return { x, y, width, height };
}
