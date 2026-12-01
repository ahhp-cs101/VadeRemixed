/**
 * Vade v4.1 — Native Android SQLite FTS5 SearchBackendAdapter Implementation.
 *
 * Implements the exact `SearchBackendAdapter` seam introduced in v4.0 so Android devices
 * automatically gain C-level SQLite FTS5 BM25 queries (<5ms, near-zero WebView RAM) and
 * screen-off foreground indexing, while sharing 100% of Vade's deterministic clinical ontology,
 * UK/US orthography normalization, typo correction, and verbatim Concept Dossier synthesis.
 */

import {
  detectCrossBookDiscrepancies,
  expandClinicalQueryTokens,
  extractDynamicFactsForQuery,
  findFuzzyTokenMatches,
  getActiveClinicalConcepts,
  getConceptById,
  inferClinicalFactContext,
  normalizeClinicalToken,
  resolveConceptsForQuery,
  setDynamicClinicalConcepts,
  tokenizeForInvertedIndex,
  type ClinicalConceptDefinition,
  type ClinicalFact,
  type ClinicalFactKind,
  type NormalizedNumericMeasure,
} from './clinicalOntology';
import {
  buildBm25Snippet,
  POSTING_FLAG_HAS_DOSE,
  POSTING_FLAG_HAS_RED_FLAG,
  POSTING_FLAG_HAS_THRESHOLD,
  POSTING_FLAG_REFERENCE_PAGE,
  tokenizePageForInvertedIndex,
  type AutocompleteSuggestion,
  type Bm25SearchHit,
  type Bm25SearchResponse,
  type ConceptDossier,
  type ConceptDossierBookSummary,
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
  type NativeFactRow,
  type NativeFactUpsertItem,
  type NativePageUpsertItem,
  type NativeSearchPluginInterface,
  type NativeVocabDeltaItem,
} from './nativeSearchBridge';

/**
 * Strips SQLite FTS5 syntax operators & punctuation so arbitrary clinical user queries
 * (e.g., `K+ > 5.5`, `1.5 mg/kg`, `"MH"`) never trigger an FTS5 syntax error.
 */
export function sanitizeFtsToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

/**
 * Builds a safe SQLite FTS5 `MATCH` query string from primary query token groups
 * (each group may hold an original token plus typo-corrected candidates) and optional
 * ontology synonym tokens.
 *
 * - `mode: 'strict'`: AND across primary groups (high precision).
 * - `mode: 'relaxed'`: OR across all primary + expanded clinical terms (high recall fallback).
 */
export function buildFts5MatchQuery(
  primaryGroups: string[][],
  expandedTokens: string[] = [],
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

  for (const tok of expandedTokens) {
    const clean = sanitizeFtsToken(tok);
    if (clean.length >= 3) {
      allClean.add(clean);
    }
  }

  if (mode === 'relaxed' || cleanGroups.length === 0) {
    const terms = Array.from(allClean).slice(0, 14);
    return terms.map((t) => `"${t}"*`).join(' OR ');
  }

  // Strict mode: every primary concept group must match, with synonyms folded into single-term queries
  if (cleanGroups.length === 1 && expandedTokens.length > 0) {
    const groupTerms = Array.from(
      new Set([
        ...cleanGroups[0],
        ...expandedTokens
          .map(sanitizeFtsToken)
          .filter((t) => t.length >= 3)
          .slice(0, 5),
      ])
    );
    return groupTerms.map((t) => `"${t}"*`).join(' OR ');
  }

  return cleanGroups
    .map((group) => {
      const exprs = group.slice(0, 3).map((t) => `"${t}"*`);
      return exprs.length === 1 ? exprs[0] : `(${exprs.join(' OR ')})`;
    })
    .join(' AND ');
}

/**
 * Converts a batch of raw `IndexedPageTextEntry` rows into pre-tokenized, UK/US-canonicalized
 * native SQLite FTS5 page rows, vocabulary DF deltas, and verbatim clinical facts.
 */
