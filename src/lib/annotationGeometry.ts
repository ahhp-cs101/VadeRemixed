import type { PdfInkPoint, PdfRect } from '../types/vade';

/**
 * Normalizes raw DOM/PDF text-selection rectangles so overlapping glyph/span rects
 * from `Range.getClientRects()` merge into crisp, uniform single-pass per-line spans.
 * Eliminates double-opacity muddy overlap bands over text.
 */
export function normalizeHighlightRects(rects: PdfRect[]): PdfRect[] {
  const cleaned = rects
    .map((r) => ({
      x1: Math.min(r.x1, r.x2),
      y1: Math.min(r.y1, r.y2),
      x2: Math.max(r.x1, r.x2),
      y2: Math.max(r.y1, r.y2),
    }))
    .filter((r) => r.x2 - r.x1 >= 0.8 && r.y2 - r.y1 >= 0.8);

  if (cleaned.length <= 1) return cleaned;

  // Sort top-to-bottom (higher PDF y2 first), then left-to-right (lower x1 first)
  cleaned.sort((a, b) => {
    const midA = (a.y1 + a.y2) / 2;
    const midB = (b.y1 + b.y2) / 2;
    if (Math.abs(midA - midB) > 2.5) return midB - midA;
    return a.x1 - b.x1;
  });

  // Group rectangles that belong to the same horizontal text line
  const lines: PdfRect[][] = [];
  for (const rect of cleaned) {
    const rectH = rect.y2 - rect.y1;
    const rectMidY = (rect.y1 + rect.y2) / 2;
    let placed = false;

    for (const line of lines) {
      const ref = line[0];
      const refH = ref.y2 - ref.y1;
      const refMidY = (ref.y1 + ref.y2) / 2;
      const overlapY = Math.min(rect.y2, ref.y2) - Math.max(rect.y1, ref.y1);
      const minH = Math.min(rectH, refH);
      const sameLine =
        (minH > 0 && overlapY / minH >= 0.45) ||
        Math.abs(rectMidY - refMidY) <= Math.max(rectH, refH) * 0.4;

      if (sameLine) {
        line.push(rect);
        placed = true;
        break;
      }
    }

    if (!placed) {
      lines.push([rect]);
    }
  }

  // Within each line, merge overlapping or nearly contiguous horizontal spans
  const merged: PdfRect[] = [];
  for (const line of lines) {
    line.sort((a, b) => a.x1 - b.x1);
    const lineHeight = Math.max(...line.map((r) => r.y2 - r.y1));
    const maxJoinGap = Math.max(4, lineHeight * 0.45);

    let current = { ...line[0] };
    for (let i = 1; i < line.length; i++) {
      const next = line[i];
      if (next.x1 <= current.x2 + maxJoinGap) {
        current = {
          x1: Math.min(current.x1, next.x1),
          x2: Math.max(current.x2, next.x2),
          y1: Math.min(current.y1, next.y1),
          y2: Math.max(current.y2, next.y2),
        };
      } else {
        merged.push(current);
        current = { ...next };
      }
    }
    merged.push(current);
  }

  return merged;
}

/**
 * Decimates dense stylus/touch ink points so stored PDF /InkList coordinates
 * stay lightweight while preserving handwriting fidelity.
 */
export function simplifyInkStroke(
  points: PdfInkPoint[],
  minDistance: number = 1.4
): PdfInkPoint[] {
  if (points.length <= 2) return points.map((pt) => ({ ...pt }));

  const out: PdfInkPoint[] = [{ ...points[0] }];
  let last = points[0];

  for (let i = 1; i < points.length - 1; i++) {
    const pt = points[i];
    const dist = Math.hypot(pt.x - last.x, pt.y - last.y);
    if (dist >= minDistance) {
      out.push({ ...pt });
      last = pt;
    }
  }

  const tail = points[points.length - 1];
  if (Math.hypot(tail.x - last.x, tail.y - last.y) > 0.2 || out.length === 1) {
    out.push({ ...tail });
  }
  return out;
}

/**
 * Computes an enclosing PDF-space bounding rectangle across all strokes of an ink annotation.
 */
export function computeInkStrokeBounds(
  strokes: PdfInkPoint[][],
  padding: number = 2
): PdfRect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;

  for (const stroke of strokes) {
    for (const pt of stroke) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
      count += 1;
    }
  }

  if (count === 0) return null;
  return {
    x1: Math.max(0, minX - padding),
    y1: Math.max(0, minY - padding),
    x2: maxX + padding,
    y2: maxY + padding,
  };
}

