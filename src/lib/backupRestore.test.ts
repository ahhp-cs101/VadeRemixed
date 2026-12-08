import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatBackupTimestampSlug,
  mergeVadeBackup,
  parseAndValidateVadeBackup,
  parseAndValidateVadeBackupInput,
  reconcileBookUnsavedCounts,
  serializeVadeBackup,
  streamSerializeVadeBackupToGzipSink,
  streamSerializeVadeBackupToSink,
  type VadeWorkspaceSnapshot,
} from './backupRestore';
import {
  matchIndexBackupBooksToLibrary,
  parseIndexBackupInput,
  parseIndexBackupJson,
  streamEncodeIndexBackupToSink,
} from './searchIndexBackup';
import { findMissingPdfBookIds } from './storageHygiene';

const BASE_SNAPSHOT: VadeWorkspaceSnapshot = {
  books: [
    {
      id: 'b1',
      title: 'Anesthesia Compendium',
      fileName: 'compendium.pdf',
      fileSizeBytes: 2_000_000,
      totalPages: 16,
      addedAt: 100,
      detectionMethod: 'outline',
      coreStartPage: 4,
      coreEndPage: 15,
      unsavedAnnotationCount: 1,
      visitedPages: [4, 5],
      topics: [
        {
          id: 't1',
          bookId: 'b1',
          title: 'NMBA Reversal',
          startPage: 4,
          endPage: 5,
          pageCount: 2,
          depth: 0,
          excluded: false,
          status: 'unread',
          readCount: 0,
        },
      ],
    },
  ],
  annotations: [
    {
      id: 'ann1',
      bookId: 'b1',
      pageNumber: 4,
      kind: 'highlight',
      color: 'amber',
      rects: [{ x1: 10, y1: 20, x2: 80, y2: 32 }],
      selectedText: 'Quantitative TOF >= 0.90',
      createdAt: 100,
      syncedToPdf: false,
      source: 'vade',
    },
  ],
  cards: [
    {
      id: 'card1',
      bookId: 'b1',
      bookTitle: 'Anesthesia Compendium',
      topicId: 't1',
      topicTitle: 'NMBA Reversal',
      pageNumber: 4,
      front: 'TOF ratio target?',
      back: '>= 0.90 at adductor pollicis',
      createdAt: 100,
      stabilityDays: 1,
      difficulty: 5,
      reps: 0,
      lapses: 0,
      dueAt: 100,
    },
  ],
  logs: [],
};

test('serializeVadeBackup and parseAndValidateVadeBackup round-trip cleanly and reject corrupt files', () => {
  const json = serializeVadeBackup(BASE_SNAPSHOT, 1_700_000_000_000);
  const parsed = parseAndValidateVadeBackup(json);
  assert.equal(parsed.app, 'vade');
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.books.length, 1);
  assert.equal(parsed.cards[0].front, 'TOF ratio target?');

  assert.throws(() => parseAndValidateVadeBackup('{not json'), /not valid JSON/i);
  assert.throws(() => parseAndValidateVadeBackup(JSON.stringify({ app: 'other' })), /Unsupported backup/i);
});

test('mergeVadeBackup unions visitedPages, preserves completions, and adds missing cards', () => {
  const incoming: VadeWorkspaceSnapshot = {
    books: [
      {
        ...BASE_SNAPSHOT.books[0],
        visitedPages: [5, 6, 7],
        topics: [
          {
            ...BASE_SNAPSHOT.books[0].topics[0],
            status: 'completed',
            confidence: 'solid',
            lastReadAt: 500,
            readCount: 1,
          },
        ],
      },
    ],
    annotations: [
      ...BASE_SNAPSHOT.annotations,
      {
        id: 'ann2',
        bookId: 'b1',
        pageNumber: 6,
        kind: 'highlight',
        color: 'sage',
        rects: [{ x1: 10, y1: 20, x2: 80, y2: 32 }],
        selectedText: 'Sugammadex 4 mg/kg for deep block',
        createdAt: 200,
        syncedToPdf: false,
        source: 'vade',
      },
    ],
    cards: [
      {
        ...BASE_SNAPSHOT.cards[0],
        reps: 2,
        lastReviewedAt: 600,
      },
      {
        ...BASE_SNAPSHOT.cards[0],
        id: 'card2',
        front: 'Deep block sugammadex dose?',
        back: '4 mg/kg',
      },
    ],
    logs: [
      {
        id: 'log1',
        bookId: 'b1',
        bookTitle: 'Anesthesia Compendium',
        topicId: 't1',
        topicTitle: 'NMBA Reversal',
        pageRange: 'pp. 4–5',
        completedAt: 500,
        confidence: 'solid',
        cardsCaptured: 1,
      },
    ],
  };

  const merged = mergeVadeBackup(BASE_SNAPSHOT, incoming, 'merge');
  assert.deepEqual(merged.books[0].visitedPages, [4, 5, 6, 7]);
  assert.equal(merged.books[0].topics[0].status, 'completed');
  assert.equal(merged.annotations.length, 2);
  assert.equal(merged.books[0].unsavedAnnotationCount, 2);
  assert.equal(merged.cards.length, 2);
  assert.equal(merged.cards.find((c) => c.id === 'card1')?.reps, 2);
  assert.equal(merged.logs.length, 1);

  const replaced = mergeVadeBackup(BASE_SNAPSHOT, { books: [], annotations: [], cards: [], logs: [] }, 'replace');
  assert.equal(replaced.books.length, 0);
  assert.equal(replaced.cards.length, 0);
});

