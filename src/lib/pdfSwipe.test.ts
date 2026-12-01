import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePageSwipe } from './pdfSwipe';

test('evaluatePageSwipe detects clean left/right page flips at 100% zoom', () => {
  assert.equal(
    evaluatePageSwipe({
      deltaX: -90,
      deltaY: 12,
      durationMs: 220,
      zoom: 1,
      scrollLeft: 0,
      scrollWidth: 366,
      clientWidth: 366,
    }),
    'next'
  );

  assert.equal(
    evaluatePageSwipe({
      deltaX: 85,
      deltaY: -15,
      durationMs: 240,
      zoom: 1,
      scrollLeft: 0,
      scrollWidth: 366,
      clientWidth: 366,
    }),
    'prev'
  );
});

test('evaluatePageSwipe ignores vertical scroll, tiny drags, and slow drags', () => {
  assert.equal(
    evaluatePageSwipe({
      deltaX: -70,
      deltaY: -80,
      durationMs: 200,
      zoom: 1,
      scrollLeft: 0,
      scrollWidth: 366,
      clientWidth: 366,
    }),
    null
  );

  assert.equal(
    evaluatePageSwipe({
      deltaX: -24,
      deltaY: 2,
      durationMs: 120,
      zoom: 1,
      scrollLeft: 0,
      scrollWidth: 366,
      clientWidth: 366,
    }),
    null
  );

  assert.equal(
    evaluatePageSwipe({
      deltaX: -120,
      deltaY: 5,
      durationMs: 950,
      zoom: 1,
      scrollLeft: 0,
      scrollWidth: 366,
      clientWidth: 366,
    }),
    null
  );
});

test('evaluatePageSwipe preserves horizontal panning when zoomed in unless at scroll edge', () => {
  // Mid-pan at 200% zoom should not flip pages
  assert.equal(
    evaluatePageSwipe({
      deltaX: -100,
      deltaY: 5,
      durationMs: 180,
      zoom: 2,
      scrollLeft: 120,
      scrollWidth: 740,
      clientWidth: 370,
    }),
    null
  );

  // At right edge of 200% zoom, swipe left flips to next page
  assert.equal(
    evaluatePageSwipe({
      deltaX: -100,
      deltaY: 5,
      durationMs: 180,
      zoom: 2,
      scrollLeft: 368,
      scrollWidth: 740,
      clientWidth: 370,
    }),
    'next'
  );

  // At left edge of 200% zoom, swipe right flips to previous page
  assert.equal(
    evaluatePageSwipe({
      deltaX: 100,
      deltaY: 5,
      durationMs: 180,
      zoom: 2,
      scrollLeft: 0,
      scrollWidth: 740,
      clientWidth: 370,
    }),
    'prev'
  );
});
