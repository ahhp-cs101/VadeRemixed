/**
 * Lightweight Inverted Token Index, BM25F Statistical Ranker & Pluggable SearchBackendAdapter.
 *
 * Powers instant (<25ms) full-text search across 10,000+ textbook pages with heading boosts,
 * reference-page downweighting, UK/US medical spelling normalization, and typo recovery—
 * without clinical fact extraction or ontology bloat.
 */

import {
  findFuzzyVocabMatches,
  normalizeSearchToken,
  tokenizeForSearchIndex,
} from './textTokenizer';
import type { IndexedPageTextEntry } from './searchIndexEngine';
import type { TextbookMeta } from '../types/vade';

/** Compact posting tuple stored in IndexedDB: [bookSlot, pageNumber, termFrequency, flagsBitmask] */
export type CompactPosting = [number, number, number, number];

export const POSTING_FLAG_REFERENCE_PAGE = 1 << 0;
export const POSTING_FLAG_HEADING_HIT = 1 << 4;

export interface InvertedPostingRecord {
  token: string;
  postings: CompactPosting[];
}

export interface BookIndexMetaEntry {
  bookId: string;
  slot: number;
  tokenizedPageCount: number;
  totalTokenLength: number;
  updatedAt: number;
  pageLengths?: Record<number, number>;
}

export interface InvertedIndexMeta {
  id: 'global';
  schemaVersion: number;
  nextBookSlot: number;
  totalDocs: number;
  totalTokenLength: number;
  books: Record<string, BookIndexMetaEntry>;
  vocabDf: Record<string, number>;
}

export interface PageTokenizationOutput {
  bookId: string;
  pageNumber: number;
  docLength: number;
  termFreqs: Map<string, number>;
  headingTokens: Set<string>;
  flags: number;
}

export interface Bm25SearchHit {
  bookId: string;
  bookTitle: string;
  pageNumber: number;
  score: number;
  matchedTerms: string[];
  snippet: string;
  isReferencePage: boolean;
}

export interface Bm25SearchResponse {
  query: string;
  hits: Bm25SearchHit[];
  totalMatchedDocs: number;
  latencyMs: number;
  fuzzyCorrections: Array<{ original: string; corrected: string }>;
  backend: 'worker-idb-bm25' | 'main-idb-bm25' | 'native-sqlite-fts5';
}

export interface AutocompleteSuggestion {
  label: string;
  kind: 'term';
  docCount?: number;
}

export interface IntelligenceEngineStatus {
  backend: 'worker-idb-bm25' | 'main-idb-bm25' | 'native-sqlite-fts5';
  ftsModule?: 'fts5' | 'fts4';
  foregroundIndexingActive?: boolean;
  ready: boolean;
  backfilling: boolean;
  backfillProcessedPages: number;
  backfillTotalPages: number;
  tokenizedPages: number;
  uniqueTerms: number;
  indexedBooksCount: number;
}

export interface SearchBackendAdapter {
  readonly backendId: 'worker-idb-bm25' | 'main-idb-bm25' | 'native-sqlite-fts5';
  syncBackfill(books: Array<{ id: string; title: string }>): Promise<IntelligenceEngineStatus>;
  indexPagesBatch(
    bookId: string,
    bookTitle: string,
    entries: IndexedPageTextEntry[]
  ): Promise<void>;
  removeBook(bookId: string): Promise<void>;
  clearAll(): Promise<void>;
  searchBM25(params: {
    query: string;
    books: Array<{ id: string; title: string }>;
    scopeBookIds?: string[];
    excludeBookId?: string;
    includeReferences?: boolean;
    limit?: number;
  }): Promise<Bm25SearchResponse>;
  autocomplete(prefix: string, limit?: number): Promise<AutocompleteSuggestion[]>;
  getStatus(): Promise<IntelligenceEngineStatus>;
}

export function createEmptyIndexMeta(): InvertedIndexMeta {
  return {
    id: 'global',
    schemaVersion: 4,
    nextBookSlot: 1,
    totalDocs: 0,
    totalTokenLength: 0,
    books: {},
    vocabDf: {},
  };
}

