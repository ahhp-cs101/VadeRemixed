import test from 'node:test';
import assert from 'node:assert/strict';
import { computeVirtualWindow } from './virtualList';

test('computeVirtualWindow bounds rendered nodes tightly for 600-topic textbook outlines', () => {
  const top = computeVirtualWindow({
    totalCount: 600,
    itemHeight: 84,
    containerHeight: 620,
    scrollTop: 0,
    overscan: 3,
  });

  assert.equal(top.startIndex, 0);
  assert.equal(top.offsetTop, 0);
  assert.equal(top.totalHeight, 600 * 84);
  assert.ok(top.visibleCount <= 16, `expected <= 16 nodes, got ${top.visibleCount}`);

  const mid = computeVirtualWindow({
    totalCount: 600,
    itemHeight: 84,
    containerHeight: 620,
    scrollTop: 84 * 250,
    overscan: 3,
  });

  assert.equal(mid.startIndex, 247);
  assert.equal(mid.offsetTop, 247 * 84);
  assert.ok(mid.endIndex <= 263);
  assert.ok(mid.visibleCount <= 18);

  const end = computeVirtualWindow({
    totalCount: 600,
    itemHeight: 84,
    containerHeight: 620,
    scrollTop: 84 * 598,
    overscan: 3,
  });

  assert.equal(end.endIndex, 600);
  assert.ok(end.startIndex >= 590);
});

test('computeVirtualWindow handles empty lists safely', () => {
  assert.deepEqual(
    computeVirtualWindow({
      totalCount: 0,
      itemHeight: 84,
      containerHeight: 500,
      scrollTop: 0,
    }),
    {
      startIndex: 0,
      endIndex: 0,
      offsetTop: 0,
      totalHeight: 0,
      visibleCount: 0,
    }
  );
});
