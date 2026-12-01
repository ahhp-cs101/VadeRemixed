import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCleanIndexedPageTextFromSpans,
  CURRENT_INDEX_VERSION,
  detectReferenceOrIndexPage,
  normalizeIndexedPageText,
  normalizePdfIndexLigatures,
  summarizeBookIndexHealth,
  type IndexableSpan,
  type IndexedPageTextEntry,
} from './searchIndexEngine';
import {
  buildIndexBackupPayload,
  buildRestoredIndexEntries,
  encodeIndexBackupArchive,
  matchIndexBackupBooksToLibrary,
  parseIndexBackupInput,
  parseIndexBackupJson,
  serializeIndexBackupJson,
  streamEncodeIndexBackupToSink,
} from './searchIndexBackup';
import {
  parseAndValidateVadeBackup,
  serializeLightweightSyncPackage,
  serializeVadeBackup,
  streamSerializeVadeBackupToSink,
} from './backupRestore';
import { buildIndexingJobAlert } from './jobResilience';
import {
  buildClinicalMatchSnippet,
  buildCrossTextbookLookup,
  buildHighlightedSnippetSegments,
  expandClinicalTermVariants,
} from './crossTextbookLookup';
import type { TextbookMeta } from '../types/vade';

function makeBook(overrides: Partial<TextbookMeta> & { id: string; title: string }): TextbookMeta {
  return {
    fileName: `${overrides.id}.pdf`,
    fileSizeBytes: 5_000_000,
    totalPages: 200,
    coreStartPage: 1,
    coreEndPage: 200,
    addedAt: 1700000000000,
    detectionMethod: 'outline',
    topics: [],
    unsavedAnnotationCount: 0,
    ...overrides,
  };
}

test('Search Index v2: normalizes ligatures and de-hyphenates line-wrapped clinical terms', () => {
  assert.equal(normalizePdfIndexLigatures('ﬁrst-line ﬂuid eﬀect'), 'first-line fluid effect');
  const cleaned = normalizeIndexedPageText(
    'Administer dantro-\nlene 2.5 mg/kg IV for malignant hyper-\nthermia. Check ﬁbrinogen.'
  );
  assert.match(cleaned, /dantrolene 2\.5 mg\/kg IV/i);
  assert.match(cleaned, /malignant hyperthermia/i);
  assert.match(cleaned, /fibrinogen/i);
  // Intentional compound clinical terms keep hyphen
  const compound = normalizeIndexedPageText('Use alpha-2 agonist and beta-blocker safely.');
  assert.match(compound, /alpha-2/i);
  assert.match(compound, /beta-blocker/i);
});

test('Search Index v2: reconstructs 2-column textbook pages in strict column reading order', () => {
  // 8 dual-column rows on a 600pt page with clear central gutter between x=250 and x=320
  const spans: IndexableSpan[] = [
    { str: 'Left 1: Propofol', x: 42, y: 720, width: 190, height: 10 },
    { str: 'Right 1: Sevoflurane', x: 325, y: 720, width: 195, height: 10 },
    { str: 'Left 2: induction 2 mg/kg', x: 42, y: 704, width: 195, height: 10 },
    { str: 'Right 2: MAC is 2.0%', x: 325, y: 704, width: 185, height: 10 },
    { str: 'Left 3: decreases SVR', x: 42, y: 688, width: 180, height: 10 },
    { str: 'Right 3: bronchodilation', x: 325, y: 688, width: 190, height: 10 },
    { str: 'Left 4: GABA-A agonist', x: 42, y: 672, width: 180, height: 10 },
    { str: 'Right 4: volatile agent', x: 325, y: 672, width: 190, height: 10 },
    { str: 'Left 5: hepatic clearance', x: 42, y: 656, width: 180, height: 10 },
    { str: 'Right 5: low solubility', x: 325, y: 656, width: 190, height: 10 },
    { str: 'Left 6: rapid emergence', x: 42, y: 640, width: 180, height: 10 },
    { str: 'Right 6: smooth mask induction', x: 325, y: 640, width: 195, height: 10 },
    { str: 'Left 7: lipid emulsion', x: 42, y: 624, width: 180, height: 10 },
    { str: 'Right 7: minimal pungency', x: 325, y: 624, width: 190, height: 10 },
  ];
  const text = buildCleanIndexedPageTextFromSpans(spans, 600);
  const propofolIdx = text.indexOf('Propofol');
  const lipidIdx = text.indexOf('lipid emulsion');
  const sevoIdx = text.indexOf('Sevoflurane');
  const pungencyIdx = text.indexOf('minimal pungency');
  assert.ok(propofolIdx >= 0 && lipidIdx > propofolIdx, 'Left column lines stay consecutive');
  assert.ok(sevoIdx > lipidIdx && pungencyIdx > sevoIdx, 'Right column follows after left column');
});

