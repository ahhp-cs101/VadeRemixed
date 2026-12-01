import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildStorageHealthSummary,
  computeBookDeleteImpact,
  findMissingPdfBookIds,
  findOrphanedCardImageIds,
} from './storageHygiene';
import { parseAndValidateVadeBackup, serializeLightweightSyncPackage } from './backupRestore';
import type { PdfAnnotation, StudyCard, TextbookMeta } from '../types/vade';

function makeBook(id: string, overrides?: Partial<TextbookMeta>): TextbookMeta {
  return {
    id,
    title: `Book ${id}`,
    fileName: `${id}.pdf`,
    fileSizeBytes: 5_000_000,
    totalPages: 100,
    addedAt: 1000,
    detectionMethod: 'outline',
    coreStartPage: 1,
    coreEndPage: 100,
    topics: [],
    unsavedAnnotationCount: 0,
    ...overrides,
  };
}

function makeCard(id: string, bookId: string, imageBlobId?: string): StudyCard {
  return {
    id,
    bookId,
    bookTitle: `Book ${bookId}`,
    topicId: 't1',
    topicTitle: 'Topic 1',
    pageNumber: 5,
    front: 'Q?',
    back: 'A!',
    imageBlobId,
    createdAt: 1000,
    stabilityDays: 1,
    difficulty: 5,
    reps: 0,
    lapses: 0,
    dueAt: 1000,
  };
}

test('computeBookDeleteImpact separates exclusive diagram blobs from blobs shared by other books', () => {
  const bookA = makeBook('bookA', {
    bookmarks: [
      { id: 'bm1', pageNumber: 4, label: 'Dosing', category: 'dosing', createdAt: 1000 },
    ],
  });
  const annotations: PdfAnnotation[] = [
    {
      id: 'a1',
      bookId: 'bookA',
      pageNumber: 4,
      kind: 'highlight',
      color: 'amber',
      rects: [],
      createdAt: 1000,
      source: 'vade',
      syncedToPdf: false,
    },
  ];
  const cards: StudyCard[] = [
    makeCard('c1', 'bookA', 'img_exclusive'),
    makeCard('c2', 'bookA', 'img_shared'),
    makeCard('c3', 'bookB', 'img_shared'),
  ];

  const impact = computeBookDeleteImpact(bookA, annotations, cards);
  assert.equal(impact.annotationCount, 1);
  assert.equal(impact.bookmarkCount, 1);
  assert.equal(impact.linkedCardCount, 2);
  assert.deepEqual(impact.exclusiveImageBlobIds, ['img_exclusive']);
  assert.equal(impact.sharedImageBlobCount, 1);
});

test('findOrphanedCardImageIds and findMissingPdfBookIds detect hygiene issues accurately', () => {
  const cards = [makeCard('c1', 'bookA', 'img_live')];
  const orphans = findOrphanedCardImageIds(['img_live', 'img_orphan_1', 'img_orphan_2'], cards);
  assert.deepEqual(orphans, ['img_orphan_1', 'img_orphan_2']);

  const books = [
    makeBook('web_ok'),
    makeBook('web_missing'),
    makeBook('saf_ok', { nativeSafUri: 'content://saf/ok' }),
    makeBook('saf_revoked', { nativeSafUri: 'content://saf/revoked' }),
  ];
  const missing = findMissingPdfBookIds(
    books,
    new Set(['web_ok']),
    new Set(['content://saf/ok'])
  );
  assert.deepEqual(missing, ['web_missing', 'saf_revoked']);
});

test('buildStorageHealthSummary aggregates quota, indexing coverage, unsaved marks, missing PDFs, and orphans', () => {
  const books = [
    makeBook('b1', { totalPages: 100 }),
    makeBook('b2', { totalPages: 300 }),
  ];
  const summary = buildStorageHealthSummary({
    persisted: true,
    usageBytes: 25_000_000,
    quotaBytes: 100_000_000,
    books,
    existingBlobBookIds: new Set(['b1']),
    annotations: [
      {
        id: 'ann1',
        bookId: 'b1',
        pageNumber: 2,
        kind: 'highlight',
        color: 'amber',
        rects: [],
        createdAt: 1000,
        source: 'vade',
        syncedToPdf: false,
      },
      {
        id: 'ann2',
        bookId: 'b1',
        pageNumber: 3,
        kind: 'highlight',
        color: 'amber',
        rects: [],
        createdAt: 1000,
        source: 'vade',
        syncedToPdf: true,
      },
    ],
    cards: [makeCard('c1', 'b1', 'img_live')],
    storedCardImages: [
      { id: 'img_live', sizeBytes: 12_000 },
      { id: 'img_dead', sizeBytes: 48_000 },
    ],
    indexedPageCountsByBook: { b1: 100, b2: 100 },
  });

  assert.equal(summary.usagePercent, 25);
  assert.deepEqual(summary.missingPdfBookIds, ['b2']);
  assert.equal(summary.totalUnsavedAnnotations, 1);
  assert.equal(summary.unsavedByBook[0].bookId, 'b1');
  assert.deepEqual(summary.orphanedCardImageIds, ['img_dead']);
  assert.equal(summary.orphanedCardImageBytes, 48_000);
  assert.equal(summary.totalIndexedPages, 200);
  assert.equal(summary.totalLibraryPages, 400);
  assert.equal(summary.indexedPercent, 50);
  assert.equal(summary.hasDeepStats, false);
  assert.equal(summary.legacyIndexedBooksCount, 0);
  assert.equal(summary.indexStatsByBook['b1']?.legacy, 0);
  assert.equal(summary.indexStatsByBook['b1']?.v2, 100);
});

test('serializeLightweightSyncPackage strips device-specific Android SAF URIs while preserving portable study state', () => {
  const json = serializeLightweightSyncPackage(
    {
      books: [
        makeBook('saf_book', {
          nativeSafUri: 'content://com.android.externalstorage.documents/document/primary:Miller.pdf',
          nativeSafWritable: true,
          bookmarks: [
            { id: 'bm1', pageNumber: 12, label: 'MH Protocol', category: 'crisis', createdAt: 1000 },
          ],
        }),
      ],
      annotations: [],
      cards: [makeCard('c1', 'saf_book')],
      logs: [],
    },
    123456
  );

  const parsed = parseAndValidateVadeBackup(json);
  assert.equal(parsed.books.length, 1);
  assert.equal(parsed.books[0].nativeSafUri, undefined);
  assert.equal(parsed.books[0].nativeSafWritable, undefined);
  assert.equal(parsed.books[0].bookmarks?.length, 1);
  assert.equal(parsed.cards.length, 1);
});
