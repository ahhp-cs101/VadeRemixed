import test from 'node:test';
import assert from 'node:assert/strict';
import type { PdfAnnotation, StudyCard, TextbookMeta, TopicSection } from '../types/vade';
import type { IndexedPageTextEntry } from './searchIndexEngine';
import {
  buildCrossTextbookLookup,
  extractClinicalLookupKeywords,
} from './crossTextbookLookup';
import { pickNextSmartTopic } from './passageIntelligence';

function makeTopic(overrides: Partial<TopicSection> & { id: string; title: string }): TopicSection {
  const startPage = overrides.startPage ?? 1;
  const endPage = overrides.endPage ?? startPage + 3;
  return {
    id: overrides.id,
    bookId: overrides.bookId ?? 'book-default',
    title: overrides.title,
    chapterTitle: overrides.chapterTitle,
    contextBreadcrumb: overrides.contextBreadcrumb,
    startPage,
    endPage,
    pageCount: overrides.pageCount ?? Math.max(1, endPage - startPage + 1),
    depth: overrides.depth ?? 0,
    excluded: overrides.excluded ?? false,
    status: overrides.status ?? 'unread',
    confidence: overrides.confidence,
    readCount: overrides.readCount ?? 0,
    rotationTags: overrides.rotationTags,
    localExcerpt: overrides.localExcerpt,
    passages: overrides.passages,
    clinicalDensityScore: overrides.clinicalDensityScore,
  };
}

function makeBook(overrides: Partial<TextbookMeta> & { id: string; title: string; topics: TopicSection[] }): TextbookMeta {
  const totalPages = overrides.totalPages ?? 120;
  return {
    id: overrides.id,
    title: overrides.title,
    fileName: overrides.fileName ?? `${overrides.id}.pdf`,
    fileSizeBytes: overrides.fileSizeBytes ?? 500_000,
    totalPages,
    addedAt: overrides.addedAt ?? 1_700_000_000_000,
    detectionMethod: overrides.detectionMethod ?? 'outline',
    coreStartPage: overrides.coreStartPage ?? 1,
    coreEndPage: overrides.coreEndPage ?? totalPages,
    topics: overrides.topics.map((t) => ({ ...t, bookId: overrides.id })),
    unsavedAnnotationCount: overrides.unsavedAnnotationCount ?? 0,
    bookmarks: overrides.bookmarks ?? [],
    rotationTags: overrides.rotationTags,
  };
}

test('extractClinicalLookupKeywords extracts phrases, clinical acronyms, and drug terms while filtering bare doses and cue phrases', () => {
  const keywords = extractClinicalLookupKeywords({
    topicTitle: 'Chapter 12: Malignant Hyperthermia Crisis Protocol',
    chapterTitle: 'Perioperative Emergencies',
    passageHeading: 'Dantrolene Administration & EtCO2 Monitoring',
    passageExcerpt:
      'Sudden rise in EtCO2 and masseter spasm require immediate dantrolene 2.5 mg/kg IV and discontinuation of sevoflurane.',
    clinicalTerms: ['2.5 mg/kg', 'never wait', 'dantrolene', 'sevoflurane'],
  });

  assert.ok(keywords.length >= 3 && keywords.length <= 5, `Expected 3-5 keywords, got ${keywords.length}`);
  assert.ok(
    keywords.some((k) => /malignant hyperthermia/i.test(k)),
    `Expected Malignant Hyperthermia phrase in ${JSON.stringify(keywords)}`
  );
  assert.ok(
    keywords.some((k) => /dantrolene/i.test(k)),
    `Expected Dantrolene in ${JSON.stringify(keywords)}`
  );
  assert.ok(
    !keywords.some((k) => /\d+\s*mg/i.test(k)),
    `Bare numeric doses should be excluded: ${JSON.stringify(keywords)}`
  );
  assert.ok(
    !keywords.some((k) => /^(?:never wait|protocol|crisis)$/i.test(k)),
    `Generic cue phrases should be excluded: ${JSON.stringify(keywords)}`
  );
});