test('Search Index v2: flags reference/bibliography and back-of-book subject index pages', () => {
  const refPage = [
    'REFERENCES',
    '1. Smith AB, Jones CD. Anesthesiology 2018;128:412-420.',
    '2. Brown EF, Lee GH. Br J Anaesth 2019;122:501-510.',
    '3. Patel R, Kim S. Anesth Analg 2020;130:112-119.',
    '4. Miller RD et al. Anesthesiology 2017;126:900-908.',
    '5. Rosenberg H et al. Orphanet J Rare Dis 2015;10:93.',
    '6. Larach MG et al. Anesth Analg 2014;119:1359-1366.',
  ].join('\n');
  const clinicalPage =
    'Malignant Hyperthermia Crisis Management. Immediately discontinue volatile anesthetics and succinylcholine. Administer dantrolene 2.5 mg/kg IV rapidly and hyperventilate with 100% oxygen.';
  assert.equal(detectReferenceOrIndexPage(refPage), true);
  assert.equal(detectReferenceOrIndexPage(clinicalPage), false);

  const health = summarizeBookIndexHealth(
    [
      {
        id: 'b1::1',
        bookId: 'b1',
        pageNumber: 1,
        text: clinicalPage,
        updatedAt: 1,
        indexVersion: CURRENT_INDEX_VERSION,
      },
      {
        id: 'b1::2',
        bookId: 'b1',
        pageNumber: 2,
        text: clinicalPage,
        updatedAt: 1,
        indexVersion: 1,
      },
    ],
    4
  );
  assert.equal(health.indexedCount, 2);
  assert.equal(health.v2Count, 1);
  assert.equal(health.legacyCount, 1);
  assert.equal(health.needsUpgrade, true);
});

