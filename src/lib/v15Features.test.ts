import test from 'node:test';
import assert from 'node:assert/strict';
import type { PdfAnnotation, ReadingSessionLog, StudyCard, TextbookMeta } from '../types/vade';
import {
  exportNotebookToMarkdown,
  filterAndGroupNotebookEntries,
} from './clinicalNotebook';
import {
  collectAllRotationTags,
  filterBooksByRotation,
  filterCardsByRotation,
  getDaysUntilExam,
  getGroupedRotationTags,
  ROTATION_TAG_GROUPS,
} from './rotationFocus';
import {
  buildRetentionHeatmap,
  computeFsrsRetentionSummary,
  computeWeakTopicRadar,
} from './studyAnalytics';
import {
  buildStraightLineHighlightBox,
  computeColumnSnapTarget,
  detectContentBoundsFromRgba,
  findHitInkStrokeAnnotation,
} from './pdfSmartViewport';
import { findMatchesInPageTextItems } from './inDocSearch';
import {
  buildAutoBackupFileName,
  isAutoBackupDue,
} from './autoBackupScheduler';

const sampleBooks: TextbookMeta[] = [
  {
    id: 'book-1',
    title: 'Miller Anesthesia',
    fileName: 'miller.pdf',
    fileSizeBytes: 100_000,
    totalPages: 40,
    addedAt: 1000,
    detectionMethod: 'outline',
    coreStartPage: 1,
    coreEndPage: 40,
    unsavedAnnotationCount: 0,
    rotationTags: ['Board Prep'],
    topics: [
      {
        id: 't-neuro',
        bookId: 'book-1',
        title: 'Cerebral Autoregulation',
        startPage: 5,
        endPage: 12,
        pageCount: 8,
        depth: 0,
        excluded: false,
        status: 'completed',
        confidence: 'shaky',
        readCount: 1,
        rotationTags: ['Neuroanesthesia'],
      },
      {
        id: 't-icu',
        bookId: 'book-1',
        title: 'Stewart Acid-Base Physiology',
        startPage: 13,
        endPage: 20,
        pageCount: 8,
        depth: 0,
        excluded: false,
        status: 'unread',
        readCount: 0,
        rotationTags: ['ICU / Critical Care'],
      },
    ],
  },
];

const sampleAnnots: PdfAnnotation[] = [
  {
    id: 'a-1',
    bookId: 'book-1',
    pageNumber: 7,
    kind: 'highlight',
    color: 'rose',
    rects: [{ x1: 10, y1: 10, x2: 100, y2: 20 }],
    selectedText: 'CPP = MAP - ICP; target 60-70 mmHg in TBI.',
    noteText: 'Avoid permissive hypotension',
    createdAt: 2000,
    syncedToPdf: false,
    source: 'vade',
  },
  {
    id: 'a-2',
    bookId: 'book-1',
    pageNumber: 14,
    kind: 'underline',
    color: 'amber',
    rects: [{ x1: 10, y1: 30, x2: 120, y2: 40 }],
    selectedText: 'Normal Strong Ion Difference is 38-42 mEq/L.',
    createdAt: 3000,
    syncedToPdf: true,
    source: 'vade',
  },
  {
    id: 'a-ink',
    bookId: 'book-1',
    pageNumber: 14,
    kind: 'ink',
    color: 'slate',
    rects: [],
    strokes: [
      [
        { x: 100, y: 200 },
        { x: 180, y: 200 },
      ],
    ],
    strokeWidth: 2,
    createdAt: 4000,
    syncedToPdf: false,
    source: 'vade',
  },
];