/**
 * Converts a PDF-space ink stroke into a smooth quadratic-midpoint SVG path string
 * in rendered CSS pixel coordinates.
 */
export function inkStrokeToSvgPath(
  stroke: PdfInkPoint[],
  pdfHeight: number,
  scale: number
): string {
  if (stroke.length === 0) return '';
  const toScreen = (pt: PdfInkPoint) => ({
    x: Number((pt.x * scale).toFixed(2)),
    y: Number(((pdfHeight - pt.y) * scale).toFixed(2)),
  });

  if (stroke.length === 1) {
    const p0 = toScreen(stroke[0]);
    return `M ${p0.x} ${p0.y} L ${(p0.x + 0.1).toFixed(2)} ${p0.y}`;
  }

  const pts = stroke.map(toScreen);
  if (pts.length === 2) {
    return `M ${pts[0].x} ${pts[0].y} L ${pts[1].x} ${pts[1].y}`;
  }

  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const midX = Number(((pts[i].x + pts[i + 1].x) / 2).toFixed(2));
    const midY = Number(((pts[i].y + pts[i + 1].y) / 2).toFixed(2));
    d += ` Q ${pts[i].x} ${pts[i].y} ${midX} ${midY}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

/**
 * Computes effective rendered stroke width given base PDF width, zoom scale, and stylus pressure.
 */
export function computePressureStrokeWidth(
  baseWidthPdf: number,
  scale: number,
  averagePressure?: number
): number {
  const pressureFactor =
    typeof averagePressure === 'number' && averagePressure > 0 && averagePressure <= 1
      ? 0.65 + averagePressure * 0.7
      : 1.0;
  return Math.max(1.2, Number((baseWidthPdf * scale * pressureFactor).toFixed(2)));
}

export type AnnotationPointerTool = 'read' | 'highlight' | 'underline' | 'pen' | 'snip';

export interface PointerGateInput {
  pointerType: string;
  tool: AnnotationPointerTool;
  palmRejectionEnabled: boolean;
  lastStylusSeenAt: number;
  nowMs: number;
  contactWidth?: number;
  contactHeight?: number;
}

export interface PointerGateDecision {
  accept: boolean;
  isStylus: boolean;
  autoInk: boolean;
  reason?: 'read_mode' | 'palm_contact' | 'palm_rejection' | 'recent_stylus';
}

const PALM_CONTACT_THRESHOLD_PX = 28;
const STYLUS_PALM_GUARD_WINDOW_MS = 2200;

/**
 * Deterministic Stylus & Palm Rejection gate for PDF annotation input:
 * - Active stylus (`pointerType === 'pen'`) is ALWAYS accepted and can trigger
 *   instant Auto-Ink even while in `read` mode.
 * - Large-area palm touches (`width > 28px || height > 28px`) are always rejected.
 * - When Palm Rejection is enabled (or within 2.2s of active stylus input),
 *   finger touches are ignored by the drawing layer so fingers scroll/pinch safely.
 */
export function shouldAcceptAnnotationPointer(input: PointerGateInput): PointerGateDecision {
  const isStylus = input.pointerType === 'pen';
  const isTouch = input.pointerType === 'touch';

  if (isStylus) {
    return {
      accept: true,
      isStylus: true,
      autoInk: input.tool === 'read',
    };
  }

  if (input.tool === 'read') {
    return {
      accept: false,
      isStylus: false,
      autoInk: false,
      reason: 'read_mode',
    };
  }

  if (isTouch) {
    const w = input.contactWidth ?? 0;
    const h = input.contactHeight ?? 0;
    if (w > PALM_CONTACT_THRESHOLD_PX || h > PALM_CONTACT_THRESHOLD_PX) {
      return {
        accept: false,
        isStylus: false,
        autoInk: false,
        reason: 'palm_contact',
      };
    }

    if (input.palmRejectionEnabled) {
      return {
        accept: false,
        isStylus: false,
        autoInk: false,
        reason: 'palm_rejection',
      };
    }

    if (
      input.lastStylusSeenAt > 0 &&
      input.nowMs - input.lastStylusSeenAt < STYLUS_PALM_GUARD_WINDOW_MS
    ) {
      return {
        accept: false,
        isStylus: false,
        autoInk: false,
        reason: 'recent_stylus',
      };
    }
  }

  return {
    accept: true,
    isStylus: false,
    autoInk: false,
  };
}
