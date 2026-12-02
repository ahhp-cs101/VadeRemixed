import test from 'node:test';
import assert from 'node:assert/strict';
import type { PdfAnnotation, StudyCard, TextbookMeta, TopicSection } from '../types/vade';
import type { IndexedPageTextEntry } from './searchIndexEngine';
import {
  buildCrossTextbookLookup,
  extractClinicalLookupKeywords,
} from './crossTextbookLookup';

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