test('backup serialization and merge preserve WebP cardImages map losslessly', () => {
  const withImg: VadeWorkspaceSnapshot = {
    ...BASE_SNAPSHOT,
    cardImages: {
      img_1: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
    },
  };
  const json = serializeVadeBackup(withImg, 1_700_000_000_000);
  const parsed = parseAndValidateVadeBackup(json);
  assert.equal(
    parsed.cardImages?.img_1,
    'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA='
  );

  const merged = mergeVadeBackup(
    withImg,
    {
      books: [],
      annotations: [],
      cards: [],
      logs: [],
      cardImages: { img_2: 'data:image/webp;base64,AAAA' },
    },
    'merge'
  );
  assert.ok(merged.cardImages?.img_1);
  assert.ok(merged.cardImages?.img_2);
});

test('parseAndValidateVadeBackup tolerates UTF-8 BOM, string schemaVersion, and missing logs array', () => {
  const bomJson = `\uFEFF  ${JSON.stringify({
    app: 'vade',
    schemaVersion: '1',
    books: BASE_SNAPSHOT.books,
    annotations: BASE_SNAPSHOT.annotations,
    cards: BASE_SNAPSHOT.cards,
  })}  `;
  const parsed = parseAndValidateVadeBackup(bomJson);
  assert.equal(parsed.app, 'vade');
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.books.length, 1);
  assert.deepEqual(parsed.logs, []);
});

test('reconcileBookUnsavedCounts and mergeVadeBackup enforce updatedAt last-write-wins and accurate unsaved counts', () => {
  const locallyEdited = {
    ...BASE_SNAPSHOT.annotations[0],
    color: 'rose' as const,
    noteText: 'Updated on tablet after backup',
    updatedAt: 900,
    syncedToPdf: false,
  };
  const staleIncoming = {
    ...BASE_SNAPSHOT.annotations[0],
    color: 'amber' as const,
    noteText: 'Older backup note',
    updatedAt: 250,
    syncedToPdf: true,
  };
  const pdfImported = {
    ...BASE_SNAPSHOT.annotations[0],
    id: 'ann_pdf',
    source: 'imported_pdf' as const,
    syncedToPdf: true,
  };

  // Older backup must NOT clobber newer local recolor/note edit
  const merged = mergeVadeBackup(
    {
      ...BASE_SNAPSHOT,
      books: [{ ...BASE_SNAPSHOT.books[0], unsavedAnnotationCount: 99 }],
      annotations: [locallyEdited],
    },
    {
      ...BASE_SNAPSHOT,
      books: [{ ...BASE_SNAPSHOT.books[0], unsavedAnnotationCount: 0 }],
      annotations: [staleIncoming, pdfImported],
    },
    'merge'
  );

  const resolvedAnn = merged.annotations.find((a) => a.id === 'ann1');
  assert.equal(resolvedAnn?.color, 'rose');
  assert.equal(resolvedAnn?.noteText, 'Updated on tablet after backup');
  assert.equal(resolvedAnn?.syncedToPdf, false);
  // Only ann1 is an unsynced Vade annotation; ann_pdf is source='pdf' and synced
  assert.equal(merged.books[0].unsavedAnnotationCount, 1);

  // Replace mode also reconciles stale book.unsavedAnnotationCount against actual annotations
  const replaced = mergeVadeBackup(
    BASE_SNAPSHOT,
    {
      ...BASE_SNAPSHOT,
      books: [{ ...BASE_SNAPSHOT.books[0], unsavedAnnotationCount: 42 }],
      annotations: [staleIncoming, pdfImported],
    },
    'replace'
  );
  assert.equal(replaced.books[0].unsavedAnnotationCount, 0);

  const directReconciled = reconcileBookUnsavedCounts(
    [{ ...BASE_SNAPSHOT.books[0], unsavedAnnotationCount: 5 }],
    [locallyEdited, pdfImported]
  );
  assert.equal(directReconciled[0].unsavedAnnotationCount, 1);
});