export function buildNativePageUpsertPayload(
  bookId: string,
  bookTitle: string,
  entries: IndexedPageTextEntry[]
): {
  pages: NativePageUpsertItem[];
  facts: NativeFactUpsertItem[];
  vocabDeltas: NativeVocabDeltaItem[];
} {
  const pages: NativePageUpsertItem[] = [];
  const facts: NativeFactUpsertItem[] = [];
  const vocabDeltaMap = new Map<string, number>();

  for (const entry of entries) {
    const tokOut = tokenizePageForInvertedIndex(entry, bookTitle);

    // Reconstruct canonical token text preserving term frequencies for SQLite FTS5 BM25
    const canonicalParts: string[] = [];
    for (const [token, tf] of tokOut.termFreqs.entries()) {
      vocabDeltaMap.set(token, (vocabDeltaMap.get(token) ?? 0) + 1);
      const safeToken = sanitizeFtsToken(token);
      if (safeToken.length < 2) continue;
      // Cap repeat emission per token to keep FTS5 index compact while preserving BM25 TF saturation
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
      hasDose: (tokOut.flags & POSTING_FLAG_HAS_DOSE) !== 0,
      hasThreshold: (tokOut.flags & POSTING_FLAG_HAS_THRESHOLD) !== 0,
      hasRedFlag: (tokOut.flags & POSTING_FLAG_HAS_RED_FLAG) !== 0,
      docLength: tokOut.docLength,
      vocabTermsText: Array.from(tokOut.termFreqs.keys()).join(' '),
    });

    for (const fact of tokOut.facts) {
      facts.push({
        id: fact.id,
        bookTitle: fact.bookTitle ?? bookTitle,
        pageNumber: fact.pageNumber,
        kind: fact.kind,
        sentence: fact.sentence,
        highlightValue: fact.highlightValue ?? null,
        route: fact.route ?? null,
        score: fact.score,
        measureJson: fact.measure ? JSON.stringify(fact.measure) : null,
        conceptTermsJson: JSON.stringify(fact.conceptTerms),
        conceptIdsJson: JSON.stringify(fact.conceptIds),
        conceptIds: fact.conceptIds,
      });
    }
  }

  const vocabDeltas: NativeVocabDeltaItem[] = Array.from(vocabDeltaMap.entries()).map(
    ([term, delta]) => ({ term, delta })
  );

  return { pages, facts, vocabDeltas };
}

