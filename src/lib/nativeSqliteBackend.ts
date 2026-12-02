/**
 * Native Android SQLite FTS5 SearchBackendAdapter Implementation.
 *
 * Delivers C-level SQLite FTS5 BM25 queries (<5ms, near-zero WebView RAM) and screen-off
 * foreground indexing with UK/US medical spelling normalization and typo recovery—
 * without clinical fact extraction or Concept Dossier bloat.
 */

import {
  findFuzzyVocabMatches,
  normalizeSearchToken,
  tokenizeForSearchIndex,
} from './textTokenizer';
import {
  buildBm25Snippet,
  POSTING_FLAG_REFERENCE_PAGE,
  tokenizePageForInvertedIndex,
  type AutocompleteSuggestion,
  type Bm25SearchHit,
  type Bm25SearchResponse,
  type IntelligenceEngineStatus,
  type SearchBackendAdapter,
} from './invertedSearchEngine';
import type { IndexedPageTextEntry } from './searchIndexEngine';
import { getAllIndexedPageCountsByBook, getIndexedPagesForBook } from './vadeStorage';
import {
  NativeSearchPlugin,
  startNativeForegroundIndexing,
  stopNativeForegroundIndexing,
  updateNativeForegroundIndexing,
  type NativePageUpsertItem,
  type NativeSearchPluginInterface,
  type NativeVocabDeltaItem,
} from './nativeSearchBridge';

export function sanitizeFtsToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

export function buildFts5MatchQuery(
  primaryGroups: string[][],
  mode: 'strict' | 'relaxed' = 'strict'
): string {
  const cleanGroups: string[][] = [];
  const allClean = new Set<string>();

  for (const group of primaryGroups) {
    const cleaned = Array.from(
      new Set(group.map(sanitizeFtsToken).filter((t) => t.length >= 2))
    );
    if (cleaned.length > 0) {
      cleanGroups.push(cleaned);
      for (const t of cleaned) allClean.add(t);
    }
  }

  if (mode === 'relaxed' || cleanGroups.length === 0) {
    const terms = Array.from(allClean).slice(0, 14);
    return terms.map((t) => `"${t}"*`).join(' OR ');
  }

  return cleanGroups
    .map((group) => {
      const exprs = group.slice(0, 3).map((t) => `"${t}"*`);
      return exprs.length === 1 ? exprs[0] : `(${exprs.join(' OR ')})`;
    })
    .join(' AND ');
}

export function buildNativePageUpsertPayload(
  entries: IndexedPageTextEntry[]
): {
  pages: NativePageUpsertItem[];
  vocabDeltas: NativeVocabDeltaItem[];
} {
  const pages: NativePageUpsertItem[] = [];
  const vocabDeltaMap = new Map<string, number>();

  for (const entry of entries) {
    const tokOut = tokenizePageForInvertedIndex(entry);

    const canonicalParts: string[] = [];
    for (const [token, tf] of tokOut.termFreqs.entries()) {
      vocabDeltaMap.set(token, (vocabDeltaMap.get(token) ?? 0) + 1);
      const safeToken = sanitizeFtsToken(token);
      if (safeToken.length < 2) continue;
      const repeats = Math.min(tf, 6);
      for (let r = 0; r < repeats; r++) {
        canonicalParts.push(safeToken);
      }
    }

    const headingParts = Array.from(tokOut.headingTokens)
      .map(sanitizeFtsToken)
      .filter((t) => t.length >= 2);

    pages.push({
      pageNumber: entry.pageNumber,
      rawText: entry.text,
      canonicalText: canonicalParts.join(' '),
      headingText: headingParts.join(' '),
      isReferencePage: (tokOut.flags & POSTING_FLAG_REFERENCE_PAGE) !== 0,
      hasDose: false,
      hasThreshold: false,
      hasRedFlag: false,
      docLength: tokOut.docLength,
      vocabTermsText: Array.from(tokOut.termFreqs.keys()).join(' '),
    });
  }

  const vocabDeltas: NativeVocabDeltaItem[] = Array.from(vocabDeltaMap.entries()).map(
    ([term, delta]) => ({ term, delta })
  );

  return { pages, vocabDeltas };
}

export interface NativeBackfillDataSource {
  getIdbCountsByBook: () => Promise<Record<string, number>>;
  getIdbPagesForBook: (bookId: string) => Promise<IndexedPageTextEntry[]>;
}

const DEFAULT_IDB_SOURCE: NativeBackfillDataSource = {
  getIdbCountsByBook: () => getAllIndexedPageCountsByBook(),
  getIdbPagesForBook: (bookId: string) => getIndexedPagesForBook(bookId),
};

export class NativeSqliteBackend implements SearchBackendAdapter {
  public readonly backendId = 'native-sqlite-fts5' as const;

  private plugin: NativeSearchPluginInterface;
  private idbSource: NativeBackfillDataSource;
  private onStatus?: (status: IntelligenceEngineStatus) => void;
  private ftsModule: 'fts5' | 'fts4';
  private backfilling = false;
  private backfillProcessed = 0;
  private backfillTotal = 0;
  private activeBackfillPromise: Promise<IntelligenceEngineStatus> | null = null;

