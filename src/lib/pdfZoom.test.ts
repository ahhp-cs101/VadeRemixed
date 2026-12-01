import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampPdfZoom,
  computeFocalScrollPosition,
  computePinchZoom,
  computeSafeCanvasDpr,
  formatZoomPercent,
  MAX_PDF_ZOOM,
  MIN_PDF_ZOOM,
  stepPdfZoom,
} from './pdfZoom';

test('clampPdfZoom and stepPdfZoom respect clinical bounds and 25% steps', () => {
  assert.equal(clampPdfZoom(0.2), MIN_PDF_ZOOM);
  assert.equal(clampPdfZoom(5.5), MAX_PDF_ZOOM);
  assert.equal(clampPdfZoom(1.374), 1.37);

  assert.equal(stepPdfZoom(1.0, 'in'), 1.25);
  assert.equal(stepPdfZoom(1.0, 'out'), 0.75);
  assert.equal(stepPdfZoom(0.75, 'out'), 0.75);
  assert.equal(stepPdfZoom(3.0, 'in'), 3.0);
  // Stepping from custom pinch zoom snaps neatly
  assert.equal(stepPdfZoom(1.38, 'in'), 1.75);
  assert.equal(stepPdfZoom(1.38, 'out'), 1.0);
  assert.equal(formatZoomPercent(1.5), '150%');
});

test('computePinchZoom computes clamped target zoom and relative GPU preview scale', () => {
  const expanded = computePinchZoom(1.0, 100, 180);
  assert.equal(expanded.targetZoom, 1.8);
  assert.equal(expanded.previewScale, 1.8);

  const clampedHigh = computePinchZoom(2.0, 100, 300);
  assert.equal(clampedHigh.targetZoom, MAX_PDF_ZOOM);
  assert.equal(clampedHigh.previewScale, 1.5);

  const clampedLow = computePinchZoom(1.0, 200, 50);
  assert.equal(clampedLow.targetZoom, MIN_PDF_ZOOM);
  assert.equal(clampedLow.previewScale, 0.75);
});

test('computeFocalScrollPosition keeps the pinched reading spot anchored', () => {
  const next = computeFocalScrollPosition({
    scrollLeft: 0,
    scrollTop: 200,
    focalX: 180,
    focalY: 300,
    previousZoom: 1.0,
    nextZoom: 2.0,
  });
  assert.equal(next.scrollLeft, 180);
  assert.equal(next.scrollTop, 700);
});

test('computeSafeCanvasDpr caps extreme canvas dimensions for mobile GPU stability', () => {
  assert.equal(computeSafeCanvasDpr(400, 600, 3.0), 2.0);
  assert.equal(computeSafeCanvasDpr(400, 600, 3.0, 8_000_000, { preview: true }), 1.15);
  const capped = computeSafeCanvasDpr(2400, 3200, 3.0, 10_000_000);
  assert.ok(capped >= 1 && capped < 2.0);
  assert.ok(2400 * capped * 3200 * capped <= 10_000_001);
});
