/**
 * Vade v4.2 — Live Chapter-Targeted On-Demand PDF Scanner.
 *
 * Eliminates cold-start friction when a user searches or opens Concept Dossier before
 * background full-text indexing finishes: matches the query against `book.topics`
 * (title, chapterTitle, localExcerpt), reads only those candidate page ranges via
 * BlobRangeTransport / SafRangeTransport, persists them as clean v2 index entries,
 * and pushes them straight into the off-thread BM25 / SQLite FTS5 engine.
 */

import type { TextbookMeta } from '../types/vade';
import { expandClinicalQueryTokens, tokenizeForInvertedIndex } from './clinicalOntology';
import type { IndexedPageTextEntry } from './searchIndexEngine';

export interface CandidateBookPagePlan {
  bookId: string;
  bookTitle: string;
  matchedTopicTitles: string[];
  pages: number[];
  score: number;
}

/**
 * Pure, deterministic planner that scores unindexed or partially-indexed textbooks' TOC topics
 * against a query and picks a tight, high-yield page set to scan on demand.
 */
export function findCandidateChapterPagesForQuery(params: {
  books: TextbookMeta[];
  query: string;
  indexedCountsByBook: Record<string, number>;
  maxPagesPerBook?: number;
  maxTotalPages?: number;
}): CandidateBookPagePlan[] {
  const cleanQuery = params.query.trim();
  if (cleanQuery.length < 2) return [];

  const { primaryTokens, expandedTokens } = expandClinicalQueryTokens(cleanQuery);
  const queryTokenSet = new Set(primaryTokens);
  const expandedTokenSet = new Set(expandedTokens);
  const lowerQuery = cleanQuery.toLowerCase();

  const maxPagesPerBook = Math.max(2, params.maxPagesPerBook ?? 14);
  const maxTotalPages = Math.max(maxPagesPerBook, params.maxTotalPages ?? 36);

  const plans: CandidateBookPagePlan[] = [];

  for (const book of params.books) {
    const indexedCount = params.indexedCountsByBook[book.id] ?? 0;
    // Skip textbooks that are already >= 95% indexed (BM25 / FTS5 already covers them)
    if (book.totalPages > 0 && indexedCount >= Math.max(1, Math.floor(book.totalPages * 0.95))) {
      continue;
    }

    const scoredTopics: Array<{
      title: string;
      startPage: number;
      endPage: number;
      score: number;
    }> = [];

    for (const topic of book.topics) {
      if (topic.excluded) continue;
      const titleLower = topic.title.toLowerCase();
      const chapterLower = (topic.chapterTitle ?? '').toLowerCase();
      const excerptLower = (topic.localExcerpt ?? '').toLowerCase();

      let score = 0;
      if (titleLower.includes(lowerQuery)) score += 60;
      else if (chapterLower.includes(lowerQuery)) score += 40;
      else if (excerptLower.includes(lowerQuery)) score += 32;

      const titleTokens = new Set(tokenizeForInvertedIndex(`${topic.title} ${topic.chapterTitle ?? ''}`));
      const excerptTokens = new Set(tokenizeForInvertedIndex(topic.localExcerpt ?? ''));

      for (const tok of queryTokenSet) {
        if (titleTokens.has(tok)) score += 26;
        else if (excerptTokens.has(tok)) score += 14;
      }

      for (const tok of expandedTokenSet) {
        if (queryTokenSet.has(tok)) continue;
        if (titleTokens.has(tok)) score += 12;
        else if (excerptTokens.has(tok)) score += 6;
      }

      if (score > 0) {
        scoredTopics.push({
          title: topic.title,
          startPage: Math.max(1, Math.min(book.totalPages, topic.startPage)),
          endPage: Math.max(1, Math.min(book.totalPages, topic.endPage)),
          score,
        });
      }
    }

    if (scoredTopics.length === 0) continue;

    scoredTopics.sort((a, b) => b.score - a.score || a.startPage - b.startPage);

    const pages: number[] = [];
    const seenPage = new Set<number>();
    const matchedTopicTitles: string[] = [];

    for (const t of scoredTopics) {
      if (pages.length >= maxPagesPerBook) break;
      matchedTopicTitles.push(t.title);
      const spanLimit = Math.min(t.endPage, t.startPage + 7);
      for (let p = t.startPage; p <= spanLimit && pages.length < maxPagesPerBook; p++) {
        if (!seenPage.has(p)) {
          seenPage.add(p);
          pages.push(p);
        }
      }
    }

    if (pages.length > 0) {
      plans.push({
        bookId: book.id,
        bookTitle: book.title,
        matchedTopicTitles: matchedTopicTitles.slice(0, 3),
        pages,
        score: scoredTopics[0].score,
      });
    }
  }

  plans.sort((a, b) => b.score - a.score);

  // Enforce global page budget so live Dossier scanning finishes in ~0.5–2s
  const budgeted: CandidateBookPagePlan[] = [];
  let remaining = maxTotalPages;
  for (const plan of plans) {
    if (remaining <= 0) break;
    const clipped = plan.pages.slice(0, remaining);
    if (clipped.length === 0) continue;
    budgeted.push({ ...plan, pages: clipped });
    remaining -= clipped.length;
  }

  return budgeted;
}

