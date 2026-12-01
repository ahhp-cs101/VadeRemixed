import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildScale1ViewportFromBox,
  canonicalPointToRawPdf,
  canonicalRectToRawPdfQuad,
  canonicalRectToRawPdfRect,
  canonicalStrokeToRawPdf,
  extractCanonicalPositionedTextItems,
  normalizePdfRotation,
  rawPdfPointToCanonical,
  rawPdfQuadToCanonical,
  rawPdfRectToCanonical,
  rawPdfTextItemToCanonicalBox,
} from './pdfCoordinateTransform';

function assertClose(actual: number, expected: number, eps = 1e-4) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `Expected ${actual} to be within ${eps} of ${expected}`
  );
}

test('pdfCoordinateTransform: round-trips points, rects, quads, and strokes across CropBox offsets and all 4 rotations', () => {
  const cropBox = { x: 48, y: 72, width: 500, height: 688 };
  const rotations: Array<0 | 90 | 180 | 270> = [0, 90, 180, 270];

  for (const rot of rotations) {
    const vp = buildScale1ViewportFromBox(cropBox, rot);
    if (rot === 90 || rot === 270) {
      assert.equal(vp.width, 688);
      assert.equal(vp.height, 500);
    } else {
      assert.equal(vp.width, 500);
      assert.equal(vp.height, 688);
    }

    // Point round-trip
    const canonicalPt = { x: 125.5, y: 310.25 };
    const rawPt = canonicalPointToRawPdf(vp, canonicalPt.x, canonicalPt.y);
    const backPt = rawPdfPointToCanonical(vp, rawPt.x, rawPt.y);
    assertClose(backPt.x, canonicalPt.x);
    assertClose(backPt.y, canonicalPt.y);

    // Rect -> Quad -> Canonical round-trip
    const canonicalRect = { x1: 60, y1: 180, x2: 240, y2: 205 };
    const rawQuad = canonicalRectToRawPdfQuad(vp, canonicalRect);
    const backFromQuad = rawPdfQuadToCanonical(vp, rawQuad);
    assertClose(backFromQuad.x1, canonicalRect.x1);
    assertClose(backFromQuad.y1, canonicalRect.y1);
    assertClose(backFromQuad.x2, canonicalRect.x2);
    assertClose(backFromQuad.y2, canonicalRect.y2);

    // Rect -> Raw Rect -> Canonical round-trip
    const rawRect = canonicalRectToRawPdfRect(vp, canonicalRect);
    const backFromRect = rawPdfRectToCanonical(vp, rawRect);
    assertClose(backFromRect.x1, canonicalRect.x1);
    assertClose(backFromRect.y1, canonicalRect.y1);
    assertClose(backFromRect.x2, canonicalRect.x2);
    assertClose(backFromRect.y2, canonicalRect.y2);

    // Ink stroke round-trip
    const stroke = [
      { x: 40, y: 120 },
      { x: 110, y: 140 },
      { x: 180, y: 165 },
    ];
    const rawStroke = canonicalStrokeToRawPdf(vp, stroke);
    const backStroke = rawStroke.map((p) => rawPdfPointToCanonical(vp, p.x, p.y));
    stroke.forEach((orig, idx) => {
      assertClose(backStroke[idx].x, orig.x);
      assertClose(backStroke[idx].y, orig.y);
    });
  }
});

test('pdfCoordinateTransform: shifts text items by CropBox origin and rotates 90-degree landscape pages into canonical Vade space', () => {
  // Cropped journal reprint: MediaBox [0,0,612,792], CropBox [48,72,548,760] -> width 500, height 688
  const croppedVp = buildScale1ViewportFromBox({ x: 48, y: 72, width: 500, height: 688 }, 0);
  const croppedBox = rawPdfTextItemToCanonicalBox(croppedVp, {
    str: 'Propofol',
    transform: [12, 0, 0, 12, 108, 600],
    width: 48,
    height: 12,
  });
  // Raw x=108 shifted by CropBox x=48 -> canonical x1 = 60, x2 = 108
  assertClose(croppedBox.x1, 60);
  assertClose(croppedBox.x2, 108);
  // Raw y=600 shifted by CropBox y=72 -> baseline at 528, descent 2.4 -> 525.6, ascent 11.4 -> 539.4
  assertClose(croppedBox.y1, 528 - 12 * 0.2);
  assertClose(croppedBox.y2, 528 + 12 * 0.95);

  // Landscape table rotated 90 degrees clockwise: MediaBox [0,0,612,792], /Rotate 90 -> visible 792x612
  const rot90Vp = buildScale1ViewportFromBox({ x: 0, y: 0, width: 612, height: 792 }, 90);
  const extracted = extractCanonicalPositionedTextItems(rot90Vp, [
    {
      str: 'Dosage',
      // Text laid out along raw +Y (so after 90° CW rotation it reads horizontally left-to-right!)
      transform: [0, 12, -12, 0, 100, 200],
      width: 42,
      height: 12,
    },
  ]);
  assert.equal(extracted.length, 1);
  // Under 90° CW: canonical x = raw y, canonical y = 612 - raw x
  assertClose(extracted[0].x1, 200);
  assertClose(extracted[0].x2, 242);
  assertClose(extracted[0].y1, 612 - 100 - 12 * 0.2);
  assertClose(extracted[0].y2, 612 - 100 + 12 * 0.95);
});

test('normalizePdfRotation normalizes arbitrary and negative angles cleanly', () => {
  assert.equal(normalizePdfRotation(0), 0);
  assert.equal(normalizePdfRotation(90), 90);
  assert.equal(normalizePdfRotation(180), 180);
  assert.equal(normalizePdfRotation(270), 270);
  assert.equal(normalizePdfRotation(360), 0);
  assert.equal(normalizePdfRotation(-90), 270);
  assert.equal(normalizePdfRotation(45), 0);
  assert.equal(normalizePdfRotation(undefined), 0);
});
