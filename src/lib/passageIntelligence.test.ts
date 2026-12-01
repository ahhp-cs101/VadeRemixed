import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPublicMedicalQuery,
  detectTwoColumnSplitX,
  extractFocusedPassagesFromPages,
  extractIsbnFromText,
  extractSubSectionsFromPages,
  formatTopicContextBreadcrumb,
  parsePrintedTocEntries,
  reconstructPageBlocks,
  scoreClinicalParagraph,
  selectAimedPick,
  type PositionedPageInput,
  type PositionedSpan,
} from './passageIntelligence.ts';
import { inferRotationTagsFromMetadata } from './publicMedicalApi.ts';
import { mergeDeepScannedTopics } from './topicEngine.ts';
import { mergeVadeBackup, serializeVadeBackup, parseAndValidateVadeBackup } from './backupRestore.ts';
import { PRESET_ROTATION_TAGS } from './rotationFocus.ts';
import type { TextbookMeta, TopicSection } from '../types/vade.ts';

function makeSpan(
  str: string,
  x: number,
  y: number,
  fontSize = 10,
  fontName = 'Helvetica',
  maxWidth = 235
): PositionedSpan {
  return {
    str,
    x,
    y,
    width: Math.min(maxWidth, Math.max(12, str.length * fontSize * 0.42)),
    height: fontSize * 1.1,
    fontSize,
    fontName,
  };
}

test('reconstructPageBlocks splits 2-column layout, strips running header/footer, de-hyphenates, and detects bold headings', () => {
  const pageWidth = 612;
  const pageHeight = 792;
  const spans: PositionedSpan[] = [
    // Running header & footer (must be stripped)
    makeSpan('CHAPTER 42 · MALIGNANT HYPERTHERMIA', 50, 770, 8, 'Helvetica'),
    makeSpan('412', 300, 22, 8, 'Helvetica'),

    // Left column (x ~ 48..270)
    makeSpan('Early Recognition & Crisis Triggers', 48, 700, 12.5, 'Helvetica-Bold'),
    makeSpan('An unexplained steep rise in EtCO2 despite increased minute venti-', 48, 680, 10),
    makeSpan('lation is the most sensitive early sign of malignant hyperthermia.', 48, 666, 10),
    makeSpan('Do not wait for hyperthermia before calling for help and stopping', 48, 652, 10),
    makeSpan('all volatile anesthetics and succinylcholine immediately.', 48, 638, 10),

    // Right column (x ~ 325..560)
    makeSpan('Dantrolene Dosing Protocol', 325, 700, 12.5, 'Helvetica-Bold'),
    makeSpan('Administer dantrolene 2.5 mg/kg IV rapid bolus and repeat every', 325, 680, 10),
    makeSpan('5 min until EtCO2, tachycardia, and rigidity stabilize (target >= 10 mg/kg max).', 325, 666, 10),
    makeSpan('Maintain urine output >= 1-2 mL/kg/hr and treat hyperkalemia.', 325, 652, 10),
  ];

  const page: PositionedPageInput = { pageNumber: 12, pageWidth, pageHeight, spans };
  const splitX = detectTwoColumnSplitX(spans, pageWidth);
  assert.ok(splitX !== null && splitX > 250 && splitX < 360, `Expected splitX near middle, got ${splitX}`);

  const blocks = reconstructPageBlocks(page);
  // Running header & footer must be stripped
  assert.ok(!blocks.some((b) => b.text.includes('CHAPTER 42')));
  assert.ok(!blocks.some((b) => b.text === '412'));

  // Left column appears before right column
  const headings = blocks.filter((b) => b.kind === 'heading');
  assert.equal(headings.length, 2);
  assert.equal(headings[0].text, 'Early Recognition & Crisis Triggers');
  assert.equal(headings[1].text, 'Dantrolene Dosing Protocol');

  // Hyphenation across line break repaired cleanly
  const firstPara = blocks.find((b) => b.kind === 'paragraph' && b.column === 0);
  assert.ok(firstPara);
  assert.ok(firstPara.text.includes('ventilation'), `Expected de-hyphenated 'ventilation', got: ${firstPara.text}`);
  assert.ok(firstPara.yFraction > 0.05 && firstPara.yFraction < 0.35);
});

