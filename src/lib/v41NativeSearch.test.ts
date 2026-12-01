import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFts5MatchQuery,
  buildNativePageUpsertPayload,
  hydrateNativeFactRow,
  NativeSqliteBackend,
  sanitizeFtsToken,
} from './nativeSqliteBackend';
import { resolveSearchBackendChoice } from './intelligenceClient';
import type {
  NativeFactRow,
  NativeFtsHitRow,
  NativePageUpsertItem,
  NativeSearchPluginInterface,
} from './nativeSearchBridge';
import type { IndexedPageTextEntry } from './searchIndexEngine';

/**
 * Deterministic in-memory mock of Android's NativeSearch Capacitor plugin so the full
 * v4.1 NativeSqliteBackend contract can be tested cleanly in Node.
 */
function createFakeNativeSearchPlugin(): {
  plugin: NativeSearchPluginInterface;
  upsertCallCount: () => number;
} {
  const pagesByBook = new Map<string, Map<number, NativePageUpsertItem & { bookTitle: string }>>();
  const factsById = new Map<string, NativeFactRow & { conceptIds: string[] }>();
  const vocabDf = new Map<string, number>();
  let upserts = 0;

  const plugin: NativeSearchPluginInterface = {
    async ping() {
      return { available: true, ftsModule: 'fts5', foregroundServiceSupported: true };
    },
    async getStats() {
      let tokenizedPages = 0;
      const bookCounts: Record<string, number> = {};
      for (const [bookId, map] of pagesByBook.entries()) {
        bookCounts[bookId] = map.size;
        tokenizedPages += map.size;
      }
      return {
        ftsModule: 'fts5',
        tokenizedPages,
        uniqueTerms: vocabDf.size,
        extractedFacts: factsById.size,
        indexedBooksCount: Object.values(bookCounts).filter((n) => n > 0).length,
        bookCounts,
        foregroundIndexingActive: false,
      };
    },
    async upsertPagesBatch({ bookId, bookTitle, pages, facts, vocabDeltas }) {
      upserts += 1;
      let bookMap = pagesByBook.get(bookId);
      if (!bookMap) {
        bookMap = new Map();
        pagesByBook.set(bookId, bookMap);
      }
      for (const p of pages) {
        bookMap.set(p.pageNumber, { ...p, bookTitle });
      }
      for (const v of vocabDeltas) {
        vocabDf.set(v.term, (vocabDf.get(v.term) ?? 0) + v.delta);
      }
      for (const f of facts) {
        factsById.set(f.id, {
          id: f.id,
          bookId,
          bookTitle: f.bookTitle,
          pageNumber: f.pageNumber,
          kind: f.kind,
          sentence: f.sentence,
          highlightValue: f.highlightValue,
          route: f.route,
          score: f.score,
          measureJson: f.measureJson,
          conceptTermsJson: f.conceptTermsJson,
          conceptIdsJson: f.conceptIdsJson,
          conceptIds: f.conceptIds,
        });
      }
      return { ok: true };
    },
    async searchFts({ ftsQuery, scopeBookIds, excludeBookId, includeReferences, limit = 40 }) {
      // Parse FTS5 query groups ("term"* separated by AND / OR)
      const isAnd = ftsQuery.includes(' AND ');
      const groups = (isAnd ? ftsQuery.split(' AND ') : [ftsQuery]).map((grp) => {
        const matches = grp.match(/"([a-z0-9]+)"\*/g) ?? [];
        return matches.map((m) => m.replace(/["*]/g, ''));
      });

      const hits: NativeFtsHitRow[] = [];
      for (const [bookId, bookMap] of pagesByBook.entries()) {
        if (excludeBookId && bookId === excludeBookId) continue;
        if (scopeBookIds && scopeBookIds.length > 0 && !scopeBookIds.includes(bookId)) continue;

        for (const p of bookMap.values()) {
          if (!includeReferences && p.isReferencePage) continue;
          const haystack = `${p.canonicalText} ${p.headingText}`.toLowerCase();
          const tokens = haystack.split(/\s+/);

          const matched = isAnd
            ? groups.every((alts) => alts.some((t) => tokens.some((w) => w.startsWith(t))))
            : groups.some((alts) => alts.some((t) => tokens.some((w) => w.startsWith(t))));

          if (!matched) continue;

          let score = 1.0;
          for (const alts of groups) {
            for (const t of alts) {
              if (p.headingText.includes(t)) score += 2.2;
              if (p.canonicalText.includes(t)) score += 1.0;
            }
          }
          if (p.hasDose) score *= 1.08;
          if (p.isReferencePage) score *= 0.25;

          hits.push({
            bookId,
            bookTitle: p.bookTitle,
            pageNumber: p.pageNumber,
            rawText: p.rawText,
            isReferencePage: p.isReferencePage,
            hasDose: p.hasDose,
            hasThreshold: p.hasThreshold,
            hasRedFlag: p.hasRedFlag,
            score,
          });
        }
      }

      hits.sort((a, b) => b.score - a.score || a.pageNumber - b.pageNumber);
      return {
        hits: hits.slice(0, limit),
        totalMatchedDocs: hits.length,
        latencyMs: 1.2,
        ftsModule: 'fts5',
      };
    },
    async autocompleteTerms({ prefix, limit = 10 }) {
      const terms = Array.from(vocabDf.entries())
        .filter(([term]) => term.startsWith(prefix))
        .sort((a, b) => b[1] - a[1])
        .slice(0, limit)
        .map(([term, df]) => ({ term, df }));
      return { terms };
    },
    async getFuzzyVocabCandidates({ token, maxLenDiff = 2, limit = 400 }) {
      const hasExact = vocabDf.has(token);
      if (hasExact) return { hasExact: true, candidates: [] };
      const first = token[0];
      const second = token[1] ?? first;
      const candidates = Array.from(vocabDf.entries())
        .filter(
          ([term]) =>
            Math.abs(term.length - token.length) <= maxLenDiff &&
            (term[0] === first || term[0] === second)
        )
        .sort((a, b) => b[1] - a[1])
        .slice(0, limit)
        .map(([term, df]) => ({ term, df }));
      return { hasExact: false, candidates };
    },
    async getConceptFacts({ conceptIds, limit = 160 }) {
      const set = new Set(conceptIds);
      const facts = Array.from(factsById.values())
        .filter((f) => f.conceptIds.some((id) => set.has(id)))
        .sort((a, b) => b.score - a.score || a.pageNumber - b.pageNumber)
        .slice(0, limit);
      return { facts };
    },
    async removeBook({ bookId }) {
      pagesByBook.delete(bookId);
      for (const [id, f] of factsById.entries()) {
        if (f.bookId === bookId) factsById.delete(id);
      }
      return { ok: true };
    },
    async clearAll() {
      pagesByBook.clear();
      factsById.clear();
      vocabDf.clear();
      return { ok: true };
    },
    async startForegroundIndexing() {
      return { started: true };
    },
    async updateForegroundIndexing() {
      // no-op
    },
    async stopForegroundIndexing() {
      // no-op
    },
  };

  return { plugin, upsertCallCount: () => upserts };
}

describe('Vade v4.1 — Hybrid Native Android SQLite FTS5 Backend', () => {
  it('sanitizes clinical queries cleanly so SQLite FTS5 syntax errors cannot happen', () => {
    assert.equal(sanitizeFtsToken('K+ > 5.5'), 'k55');
    assert.equal(sanitizeFtsToken('"sugammadex"*'), 'sugammadex');
    assert.equal(sanitizeFtsToken('mg/kg'), 'mgkg');

    const strict = buildFts5MatchQuery([['sugammadex'], ['rocuronium']], [], 'strict');
    assert.equal(strict, '"sugammadex"* AND "rocuronium"*');

    const withFuzzy = buildFts5MatchQuery([['suggamadex', 'sugammadex'], ['reversal']], [], 'strict');
    assert.equal(withFuzzy, '("suggamadex"* OR "sugammadex"*) AND "reversal"*');

    const relaxed = buildFts5MatchQuery([['dantrolene']], ['hyperthermia', 'ryr1'], 'relaxed');
    assert.ok(relaxed.includes('"dantrolene"*'));
    assert.ok(relaxed.includes('"hyperthermia"*'));
    assert.ok(relaxed.includes(' OR '));
  });

  it('canonicalizes UK/US medical terms and serializes clinical facts cleanly for native SQLite', () => {
    const entries: IndexedPageTextEntry[] = [
      {
        id: 'peck::88',
        bookId: 'peck',
        pageNumber: 88,
        text: 'ADRENALINE AND SUXAMETHONIUM\nGive adrenaline 10 mcg/kg IV during anaphylaxis. Suxamethonium is absolutely contraindicated in hyperkalaemia.',
        updatedAt: Date.now(),
        isReferencePage: false,
      },
    ];

    const payload = buildNativePageUpsertPayload('peck', 'Peck & Hill', entries);
    assert.equal(payload.pages.length, 1);
    assert.ok(payload.pages[0].canonicalText.includes('epinephrine'));
    assert.ok(payload.pages[0].canonicalText.includes('succinylcholine'));
    assert.ok(payload.pages[0].canonicalText.includes('hyperkalemia'));
    assert.equal(payload.pages[0].hasDose, true);
    assert.equal(payload.pages[0].hasRedFlag, true);
    assert.ok(payload.facts.length >= 1);

    const hydrated = hydrateNativeFactRow({
      ...payload.facts[0],
      bookId: 'peck',
    });
    assert.equal(hydrated.bookId, 'peck');
    assert.equal(hydrated.pageNumber, 88);
    assert.ok(hydrated.conceptIds.length >= 1);
  });

  it('executes full SearchBackendAdapter contract (backfill, typo FTS5 search, autocomplete, dossier, discrepancies)', async () => {
    const fake = createFakeNativeSearchPlugin();
    const now = Date.now();

    const idbPages: Record<string, IndexedPageTextEntry[]> = {
      miller: [
        {
          id: 'miller::420',
          bookId: 'miller',
          pageNumber: 420,
          text: 'SUGAMMADEX & BUPIVACAINE DOSING\nSugammadex 16 mg/kg IV provides immediate rescue reversal of rocuronium. For bupivacaine without epinephrine, maximum safe dose is 2 mg/kg perineurally.',
          updatedAt: now,
          isReferencePage: false,
        },
        {
          id: 'miller::980',
          bookId: 'miller',
          pageNumber: 980,
          text: 'References\n1. Schaller SJ et al. Sugammadex reversal. Anesthesiology. 2010.',
          updatedAt: now,
          isReferencePage: true,
        },
      ],
      stoelting: [
        {
          id: 'stoelting::215',
          bookId: 'stoelting',
          pageNumber: 215,
          text: 'BUPIVACAINE PHARMACOLOGY\nIn regional anesthesia, bupivacaine maximum dose is 3 mg/kg perineurally when combined with epinephrine.',
          updatedAt: now,
          isReferencePage: false,
        },
      ],
    };

    const books = [
      { id: 'miller', title: "Miller's Anesthesia" },
      { id: 'stoelting', title: 'Stoelting Pharmacology' },
    ];

    const backend = new NativeSqliteBackend({
      plugin: fake.plugin,
      idbSource: {
        getIdbCountsByBook: async () => ({ miller: 2, stoelting: 1 }),
        getIdbPagesForBook: async (bookId) => idbPages[bookId] ?? [],
      },
    });

    // 1. Incremental backfill syncs missing books once and skips on repeat call
    const st1 = await backend.syncBackfill(books);
    assert.equal(st1.backend, 'native-sqlite-fts5');
    assert.equal(st1.ftsModule, 'fts5');
    assert.equal(st1.tokenizedPages, 3);
    assert.equal(st1.indexedBooksCount, 2);
    const upsertsAfterFirst = fake.upsertCallCount();
    assert.equal(upsertsAfterFirst, 2);

    await backend.syncBackfill(books);
    assert.equal(fake.upsertCallCount(), upsertsAfterFirst, 'second syncBackfill should be a no-op');

    // 2. Typo-tolerant FTS5 search excludes reference pages by default
    const searchRes = await backend.searchBM25({
      query: 'suggamadex rocuronium',
      books,
      includeReferences: false,
    });
    assert.equal(searchRes.backend, 'native-sqlite-fts5');
    assert.ok(searchRes.fuzzyCorrections.some((c) => c.corrected === 'sugammadex'));
    assert.equal(searchRes.hits.length, 1);
    assert.equal(searchRes.hits[0].pageNumber, 420);

    // 3. Autocomplete merges ontology concepts and native SQLite terms
    const ac = await backend.autocomplete('sugam', 6);
    assert.ok(ac.some((s) => s.label.toLowerCase().includes('sugammadex')));

    // 4. Concept Dossier pulls native SQLite facts and flags cross-book numerical discrepancies
    const dossier = await backend.getConceptDossier({
      queryOrConceptId: 'bupivacaine',
      books,
    });
    assert.ok(dossier.dosingFacts.length >= 2);
    assert.ok(dossier.discrepancies.length >= 1, 'should detect 2 mg/kg vs 3 mg/kg discrepancy');
    assert.equal(dossier.discrepancies[0].unitFamily, 'mg/kg');

    // 4b. Misspelled Concept Dossier query upgrades via fuzzy correction to canonical concept & facts
    const typoDossier = await backend.getConceptDossier({
      queryOrConceptId: 'suggamadex',
      books,
    });
    assert.equal(typoDossier.title.toLowerCase(), 'sugammadex');
    assert.ok(typoDossier.dosingFacts.length >= 1, 'should populate sugammadex dosing facts after typo upgrade');

    // 5. Remove book & clearAll clean native SQLite state accurately
    await backend.removeBook('stoelting');
    const stAfterRemove = await backend.getStatus();
    assert.equal(stAfterRemove.tokenizedPages, 2);

    await backend.clearAll();
    const stAfterClear = await backend.getStatus();
    assert.equal(stAfterClear.tokenizedPages, 0);
  });

  it('selects Native SQLite FTS5 on Android when available and falls back cleanly on Web/older APKs', () => {
    assert.equal(
      resolveSearchBackendChoice({
        isAndroidNative: true,
        nativePluginAvailable: true,
        hasWebWorker: true,
      }),
      'native-sqlite-fts5'
    );
    assert.equal(
      resolveSearchBackendChoice({
        isAndroidNative: true,
        nativePluginAvailable: false,
        hasWebWorker: true,
      }),
      'worker-idb-bm25'
    );
    assert.equal(
      resolveSearchBackendChoice({
        isAndroidNative: false,
        nativePluginAvailable: true,
        hasWebWorker: true,
      }),
      'worker-idb-bm25'
    );
    assert.equal(
      resolveSearchBackendChoice({
        isAndroidNative: false,
        nativePluginAvailable: false,
        hasWebWorker: false,
      }),
      'main-idb-bm25'
    );
  });
});