test('parseAndValidateVadeBackup rejects malformed annotations/logs/books and strips unsafe image/link payloads', () => {
  // Missing topics array on book
  assert.throws(
    () =>
      parseAndValidateVadeBackup(
        JSON.stringify({
          app: 'vade',
          schemaVersion: 1,
          books: [{ id: 'b1', title: 'No Topics Book' }],
          annotations: [],
          cards: [],
          logs: [],
        })
      ),
    /invalid textbook/i
  );

  // Malformed annotation entry
  assert.throws(
    () =>
      parseAndValidateVadeBackup(
        JSON.stringify({
          app: 'vade',
          schemaVersion: 1,
          books: BASE_SNAPSHOT.books,
          annotations: [{ id: 123 }],
          cards: [],
          logs: [],
        })
      ),
    /invalid annotation/i
  );

  // Malformed reading log entry
  assert.throws(
    () =>
      parseAndValidateVadeBackup(
        JSON.stringify({
          app: 'vade',
          schemaVersion: 1,
          books: BASE_SNAPSHOT.books,
          annotations: [],
          cards: [],
          logs: [{ bookId: 'b1' }],
        })
      ),
    /invalid reading log/i
  );

  // Strips SVG data URLs, forbidden object keys, and non-http(s) source links while keeping valid raster images/links
  const rawWithUnsafe = `{
    "app": "vade",
    "schemaVersion": 1,
    "books": [{
      "id": "b1",
      "title": "Anesthesia Compendium",
      "fileName": "compendium.pdf",
      "fileSizeBytes": 1000,
      "totalPages": 10,
      "addedAt": 100,
      "detectionMethod": "outline",
      "coreStartPage": 1,
      "coreEndPage": 10,
      "unsavedAnnotationCount": 0,
      "topics": [],
      "bookInfo": {
        "editionContext": "1st ed",
        "clinicalScope": "Anesthesia",
        "overview": "Test",
        "suggestedRotationTags": [],
        "sources": [
          { "title": "Safe", "uri": "https://openlibrary.org/works/OL1W" },
          { "title": "Bad", "uri": "javascript:alert(1)" }
        ],
        "fetchedAt": 100
      }
    }],
    "annotations": [],
    "cards": [],
    "logs": [],
    "cardImages": {
      "__proto__": "data:image/png;base64,AAAA",
      "bad_svg": "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      "good_png": "data:image/png;base64,iVBORw0KGgo="
    }
  }`;
  const parsed = parseAndValidateVadeBackup(rawWithUnsafe);
  assert.equal(parsed.books[0].bookInfo?.sources.length, 1);
  assert.equal(parsed.books[0].bookInfo?.sources[0].uri, 'https://openlibrary.org/works/OL1W');
  assert.equal(parsed.cardImages?.good_png, 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(parsed.cardImages?.bad_svg, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed.cardImages ?? {}, '__proto__'), false);
});

test('parseAndValidateVadeBackup rejects empty strings and standalone index archives cleanly', () => {
  assert.throws(() => parseAndValidateVadeBackup('   \uFEFF '), /empty/i);
  assert.throws(
    () =>
      parseAndValidateVadeBackup(
        JSON.stringify({
          app: 'vade-index',
          schemaVersion: 1,
          exportedAt: 100,
          books: [],
        })
      ),
    /Search Index Backup/i
  );
});

test('parseIndexBackupJson and parseIndexBackupInput reject workspace JSON without searchIndex, empty buffers, and corrupt gzip', async () => {
  assert.throws(() => parseIndexBackupJson('  '), /empty/i);
  assert.throws(
    () => parseIndexBackupJson(serializeVadeBackup(BASE_SNAPSHOT, 100)),
    /does not include an embedded search index/i
  );

  // Workspace backup WITH searchIndex is accepted seamlessly
  const withIndexJson = JSON.stringify({
    ...JSON.parse(serializeVadeBackup(BASE_SNAPSHOT, 100)),
    searchIndex: [
      {
        bookId: 'b1',
        title: 'Anesthesia Compendium',
        fileName: 'compendium.pdf',
        fileSizeBytes: 2_000_000,
        totalPages: 16,
        indexVersion: 2,
        pages: [{ p: 4, t: 'TOF ratio >= 0.90' }],
      },
    ],
  });
  const extracted = parseIndexBackupJson(withIndexJson);
  assert.equal(extracted.app, 'vade-index');
  assert.equal(extracted.books.length, 1);
  assert.equal(extracted.books[0].pages[0].p, 4);

  await assert.rejects(() => parseIndexBackupInput(new Uint8Array(0)), /empty/i);
  // Corrupt gzip bytes (valid magic 0x1f 0x8b followed by invalid deflate stream)
  await assert.rejects(
    () => parseIndexBackupInput(new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff, 0x00])),
    /decompress|corrupted|support/i
  );
});