test('extractFocusedPassagesFromPages ranks clinical dosing/crisis prose above citation noise with verbatim pearls and yFraction', () => {
  const pageWidth = 612;
  const pageHeight = 792;
  const spans: PositionedSpan[] = [
    // Low-yield historical/citation paragraph near top
    makeSpan('Historical Notes', 50, 700, 12, 'Helvetica-Bold'),
    makeSpan('Smith et al. (1984; 61:112-119) first described several observational cases in Europe.', 50, 680, 10),
    makeSpan('Further details are listed in Table 4.2 and doi: 10.1097/00000542.', 50, 666, 10),

    // High-yield dosing & crisis management paragraph mid-page
    makeSpan('Sugammadex Emergency Reversal', 50, 520, 12.5, 'Helvetica-Bold'),
    makeSpan('For immediate rescue reversal after rocuronium 1.2 mg/kg IV, administer sugammadex 16 mg/kg IV bolus.', 50, 500, 10),
    makeSpan('Confirm quantitative train-of-four (TOF) ratio >= 0.90 at the adductor pollicis before extubation.', 50, 486, 10),
    makeSpan('Avoid relying on visual or tactile fade because fade becomes undetectable above a TOF ratio of 0.40.', 50, 472, 10),
  ];

  const topic = {
    id: 't_nmba',
    title: '1. Neuromuscular Blockade & Reversal',
    startPage: 4,
    endPage: 6,
  };

  const result = extractFocusedPassagesFromPages(topic, [{ pageNumber: 4, pageWidth, pageHeight, spans }], 3);
  assert.ok(result.passages.length >= 1);
  assert.equal(result.passages[0].heading, 'Sugammadex Emergency Reversal');
  assert.equal(result.passages[0].pageNumber, 4);
  assert.ok(result.passages[0].yFraction > 0.3 && result.passages[0].yFraction < 0.5);
  assert.ok(result.passages[0].pearls.length >= 1);
  assert.ok(result.passages[0].focusQuestion && result.passages[0].focusQuestion.length > 15);
  assert.ok(result.clinicalDensityScore >= 50);

  // Also verify scoreClinicalParagraph directly
  const highScore = scoreClinicalParagraph(
    'Administer dantrolene 2.5 mg/kg IV bolus immediately for malignant hyperthermia crisis; maintain EtCO2 and urine output >= 1 mL/kg/hr.',
    22
  ).score;
  const noiseScore = scoreClinicalParagraph(
    'Figure 2.1 shows the schematic. See Johnson et al. 1998; 45:210-214 for background.',
    14
  ).score;
  assert.ok(highScore > noiseScore + 40, `Expected highScore (${highScore}) >> noiseScore (${noiseScore})`);
});

test('extractSubSectionsFromPages discovers internal typography subheadings with page ranges', () => {
  const p1: PositionedPageInput = {
    pageNumber: 10,
    pageWidth: 612,
    pageHeight: 792,
    spans: [
      makeSpan('1. Airway Management', 50, 720, 16, 'Helvetica-Bold'),
      makeSpan('Preoxygenation & Apneic Oxygenation', 50, 620, 12.5, 'Helvetica-Bold'),
      makeSpan('Deliver 100% FiO2 for 3 minutes or 8 vital capacity breaths targeting EtO2 >= 85%.', 50, 600, 10),
      makeSpan('Video Laryngoscopy Strategy', 50, 420, 12.5, 'Helvetica-Bold'),
      makeSpan('Limit direct laryngoscopy attempts and transition early to hyperangulated blades.', 50, 400, 10),
    ],
  };
  const p2: PositionedPageInput = {
    pageNumber: 11,
    pageWidth: 612,
    pageHeight: 792,
    spans: [
      makeSpan('Cannot Intubate Cannot Oxygenate Rescue', 50, 680, 12.5, 'Helvetica-Bold'),
      makeSpan('Perform scalpel-bougie-tube emergency front-of-neck airway without delay.', 50, 660, 10),
    ],
  };

  const subs = extractSubSectionsFromPages(
    { id: 't_airway', title: '1. Airway Management', startPage: 10, endPage: 12 },
    [p1, p2]
  );

  assert.equal(subs.length, 3);
  assert.equal(subs[0].title, 'Preoxygenation & Apneic Oxygenation');
  assert.equal(subs[0].startPage, 10);
  assert.equal(subs[1].title, 'Video Laryngoscopy Strategy');
  assert.equal(subs[2].title, 'Cannot Intubate Cannot Oxygenate Rescue');
  assert.equal(subs[2].startPage, 11);
  assert.equal(subs[2].endPage, 12);
});

