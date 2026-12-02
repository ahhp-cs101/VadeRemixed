import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCorePageRange,
  buildExploreTopicFeed,
  buildTopicsFromHeadings,
  buildTopicsFromOutline,
  classifyBoilerplateTitle,
  classifyPageLayout,
  computeBookProgress,
  computeTopicProgress,
  detectTopicTransition,
  findTopicForPage,
  hasTopicReadingActivity,
  markAllTopicsUnreadInBook,
  markTopicUnread,
  markTopicUnreadInBook,
  pickBalancedRandomTopics,
  pickTodaysRead,
  recordVisitedPage,
  recordVisitedPagesBatch,
  scheduleFsrsCard,
  scheduleTopicResurface,
  toggleTopicCompleted,
} from './topicEngine';
import type { PageTextSample, RawOutlineNode, StudyCard, TextbookMeta } from '../types/vade';

test('classifyBoilerplateTitle quarantines front and back matter while keeping clinical topics', () => {
  assert.equal(classifyBoilerplateTitle('Preface'), 'front_matter_title');
  assert.equal(classifyBoilerplateTitle('Table of Contents'), 'front_matter_toc');
  assert.equal(classifyBoilerplateTitle('Contributors'), 'front_matter_title');
  assert.equal(classifyBoilerplateTitle('References'), 'back_matter_references');
  assert.equal(classifyBoilerplateTitle('Subject Index'), 'back_matter_index');
  assert.equal(classifyBoilerplateTitle('1. Neuromuscular Blockade & Sugammadex Reversal'), null);
  assert.equal(classifyBoilerplateTitle('Vasopressors in Septic Shock'), null);
});

test('classifyPageLayout detects unbookmarked TOC, Index, and References pages', () => {
  const tocSample: PageTextSample = {
    pageNumber: 3,
    text: 'Contents\n1. Airway Management ......... 12\n2. Thoracic Anesthesia ....... 48\n3. Shock States .............. 88\n4. Pharmacology .............. 124',
    wordCount: 24,
  };
  assert.equal(classifyPageLayout(tocSample, 300), 'front_matter_toc');

  const indexSample: PageTextSample = {
    pageNumber: 295,
    text: 'Propofol, 112, 118–124\nRocuronium, 42, 48t\nSevoflurane, 88, 91\nSugammadex, 44, 45–47\nVasopressin, 210, 214',
    wordCount: 25,
  };
  assert.equal(classifyPageLayout(indexSample, 300), 'back_matter_index');

  const refSample: PageTextSample = {
    pageNumber: 280,
    text: '1. Thilen SR, et al. Anesthesiology. 2023;138:13-41.\n2. Evans L, et al. Intensive Care Med. 2021;47:1181.\n3. Chrimes N. Br J Anaesth. 2016;117:i20.\n4. Stewart PA. Can J Physiol. 1983;61:1444.',
    wordCount: 38,
  };
  assert.equal(classifyPageLayout(refSample, 300), 'back_matter_references');

  const clinicalSample: PageTextSample = {
    pageNumber: 42,
    text: 'During one-lung ventilation in the lateral decubitus position, hypoxic pulmonary vasoconstriction diverts blood flow away from the non-dependent collapsed lung to limit transpulmonary shunt and preserve arterial oxygenation.',
    wordCount: 31,
  };
  assert.equal(classifyPageLayout(clinicalSample, 300), null);
});

