import test from 'node:test';
import assert from 'node:assert/strict';
import { PagePrerenderCache } from './pagePrerenderCache';

test('PagePrerenderCache retains strictly adjacent pages, evicts distant ones, and resets on renderKey change', () => {
  const evicted: number[] = [];
  const cache = new PagePrerenderCache<{ page: number }>({
    radius: 1,
    onEvict: (entry) => evicted.push(entry.page),
  });

  const keyA = 'book1|1.00|366';
  cache.set(keyA, 5, { page: 5 }, 5);
  assert.deepEqual(cache.getAdjacentTargetsToPrerender(keyA, 5, 16), [6, 4]);

  cache.set(keyA, 6, { page: 6 }, 5);
  cache.set(keyA, 4, { page: 4 }, 5);
  assert.deepEqual(cache.getCachedPages(keyA), [4, 5, 6]);
  assert.deepEqual(cache.getAdjacentTargetsToPrerender(keyA, 5, 16), []);

  // Turn to page 6 -> page 4 is now outside radius 1 and gets evicted!
  cache.pruneAround(6);
  assert.deepEqual(cache.getCachedPages(keyA), [5, 6]);
  assert.deepEqual(evicted, [4]);
  assert.deepEqual(cache.getAdjacentTargetsToPrerender(keyA, 6, 16), [7]);

  // Zoom changes -> entire cache invalidated and evicted cleanly
  const keyB = 'book1|1.50|366';
  cache.ensureRenderKey(keyB);
  assert.equal(cache.size(), 0);
  assert.deepEqual(evicted, [4, 5, 6]);
});

test('PagePrerenderCache strictly enforces maxEntries LRU cap while protecting anchor page', () => {
  const evicted: number[] = [];
  const cache = new PagePrerenderCache<{ page: number }>({
    radius: 2,
    maxEntries: 3,
    onEvict: (entry) => evicted.push(entry.page),
  });

  const key = 'large-book|1.00|412';
  cache.set(key, 50, { page: 50 }, 50);
  cache.set(key, 51, { page: 51 }, 50);
  cache.set(key, 49, { page: 49 }, 50);
  assert.equal(cache.size(), 3);

  // Access page 51 so 49 becomes the least-recently-used non-anchor entry
  assert.equal(cache.get(key, 51)?.page, 51);

  // Inserting page 52 must evict 49 (LRU), preserving anchor 50 and MRU 51
  cache.set(key, 52, { page: 52 }, 50);
  assert.equal(cache.size(), 3);
  assert.deepEqual(cache.getCachedPages(key), [50, 51, 52]);
  assert.deepEqual(evicted, [49]);
});