test('Portable Search Index Backup: gzip archive round-trip & cross-reinstall book remapping', async () => {
  const origBook = makeBook({
    id: 'old_book_uuid',
    title: "Miller's Anesthesia (9th Ed)",
    fileName: 'Millers_Anesthesia_9e.pdf',
    fileSizeBytes: 88_400_000,
  });
  const pages: IndexedPageTextEntry[] = [
    {
      id: 'old_book_uuid::10',
      bookId: 'old_book_uuid',
      pageNumber: 10,
      text: 'Dantrolene 2.5 mg/kg IV is first-line therapy for malignant hyperthermia.',
      updatedAt: 1700000000000,
      indexVersion: CURRENT_INDEX_VERSION,
      isReferencePage: false,
    },
    {
      id: 'old_book_uuid::11',
      bookId: 'old_book_uuid',
      pageNumber: 11,
      text: 'References: 1. Rosenberg H et al. 2015.',
      updatedAt: 1700000000000,
      indexVersion: CURRENT_INDEX_VERSION,
      isReferencePage: true,
    },
  ];

  const payload = buildIndexBackupPayload([origBook], { old_book_uuid: pages }, { nowMs: 1700000001000 });
  assert.equal(payload.books.length, 1);
  assert.equal(payload.books[0].pages.length, 2);

  // Round-trip via gzip/binary archive
  const archive = await encodeIndexBackupArchive(payload);
  const decoded = await parseIndexBackupInput(archive.bytes);
  assert.equal(decoded.books[0].pages.length, 2);
  assert.equal(decoded.books[0].pages[1].r, 1);

  // Also round-trip via plain JSON string (Android SAF path)
  const jsonParsed = parseIndexBackupJson(serializeIndexBackupJson(payload));
  assert.equal(jsonParsed.books[0].pages.length, 2);

  // Cross-reinstall remapping: book gets a brand-new bookId after fresh APK install
  const reinstalledBook = makeBook({
    id: 'new_reinstalled_id',
    title: "Miller's Anesthesia 9th Ed",
    fileName: 'Millers_Anesthesia_9e.pdf',
    fileSizeBytes: 88_400_000,
  });
  const plan = matchIndexBackupBooksToLibrary(decoded.books, [reinstalledBook]);
  assert.equal(plan.matchedBookCount, 1);
  assert.equal(plan.matches[0].targetBook?.id, 'new_reinstalled_id');
  assert.equal(plan.matches[0].reason, 'filename_and_size');

  // Merge mode keeps existing page 10 and adds missing page 11
  const mergeResult = buildRestoredIndexEntries(
    plan,
    { new_reinstalled_id: new Set([10]) },
    'merge'
  );
  assert.equal(mergeResult.pagesAdded, 1);
  assert.equal(mergeResult.pagesSkipped, 1);
  assert.equal(mergeResult.entriesToSave[0].id, 'new_reinstalled_id::11');
  assert.equal(mergeResult.entriesToSave[0].bookId, 'new_reinstalled_id');

  // Overwrite mode clears existing book pages and restores both
  const overwriteResult = buildRestoredIndexEntries(plan, {}, 'overwrite');
  assert.equal(overwriteResult.pagesAdded, 2);
  assert.deepEqual(overwriteResult.bookIdsToClearFirst, ['new_reinstalled_id']);
});

test('Full Backup supports optional searchIndex while Lightweight Sync Package omits it', () => {
  const book = makeBook({ id: 'b1', title: 'Stoelting Pharmacology' });
  const indexPayload = buildIndexBackupPayload([book], {
    b1: [
      {
        id: 'b1::5',
        bookId: 'b1',
        pageNumber: 5,
        text: 'Epinephrine increases cardiac output via beta-1 receptors.',
        updatedAt: 1,
        indexVersion: 2,
      },
    ],
  });

  const fullJson = serializeVadeBackup({
    books: [book],
    annotations: [],
    cards: [],
    logs: [],
    searchIndex: indexPayload.books,
  });
  const parsedFull = parseAndValidateVadeBackup(fullJson);
  assert.equal(parsedFull.searchIndex?.length, 1);
  assert.equal(parsedFull.searchIndex?.[0].pages.length, 1);

  const syncJson = serializeLightweightSyncPackage({
    books: [book],
    annotations: [],
    cards: [],
    logs: [],
    searchIndex: indexPayload.books,
  });
  const parsedSync = parseAndValidateVadeBackup(syncJson);
  assert.equal(parsedSync.searchIndex, undefined);
});

