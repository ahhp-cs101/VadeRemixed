import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PdfDocumentPool, type WarmPageBitmapEntry } from './pdfDocumentPool';

function makeFakeCanvas(w = 600, h = 800): HTMLCanvasElement {
  return { width: w, height: h } as unknown as HTMLCanvasElement;
}

function makeBitmap(pageNumber: number, geometryKey = '600|1.000'): WarmPageBitmapEntry {
  return {
    pageNumber,
    geometryKey,
    canvas: makeFakeCanvas(),
    viewportWidth: 600,
    viewportHeight: 800,
    pdfWidth: 600,
    pdfHeight: 800,
    scale: 1,
    dpr: 1,
    isPreview: false,
  };
}

describe('PdfDocumentPool', () => {
  it('reuses a warm handle on repeat acquire with matching sourceKey', async () => {
    const pool = new PdfDocumentPool<{ id: string }>({ maxHandles: 3, maxBitmapsPerBook: 4 });
    let openCalls = 0;
    let destroyCalls = 0;
    const opener = async () => {
      openCalls += 1;
      return {
        pdfDoc: { id: 'doc-1' },
        destroy: async () => {
          destroyCalls += 1;
        },
      };
    };

    const first = await pool.acquire('book-a', 'idb|1000', opener);
    const second = await pool.acquire('book-a', 'idb|1000', opener);

    assert.equal(openCalls, 1);
    assert.equal(second, first);
    assert.equal(destroyCalls, 0);
  });

  it('deduplicates concurrent in-flight acquire calls for the same volume', async () => {
    const pool = new PdfDocumentPool<{ id: string }>({ maxHandles: 3 });
    let openCalls = 0;
    let resolveOpen!: (val: { pdfDoc: { id: string }; destroy: () => Promise<void> }) => void;
    const opener = () => {
      openCalls += 1;
      return new Promise<{ pdfDoc: { id: string }; destroy: () => Promise<void> }>((resolve) => {
        resolveOpen = resolve;
      });
    };

    const p1 = pool.acquire('book-a', 'idb|500', opener);
    const p2 = pool.acquire('book-a', 'idb|500', opener);

    resolveOpen({ pdfDoc: { id: 'doc-concurrent' }, destroy: async () => {} });
    const [e1, e2] = await Promise.all([p1, p2]);

    assert.equal(openCalls, 1);
    assert.equal(e1, e2);
    assert.equal(e1.pdfDoc.id, 'doc-concurrent');
  });

  it('evicts the least-recently-used handle and releases its GPU bitmaps when capacity is exceeded', async () => {
    const pool = new PdfDocumentPool<{ id: string }>({ maxHandles: 2, maxBitmapsPerBook: 4 });
    let destroyACalls = 0;
    let destroyBCalls = 0;

    await pool.acquire('book-a', 'idb|1', async () => ({
      pdfDoc: { id: 'a' },
      destroy: async () => {
        destroyACalls += 1;
      },
    }));
    const bmpA = makeBitmap(1);
    pool.putCachedBitmap('book-a', bmpA);

    await pool.acquire('book-b', 'idb|2', async () => ({
      pdfDoc: { id: 'b' },
      destroy: async () => {
        destroyBCalls += 1;
      },
    }));
    // Touch book-a so book-b becomes LRU
    assert.notEqual(pool.getEntry('book-a'), null);
    const bmpB = makeBitmap(2);
    pool.putCachedBitmap('book-b', bmpB);

    await pool.acquire('book-c', 'idb|3', async () => ({
      pdfDoc: { id: 'c' },
      destroy: async () => {},
    }));

    assert.equal(destroyBCalls, 1);
    assert.equal(destroyACalls, 0);
    assert.equal(bmpB.canvas.width, 0);
    assert.equal(bmpB.canvas.height, 0);
    assert.equal(bmpA.canvas.width, 600);
    assert.deepEqual(pool.getWarmBookIds(), ['book-a', 'book-c']);
  });

  it('enforces per-book bitmap LRU cap and zeroes evicted canvas dimensions', async () => {
    const pool = new PdfDocumentPool<{ id: string }>({ maxHandles: 2, maxBitmapsPerBook: 3 });
    await pool.acquire('book-a', 'idb|1', async () => ({
      pdfDoc: { id: 'a' },
      destroy: async () => {},
    }));

    const b1 = makeBitmap(1);
    const b2 = makeBitmap(2);
    const b3 = makeBitmap(3);
    const b4 = makeBitmap(4);

    pool.putCachedBitmap('book-a', b1);
    pool.putCachedBitmap('book-a', b2);
    pool.putCachedBitmap('book-a', b3);
    // Access page 1 to promote it to MRU -> page 2 should be evicted when page 4 is inserted
    assert.equal(pool.getCachedBitmap('book-a', 1, '600|1.000'), b1);

    pool.putCachedBitmap('book-a', b4);

    assert.equal(pool.getCachedBitmap('book-a', 2, '600|1.000'), null);
    assert.equal(b2.canvas.width, 0);
    assert.equal(b2.canvas.height, 0);
    assert.equal(pool.getCachedBitmap('book-a', 1, '600|1.000'), b1);
    assert.equal(pool.getCachedBitmap('book-a', 4, '600|1.000'), b4);
  });

  it('invalidates stale handle and bitmaps when sourceKey changes (e.g. saved annotations)', async () => {
    const pool = new PdfDocumentPool<{ id: string }>({ maxHandles: 2 });
    let destroyOldCalls = 0;

    await pool.acquire('book-a', 'idb|1000', async () => ({
      pdfDoc: { id: 'old' },
      destroy: async () => {
        destroyOldCalls += 1;
      },
    }));
    const oldBmp = makeBitmap(5);
    pool.putCachedBitmap('book-a', oldBmp);

    const updated = await pool.acquire('book-a', 'idb|1048', async () => ({
      pdfDoc: { id: 'new' },
      destroy: async () => {},
    }));

    assert.equal(destroyOldCalls, 1);
    assert.equal(oldBmp.canvas.width, 0);
    assert.equal(updated.pdfDoc.id, 'new');
    assert.equal(pool.getCachedBitmap('book-a', 5), null);
  });

  it('keeps only the active book warm on releaseInactive', async () => {
    const pool = new PdfDocumentPool<{ id: string }>({ maxHandles: 3 });
    let destroyACalls = 0;
    let destroyBCalls = 0;

    await pool.acquire('book-a', 'idb|1', async () => ({
      pdfDoc: { id: 'a' },
      destroy: async () => {
        destroyACalls += 1;
      },
    }));
    await pool.acquire('book-b', 'idb|2', async () => ({
      pdfDoc: { id: 'b' },
      destroy: async () => {
        destroyBCalls += 1;
      },
    }));

    await pool.releaseInactive('book-b');

    assert.equal(destroyACalls, 1);
    assert.equal(destroyBCalls, 0);
    assert.deepEqual(pool.getWarmBookIds(), ['book-b']);
  });
});
