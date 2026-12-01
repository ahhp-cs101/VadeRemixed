/**
 * Vade v4.0 — IndexedDB v4 Inverted BM25 & Concept Dossier Backend.
 *
 * Runs identically inside the Dedicated Intelligence Web Worker (off the UI main thread)
 * OR in-process as an automatic fallback when Web Workers are unavailable.
 *
 * Performance Architecture:
 * - Reads ONLY posting lists for the 1–5 query tokens (never scans 30,000 raw pages).
 * - Fetches ONLY the top-K matching `page_text_index` rows after BM25F ranking.
 * - Backfills already-indexed v3 books in low-priority 120-page batches without re-reading PDFs.
 */

import {
  detectCrossBookDiscrepancies,
  extractDynamicFactsForQuery,
  getConceptById,
  resolveConceptsForQuery,
  setDynamicClinicalConcepts,
  tokenizeForInvertedIndex,
  type ClinicalConceptDefinition,
  type ClinicalFact,
} from './clinicalOntology';
import {
  applyPageLengthsToBookMeta,
  buildAutocompleteSuggestions,
  buildBm25Snippet,
  createEmptyIndexMeta,
  POSTING_FLAG_HAS_DOSE,
  POSTING_FLAG_HAS_RED_FLAG,
  POSTING_FLAG_HAS_THRESHOLD,
  POSTING_FLAG_HEADING_HIT,
  POSTING_FLAG_REFERENCE_PAGE,
  prepareBm25QueryPlan,
  scorePostingsBM25,
  tokenizePageForInvertedIndex,
  type AutocompleteSuggestion,
  type Bm25SearchHit,
  type Bm25SearchResponse,
  type CompactPosting,
  type ConceptDossier,
  type ConceptDossierBookSummary,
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
        reject(req.error ?? new Error('Failed to open Vade v4 intelligence DB'));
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

  private async countStoredFacts(): Promise<number> {
    const db = await this.openDb();
    return new Promise<number>((resolve) => {
      const tx = db.transaction(STORE_CONCEPT_FACTS, 'readonly');
      const req = tx.objectStore(STORE_CONCEPT_FACTS).count();
      req.onsuccess = () => resolve(req.result ?? 0);
      req.onerror = () => resolve(0);
    });
  }

  private async emitStatus(): Promise<IntelligenceEngineStatus> {
    const status = await this.getStatus();
    this.onStatusChange?.(status);
    return status;
  }

  public async getStatus(): Promise<IntelligenceEngineStatus> {
    const meta = await this.loadMeta();
    const extractedFacts = await this.countStoredFacts();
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
      extractedFacts,
      indexedBooksCount: booksEntries.filter((b) => b.tokenizedPageCount > 0).length,
    };
  }

  /**
   * Incrementally tokenizes and merges a batch of pages into `inverted_postings` & `concept_facts`.
   */
  public async indexPagesBatch(
    bookId: string,
    bookTitle: string,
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

    // Deduplicate entries by pageNumber within the same batch (last entry wins)
    const dedupedByPage = new Map<number, IndexedPageTextEntry>();
    for (const entry of entries) {
      if (!entry || entry.pageNumber < 1) continue;
      dedupedByPage.set(entry.pageNumber, entry);
    }
    if (dedupedByPage.size === 0) return;

    // Accumulate posting additions per token across this batch
    const batchPostings = new Map<string, CompactPosting[]>();
    const batchFacts: ClinicalFact[] = [];
    const touchedPages = new Set<number>();
    const batchPageLengths = new Map<number, number>();
    const overwrittenPages = new Set<number>();
    const existingLengths = bookMeta.pageLengths;

    for (const entry of dedupedByPage.values()) {
      touchedPages.add(entry.pageNumber);
      if (existingLengths && typeof existingLengths[entry.pageNumber] === 'number') {
        overwrittenPages.add(entry.pageNumber);
      }
      const out = tokenizePageForInvertedIndex(entry, bookTitle);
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

      if (out.facts.length > 0) {
        batchFacts.push(...out.facts);
      }
    }

    const tokensToUpdate = Array.from(batchPostings.keys());

    // Merge into IndexedDB inside a single clean readwrite transaction
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(
        [STORE_INVERTED_POSTINGS, STORE_CONCEPT_FACTS, STORE_INDEX_META],
        'readwrite'
      );
      const postStore = tx.objectStore(STORE_INVERTED_POSTINGS);
      const factStore = tx.objectStore(STORE_CONCEPT_FACTS);
      const metaStore = tx.objectStore(STORE_INDEX_META);

      const writeBatchFacts = () => {
        for (const fact of batchFacts) {
          factStore.put(fact);
        }
      };

      if (overwrittenPages.size > 0) {
        // Delete stale facts for overwritten pages before inserting fresh ones
        const factIdx = factStore.index('by_book');
        const cursorReq = factIdx.openCursor(IDBKeyRange.only(bookId));
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            const existingFact = cursor.value as ClinicalFact;
            if (overwrittenPages.has(existingFact.pageNumber)) {
              cursor.delete();
            }
            cursor.continue();
          } else {
            writeBatchFacts();
          }
        };
      } else {
        writeBatchFacts();
      }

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

            // Replace any prior postings for (bookSlot, pageNumber) in this batch cleanly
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

  /**
   * Non-blocking incremental backfill: scans `page_text_index` counts per book and tokenizes
   * any already-indexed v3 books that are missing or behind in `inverted_postings` without
   * ever touching PDF files!
   */
  public async syncBackfill(
    books: Array<{ id: string; title: string }>
  ): Promise<IntelligenceEngineStatus> {
    if (this.backfilling) {
      return this.getStatus();
    }

    const db = await this.openDb();
    const meta = await this.loadMeta();
    const titleById = new Map(books.map((b) => [b.id, b.title]));

    // Count pages per book in `page_text_index` via fast key-only cursor (0 MB text read)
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

    // Identify books needing backfill (where raw page count differs significantly from tokenized count)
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

        // Reset this book's prior inverted entries first if partially tokenized so counts stay exact
        if (meta.books[bookId]?.tokenizedPageCount) {
          await this.removeBook(bookId);
        }

        // Stream pages for this book via cursor in 120-page batches (never loads all books at once)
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
            // Yield event loop so searches & UI RPCs interleave instantaneously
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

    // 1. Delete concept_facts for bookId
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_CONCEPT_FACTS, 'readwrite');
      const idx = tx.objectStore(STORE_CONCEPT_FACTS).index('by_book');
      const req = idx.openCursor(IDBKeyRange.only(bookId));
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    if (!bookMeta) {
      await this.emitStatus();
      return;
    }

    const slot = bookMeta.slot;

    // 2. Prune postings belonging to `slot`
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
      const tx = db.transaction(
        [STORE_INVERTED_POSTINGS, STORE_CONCEPT_FACTS, STORE_INDEX_META],
        'readwrite'
      );
      tx.objectStore(STORE_INVERTED_POSTINGS).clear();
      tx.objectStore(STORE_CONCEPT_FACTS).clear();
      tx.objectStore(STORE_INDEX_META).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    this.metaCache = createEmptyIndexMeta();
    await this.emitStatus();
  }

  public async syncDynamicConcepts(concepts: ClinicalConceptDefinition[]): Promise<void> {
    setDynamicClinicalConcepts(concepts);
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
        synonymNotes: plan.synonymNotes,
        matchedConcepts: plan.matchedConcepts,
        backend: this.backendId,
      };
    }

    // Read ONLY the posting lists for the query tokens (typically 1–8 tiny records!)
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

    // Fetch ONLY the top-K matching page texts from `page_text_index`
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
        hasDose: (r.flags & POSTING_FLAG_HAS_DOSE) !== 0,
        hasThreshold: (r.flags & POSTING_FLAG_HAS_THRESHOLD) !== 0,
        hasRedFlag: (r.flags & POSTING_FLAG_HAS_RED_FLAG) !== 0,
      };
    });

    return {
      query: params.query,
      hits,
      totalMatchedDocs,
      latencyMs: Math.max(0.1, Number((performance.now() - start).toFixed(1))),
      fuzzyCorrections: plan.fuzzyCorrections,
      synonymNotes: plan.synonymNotes,
      matchedConcepts: plan.matchedConcepts,
      backend: this.backendId,
    };
  }

  public async getConceptDossier(params: {
    queryOrConceptId: string;
    books: Array<{ id: string; title: string }>;
  }): Promise<ConceptDossier> {
    const start = performance.now();
    const bookTitleById: Record<string, string> = {};
    for (const b of params.books) bookTitleById[b.id] = b.title;

    const directConcept = getConceptById(params.queryOrConceptId);
    let matchedConcepts: ClinicalConceptDefinition[] = directConcept
      ? [directConcept]
      : resolveConceptsForQuery(params.queryOrConceptId);
    let primaryConcept = matchedConcepts[0];
    let searchQuery = primaryConcept?.title ?? params.queryOrConceptId.trim();

    // 1. Run fast BM25 search to gather top verbatim pages & resolve any typo corrections
    const bm25 = await this.searchBM25({
      query: primaryConcept
        ? [primaryConcept.title, ...primaryConcept.aliases.slice(0, 2)].join(' ')
        : searchQuery,
      books: params.books,
      includeReferences: false,
      limit: 36,
    });

    // If user typed a misspelled drug/concept (e.g. "suggamadex"), upgrade to the fuzzy-matched concept!
    if (matchedConcepts.length === 0 && bm25.fuzzyCorrections.length > 0) {
      const correctedQuery = bm25.fuzzyCorrections.map((c) => c.corrected).join(' ');
      const resolvedFromFuzzy = resolveConceptsForQuery(correctedQuery);
      if (resolvedFromFuzzy.length > 0) {
        matchedConcepts = resolvedFromFuzzy;
        primaryConcept = matchedConcepts[0];
        searchQuery = primaryConcept.title;
      } else {
        searchQuery = bm25.fuzzyCorrections[0].corrected;
      }
    }

    // 2. Read pre-extracted ClinicalFacts via the multi-entry `by_concept` index (instant!)
    //    Supports both curated/custom/library concepts AND open-vocabulary `term:<token>` keys.
    const db = await this.openDb();
    const factMap = new Map<string, ClinicalFact>();
    const queryTokens = tokenizeForInvertedIndex(searchQuery);
    const conceptLookupKeys =
      matchedConcepts.length > 0
        ? matchedConcepts.slice(0, 3).map((c) => c.id)
        : queryTokens.slice(0, 2).map((t) => `term:${t}`);

    if (conceptLookupKeys.length > 0) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_CONCEPT_FACTS, 'readonly');
        const idx = tx.objectStore(STORE_CONCEPT_FACTS).index('by_concept');
        for (const lookupKey of conceptLookupKeys) {
          const req = idx.getAll(IDBKeyRange.only(lookupKey));
          req.onsuccess = () => {
            const list = (req.result as ClinicalFact[]) ?? [];
            for (const f of list) {
              if (!bookTitleById[f.bookId]) continue;
              if (!factMap.has(f.id)) {
                factMap.set(f.id, {
                  ...f,
                  bookTitle: bookTitleById[f.bookId] ?? f.bookTitle ?? 'Textbook',
                });
              }
            }
          };
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    // 2b. Zero-ceiling dynamic extraction on top BM25 hit pages whenever ontology match is absent
    //     or pre-indexed facts are sparse (< 4), so ANY drug, condition, or specialty query works immediately.
    let focusConceptId: string | undefined = primaryConcept?.id;
    if ((matchedConcepts.length === 0 || factMap.size < 4) && bm25.hits.length > 0) {
      const topHits = bm25.hits.filter((h) => Boolean(bookTitleById[h.bookId])).slice(0, 24);
      const pageIds = topHits.map((h) => buildPageTextEntryId(h.bookId, h.pageNumber));
      const fetchedPages = await new Promise<Record<string, IndexedPageTextEntry>>((resolve) => {
        const out: Record<string, IndexedPageTextEntry> = {};
        if (pageIds.length === 0) {
          resolve(out);
          return;
        }
        const tx = db.transaction(STORE_PAGE_TEXT, 'readonly');
        const store = tx.objectStore(STORE_PAGE_TEXT);
        for (const pid of pageIds) {
          const req = store.get(pid);
          req.onsuccess = () => {
            if (req.result) out[pid] = req.result as IndexedPageTextEntry;
          };
        }
        tx.oncomplete = () => resolve(out);
        tx.onerror = () => resolve(out);
      });

      const candidatePages = topHits
        .map((h) => {
          const entry = fetchedPages[buildPageTextEntryId(h.bookId, h.pageNumber)];
          if (!entry?.text) return null;
          return {
            bookId: h.bookId,
            bookTitle: bookTitleById[h.bookId] ?? h.bookTitle,
            pageNumber: h.pageNumber,
            text: entry.text,
            isReferencePage: entry.isReferencePage,
          };
        })
        .filter((p): p is NonNullable<typeof p> => p !== null);

      if (candidatePages.length > 0) {
        const { facts: dynamicFacts, syntheticConceptId } = extractDynamicFactsForQuery({
          query: primaryConcept?.title ?? searchQuery,
          queryTokens,
          pages: candidatePages,
          focusConceptId: primaryConcept?.id,
          maxFacts: 48,
        });
        if (!focusConceptId) focusConceptId = syntheticConceptId;

        const existingKeys = new Set<string>();
        for (const existing of factMap.values()) {
          existingKeys.add(
            `${existing.bookId}::${existing.pageNumber}::${existing.sentence.slice(0, 64).toLowerCase()}::${existing.kind}`
          );
        }
        for (const dyn of dynamicFacts) {
          const dedupeKey = `${dyn.bookId}::${dyn.pageNumber}::${dyn.sentence.slice(0, 64).toLowerCase()}::${dyn.kind}`;
          if (!existingKeys.has(dedupeKey) && !factMap.has(dyn.id)) {
            existingKeys.add(dedupeKey);
            factMap.set(dyn.id, {
              ...dyn,
              bookTitle: bookTitleById[dyn.bookId] ?? dyn.bookTitle ?? 'Textbook',
            });
          }
        }
      }
    }

    const allFacts = Array.from(factMap.values())
      .filter((f) => Boolean(bookTitleById[f.bookId]))
      .sort((a, b) => b.score - a.score);

    const dosingFacts = allFacts.filter((f) => f.kind === 'dosing').slice(0, 18);
    const thresholdFacts = allFacts.filter((f) => f.kind === 'threshold').slice(0, 18);
    const contraindicationFacts = allFacts.filter((f) => f.kind === 'contraindication').slice(0, 18);
    const protocolFacts = allFacts.filter((f) => f.kind === 'protocol').slice(0, 18);
    const mechanismFacts = allFacts.filter((f) => f.kind === 'mechanism').slice(0, 16);

    // 3. Detect context-aware cross-book numerical discrepancies on doses & thresholds
    const discrepancies = detectCrossBookDiscrepancies(
      allFacts,
      bookTitleById,
      focusConceptId
    );

    // 4. Build per-textbook comparison summaries
    const bookMap = new Map<string, ConceptDossierBookSummary>();
    const ensureBook = (bookId: string): ConceptDossierBookSummary => {
      let entry = bookMap.get(bookId);
      if (!entry) {
        entry = {
          bookId,
          bookTitle: bookTitleById[bookId] ?? 'Textbook',
          factCount: 0,
          hitCount: 0,
          facts: [],
          topPages: [],
        };
        bookMap.set(bookId, entry);
      }
      return entry;
    };

    for (const f of allFacts) {
      const b = ensureBook(f.bookId);
      b.factCount += 1;
      if (b.facts.length < 6) b.facts.push(f);
    }

    for (const hit of bm25.hits) {
      const b = ensureBook(hit.bookId);
      b.hitCount += 1;
      if (b.topPages.length < 4 && !b.topPages.some((p) => p.pageNumber === hit.pageNumber)) {
        b.topPages.push({
          pageNumber: hit.pageNumber,
          snippet: hit.snippet,
          score: hit.score,
        });
      }
    }

    const bookComparisons = Array.from(bookMap.values()).sort(
      (a, b) => b.factCount * 3 + b.hitCount - (a.factCount * 3 + a.hitCount)
    );

    return {
      query: params.queryOrConceptId,
      title: primaryConcept?.title ?? searchQuery,
      concept: primaryConcept,
      matchedConcepts,
      totalFacts: allFacts.length,
      dosingFacts,
      thresholdFacts,
      contraindicationFacts,
      protocolFacts,
      mechanismFacts,
      bookComparisons,
      discrepancies,
      latencyMs: Math.max(0.1, Number((performance.now() - start).toFixed(1))),
    };
  }
}