test('mergeVadeBackup replace mode prefers local nativeSafUri over stale incoming backup URI', () => {
  const localBooks = [
    {
      ...BASE_SNAPSHOT.books[0],
      nativeSafUri: 'content://local/valid/doc1',
      nativeSafWritable: true,
    },
  ];
  const incomingBooks = [
    {
      ...BASE_SNAPSHOT.books[0],
      nativeSafUri: 'content://old-device/stale/doc99',
      nativeSafWritable: false,
    },
  ];
  const replaced = mergeVadeBackup(
    { ...BASE_SNAPSHOT, books: localBooks },
    { ...BASE_SNAPSHOT, books: incomingBooks },
    'replace'
  );
  assert.equal(replaced.books[0].nativeSafUri, 'content://local/valid/doc1');
  assert.equal(replaced.books[0].nativeSafWritable, true);
});

test('findMissingPdfBookIds flags books with Android SAF URI when accessibleSafUris is empty set on Web', () => {
  const safBook = {
    ...BASE_SNAPSHOT.books[0],
    nativeSafUri: 'content://android/external/doc1',
  };
  const missingOnWeb = findMissingPdfBookIds([safBook], new Set<string>(), new Set<string>());
  assert.deepEqual(missingOnWeb, ['b1']);
});

test('streamSerializeVadeBackupToSink invokes loadBookPages, onIndexProgress, and onImageProgress and round-trips', async () => {
  const chunks: Uint8Array[] = [];
  const imageProgressEvents: Array<[number, number]> = [];
  const indexProgressEvents: Array<[number, number, number]> = [];

  const stats = await streamSerializeVadeBackupToSink(
    BASE_SNAPSHOT,
    (chunk) => {
      chunks.push(chunk.slice());
    },
    {
      nowMs: 1_700_000_000_000,
      streamCardImages: {
        blobs: { img_1: new Blob(['fake'], { type: 'image/png' }) },
        encodeBlob: async () => 'data:image/png;base64,iVBORw0KGgo=',
        onImageProgress: (done, total) => imageProgressEvents.push([done, total]),
      },
      loadBookPages: async (bookId) =>
        bookId === 'b1'
          ? [
              {
                id: 'b1_p4',
                bookId: 'b1',
                pageNumber: 4,
                text: 'Sugammadex dosing clinical pearl',
                updatedAt: 100,
                indexVersion: 2,
              },
            ]
          : [],
      onIndexProgress: (done, total, pages) => indexProgressEvents.push([done, total, pages]),
    }
  );

  assert.equal(stats.exportedIndexBooks, 1);
  assert.equal(stats.exportedIndexPages, 1);
  assert.deepEqual(imageProgressEvents, [[1, 1]]);
  assert.deepEqual(indexProgressEvents, [[1, 1, 1]]);

  const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const merged = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    merged.set(c, pos);
    pos += c.byteLength;
  }
  const parsed = parseAndValidateVadeBackup(new TextDecoder('utf-8').decode(merged));
  assert.equal(parsed.cardImages?.img_1, 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(parsed.searchIndex?.length, 1);
  assert.equal(parsed.searchIndex?.[0].pages[0].t, 'Sugammadex dosing clinical pearl');
});