test('clinicalNotebook filters, groups by color/book/chapter, and exports Obsidian Markdown', () => {
  const { entries, groups } = filterAndGroupNotebookEntries({
    annotations: sampleAnnots,
    books: sampleBooks,
    groupBy: 'color',
  });
  // Excludes freehand ink drawings from text notebook
  assert.equal(entries.length, 2);
  assert.equal(groups.length, 2);

  const roseOnly = filterAndGroupNotebookEntries({
    annotations: sampleAnnots,
    books: sampleBooks,
    color: 'rose',
    groupBy: 'book',
  });
  assert.equal(roseOnly.entries.length, 1);
  assert.equal(roseOnly.entries[0].chapterTitle, 'Cerebral Autoregulation');

  const md = exportNotebookToMarkdown(roseOnly.groups, {
    exportedAtMs: Date.UTC(2026, 10, 21),
    filterSummary: 'Red Flags & Critical Doses',
  });
  assert.match(md, /^---[\s\S]*source: Vade Clinical Reader/);
  assert.match(md, /#red-flag/);
  assert.match(md, /CPP = MAP - ICP/);
  assert.match(md, /Avoid permissive hypotension/);
});

test('rotationFocus filters books, chapters, and cards by rotation tag and computes exam countdown', () => {
  const tags = collectAllRotationTags(sampleBooks);
  assert.ok(tags.includes('Neuroanesthesia'));
  assert.ok(tags.includes('Board Prep'));

  const neuroBooks = filterBooksByRotation(sampleBooks, 'Neuroanesthesia');
  assert.equal(neuroBooks.length, 1);
  assert.equal(neuroBooks[0].topics.length, 1);
  assert.equal(neuroBooks[0].topics[0].id, 't-neuro');

  // Book-level tag includes all topics
  const boardBooks = filterBooksByRotation(sampleBooks, 'Board Prep');
  assert.equal(boardBooks[0].topics.length, 2);

  const cards: StudyCard[] = [
    {
      id: 'c1',
      bookId: 'book-1',
      bookTitle: 'Miller Anesthesia',
      topicId: 't-neuro',
      topicTitle: 'Cerebral Autoregulation',
      pageNumber: 7,
      front: 'CPP formula?',
      back: 'MAP - ICP',
      createdAt: 1000,
      stabilityDays: 1,
      difficulty: 7,
      reps: 2,
      lapses: 2,
      dueAt: 1000,
    },
    {
      id: 'c2',
      bookId: 'book-1',
      bookTitle: 'Miller Anesthesia',
      topicId: 't-icu',
      topicTitle: 'Stewart Acid-Base Physiology',
      pageNumber: 14,
      front: 'Normal SID?',
      back: '38-42 mEq/L',
      createdAt: 1000,
      stabilityDays: 20,
      difficulty: 4,
      reps: 5,
      lapses: 0,
      dueAt: 999_999_999_999,
    },
  ];
  assert.equal(filterCardsByRotation(cards, sampleBooks, 'Neuroanesthesia').length, 1);
  assert.equal(filterCardsByRotation(cards, sampleBooks, 'Board Prep').length, 2);

  const nowMs = new Date(2026, 10, 21, 12, 0, 0).getTime();
  assert.equal(getDaysUntilExam('2026-11-30', nowMs), 9);
  assert.equal(getDaysUntilExam('2026-11-21', nowMs), 0);
  assert.equal(getDaysUntilExam('invalid', nowMs), null);

  // Verify expanded categorized anesthesia subspecialty, core topic & exam groups
  assert.equal(ROTATION_TAG_GROUPS.length, 3);
  const customBook: TextbookMeta = {
    ...sampleBooks[0],
    rotationTags: [...(sampleBooks[0].rotationTags ?? []), 'Liver Transplant Call'],
  };
  const grouped = getGroupedRotationTags([customBook]);
  assert.equal(grouped[0].id, 'custom');
  assert.ok(grouped[0].tags.includes('Liver Transplant Call'));
  assert.ok(grouped.some((g) => g.id === 'subspecialties' && g.tags.includes('Cardiothoracic Anesthesia')));
  assert.ok(grouped.some((g) => g.id === 'topics' && g.tags.includes('Pharmacology & TIVA')));
  assert.ok(grouped.some((g) => g.id === 'exams' && g.tags.includes('EDAIC / FRCA')));
});

test('studyAnalytics builds 84-day retention heatmap, streak, FSRS retention %, and weak-topic radar', () => {
  const day = 86_400_000;
  const nowMs = Date.UTC(2026, 10, 21, 12, 0, 0);
  const logs: ReadingSessionLog[] = [
    {
      id: 'l1',
      bookId: 'book-1',
      bookTitle: 'Miller Anesthesia',
      topicId: 't-neuro',
      topicTitle: 'Cerebral Autoregulation',
      pageRange: 'pp. 5-12',
      completedAt: nowMs - 2 * day,
      confidence: 'shaky',
      cardsCaptured: 1,
    },
    {
      id: 'l2',
      bookId: 'book-1',
      bookTitle: 'Miller Anesthesia',
      topicId: 't-icu',
      topicTitle: 'Stewart Acid-Base Physiology',
      pageRange: 'pp. 13-20',
      completedAt: nowMs - day,
      confidence: 'solid',
      cardsCaptured: 1,
    },
    {
      id: 'l3',
      bookId: 'book-1',
      bookTitle: 'Miller Anesthesia',
      topicId: 't-icu',
      topicTitle: 'Stewart Acid-Base Physiology',
      pageRange: 'pp. 13-20',
      completedAt: nowMs,
      confidence: 'mastered',
      cardsCaptured: 1,
    },
  ];
  const cards: StudyCard[] = [
    {
      id: 'c1',
      bookId: 'book-1',
      bookTitle: 'Miller Anesthesia',
      topicId: 't-neuro',
      topicTitle: 'Cerebral Autoregulation',
      pageNumber: 7,
      front: 'CPP?',
      back: 'MAP - ICP',
      createdAt: 1000,
      stabilityDays: 1,
      difficulty: 8,
      reps: 3,
      lapses: 2,
      dueAt: nowMs - 1000,
      lastReviewedAt: nowMs,
    },
  ];

  const heatmap = buildRetentionHeatmap(logs, cards, 84, nowMs);
  assert.equal(heatmap.cells.length, 84);
  assert.equal(heatmap.currentStreakDays, 3);
  assert.equal(heatmap.longestStreakDays, 3);

  const stats = computeFsrsRetentionSummary(cards, logs, nowMs);
  assert.equal(stats.estimatedRetentionPct, 60); // 3 / (3 + 2)
  assert.equal(stats.dueCards, 1);

  const radar = computeWeakTopicRadar(cards, sampleBooks, 3);
  assert.equal(radar.length, 1);
  assert.equal(radar[0].topicId, 't-neuro');
  assert.equal(radar[0].lapseCount, 2);
});

test('pdfSmartViewport detects white textbook margins, snaps 2-column zoom, hit-tests ink eraser, and builds straight-line highlights', () => {
  // Create 100x100 white RGBA page with dark ink block in center (x: 20..80, y: 15..85)
  const w = 100;
  const h = 100;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let y = 15; y <= 85; y++) {
    for (let x = 20; x <= 80; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 20;
      rgba[idx + 1] = 20;
      rgba[idx + 2] = 20;
      rgba[idx + 3] = 255;
    }
  }
  const crop = detectContentBoundsFromRgba(rgba, w, h);
  assert.ok(crop.left >= 0.14 && crop.left <= 0.2);
  assert.ok(crop.right >= 0.14 && crop.right <= 0.2);
  assert.ok(crop.effectiveWidthRatio < 0.72);

  // Column snap: tap left -> snaps left; tap left again -> resets full; tap right -> snaps right
  const snapLeft = computeColumnSnapTarget({ tapXRatio: 0.25, currentlySnapped: 'full' });
  assert.equal(snapLeft.column, 'left');
  assert.ok(snapLeft.targetZoom >= 1.7);
  assert.equal(snapLeft.scrollLeftFraction, 0);

  const resetFull = computeColumnSnapTarget({ tapXRatio: 0.25, currentlySnapped: 'left' });
  assert.equal(resetFull.column, 'full');
  assert.equal(resetFull.targetZoom, 1.0);

  const snapRight = computeColumnSnapTarget({ tapXRatio: 0.8, currentlySnapped: 'left' });
  assert.equal(snapRight.column, 'right');
  assert.equal(snapRight.scrollLeftFraction, 1);

  // Ink eraser hit-test
  assert.equal(findHitInkStrokeAnnotation(sampleAnnots, 14, { x: 140, y: 205 }, 14), 'a-ink');
  assert.equal(findHitInkStrokeAnnotation(sampleAnnots, 14, { x: 140, y: 260 }, 14), null);

  // Straight-line highlighter box
  const lineBox = buildStraightLineHighlightBox({ startX: 40, startY: 120, currentX: 240, lineHeightPx: 18 });
  assert.deepEqual(lineBox, { x: 40, y: 111, width: 200, height: 18 });
});