test('parsePrintedTocEntries parses dotted-leader TOC lines and calibrates printed-to-PDF page offset', () => {
  const frontPages = [
    {
      pageNumber: 3,
      text: [
        'Contents',
        '1. Airway Evaluation and Management ............................ 1',
        '2. Neuromuscular Blockade & Reversal ........................... 18',
        '3. Regional Anesthesia & Ultrasound ............................ 35',
        '4. Malignant Hyperthermia Crisis ............................... 52',
      ].join('\n'),
    },
  ];

  // Actual PDF page 13 contains "1. Airway Evaluation and Management" -> offset = +12
  const sampleBodyPages = [
    { pageNumber: 13, text: '1. Airway Evaluation and Management\nPreoperative assessment of the airway...' },
    { pageNumber: 30, text: '2. Neuromuscular Blockade & Reversal\nDepolarizing and nondepolarizing agents...' },
    { pageNumber: 47, text: '3. Regional Anesthesia & Ultrasound\nBrachial plexus blocks...' },
  ];

  const parsed = parsePrintedTocEntries(frontPages, sampleBodyPages, 120);
  assert.equal(parsed.detectedOffset, 12);
  assert.equal(parsed.entries.length, 4);
  assert.equal(parsed.entries[0].title, '1. Airway Evaluation and Management');
  assert.equal(parsed.entries[0].startPage, 13);
  assert.equal(parsed.entries[1].startPage, 30);
  assert.equal(parsed.entries[3].startPage, 64);
});

test('buildPublicMedicalQuery replaces generic section titles with parent clinical breadcrumb', () => {
  assert.equal(
    buildPublicMedicalQuery('Treatment', ['Perioperative Crises', 'Malignant Hyperthermia']),
    'Malignant Hyperthermia'
  );
  assert.equal(
    buildPublicMedicalQuery('Dosing', undefined, '5. Sugammadex Reversal'),
    'Sugammadex Reversal'
  );
  assert.equal(
    buildPublicMedicalQuery('3. Local Anesthetic Systemic Toxicity (LAST)'),
    'Local Anesthetic Systemic Toxicity'
  );

  assert.equal(
    formatTopicContextBreadcrumb({
      title: 'Dosing',
      contextBreadcrumb: ['Pharmacology', 'Neuromuscular Blockade'],
    }),
    'Pharmacology · Neuromuscular Blockade'
  );
});

test('selectAimedPick prioritizes weak topics and active rotation focus 100% on-device', () => {
  const topics: TopicSection[] = [
    {
      id: 't1',
      bookId: 'b1',
      title: '1. General Machine Check',
      depth: 1,
      startPage: 1,
      endPage: 4,
      pageCount: 4,
      excluded: false,
      status: 'completed',
      confidence: 'mastered',
      readCount: 1,
    },
    {
      id: 't2',
      bookId: 'b1',
      title: '2. Pediatric Airway Emergencies',
      depth: 1,
      startPage: 5,
      endPage: 9,
      pageCount: 5,
      excluded: false,
      status: 'unread',
      readCount: 0,
      rotationTags: ['Pediatric Anesthesia'],
      clinicalDensityScore: 72,
    },
    {
      id: 't3',
      bookId: 'b1',
      title: '3. Malignant Hyperthermia Protocol',
      depth: 1,
      startPage: 10,
      endPage: 13,
      pageCount: 4,
      excluded: false,
      status: 'completed',
      confidence: 'shaky',
      readCount: 1,
    },
  ];

  const book: TextbookMeta = {
    id: 'b1',
    title: 'Anesthesia Compendium',
    fileName: 'compendium.pdf',
    fileSizeBytes: 1000,
    totalPages: 20,
    addedAt: Date.now(),
    detectionMethod: 'outline',
    coreStartPage: 1,
    coreEndPage: 20,
    topics,
    unsavedAnnotationCount: 0,
  };

  // Weak topic wins when no rotation tag favors another
  const pickWeak = selectAimedPick({
    book,
    candidates: topics,
    weakTopicIds: new Set(['t3']),
    lengthPreference: 'any',
    granularity: 'passage',
  });
  assert.ok(pickWeak);
  assert.equal(pickWeak.topic.id, 't3');
  assert.match(pickWeak.reasonLabel, /Weak-topic revisit/i);

  // Active Pediatric rotation focus boosts Pediatric topic cleanly
  const pickPeds = selectAimedPick({
    book,
    candidates: [topics[0], topics[1]],
    rotationTag: 'Pediatric Anesthesia',
    lengthPreference: 'any',
    granularity: 'passage',
  });
  assert.ok(pickPeds);
  assert.equal(pickPeds.topic.id, 't2');
  assert.match(pickPeds.reasonLabel, /Pediatric Anesthesia/i);
});

