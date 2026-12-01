/**
 * Vade v4.0 — Deterministic Adaptive Study Intelligence Engine.
 *
 * Combines FSRS stability/lapse telemetry, reading logs, rotation focus, exam countdown,
 * and clinical concept overlap to surface:
 *  1. Fragile / Leech concepts needing textbook re-reading before review.
 *  2. Deterministic exam pacing targets (cards + topics per day).
 *  3. Companion Chapters across other textbooks ("Smart Next Read").
 */

import type {
  BookArchetype,
  ReadingSessionLog,
  RotationFocusState,
  StudyCard,
  TextbookMeta,
  TopicSection,
} from '../types/vade';
import {
  resolveConceptsForQuery,
  tokenizeForInvertedIndex,
} from './clinicalOntology';
import { getDaysUntilExam } from './rotationFocus';
import { BOOK_ARCHETYPE_CATALOG, getBookArchetype } from './bookArchetypeEngine';

export interface FragileConceptItem {
  id: string;
  label: string;
  conceptQuery: string;
  bookId: string;
  bookTitle: string;
  topicId?: string;
  pageNumber: number;
  lapses: number;
  cardCount: number;
  avgStabilityDays: number;
  severity: 'leech' | 'fragile';
  reason: string;
}

export interface CompanionChapterSuggestion {
  id: string;
  bookId: string;
  bookTitle: string;
  bookArchetype?: BookArchetype;
  archetypeLabel?: string;
  topicId: string;
  topicTitle: string;
  chapterTitle?: string;
  pageRangeLabel: string;
  startPage: number;
  sharedConcepts: string[];
  overlapScore: number;
}

export interface ExamPacingPlan {
  examName: string;
  daysRemaining: number;
  dueToday: number;
  unreadCoreTopics: number;
  recommendedTopicsPerDay: number;
  recommendedReviewsPerDay: number;
}

export interface AdaptiveStudyInsights {
  fragileConcepts: FragileConceptItem[];
  examPacing: ExamPacingPlan | null;
}

/**
 * Identifies fragile & leech concepts from FSRS review history so the learner can jump
 * directly to the textbook source page or open a cross-book Concept Dossier to repair
 * conceptual gaps rather than blindly hammering "Again".
 */