test('buildTopicsFromOutline splits huge chapters into subsections and quarantines boilerplate', () => {
  const outline: RawOutlineNode[] = [
    { title: 'Cover', pageNumber: 1, children: [] },
    { title: 'Preface', pageNumber: 2, children: [] },
    { title: 'Table of Contents', pageNumber: 3, children: [] },
    {
      title: 'Chapter 1: Inhaled Anesthetics',
      pageNumber: 10,
      children: [
        { title: '1.1 MAC and Potency', pageNumber: 10, children: [] },
        { title: '1.2 Cardiovascular Effects', pageNumber: 18, children: [] },
        { title: '1.3 Biotransformation and Toxicity', pageNumber: 26, children: [] },
      ],
    },
    { title: 'Chapter 2: Malignant Hyperthermia', pageNumber: 35, children: [] },
    { title: 'References', pageNumber: 45, children: [] },
    { title: 'Index', pageNumber: 48, children: [] },
  ];

  const { topics, coreStartPage, coreEndPage } = buildTopicsFromOutline('book1', outline, 50);
  const active = topics.filter((t) => !t.excluded);
  const quarantined = topics.filter((t) => t.excluded);

  assert.equal(active.length, 4); // 3 subsections of Ch1 (>16p split) + Ch2
  assert.equal(quarantined.length, 5); // Cover, Preface, TOC, References, Index
  assert.equal(coreStartPage, 10);
  assert.equal(coreEndPage, 44);
  assert.ok(active.every((t) => !/preface|contents|index|references|cover/i.test(t.title)));
});

test('buildTopicsFromHeadings builds topics for bookmark-less PDFs and applyCorePageRange trims cleanly', () => {
  const result = buildTopicsFromHeadings(
    'book2',
    [
      { title: 'Preface', pageNumber: 2, fontSizeRatio: 1.8 },
      { title: 'Chapter 1 Airway Physiology', pageNumber: 8, fontSizeRatio: 1.7 },
      { title: 'Chapter 2 Mechanical Ventilation', pageNumber: 16, fontSizeRatio: 1.7 },
      { title: 'Index', pageNumber: 28, fontSizeRatio: 1.7 },
    ],
    30
  );

  assert.equal(result.detectionMethod, 'typography');
  assert.equal(result.topics.filter((t) => !t.excluded).length, 2);

  const mockBook: TextbookMeta = {
    id: 'book2',
    title: 'Ventilation Manual',
    fileName: 'vent.pdf',
    fileSizeBytes: 5_000_000,
    totalPages: 30,
    addedAt: 1,
    detectionMethod: result.detectionMethod,
    coreStartPage: result.coreStartPage,
    coreEndPage: result.coreEndPage,
    topics: result.topics,
    unsavedAnnotationCount: 0,
  };

  const trimmed = applyCorePageRange(mockBook, 15, 25);
  assert.equal(trimmed.topics.filter((t) => !t.excluded).length, 1);
  assert.equal(trimmed.topics.filter((t) => !t.excluded)[0].title, 'Chapter 2 Mechanical Ventilation');
});

test('pickTodaysRead never selects quarantined topics and respects length preference', () => {
  const books: TextbookMeta[] = [
    {
      id: 'b1',
      title: 'Miller Test',
      fileName: 'miller.pdf',
      fileSizeBytes: 120_000_000,
      totalPages: 100,
      addedAt: 1,
      detectionMethod: 'outline',
      coreStartPage: 10,
      coreEndPage: 90,
      unsavedAnnotationCount: 0,
      topics: [
        { id: 't_pref', bookId: 'b1', title: 'Preface', startPage: 2, endPage: 4, pageCount: 3, depth: 0, excluded: true, quarantineReason: 'front_matter_title', status: 'unread', readCount: 0 },
        { id: 't_short', bookId: 'b1', title: 'Sugammadex Dosing', startPage: 10, endPage: 12, pageCount: 3, depth: 0, excluded: false, status: 'unread', readCount: 0 },
        { id: 't_deep', bookId: 'b1', title: 'Cardiopulmonary Bypass', startPage: 20, endPage: 34, pageCount: 15, depth: 0, excluded: false, status: 'unread', readCount: 0 },
      ],
    },
  ];

  const shortPick = pickTodaysRead(books, { lengthPreference: 'short', seed: 42 });
  assert.ok(shortPick);
  assert.equal(shortPick.topic.id, 't_short');

  const deepPick = pickTodaysRead(books, { lengthPreference: 'deep', seed: 42 });
  assert.ok(deepPick);
  assert.equal(deepPick.topic.id, 't_deep');
});