export function applyPageLengthsToBookMeta(
  meta: InvertedIndexMeta,
  bookMeta: BookIndexMetaEntry,
  batchPageLengths: Map<number, number>,
  now = Date.now()
): { addedPages: number; overwrittenPages: Set<number> } {
  if (!bookMeta.pageLengths) {
    bookMeta.pageLengths = {};
  }
  const pageLengths = bookMeta.pageLengths;
  const overwrittenPages = new Set<number>();
  let addedPages = 0;
  let deltaTokenLength = 0;

  for (const [pageNumber, docLength] of batchPageLengths.entries()) {
    const safeLen = Math.max(1, docLength);
    const prevLen = pageLengths[pageNumber];
    if (typeof prevLen === 'number') {
      overwrittenPages.add(pageNumber);
      deltaTokenLength += safeLen - prevLen;
    } else {
      addedPages += 1;
      deltaTokenLength += safeLen;
    }
    pageLengths[pageNumber] = safeLen;
  }

  bookMeta.tokenizedPageCount = Math.max(0, bookMeta.tokenizedPageCount + addedPages);
  bookMeta.totalTokenLength = Math.max(0, bookMeta.totalTokenLength + deltaTokenLength);
  bookMeta.updatedAt = now;
  meta.totalDocs = Math.max(0, meta.totalDocs + addedPages);
  meta.totalTokenLength = Math.max(0, meta.totalTokenLength + deltaTokenLength);

  return { addedPages, overwrittenPages };
}

/**
 * Tokenizes a single indexed page into term frequencies, heading tokens, and reference flag.
 */
export function tokenizePageForInvertedIndex(entry: IndexedPageTextEntry): PageTokenizationOutput {
  const text = entry.text ?? '';
  const tokens = tokenizeForSearchIndex(text);
  const termFreqs = new Map<string, number>();

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    termFreqs.set(tok, (termFreqs.get(tok) ?? 0) + 1);
  }

  const headingTokens = new Set<string>();
  const openingLines = text.split('\n').slice(0, 4);
  for (const line of openingLines) {
    const trimmed = line.trim();
    if (trimmed.length >= 3 && trimmed.length <= 95) {
      for (const t of tokenizeForSearchIndex(trimmed)) {
        headingTokens.add(t);
      }
    }
  }

  const flags = entry.isReferencePage ? POSTING_FLAG_REFERENCE_PAGE : 0;

  return {
    bookId: entry.bookId,
    pageNumber: entry.pageNumber,
    docLength: Math.max(1, tokens.length),
    termFreqs,
    headingTokens,
    flags,
  };
}

export interface Bm25RankedDoc {
  bookSlot: number;
  pageNumber: number;
  score: number;
  matchedTerms: string[];
  flags: number;
}

export function scorePostingsBM25(params: {
  queryTokenWeights: Array<{ token: string; weight: number; isPrimary: boolean }>;
  postingsByToken: Record<string, CompactPosting[]>;
  totalDocs: number;
  allowedBookSlots?: Set<number>;
  excludedBookSlot?: number;
  includeReferences?: boolean;
  limit?: number;
}): { ranked: Bm25RankedDoc[]; totalMatchedDocs: number } {
  const N = Math.max(1, params.totalDocs);
  const k1 = 1.2;
  const includeReferences = params.includeReferences ?? false;
  const limit = params.limit ?? 40;

  interface DocAccumulator {
    bookSlot: number;
    pageNumber: number;
    score: number;
    flags: number;
    matchedTerms: Set<string>;
    primaryMatches: number;
  }

  const accByDocKey = new Map<number, DocAccumulator>();

  for (const q of params.queryTokenWeights) {
    const postings = params.postingsByToken[q.token];
    if (!postings || postings.length === 0) continue;

    const df = postings.length;
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));

    for (let i = 0; i < postings.length; i++) {
      const [bookSlot, pageNumber, tf, flags] = postings[i];

      if (params.excludedBookSlot !== undefined && bookSlot === params.excludedBookSlot) continue;
      if (params.allowedBookSlots && !params.allowedBookSlots.has(bookSlot)) continue;
      if (!includeReferences && (flags & POSTING_FLAG_REFERENCE_PAGE) !== 0) continue;

      const docKey = bookSlot * 1_000_000 + pageNumber;
      let acc = accByDocKey.get(docKey);
      if (!acc) {
        acc = {
          bookSlot,
          pageNumber,
          score: 0,
          flags,
          matchedTerms: new Set<string>(),
          primaryMatches: 0,
        };
        accByDocKey.set(docKey, acc);
      }

      const tfNorm = (tf * (k1 + 1)) / (tf + k1);
      const headingBoost = (flags & POSTING_FLAG_HEADING_HIT) !== 0 ? 1.25 : 1.0;
      acc.score += idf * tfNorm * q.weight * headingBoost;
      acc.matchedTerms.add(q.token);
      if (q.isPrimary) acc.primaryMatches += 1;
      acc.flags |= flags;
    }
  }

  const primaryTokenCount = params.queryTokenWeights.filter((q) => q.isPrimary).length;
  const ranked: Bm25RankedDoc[] = [];

  for (const acc of accByDocKey.values()) {
    let finalScore = acc.score;

    if (primaryTokenCount > 1 && acc.primaryMatches > 1) {
      finalScore *= 1 + 0.28 * (acc.primaryMatches / primaryTokenCount);
    }

    if ((acc.flags & POSTING_FLAG_REFERENCE_PAGE) !== 0) {
      finalScore *= 0.25;
    }

    ranked.push({
      bookSlot: acc.bookSlot,
      pageNumber: acc.pageNumber,
      score: finalScore,
      matchedTerms: Array.from(acc.matchedTerms),
      flags: acc.flags,
    });
  }

  ranked.sort((a, b) => b.score - a.score || a.pageNumber - b.pageNumber);
  return {
    ranked: ranked.slice(0, limit),
    totalMatchedDocs: ranked.length,
  };
}