export function computeAdaptiveStudyInsights(params: {
  books: TextbookMeta[];
  cards: StudyCard[];
  logs: ReadingSessionLog[];
  rotationFocus: RotationFocusState;
  now?: number;
  maxFragile?: number;
}): AdaptiveStudyInsights {
  const now = params.now ?? Date.now();
  const maxFragile = params.maxFragile ?? 4;
  const bookById = new Map(params.books.map((b) => [b.id, b]));

  // Group fragile/lapsed cards by bookId + topicId (or topicTitle)
  interface Bucket {
    bookId: string;
    bookTitle: string;
    topicId: string;
    topicTitle: string;
    pageNumber: number;
    lapses: number;
    cardCount: number;
    stabilitySum: number;
    sampleFront: string;
  }

  const buckets = new Map<string, Bucket>();

  for (const card of params.cards) {
    if (!bookById.has(card.bookId)) continue;
    const isLeech = card.lapses >= 2;
    const isFragile = card.reps >= 1 && card.stabilityDays < 3.5;
    if (!isLeech && !isFragile) continue;

    const key = `${card.bookId}::${card.topicId || card.topicTitle}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.lapses += card.lapses;
      existing.cardCount += 1;
      existing.stabilitySum += card.stabilityDays;
      if (card.pageNumber > 0 && existing.pageNumber === 0) {
        existing.pageNumber = card.pageNumber;
      }
    } else {
      buckets.set(key, {
        bookId: card.bookId,
        bookTitle: bookById.get(card.bookId)?.title ?? card.bookTitle,
        topicId: card.topicId,
        topicTitle: card.topicTitle || 'Clinical Concept',
        pageNumber: card.pageNumber || 1,
        lapses: card.lapses,
        cardCount: 1,
        stabilitySum: card.stabilityDays,
        sampleFront: card.front,
      });
    }
  }

  const fragileConcepts: FragileConceptItem[] = [];
  for (const [key, b] of buckets.entries()) {
    const avgStability = b.stabilitySum / Math.max(1, b.cardCount);
    const matchedConcepts = resolveConceptsForQuery(`${b.topicTitle} ${b.sampleFront}`);
    const conceptQuery = matchedConcepts[0]?.title ?? b.topicTitle;
    const severity: 'leech' | 'fragile' = b.lapses >= 2 ? 'leech' : 'fragile';
    const reason =
      severity === 'leech'
        ? `${b.lapses} lapses across ${b.cardCount} ${b.cardCount === 1 ? 'card' : 'cards'}`
        : `Low stability (${avgStability.toFixed(1)}d) · ${b.cardCount} ${b.cardCount === 1 ? 'card' : 'cards'}`;

    fragileConcepts.push({
      id: `fragile_${key}`,
      label: b.topicTitle,
      conceptQuery,
      bookId: b.bookId,
      bookTitle: b.bookTitle,
      topicId: b.topicId || undefined,
      pageNumber: b.pageNumber,
      lapses: b.lapses,
      cardCount: b.cardCount,
      avgStabilityDays: Number(avgStability.toFixed(1)),
      severity,
      reason,
    });
  }

  fragileConcepts.sort(
    (a, b) =>
      (b.severity === 'leech' ? 1 : 0) - (a.severity === 'leech' ? 1 : 0) ||
      b.lapses - a.lapses ||
      a.avgStabilityDays - b.avgStabilityDays
  );

  // Deterministic Exam Pacing Plan
  const daysUntil = getDaysUntilExam(params.rotationFocus.examDateIso);
  let examPacing: ExamPacingPlan | null = null;
  if (daysUntil !== null && daysUntil > 0) {
    const dueToday = params.cards.filter((c) => c.dueAt <= now).length;
    const unreadCoreTopics = params.books.reduce(
      (sum, book) =>
        sum + book.topics.filter((t) => !t.excluded && t.status === 'unread').length,
      0
    );
    const recommendedTopicsPerDay = Math.max(
      1,
      Math.min(8, Math.ceil(unreadCoreTopics / Math.max(1, daysUntil)))
    );
    const recommendedReviewsPerDay = Math.max(
      dueToday,
      Math.ceil(params.cards.length / Math.max(1, Math.min(daysUntil, 14)))
    );
    examPacing = {
      examName: params.rotationFocus.examName?.trim() || 'Target Exam',
      daysRemaining: daysUntil,
      dueToday,
      unreadCoreTopics,
      recommendedTopicsPerDay,
      recommendedReviewsPerDay,
    };
  }

  return {
    fragileConcepts: fragileConcepts.slice(0, maxFragile),
    examPacing,
  };
}

/**
 * Recommends parallel "Companion Chapters" in OTHER textbooks that strongly overlap
 * clinically with the active topic (using canonical medical tokens + ontology concepts).
 */
export function findCompanionChapters(params: {
  activeBook: TextbookMeta;
  activeTopic: TopicSection;
  allBooks: TextbookMeta[];
  limit?: number;
}): CompanionChapterSuggestion[] {
  const limit = params.limit ?? 3;
  const otherBooks = params.allBooks.filter((b) => b.id !== params.activeBook.id);
  if (otherBooks.length === 0) return [];

  const sourceText = [
    params.activeTopic.title,
    params.activeTopic.chapterTitle ?? '',
    ...(params.activeTopic.contextBreadcrumb ?? []),
    params.activeTopic.localExcerpt?.slice(0, 320) ?? '',
  ].join(' ');

  const sourceTokens = new Set(tokenizeForInvertedIndex(sourceText));
  const sourceConcepts = new Set(resolveConceptsForQuery(sourceText).map((c) => c.id));
  const sourceConceptTitleById = new Map(
    resolveConceptsForQuery(sourceText).map((c) => [c.id, c.title])
  );

  if (sourceTokens.size === 0 && sourceConcepts.size === 0) return [];

  const activeArchetype = getBookArchetype(params.activeBook);
  const scored: CompanionChapterSuggestion[] = [];

  for (const book of otherBooks) {
    let bestForBook: CompanionChapterSuggestion | null = null;
    const candArchetype = getBookArchetype(book);
    const isComplementaryFormat = candArchetype !== activeArchetype;

    for (const topic of book.topics) {
      if (topic.excluded) continue;
      const candText = [
        topic.title,
        topic.chapterTitle ?? '',
        ...(topic.contextBreadcrumb ?? []),
      ].join(' ');

      const candTokens = new Set(tokenizeForInvertedIndex(candText));
      const candConcepts = resolveConceptsForQuery(candText);

      let tokenHits = 0;
      const sharedTerms: string[] = [];
      for (const t of candTokens) {
        if (sourceTokens.has(t) && t.length >= 4) {
          tokenHits += 1;
          if (sharedTerms.length < 3) sharedTerms.push(t);
        }
      }

      const sharedConceptNames: string[] = [];
      for (const c of candConcepts) {
        if (sourceConcepts.has(c.id)) {
          sharedConceptNames.push(sourceConceptTitleById.get(c.id) ?? c.title);
        }
      }

      if (sharedConceptNames.length === 0 && tokenHits < 2) continue;

      const union = Math.max(1, sourceTokens.size + candTokens.size - tokenHits);
      // Gently boost complementary textbook formats (e.g., pairing Miller's with Oxford Handbook, Crisis Aid, or Drug Monograph)
      const baseOverlap =
        sharedConceptNames.length * 45 + (tokenHits / union) * 60 + tokenHits * 8;
      const overlapScore = isComplementaryFormat ? baseOverlap * 1.18 + 10 : baseOverlap;

      if (!bestForBook || overlapScore > bestForBook.overlapScore) {
        bestForBook = {
          id: `comp_${book.id}_${topic.id}`,
          bookId: book.id,
          bookTitle: book.title,
          bookArchetype: candArchetype,
          archetypeLabel: BOOK_ARCHETYPE_CATALOG[candArchetype].shortLabel,
          topicId: topic.id,
          topicTitle: topic.title,
          chapterTitle: topic.chapterTitle,
          pageRangeLabel:
            topic.startPage === topic.endPage
              ? `p. ${topic.startPage}`
              : `pp. ${topic.startPage}–${topic.endPage}`,
          startPage: topic.startPage,
          sharedConcepts:
            sharedConceptNames.length > 0 ? sharedConceptNames.slice(0, 3) : sharedTerms,
          overlapScore,
        };
      }
    }

    if (bestForBook) {
      scored.push(bestForBook);
    }
  }

  scored.sort((a, b) => b.overlapScore - a.overlapScore);

  // Greedy archetype diversification: prefer distinct study formats in the top-N companion slots
  const diversified: CompanionChapterSuggestion[] = [];
  const usedArchetypes = new Set<BookArchetype>();
  const deferred: CompanionChapterSuggestion[] = [];

  for (const item of scored) {
    if (diversified.length >= limit) break;
    if (item.bookArchetype && !usedArchetypes.has(item.bookArchetype)) {
      usedArchetypes.add(item.bookArchetype);
      diversified.push(item);
    } else {
      deferred.push(item);
    }
  }

  for (const item of deferred) {
    if (diversified.length >= limit) break;
    diversified.push(item);
  }

  return diversified;
}