test('FSRS card scheduling and topic resurfacing order intervals accurately', () => {
  const now = 1_700_000_000_000;
  const baseCard: StudyCard = {
    id: 'c1',
    bookId: 'b1',
    bookTitle: 'Test Book',
    topicId: 't1',
    topicTitle: 'MH Crisis',
    pageNumber: 12,
    front: 'Initial dantrolene bolus?',
    back: '2.5 mg/kg IV rapid push',
    createdAt: now - 1000,
    stabilityDays: 1,
    difficulty: 5,
    reps: 0,
    lapses: 0,
    dueAt: now,
  };

  const again = scheduleFsrsCard(baseCard, 'again', now).updated;
  const hard = scheduleFsrsCard(baseCard, 'hard', now).updated;
  const good = scheduleFsrsCard(baseCard, 'good', now).updated;
  const easy = scheduleFsrsCard(baseCard, 'easy', now).updated;

  assert.ok(again.dueAt < hard.dueAt);
  assert.ok(hard.dueAt < good.dueAt);
  assert.ok(good.dueAt < easy.dueAt);
  assert.equal(again.lapses, 1);

  const topic = {
    id: 't1',
    bookId: 'b1',
    title: 'MH',
    startPage: 12,
    endPage: 13,
    pageCount: 2,
    depth: 0,
    excluded: false,
    status: 'unread' as const,
    readCount: 0,
  };
  const shaky = scheduleTopicResurface(topic, 'shaky', now);
  const mastered = scheduleTopicResurface(topic, 'mastered', now);
  assert.ok((shaky.nextDueAt ?? 0) < (mastered.nextDueAt ?? 0));
});

test('recordVisitedPage tracks visited history without auto-completing or inflating topic progress', () => {
  const r1 = recordVisitedPage(undefined, 12);
  assert.deepEqual(r1.next, [12]);
  assert.equal(r1.changed, true);

  const rDup = recordVisitedPage(r1.next, 12);
  assert.equal(rDup.changed, false);

  const r2 = recordVisitedPage(r1.next, 10);
  assert.deepEqual(r2.next, [10, 12]);

  const topic = {
    id: 't_prog',
    bookId: 'b1',
    title: 'Airway Management',
    startPage: 10,
    endPage: 13,
    pageCount: 4,
    depth: 0,
    excluded: false,
    status: 'unread' as const,
    readCount: 0,
  };

  assert.deepEqual(computeTopicProgress(topic, []), {
    pagesRead: 0,
    totalPages: 4,
    percent: 0,
    state: 'unread',
  });

  // Scrolling through all pages of a topic leaves it unread until the user marks it complete
  assert.deepEqual(computeTopicProgress(topic, [10, 11, 12, 13]), {
    pagesRead: 0,
    totalPages: 4,
    percent: 0,
    state: 'unread',
  });

  const markedDone = toggleTopicCompleted(topic, 'solid', 1_700_000_000_000);
  assert.deepEqual(computeTopicProgress(markedDone, []), {
    pagesRead: 4,
    totalPages: 4,
    percent: 100,
    state: 'completed',
  });

  const unmarked = toggleTopicCompleted(markedDone, 'solid', 1_700_000_001_000);
  assert.equal(unmarked.status, 'unread');
  assert.equal(computeTopicProgress(unmarked, [10, 11, 12, 13]).state, 'unread');

  const bookProgress = computeBookProgress({
    id: 'b1',
    title: 'Test',
    fileName: 't.pdf',
    fileSizeBytes: 1000,
    totalPages: 20,
    addedAt: 0,
    detectionMethod: 'outline',
    coreStartPage: 1,
    coreEndPage: 20,
    unsavedAnnotationCount: 0,
    visitedPages: [10, 11, 12, 13],
    topics: [
      topic,
      { ...topic, id: 't2', startPage: 14, endPage: 15, pageCount: 2, status: 'completed' },
      { ...topic, id: 't_ex', startPage: 1, endPage: 2, pageCount: 2, excluded: true },
    ],
  });
  assert.equal(bookProgress.totalTopics, 2);
  assert.equal(bookProgress.completedCount, 1);
  assert.equal(bookProgress.overallPercent, 50);
});