test('buildCrossTextbookLookup prioritizes other textbooks and spans topics, bookmarks, highlights, cards, and indexed pages', () => {
  const activeBook = makeBook({
    id: 'book-miller',
    title: 'Miller Anesthesia',
    topics: [
      makeTopic({
        id: 't-mh-active',
        title: 'Malignant Hyperthermia Crisis',
        startPage: 10,
        endPage: 14,
      }),
      makeTopic({
        id: 't-same-book-related',
        title: 'Volatile Anesthetics and Sevoflurane',
        startPage: 30,
        endPage: 35,
        localExcerpt: 'Sevoflurane is a known trigger for malignant hyperthermia in susceptible patients.',
      }),
    ],
    bookmarks: [
      {
        id: 'bm-1',
        pageNumber: 12,
        label: 'Dantrolene Emergency Dosing Protocol',
        category: 'dosing',
        createdAt: 1000,
      },
    ],
  });

  const otherBook = makeBook({
    id: 'book-pharm',
    title: 'Stoelting Pharmacology',
    topics: [
      makeTopic({
        id: 't-other-dantrolene',
        title: 'Dantrolene and Skeletal Muscle Relaxants',
        startPage: 44,
        endPage: 50,
        localExcerpt: 'Dantrolene inhibits RyR1 calcium release during malignant hyperthermia.',
      }),
    ],
  });

  const annotations: PdfAnnotation[] = [
    {
      id: 'ann-1',
      bookId: 'book-pharm',
      pageNumber: 46,
      kind: 'highlight',
      selectedText: 'Dantrolene loading dose 2.5 mg/kg IV every 5 minutes until EtCO2 normalizes.',
      noteText: 'Key MH reversal dose',
      color: 'rose',
      rects: [],
      createdAt: 2000,
      updatedAt: 2000,
      syncedToPdf: true,
      source: 'vade',
    },
  ];

  const cards: StudyCard[] = [
    {
      id: 'card-1',
      bookId: 'book-miller',
      bookTitle: 'Miller Anesthesia',
      topicId: 't-mh-active',
      topicTitle: 'Malignant Hyperthermia Crisis',
      pageNumber: 11,
      front: 'Earliest sensitive sign of Malignant Hyperthermia under general anesthesia?',
      back: 'Unexplained steep rise in EtCO2 despite constant ventilation.',
      dueAt: 0,
      stabilityDays: 1,
      difficulty: 5,
      reps: 0,
      lapses: 0,
      createdAt: 1000,
    },
  ];

  const indexedPagesByBook: Record<string, IndexedPageTextEntry[]> = {
    'book-pharm': [
      {
        id: 'book-pharm::88',
        bookId: 'book-pharm',
        pageNumber: 88,
        text: 'Malignant hyperthermia crisis kit must stock 36 vials of dantrolene or Ryanodex.',
        updatedAt: 1000,
      },
    ],
  };

  const res = buildCrossTextbookLookup({
    activeBookId: 'book-miller',
    activeTopicId: 't-mh-active',
    keywords: ['Malignant Hyperthermia', 'Dantrolene', 'EtCO2'],
    books: [activeBook, otherBook],
    annotations,
    cards,
    indexedPagesByBook,
  });

  assert.ok(res.hits.length >= 5, `Expected hits across all sources, got ${res.hits.length}`);
  assert.ok(res.otherBookHitCount >= 3, 'Expected hits from other textbook');
  // Other-book topic match should rank first due to cross-volume synthesis boost
  assert.equal(res.hits[0].bookId, 'book-pharm');
  assert.equal(res.hits[0].isOtherBook, true);
  // Active topic itself must never appear as a topic hit
  assert.ok(!res.hits.some((h) => h.kind === 'topic' && h.topicId === 't-mh-active'));
  // Verify all 5 source kinds are represented
  assert.ok(res.countsByKind.topic >= 1);
  assert.ok(res.countsByKind.bookmark >= 1);
  assert.ok(res.countsByKind.annotation >= 1);
  assert.ok(res.countsByKind.card >= 1);
  assert.ok(res.countsByKind.page_text >= 1);

  // Single keyword filter narrows results accurately
  const filtered = buildCrossTextbookLookup({
    activeBookId: 'book-miller',
    activeTopicId: 't-mh-active',
    keywords: ['Malignant Hyperthermia', 'Dantrolene', 'EtCO2'],
    selectedKeyword: 'EtCO2',
    books: [activeBook, otherBook],
    annotations,
    cards,
    indexedPagesByBook,
  });
  assert.ok(filtered.hits.length >= 2);
  assert.ok(filtered.hits.every((h) => h.matchedTerms.includes('EtCO2')));
});

