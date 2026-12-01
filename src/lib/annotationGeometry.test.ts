import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeInkStrokeBounds,
  computePressureStrokeWidth,
  inkStrokeToSvgPath,
  normalizeHighlightRects,
  shouldAcceptAnnotationPointer,
  simplifyInkStroke,
} from './annotationGeometry';

test('normalizeHighlightRects merges overlapping same-line DOM selection rects into a single clean span', () => {
  const overlapping = [
    { x1: 54, y1: 680, x2: 180, y2: 694 },
    { x1: 140, y1: 681, x2: 310, y2: 695 }, // overlaps first span on same line
    { x1: 312, y1: 680, x2: 390, y2: 694 }, // tiny 2pt space gap on same line
    { x1: 54, y1: 660, x2: 240, y2: 674 },  // second line below
    { x1: 100, y1: 660, x2: 100.3, y2: 674 }, // degenerate tiny sliver
  ];

  const merged = normalizeHighlightRects(overlapping);
  assert.equal(merged.length, 2, 'Expected exactly 2 clean non-overlapping line boxes');
  assert.equal(merged[0].x1, 54);
  assert.equal(merged[0].x2, 390);
  assert.equal(merged[1].x1, 54);
  assert.equal(merged[1].x2, 240);
});

test('simplifyInkStroke decimates dense points while keeping endpoints and bounds', () => {
  const dense = [
    { x: 10, y: 20, p: 0.5 },
    { x: 10.3, y: 20.2, p: 0.5 },
    { x: 10.8, y: 20.5, p: 0.6 },
    { x: 15, y: 24, p: 0.7 },
    { x: 25, y: 30, p: 0.8 },
  ];
  const simplified = simplifyInkStroke(dense, 2.0);
  assert.equal(simplified.length, 3);
  assert.equal(simplified[0].x, 10);
  assert.equal(simplified[simplified.length - 1].x, 25);

  const bounds = computeInkStrokeBounds([simplified], 2);
  assert.ok(bounds);
  assert.equal(bounds.x1, 8);
  assert.equal(bounds.x2, 27);
  assert.equal(bounds.y1, 18);
  assert.equal(bounds.y2, 32);

  const path = inkStrokeToSvgPath(simplified, 842, 1);
  assert.ok(path.startsWith('M 10 822'));
  assert.ok(path.includes('Q '));
});

test('shouldAcceptAnnotationPointer enforces stylus auto-ink and palm rejection rules', () => {
  // Stylus in read mode -> auto-ink!
  const penInRead = shouldAcceptAnnotationPointer({
    pointerType: 'pen',
    tool: 'read',
    palmRejectionEnabled: true,
    lastStylusSeenAt: 0,
    nowMs: 10_000,
  });
  assert.equal(penInRead.accept, true);
  assert.equal(penInRead.isStylus, true);
  assert.equal(penInRead.autoInk, true);

  // Finger touch when palm rejection is ON -> rejected so finger scrolls safely
  const touchRejected = shouldAcceptAnnotationPointer({
    pointerType: 'touch',
    tool: 'pen',
    palmRejectionEnabled: true,
    lastStylusSeenAt: 0,
    nowMs: 10_000,
    contactWidth: 12,
    contactHeight: 12,
  });
  assert.equal(touchRejected.accept, false);
  assert.equal(touchRejected.reason, 'palm_rejection');

  // Large palm touch even when toggle is OFF -> rejected by contact size
  const palmRejected = shouldAcceptAnnotationPointer({
    pointerType: 'touch',
    tool: 'pen',
    palmRejectionEnabled: false,
    lastStylusSeenAt: 0,
    nowMs: 10_000,
    contactWidth: 42,
    contactHeight: 36,
  });
  assert.equal(palmRejected.accept, false);
  assert.equal(palmRejected.reason, 'palm_contact');

  // Touch right after stylus use -> smart guard rejects accidental resting palm
  const smartGuard = shouldAcceptAnnotationPointer({
    pointerType: 'touch',
    tool: 'pen',
    palmRejectionEnabled: false,
    lastStylusSeenAt: 9_000,
    nowMs: 10_000,
    contactWidth: 14,
    contactHeight: 14,
  });
  assert.equal(smartGuard.accept, false);
  assert.equal(smartGuard.reason, 'recent_stylus');

  // Normal finger touch when palm rejection is OFF and no recent stylus -> accepted
  const fingerAccepted = shouldAcceptAnnotationPointer({
    pointerType: 'touch',
    tool: 'pen',
    palmRejectionEnabled: false,
    lastStylusSeenAt: 0,
    nowMs: 10_000,
    contactWidth: 14,
    contactHeight: 14,
  });
  assert.equal(fingerAccepted.accept, true);

  // Pressure scaling works cleanly
  assert.ok(computePressureStrokeWidth(2, 1, 0.9) > computePressureStrokeWidth(2, 1, 0.2));
});