test('Cross-Textbook Lookup v3: UK/US medical synonyms, bibliography suppression, highlighting & textbook grouping', () => {
  const variants = expandClinicalTermVariants('adrenaline');
  assert.ok(variants.synonyms.includes('epinephrine'), 'adrenaline expands to epinephrine');

  const ukVariants = expandClinicalTermVariants('anaesthesia');
  assert.ok(ukVariants.synonyms.includes('anesthesia'), 'anaesthesia expands to anesthesia');

  const bookA = makeBook({ id: 'uk_book', title: 'Oxford Handbook of Anaesthesia' });
  const bookB = makeBook({ id: 'us_book', title: "Miller's Anesthesia" });

  const indexedPagesByBook: Record<string, IndexedPageTextEntry[]> = {
    us_book: [
      {
        id: 'us_book::120',
        bookId: 'us_book',
        pageNumber: 120,
        text: 'REFERENCES\n1. Epinephrine infusion study. Anesthesiology 2019;130:11-19.\n2. Epinephrine dosing. Anesth Analg 2020;131:22-30.\n3. Epinephrine trial. Br J Anaesth 2021;126:40-48.\n4. Epinephrine safety. Anesthesiology 2018;129:15-22.\n5. Epinephrine audit. Anaesthesia 2022;77:88-96.\n6. Epinephrine review. JAMA 2021;325:401-410.',
        updatedAt: 1,
        indexVersion: 2,
        isReferencePage: true,
      },
      {
        id: 'us_book::45',
        bookId: 'us_book',
        pageNumber: 45,
        text: 'In anaphylaxis, administer epinephrine 10 to 50 mcg IV bolus immediately. Repeat epinephrine titration based on arterial pressure and bronchospasm response.',
        updatedAt: 1,
        indexVersion: 2,
        isReferencePage: false,
      },
    ],
  };

  const result = buildCrossTextbookLookup({
    activeBookId: 'uk_book',
    keywords: [],
    customQuery: 'adrenaline',
    scope: 'other_books',
    books: [bookA, bookB],
    annotations: [],
    cards: [],
    indexedPagesByBook,
    limit: 10,
  });

  assert.equal(result.otherBookVolumeCount, 1);
  assert.equal(result.bookGroups.length, 1);
  assert.equal(result.bookGroups[0].bookId, 'us_book');
  assert.equal(result.bookGroups[0].topHit.pageNumber, 45, 'Clinical page outranks reference page');
  assert.ok(
    result.bookGroups[0].topHit.snippetSegments.some((s) => s.highlighted),
    'Matched synonym is highlighted in snippet segments'
  );

  // Direct snippet highlight helper check
  const built = buildClinicalMatchSnippet(
    'Background text. Administer succinylcholine 1.5 mg/kg IV for rapid sequence intubation. Monitor potassium closely.',
    ['suxamethonium', 'succinylcholine']
  );
  const segs = buildHighlightedSnippetSegments(built.snippet, ['suxamethonium', 'succinylcholine']);
  assert.ok(segs.some((s) => s.highlighted && /succinylcholine/i.test(s.text)));
});

test('Search Index v2: handles 20,000+ span dense 2-column index pages and NaN coords without stack overflow or O(N^2) stall', () => {
  const spans: IndexableSpan[] = [];
  // Simulate a dense back-of-book subject index page (e.g. Miller's Anesthesia p. 4645–4647)
  for (let row = 0; row < 250; row++) {
    const y = 780 - row * 3;
    for (let k = 0; k < 40; k++) {
      spans.push({ str: `L${row}_${k}`, x: 30 + k * 5, y, width: 4, height: 6 });
      spans.push({ str: `R${row}_${k}`, x: 330 + k * 5, y, width: 4, height: 6 });
    }
  }
  // Inject malformed NaN coordinates that appear in broken publisher PDFs
  spans.push({ str: 'Broken', x: Number.NaN, y: 100, width: 10, height: 10 });
  spans.push({ str: 'Broken2', x: 50, y: Number.POSITIVE_INFINITY, width: 10, height: 10 });

  const t0 = Date.now();
  const out = buildCleanIndexedPageTextFromSpans(spans, 600);
  const elapsed = Date.now() - t0;

  assert.ok(out.includes('L0_0'), 'Retains left column start');
  assert.ok(out.includes('R249_39'), 'Retains right column end');
  assert.ok(!out.includes('Broken'), 'Filters non-finite span coordinates safely');
  assert.ok(elapsed < 2000, `Expected linear-time extraction (<2000ms), took ${elapsed}ms`);
});

