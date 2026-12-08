import type { PdfAnnotation, StudyCard, TextbookMeta } from '../types/vade';
import { markdownToPlainText } from './clinicalMarkdown';

export type SearchResultKind = 'topic' | 'page_text' | 'annotation' | 'card';

export interface GlobalSearchResult {
  id: string;
  kind: SearchResultKind;
  bookId: string;
  bookTitle: string;
  pageNumber: number;
  topicId?: string;
  title: string;
  snippet: string;
  score: number;
  cardId?: string;
  annotationId?: string;
}

export interface PageTextSearchHit {
  bookId: string;
  bookTitle: string;
  pageNumber: number;
  text: string;
}

/**
 * Extracts a clean excerpt centered around the first occurrence of any query term.
 */
export function buildMatchSnippet(source: string, query: string, maxLen: number = 140): string {
  const clean = source.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;

  const lower = clean.toLowerCase();
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  let matchIdx = lower.indexOf(query.toLowerCase().trim());
  if (matchIdx < 0) {
    for (const term of terms) {
      const idx = lower.indexOf(term);
      if (idx >= 0) {
        matchIdx = idx;
        break;
      }
    }
  }

  if (matchIdx < 0) {
    return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
  }

  const start = Math.max(0, matchIdx - Math.floor(maxLen * 0.32));
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

function scoreTextMatch(haystack: string, normalizedQuery: string, terms: string[]): number {
  const lower = haystack.toLowerCase();
  if (!lower) return 0;
  if (lower.includes(normalizedQuery)) {
    return lower.startsWith(normalizedQuery) ? 100 : 80;
  }
  if (terms.length > 1 && terms.every((t) => lower.includes(t))) {
    return 60;
  }
  return 0;
}

/**
 * Performs unified offline search across textbook topics, PDF highlights/notes,
 * flashcards, and optionally scanned PDF page text hits.
 */
export function searchWorkspace(params: {
  query: string;
  books: TextbookMeta[];
  annotations: PdfAnnotation[];
  cards: StudyCard[];
  pageTextHits?: PageTextSearchHit[];
  filter?: 'all' | 'textbooks' | 'annotations' | 'cards';
  limit?: number;
}): GlobalSearchResult[] {
  const normalized = params.query.replace(/\s+/g, ' ').trim().toLowerCase();
  if (normalized.length < 2) return [];

  const terms = normalized.split(' ').filter((t) => t.length >= 2);
  const filter = params.filter ?? 'all';
  const limit = params.limit ?? 60;
  const bookById = new Map(params.books.map((b) => [b.id, b]));
  const results: GlobalSearchResult[] = [];

  // 1. Textbook outlines & topic titles
  if (filter === 'all' || filter === 'textbooks') {
    for (const book of params.books) {
      for (const topic of book.topics) {
        if (topic.excluded) continue;
        const combined = `${topic.title} ${topic.chapterTitle ?? ''} ${book.title}`;
        const score = scoreTextMatch(combined, normalized, terms);
        if (score > 0) {
          results.push({
            id: `topic_${book.id}_${topic.id}`,
            kind: 'topic',
            bookId: book.id,
            bookTitle: book.title,
            pageNumber: topic.startPage,
            topicId: topic.id,
            title: topic.title,
            snippet: topic.chapterTitle
              ? `${topic.chapterTitle} · pp. ${topic.startPage}–${topic.endPage}`
              : `Textbook section · pp. ${topic.startPage}–${topic.endPage}`,
            score: score + 10,
          });
        }
      }
    }

    // Optional full-text PDF page matches
    for (const hit of params.pageTextHits ?? []) {
      const score = scoreTextMatch(hit.text, normalized, terms);
      if (score > 0) {
        results.push({
          id: `page_${hit.bookId}_${hit.pageNumber}`,
          kind: 'page_text',
          bookId: hit.bookId,
          bookTitle: hit.bookTitle,
          pageNumber: hit.pageNumber,
          title: `${hit.bookTitle} · p. ${hit.pageNumber}`,
          snippet: buildMatchSnippet(hit.text, normalized),
          score: score - 5,
        });
      }
    }
  }

  // 2. Highlights & Notes
  if (filter === 'all' || filter === 'annotations') {
    for (const ann of params.annotations) {
      const notePlain = ann.noteText ? markdownToPlainText(ann.noteText) : '';
      const content = `${ann.selectedText ?? ''} ${notePlain}`.trim();
      if (!content) continue;
      const score = scoreTextMatch(content, normalized, terms);
      if (score > 0) {
        const book = bookById.get(ann.bookId);
        results.push({
          id: `ann_${ann.id}`,
          kind: 'annotation',
          bookId: ann.bookId,
          bookTitle: book?.title ?? (ann.bookId === 'manual' ? 'Personal Clinical Notes' : 'Textbook'),
          pageNumber: ann.pageNumber,
          title:
            ann.kind === 'note'
              ? ann.selectedText?.trim() || `Clinical Note · p. ${ann.pageNumber}`
              : `Highlight · p. ${ann.pageNumber}`,
          snippet: buildMatchSnippet(content, normalized),
          score: score + 5,
          annotationId: ann.id,
        });
      }
    }
  }

  // 3. Flashcards (Clinical Pearls)
  if (filter === 'all' || filter === 'cards') {
    for (const card of params.cards) {
      const frontPlain = markdownToPlainText(card.front);
      const backPlain = markdownToPlainText(card.back);
      const combined = `${frontPlain} ${backPlain} ${card.topicTitle} ${card.bookTitle}`;
      const score = scoreTextMatch(combined, normalized, terms);
      if (score > 0) {
        results.push({
          id: `card_${card.id}`,
          kind: 'card',
          bookId: card.bookId,
          bookTitle: card.bookTitle,
          pageNumber: card.pageNumber,
          topicId: card.topicId,
          title: frontPlain || card.front,
          snippet: buildMatchSnippet(backPlain || card.back, normalized),
          score: score + 8,
          cardId: card.id,
        });
      }
    }
  }

  return results
    .sort((a, b) => b.score - a.score || a.pageNumber - b.pageNumber)
    .slice(0, limit);
}