test('pickNextSmartTopic combines aimed priority ranking with skip memory and clean wrap-around', () => {
  const book = makeBook({
    id: 'book-1',
    title: 'Clinical Anesthesia',
    topics: [
      makeTopic({ id: 't1', title: 'Basic Physics of Gases', startPage: 1, endPage: 3, pageCount: 3 }),
      makeTopic({
        id: 't2',
        title: 'Airway Crisis & Difficult Intubation',
        startPage: 4,
        endPage: 7,
        pageCount: 4,
        confidence: 'shaky',
      }),
      makeTopic({
        id: 't3',
        title: 'Cardiac Anesthesia & Hemodynamics',
        startPage: 8,
        endPage: 11,
        pageCount: 4,
        rotationTags: ['Cardiac'],
      }),
      makeTopic({
        id: 't-excluded',
        title: 'Index',
        startPage: 100,
        endPage: 105,
        excluded: true,
      }),
    ],
  });

  // 1st click from t1: skips t1, chooses weak/high-yield t2 first
  const step1 = pickNextSmartTopic({
    book,
    currentTopicId: 't1',
    skippedTopicIds: new Set(),
    weakTopicIds: new Set(['t2']),
    rotationTag: 'Cardiac',
    lengthPreference: 'any',
    granularity: 'passage',
  });
  assert.ok(step1);
  assert.equal(step1.pick.topic.id, 't2');
  assert.equal(step1.wrappedAround, false);
  assert.ok(step1.nextSkippedTopicIds.has('t1'));

  // 2nd click from t2: skips t1 & t2, chooses Cardiac rotation topic t3
  const step2 = pickNextSmartTopic({
    book,
    currentTopicId: step1.pick.topic.id,
    skippedTopicIds: step1.nextSkippedTopicIds,
    weakTopicIds: new Set(['t2']),
    rotationTag: 'Cardiac',
    lengthPreference: 'any',
    granularity: 'passage',
  });
  assert.ok(step2);
  assert.equal(step2.pick.topic.id, 't3');
  assert.equal(step2.wrappedAround, false);

  // 3rd click from t3: all eligible topics seen -> wraps around cleanly without repeating t3
  const step3 = pickNextSmartTopic({
    book,
    currentTopicId: step2.pick.topic.id,
    skippedTopicIds: step2.nextSkippedTopicIds,
    weakTopicIds: new Set(['t2']),
    rotationTag: 'Cardiac',
    lengthPreference: 'any',
    granularity: 'passage',
  });
  assert.ok(step3);
  assert.equal(step3.wrappedAround, true);
  assert.notEqual(step3.pick.topic.id, 't3');
  assert.equal(step3.pick.topic.id, 't2');
});

test('pickNextSmartTopic honors lengthPreference when matching topics exist', () => {
  const book = makeBook({
    id: 'book-len',
    title: 'ICU Reference',
    topics: [
      makeTopic({ id: 'long-1', title: 'Comprehensive Sepsis Protocol', startPage: 1, endPage: 20, pageCount: 20 }),
      makeTopic({ id: 'short-1', title: 'Vasopressor Quick Reference', startPage: 21, endPage: 23, pageCount: 3 }),
      makeTopic({ id: 'short-2', title: 'Ventilator Weaning Checklist', startPage: 24, endPage: 26, pageCount: 3 }),
    ],
  });

  const res = pickNextSmartTopic({
    book,
    currentTopicId: 'short-1',
    skippedTopicIds: new Set(),
    lengthPreference: 'short',
    granularity: 'passage',
  });

  assert.ok(res);
  assert.equal(res.pick.topic.id, 'short-2');
});