test('findTopicForPage and detectTopicTransition detect topic boundary crossings accurately', () => {
  const topics = [
    { id: 't_front', bookId: 'b1', title: 'Preface', startPage: 1, endPage: 3, pageCount: 3, depth: 0, excluded: true, status: 'unread' as const, readCount: 0 },
    { id: 't1', bookId: 'b1', title: '1. Airway Physiology', startPage: 4, endPage: 5, pageCount: 2, depth: 0, excluded: false, status: 'unread' as const, readCount: 0 },
    { id: 't2', bookId: 'b1', title: '2. Volatile Anesthetics', startPage: 6, endPage: 8, pageCount: 3, depth: 0, excluded: false, status: 'unread' as const, readCount: 0 },
  ];

  // Preferred topic stays active while on its pages, then hands off when crossing into next topic
  assert.equal(findTopicForPage(topics, 5, 't1')?.id, 't1');
  assert.equal(findTopicForPage(topics, 6, 't1')?.id, 't2');

  // Same topic navigation returns null
  assert.equal(detectTopicTransition(topics, 4, 5), null);
  assert.equal(detectTopicTransition(topics, 5, 5), null);

  // Forward crossing from t1 -> t2
  const fwd = detectTopicTransition(topics, 5, 6);
  assert.ok(fwd);
  assert.equal(fwd.direction, 'forward');
  assert.equal(fwd.fromTopic?.id, 't1');
  assert.equal(fwd.toTopic.id, 't2');

  // Backward crossing from t2 -> t1
  const bwd = detectTopicTransition(topics, 6, 5);
  assert.ok(bwd);
  assert.equal(bwd.direction, 'backward');
  assert.equal(bwd.fromTopic?.id, 't2');
  assert.equal(bwd.toTopic.id, 't1');

  // Crossing from excluded front matter into first topic
  const enterCore = detectTopicTransition(topics, 3, 4);
  assert.ok(enterCore);
  assert.equal(enterCore.fromTopic, undefined);
  assert.equal(enterCore.toTopic.id, 't1');

  // Moving into excluded front matter returns null
  assert.equal(detectTopicTransition(topics, 4, 3), null);
});

test('recordVisitedPagesBatch deduplicates, sorts, and reports unchanged batches cleanly', () => {
  const first = recordVisitedPagesBatch([10, 20], [15, 10, 5, 25, 15, 0, -2]);
  assert.equal(first.changed, true);
  assert.deepEqual(first.next, [5, 10, 15, 20, 25]);

  const dup = recordVisitedPagesBatch(first.next, [10, 25]);
  assert.equal(dup.changed, false);
  assert.equal(dup.next, first.next);
});

test('findTopicForPage and detectTopicTransition scale accurately across 3,000+ topics via binary search', () => {
  const largeTopics = Array.from({ length: 3000 }, (_, i) => ({
    id: `t_${i + 1}`,
    bookId: 'mega',
    title: `Topic ${i + 1}`,
    startPage: i * 4 + 1,
    endPage: i * 4 + 4,
    pageCount: 4,
    depth: 0,
    excluded: i === 0 || i === 2999,
    status: 'unread' as const,
    readCount: 0,
  }));

  // Excluded boundary topics are skipped
  assert.equal(findTopicForPage(largeTopics, 2), undefined);
  assert.equal(findTopicForPage(largeTopics, 12000), undefined);

  // Exact lookup in the middle and tail
  assert.equal(findTopicForPage(largeTopics, 5)?.id, 't_2');
  assert.equal(findTopicForPage(largeTopics, 6002)?.id, 't_1501');
  assert.equal(findTopicForPage(largeTopics, 11996)?.id, 't_2999');

  // Boundary transition across deep pages
  const transition = detectTopicTransition(largeTopics, 6000, 6001);
  assert.ok(transition);
  assert.equal(transition.direction, 'forward');
  assert.equal(transition.fromTopic?.id, 't_1500');
  assert.equal(transition.toTopic.id, 't_1501');
});

