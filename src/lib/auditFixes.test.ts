import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNativePageUpsertPayload,
  NativeSqliteBackend,
} from './nativeSqliteBackend';
import type {
  NativeFactRow,
  NativePageUpsertItem,
  NativeSearchPluginInterface,
} from './nativeSearchBridge';
import {
  applyPageLengthsToBookMeta,
  createEmptyIndexMeta,
  InMemoryInvertedCorpus,
} from './invertedSearchEngine';
import { computeWeakTopicRadar } from './studyAnalytics';
import { computeAdaptiveStudyInsights } from './adaptiveStudyEngine';
import { getDaysUntilExam } from './rotationFocus';
import {
  parseAndValidateVadeBackup,
  streamSerializeVadeBackupToSink,
} from './backupRestore';
import { searchOnlineBookCandidates } from './bookMetadata';
import { resolveReviewQueueState } from './topicEngine';
import type { IndexedPageTextEntry } from './searchIndexEngine';
import type { StudyCard, TextbookMeta } from '../types/vade';

function createBook(id: string, title: string): TextbookMeta {
  return {
    id,
    title,
    fileName: `${id}.pdf`,
    fileSizeBytes: 1024,
    totalPages: 100,
    addedAt: 1_700_000_000_000,
    coreStartPage: 1,
    coreEndPage: 100,
    detectionMethod: 'outline',
    unsavedAnnotationCount: 0,
    nativeSafUri: `content://com.android.externalstorage/${id}.pdf`,
    nativeSafWritable: true,
    topics: [
      {
        id: `${id}_t1`,
        bookId: id,
        title: 'Airway Management',
        startPage: 1,
        endPage: 50,
        pageCount: 50,
        depth: 0,
        excluded: false,
        status: 'unread',
        readCount: 0,
      },
    ],
  };
}