test('streamEncodeIndexBackupToSink round-trips and matchIndexBackupBooksToLibrary breaks normalized filename ties by size', async () => {
  const chunks: Uint8Array[] = [];
  const stats = await streamEncodeIndexBackupToSink(
    BASE_SNAPSHOT.books,
    async () => [
      {
        id: 'b1_p4',
        bookId: 'b1',
        pageNumber: 4,
        text: 'Airway management chapter',
        updatedAt: 100,
        indexVersion: 2,
      },
    ],
    (chunk) => {
      chunks.push(chunk.slice());
    },
    { nowMs: 1_700_000_000_000 }
  );
  assert.equal(stats.exportedBooks, 1);
  assert.equal(stats.exportedPages, 1);

  const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const merged = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    merged.set(c, pos);
    pos += c.byteLength;
  }
  const parsed = await parseIndexBackupInput(merged);
  assert.equal(parsed.books.length, 1);
  assert.equal(parsed.books[0].pages[0].t, 'Airway management chapter');

  const plan = matchIndexBackupBooksToLibrary(
    [
      {
        bookId: 'old_id',
        title: 'Other Title',
        fileName: 'compendium (2).pdf',
        fileSizeBytes: 2_000_000,
        totalPages: 16,
        indexVersion: 2,
        pages: [{ p: 1, t: 'text' }],
      },
    ],
    [
      {
        ...BASE_SNAPSHOT.books[0],
        id: 'wrong_edition',
        fileName: 'compendium (1).pdf',
        fileSizeBytes: 9_999_999,
        totalPages: 500,
      },
      {
        ...BASE_SNAPSHOT.books[0],
        id: 'right_edition',
        fileName: 'compendium.pdf',
        fileSizeBytes: 2_000_000,
        totalPages: 16,
      },
    ]
  );
  assert.equal(plan.matches[0].reason, 'normalized_filename');
  assert.equal(plan.matches[0].targetBook?.id, 'right_edition');
});

test('streamSerializeVadeBackupToGzipSink compresses combined workspace + search index into .vade.json.gz and round-trips cleanly', async () => {
  const gzipChunks: Uint8Array[] = [];
  const snapshotWithRules: VadeWorkspaceSnapshot = {
    ...BASE_SNAPSHOT,
    speechCustomRules: [
      {
        id: 'rule_custom_1',
        pattern: 'SpO2',
        spoken: 'oxygen saturation',
        matchCase: true,
        wholeWord: true,
      },
    ],
  };

  const result = await streamSerializeVadeBackupToGzipSink(
    snapshotWithRules,
    (chunk) => {
      gzipChunks.push(chunk.slice());
    },
    {
      nowMs: 1_700_000_000_000,
      loadBookPages: async (bookId) =>
        bookId === 'b1'
          ? [
              {
                id: 'b1::4',
                bookId: 'b1',
                pageNumber: 4,
                text: 'Maintain SpO2 above 94% during induction.',
                updatedAt: 100,
                indexVersion: 2,
              },
            ]
          : [],
    }
  );

  assert.equal(result.compressed, true);
  assert.equal(result.extension, '.vade.json.gz');
  assert.equal(result.mimeType, 'application/gzip');
  assert.equal(result.exportedIndexBooks, 1);
  assert.equal(result.exportedIndexPages, 1);

  const totalLen = gzipChunks.reduce((sum, c) => sum + c.byteLength, 0);
  const archive = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of gzipChunks) {
    archive.set(c, pos);
    pos += c.byteLength;
  }

  // Must start with standard gzip magic header (0x1f 0x8b)
  assert.equal(archive[0], 0x1f);
  assert.equal(archive[1], 0x8b);

  const parsed = await parseAndValidateVadeBackupInput(archive);
  assert.equal(parsed.books.length, 1);
  assert.equal(parsed.cards.length, 1);
  assert.equal(parsed.speechCustomRules?.[0].spoken, 'oxygen saturation');
  assert.equal(parsed.searchIndex?.length, 1);
  assert.equal(parsed.searchIndex?.[0].pages[0].p, 4);
  assert.equal(parsed.searchIndex?.[0].pages[0].t, 'Maintain SpO2 above 94% during induction.');

  // Standalone gzipped index archive still produces a helpful error on workspace restore
  const indexOnlyChunks: Uint8Array[] = [];
  await streamEncodeIndexBackupToSink(
    BASE_SNAPSHOT.books,
    async () => [
      {
        id: 'b1::4',
        bookId: 'b1',
        pageNumber: 4,
        text: 'Index only text',
        updatedAt: 100,
        indexVersion: 2,
      },
    ],
    (chunk) => {
      indexOnlyChunks.push(chunk.slice());
    }
  );
  const idxLen = indexOnlyChunks.reduce((s, c) => s + c.byteLength, 0);
  const idxBuf = new Uint8Array(idxLen);
  let idxPos = 0;
  for (const c of indexOnlyChunks) {
    idxBuf.set(c, idxPos);
    idxPos += c.byteLength;
  }
  await assert.rejects(() => parseAndValidateVadeBackupInput(idxBuf), /Search Index Backup/i);
});

test('formatBackupTimestampSlug includes filesystem-safe date and time down to seconds', () => {
  const sampleMs = new Date(2026, 11, 8, 3, 15, 28).getTime();
  assert.equal(formatBackupTimestampSlug(sampleMs), '2026-12-08_03-15-28');
});