test('buildExploreTopicFeed interleaves topics fairly across books, filters cleanly, and supports deterministic shuffle', () => {
  const books: TextbookMeta[] = [
    {
      id: 'miller',
      title: "Miller's Anesthesia",
      fileName: 'miller.pdf',
      fileSizeBytes: 50_000_000,
      totalPages: 400,
      addedAt: 1000,
      detectionMethod: 'outline',
      coreStartPage: 10,
      coreEndPage: 390,
      unsavedAnnotationCount: 0,
      visitedPages: [20, 21],
      topics: [
        { id: 'm_ex', bookId: 'miller', title: 'Preface', startPage: 1, endPage: 5, pageCount: 5, depth: 0, excluded: true, status: 'unread', readCount: 0 },
        { id: 'm1', bookId: 'miller', title: 'Airway Management', startPage: 10, endPage: 18, pageCount: 9, depth: 0, excluded: false, status: 'completed', readCount: 1 },
        { id: 'm2', bookId: 'miller', title: 'Neuromuscular Blockade', startPage: 20, endPage: 25, pageCount: 6, depth: 0, excluded: false, status: 'unread', readCount: 0 },
        { id: 'm3', bookId: 'miller', title: 'Volatile Anesthetics', startPage: 30, endPage: 38, pageCount: 9, depth: 0, excluded: false, status: 'unread', readCount: 0 },
      ],
    },
    {
      id: 'stoelting',
      title: 'Stoelting Pharmacology',
      fileName: 'stoelting.pdf',
      fileSizeBytes: 30_000_000,
      totalPages: 300,
      addedAt: 2000,
      detectionMethod: 'outline',
      coreStartPage: 5,
      coreEndPage: 290,
      unsavedAnnotationCount: 0,
      visitedPages: [],
      topics: [
        { id: 's1', bookId: 'stoelting', title: 'Local Anesthetics', startPage: 5, endPage: 14, pageCount: 10, depth: 0, excluded: false, status: 'unread', readCount: 0 },
        { id: 's2', bookId: 'stoelting', title: 'Opioid Pharmacology', startPage: 15, endPage: 24, pageCount: 10, depth: 0, excluded: false, status: 'unread', readCount: 0 },
      ],
    },
  ];

  // Round-robin interleaves across textbooks, excludes quarantined topics, and keeps scrolled topics unread
  const all = buildExploreTopicFeed(books);
  assert.equal(all.totalActiveTopics, 5);
  assert.equal(all.items.length, 5);
  assert.deepEqual(all.countsByStatus, { all: 5, unread: 4, in_progress: 0, completed: 1 });
  assert.ok(!all.items.some((i) => i.topic.id === 'm_ex'));
  assert.deepEqual(
    all.items.map((i) => i.book.id),
    ['stoelting', 'miller', 'stoelting', 'miller', 'miller']
  );

  // Status filters strictly follow explicit user completion (never visitedPages scrolling)
  const completed = buildExploreTopicFeed(books, { status: 'completed' });
  assert.deepEqual(completed.items.map((i) => i.topic.id), ['m1']);

  const unread = buildExploreTopicFeed(books, { status: 'unread' });
  assert.deepEqual(
    new Set(unread.items.map((i) => i.topic.id)),
    new Set(['m2', 'm3', 's1', 's2'])
  );

  // Search query matches topic title or book title
  const search = buildExploreTopicFeed(books, { query: 'local' });
  assert.deepEqual(search.items.map((i) => i.topic.id), ['s1']);

  // Book filter restricts to a single book
  const singleBook = buildExploreTopicFeed(books, { bookId: 'stoelting' });
  assert.deepEqual(singleBook.items.map((i) => i.topic.id), ['s1', 's2']);

  // Seeded shuffle is deterministic and preserves all items
  const shufA = buildExploreTopicFeed(books, { shuffleSeed: 12345 });
  const shufB = buildExploreTopicFeed(books, { shuffleSeed: 12345 });
  assert.deepEqual(
    shufA.items.map((i) => i.topic.id),
    shufB.items.map((i) => i.topic.id)
  );
  assert.equal(shufA.items.length, 5);
});