describe('Audit Remediation Regression Suite', () => {
  it('delta-syncs only missing pages via getBookPageNumbers and emits vocabTermsText', async () => {
    const upsertedPageNumbers: number[][] = [];
    const pagesByBook = new Map<string, Map<number, NativePageUpsertItem>>();
    const factsById = new Map<string, NativeFactRow & { conceptIds: string[] }>();

    const plugin: NativeSearchPluginInterface = {
      async ping() {
        return { available: true, ftsModule: 'fts5', foregroundServiceSupported: true };
      },
      async getStats() {
        const bookCounts: Record<string, number> = {};
        let tokenizedPages = 0;
        for (const [bookId, m] of pagesByBook.entries()) {
          bookCounts[bookId] = m.size;
          tokenizedPages += m.size;
        }
        return {
          ftsModule: 'fts5',
          tokenizedPages,
          uniqueTerms: 10,
          extractedFacts: factsById.size,
          indexedBooksCount: Object.keys(bookCounts).length,
          bookCounts,
          foregroundIndexingActive: false,
        };
      },
      async getBookPageNumbers({ bookId }) {
        return { pageNumbers: Array.from(pagesByBook.get(bookId)?.keys() ?? []) };
      },
      async upsertPagesBatch({ bookId, pages, facts }) {
        upsertedPageNumbers.push(pages.map((p) => p.pageNumber));
        const map = pagesByBook.get(bookId) ?? new Map<number, NativePageUpsertItem>();
        pagesByBook.set(bookId, map);
        for (const p of pages) {
          assert.ok(typeof p.vocabTermsText === 'string', 'vocabTermsText should be emitted');
          map.set(p.pageNumber, p);
        }
        for (const f of facts) {
          factsById.set(f.id, { ...f, bookId });
        }
        return { ok: true };
      },
      async searchFts() {
        return { hits: [], totalMatchedDocs: 0, latencyMs: 1, ftsModule: 'fts5' };
      },
      async autocompleteTerms() {
        return { terms: [] };
      },
      async getFuzzyVocabCandidates() {
        return { hasExact: true, candidates: [] };
      },
      async getConceptFacts({ conceptIds }) {
        const set = new Set(conceptIds);
        return {
          facts: Array.from(factsById.values()).filter((f) =>
            f.conceptIds.some((id) => set.has(id))
          ),
        };
      },
      async removeBook({ bookId }) {
        pagesByBook.delete(bookId);
        return { ok: true };
      },
      async clearAll() {
        pagesByBook.clear();
        factsById.clear();
        return { ok: true };
      },
      async startForegroundIndexing() {
        return { started: true };
      },
      async updateForegroundIndexing() {},
      async stopForegroundIndexing() {},
    };

    const idbPages: IndexedPageTextEntry[] = [
      {
        id: 'miller::1',
        bookId: 'miller',
        pageNumber: 1,
        text: 'Sugammadex 16 mg/kg IV reverses rocuronium immediately.',
        updatedAt: 1000,
      },
      {
        id: 'miller::2',
        bookId: 'miller',
        pageNumber: 2,
        text: 'Dantrolene 2.5 mg/kg IV treats malignant hyperthermia.',
        updatedAt: 1000,
      },
    ];

    const backend = new NativeSqliteBackend({
      plugin,
      idbSource: {
        getIdbCountsByBook: async () => ({ miller: idbPages.length }),
        getIdbPagesForBook: async () => idbPages,
      },
    });

    await backend.syncBackfill([{ id: 'miller', title: "Miller's Anesthesia" }]);
    assert.deepEqual(upsertedPageNumbers, [[1, 2]]);

    // Passive reading adds page 3; syncBackfill must ONLY upsert page 3, NOT pages 1-2
    idbPages.push({
      id: 'miller::3',
      bookId: 'miller',
      pageNumber: 3,
      text: 'Propofol induction dose is 2 mg/kg IV.',
      updatedAt: 2000,
    });

    await backend.syncBackfill([{ id: 'miller', title: "Miller's Anesthesia" }]);
    assert.deepEqual(upsertedPageNumbers, [[1, 2], [3]]);

    // Verify getConceptDossier excludes orphaned facts for books removed from active books list
    const activeDossier = await backend.getConceptDossier({
      queryOrConceptId: 'sugammadex',
      books: [{ id: 'miller', title: "Miller's Anesthesia" }],
    });
    assert.ok(activeDossier.dosingFacts.length >= 1);

    const orphanFilteredDossier = await backend.getConceptDossier({
      queryOrConceptId: 'sugammadex',
      books: [{ id: 'other_book', title: 'Other Book' }],
    });
    assert.equal(orphanFilteredDossier.dosingFacts.length, 0);
    assert.equal(orphanFilteredDossier.bookComparisons.length, 0);
  });

  it('populates vocabTermsText in buildNativePageUpsertPayload with deduplicated terms', () => {
    const payload = buildNativePageUpsertPayload('b1', 'Test Book', [
      {
        id: 'b1::10',
        bookId: 'b1',
        pageNumber: 10,
        text: 'Sugammadex sugammadex rocuronium reversal',
        updatedAt: Date.now(),
      },
    ]);
    assert.equal(payload.pages.length, 1);
    const terms = (payload.pages[0].vocabTermsText ?? '').split(' ').filter(Boolean);
    assert.equal(new Set(terms).size, terms.length, 'vocabTermsText should be unique per page');
    assert.ok(terms.includes('sugammadex'));
  });

  it('prevents BM25 document count and token length double-counting on page overwrite', () => {
    const meta = createEmptyIndexMeta();
    const bookMeta = {
      bookId: 'b1',
      slot: 1,
      tokenizedPageCount: 0,
      totalTokenLength: 0,
      updatedAt: 0,
    };
    meta.books.b1 = bookMeta;

    const first = applyPageLengthsToBookMeta(
      meta,
      bookMeta,
      new Map([
        [1, 100],
        [2, 150],
      ]),
      1000
    );
    assert.equal(first.addedPages, 2);
    assert.equal(first.overwrittenPages.size, 0);
    assert.equal(bookMeta.tokenizedPageCount, 2);
    assert.equal(bookMeta.totalTokenLength, 250);
    assert.equal(meta.totalDocs, 2);
    assert.equal(meta.totalTokenLength, 250);

    // Re-upserting page 1 with new length 120 + new page 3 with length 80
    const second = applyPageLengthsToBookMeta(
      meta,
      bookMeta,
      new Map([
        [1, 120],
        [3, 80],
      ]),
      2000
    );
    assert.equal(second.addedPages, 1, 'only 1 net new page added');
    assert.equal(second.overwrittenPages.has(1), true);
    assert.equal(bookMeta.tokenizedPageCount, 3);
    assert.equal(bookMeta.totalTokenLength, 350);
    assert.equal(meta.totalDocs, 3);
    assert.equal(meta.totalTokenLength, 350);

    // In-memory corpus overwrite must also avoid double-counting totalDocs/totalTokenLength
    const corpus = new InMemoryInvertedCorpus();
    corpus.addPage(
      {
        id: 'b1::1',
        bookId: 'b1',
        pageNumber: 1,
        text: 'propofol fentanyl ketamine',
        updatedAt: 1000,
      },
      'Book 1'
    );
    const len1 = corpus.meta.totalTokenLength;
    assert.equal(corpus.meta.totalDocs, 1);
    corpus.addPage(
      {
        id: 'b1::1',
        bookId: 'b1',
        pageNumber: 1,
        text: 'propofol',
        updatedAt: 2000,
      },
      'Book 1'
    );
    assert.equal(corpus.meta.totalDocs, 1, 'overwriting same page must keep totalDocs = 1');
    assert.ok(
      corpus.meta.totalTokenLength < len1,
      'overwriting with shorter text must shrink totalTokenLength'
    );
  });

  it('filters deleted-book flashcards out of Weak Topic Radar and Adaptive Study Insights', () => {
    const activeBook = createBook('active_book', 'Active Textbook');
    const now = Date.now();
    const deletedBookCard: StudyCard = {
      id: 'card_deleted_book',
      bookId: 'deleted_book',
      bookTitle: 'Deleted Textbook',
      topicId: 'deleted_t1',
      topicTitle: 'Deleted Topic',
      pageNumber: 42,
      front: 'Deleted prompt?',
      back: 'Deleted answer',
      createdAt: now - 10_000,
      dueAt: now - 1000,
      stabilityDays: 0.5,
      difficulty: 8,
      reps: 1,
      lapses: 3,
    };

    const radar = computeWeakTopicRadar([deletedBookCard], [activeBook], 5);
    assert.equal(
      radar.some((item) => item.bookId === 'deleted_book'),
      false,
      'Weak Topic Radar must not emit jump-to-page entries for deleted books'
    );

    const insights = computeAdaptiveStudyInsights({
      books: [activeBook],
      cards: [deletedBookCard],
      logs: [],
      rotationFocus: { activeTag: null, examName: '', examDateIso: '' },
      now,
    });
    assert.equal(
      insights.fragileConcepts.some((item) => item.bookId === 'deleted_book'),
      false,
      'Adaptive Study Insights must not emit jump-to-page entries for deleted books'
    );
  });

  it('computes getDaysUntilExam against local calendar dates without UTC day drift', () => {
    // Same local calendar date late at night (23:30 local time)
    const lateLocalToday = new Date(2026, 10, 21, 23, 30, 0).getTime();
    assert.equal(getDaysUntilExam('2026-11-21', lateLocalToday), 0);
    assert.equal(getDaysUntilExam('2026-11-22', lateLocalToday), 1);
    assert.equal(getDaysUntilExam('2026-11-20', lateLocalToday), -1);
  });

  it('short-circuits online metadata fetches immediately when AbortSignal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('fetch should not be called');
    }) as typeof fetch;

    try {
      const results = await searchOnlineBookCandidates(
        {
          title: 'Miller Anesthesia',
          isOnline: true,
        },
        controller.signal
      );
      assert.deepEqual(results, []);
      assert.equal(fetchCalls, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('streams backups with cardImages incrementally without searchIndex and strips SAF URIs on sync packages', async () => {
    const book = createBook('b_stream', 'Streamed Textbook');
    const fakeBlob = new Blob(['png-bytes'], { type: 'image/png' });
    const chunks: Uint8Array[] = [];
    const imageProgressCalls: Array<[number, number]> = [];

    const stats = await streamSerializeVadeBackupToSink(
      {
        books: [book],
        annotations: [],
        cards: [],
        logs: [],
      },
      (chunk) => {
        chunks.push(chunk);
      },
      {
        nowMs: 1_750_000_000_000,
        stripDeviceSafFields: true,
        streamCardImages: {
          blobs: {
            img_1: fakeBlob,
            img_2: fakeBlob,
          },
          encodeBlob: async () => 'data:image/png;base64,iVBORw0KGgo=',
          onImageProgress: (done, total) => imageProgressCalls.push([done, total]),
        },
      }
    );

    assert.ok(chunks.length >= 6, 'should emit multiple incremental chunks rather than one monolith');
    assert.ok(stats.bytesWritten > 0);
    assert.equal(stats.exportedIndexPages, 0);
    assert.deepEqual(imageProgressCalls, [
      [1, 2],
      [2, 2],
    ]);

    const combined = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
    const parsed = parseAndValidateVadeBackup(combined);
    assert.equal(parsed.books.length, 1);
    assert.equal(parsed.books[0].nativeSafUri, undefined, 'stripDeviceSafFields must omit nativeSafUri');
    assert.equal(parsed.books[0].nativeSafWritable, undefined);
    assert.equal(parsed.cardImages?.img_1, 'data:image/png;base64,iVBORw0KGgo=');
    assert.equal(parsed.cardImages?.img_2, 'data:image/png;base64,iVBORw0KGgo=');
  });

  it('surfaces upcoming 10-minute learning cards for countdown and early review in resolveReviewQueueState', () => {
    const now = 1_750_000_000_000;
    const learningCard: StudyCard = {
      id: 'card_again_10m',
      bookId: 'b1',
      bookTitle: 'Miller',
      topicId: 't1',
      topicTitle: 'Airway',
      pageNumber: 5,
      front: 'Mallampati IV shows what structures?',
      back: 'Only hard palate.',
      createdAt: now - 60_000,
      dueAt: now + 10 * 60_000,
      stabilityDays: 0.25,
      difficulty: 6,
      reps: 1,
      lapses: 1,
    };

    const caughtUp = resolveReviewQueueState([learningCard], now, null);
    assert.equal(caughtUp.dueCards.length, 0);
    assert.equal(caughtUp.nextUpcomingMinutes, 10);
    assert.equal(caughtUp.nextUpcomingCard?.id, learningCard.id);
    assert.equal(caughtUp.activeCard, null);
    assert.equal(caughtUp.isEarlyReview, false);

    const earlyMode = resolveReviewQueueState([learningCard], now, learningCard.id);
    assert.equal(earlyMode.activeCard?.id, learningCard.id);
    assert.equal(earlyMode.isEarlyReview, true);

    const matured = resolveReviewQueueState([learningCard], now + 10 * 60_000, null);
    assert.equal(matured.dueCards.length, 1);
    assert.equal(matured.activeCard?.id, learningCard.id);
    assert.equal(matured.isEarlyReview, false);
  });
});