test('extractIsbnFromText and inferRotationTagsFromMetadata parse real copyright/title text', () => {
  const isbn = extractIsbnFromText('Copyright 2025 Elsevier Inc. ISBN-13: 978-0-323-93592-0. All rights reserved.');
  assert.equal(isbn, '9780323935920');

  const tags = inferRotationTagsFromMetadata(
    "Miller's Anesthesia: Airway Management, Mechanical Ventilation, and Malignant Hyperthermia Crisis",
    PRESET_ROTATION_TAGS
  );
  assert.ok(tags.includes('Airway Management'));
  assert.ok(tags.includes('Board Prep'));
});

test('mergeDeepScannedTopics and backupRestore preserve passages, subSections, medicalContext, and bookInfo', () => {
  const baseBook: TextbookMeta = {
    id: 'b_scan',
    title: 'Clinical Handbook',
    fileName: 'handbook.pdf',
    fileSizeBytes: 5000,
    totalPages: 80,
    addedAt: 1000,
    detectionMethod: 'scanned_fallback',
    coreStartPage: 1,
    coreEndPage: 80,
    topics: [
      {
        id: 'old_t1',
        bookId: 'b_scan',
        title: 'Airway Management',
        depth: 1,
        startPage: 10,
        endPage: 25,
        pageCount: 16,
        excluded: false,
        status: 'completed',
        confidence: 'solid',
        readCount: 1,
        passages: [
          {
            id: 'old_t1_p_1',
            heading: 'Preoxygenation',
            excerpt: 'Target EtO2 >= 85% before induction.',
            pearls: ['Target EtO2 >= 85% before induction.'],
            pageNumber: 11,
            yFraction: 0.34,
            score: 78,
            clinicalTerms: ['EtO2'],
            wordCount: 40,
          },
        ],
        medicalContext: {
          summary: 'Airway management maintains gas exchange.',
          matchedConcepts: ['Airway Management'],
          sources: [{ title: 'Wikipedia', uri: 'https://en.wikipedia.org/wiki/Airway_management' }],
          fetchedAt: 2000,
          queryUsed: 'Airway Management',
        },
      },
    ],
    bookInfo: {
      overview: 'Pocket anesthesia reference.',
      clinicalScope: 'Board Prep',
      suggestedRotationTags: ['Board Prep'],
      sources: [],
      fetchedAt: 2000,
    },
    unsavedAnnotationCount: 0,
  };

  const scanned = mergeDeepScannedTopics(baseBook, [
    { title: 'Airway Management', startPage: 10, endPage: 28, excluded: false },
    { title: 'Ventilation Strategies', startPage: 29, endPage: 60, excluded: false },
  ]);

  assert.equal(scanned.detectionMethod, 'deep_scan');
  assert.equal(scanned.topics[0].status, 'completed');
  assert.equal(scanned.topics[0].passages?.length, 1);
  assert.equal(scanned.topics[0].medicalContext?.queryUsed, 'Airway Management');

  // Round-trip backup merge preserves bookInfo, passages, and medicalContext
  const serialized = serializeVadeBackup({
    books: [scanned],
    annotations: [],
    cards: [],
    logs: [],
  });
  const parsed = parseAndValidateVadeBackup(serialized);
  const merged = mergeVadeBackup(
    { books: [], annotations: [], cards: [], logs: [] },
    parsed,
    'merge'
  );

  assert.equal(merged.books.length, 1);
  assert.equal(merged.books[0].bookInfo?.overview, 'Pocket anesthesia reference.');
  assert.equal(merged.books[0].topics[0].passages?.[0].yFraction, 0.34);
  assert.equal(merged.books[0].topics[0].medicalContext?.matchedConcepts[0], 'Airway Management');
});