test('markTopicUnreadInBook and markAllTopicsUnreadInBook reset done and visited/in-progress topics', () => {
  const book: TextbookMeta = {
    id: 'b_unread',
    title: 'Anesthesia Essentials',
    fileName: 'essentials.pdf',
    fileSizeBytes: 5_000_000,
    totalPages: 40,
    addedAt: 1000,
    detectionMethod: 'outline',
    coreStartPage: 1,
    coreEndPage: 40,
    unsavedAnnotationCount: 0,
    visitedPages: [3, 4, 5, 11, 12],
    topics: [
      {
        id: 't_done',
        bookId: 'b_unread',
        title: 'Airway',
        startPage: 1,
        endPage: 5,
        pageCount: 5,
        depth: 0,
        excluded: false,
        status: 'completed',
        confidence: 'mastered',
        lastReadAt: 5000,
        nextDueAt: 999999,
        readCount: 2,
      },
      {
        id: 't_in_prog',
        bookId: 'b_unread',
        title: 'Ventilation',
        startPage: 10,
        endPage: 15,
        pageCount: 6,
        depth: 0,
        excluded: false,
        status: 'unread',
        readCount: 0,
      },
      {
        id: 't_fresh',
        bookId: 'b_unread',
        title: 'Monitoring',
        startPage: 20,
        endPage: 25,
        pageCount: 6,
        depth: 0,
        excluded: false,
        status: 'unread',
        readCount: 0,
      },
    ],
  };

  assert.equal(hasTopicReadingActivity(book.topics[0], book.visitedPages), true);
  assert.equal(hasTopicReadingActivity(book.topics[1], book.visitedPages), true);
  assert.equal(hasTopicReadingActivity(book.topics[2], book.visitedPages), false);

  const resetInProg = markTopicUnreadInBook(book, 't_in_prog');
  assert.equal(hasTopicReadingActivity(resetInProg.topics[1], resetInProg.visitedPages), false);
  // Done topic visitedPages remain untouched while in-progress pages are stripped
  assert.deepEqual(resetInProg.visitedPages, [3, 4, 5]);

  const resetDone = markTopicUnreadInBook(resetInProg, 't_done');
  assert.equal(resetDone.topics[0].status, 'unread');
  assert.equal(resetDone.topics[0].confidence, undefined);
  assert.equal(resetDone.topics[0].readCount, 0);
  assert.deepEqual(resetDone.visitedPages, []);

  const clearedDone = markTopicUnread(book.topics[0]);
  assert.equal(clearedDone.status, 'unread');
  assert.equal(clearedDone.lastReadAt, undefined);

  const allCleared = markAllTopicsUnreadInBook(book);
  assert.ok(allCleared.topics.every((t) => t.status === 'unread' && t.readCount === 0));
  assert.deepEqual(allCleared.visitedPages, []);
});

