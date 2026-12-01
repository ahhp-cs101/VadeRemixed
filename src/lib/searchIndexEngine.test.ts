import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BoundedPageTextLruCache,
  buildPageTextEntryId,
  computeUnindexedPages,
  searchPersistedBookPages,
  type IndexedPageTextEntry,
} from './searchIndexEngine';

test('BoundedPageTextLruCache enforces maxEntries and promotes MRU items on get()', () => {
  const cache = new BoundedPageTextLruCache(3, 10_000);
  cache.set('bookA', 1, 'page one');
  cache.set('bookA', 2, 'page two');
  cache.set('bookA', 3, 'page three');
  assert.equal(cache.size, 3);

  // Access page 1 so page 2 becomes the LRU victim
  assert.equal(cache.get('bookA', 1), 'page one');

  cache.set('bookA', 4, 'page four');
  assert.equal(cache.size, 3);
  assert.equal(cache.has('bookA', 2), false);
  assert.equal(cache.has('bookA', 1), true);
  assert.equal(cache.has('bookA', 3), true);
  assert.equal(cache.has('bookA', 4), true);
});

test('BoundedPageTextLruCache enforces maxTotalChars budget across multiple books', () => {
  const cache = new BoundedPageTextLruCache(100, 300);
  cache.set('miller', 1, 'a'.repeat(120));
  cache.set('miller', 2, 'b'.repeat(120));
  assert.equal(cache.size, 2);
  assert.equal(cache.charCount, 240);

  // Adding 150 chars pushes total to 390 > 300, evicting miller::1
  cache.set('marino', 1, 'c'.repeat(150));
  assert.equal(cache.has('miller', 1), false);
  assert.equal(cache.has('miller', 2), true);
  assert.equal(cache.has('marino', 1), true);
  assert.ok(cache.charCount <= 300);

  // Deleting a single book removes only its keys and reclaims charCount accurately
  cache.deleteBook('miller');
  assert.equal(cache.size, 1);
  assert.equal(cache.charCount, 150);
  assert.equal(cache.has('marino', 1), true);
});

test('searchPersistedBookPages finds late chapters well past page 180 in 1,500+ page references', () => {
  const entries: IndexedPageTextEntry[] = [
    {
      id: buildPageTextEntryId('millers', 12),
      bookId: 'millers',
      pageNumber: 12,
      text: 'Preoperative evaluation and airway grading.',
      updatedAt: 1000,
    },
    {
      id: buildPageTextEntryId('millers', 1482),
      bookId: 'millers',
      pageNumber: 1482,
      text: 'Malignant hyperthermia crisis: administer dantrolene 2.5 mg/kg IV rapid bolus.',
      updatedAt: 1000,
    },
    {
      id: buildPageTextEntryId('millers', 1510),
      bookId: 'millers',
      pageNumber: 1510,
      text: 'Post-crisis ICU monitoring after dantrolene infusion and rhabdomyolysis watch.',
      updatedAt: 1000,
    },
  ];

  const hits = searchPersistedBookPages('millers', "Miller's Anesthesia", entries, 'dantrolene');
  assert.equal(hits.length, 2);
  assert.equal(hits[0].pageNumber, 1482);
  assert.equal(hits[1].pageNumber, 1510);

  // Multi-term non-adjacent match
  const multiHits = searchPersistedBookPages(
    'millers',
    "Miller's Anesthesia",
    entries,
    'dantrolene rhabdomyolysis'
  );
  assert.equal(multiHits.length, 1);
  assert.equal(multiHits[0].pageNumber, 1510);
});

test('computeUnindexedPages returns only missing pages in ascending order', () => {
  const missing = computeUnindexedPages(6, new Set([1, 3, 5]));
  assert.deepEqual(missing, [2, 4, 6]);
  assert.deepEqual(computeUnindexedPages(3, new Set([1, 2, 3])), []);
});