test('inDocSearch locates multi-occurrence and cross-span PDF page matches with bounding rects', () => {
  const spans = [
    { str: 'Dantrolene sodium', x: 50, y: 700, width: 120, height: 12 },
    { str: 'is first-line for malignant hyperthermia.', x: 174, y: 700, width: 220, height: 12 },
    { str: 'Initial dantrolene dose is 2.5 mg/kg IV.', x: 50, y: 680, width: 240, height: 12 },
  ];
  const matches = findMatchesInPageTextItems(spans, 'dantrolene', 12);
  assert.equal(matches.length, 2);
  assert.equal(matches[0].pageNumber, 12);
  assert.ok(matches[0].rects[0].x2 > matches[0].rects[0].x1);
  assert.ok(matches[1].rects[0].y1 < matches[0].rects[0].y1);
});

test('autoBackupScheduler evaluates session/daily/weekly schedules and builds timestamped filenames', () => {
  const nowMs = Date.UTC(2026, 10, 21, 9, 30, 0);
  assert.equal(isAutoBackupDue({ enabled: false, frequency: 'daily' }, nowMs), false);
  assert.equal(
    isAutoBackupDue({ enabled: true, frequency: 'session', lastAutoBackupAt: nowMs - 1000 }, nowMs, 'session_complete'),
    true
  );
  assert.equal(
    isAutoBackupDue({ enabled: true, frequency: 'daily', lastAutoBackupAt: nowMs - 3600_000 }, nowMs, 'startup'),
    false
  );
  assert.equal(
    isAutoBackupDue({ enabled: true, frequency: 'daily', lastAutoBackupAt: nowMs - 90_000_000 }, nowMs, 'startup'),
    true
  );
  assert.equal(
    isAutoBackupDue({ enabled: true, frequency: 'weekly', lastAutoBackupAt: nowMs - 8 * 86_400_000 }, nowMs, 'startup'),
    true
  );
  assert.equal(buildAutoBackupFileName(nowMs), 'vade-autobackup-2026-11-21-0930.json');
});
