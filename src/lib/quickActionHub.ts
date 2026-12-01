/**
 * Pure data selectors for the Vade Quick Action Hub dashboard
 * (Today's Read, Recent Books grid, and Pending Review summary).
 */

import type { ReadingSessionLog, StudyCard, TextbookMeta } from '../types/vade';

export interface RecentBookTile {
  book: TextbookMeta;
  isActive: boolean;
  resumePage: number;
  hasResumeProgress: boolean;
  completedTopics: number;
  activeTopics: number;
  completionPct: number;
  lastActivityAt: number;
}

export interface PendingReviewSummary {
  dueCount: number;
  totalCount: number;
  estimatedMinutes: number;
  urgentCount: number;
  nextCardTopic: string | null;
  nextCardPrompt: string | null;
  statusLabel: string;
}

/**
 * Selects up to `maxCount` textbooks ordered by recent reading activity
 * (latest session log or lastOpenedAt, prioritizing the active textbook
 * when timestamps tie, with addedAt as deterministic fallback).
 */
export function selectRecentBooks(
  books: TextbookMeta[],
  activeBookId: string | null,
  recentLogs: ReadingSessionLog[],
  maxCount = 4
): RecentBookTile[] {
  if (books.length === 0 || maxCount <= 0) return [];

  const latestLogByBook = new Map<string, number>();
  for (const log of recentLogs) {
    const prev = latestLogByBook.get(log.bookId) ?? 0;
    if (log.completedAt > prev) {
      latestLogByBook.set(log.bookId, log.completedAt);
    }
  }

  const enriched: RecentBookTile[] = books.map((book) => {
    const nonExcluded = book.topics.filter((t) => !t.excluded);
    const completedTopics = nonExcluded.filter((t) => t.status === 'completed').length;
    const activeTopics = nonExcluded.length;
    const completionPct =
      activeTopics > 0 ? Math.round((completedTopics / activeTopics) * 100) : 0;

    const resumePage =
      book.lastViewedPage && book.lastViewedPage >= 1 && book.lastViewedPage <= book.totalPages
        ? book.lastViewedPage
        : book.coreStartPage;

    const lastActivityAt = Math.max(
      book.lastOpenedAt ?? 0,
      latestLogByBook.get(book.id) ?? 0,
      book.addedAt ?? 0
    );

    return {
      book,
      isActive: book.id === activeBookId,
      resumePage,
      hasResumeProgress: Boolean(book.lastViewedPage && book.lastViewedPage >= 1),
      completedTopics,
      activeTopics,
      completionPct,
      lastActivityAt,
    };
  });

  enriched.sort((a, b) => {
    // Keep the currently active desk textbook anchored first when it has activity
    // or when timestamps are equal so the user always sees their active volume.
    if (a.isActive !== b.isActive) {
      return a.isActive ? -1 : 1;
    }
    if (b.lastActivityAt !== a.lastActivityAt) {
      return b.lastActivityAt - a.lastActivityAt;
    }
    return a.book.title.localeCompare(b.book.title);
  });

  return enriched.slice(0, maxCount);
}

/**
 * Summarizes pending FSRS recall work for the Pending Review quick action tile.
 */
export function buildPendingReviewSummary(
  dueCards: StudyCard[],
  allCards: StudyCard[],
  nowMs = Date.now()
): PendingReviewSummary {
  const dueCount = dueCards.length;
  const totalCount = allCards.length;

  if (dueCount === 0) {
    return {
      dueCount: 0,
      totalCount,
      estimatedMinutes: 0,
      urgentCount: 0,
      nextCardTopic: null,
      nextCardPrompt: null,
      statusLabel: totalCount > 0 ? 'All caught up' : 'No cards yet',
    };
  }

  const overdueThresholdMs = 24 * 60 * 60 * 1000;
  let urgentCount = 0;
  for (const card of dueCards) {
    if (card.lapses > 0 || nowMs - card.dueAt >= overdueThresholdMs) {
      urgentCount += 1;
    }
  }

  const sortedDue = [...dueCards].sort((a, b) => a.dueAt - b.dueAt);
  const next = sortedDue[0];
  const estimatedMinutes = Math.max(1, Math.ceil(dueCount * 0.5));

  return {
    dueCount,
    totalCount,
    estimatedMinutes,
    urgentCount,
    nextCardTopic: next?.topicTitle?.trim() || null,
    nextCardPrompt: next?.front?.trim() || null,
    statusLabel: urgentCount > 0 ? `${urgentCount} priority` : 'Ready now',
  };
}