  constructor(options?: {
    plugin?: NativeSearchPluginInterface;
    idbSource?: NativeBackfillDataSource;
    ftsModule?: 'fts5' | 'fts4';
    onStatus?: (status: IntelligenceEngineStatus) => void;
  }) {
    this.plugin = options?.plugin ?? NativeSearchPlugin;
    this.idbSource = options?.idbSource ?? DEFAULT_IDB_SOURCE;
    this.ftsModule = options?.ftsModule ?? 'fts5';
    this.onStatus = options?.onStatus;
  }

  private async emitStatus(): Promise<IntelligenceEngineStatus> {
    const status = await this.getStatus();
    this.onStatus?.(status);
    return status;
  }

  public async getStatus(): Promise<IntelligenceEngineStatus> {
    const stats = await this.plugin.getStats();
    this.ftsModule = stats.ftsModule ?? this.ftsModule;
    return {
      backend: 'native-sqlite-fts5',
      ftsModule: this.ftsModule,
      foregroundIndexingActive: Boolean(stats.foregroundIndexingActive),
      ready: !this.backfilling,
      backfilling: this.backfilling,
      backfillProcessedPages: this.backfillProcessed,
      backfillTotalPages: this.backfillTotal,
      tokenizedPages: stats.tokenizedPages,
      uniqueTerms: stats.uniqueTerms,
      indexedBooksCount: stats.indexedBooksCount,
    };
  }

  public async syncBackfill(
    books: Array<{ id: string; title: string }>
  ): Promise<IntelligenceEngineStatus> {
    if (this.activeBackfillPromise) {
      return this.activeBackfillPromise;
    }

    this.activeBackfillPromise = (async () => {
      const [idbCounts, nativeStats] = await Promise.all([
        this.idbSource.getIdbCountsByBook(),
        this.plugin.getStats(),
      ]);

      const nativeCounts = nativeStats.bookCounts ?? {};
      const titleById = new Map(books.map((b) => [b.id, b.title]));
      const booksNeedingSync: Array<{
        bookId: string;
        title: string;
        idbCount: number;
        nativeCount: number;
        deltaEstimate: number;
      }> = [];

      for (const [bookId, idbCount] of Object.entries(idbCounts)) {
        if (idbCount <= 0) continue;
        const nativeCount = nativeCounts[bookId] ?? 0;
        if (nativeCount < idbCount) {
          booksNeedingSync.push({
            bookId,
            title: titleById.get(bookId) ?? bookId,
            idbCount,
            nativeCount,
            deltaEstimate: Math.max(1, idbCount - nativeCount),
          });
        }
      }

      if (booksNeedingSync.length === 0) {
        return this.emitStatus();
      }

      this.backfilling = true;
      this.backfillProcessed = 0;
      this.backfillTotal = booksNeedingSync.reduce((sum, b) => sum + b.deltaEstimate, 0);
      await this.emitStatus();

      const useForegroundService = this.backfillTotal >= 500;
      if (useForegroundService) {
        await startNativeForegroundIndexing({
          title: 'Syncing Search Index',
          subtitle: `0 / ${this.backfillTotal.toLocaleString()} pages synced`,
          processed: 0,
          total: this.backfillTotal,
        });
      }

      try {
        const BATCH_SIZE = 120;
        for (const item of booksNeedingSync) {
          let existingNativePages: Set<number> | null = null;
          if (item.nativeCount > 0 && typeof this.plugin.getBookPageNumbers === 'function') {
            try {
              const res = await this.plugin.getBookPageNumbers({ bookId: item.bookId });
              if (Array.isArray(res?.pageNumbers)) {
                existingNativePages = new Set(res.pageNumbers);
              }
            } catch {
              existingNativePages = null;
            }
          }

          const allPages = await this.idbSource.getIdbPagesForBook(item.bookId);
          const pagesToSync = existingNativePages
            ? allPages.filter((p) => !existingNativePages!.has(p.pageNumber))
            : allPages;

          if (pagesToSync.length === 0) continue;

          if (pagesToSync.length !== item.deltaEstimate) {
            this.backfillTotal = Math.max(
              this.backfillProcessed + pagesToSync.length,
              this.backfillTotal + (pagesToSync.length - item.deltaEstimate)
            );
          }

          for (let i = 0; i < pagesToSync.length; i += BATCH_SIZE) {
            const batch = pagesToSync.slice(i, i + BATCH_SIZE);
            await this.indexPagesBatch(item.bookId, item.title, batch);
            this.backfillProcessed += batch.length;
            await this.emitStatus();

            if (useForegroundService) {
              await updateNativeForegroundIndexing({
                title: 'Syncing Search Index',
                subtitle: `${item.title} · ${this.backfillProcessed.toLocaleString()} / ${this.backfillTotal.toLocaleString()} pp`,
                processed: this.backfillProcessed,
                total: this.backfillTotal,
              });
            }

            await new Promise((resolve) => setTimeout(resolve, 4));
          }
        }
      } finally {
        this.backfilling = false;
        if (useForegroundService) {
          await stopNativeForegroundIndexing();
        }
        this.activeBackfillPromise = null;
      }

      return this.emitStatus();
    })();

    return this.activeBackfillPromise;
  }

