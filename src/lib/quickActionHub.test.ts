import test from 'node:test';
import assert from 'node:assert/strict';
import type { ReadingSessionLog, StudyCard, TextbookMeta } from '../types/vade';
import { buildPendingReviewSummary, selectRecentBooks } from './quickActionHub';

function makeBook(overrides: Partial<TextbookMeta> & { id: string; title: string }): TextbookMeta {
  return {
    fileName: `${overrides.id}.pdf`,
    fileSizeBytes: 1024,
    totalPages: 200,
    addedAt: 1000,
    detectionMethod: 'outline',
    coreStartPage: 10,
    coreEndPage: 180,
    unsavedAnnotationCount: 0,
    topics: [
      {
        id: `${overrides.id}-t1`,
        bookId: overrides.id,
        title: 'Chapter 1',
        startPage: 10,
        endPage: 30,
        pageCount: 21,
        depth: 0,
        excluded: false,
        status: 'completed',
        readCount: 1,
      },
      {
        id: `${overrides.id}-t2`,
        bookId: overrides.id,
        title: 'Chapter 2',
        startPage: 31,
        endPage: 50,
        pageCount: 20,
        depth: 0,
        excluded: false,
        status: 'unread',
        readCount: 0,
      },
    ],
    ...overrides,
  };
}

function makeCard(overrides: Partial<StudyCard> & { id: string }): StudyCard {
  return {
    bookId: 'b1',
    bookTitle: 'Anesthesia Core',
    topicId: 't1',
    topicTitle: 'Malignant Hyperthermia',
    pageNumber: 12,
    front: 'What is the initial dantrolene bolus dose?',
    back: '2.5 mg/kg IV rapid bolus.',
    createdAt: 1000,
    stabilityDays: 1,
    difficulty: 5,
    reps: 1,
    lapses: 0,
    dueAt: 5000,
    ...overrides,
  };
}

test('selectRecentBooks anchors active textbook first and orders remaining books by recent activity', () => {
  const b1 = makeBook({ id: 'b1', title: 'Alpha Manual', addedAt: 1000, lastOpenedAt: 2000, lastViewedPage: 44 });
  const b2 = makeBook({ id: 'b2', title: 'Beta ICU', addedAt: 1500, lastOpenedAt: 8000, lastViewedPage: 120 });
  const b3 = makeBook({ id: 'b3', title: 'Gamma Pharm', addedAt: 1200 });
  const logs: ReadingSessionLog[] = [
    {
      id: 'log-1',
      bookId: 'b3',
      bookTitle: 'Gamma Pharm',
      topicId: 'b3-t1',
      topicTitle: 'Chapter 1',
      pageRange: '10-30',
      completedAt: 9500,
      confidence: 'solid',
      cardsCaptured: 1,
    },
  ];

  const tiles = selectRecentBooks([b1, b2, b3], 'b1', logs, 2);
  assert.equal(tiles.length, 2);
  assert.equal(tiles[0].book.id, 'b1');
  assert.equal(tiles[0].isActive, true);
  assert.equal(tiles[0].resumePage, 44);
  assert.equal(tiles[0].hasResumeProgress, true);
  assert.equal(tiles[0].completionPct, 50);

  // b3 has log completedAt 9500 > b2 lastOpenedAt 8000
  assert.equal(tiles[1].book.id, 'b3');
  assert.equal(tiles[1].resumePage, 10);
  assert.equal(tiles[1].hasResumeProgress, false);
});

test('buildPendingReviewSummary computes due counts, urgency, estimated time, and empty states', () => {
  const now = 100_000_000;
  const empty = buildPendingReviewSummary([], [], now);
  assert.equal(empty.dueCount, 0);
  assert.equal(empty.statusLabel, 'No cards yet');
  assert.equal(empty.nextCardTopic, null);

  const caughtUp = buildPendingReviewSummary([], [makeCard({ id: 'c0', dueAt: now + 10_000 })], now);
  assert.equal(caughtUp.dueCount, 0);
  assert.equal(caughtUp.totalCount, 1);
  assert.equal(caughtUp.statusLabel, 'All caught up');

  const c1 = makeCard({
    id: 'c1',
    topicTitle: 'Neuromuscular Blockade',
    front: 'Quantitative TOF threshold?',
    dueAt: now - 10_000,
    lapses: 0,
  });
  const c2 = makeCard({
    id: 'c2',
    topicTitle: 'LAST Protocol',
    front: 'Intralipid 20% bolus?',
    dueAt: now - 90_000_000, // >24h overdue
    lapses: 1,
  });

  const summary = buildPendingReviewSummary([c1, c2], [c1, c2], now);
  assert.equal(summary.dueCount, 2);
  assert.equal(summary.totalCount, 2);
  assert.equal(summary.urgentCount, 1);
  assert.equal(summary.estimatedMinutes, 1);
  assert.equal(summary.nextCardTopic, 'LAST Protocol');
  assert.equal(summary.statusLabel, '1 priority');
});
