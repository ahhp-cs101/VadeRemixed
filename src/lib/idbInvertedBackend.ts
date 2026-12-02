/**
 * Lightweight IndexedDB Inverted BM25 Full-Text Search Backend.
 *
 * Runs inside the dedicated Web Worker (off the main UI thread) or in-process as fallback.
 * Reads only posting lists for query tokens and fetches only top-K matching pages—zero
 * clinical fact extraction, zero ontology overhead.
 */

import {
  applyPageLengthsToBookMeta,
  buildAutocompleteSuggestions,
  buildBm25Snippet,
  createEmptyIndexMeta,
  POSTING_FLAG_HEADING_HIT,
  POSTING_FLAG_REFERENCE_PAGE,
  prepareBm25QueryPlan,
  scorePostingsBM25,
  tokenizePageForInvertedIndex,
  type AutocompleteSuggestion,
  type Bm25SearchHit,
  type Bm25SearchResponse,
  type CompactPosting,
  type IntelligenceEngineStatus,
  type InvertedIndexMeta,
  type InvertedPostingRecord,
  type SearchBackendAdapter,
} from './invertedSearchEngine';
import {
  buildPageTextEntryId,
  type IndexedPageTextEntry,
} from './searchIndexEngine';
import {
  STORE_CONCEPT_FACTS,
  STORE_INDEX_META,
  STORE_INVERTED_POSTINGS,
  STORE_PAGE_TEXT,
  VADE_DB_NAME,
  VADE_DB_VERSION,
} from './vadeStorage';

const BACKFILL_BATCH_SIZE = 120;

export class IdbInvertedBackend implements SearchBackendAdapter {
  public readonly backendId: 'worker-idb-bm25' | 'main-idb-bm25';
  private dbPromise: Promise<IDBDatabase> | null = null;
  private metaCache: InvertedIndexMeta | null = null;
  private backfilling = false;
  private backfillProcessedPages = 0;
  private backfillTotalPages = 0;
  private onStatusChange?: (status: IntelligenceEngineStatus) => void;

  constructor(
    mode: 'worker-idb-bm25' | 'main-idb-bm25',
    onStatusChange?: (status: IntelligenceEngineStatus) => void
  ) {
    this.backendId = mode;
    this.onStatusChange = onStatusChange;
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(VADE_DB_NAME, VADE_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('pdf_blobs')) db.createObjectStore('pdf_blobs');
        if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('annotations')) {
          const s = db.createObjectStore('annotations', { keyPath: 'id' });
          s.createIndex('by_book', 'bookId', { unique: false });
        }
        if (!db.objectStoreNames.contains('cards')) db.createObjectStore('cards', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('logs')) db.createObjectStore('logs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('card_images')) db.createObjectStore('card_images');
        if (!db.objectStoreNames.contains(STORE_PAGE_TEXT)) {
          const s = db.createObjectStore(STORE_PAGE_TEXT, { keyPath: 'id' });
          s.createIndex('by_book', 'bookId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_INVERTED_POSTINGS)) {
          db.createObjectStore(STORE_INVERTED_POSTINGS, { keyPath: 'token' });
        }
        if (!db.objectStoreNames.contains(STORE_INDEX_META)) {
          db.createObjectStore(STORE_INDEX_META, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_CONCEPT_FACTS)) {
          const factStore = db.createObjectStore(STORE_CONCEPT_FACTS, { keyPath: 'id' });
          factStore.createIndex('by_book', 'bookId', { unique: false });
          factStore.createIndex('by_concept', 'conceptIds', { unique: false, multiEntry: true });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        db.onclose = () => {
          this.dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        this.dbPromise = null;
        reject(req.error ?? new Error('Failed to open Vade search index DB'));
      };
    });
    return this.dbPromise;
  }