test('pickBalancedRandomTopics supports single, multi, and all-library scopes without mega-book hijacking', () => {
  const megaTopics = Array.from({ length: 1000 }, (_, i) => ({
    id: `mega_${i}`,
    bookId: 'mega',
    title: `Mega Chapter ${i}`,
    startPage: i * 4 + 1,
    endPage: i * 4 + 4,
    pageCount: 4,
    depth: 0,
    excluded: false,
    status: 'unread' as const,
    readCount: 0,
  }));

  const smallATopics = Array.from({ length: 6 }, (_, i) => ({
    id: `smallA_${i}`,
    bookId: 'smallA',
    title: `Crisis Card ${i}`,
    startPage: i * 2 + 1,
    endPage: i * 2 + 2,
    pageCount: 2,
    depth: 0,
    excluded: false,
    status: 'unread' as const,
    readCount: 0,
  }));

  const smallBTopics = Array.from({ length: 6 }, (_, i) => ({
    id: `smallB_${i}`,
    bookId: 'smallB',
    title: `Regional Block ${i}`,
    startPage: i * 3 + 1,
    endPage: i * 3 + 3,
    pageCount: 3,
    depth: 0,
    excluded: false,
    status: 'unread' as const,
    readCount: 0,
  }));

  const library: TextbookMeta[] = [
    {
      id: 'mega',
      title: 'Massive Encyclopedia',
      fileName: 'mega.pdf',
      fileSizeBytes: 400_000_000,
      totalPages: 4000,
      addedAt: 1000,
      detectionMethod: 'outline',
      coreStartPage: 1,
      coreEndPage: 4000,
      unsavedAnnotationCount: 0,
      topics: megaTopics,
    },
    {
      id: 'smallA',
      title: 'Pocket Crisis Manual',
      fileName: 'crisis.pdf',
      fileSizeBytes: 2_000_000,
      totalPages: 24,
      addedAt: 2000,
      detectionMethod: 'outline',
      coreStartPage: 1,
      coreEndPage: 24,
      unsavedAnnotationCount: 0,
      topics: smallATopics,
    },
    {
      id: 'smallB',
      title: 'Regional Atlas',
      fileName: 'regional.pdf',
      fileSizeBytes: 4_000_000,
      totalPages: 30,
      addedAt: 3000,
      detectionMethod: 'outline',
      coreStartPage: 1,
      coreEndPage: 30,
      unsavedAnnotationCount: 0,
      topics: smallBTopics,
    },
  ];

  // 1. Single-book mode returns topics strictly from that single book
  const singleRes = pickBalancedRandomTopics(library, {
    scopeMode: 'single',
    bookIds: ['smallA'],
    count: 4,
    seed: 42,
  });
  assert.equal(singleRes.picks.length, 4);
  assert.ok(singleRes.picks.every((p) => p.book.id === 'smallA'));

  // 2. Multi-book mode selects exclusively from the chosen subset & balances evenly
  const multiRes = pickBalancedRandomTopics(library, {
    scopeMode: 'multi',
    bookIds: ['mega', 'smallB'],
    count: 6,
    seed: 42,
  });
  assert.equal(multiRes.picks.length, 6);
  assert.equal(multiRes.picks.filter((p) => p.book.id === 'mega').length, 3);
  assert.equal(multiRes.picks.filter((p) => p.book.id === 'smallB').length, 3);
  assert.equal(multiRes.picks.filter((p) => p.book.id === 'smallA').length, 0);

  // 3. All-library mode balances evenly across 1000-topic mega book and 6-topic manuals
  const allRes = pickBalancedRandomTopics(library, {
    scopeMode: 'all',
    count: 6,
    seed: 77,
  });
  assert.equal(allRes.picks.length, 6);
  assert.equal(allRes.picks.filter((p) => p.book.id === 'mega').length, 2);
  assert.equal(allRes.picks.filter((p) => p.book.id === 'smallA').length, 2);
  assert.equal(allRes.picks.filter((p) => p.book.id === 'smallB').length, 2);

  // Feed multi-book filtering matches multi-book scope
  const multiFeed = buildExploreTopicFeed(library, {
    scopeMode: 'multi',
    bookIds: ['smallA', 'smallB'],
  });
  assert.equal(multiFeed.items.length, 12);
  assert.ok(multiFeed.items.every((i) => i.book.id !== 'mega'));

  // Search query & status filter inside balanced random picks
  library[1].topics[0] = { ...library[1].topics[0], status: 'completed' };
  const doneOnly = pickBalancedRandomTopics(library, {
    scopeMode: 'all',
    status: 'completed',
    count: 6,
    seed: 1,
  });
  assert.equal(doneOnly.picks.length, 1);
  assert.equal(doneOnly.picks[0].book.id, 'smallA');

  const queryRes = pickBalancedRandomTopics(library, {
    scopeMode: 'all',
    query: 'Manual',
    count: 6,
    seed: 1,
  });
  assert.equal(queryRes.picks.length, 6);
  assert.ok(queryRes.picks.every((p) => p.book.id === 'smallA'));
});



