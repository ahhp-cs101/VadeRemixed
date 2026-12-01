import type { ReadingSessionLog, StudyCard, TextbookMeta } from '../types/vade';

export interface HeatmapDayCell {
  dateIso: string; // YYYY-MM-DD (UTC)
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface RetentionHeatmapSummary {
  cells: HeatmapDayCell[];
  currentStreakDays: number;
  longestStreakDays: number;
  activeDaysCount: number;
  totalEvents: number;
}

export interface FsrsRetentionStats {
  estimatedRetentionPct: number;
  totalReviews: number;
  totalLapses: number;
  masteredCards: number;
  dueCards: number;
  completedSessions: number;
}

export interface WeakTopicRadarItem {
  bookId: string;
  bookTitle: string;
  topicId: string;
  topicTitle: string;
  startPage: number;
  lapseCount: number;
  lapseRatePct: number;
  cardCount: number;
  reason: string;
  riskScore: number;
}

function toUtcDateIso(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function buildRetentionHeatmap(
  logs: ReadingSessionLog[],
  cards: StudyCard[],
  days: number = 84,
  nowMs: number = Date.now()
): RetentionHeatmapSummary {
  const safeDays = Math.max(7, Math.min(365, Math.floor(days)));
  const countsByDate = new Map<string, number>();

  for (const log of logs) {
    if (Number.isFinite(log.completedAt)) {
      const iso = toUtcDateIso(log.completedAt);
      countsByDate.set(iso, (countsByDate.get(iso) ?? 0) + 1);
    }
  }
  for (const card of cards) {
    if (card.lastReviewedAt && Number.isFinite(card.lastReviewedAt)) {
      const iso = toUtcDateIso(card.lastReviewedAt);
      countsByDate.set(iso, (countsByDate.get(iso) ?? 0) + 1);
    }
  }

  const nowDate = new Date(nowMs);
  const todayUtc = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate());
  const cells: HeatmapDayCell[] = [];
  let totalEvents = 0;
  let activeDaysCount = 0;

  for (let offset = safeDays - 1; offset >= 0; offset--) {
    const dayMs = todayUtc - offset * 86_400_000;
    const iso = toUtcDateIso(dayMs);
    const count = countsByDate.get(iso) ?? 0;
    totalEvents += count;
    if (count > 0) activeDaysCount++;
    const level: 0 | 1 | 2 | 3 | 4 =
      count === 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : count <= 6 ? 3 : 4;
    cells.push({ dateIso: iso, count, level });
  }

  // Longest streak inside window
  let longestStreakDays = 0;
  let running = 0;
  for (const cell of cells) {
    if (cell.count > 0) {
      running++;
      if (running > longestStreakDays) longestStreakDays = running;
    } else {
      running = 0;
    }
  }

  // Current streak: count backwards from today (allow today to still be 0 if yesterday was active)
  let currentStreakDays = 0;
  let idx = cells.length - 1;
  if (idx >= 0 && cells[idx].count === 0 && idx > 0 && cells[idx - 1].count > 0) {
    idx--;
  }
  while (idx >= 0 && cells[idx].count > 0) {
    currentStreakDays++;
    idx--;
  }

  return {
    cells,
    currentStreakDays,
    longestStreakDays,
    activeDaysCount,
    totalEvents,
  };
}

export function computeFsrsRetentionSummary(
  cards: StudyCard[],
  logs: ReadingSessionLog[],
  nowMs: number = Date.now()
): FsrsRetentionStats {
  let totalReviews = 0;
  let totalLapses = 0;
  let masteredCards = 0;
  let dueCards = 0;

  for (const card of cards) {
    totalReviews += Math.max(0, card.reps);
    totalLapses += Math.max(0, card.lapses);
    if (card.stabilityDays >= 14 && card.reps >= 2) {
      masteredCards++;
    }
    if (card.dueAt <= nowMs) {
      dueCards++;
    }
  }

  const attempts = totalReviews + totalLapses;
  const estimatedRetentionPct =
    attempts > 0 ? Math.max(0, Math.min(100, Math.round((totalReviews / attempts) * 100))) : 100;

  return {
    estimatedRetentionPct,
    totalReviews,
    totalLapses,
    masteredCards,
    dueCards,
    completedSessions: logs.length,
  };
}

/**
 * Surfaces clinical topics with the highest FSRS card lapse rates, lowest stability,
 * or "Shaky" reading confidence so clinicians know where to focus their next pass.
 */
export function computeWeakTopicRadar(
  cards: StudyCard[],
  books: TextbookMeta[],
  limit: number = 5
): WeakTopicRadarItem[] {
  const byTopic = new Map<
    string,
    {
      bookId: string;
      bookTitle: string;
      topicId: string;
      topicTitle: string;
      startPage: number;
      lapses: number;
      reps: number;
      cards: number;
      lowStabilityCards: number;
      shakyConfidence: boolean;
    }
  >();

  const activeBookIds = new Set(books.map((b) => b.id));
  const topicLookup = new Map<string, { startPage: number; shaky: boolean; bookTitle: string; topicTitle: string }>();
  for (const book of books) {
    for (const topic of book.topics) {
      if (topic.excluded) continue;
      const key = `${book.id}::${topic.id}`;
      topicLookup.set(key, {
        startPage: topic.startPage,
        shaky: topic.confidence === 'shaky',
        bookTitle: book.title,
        topicTitle: topic.title,
      });
      if (topic.confidence === 'shaky') {
        byTopic.set(key, {
          bookId: book.id,
          bookTitle: book.title,
          topicId: topic.id,
          topicTitle: topic.title,
          startPage: topic.startPage,
          lapses: 0,
          reps: 0,
          cards: 0,
          lowStabilityCards: 0,
          shakyConfidence: true,
        });
      }
    }
  }

  for (const card of cards) {
    if (!activeBookIds.has(card.bookId)) continue;
    const key = `${card.bookId}::${card.topicId}`;
    const meta = topicLookup.get(key);
    const existing = byTopic.get(key) ?? {
      bookId: card.bookId,
      bookTitle: meta?.bookTitle ?? card.bookTitle,
      topicId: card.topicId,
      topicTitle: meta?.topicTitle ?? card.topicTitle,
      startPage: meta?.startPage ?? card.pageNumber,
      lapses: 0,
      reps: 0,
      cards: 0,
      lowStabilityCards: 0,
      shakyConfidence: meta?.shaky ?? false,
    };

    existing.lapses += Math.max(0, card.lapses);
    existing.reps += Math.max(0, card.reps);
    existing.cards += 1;
    if (card.stabilityDays < 2 && (card.lapses > 0 || card.difficulty >= 6.5)) {
      existing.lowStabilityCards += 1;
    }
    byTopic.set(key, existing);
  }

  const ranked: WeakTopicRadarItem[] = [];
  for (const entry of byTopic.values()) {
    const attempts = entry.reps + entry.lapses;
    const lapseRatePct = attempts > 0 ? Math.round((entry.lapses / attempts) * 100) : 0;
    const riskScore =
      entry.lapses * 30 +
      lapseRatePct * 0.8 +
      entry.lowStabilityCards * 12 +
      (entry.shakyConfidence ? 25 : 0);

    if (riskScore <= 0) continue;

    let reason = 'Needs reinforcement';
    if (entry.lapses > 0) {
      reason = `${entry.lapses} lapse${entry.lapses === 1 ? '' : 's'} (${lapseRatePct}% lapse rate)`;
    } else if (entry.shakyConfidence) {
      reason = 'Marked Shaky after reading';
    } else if (entry.lowStabilityCards > 0) {
      reason = `${entry.lowStabilityCards} high-difficulty card${entry.lowStabilityCards === 1 ? '' : 's'}`;
    }

    ranked.push({
      bookId: entry.bookId,
      bookTitle: entry.bookTitle,
      topicId: entry.topicId,
      topicTitle: entry.topicTitle,
      startPage: entry.startPage,
      lapseCount: entry.lapses,
      lapseRatePct,
      cardCount: entry.cards,
      reason,
      riskScore,
    });
  }

  ranked.sort((a, b) => b.riskScore - a.riskScore || b.lapseCount - a.lapseCount);
  return ranked.slice(0, Math.max(1, limit));
}
