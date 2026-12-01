import test from 'node:test';
import assert from 'node:assert/strict';
import {
  matchMissingBooksToDiscoveredPdfs,
  normalizePdfFileName,
  type RelinkCandidateFile,
} from './batchRelink';
import {
  buildIndexingJobAlert,
  JobTimeoutError,
  withTimeout,
} from './jobResilience';
import {
  buildReflowBlocksFromPositionedPage,
  classifyAndMergeVisualRegions,
  detectTabularRegionsFromSpans,
  extractTextForPositionedRects,
  joinReflowLines,
  matchSelectedTextToPdfRects,
  normalizePdfTextLigatures,
  segmentRunsWithAnnotations,
  type ReflowFigureInput,
} from './pdfReflowEngine';

test('normalizePdfFileName strips extensions, duplicate suffixes, and punctuation', () => {
  assert.equal(
    normalizePdfFileName("Miller's_Anesthesia_10th_Ed (1).PDF"),
    "miller's anesthesia 10th ed"
  );
  assert.equal(normalizePdfFileName('  Marino-ICU-Book.pdf '), 'marino icu book');
});

test('matchMissingBooksToDiscoveredPdfs matches by name+size, normalized name, unique size, and title similarity', () => {
  const missingBooks = [
    {
      id: 'b1',
      title: "Miller's Anesthesia",
      fileName: 'Millers_Anesthesia_9th.pdf',
      fileSizeBytes: 85_000_000,
    },
    {
      id: 'b2',
      title: "Marino's The ICU Book",
      fileName: 'Marino_ICU_Book_4e.pdf',
      fileSizeBytes: 42_123_456,
    },
    {
      id: 'b3',
      title: 'Stoelting Pharmacology and Physiology',
      fileName: 'Stoelting_Pharm_Phys.pdf',
      fileSizeBytes: 31_500_111,
    },
    {
      id: 'b4',
      title: 'Barash Clinical Anesthesia Fundamentals',
      fileName: 'Barash_Clinical_Anesthesia.pdf',
      fileSizeBytes: 55_000_000,
    },
    {
      id: 'b5',
      title: 'Unmatched Unrelated Volume',
      fileName: 'Missing_Book_XYZ.pdf',
      fileSizeBytes: 99_999_999,
    },
  ];

  const candidates: RelinkCandidateFile[] = [
    // Exact name + exact size for b1
    {
      id: 'c1',
      fileName: 'Millers_Anesthesia_9th.pdf',
      fileSizeBytes: 85_000_000,
      uri: 'content://tree/b1',
    },
    // Normalized name match with duplicate suffix & slightly changed size (annotated copy) for b2
    {
      id: 'c2',
      fileName: 'marino-icu-book-4e (1).pdf',
      fileSizeBytes: 42_128_900,
      uri: 'content://tree/b2',
    },
    // Renamed file on disk, matched via unique exact byte size for b3
    {
      id: 'c3',
      fileName: 'Renamed_Textbook_Copy.pdf',
      fileSizeBytes: 31_500_111,
      uri: 'content://tree/b3',
    },
    // Title/filename token overlap for b4
    {
      id: 'c4',
      fileName: 'Barash_Anesthesia_Fundamentals_9th_Edition.pdf',
      fileSizeBytes: 58_100_000,
      uri: 'content://tree/b4',
    },
  ];

  const plan = matchMissingBooksToDiscoveredPdfs(missingBooks, candidates);
  assert.equal(plan.matches.length, 4);
  assert.equal(plan.unmatchedBooks.length, 1);
  assert.equal(plan.unmatchedBooks[0].id, 'b5');

  const byBook = new Map(plan.matches.map((m) => [m.bookId, m]));
  assert.equal(byBook.get('b1')?.strategy, 'exact_name_and_size');
  assert.equal(byBook.get('b2')?.strategy, 'normalized_name');
  assert.equal(byBook.get('b3')?.strategy, 'exact_size_unique');
  assert.equal(byBook.get('b4')?.strategy, 'title_similarity');
});