export function hydrateNativeFactRow(row: NativeFactRow): ClinicalFact {
  let measure: NormalizedNumericMeasure | undefined;
  if (row.measureJson) {
    try {
      measure = JSON.parse(row.measureJson) as NormalizedNumericMeasure;
    } catch {
      measure = undefined;
    }
  }
  let conceptTerms: string[] = [];
  if (row.conceptTermsJson) {
    try {
      const parsed = JSON.parse(row.conceptTermsJson);
      if (Array.isArray(parsed)) conceptTerms = parsed;
    } catch {
      conceptTerms = [];
    }
  }
  let conceptIds: string[] = [];
  if (row.conceptIdsJson) {
    try {
      const parsed = JSON.parse(row.conceptIdsJson);
      if (Array.isArray(parsed)) conceptIds = parsed;
    } catch {
      conceptIds = [];
    }
  }

  return {
    id: row.id,
    bookId: row.bookId,
    bookTitle: row.bookTitle || undefined,
    pageNumber: row.pageNumber,
    kind: row.kind as ClinicalFactKind,
    conceptIds,
    conceptTerms,
    primaryConceptId: conceptIds[0],
    sentence: row.sentence,
    highlightValue: row.highlightValue ?? undefined,
    measure,
    route: row.route ?? undefined,
    context: inferClinicalFactContext(
      row.sentence,
      row.route ?? undefined,
      undefined,
      measure?.unitFamily
    ),
    score: row.score,
  };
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
      extractedFacts: stats.extractedFacts,
      indexedBooksCount: stats.indexedBooksCount,
    };
  }

  /**
   * Non-destructively mirrors existing IndexedDB `page_text_index` books into native Android
   * SQLite FTS5 in low-priority 120-page batches without re-reading PDFs.
   */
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
          title: 'Syncing Native FTS5 Index',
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

          // Keep progress denominator accurate if actual delta differs from estimate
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
                title: 'Syncing Native FTS5 Index',
                subtitle: `${item.title} · ${this.backfillProcessed.toLocaleString()} / ${this.backfillTotal.toLocaleString()} pp`,
                processed: this.backfillProcessed,
                total: this.backfillTotal,
              });
            }

            // Yield briefly so UI touch & scroll stay silky at 60/120fps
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
    const payload = buildNativePageUpsertPayload(bookId, bookTitle, entries);
    await this.plugin.upsertPagesBatch({
      bookId,
      bookTitle,
      pages: payload.pages,
      facts: payload.facts,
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

  public async syncDynamicConcepts(concepts: ClinicalConceptDefinition[]): Promise<void> {
    setDynamicClinicalConcepts(concepts);
  }

  private async executeSearchFts(params: {
    query: string;
    books: Array<{ id: string; title: string }>;
    scopeBookIds?: string[];
    excludeBookId?: string;
    includeReferences?: boolean;
    limit?: number;
  }): Promise<{
    response: Bm25SearchResponse;
    rawPages: Array<{
      bookId: string;
      bookTitle: string;
      pageNumber: number;
      text: string;
      isReferencePage: boolean;
    }>;
  }> {
    const start = performance.now();
    const { primaryTokens, expandedTokens, matchedConcepts, synonymNotes } =
      expandClinicalQueryTokens(params.query);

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
            const fuzzy = findFuzzyTokenMatches(tok, vocabDf, 2);
            if (fuzzy.length > 0) {
              fuzzyCorrections.push({ original: tok, corrected: fuzzy[0].token });
              for (const f of fuzzy) {
                if (!group.includes(f.token)) group.push(f.token);
                matchedTermHints.push(f.token);
              }
            }
          }
        } catch {
          // Proceed cleanly with exact token if fuzzy candidate lookup fails
        }
      }
      primaryGroups.push(group);
    }

    const strictFtsQuery = buildFts5MatchQuery(primaryGroups, expandedTokens, 'strict');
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

    // Relax AND -> OR if a multi-word query had zero exact intersection
    if (ftsRes.hits.length === 0 && (primaryGroups.length > 1 || expandedTokens.length > 0)) {
      const relaxedQuery = buildFts5MatchQuery(primaryGroups, expandedTokens, 'relaxed');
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

    const snippetTerms = Array.from(new Set([...matchedTermHints, ...expandedTokens.slice(0, 6)]));
    const hits: Bm25SearchHit[] = ftsRes.hits.map((row) => ({
      bookId: row.bookId,
      bookTitle: titleById.get(row.bookId) ?? (row.bookTitle || 'Textbook'),
      pageNumber: row.pageNumber,
      score: row.score,
      matchedTerms: snippetTerms.filter((t) => row.rawText.toLowerCase().includes(t)).slice(0, 6),
      snippet: buildBm25Snippet(row.rawText, snippetTerms, params.query),
      isReferencePage: row.isReferencePage,
      hasDose: row.hasDose,
      hasThreshold: row.hasThreshold,
      hasRedFlag: row.hasRedFlag,
    }));

    const rawPages = ftsRes.hits.map((row) => ({
      bookId: row.bookId,
      bookTitle: titleById.get(row.bookId) ?? (row.bookTitle || 'Textbook'),
      pageNumber: row.pageNumber,
      text: row.rawText,
      isReferencePage: row.isReferencePage,
    }));

    return {
      response: {
        query: params.query,
        hits,
        totalMatchedDocs: ftsRes.totalMatchedDocs,
        latencyMs: Math.max(0.1, Number((performance.now() - start).toFixed(1))),
        fuzzyCorrections,
        synonymNotes,
        matchedConcepts,
        backend: 'native-sqlite-fts5',
      },
      rawPages,
    };
  }

  public async searchBM25(params: {
    query: string;
    books: Array<{ id: string; title: string }>;
    scopeBookIds?: string[];
    excludeBookId?: string;
    includeReferences?: boolean;
    limit?: number;
  }): Promise<Bm25SearchResponse> {
    const { response } = await this.executeSearchFts(params);
    return response;
  }

  public async autocomplete(prefix: string, limit = 7): Promise<AutocompleteSuggestion[]> {
    const clean = prefix.trim().toLowerCase();
    if (clean.length < 2) return [];
    const normPrefix = normalizeClinicalToken(clean) || clean;

    const results: AutocompleteSuggestion[] = [];
    const seenLabels = new Set<string>();

    // 1. Curated + library-derived + user-custom clinical concepts first
    for (const concept of getActiveClinicalConcepts()) {
      const titleLower = concept.title.toLowerCase();
      const aliasHit = concept.aliases.some(
        (a) => a.startsWith(clean) || normalizeClinicalToken(a).startsWith(normPrefix)
      );
      if (titleLower.startsWith(clean) || titleLower.includes(` ${clean}`) || aliasHit) {
        if (!seenLabels.has(titleLower)) {
          seenLabels.add(titleLower);
          results.push({
            label: concept.title,
            kind: 'concept',
            conceptId: concept.id,
            category: concept.drugClass ?? concept.category,
          });
        }
      }
      if (results.length >= Math.min(4, limit)) break;
    }

    // 2. Native SQLite prefix vocabulary lookup (<1ms)
    if (results.length < limit) {
      try {
        const res = await this.plugin.autocompleteTerms({
          prefix: sanitizeFtsToken(normPrefix),
          limit: limit + 4,
        });
        for (const item of res.terms ?? []) {
          if (results.length >= limit) break;
          if (!seenLabels.has(item.term)) {
            seenLabels.add(item.term);
            results.push({
              label: item.term,
              kind: 'term',
              docCount: item.df,
            });
          }
        }
      } catch {
        // Return ontology matches gracefully
      }
    }

    return results;
  }

  public async getConceptDossier(params: {
    queryOrConceptId: string;
    books: Array<{ id: string; title: string }>;
  }): Promise<ConceptDossier> {
    const start = performance.now();
    const bookTitleById: Record<string, string> = {};
    for (const b of params.books) bookTitleById[b.id] = b.title;

    const directConcept = getConceptById(params.queryOrConceptId);
    let matchedConcepts = directConcept
      ? [directConcept]
      : resolveConceptsForQuery(params.queryOrConceptId);
    let primaryConcept = directConcept ?? matchedConcepts[0];

    const { response: bm25Res, rawPages } = await this.executeSearchFts({
      query: primaryConcept
        ? [primaryConcept.title, ...primaryConcept.aliases.slice(0, 2)].join(' ')
        : params.queryOrConceptId,
      books: params.books,
      includeReferences: false,
      limit: 40,
    });

    if (matchedConcepts.length === 0 && bm25Res.fuzzyCorrections.length > 0) {
      const correctedQuery = bm25Res.fuzzyCorrections.map((c) => c.corrected).join(' ');
      const resolvedFromFuzzy = resolveConceptsForQuery(correctedQuery);
      if (resolvedFromFuzzy.length > 0) {
        matchedConcepts = resolvedFromFuzzy;
        primaryConcept = matchedConcepts[0];
      }
    }

    const query = primaryConcept
      ? primaryConcept.aliases[0]
      : bm25Res.fuzzyCorrections[0]?.corrected ?? params.queryOrConceptId;
    const queryTokens = tokenizeForInvertedIndex(primaryConcept?.title ?? query);
    const conceptLookupKeys =
      matchedConcepts.length > 0
        ? matchedConcepts.map((c) => c.id)
        : queryTokens.slice(0, 2).map((t) => `term:${t}`);
    const factsRes =
      conceptLookupKeys.length > 0
        ? await this.plugin.getConceptFacts({ conceptIds: conceptLookupKeys, limit: 160 })
        : { facts: [] as NativeFactRow[] };

    const seenFactIds = new Set<string>();
    const seenSentenceKeys = new Set<string>();
    const allFacts: ClinicalFact[] = [];
    for (const row of factsRes.facts ?? []) {
      if (seenFactIds.has(row.id)) continue;
      if (!bookTitleById[row.bookId]) continue;
      seenFactIds.add(row.id);
      const hydrated = hydrateNativeFactRow(row);
      hydrated.bookTitle = bookTitleById[hydrated.bookId];
      seenSentenceKeys.add(
        `${hydrated.bookId}::${hydrated.pageNumber}::${hydrated.sentence.slice(0, 64).toLowerCase()}::${hydrated.kind}`
      );
      allFacts.push(hydrated);
    }

    // Zero-ceiling dynamic extraction on top FTS5 hit pages when outside curated concepts or sparse facts
    let focusConceptId: string | undefined = primaryConcept?.id;
    if ((matchedConcepts.length === 0 || allFacts.length < 4) && rawPages.length > 0) {
      const validRawPages = rawPages.filter((p) => Boolean(bookTitleById[p.bookId])).slice(0, 24);
      if (validRawPages.length > 0) {
        const { facts: dynamicFacts, syntheticConceptId } = extractDynamicFactsForQuery({
          query: primaryConcept?.title ?? query,
          queryTokens,
          pages: validRawPages,
          focusConceptId: primaryConcept?.id,
          maxFacts: 48,
        });
        if (!focusConceptId) focusConceptId = syntheticConceptId;

        for (const dyn of dynamicFacts) {
          const sKey = `${dyn.bookId}::${dyn.pageNumber}::${dyn.sentence.slice(0, 64).toLowerCase()}::${dyn.kind}`;
          if (seenSentenceKeys.has(sKey) || seenFactIds.has(dyn.id)) continue;
          seenSentenceKeys.add(sKey);
          seenFactIds.add(dyn.id);
          allFacts.push({
            ...dyn,
            bookTitle: bookTitleById[dyn.bookId] ?? dyn.bookTitle ?? 'Textbook',
          });
        }
      }
    }

    allFacts.sort((a, b) => b.score - a.score || a.pageNumber - b.pageNumber);

    const dosingFacts = allFacts.filter((f) => f.kind === 'dosing').slice(0, 18);
    const thresholdFacts = allFacts.filter((f) => f.kind === 'threshold').slice(0, 18);
    const contraindicationFacts = allFacts.filter((f) => f.kind === 'contraindication').slice(0, 16);
    const protocolFacts = allFacts.filter((f) => f.kind === 'protocol').slice(0, 16);
    const mechanismFacts = allFacts.filter((f) => f.kind === 'mechanism').slice(0, 12);

    const bookSummaryMap = new Map<string, ConceptDossierBookSummary>();
    const ensureBook = (bookId: string, fallbackTitle?: string) => {
      let existing = bookSummaryMap.get(bookId);
      if (!existing) {
        existing = {
          bookId,
          bookTitle: bookTitleById[bookId] ?? fallbackTitle ?? 'Textbook',
          factCount: 0,
          hitCount: 0,
          facts: [],
          topPages: [],
        };
        bookSummaryMap.set(bookId, existing);
      }
      return existing;
    };

    for (const fact of allFacts) {
      const b = ensureBook(fact.bookId, fact.bookTitle);
      b.factCount += 1;
      if (b.facts.length < 8) b.facts.push(fact);
    }

    for (const hit of bm25Res.hits) {
      if (!bookTitleById[hit.bookId]) continue;
      const b = ensureBook(hit.bookId, hit.bookTitle);
      b.hitCount += 1;
      if (b.topPages.length < 4 && !b.topPages.some((p) => p.pageNumber === hit.pageNumber)) {
        b.topPages.push({
          pageNumber: hit.pageNumber,
          snippet: hit.snippet,
          score: hit.score,
        });
      }
    }

    const bookComparisons = Array.from(bookSummaryMap.values()).sort(
      (a, b) => b.factCount * 2 + b.hitCount - (a.factCount * 2 + a.hitCount)
    );

    const discrepancies = detectCrossBookDiscrepancies(
      allFacts,
      bookTitleById,
      focusConceptId
    );

    return {
      query,
      title: primaryConcept?.title ?? params.queryOrConceptId.trim(),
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