test('Streaming Search Index Backup: streams per-book chunks through gzip without full-library allocation', async () => {
  const b1 = makeBook({ id: 'b1', title: "Miller's Anesthesia", totalPages: 4647 });
  const b2 = makeBook({ id: 'b2', title: 'Unindexed Volume', totalPages: 500 });
  const b3 = makeBook({ id: 'b3', title: 'Stoelting Pharmacology', totalPages: 900 });

  const dbMap: Record<string, IndexedPageTextEntry[]> = {
    b1: Array.from({ length: 320 }, (_, i) => ({
      id: `b1::${i + 1}`,
      bookId: 'b1',
      pageNumber: i + 1,
      text: `Clinical anesthesia page ${i + 1}: propofol, sevoflurane, and dantrolene dosing.`,
      updatedAt: 1700000000000,
      indexVersion: CURRENT_INDEX_VERSION,
      isReferencePage: i === 319,
    })),
    b2: [],
    b3: [
      {
        id: 'b3::42',
        bookId: 'b3',
        pageNumber: 42,
        text: 'Sugammadex encapsulates rocuronium selectively.',
        updatedAt: 1700000000000,
        indexVersion: CURRENT_INDEX_VERSION,
      },
    ],
  };

  const chunks: Uint8Array[] = [];
  const progressEvents: number[] = [];
  const stats = await streamEncodeIndexBackupToSink(
    [b1, b2, b3],
    async (bookId) => dbMap[bookId] ?? [],
    (chunk) => {
      chunks.push(chunk.slice());
    },
    {
      nowMs: 1700000009000,
      preferGzip: true,
      onProgress: (info) => progressEvents.push(info.exportedPages),
    }
  );

  assert.equal(stats.exportedBooks, 2);
  assert.equal(stats.exportedPages, 321);
  assert.ok(stats.bytesWritten > 0);
  assert.equal(progressEvents.length, 3);

  // Reassemble streamed chunks and verify round-trip parse
  const combined = new Uint8Array(stats.bytesWritten);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.byteLength;
  }
  const parsed = await parseIndexBackupInput(combined);
  assert.equal(parsed.app, 'vade-index');
  assert.equal(parsed.books.length, 2);
  assert.equal(parsed.books[0].pages.length, 320);
  assert.equal(parsed.books[0].pages[319].r, 1);
  assert.equal(parsed.books[1].pages[0].p, 42);
});

test('Streaming Full Workspace Backup: embeds searchIndex per-book in compact valid JSON', async () => {
  const b1 = makeBook({ id: 'b1', title: "Miller's Anesthesia" });
  const chunks: Uint8Array[] = [];
  const stats = await streamSerializeVadeBackupToSink(
    { books: [b1], annotations: [], cards: [], logs: [] },
    (chunk) => {
      chunks.push(chunk.slice());
    },
    {
      nowMs: 1700000010000,
      loadBookPages: async (id) =>
        id === 'b1'
          ? [
              {
                id: 'b1::10',
                bookId: 'b1',
                pageNumber: 10,
                text: 'Airway management with video laryngoscopy.',
                updatedAt: 1,
                indexVersion: 2,
              },
            ]
          : [],
    }
  );

  assert.equal(stats.exportedIndexBooks, 1);
  assert.equal(stats.exportedIndexPages, 1);

  const combined = new Uint8Array(stats.bytesWritten);
  let off = 0;
  for (const c of chunks) {
    combined.set(c, off);
    off += c.byteLength;
  }
  const json = new TextDecoder('utf-8').decode(combined);
  const parsed = parseAndValidateVadeBackup(json);
  assert.equal(parsed.books.length, 1);
  assert.equal(parsed.searchIndex?.length, 1);
  assert.equal(parsed.searchIndex?.[0].pages[0].p, 10);
});

test('Indexing job alert surfaces specific per-page diagnostic causes when pages fail', () => {
  const alert = buildIndexingJobAlert({
    totalBooksAttempted: 1,
    totalPagesIndexed: 4644,
    failures: [
      {
        bookId: 'miller',
        bookTitle: "Miller's Anesthesia, 2-Volume Set",
        reason: 'Some pages timed out or could not be extracted after retry and were safely skipped.',
        skippedPages: [4645, 4646, 4647],
        pageErrorSamples: ['Page 4645 timed out on retry (25s)'],
      },
    ],
  });
  assert.ok(alert);
  assert.equal(alert?.severity, 'warning');
  assert.match(alert?.details[0] ?? '', /skipped p\. 4645, 4646, 4647/);
  assert.match(alert?.details[0] ?? '', /timed out on retry/i);
});