  public async indexPagesBatch(
    bookId: string,
    bookTitle: string,
    entries: IndexedPageTextEntry[]
  ): Promise<void> {
    if (entries.length === 0) return;
    const payload = buildNativePageUpsertPayload(entries);
    await this.plugin.upsertPagesBatch({
      bookId,
      bookTitle,
      pages: payload.pages,
      facts: [],
      vocabDeltas: payload.vocabDeltas,
    });
  }

  public async removeBook(bookId: string): Promise<void> {
    await this.plugin.removeBook({ bookId });
    await this.emitStatus();
  }

  public async clearAll(): Promise<void> {
    await this.plugin.clearAll();
    await this.emitStatus();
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
    const primaryTokens = Array.from(new Set(tokenizeForSearchIndex(params.query)));

    const fuzzyCorrections: Array<{ original: string; corrected: string }> = [];
    const primaryGroups: string[][] = [];
    const matchedTermHints: string[] = [];

    for (const tok of primaryTokens) {
      const group = [tok];
      matchedTermHints.push(tok);

      if (tok.length >= 4) {
        try {
          const candRes = await this.plugin.getFuzzyVocabCandidates({
            token: tok,
            maxLenDiff: 2,
            limit: 350,
          });
          if (!candRes.hasExact && candRes.candidates.length > 0) {
            const vocabDf: Record<string, number> = {};
            for (const c of candRes.candidates) {
              vocabDf[c.term] = c.df;
            }
            const fuzzy = findFuzzyVocabMatches(tok, vocabDf, 2);
            if (fuzzy.length > 0) {
              fuzzyCorrections.push({ original: tok, corrected: fuzzy[0] });
              for (const f of fuzzy) {
                if (!group.includes(f)) group.push(f);
                matchedTermHints.push(f);
              }
            }
          }
        } catch {
          // Proceed cleanly with exact token
        }
      }
      primaryGroups.push(group);
    }

    const strictFtsQuery = buildFts5MatchQuery(primaryGroups, 'strict');
    const titleById = new Map(params.books.map((b) => [b.id, b.title]));
    const limit = params.limit ?? 35;

    let ftsRes = strictFtsQuery
      ? await this.plugin.searchFts({
          ftsQuery: strictFtsQuery,
          scopeBookIds: params.scopeBookIds,
          excludeBookId: params.excludeBookId,
          includeReferences: params.includeReferences ?? false,
          limit,
        })
      : { hits: [], totalMatchedDocs: 0, latencyMs: 0.1, ftsModule: this.ftsModule };

    if (ftsRes.hits.length === 0 && primaryGroups.length > 1) {
      const relaxedQuery = buildFts5MatchQuery(primaryGroups, 'relaxed');
      if (relaxedQuery && relaxedQuery !== strictFtsQuery) {
        ftsRes = await this.plugin.searchFts({
          ftsQuery: relaxedQuery,
          scopeBookIds: params.scopeBookIds,
          excludeBookId: params.excludeBookId,
          includeReferences: params.includeReferences ?? false,
          limit,
        });
      }
    }

    const snippetTerms = Array.from(new Set(matchedTermHints));
    const hits: Bm25SearchHit[] = ftsRes.hits.map((row) => ({
      bookId: row.bookId,
      bookTitle: titleById.get(row.bookId) ?? (row.bookTitle || 'Textbook'),
      pageNumber: row.pageNumber,
      score: row.score,
      matchedTerms: snippetTerms.filter((t) => row.rawText.toLowerCase().includes(t)).slice(0, 6),
      snippet: buildBm25Snippet(row.rawText, snippetTerms, params.query),
      isReferencePage: row.isReferencePage,
    }));

    return {
      query: params.query,
      hits,
      totalMatchedDocs: ftsRes.totalMatchedDocs,
      latencyMs: Math.max(0.1, Number((performance.now() - start).toFixed(1))),
      fuzzyCorrections,
      backend: 'native-sqlite-fts5',
    };
  }

  public async autocomplete(prefix: string, limit = 7): Promise<AutocompleteSuggestion[]> {
    const clean = prefix.trim().toLowerCase();
    if (clean.length < 2) return [];
    const normPrefix = normalizeSearchToken(clean) || clean;

    try {
      const res = await this.plugin.autocompleteTerms({
        prefix: sanitizeFtsToken(normPrefix),
        limit,
      });
      return (res.terms ?? []).slice(0, limit).map((item) => ({
        label: item.term,
        kind: 'term' as const,
        docCount: item.df,
      }));
    } catch {
      return [];
    }
  }
}