test('withTimeout resolves fast promises and rejects stalled operations without unhandled late rejections', async () => {
  const ok = await withTimeout(Promise.resolve('done'), 200, 'should not timeout');
  assert.equal(ok, 'done');

  let unhandledCount = 0;
  const onUnhandled = () => {
    unhandledCount++;
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    let rejectLate!: (err: Error) => void;
    const lateFailPromise = new Promise<string>((_, reject) => {
      rejectLate = reject;
    });

    await assert.rejects(
      () => withTimeout(lateFailPromise, 100, 'Page timed out'),
      (err: unknown) => err instanceof JobTimeoutError && err.message === 'Page timed out'
    );

    // Reject the losing promise AFTER timeout already fired
    rejectLate(new Error('Cancelled worker task'));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(unhandledCount, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('buildIndexingJobAlert returns null on clean runs and structured error/warning alerts on failures', () => {
  const clean = buildIndexingJobAlert({
    totalBooksAttempted: 2,
    totalPagesIndexed: 500,
    failures: [],
  });
  assert.equal(clean, null);

  const partial = buildIndexingJobAlert({
    totalBooksAttempted: 2,
    totalPagesIndexed: 420,
    failures: [
      {
        bookId: 'b1',
        bookTitle: 'Morgan & Mikhail',
        reason: '2 pages timed out',
        skippedPages: [14, 15],
      },
    ],
  });
  assert.ok(partial);
  assert.equal(partial.severity, 'warning');
  assert.match(partial.details[0], /skipped p\. 14, 15/);

  const totalFail = buildIndexingJobAlert({
    totalBooksAttempted: 1,
    totalPagesIndexed: 0,
    failures: [
      {
        bookId: 'b2',
        bookTitle: "Miller's Anesthesia",
        reason: 'PDF document timed out while opening',
        skippedPages: [],
      },
    ],
  });
  assert.ok(totalFail);
  assert.equal(totalFail.severity, 'error');
});

test('joinReflowLines de-hyphenates wrapped clinical words while preserving normal spacing', () => {
  assert.equal(
    joinReflowLines(['Malignant hyper-', 'thermia requires rapid dantrolene', 'administration.']),
    'Malignant hyperthermia requires rapid dantrolene administration.'
  );
});

test('buildReflowBlocksFromPositionedPage reconstructs headings, paragraphs, bullets, and inline figures', () => {
  const page = {
    pageNumber: 12,
    pageWidth: 612,
    pageHeight: 792,
    spans: [
      // Running page number near top edge (should be stripped)
      { str: '12', x: 560, y: 775, width: 12, height: 9, fontSize: 9, fontName: 'Regular' },
      // Section heading
      { str: 'Airway Management Crisis', x: 50, y: 700, width: 220, height: 16, fontSize: 16, fontName: 'Helvetica-Bold' },
      // Body paragraph (2 wrapped lines with hyphenation)
      { str: 'Rapid sequence induc-', x: 50, y: 660, width: 150, height: 11, fontSize: 11, fontName: 'Times-Roman' },
      { str: 'tion minimizes aspiration risk during emergency intubation.', x: 50, y: 645, width: 320, height: 11, fontSize: 11, fontName: 'Times-Roman' },
      // Bullet list item
      { str: '• Preoxygenate with 100% FiO2 for 3 minutes.', x: 58, y: 610, width: 260, height: 11, fontSize: 11, fontName: 'Times-Roman' },
    ],
  };

  const figure: ReflowFigureInput = {
    id: 'fig-1',
    pageNumber: 12,
    yFraction: 0.28,
    width: 300,
    height: 180,
    dataUrl: 'data:image/jpeg;base64,AA==',
    caption: 'Figure 12.1 Difficult Airway Algorithm',
  };

  const blocks = buildReflowBlocksFromPositionedPage(page, [figure]);
  assert.equal(blocks.some((b) => b.kind === 'heading' && b.text.includes('Airway Management Crisis')), true);
  assert.equal(
    blocks.some(
      (b) =>
        b.kind === 'paragraph' &&
        b.text.includes('Rapid sequence induction minimizes aspiration risk')
    ),
    true
  );
  assert.equal(blocks.some((b) => b.kind === 'list-item' && b.text.includes('Preoxygenate')), true);
  assert.equal(blocks.some((b) => b.kind === 'figure' && b.figure?.id === 'fig-1'), true);
});

test('detectTabularRegionsFromSpans detects borderless clinical dosing tables without flagging 2-column prose', () => {
  const tablePage = {
    pageNumber: 4,
    pageWidth: 595,
    pageHeight: 842,
    spans: [
      { str: 'Table 1-1. Sugammadex Dosing by Depth of Block', x: 68, y: 520, width: 260, height: 10, fontSize: 10, fontName: 'Helvetica-Bold' },
      { str: 'Moderate Block (TOF >= 2)', x: 68, y: 496, width: 150, height: 9.5, fontSize: 9.5, fontName: 'Helvetica-Bold' },
      { str: '2 mg/kg IV', x: 310, y: 496, width: 70, height: 9.5, fontSize: 9.5, fontName: 'Helvetica' },
      { str: 'Deep Block (PTC >= 1)', x: 68, y: 476, width: 140, height: 9.5, fontSize: 9.5, fontName: 'Helvetica-Bold' },
      { str: '4 mg/kg IV', x: 310, y: 476, width: 70, height: 9.5, fontSize: 9.5, fontName: 'Helvetica' },
      { str: 'Immediate Rescue', x: 68, y: 456, width: 110, height: 9.5, fontSize: 9.5, fontName: 'Helvetica-Bold' },
      { str: '16 mg/kg IV', x: 310, y: 456, width: 75, height: 9.5, fontSize: 9.5, fontName: 'Helvetica' },
    ],
  };
  const tables = detectTabularRegionsFromSpans(tablePage);
  assert.equal(tables.length, 1);
  assert.match(tables[0].caption || '', /Table 1-1/);
  assert.ok(tables[0].rect.x1 <= 68 && tables[0].rect.x2 >= 380);

  // Two-column running prose should NOT be misclassified as a table
  const twoColProse = {
    pageNumber: 9,
    pageWidth: 600,
    pageHeight: 800,
    spans: [
      { str: 'During lateral decubitus one-lung ventilation blood flow', x: 40, y: 650, width: 230, height: 10, fontSize: 10, fontName: 'Times-Roman' },
      { str: 'volatile anesthetics blunt hypoxic pulmonary response in', x: 315, y: 650, width: 230, height: 10, fontSize: 10, fontName: 'Times-Roman' },
      { str: 'shifts toward the dependent lung because gravity lowers', x: 40, y: 634, width: 230, height: 10, fontSize: 10, fontName: 'Times-Roman' },
      { str: 'a dose-dependent manner whereas propofol preserves the', x: 315, y: 634, width: 230, height: 10, fontSize: 10, fontName: 'Times-Roman' },
      { str: 'vascular resistance while hypoxic vasoconstriction limits', x: 40, y: 618, width: 230, height: 10, fontSize: 10, fontName: 'Times-Roman' },
      { str: 'reflex across clinical concentrations during thoracic cases', x: 315, y: 618, width: 230, height: 10, fontSize: 10, fontName: 'Times-Roman' },
    ],
  };
  assert.equal(detectTabularRegionsFromSpans(twoColProse).length, 0);
});

test('classifyAndMergeVisualRegions classifies vector tables and vector flowcharts while preserving plain text boxes', () => {
  const page = {
    pageNumber: 6,
    pageWidth: 595,
    pageHeight: 842,
    spans: [
      { str: 'Figure 2-1. Stepwise Algorithm for Hypoxemia', x: 68, y: 540, width: 240, height: 10, fontSize: 10, fontName: 'Helvetica-Bold' },
      { str: '1. FiO2 -> 1.0 & Confirm DLT Position', x: 94, y: 500, width: 200, height: 9.2, fontSize: 9.2, fontName: 'Helvetica-Bold' },
      { str: '2. Recruit Dependent Lung & Titrate PEEP', x: 94, y: 454, width: 210, height: 9.2, fontSize: 9.2, fontName: 'Helvetica-Bold' },
      // Plain cross-reference callout lower on page (should stay reflow prose)
      { str: 'Cross-reference: See Chapter 5 on p. 12', x: 68, y: 200, width: 220, height: 10, fontSize: 10, fontName: 'Helvetica' },
    ],
  };

  const regions = classifyAndMergeVisualRegions({
    page,
    rasterRects: [],
    vectorPrimitives: [
      // Running header hairline (should be ignored)
      { x1: 54, y1: 794, x2: 541, y2: 794, isRule: true },
      // Vector flowchart outer container + inner boxes + connector line
      { x1: 54, y1: 350, x2: 541, y2: 565 },
      { x1: 82, y1: 490, x2: 513, y2: 518 },
      { x1: 82, y1: 444, x2: 513, y2: 472 },
      { x1: 297, y1: 472, x2: 298, y2: 490, isRule: true },
      // Single plain text callout box (only 1 shape, no Table/Figure caption, no multi-column rows)
      { x1: 54, y1: 180, x2: 541, y2: 225 },
    ],
  });

  assert.equal(regions.length, 1);
  assert.equal(regions[0].kind, 'figure');
  assert.equal(regions[0].suppressText, true);
  assert.match(regions[0].caption || '', /Figure 2-1/);
});

test('buildReflowBlocksFromPositionedPage suppresses duplicated table text inside cropped table snapshots', () => {
  const page = {
    pageNumber: 4,
    pageWidth: 595,
    pageHeight: 842,
    spans: [
      { str: 'Sugammadex encapsulates rocuronium in plasma.', x: 54, y: 650, width: 320, height: 11, fontSize: 11, fontName: 'Times-Roman' },
      { str: 'Table 1-1. Sugammadex Dosing by Depth of Block', x: 68, y: 520, width: 260, height: 10, fontSize: 10, fontName: 'Helvetica-Bold' },
      { str: 'Moderate Block', x: 68, y: 496, width: 100, height: 9.5, fontSize: 9.5, fontName: 'Helvetica-Bold' },
      { str: '2 mg/kg IV', x: 310, y: 496, width: 70, height: 9.5, fontSize: 9.5, fontName: 'Helvetica' },
    ],
  };

  const tableCrop: ReflowFigureInput = {
    id: 'p4-table-0',
    pageNumber: 4,
    kind: 'table',
    yFraction: 0.36,
    width: 487,
    height: 122,
    dataUrl: 'data:image/jpeg;base64,AA==',
    caption: 'Table 1-1. Sugammadex Dosing by Depth of Block',
    pdfRect: { x1: 50, y1: 440, x2: 545, y2: 536 },
    suppressText: true,
  };

  const blocks = buildReflowBlocksFromPositionedPage(page, [tableCrop]);
  assert.equal(blocks.some((b) => b.kind === 'paragraph' && b.text.includes('Sugammadex encapsulates')), true);
  assert.equal(blocks.some((b) => b.kind === 'table' && b.figure?.id === 'p4-table-0'), true);
  // Flattened table cell text inside pdfRect must NOT duplicate as prose
  assert.equal(
    blocks.some((b) => b.kind !== 'table' && b.text.includes('Moderate Block')),
    false
  );
});

test('buildReflowBlocksFromPositionedPage preserves single-column prose fragmented by ligatures, italics, superscripts, and obfuscated subheadings (Peck & Hill p. 60 regression)', () => {
  const spans = [
    // Running header near top (should be stripped)
    { str: '40   Basic Principles', x: 52, y: 765, width: 120, height: 8.5, fontSize: 8.5, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    // Heading: Summation
    { str: 'Summation', x: 52, y: 660, width: 72, height: 12.5, fontSize: 12.5, fontName: 'g_d0_f2 serif', fontKey: 'g_d0_f2' },
    // Line split into narrow spans across center (simulating Cambridge PDF ligature/kerning splits)
    { str: 'Summation refers to the action of the two drugs', x: 52, y: 642, width: 210, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: 'being additive, with each drug having an', x: 266, y: 642, width: 195, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1', spaceBefore: true },
    { str: 'independent action in the absence of the other.', x: 52, y: 629, width: 205, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: 'Therefore, the co-administration of mid-', x: 261, y: 629, width: 200, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1', spaceBefore: true },
    { str: 'azolam and propofol reduces the amount of propofol', x: 52, y: 616, width: 230, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: 'necessary for the same anaesthetic e\uFB00', x: 286, y: 616, width: 145, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1', spaceBefore: true },
    { str: 'ect.', x: 431, y: 616, width: 16, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },

    // Heading: Potentiation
    { str: 'Potentiation', x: 52, y: 584, width: 76, height: 12.5, fontSize: 12.5, fontName: 'g_d0_f2 serif', fontKey: 'g_d0_f2' },
    { str: 'such that the e\uFB00', x: 52, y: 566, width: 68, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: 'ect of a dose of penicillin is enhanced', x: 120, y: 566, width: 165, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: 'without itself having antibiotic activity.', x: 289, y: 566, width: 172, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1', spaceBefore: true },

    // Heading: Synergism
    { str: 'Synergism', x: 52, y: 534, width: 66, height: 12.5, fontSize: 12.5, fontName: 'g_d0_f2 serif', fontKey: 'g_d0_f2' },
    { str: 'from purely an additive e\uFB00', x: 52, y: 516, width: 112, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: 'ect. Often this is because drugs act', x: 164, y: 516, width: 155, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: 'through di\uFB00', x: 323, y: 516, width: 48, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1', spaceBefore: true },
    { str: 'erent mechanisms.', x: 371, y: 516, width: 82, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: 'Propofol and remifentanil act synergistically to', x: 52, y: 503, width: 215, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: 'maintain anaesthesia.', x: 271, y: 503, width: 95, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1', spaceBefore: true },

    // Obfuscated-font same-size bold subheading: Isobologram (no "Bold" in fontName!)
    { str: 'Isobologram', x: 52, y: 472, width: 58, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f4 serif', fontKey: 'g_d0_f4' },
    // Body lines with italic transitions, tight semicolon spacing, and superscript mmol.L^-1
    { str: 'The nature of interactions between di\uFB00', x: 52, y: 458, width: 165, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: 'erent agents may be studied by use of an isobologram', x: 217, y: 458, width: 245, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: '(Greek ', x: 52, y: 445, width: 32, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: 'isos', x: 84, y: 445, width: 16, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f3 italic', fontKey: 'g_d0_f3' },
    { str: ', equal;', x: 100, y: 445, width: 30, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    // Intentionally tight x right after semicolon to verify punctuation-to-italic spacing
    { str: 'bolus', x: 130.2, y: 445, width: 22, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f3 italic', fontKey: 'g_d0_f3' },
    { str: ', e\uFB00', x: 152.2, y: 445, width: 14, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: 'ect). An isobologram describes the combined e\uFB00', x: 166.2, y: 445, width: 215, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: 'ect of two drugs.', x: 381.2, y: 445, width: 78, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: 'required e\uFB00', x: 52, y: 432, width: 48, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: 'ect at concentrations a and b mmol.L', x: 100, y: 432, width: 165, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    // Superscript "-1" shifted 3.8pt up with smaller font size
    { str: '−1', x: 265.2, y: 435.8, width: 9, height: 6.5, fontSize: 6.5, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    { str: ', respectively. A curve may be constructed.', x: 274.5, y: 432, width: 185, height: 9.8, fontSize: 9.8, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
    // Footer decorative dotted rule artifact (should be filtered out)
    { str: '.................................', x: 80, y: 120, width: 200, height: 9, fontSize: 9, fontName: 'g_d0_f1 serif', fontKey: 'g_d0_f1' },
  ];

  const blocks = buildReflowBlocksFromPositionedPage({
    pageNumber: 60,
    pageWidth: 520,
    pageHeight: 792,
    spans,
  });

  // Verify headings are cleanly separated and ordered (including obfuscated-font "Isobologram")
  const headings = blocks.filter((b) => b.kind === 'heading').map((b) => b.text);
  assert.deepEqual(headings, ['Summation', 'Potentiation', 'Synergism', 'Isobologram']);

  const allText = blocks.map((b) => b.text).join('\n');
  // Ligatures expanded & hyphenation joined without dropping words
  assert.match(allText, /co-administration of midazolam and propofol/);
  assert.match(allText, /same anaesthetic effect\./);
  assert.match(allText, /such that the effect of a dose of penicillin is enhanced without itself having antibiotic activity\./);
  assert.match(allText, /from purely an additive effect\. Often this is because drugs act through different mechanisms\./);
  // Italic spacing repaired
  assert.match(allText, /\(Greek isos, equal; bolus, effect\)/);
  // Superscript stayed inline instead of splitting paragraph
  assert.match(allText, /concentrations a and b mmol\.L−1, respectively\./);
  // Dotted leader rule stripped
  assert.equal(allText.includes('..........'), false);
  // Summation paragraph appears BEFORE Isobologram (no column-scrambling inversion)
  assert.ok(allText.indexOf('Summation refers') < allText.indexOf('Isobologram'));
});

test('buildReflowBlocksFromPositionedPage detects true 2-column layouts via vertical gutter and reads left column then right column', () => {
  const spans = [
    // Full-width top chapter title
    { str: 'Chapter 14. Neuromuscular Blocking Agents', x: 50, y: 720, width: 420, height: 15, fontSize: 15, fontName: 'Helvetica-Bold', fontKey: 'f-bold' },
  ];
  const leftLines = [
    'Left line one introduces succinylcholine onset.',
    'Left line two covers phase one depolarization block.',
    'Left line three notes fasciculations and potassium rise.',
    'Left line four explains pseudocholinesterase hydrolysis.',
    'Left line five summarizes rapid sequence indications.',
    'Left line six warns about hyperkalemia after burns.',
    'Left line seven reviews malignant hyperthermia risk.',
  ];
  const rightLines = [
    'Right line one discusses rocuronium steroidal action.',
    'Right line two details competitive nicotinic blockade.',
    'Right line three describes sugammadex encapsulation.',
    'Right line four covers train of four monitoring goals.',
    'Right line five notes hepatic biliary elimination route.',
    'Right line six compares vecuronium and cisatracurium.',
    'Right line seven concludes residual blockade prevention.',
  ];

  for (let i = 0; i < leftLines.length; i++) {
    const y = 680 - i * 16;
    spans.push({
      str: leftLines[i],
      x: 45,
      y,
      width: 225,
      height: 10,
      fontSize: 10,
      fontName: 'Times-Roman',
      fontKey: 'f-body',
    });
    spans.push({
      str: rightLines[i],
      x: 318,
      y,
      width: 230,
      height: 10,
      fontSize: 10,
      fontName: 'Times-Roman',
      fontKey: 'f-body',
    });
  }

  const blocks = buildReflowBlocksFromPositionedPage({
    pageNumber: 14,
    pageWidth: 600,
    pageHeight: 792,
    spans,
  });

  const combined = blocks.map((b) => b.text).join('\n');
  assert.ok(combined.indexOf('Chapter 14.') < combined.indexOf('Left line one'));
  assert.ok(combined.indexOf('Left line seven') < combined.indexOf('Right line one'));
  assert.ok(combined.indexOf('Right line one') < combined.indexOf('Right line seven'));
});

test('matchSelectedTextToPdfRects recovers accurate per-line PDF rects and disambiguates repeated terms via context', () => {
  const page = {
    pageNumber: 7,
    pageWidth: 600,
    pageHeight: 800,
    spans: [
      { str: 'Propofol lowers systemic vascular resistance rapidly.', x: 50, y: 680, width: 280, height: 10, fontSize: 10, fontName: 'Times-Roman' },
      { str: 'Induction with mid-', x: 50, y: 660, width: 110, height: 10, fontSize: 10, fontName: 'Times-Roman' },
      { str: 'azolam and Propofol reduces total hypnotic requirement.', x: 50, y: 645, width: 290, height: 10, fontSize: 10, fontName: 'Times-Roman' },
    ],
  };

  // Multi-line selection spanning hyphenated "mid-azolam"
  const multiRects = matchSelectedTextToPdfRects(page, 'with midazolam and Propofol');
  assert.equal(multiRects.length, 2);
  assert.ok(multiRects[0].y2 > multiRects[1].y2);
  assert.ok(multiRects[0].x1 > 50, 'should proportionally slice start of "with mid-" inside span');

  // Disambiguate second occurrence of "Propofol" using surrounding contextText
  const secondPropofol = matchSelectedTextToPdfRects(
    page,
    'Propofol',
    'Induction with midazolam and Propofol reduces total hypnotic requirement.'
  );
  assert.equal(secondPropofol.length, 1);
  assert.ok(Math.abs(secondPropofol[0].y1 - (645 - 2.2)) < 1.5);

  // Reverse lookup: extractTextForPositionedRects recovers text from rect-only highlights
  const hydrated = extractTextForPositionedRects(page, multiRects);
  assert.match(hydrated.toLowerCase(), /propofol/);
});

test('segmentRunsWithAnnotations preserves bold/italic runs, attaches note icons once, and normalizes ligatures', () => {
  assert.equal(normalizePdfTextLigatures('e\uFB00ect and di\uFB00erent \uFB01ndings'), 'effect and different findings');

  const runs = [
    { text: 'The Greek ' },
    { text: 'isos', italic: true },
    { text: ', equal; ' },
    { text: 'bolus', italic: true },
    { text: ', effect describes combined action.' },
  ];

  const segments = segmentRunsWithAnnotations(runs, [
    {
      id: 'ann-1',
      kind: 'highlight',
      color: 'amber',
      selectedText: 'isos, equal; bolus',
      noteText: 'High-yield exam definition',
    },
    {
      id: 'ann-2',
      kind: 'underline',
      color: 'sage',
      selectedText: 'combined action',
    },
  ]);

  // Italic runs inside the highlight remain italic
  const highlightedItalic = segments.filter((s) => s.annotation?.id === 'ann-1' && s.italic);
  assert.equal(highlightedItalic.length, 2);
  assert.equal(highlightedItalic[0].text, 'isos');
  assert.equal(highlightedItalic[1].text, 'bolus');

  // Note icon appears exactly once at the end of ann-1
  const noteIcons = segments.filter((s) => s.showNoteIcon);
  assert.equal(noteIcons.length, 1);
  assert.equal(noteIcons[0].annotation?.id, 'ann-1');

  // Second annotation (underline) also matches cleanly
  const underlined = segments.filter((s) => s.annotation?.id === 'ann-2');
  assert.equal(underlined.map((s) => s.text).join(''), 'combined action');
});