  private async loadMeta(): Promise<InvertedIndexMeta> {
    if (this.metaCache) return this.metaCache;
    const db = await this.openDb();
    const loaded = await new Promise<InvertedIndexMeta | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_INDEX_META, 'readonly');
      const req = tx.objectStore(STORE_INDEX_META).get('global');
      req.onsuccess = () => resolve(req.result as InvertedIndexMeta | undefined);
      req.onerror = () => reject(req.error);
    });
    this.metaCache = loaded && loaded.schemaVersion === 4 ? loaded : createEmptyIndexMeta();
    return this.metaCache;
  }

  private async saveMeta(meta: InvertedIndexMeta): Promise<void> {
    this.metaCache = meta;
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_INDEX_META, 'readwrite');
      tx.objectStore(STORE_INDEX_META).put(meta);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('Failed saving inverted index metadata'));
    });
  }

  private async emitStatus(): Promise<IntelligenceEngineStatus> {
    const status = await this.getStatus();
    this.onStatusChange?.(status);
    return status;
  }

  public async getStatus(): Promise<IntelligenceEngineStatus> {
    const meta = await this.loadMeta();
    const booksEntries = Object.values(meta.books);
    const tokenizedPages = booksEntries.reduce((sum, b) => sum + b.tokenizedPageCount, 0);
    return {
      backend: this.backendId,
      ready: true,
      backfilling: this.backfilling,
      backfillProcessedPages: this.backfillProcessedPages,
      backfillTotalPages: this.backfillTotalPages,
      tokenizedPages,
      uniqueTerms: Object.keys(meta.vocabDf).length,
      indexedBooksCount: booksEntries.filter((b) => b.tokenizedPageCount > 0).length,
    };
  }

  public async indexPagesBatch(
    bookId: string,
    _bookTitle: string,
    entries: IndexedPageTextEntry[]
  ): Promise<void> {
    if (entries.length === 0) return;
    const db = await this.openDb();
    const meta = await this.loadMeta();

    let bookMeta = meta.books[bookId];
    if (!bookMeta) {
      bookMeta = {
        bookId,
        slot: meta.nextBookSlot++,
        tokenizedPageCount: 0,
        totalTokenLength: 0,
        updatedAt: Date.now(),
        pageLengths: {},
      };
      meta.books[bookId] = bookMeta;
    }
    const bookSlot = bookMeta.slot;

    const dedupedByPage = new Map<number, IndexedPageTextEntry>();
    for (const entry of entries) {
      if (!entry || entry.pageNumber < 1) continue;
      dedupedByPage.set(entry.pageNumber, entry);
    }
    if (dedupedByPage.size === 0) return;

    const batchPostings = new Map<string, CompactPosting[]>();
    const touchedPages = new Set<number>();
    const batchPageLengths = new Map<number, number>();

    for (const entry of dedupedByPage.values()) {
      touchedPages.add(entry.pageNumber);
      const out = tokenizePageForInvertedIndex(entry);
      batchPageLengths.set(entry.pageNumber, out.docLength);

      for (const [token, tf] of out.termFreqs.entries()) {
        const flags = out.flags | (out.headingTokens.has(token) ? POSTING_FLAG_HEADING_HIT : 0);
        let list = batchPostings.get(token);
        if (!list) {
          list = [];
          batchPostings.set(token, list);
        }
        list.push([bookSlot, entry.pageNumber, tf, flags]);
      }
    }

    const tokensToUpdate = Array.from(batchPostings.keys());

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_INVERTED_POSTINGS, STORE_INDEX_META], 'readwrite');
      const postStore = tx.objectStore(STORE_INVERTED_POSTINGS);
      const metaStore = tx.objectStore(STORE_INDEX_META);

      const commitMeta = () => {
        applyPageLengthsToBookMeta(meta, bookMeta, batchPageLengths);
        metaStore.put(meta);
      };

      let pending = tokensToUpdate.length;
      if (pending === 0) {
        commitMeta();
      } else {
        for (const token of tokensToUpdate) {
          const req = postStore.get(token);
          req.onsuccess = () => {
            const existing = (req.result as InvertedPostingRecord | undefined)?.postings ?? [];
            const incoming = batchPostings.get(token)!;

            const filtered = existing.filter(
              (p) => !(p[0] === bookSlot && touchedPages.has(p[1]))
            );
            for (const p of incoming) {
              filtered.push(p);
            }

            postStore.put({ token, postings: filtered } satisfies InvertedPostingRecord);
            meta.vocabDf[token] = filtered.length;

            pending -= 1;
            if (pending === 0) {
              commitMeta();
            }
          };
        }
      }

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('Inverted batch write aborted'));
    });

    this.metaCache = meta;
  }

  public async syncBackfill(
    books: Array<{ id: string; title: string }>
  ): Promise<IntelligenceEngineStatus> {
    if (this.backfilling) {
      return this.getStatus();
    }

    const db = await this.openDb();
    const meta = await this.loadMeta();
    const titleById = new Map(books.map((b) => [b.id, b.title]));

    const rawCounts = await new Promise<Record<string, number>>((resolve, reject) => {
      const counts: Record<string, number> = {};
      const tx = db.transaction(STORE_PAGE_TEXT, 'readonly');
      const idx = tx.objectStore(STORE_PAGE_TEXT).index('by_book');
      const req = idx.openKeyCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const bid = String(cursor.key);
          counts[bid] = (counts[bid] ?? 0) + 1;
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve(counts);
      tx.onerror = () => reject(tx.error);
    });

    const booksToBackfill: Array<{ bookId: string; rawCount: number }> = [];
    let totalToProcess = 0;

    for (const [bookId, rawCount] of Object.entries(rawCounts)) {
      if (rawCount <= 0) continue;
      const bm = meta.books[bookId];
      if (!bm || bm.tokenizedPageCount < rawCount) {
        booksToBackfill.push({ bookId, rawCount });
        totalToProcess += rawCount;
      }
    }

    if (booksToBackfill.length === 0) {
      return this.emitStatus();
    }

    this.backfilling = true;
    this.backfillProcessedPages = 0;
    this.backfillTotalPages = totalToProcess;
    await this.emitStatus();

    try {
      for (const { bookId } of booksToBackfill) {
        const bookTitle = titleById.get(bookId) ?? 'Textbook';
        if (meta.books[bookId]?.tokenizedPageCount) {
          await this.removeBook(bookId);
        }

        let batch: IndexedPageTextEntry[] = [];
        let lastKey: IDBValidKey | undefined;
        let hasMore = true;

        while (hasMore) {
          const chunk = await this.readPageChunkForBook(bookId, lastKey, BACKFILL_BATCH_SIZE);
          batch = chunk.entries;
          lastKey = chunk.lastPrimaryKey;
          hasMore = chunk.hasMore;

          if (batch.length > 0) {
            await this.indexPagesBatch(bookId, bookTitle, batch);
            this.backfillProcessedPages += batch.length;
            await this.emitStatus();
            await new Promise((r) => setTimeout(r, 0));
          }
        }
      }
    } finally {
      this.backfilling = false;
      this.backfillProcessedPages = 0;
      this.backfillTotalPages = 0;
    }

    return this.emitStatus();
  }

  private async readPageChunkForBook(
    bookId: string,
    afterPrimaryKey: IDBValidKey | undefined,
    limit: number
  ): Promise<{
    entries: IndexedPageTextEntry[];
    lastPrimaryKey?: IDBValidKey;
    hasMore: boolean;
  }> {
    const db = await this.openDb();
    return new Promise((resolve, reject) => {
      const entries: IndexedPageTextEntry[] = [];
      let lastPrimaryKey: IDBValidKey | undefined;
      let hasMore = false;
      let skipping = afterPrimaryKey !== undefined;

      const tx = db.transaction(STORE_PAGE_TEXT, 'readonly');
      const idx = tx.objectStore(STORE_PAGE_TEXT).index('by_book');
      const req = idx.openCursor(IDBKeyRange.only(bookId));

      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve({ entries, lastPrimaryKey, hasMore: false });
          return;
        }
        if (skipping) {
          if (cursor.primaryKey === afterPrimaryKey) {
            skipping = false;
          }
          cursor.continue();
          return;
        }
        if (entries.length >= limit) {
          hasMore = true;
          resolve({ entries, lastPrimaryKey, hasMore });
          return;
        }
        entries.push(cursor.value as IndexedPageTextEntry);
        lastPrimaryKey = cursor.primaryKey;
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
      tx.onerror = () => reject(tx.error);
    });
  }

  public async removeBook(bookId: string): Promise<void> {
    const db = await this.openDb();
    const meta = await this.loadMeta();
    const bookMeta = meta.books[bookId];

    if (!bookMeta) {
      await this.emitStatus();
      return;
    }

    const slot = bookMeta.slot;

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_INVERTED_POSTINGS, 'readwrite');
      const store = tx.objectStore(STORE_INVERTED_POSTINGS);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const rec = cursor.value as InvertedPostingRecord;
          const next = rec.postings.filter((p) => p[0] !== slot);
          if (next.length === 0) {
            cursor.delete();
            delete meta.vocabDf[rec.token];
          } else if (next.length !== rec.postings.length) {
            cursor.update({ token: rec.token, postings: next } satisfies InvertedPostingRecord);
            meta.vocabDf[rec.token] = next.length;
          }
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    meta.totalDocs = Math.max(0, meta.totalDocs - bookMeta.tokenizedPageCount);
    meta.totalTokenLength = Math.max(0, meta.totalTokenLength - bookMeta.totalTokenLength);
    delete meta.books[bookId];
    await this.saveMeta(meta);
    await this.emitStatus();
  }

  public async clearAll(): Promise<void> {
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const stores = [STORE_INVERTED_POSTINGS, STORE_INDEX_META];
      if (db.objectStoreNames.contains(STORE_CONCEPT_FACTS)) {
        stores.push(STORE_CONCEPT_FACTS);
      }
      const tx = db.transaction(stores, 'readwrite');
      tx.objectStore(STORE_INVERTED_POSTINGS).clear();
      tx.objectStore(STORE_INDEX_META).clear();
      if (db.objectStoreNames.contains(STORE_CONCEPT_FACTS)) {
        tx.objectStore(STORE_CONCEPT_FACTS).clear();
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    this.metaCache = createEmptyIndexMeta();
    await this.emitStatus();
  }

  public async autocomplete(prefix: string, limit = 7): Promise<AutocompleteSuggestion[]> {
    const meta = await this.loadMeta();
    return buildAutocompleteSuggestions(prefix, meta.vocabDf, limit);
  }

  public async searchBM25(params: {
    query: string;
    books: Array<{ id: string; title: string }>;
    scopeBookIds?: string[];
    excludeBookId?: string;
    includeReferences?: boolean;
    limit?: number;
  }): Promise<Bm25SearchResponse> {
    const start = performance.now();
    const meta = await this.loadMeta();
    const plan = prepareBm25QueryPlan(params.query, meta.vocabDf);

    if (plan.queryTokenWeights.length === 0 || meta.totalDocs === 0) {
      return {
        query: params.query,
        hits: [],
        totalMatchedDocs: 0,
        latencyMs: Math.max(0.1, Number((performance.now() - start).toFixed(1))),
        fuzzyCorrections: plan.fuzzyCorrections,
        backend: this.backendId,
      };
    }

    const db = await this.openDb();
    const postingsByToken = await new Promise<Record<string, CompactPosting[]>>(
      (resolve, reject) => {
        const out: Record<string, CompactPosting[]> = {};
        const tx = db.transaction(STORE_INVERTED_POSTINGS, 'readonly');
        const store = tx.objectStore(STORE_INVERTED_POSTINGS);
        for (const q of plan.queryTokenWeights) {
          const req = store.get(q.token);
          req.onsuccess = () => {
            const rec = req.result as InvertedPostingRecord | undefined;
            if (rec?.postings) {
              out[q.token] = rec.postings;
            }
          };
        }
        tx.oncomplete = () => resolve(out);
        tx.onerror = () => reject(tx.error);
      }
    );

    const bookBySlot = new Map<number, { id: string; title: string }>();
    const titleById = new Map(params.books.map((b) => [b.id, b.title]));
    for (const [bookId, bm] of Object.entries(meta.books)) {
      bookBySlot.set(bm.slot, { id: bookId, title: titleById.get(bookId) ?? bookId });
    }

    let allowedBookSlots: Set<number> | undefined;
    if (params.scopeBookIds && params.scopeBookIds.length > 0) {
      allowedBookSlots = new Set<number>();
      for (const bid of params.scopeBookIds) {
        const slot = meta.books[bid]?.slot;
        if (slot !== undefined) allowedBookSlots.add(slot);
      }
    }

    const excludedBookSlot = params.excludeBookId
      ? meta.books[params.excludeBookId]?.slot
      : undefined;

    const { ranked, totalMatchedDocs } = scorePostingsBM25({
      queryTokenWeights: plan.queryTokenWeights,
      postingsByToken,
      totalDocs: meta.totalDocs,
      allowedBookSlots,
      excludedBookSlot,
      includeReferences: params.includeReferences ?? false,
      limit: params.limit ?? 30,
    });

    const pageIdsToFetch = ranked.map((r) => {
      const book = bookBySlot.get(r.bookSlot);
      return buildPageTextEntryId(book?.id ?? '', r.pageNumber);
    });

    const pagesById = await new Promise<Record<string, IndexedPageTextEntry>>(
      (resolve, reject) => {
        const out: Record<string, IndexedPageTextEntry> = {};
        if (pageIdsToFetch.length === 0) {
          resolve(out);
          return;
        }
        const tx = db.transaction(STORE_PAGE_TEXT, 'readonly');
        const store = tx.objectStore(STORE_PAGE_TEXT);
        for (const id of pageIdsToFetch) {
          const req = store.get(id);
          req.onsuccess = () => {
            if (req.result) out[id] = req.result as IndexedPageTextEntry;
          };
        }
        tx.oncomplete = () => resolve(out);
        tx.onerror = () => reject(tx.error);
      }
    );

    const hits: Bm25SearchHit[] = ranked.map((r) => {
      const book = bookBySlot.get(r.bookSlot) ?? { id: 'unknown', title: 'Textbook' };
      const pageId = buildPageTextEntryId(book.id, r.pageNumber);
      const page = pagesById[pageId];
      return {
        bookId: book.id,
        bookTitle: book.title,
        pageNumber: r.pageNumber,
        score: r.score,
        matchedTerms: r.matchedTerms,
        snippet: buildBm25Snippet(page?.text ?? '', r.matchedTerms, params.query),
        isReferencePage: (r.flags & POSTING_FLAG_REFERENCE_PAGE) !== 0,
      };
    });

    return {
      query: params.query,
      hits,
      totalMatchedDocs,
      latencyMs: Math.max(0.1, Number((performance.now() - start).toFixed(1))),
      fuzzyCorrections: plan.fuzzyCorrections,
      backend: this.backendId,
    };
  }
}