export interface LiveScanProgress {
  bookTitle: string;
  scannedPages: number;
  totalPages: number;
}

/**
 * Executes a bounded chapter-targeted scan over candidate pages of unindexed textbooks,
 * persists newly extracted pages as v2 index entries, and returns them for immediate BM25 indexing.
 */
export async function executeLiveChapterTargetedScan(params: {
  plans: CandidateBookPagePlan[];
  books: TextbookMeta[];
  getBookPdfSource: (
    book: TextbookMeta
  ) => Promise<Blob | { safUri: string; fileSizeBytes: number } | null>;
  extractPagesFromSource: (
    bookId: string,
    source: Blob | { safUri: string; fileSizeBytes: number },
    pages: number[],
    signal?: AbortSignal,
    onPageExtracted?: (pageNumber: number) => void
  ) => Promise<IndexedPageTextEntry[]>;
  onBatchIndexed?: (bookId: string, bookTitle: string, entries: IndexedPageTextEntry[]) => Promise<void>;
  onProgress?: (progress: LiveScanProgress) => void;
  signal?: AbortSignal;
}): Promise<{ scannedPagesCount: number; newlyIndexedEntriesByBook: Record<string, IndexedPageTextEntry[]> }> {
  const totalTargetPages = params.plans.reduce((sum, p) => sum + p.pages.length, 0);
  if (totalTargetPages === 0) {
    return { scannedPagesCount: 0, newlyIndexedEntriesByBook: {} };
  }

  const bookById = new Map(params.books.map((b) => [b.id, b]));
  let scannedPages = 0;
  const newlyIndexedEntriesByBook: Record<string, IndexedPageTextEntry[]> = {};

  for (const plan of params.plans) {
    if (params.signal?.aborted) break;
    const book = bookById.get(plan.bookId);
    if (!book) continue;

    const source = await params.getBookPdfSource(book);
    if (!source || params.signal?.aborted) continue;

    params.onProgress?.({
      bookTitle: book.title,
      scannedPages,
      totalPages: totalTargetPages,
    });

    const entries = await params.extractPagesFromSource(
      book.id,
      source,
      plan.pages,
      params.signal,
      () => {
        scannedPages += 1;
        params.onProgress?.({
          bookTitle: book.title,
          scannedPages,
          totalPages: totalTargetPages,
        });
      }
    );

    if (entries.length > 0) {
      newlyIndexedEntriesByBook[book.id] = entries;
      if (params.onBatchIndexed) {
        await params.onBatchIndexed(book.id, book.title, entries);
      }
    }
  }

  return {
    scannedPagesCount: scannedPages,
    newlyIndexedEntriesByBook,
  };
}