export function buildBm25Snippet(
  pageText: string,
  matchedTerms: string[],
  rawQuery: string,
  maxLen = 195
): string {
  const clean = pageText.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;

  const lower = clean.toLowerCase();
  const rawLower = rawQuery.trim().toLowerCase();

  let bestIdx = rawLower.length >= 3 ? lower.indexOf(rawLower) : -1;
  if (bestIdx < 0) {
    for (const term of matchedTerms) {
      const idx = lower.indexOf(term.toLowerCase());
      if (idx >= 0) {
        bestIdx = idx;
        break;
      }
    }
  }

  if (bestIdx < 0) {
    return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
  }

  const start = Math.max(0, bestIdx - Math.floor(maxLen * 0.32));
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

export function buildAutocompleteSuggestions(
  prefix: string,
  vocabDf: Record<string, number>,
  limit = 7
): AutocompleteSuggestion[] {
  const clean = prefix.trim().toLowerCase();
  if (clean.length < 2) return [];

  const normPrefix = normalizeSearchToken(clean) || clean;
  const termHits: Array<{ token: string; df: number }> = [];
  for (const [token, df] of Object.entries(vocabDf)) {
    if (token.startsWith(normPrefix) && token.length >= 3) {
      termHits.push({ token, df });
    }
  }
  termHits.sort((a, b) => b.df - a.df);

  return termHits.slice(0, limit).map((hit) => ({
    label: hit.token,
    kind: 'term' as const,
    docCount: hit.df,
  }));
}

export function prepareBm25QueryPlan(
  query: string,
  vocabDf: Record<string, number>
): {
  queryTokenWeights: Array<{ token: string; weight: number; isPrimary: boolean }>;
  fuzzyCorrections: Array<{ original: string; corrected: string }>;
} {
  const primaryTokens = Array.from(new Set(tokenizeForSearchIndex(query)));
  const weightsMap = new Map<string, { weight: number; isPrimary: boolean }>();
  const fuzzyCorrections: Array<{ original: string; corrected: string }> = [];

  for (const tok of primaryTokens) {
    weightsMap.set(tok, { weight: 1.0, isPrimary: true });

    if (!vocabDf[tok] && tok.length >= 4) {
      const fuzzy = findFuzzyVocabMatches(tok, vocabDf, 2);
      if (fuzzy.length > 0) {
        fuzzyCorrections.push({ original: tok, corrected: fuzzy[0] });
        for (let i = 0; i < fuzzy.length; i++) {
          const cand = fuzzy[i];
          if (!weightsMap.has(cand)) {
            weightsMap.set(cand, {
              weight: i === 0 ? 0.78 : 0.55,
              isPrimary: true,
            });
          }
        }
      }
    }
  }

  const queryTokenWeights = Array.from(weightsMap.entries()).map(([token, info]) => ({
    token,
    weight: info.weight,
    isPrimary: info.isPrimary,
  }));

  return { queryTokenWeights, fuzzyCorrections };
}

/**
 * In-memory corpus for fast unit tests and search benchmarks.
 */
export class InMemoryInvertedCorpus {
  public meta: InvertedIndexMeta = createEmptyIndexMeta();
  public postings: Record<string, CompactPosting[]> = {};
  public pages = new Map<string, IndexedPageTextEntry>();

  public addPage(entry: IndexedPageTextEntry): void {
    let bookMeta = this.meta.books[entry.bookId];
    if (!bookMeta) {
      bookMeta = {
        bookId: entry.bookId,
        slot: this.meta.nextBookSlot++,
        tokenizedPageCount: 0,
        totalTokenLength: 0,
        updatedAt: Date.now(),
      };
      this.meta.books[entry.bookId] = bookMeta;
    }

    const tokOut = tokenizePageForInvertedIndex(entry);
    const { overwrittenPages } = applyPageLengthsToBookMeta(
      this.meta,
      bookMeta,
      new Map([[entry.pageNumber, tokOut.docLength]])
    );
    this.pages.set(`${bookMeta.slot}::${entry.pageNumber}`, entry);

    if (overwrittenPages.size > 0) {
      for (const [token, list] of Object.entries(this.postings)) {
        const filtered = list.filter(
          (p) => !(p[0] === bookMeta.slot && p[1] === entry.pageNumber)
        );
        if (filtered.length === 0) {
          delete this.postings[token];
          delete this.meta.vocabDf[token];
        } else if (filtered.length !== list.length) {
          this.postings[token] = filtered;
          this.meta.vocabDf[token] = filtered.length;
        }
      }
    }

    for (const [token, tf] of tokOut.termFreqs.entries()) {
      const flags =
        tokOut.flags | (tokOut.headingTokens.has(token) ? POSTING_FLAG_HEADING_HIT : 0);
      let list = this.postings[token];
      if (!list) {
        list = [];
        this.postings[token] = list;
      }
      list.push([bookMeta.slot, entry.pageNumber, tf, flags]);
      this.meta.vocabDf[token] = list.length;
    }
  }

  public search(
    query: string,
    books: Array<Pick<TextbookMeta, 'id' | 'title'>>,
    options?: { includeReferences?: boolean; limit?: number; excludeBookId?: string }
  ): Bm25SearchResponse {
    const start = performance.now();
    const bookBySlot = new Map<number, { id: string; title: string }>();
    const titleById = new Map(books.map((b) => [b.id, b.title]));
    for (const [bookId, bm] of Object.entries(this.meta.books)) {
      bookBySlot.set(bm.slot, { id: bookId, title: titleById.get(bookId) ?? bookId });
    }

    const plan = prepareBm25QueryPlan(query, this.meta.vocabDf);
    const excludedBookSlot = options?.excludeBookId
      ? this.meta.books[options.excludeBookId]?.slot
      : undefined;

    const { ranked, totalMatchedDocs } = scorePostingsBM25({
      queryTokenWeights: plan.queryTokenWeights,
      postingsByToken: this.postings,
      totalDocs: this.meta.totalDocs,
      excludedBookSlot,
      includeReferences: options?.includeReferences ?? false,
      limit: options?.limit ?? 30,
    });

    const hits: Bm25SearchHit[] = ranked.map((r) => {
      const book = bookBySlot.get(r.bookSlot) ?? { id: 'unknown', title: 'Textbook' };
      const page = this.pages.get(`${r.bookSlot}::${r.pageNumber}`);
      return {
        bookId: book.id,
        bookTitle: book.title,
        pageNumber: r.pageNumber,
        score: r.score,
        matchedTerms: r.matchedTerms,
        snippet: buildBm25Snippet(page?.text ?? '', r.matchedTerms, query),
        isReferencePage: (r.flags & POSTING_FLAG_REFERENCE_PAGE) !== 0,
      };
    });

    return {
      query,
      hits,
      totalMatchedDocs,
      latencyMs: Math.max(0.1, Number((performance.now() - start).toFixed(1))),
      fuzzyCorrections: plan.fuzzyCorrections,
      backend: 'main-idb-bm25',
    };
  }
}
