import assert from 'node:assert/strict';
import test from 'node:test';
import type { RawOutlineNode, TextbookMeta, TopicSection } from '../types/vade';
import {
  BOOK_ARCHETYPE_CATALOG,
  classifyBookArchetype,
  computeEffectiveMaxCoherentPages,
  computePageLayoutTelemetry,
  matchesBookRelativeLength,
  preserveTopicStudyProgress,
  reoptimizeBookTopicsInMemory,
  reoptimizeLibraryBooks,
  sanitizeOutlineTitle,
} from './bookArchetypeEngine';
import {
  buildTopicsFromOutline,
  classifyBoilerplateTitle,
  classifyPageLayout,
  isSectionSplashPageSample,
  pickTodaysRead,
} from './topicEngine';
import {
  buildClinicalFocusQuestion,
  extractFocusedPassagesFromPages,
  extractSubSectionsFromPages,
  isCoarseChapterOutline,
  isDottedMiniTocText,
  isRotatedOrGarbledTableText,
  parsePrintedTocEntries,
  scoreClinicalParagraph,
  type PositionedPageInput,
} from './passageIntelligence';
import {
  CURRENT_INDEX_VERSION,
  detectReferenceOrIndexPage,
  resolveTrailingFailedPages,
  stripTrailingReferencesTail,
} from './searchIndexEngine';
import { extractClinicalFactsFromText } from './clinicalOntology';
import {
  buildClozeCard,
  buildStructuredQaCard,
  extractClozeCandidates,
  getDefaultCardModeForArchetype,
  selectDefaultClozeIds,
} from './smartClozeEngine';
import { buildOfflineTopicPreview } from './aiStudyClient';
import { findCompanionChapters } from './adaptiveStudyEngine';
import {
  buildBookStructuralFingerprint,
  buildStructuralPageSnippet,
  formatCompactFingerprintSummary,
  selectStratifiedSamplePages,
  type BookPageIndexScanSummary,
} from './structuralFingerprint';

function makeTopic(overrides: Partial<TopicSection> & { id: string; title: string }): TopicSection {
  const startPage = overrides.startPage ?? 1;
  const endPage = overrides.endPage ?? startPage + 2;
  return {
    bookId: 'book_1',
    startPage,
    endPage,
    pageCount: Math.max(1, endPage - startPage + 1),
    depth: 0,
    excluded: false,
    status: 'unread',
    readCount: 0,
    ...overrides,
  };
}

function makeBook(overrides: Partial<TextbookMeta> & { id: string; title: string }): TextbookMeta {
  return {
    fileName: `${overrides.title}.pdf`,
    fileSizeBytes: 12_000_000,
    totalPages: 400,
    addedAt: 1_700_000_000_000,
    detectionMethod: 'outline',
    coreStartPage: 1,
    coreEndPage: overrides.totalPages ?? 400,
    topics: [],
    unsavedAnnotationCount: 0,
    ...overrides,
  };
}

test('classifies all 14 representative anesthesia textbooks into their target archetypes', () => {
  const cases: Array<{
    title: string;
    totalPages: number;
    expected: keyof typeof BOOK_ARCHETYPE_CATALOG;
  }> = [
    { title: "Miller's Anesthesia, 2-Volume Set", totalPages: 13485, expected: 'encyclopedic_reference' },
    { title: "Stoelting's Anesthesia and Co-Existing Disease", totalPages: 723, expected: 'disease_textbook' },
    { title: 'Pharmacology for Anaesthesia and Intensive Care', totalPages: 302, expected: 'disease_textbook' },
    { title: 'Essentials of Pharmacology for Anesthesia, Pain Medicine, and Critical Care', totalPages: 891, expected: 'disease_textbook' },
    { title: 'The Ventilator Book', totalPages: 120, expected: 'disease_textbook' },
    { title: "Anesthesiologist's Manual of Surgical Procedures", totalPages: 3469, expected: 'procedure_manual' },
    { title: 'Techniques in Anesthesia, Intensive Care and Emergency Medicine', totalPages: 334, expected: 'procedure_manual' },
    { title: 'Anesthesiology: Problem-Oriented Patient Management', totalPages: 3212, expected: 'case_qa' },
    { title: 'Drugs in Anaesthesia and Intensive Care', totalPages: 550, expected: 'drug_monograph' },
    { title: 'Oxford handbook of anaesthesia', totalPages: 1273, expected: 'pocket_handbook' },
    { title: 'Pocket anesthesia', totalPages: 1036, expected: 'pocket_handbook' },
    { title: 'Avoiding common anesthesia errors 2nd ed', totalPages: 1832, expected: 'error_pearls' },
    { title: 'Anaesthetic crisis manual', totalPages: 63, expected: 'crisis_manual' },
    { title: 'Emergencies in Anaesthesia 3e', totalPages: 591, expected: 'crisis_manual' },
  ];

  for (const c of cases) {
    const profile = classifyBookArchetype({ title: c.title, totalPages: c.totalPages });
    assert.equal(
      profile.archetype,
      c.expected,
      `Expected "${c.title}" to classify as ${c.expected}, got ${profile.archetype}`
    );
    assert.ok(Array.isArray(profile.signals) && profile.signals.length > 0);
    assert.ok(typeof profile.detectedAt === 'number');
  }
});

test('encyclopedic_reference and disease_textbook share prose chunking while disease_textbook boosts perioperative phases', () => {
  assert.equal(BOOK_ARCHETYPE_CATALOG.encyclopedic_reference.usesSharedProseChunker, true);
  assert.equal(BOOK_ARCHETYPE_CATALOG.disease_textbook.usesSharedProseChunker, true);

  // Reflowed mega-PDF (~145 wpp) gets a higher page ceiling than dense 2-column print (~650 wpp)
  const sparseCeiling = computeEffectiveMaxCoherentPages('encyclopedic_reference', 145);
  const denseCeiling = computeEffectiveMaxCoherentPages('encyclopedic_reference', 650);
  assert.ok(sparseCeiling >= 22, `Expected sparse ceiling >= 22, got ${sparseCeiling}`);
  assert.ok(denseCeiling <= 8, `Expected dense ceiling <= 8, got ${denseCeiling}`);

  const periopParagraph =
    'Management of anesthesia in severe aortic stenosis requires careful preoperative assessment and strict intraoperative hemodynamic goals to maintain preload and sinus rhythm while avoiding tachycardia and systemic hypotension.';
  const diseaseScore = scoreClinicalParagraph(periopParagraph, 30, 'disease_textbook').score;
  const referenceScore = scoreClinicalParagraph(periopParagraph, 30, 'encyclopedic_reference').score;
  assert.ok(
    diseaseScore > referenceScore,
    `Expected disease_textbook (${diseaseScore}) to score higher than encyclopedic_reference (${referenceScore}) on perioperative phase prose`
  );
});

test('buildTopicsFromOutline filters A-Z letter dividers & per-chapter references while preserving atomic drug monographs', () => {
  const outline: RawOutlineNode[] = [
    {
      title: 'A',
      pageNumber: 10,
      children: [
        {
          title: 'Adenosine',
          pageNumber: 10,
          children: [
            { title: 'Uses', pageNumber: 10, children: [] },
            { title: 'Kinetics', pageNumber: 11, children: [] },
          ],
        },
        {
          title: 'Adrenaline',
          pageNumber: 12,
          children: [
            { title: 'Uses', pageNumber: 12, children: [] },
            { title: 'Toxicity', pageNumber: 13, children: [] },
          ],
        },
      ],
    },
    { title: 'B', pageNumber: 14, children: [] },
    { title: 'References', pageNumber: 15, children: [] },
  ];

  const res = buildTopicsFromOutline('drug_book', outline, 20, new Map(), {
    archetype: 'drug_monograph',
    medianWordsPerPage: 340,
  });

  const activeTitles = res.topics.filter((t) => !t.excluded).map((t) => t.title);
  assert.deepEqual(activeTitles, ['Adenosine', 'Adrenaline']);
  const quarantinedB = res.topics.find((t) => t.title === 'B');
  assert.equal(quarantinedB?.excluded, true);
  assert.equal(quarantinedB?.quarantineReason, 'divider_or_wrapper');
  const quarantinedRefs = res.topics.find((t) => t.title === 'References');
  assert.equal(quarantinedRefs?.excluded, true);
  assert.equal(quarantinedRefs?.quarantineReason, 'back_matter_references');
});

test('Tier-1 in-memory re-optimizer merges atomic sub-entries via contextBreadcrumb and preserves study progress & user_excluded', () => {
  const book = makeBook({
    id: 'jaffe',
    title: "Anesthesiologist's Manual of Surgical Procedures",
    totalPages: 400,
    topics: [
      makeTopic({ id: 'div_a', bookId: 'jaffe', title: 'A', startPage: 1, endPage: 1, depth: 0 }),
      makeTopic({
        id: 't1',
        bookId: 'jaffe',
        title: 'Surgical Considerations',
        chapterTitle: 'Carotid Endarterectomy',
        contextBreadcrumb: ['Vascular Surgery', 'Carotid Endarterectomy'],
        startPage: 10,
        endPage: 11,
        depth: 2,
        status: 'completed',
        confidence: 'shaky',
        readCount: 2,
        rotationTags: ['Vascular'],
      }),
      makeTopic({
        id: 't2',
        bookId: 'jaffe',
        title: 'Anesthetic Considerations',
        chapterTitle: 'Carotid Endarterectomy',
        contextBreadcrumb: ['Vascular Surgery', 'Carotid Endarterectomy'],
        startPage: 12,
        endPage: 14,
        depth: 2,
        status: 'unread',
        readCount: 0,
      }),
      makeTopic({
        id: 'u1',
        bookId: 'jaffe',
        title: 'Custom Excluded Chapter',
        startPage: 20,
        endPage: 22,
        excluded: true,
        quarantineReason: 'user_excluded',
      }),
    ],
  });

  const res = reoptimizeBookTopicsInMemory(book, 'procedure_manual', { source: 'manual', nowMs: 1234 });
  assert.equal(res.mergedCount, 1);
  assert.equal(res.quarantinedCount, 1);

  const merged = res.book.topics.find((t) => t.title === 'Carotid Endarterectomy');
  assert.ok(merged, 'Expected Carotid Endarterectomy sub-entries to merge into one atomic unit');
  assert.equal(merged.startPage, 10);
  assert.equal(merged.endPage, 14);
  assert.equal(merged.pageCount, 5);
  assert.equal(merged.status, 'completed');
  assert.equal(merged.confidence, 'shaky');
  assert.equal(merged.readCount, 2);
  assert.deepEqual(merged.rotationTags, ['Vascular']);

  const userEx = res.book.topics.find((t) => t.id === 'u1');
  assert.equal(userEx?.excluded, true);
  assert.equal(userEx?.quarantineReason, 'user_excluded');
});

test('two-stage book-fair sampling gives short crisis manuals fair share alongside mega-references', () => {
  const megaTopics = Array.from({ length: 200 }, (_, i) =>
    makeTopic({
      id: `mega_${i}`,
      bookId: 'millers',
      title: `Miller Chapter ${i + 1}`,
      startPage: i * 10 + 1,
      endPage: i * 10 + 10,
    })
  );
  const crisisTopics = Array.from({ length: 10 }, (_, i) =>
    makeTopic({
      id: `crisis_${i}`,
      bookId: 'crisis',
      title: `Crisis Protocol ${i + 1}`,
      startPage: i * 2 + 1,
      endPage: i * 2 + 2,
    })
  );

  const megaBook = makeBook({
    id: 'millers',
    title: "Miller's Anesthesia",
    totalPages: 13485,
    topics: megaTopics,
    structuralProfile: classifyBookArchetype({ title: "Miller's Anesthesia", totalPages: 13485 }),
  });
  const crisisBook = makeBook({
    id: 'crisis',
    title: 'Anaesthetic crisis manual',
    totalPages: 63,
    topics: crisisTopics,
    structuralProfile: classifyBookArchetype({ title: 'Anaesthetic crisis manual', totalPages: 63 }),
  });

  let crisisPicks = 0;
  for (let seed = 1; seed <= 80; seed++) {
    const pick = pickTodaysRead([megaBook, crisisBook], {
      lengthPreference: 'any',
      seed,
      nowMs: 1_700_000_000_000,
    });
    if (pick?.book.id === 'crisis') crisisPicks += 1;
  }

  // Without two-stage sampling, crisis (10/210 = 4.7%) would get ~4 picks out of 80; with book-fair sampling it should be ~30-50
  assert.ok(
    crisisPicks >= 22 && crisisPicks <= 58,
    `Expected fair book share (~22..58/80) for 63-page crisis manual, got ${crisisPicks}/80`
  );

  // Relative length check: a 12-page topic in a reflowed 150-wpp mega-PDF fits Quick/Standard cleanly
  const reflowedMega = {
    ...megaBook,
    structuralProfile: { ...megaBook.structuralProfile!, medianWordsPerPage: 150 },
  };
  assert.equal(matchesBookRelativeLength(10, reflowedMega, 'standard'), true);
});

test('spoiler-safe preview truncates Case Q&A and Error/Pitfall excerpts before Answer/Discussion/Key Points', () => {
  const caseText =
    'A 68-year-old man with severe aortic stenosis presents for urgent hip arthroplasty. What are your primary hemodynamic goals during induction? Discussion: Maintain sinus rhythm, preserve preload, and avoid systemic hypotension using phenylephrine.';
  const casePreview = buildOfflineTopicPreview(caseText, 'Aortic Stenosis', 'case_qa');
  assert.ok(casePreview, 'Expected non-null preview');
  assert.ok(!/Discussion/i.test(casePreview), `Preview leaked spoiler: ${casePreview}`);
  assert.ok(!/phenylephrine/i.test(casePreview), `Preview leaked answer: ${casePreview}`);
  assert.ok(casePreview.endsWith('?'), `Expected case_qa preview to stop cleanly at question mark: ${casePreview}`);

  const errorText =
    'Assuming a normal pulse oximetry reading rules out severe hypoventilation during supplemental oxygen therapy can delay recognition of apnea. Key Points: Always monitor end-tidal CO2 continuously during moderate and deep sedation.';
  const errorPreview = buildOfflineTopicPreview(errorText, 'Pulse Oximetry Trap', 'error_pearls');
  assert.ok(errorPreview);
  assert.ok(!/Key Points/i.test(errorPreview), `Error preview leaked Key Points: ${errorPreview}`);
  assert.ok(!/end-tidal CO2/i.test(errorPreview), `Error preview leaked takeaway: ${errorPreview}`);

  // Standard textbook previews are untouched
  const textPreview = buildOfflineTopicPreview(caseText, 'Aortic Stenosis', 'disease_textbook');
  assert.ok(textPreview && textPreview.length > 40);
});

test('context-prepended short bullet clozes prevent orphaned FSRS cards and archetype sets default composer mode', () => {
  assert.equal(getDefaultCardModeForArchetype('case_qa'), 'qa');
  assert.equal(getDefaultCardModeForArchetype('crisis_manual'), 'qa');
  assert.equal(getDefaultCardModeForArchetype('error_pearls'), 'qa');
  assert.equal(getDefaultCardModeForArchetype('drug_monograph'), 'cloze');
  assert.equal(getDefaultCardModeForArchetype('pocket_handbook'), 'cloze');

  const shortBullet = '• Routes/doses: 1.5–2.5 mg/kg IV induction bolus; reduce by 30–50% in elderly.';
  const cands = extractClozeCandidates(shortBullet);
  const selected = new Set(selectDefaultClozeIds(cands, 1));
  const card = buildClozeCard(shortBullet, cands, selected, undefined, {
    topicTitle: 'Propofol',
    archetype: 'drug_monograph',
  });

  assert.ok(
    card.front.startsWith('[Propofol] — '),
    `Expected [Propofol] context prefix on short monograph cloze, got: ${card.front}`
  );
  assert.ok(card.front.includes('{{c1::'), `Expected cloze syntax in front: ${card.front}`);

  // If the sentence ALREADY names Propofol, do NOT double-prefix it
  const selfContained = 'Propofol induction dose is 1.5–2.5 mg/kg IV in healthy adults.';
  const cands2 = extractClozeCandidates(selfContained);
  const card2 = buildClozeCard(selfContained, cands2, new Set(selectDefaultClozeIds(cands2, 1)), undefined, {
    topicTitle: 'Propofol',
    archetype: 'drug_monograph',
  });
  assert.ok(!card2.front.startsWith('[Propofol]'), `Should not double-prefix self-contained card: ${card2.front}`);

  // Case Q&A structured card lifts verbatim question
  const qa = buildStructuredQaCard(
    'What is the first-line treatment for malignant hyperthermia? Administer dantrolene 2.5 mg/kg IV immediately.',
    [],
    new Set(),
    'Malignant Hyperthermia',
    'case_qa'
  );
  assert.equal(qa.front, 'What is the first-line treatment for malignant hyperthermia?');
  assert.ok(qa.back.includes('dantrolene'));
});

test('extractFocusedPassagesFromPages merges compact handbook bullets and lifts verbatim Case Q&A focus questions', () => {
  const handbookPage: PositionedPageInput = {
    pageNumber: 42,
    pageWidth: 600,
    pageHeight: 800,
    spans: [
      { str: 'Malignant Hyperthermia', x: 40, y: 720, width: 160, height: 15, fontSize: 15, fontName: 'Bold' },
      { str: '• Stop all volatile agents immediately and hyperventilate with 100% O2.', x: 40, y: 690, width: 320, height: 10, fontSize: 10 },
      { str: '• Administer dantrolene 2.5 mg/kg IV bolus and repeat q5min up to 10 mg/kg.', x: 40, y: 672, width: 340, height: 10, fontSize: 10 },
      { str: '• Treat hyperkalemia with calcium chloride and monitor EtCO2 continuously.', x: 40, y: 654, width: 320, height: 10, fontSize: 10 },
    ],
  };

  const res = extractFocusedPassagesFromPages(
    { id: 't_mh', title: 'Malignant Hyperthermia', startPage: 42, endPage: 43 },
    [handbookPage],
    2,
    'crisis_manual'
  );
  assert.ok(res.passages.length >= 1, 'Expected merged crisis checklist passage');
  assert.ok(res.passages[0].excerpt.includes('dantrolene'), 'Expected bullet steps merged cleanly');

  const q = buildClinicalFocusQuestion(
    'Case 14: Severe Bronchospasm',
    'Which inhaled and intravenous bronchodilators are first-line during refractory intraoperative bronchospasm? Sevoflurane and epinephrine.',
    ['crisis'],
    'case_qa'
  );
  assert.equal(q, 'Which inhaled and intravenous bronchodilators are first-line during refractory intraoperative bronchospasm?');
});

test('findCompanionChapters diversifies recommendations across complementary textbook archetypes', () => {
  const activeBook = makeBook({
    id: 'millers',
    title: "Miller's Anesthesia",
    totalPages: 13485,
    structuralProfile: classifyBookArchetype({ title: "Miller's Anesthesia", totalPages: 13485 }),
    topics: [makeTopic({ id: 'm1', bookId: 'millers', title: 'Malignant Hyperthermia', startPage: 1200, endPage: 1230 })],
  });

  const makeShelfBook = (id: string, title: string, pages: number) =>
    makeBook({
      id,
      title,
      totalPages: pages,
      structuralProfile: classifyBookArchetype({ title, totalPages: pages }),
      topics: [makeTopic({ id: `${id}_mh`, bookId: id, title: 'Malignant Hyperthermia Management', startPage: 10, endPage: 12 })],
    });

  const books = [
    activeBook,
    makeShelfBook('barash', 'Barash Comprehensive Textbook of Anesthesia', 2600),
    makeShelfBook('crisis', 'Anaesthetic crisis manual', 63),
    makeShelfBook('oxford', 'Oxford handbook of anaesthesia', 1273),
    makeShelfBook('errors', 'Avoiding common anesthesia errors 2nd ed', 1832),
  ];

  const companions = findCompanionChapters({
    activeBook,
    activeTopic: activeBook.topics[0],
    allBooks: books,
    limit: 3,
  });

  assert.equal(companions.length, 3);
  const archetypes = new Set(companions.map((c) => c.bookArchetype));
  assert.equal(archetypes.size, 3, `Expected 3 distinct companion archetypes, got ${Array.from(archetypes).join(', ')}`);
  assert.ok(!archetypes.has('encyclopedic_reference'), 'Should prefer complementary formats over redundant encyclopedic reference');
});

test('Structural Fingerprint Exporter produces 900-1000 char snippets, exact missing-page telemetry, and compact summary', () => {
  const book = makeBook({
    id: 'essentials',
    title: 'Essentials of Pharmacology for Anesthesia',
    totalPages: 891,
    coreStartPage: 12,
    coreEndPage: 880,
    topics: [
      makeTopic({ id: 't1', bookId: 'essentials', title: 'Preface', startPage: 1, endPage: 4, excluded: true, quarantineReason: 'front_matter_title' }),
      makeTopic({ id: 't2', bookId: 'essentials', title: 'Intravenous Anesthetics', startPage: 12, endPage: 44 }),
      makeTopic({ id: 't3', bookId: 'essentials', title: 'Opioids', startPage: 45, endPage: 80 }),
    ],
  });

  const longPageText = Array.from({ length: 30 }, (_, i) => `• Line ${i + 1}: Propofol infusion 50-150 mcg/kg/min maintains steady state plasma concentration.`).join('\n');
  const snippet = buildStructuralPageSnippet(longPageText);
  assert.ok(snippet.length >= 880 && snippet.length <= 965, `Expected 900-960 char snippet, got ${snippet.length}`);

  const targets = selectStratifiedSamplePages(891, 12, 880, Array.from({ length: 890 }, (_, i) => i + 1));
  assert.equal(targets.length, 6);
  assert.ok(!targets.includes(891), 'Stratified picker should snap to actually indexed pages');

  const scanSummary: BookPageIndexScanSummary = {
    indexedPages: 890,
    v2Pages: 890,
    legacyPages: 0,
    missingOrFailedPagesCount: 1,
    missingPageSamples: [891],
    lowTextPagesCount: 2,
    referencePagesCount: 44,
    medianWordsPerPage: 412,
    sampledTargetPages: targets,
  };

  const fp = buildBookStructuralFingerprint(
    book,
    scanSummary,
    [
      {
        id: 'essentials::12',
        bookId: 'essentials',
        pageNumber: 12,
        text: longPageText,
        updatedAt: 1_700_000_000_000,
        indexVersion: 2,
      },
    ],
    1_700_000_000_000
  );

  assert.equal(fp.indexTelemetry.missingOrFailedPagesCount, 1);
  assert.deepEqual(fp.indexTelemetry.missingPageSamples, [891]);
  assert.equal(fp.indexTelemetry.medianWordsPerPage, 412);
  assert.ok(fp.pageSamples[0].snippet.length >= 880);

  const summary = formatCompactFingerprintSummary({
    app: 'vade',
    kind: 'structural_fingerprint',
    schemaVersion: 1,
    exportedAt: 1_700_000_000_000,
    bookCount: 1,
    totalLibraryPages: 891,
    totalIndexedPages: 890,
    books: [fp],
  });
  assert.ok(summary.includes('missing 1 pp (891)'), `Expected missing page telemetry in summary:\n${summary}`);
  assert.ok(summary.includes('~412 wpp'));
  assert.ok(computePageLayoutTelemetry([{ text: longPageText }]).bulletLineRatio > 0.9);
});

// =============================================================================
// Structural Fingerprint Edge-Case Fixes (1–6)
// =============================================================================

test('Fix 1a: drug_monograph always descends single-letter A-Z and "A-Z: X" dividers regardless of tiny page count', () => {
  const outline: RawOutlineNode[] = [
    {
      title: 'G',
      pageNumber: 100,
      children: [
        { title: 'Gabapentin', pageNumber: 100, children: [] },
        { title: 'Glycopyrrolate', pageNumber: 101, children: [] },
      ],
    },
    {
      title: 'A–Z: W',
      pageNumber: 102,
      children: [
        { title: 'Warfarin', pageNumber: 102, children: [] },
      ],
    },
    {
      title: 'X',
      pageNumber: 103,
      children: [
        { title: 'Xenon', pageNumber: 103, children: [] },
      ],
    },
  ];

  // Even though G (2 pp), A-Z: W (1 pp), and X (1 pp) are well under MAX_COHERENT_CHAPTER_PAGES,
  // buildTopicsFromOutline must ALWAYS descend so monographs are never trapped inside a letter wrapper.
  const res = buildTopicsFromOutline('drug_az', outline, 110, new Map(), {
    archetype: 'drug_monograph',
    medianWordsPerPage: 340,
  });

  const activeTitles = res.topics.filter((t) => !t.excluded).map((t) => t.title);
  assert.deepEqual(activeTitles, ['Gabapentin', 'Glycopyrrolate', 'Warfarin', 'Xenon']);
});

test('Fix 1b: case_qa carries flat sibling Case headers forward into question breadcrumbs (outline & in-memory)', () => {
  const outline: RawOutlineNode[] = [
    {
      title: 'SECTION 1 The Respiratory System',
      pageNumber: 10,
      children: [
        { title: '1 Asthma and COPD', pageNumber: 10, children: [] },
        { title: 'A.1. What is the pathophysiology of severe bronchospasm?', pageNumber: 12, children: [] },
        { title: 'D.1. What are the postoperative ventilatory risks?', pageNumber: 16, children: [] },
        { title: '2 Interstitial Lung Disease', pageNumber: 22, children: [] },
        { title: 'A.1. How do you interpret DLCO preoperatively?', pageNumber: 24, children: [] },
      ],
    },
  ];

  const res = buildTopicsFromOutline('case_book', outline, 60, new Map(), {
    archetype: 'case_qa',
    medianWordsPerPage: 350,
  });

  const qAsthma = res.topics.find((t) => t.title.startsWith('A.1. What is the pathophysiology'));
  const qPostop = res.topics.find((t) => t.title.startsWith('D.1. What are the postoperative'));
  const qIld = res.topics.find((t) => t.title.startsWith('A.1. How do you interpret'));

  assert.equal(qAsthma?.chapterTitle, '1 Asthma and COPD');
  assert.deepEqual(qAsthma?.contextBreadcrumb, ['SECTION 1 The Respiratory System', '1 Asthma and COPD']);
  assert.equal(qPostop?.chapterTitle, '1 Asthma and COPD');
  assert.deepEqual(qPostop?.contextBreadcrumb, ['SECTION 1 The Respiratory System', '1 Asthma and COPD']);
  assert.equal(qIld?.chapterTitle, '2 Interstitial Lung Disease');
  assert.deepEqual(qIld?.contextBreadcrumb, ['SECTION 1 The Respiratory System', '2 Interstitial Lung Disease']);

  // Also verify Tier-1 in-memory re-optimizer attaches missing sibling case context
  const flatBook = makeBook({
    id: 'case_flat',
    title: 'Problem-Oriented Patient Management',
    topics: [
      makeTopic({ id: 'c1', bookId: 'case_flat', title: '1 Asthma and COPD', chapterTitle: 'SECTION 1', contextBreadcrumb: ['SECTION 1'], startPage: 10, endPage: 11, depth: 1 }),
      makeTopic({ id: 'q1', bookId: 'case_flat', title: 'A.1. What is the mechanism of status asthmaticus?', chapterTitle: 'SECTION 1', contextBreadcrumb: ['SECTION 1'], startPage: 12, endPage: 15, depth: 1 }),
    ],
  });
  const reopt = reoptimizeBookTopicsInMemory(flatBook, 'case_qa', { nowMs: 5000 });
  const updatedQ = reopt.book.topics.find((t) => t.id === 'q1');
  assert.equal(updatedQ?.chapterTitle, '1 Asthma and COPD');
  assert.deepEqual(updatedQ?.contextBreadcrumb, ['SECTION 1', '1 Asthma and COPD']);
});

test('Fix 1c: sanitizeOutlineTitle decodes byte-swapped UTF-16LE CJK mojibake & control chars while preserving real CJK', () => {
  assert.equal(sanitizeOutlineTitle('High-Flow Nasal Cannula \u0000⠀䠀䘀一䌀)'), 'High-Flow Nasal Cannula (HFNC)');
  assert.equal(sanitizeOutlineTitle('Airway Pressure Release Ventilation ⠀倀愀爀琀 ㈀)'), 'Airway Pressure Release Ventilation (Part 2)');
  assert.equal(sanitizeOutlineTitle('\u000f1 Call for help'), '1 Call for help');
  // Genuine Chinese/Japanese characters (low byte != 0x00) must remain intact
  assert.equal(sanitizeOutlineTitle('麻醉学基础 (Anesthesia)'), '麻醉学基础 (Anesthesia)');
});

test('Fix 2: expanded prefix-normalized boilerplate, 1-page section splash dividers, and mid-book per-chapter reference pages', () => {
  const expectedQuarantined: Array<[string, string]> = [
    ['004 - Preface', 'front_matter_title'],
    ['005 - Contributors', 'front_matter_title'],
    ['Appendix M: Abbreviations', 'front_matter_title'],
    ['Contributing Authors', 'front_matter_title'],
    ['Founding Editor', 'front_matter_title'],
    ['Acknowledgements', 'front_matter_title'],
    ['Acknowledgments', 'front_matter_title'],
    ['Title', 'front_matter_title'],
    ['Crisis Prevention Contents', 'front_matter_toc'],
    ['Index of drugs/classes', 'back_matter_index'],
    ['Index of drug derivation', 'back_matter_index'],
    ['Index of medical uses', 'back_matter_index'],
    ['Resources', 'back_matter_references'],
    ['Further Reading', 'back_matter_references'],
  ];

  for (const [title, reason] of expectedQuarantined) {
    assert.equal(
      classifyBoilerplateTitle(title),
      reason,
      `Expected "${title}" to quarantine as ${reason}`
    );
  }

  // Real clinical titles must NOT be falsely quarantined
  assert.equal(classifyBoilerplateTitle('Airway Management in Trauma'), null);
  assert.equal(classifyBoilerplateTitle('004 - Volatile Anesthetics'), null);

  // 1-page section splash divider (<18 words)
  const splashSample = {
    pageNumber: 44,
    text: 'SECTION I\nVENTILATION AND AIRWAY',
    wordCount: 5,
  };
  assert.equal(isSectionSplashPageSample(splashSample), true);
  assert.equal(classifyPageLayout(splashSample, 400), 'divider_or_wrapper');

  // Mid-book per-chapter reference page (page 120 of 800 — NOT in back 22%)
  const midBookRefText = [
    'Suggested Readings',
    '1. Miller RD, Eriksson LI. Neuromuscular blockade monitoring. Anesthesiology 2019; 131:412-425.',
    '2. Brull SJ, Kopman AF. Current status of neuromuscular reversal. Anesth Analg 2020; 130:115-128.',
    '3. Naguib M, Lien CA. Pharmacology of muscle relaxants and their antagonists. Br J Anaesth 2018; 120:671-684.',
    '4. Thilen SR, Weigel WA. Practice guidelines for neuromuscular blockade. Anesthesiology 2023; 138:13-41.',
  ].join('\n');

  assert.equal(detectReferenceOrIndexPage(midBookRefText), true);
  assert.equal(
    classifyPageLayout(
      {
        pageNumber: 120,
        text: midBookRefText,
        wordCount: 62,
      },
      800
    ),
    'back_matter_references'
  );
});

test('Fix 3: Wingdings/dotless checklists, colon-free monograph/procedure lead-ins, and dotted mini-TOC / garbled table demotion', () => {
  // Wingdings checkboxes & dotless numbered crisis steps with control chars
  const crisisText = [
    '\u000f1 Call for help and declare cardiac arrest',
    '\uF0FE Start high-quality chest compressions at 100-120/min',
    '\uF0FE Give 100% O2 and attach defibrillator pads',
    '10 Following ROSC titrate FiO2 to SpO2 94-98%',
  ].join('\n');

  const crisisTelemetry = computePageLayoutTelemetry([{ text: crisisText }]);
  assert.ok(
    crisisTelemetry.bulletLineRatio >= 0.9,
    `Expected Wingdings + dotless crisis steps bullet ratio >= 0.9, got ${crisisTelemetry.bulletLineRatio}`
  );

  // Colon-free monograph & procedure lead-ins
  const monographText = [
    'Uses Induction and maintenance of general anesthesia',
    'Effects Rapid onset within one arm-brain circulation time',
    'CVS Decreases SVR by 15-25% and blunts baroreceptor reflex',
    'Kinetics Context-sensitive half-time remains under 40 min',
    'Absorption Administered exclusively intravenously',
    'Toxicity Propofol infusion syndrome with metabolic acidosis',
  ].join('\n');
  const monoTelemetry = computePageLayoutTelemetry([{ text: monographText }]);
  assert.ok(monoTelemetry.colonFieldRatio >= 0.8, `Expected colon-free monograph ratio >= 0.8, got ${monoTelemetry.colonFieldRatio}`);
  assert.ok(monoTelemetry.monographFieldHits >= 5);

  const procText = [
    'PATIENT POPULATION CHARACTERISTICS',
    'Surgical time 2-4 hours depending on vessel anatomy',
    'EBL 200-500 mL typical blood loss',
    'Mortality 1-2% perioperative stroke risk',
    'ANESTHETIC CONSIDERATIONS',
    'PREOPERATIVE Optimize blood pressure and review carotid duplex',
    'INTRAOPERATIVE Maintain MAP within 20% of baseline',
    'POSTOPERATIVE Perform immediate neurologic exam on emergence',
  ].join('\n');
  const procTelemetry = computePageLayoutTelemetry([{ text: procText }]);
  assert.ok(procTelemetry.colonFieldRatio >= 0.7, `Expected colon-free procedure ratio >= 0.7, got ${procTelemetry.colonFieldRatio}`);
  assert.ok(procTelemetry.procedureTemplateHits >= 4);

  // Dotted-leader chapter mini-TOC demotion
  const miniTocBlock = [
    'Preoperative Assessment ..................... 242',
    'Hemodynamic Monitoring ...................... 248',
    'Intraoperative Management ................... 255',
    'Postoperative Care .......................... 264',
  ].join('\n');
  assert.equal(isDottedMiniTocText(miniTocBlock), true);
  assert.ok(scoreClinicalParagraph(miniTocBlock, 22, 'disease_textbook').score <= 5);

  // Rotated / garbled landscape table demotion (while keeping valid clinical prose with pKa/mmHg/SpO2!)
  const garbledTable = [
    'a', 'b', 'mL', 'mg', 'kg', 'p', 'q', 'r', 's',
    'agentDoseMinMax', 'bolusInfusionRate', 'halfLifeClearance', 'onsetDurationPeak',
    'cm', 'mm', 'hr', 'IV', 'IM',
  ].join('\n');
  assert.equal(isRotatedOrGarbledTableText(garbledTable), true);
  assert.ok(scoreClinicalParagraph(garbledTable, 22, 'drug_monograph').score <= 5);
  assert.deepEqual(
    extractClinicalFactsFromText({
      bookId: 'b1',
      bookTitle: 'Book',
      pageNumber: 50,
      text: garbledTable,
    }),
    []
  );

  // Valid clinical sentence with standard medical camelCase (pKa, mmHg, SpO2, EtCO2) must NOT be flagged as garbled
  const validProse =
    'Lidocaine has a pKa of 7.9 and maintains SpO2 > 95% and EtCO2 35-40 mmHg with target MAP >= 65 mmHg during induction.';
  assert.equal(isRotatedOrGarbledTableText(validProse), false);
});

test('Fix 4: coarse chapter outline detection and in-chapter printed mini-TOC subtopic drill-down', () => {
  const coarseBook = makeBook({
    id: 'coarse_pharm',
    title: 'Essentials of Pharmacology',
    totalPages: 891,
    topics: [
      makeTopic({ id: 'ch1', bookId: 'coarse_pharm', title: 'Chapter 1: Pharmacokinetics', startPage: 15, endPage: 50 }),
      makeTopic({ id: 'ch2', bookId: 'coarse_pharm', title: 'Chapter 2: Intravenous Anesthetics', startPage: 51, endPage: 105 }),
      makeTopic({ id: 'ch3', bookId: 'coarse_pharm', title: 'Chapter 3: Opioids', startPage: 106, endPage: 165 }),
    ],
  });
  const compactBook = makeBook({
    id: 'compact_crisis',
    title: 'Anaesthetic crisis manual',
    totalPages: 63,
    topics: [
      makeTopic({ id: 'cr1', bookId: 'compact_crisis', title: 'Anaphylaxis', startPage: 5, endPage: 7 }),
      makeTopic({ id: 'cr2', bookId: 'compact_crisis', title: 'Malignant Hyperthermia', startPage: 8, endPage: 10 }),
    ],
  });

  assert.equal(isCoarseChapterOutline(coarseBook, coarseBook.topics[1]), true);
  assert.equal(isCoarseChapterOutline(compactBook, compactBook.topics[0]), false);

  // In-chapter printed mini-TOC on opener page (printed pages 40..72 mapped onto PDF pages 51..83)
  const openerPage: PositionedPageInput = {
    pageNumber: 51,
    pageWidth: 600,
    pageHeight: 800,
    spans: [
      { str: 'Chapter 2: Intravenous Anesthetics', x: 40, y: 740, width: 260, height: 16, fontSize: 16, fontName: 'Bold' },
      { str: 'Propofol Pharmacology .................. 40', x: 40, y: 700, width: 280, height: 10, fontSize: 10 },
      { str: 'Etomidate and Adrenal Suppression ...... 52', x: 40, y: 684, width: 280, height: 10, fontSize: 10 },
      { str: 'Ketamine NMDA Antagonism ............... 64', x: 40, y: 668, width: 280, height: 10, fontSize: 10 },
      { str: 'Dexmedetomidine Alpha-2 Agonism ........ 76', x: 40, y: 652, width: 280, height: 10, fontSize: 10 },
    ],
  };

  const subs = extractSubSectionsFromPages(
    { id: 'ch2', title: 'Chapter 2: Intravenous Anesthetics', startPage: 51, endPage: 105 },
    [openerPage]
  );
  assert.equal(subs.length, 4);
  assert.equal(subs[0].title, 'Propofol Pharmacology');
  assert.equal(subs[0].startPage, 51);
  assert.equal(subs[0].endPage, 62);
  assert.equal(subs[1].title, 'Etomidate and Adrenal Suppression');
  assert.equal(subs[1].startPage, 63);
  assert.equal(subs[3].title, 'Dexmedetomidine Alpha-2 Agonism');
  assert.equal(subs[3].startPage, 87);
  assert.equal(subs[3].endPage, 105);
});

test('Fix 5: parsePrintedTocEntries joins wrapped continuation lines and rejects out-of-range tail entries', () => {
  const frontPages = [
    {
      pageNumber: 5,
      text: [
        'Table of Contents',
        '1. Physiology of the Cell',
        'Membrane ......................... 1',
        '2. Pharmacology of Neuromuscular',
        'Agents ........................... 42',
        '3. Volatile Anesthetics .......... 95',
        '4. Local Anesthetics ............. 140',
        '5. Phantom Tail Entry ............ 195',
      ].join('\n'),
    },
  ];
  const bodySamples = [
    { pageNumber: 11, text: 'Physiology of the Cell Membrane\nResting membrane potential is maintained...' },
    { pageNumber: 52, text: 'Pharmacology of Neuromuscular Agents\nDepolarizing and nondepolarizing...' },
    { pageNumber: 105, text: 'Volatile Anesthetics\nMAC values vary with age...' },
  ];

  const { entries, detectedOffset } = parsePrintedTocEntries(frontPages, bodySamples, 200);
  assert.equal(detectedOffset, 10);
  // Wrapped titles must be joined intact (never truncated to "Membrane" or "Agents")
  assert.equal(entries[0].title, '1. Physiology of the Cell Membrane');
  assert.equal(entries[0].startPage, 11);
  assert.equal(entries[1].title, '2. Pharmacology of Neuromuscular Agents');
  assert.equal(entries[1].startPage, 52);
  // Phantom Tail Entry (195 + 10 = 205 > 200) must be rejected instead of clamped to page 200
  assert.equal(entries.length, 4);
  assert.ok(!entries.some((e) => e.title.includes('Phantom Tail')));
});

test('Fix 6: resolveTrailingFailedPages records Clean v2 empty marker for final 1-2 EOF pages while preserving genuine mid-book skips', () => {
  const { trailingPlaceholders, remainingSkippedPages, remainingSkippedReasons } =
    resolveTrailingFailedPages({
      bookId: 'essentials_891',
      totalPages: 891,
      failedPages: [
        { pageNumber: 412, reason: 'Page 412 timed out' },
        { pageNumber: 890, reason: 'EOF stream truncated' },
        { pageNumber: 891, reason: 'Blank EOF back cover' },
      ],
      nowMs: 1_700_000_000_000,
    });

  assert.deepEqual(remainingSkippedPages, [412]);
  assert.equal(remainingSkippedReasons[412], 'Page 412 timed out');
  assert.equal(trailingPlaceholders.length, 2);
  assert.equal(trailingPlaceholders[0].pageNumber, 890);
  assert.equal(trailingPlaceholders[0].text, '');
  assert.equal(trailingPlaceholders[0].indexVersion, CURRENT_INDEX_VERSION);
  assert.equal(trailingPlaceholders[1].pageNumber, 891);
  assert.equal(trailingPlaceholders[1].text, '');
  assert.equal(trailingPlaceholders[1].indexVersion, CURRENT_INDEX_VERSION);
});

test('Telemetry Fix 1: multi-line wrapped journal/book citations are detected and excluded from bulletLineRatio', () => {
  const wrappedReferencePage = [
    'References',
    '1. Apfelbaum JL, Hagberg CA, Connis RT, et al. Practice guidelines for management',
    'of the difficult airway: an updated report by the American Society of Anesthesiologists.',
    'Anesthesiology. 2022;136:31-81.',
    '2. Miller RD, Cohen NH, Eriksson LI, Fleisher LA, Wiener-Kronish JP.',
    'Miller’s Anesthesia, 9th ed.',
    'Philadelphia: Elsevier; 2020.',
    '3. Butterworth JF, Mackey DC, Wasnick JD. Morgan & Mikhail’s Clinical Anesthesiology,',
    '7th ed. New York: McGraw-Hill; 2022.',
    '4. Myles PS, Bellomo R, Corcoran T, et al. Restrictive versus liberal fluid therapy',
    'for major abdominal surgery.',
    'N Engl J Med. 2018;378:2263-2274.',
    '5. Sessler DI. Perioperative thermoregulation and heat balance.',
    'Lancet. 2016;387:2655-2664.',
    '6. Kristensen SD, Knuuti J, Saraste A, et al. ESC/ESA Guidelines on non-cardiac surgery.',
    'Eur Heart J. 2014;35:2383-2431.',
  ].join('\n');

  const normalProsePage = [
    'Perioperative Management of Airway Obstruction',
    'Preoxygenation increases functional residual capacity oxygen reserve prior to induction.',
    'Titration of volatile agents depends on alveolar ventilation and blood-gas partition coefficients.',
    'Capnography confirms endotracheal tube placement and tracks metabolic carbon dioxide production.',
    'Hemodynamic stability requires balanced preload, afterload, and myocardial contractility.',
  ].join('\n');

  assert.equal(detectReferenceOrIndexPage(wrappedReferencePage), true);
  assert.equal(detectReferenceOrIndexPage(normalProsePage), false);

  // Layout telemetry must exclude reference pages from bulletLineRatio
  const telemetry = computePageLayoutTelemetry([
    { text: wrappedReferencePage },
    { text: normalProsePage },
  ]);
  assert.equal(telemetry.referencePageRatio, 0.5);
  assert.equal(telemetry.bulletLineRatio, 0);

  // Structural fingerprint sample summary must also zero out bulletLineRatio on reference pages
  const book = makeBook({
    id: 'ref_telemetry_book',
    title: 'Clinical Reference Textbook',
    totalPages: 400,
    topics: [
      makeTopic({ id: 't1', bookId: 'ref_telemetry_book', title: 'Airway Management', startPage: 10, endPage: 40 }),
    ],
  });
  const scanSummary: BookPageIndexScanSummary = {
    indexedPages: 2,
    v2Pages: 2,
    legacyPages: 0,
    missingOrFailedPagesCount: 0,
    missingPageSamples: [],
    lowTextPagesCount: 0,
    referencePagesCount: 1,
    medianWordsPerPage: 120,
    sampledTargetPages: [12, 39],
  };
  const fp = buildBookStructuralFingerprint(book, scanSummary, [
    {
      id: 'ref_telemetry_book:12',
      bookId: 'ref_telemetry_book',
      pageNumber: 12,
      text: normalProsePage,
      updatedAt: 1_710_000_000_000,
      indexVersion: CURRENT_INDEX_VERSION,
    },
    {
      id: 'ref_telemetry_book:39',
      bookId: 'ref_telemetry_book',
      pageNumber: 39,
      text: wrappedReferencePage,
      updatedAt: 1_710_000_000_000,
      indexVersion: CURRENT_INDEX_VERSION,
    },
  ]);
  const refSample = fp.pageSamples.find((p) => p.pageNumber === 39);
  assert.ok(refSample);
  assert.equal(refSample.isReferencePage, true);
  assert.equal(refSample.bulletLineRatio, 0);
});

test('Telemetry Fix 2: hybrid clinical procedure page with short Suggested Readings tail stays active while tail is excluded from fact extraction', () => {
  const hybridProcedurePage = [
    'LAPAROSCOPIC CHOLECYSTECTOMY',
    'PATIENT POPULATION CHARACTERISTICS',
    'Adults with symptomatic cholelithiasis or acute cholecystitis; higher incidence in obesity.',
    'Surgical time: 45–90 min',
    'EBL: < 50 mL',
    'Mortality: < 0.2%',
    'Morbidity: Bile duct injury, hypercarbia, pneumothorax, postoperative nausea and vomiting.',
    'ANESTHETIC CONSIDERATIONS',
    'PREOPERATIVE',
    'Evaluate airway, hepatic enzymes, and volume status prior to induction.',
    'Propofol 1.5–2.5 mg/kg IV is administered for induction of general anesthesia with rapid airway control.',
    'Maintain neuromuscular blockade during pneumoperitoneum to optimize surgical exposure.',
    'Suggested Readings',
    '1. Jaffe RA, Schmiesing CA, Golianu B. Anesthesiologist’s Manual of Surgical Procedures.',
    'Philadelphia: Lippincott Williams & Wilkins; 2020.',
    '2. Atkinson TM, Giraud GD, Togioka BM, et al. Cardiovascular and ventilatory consequences',
    'of laparoscopic surgery. Circulation. 2017;135:700-710.',
  ].join('\n');

  // Must NOT suppress the whole clinical page as a reference page
  assert.equal(detectReferenceOrIndexPage(hybridProcedurePage), false);

  // Tail stripping keeps body content and strips Suggested Readings citations
  const stripped = stripTrailingReferencesTail(hybridProcedurePage);
  assert.ok(stripped.includes('Propofol 1.5–2.5 mg/kg IV'));
  assert.ok(!stripped.includes('Jaffe RA'));
  assert.ok(!stripped.includes('Circulation. 2017'));

  // Clinical fact extraction captures the body dosing fact and ignores the Suggested Readings tail
  const facts = extractClinicalFactsFromText({
    bookId: 'proc_manual',
    bookTitle: 'Surgical Procedures Manual',
    pageNumber: 120,
    text: hybridProcedurePage,
  });
  assert.ok(
    facts.some((f) => f.kind === 'dosing' && /propofol/i.test(f.sentence)),
    'Expected Propofol dosing fact from clinical body'
  );
  assert.ok(
    !facts.some((f) => /jaffe|lippincott|circulation\. 2017/i.test(f.sentence)),
    'Suggested Readings citations must never leak into clinical facts'
  );
});

test('Telemetry Fix 3: comma-free space-separated subject index pages are detected without flagging clinical dosing text', () => {
  const commaFreeIndexPage = [
    'heart block 196',
    'headache 25',
    'migraine 72, 106–107',
    'propofol 12–15, 88t',
    'laryngospasm 204',
    'bronchospasm 44–46',
    'anaphylaxis 301',
    'malignant hyperthermia 142–145',
    'succinylcholine 89, 210f',
    'ketamine 64',
  ].join('\n');

  const clinicalDosingPage = [
    'Induction Agents and Hemodynamic Targets',
    'Propofol 2 mg/kg IV achieves rapid loss of consciousness in healthy adults.',
    'Age 65 patients require a 30 to 50 percent reduction in hypnotic bolus dose.',
    'ASA 3 patients benefit from slow titration with continuous arterial blood pressure monitoring.',
    'FiO2 100 percent is delivered during preoxygenation until end-tidal oxygen exceeds 85 percent.',
    'Mean arterial pressure should remain above 65 mmHg throughout maintenance.',
    'Target tidal volume of 6 to 8 mL/kg predicted body weight reduces pulmonary complications.',
  ].join('\n');

  assert.equal(detectReferenceOrIndexPage(commaFreeIndexPage), true);
  assert.equal(detectReferenceOrIndexPage(clinicalDosingPage), false);
});

test('Workflow Fix: bulk reoptimizeLibraryBooks runs two-tier re-optimization and preserves 100% of study progress', async () => {
  const now = 1_710_000_000_000;

  // Book 1: drug_monograph with Tier-2 outline available (trapped single-letter "G" + "Index of drugs/classes")
  const drugBook = makeBook({
    id: 'lib_drug',
    title: 'Drugs in Anaesthesia and Intensive Care',
    totalPages: 420,
    structuralProfile: {
      archetype: 'drug_monograph',
      source: 'auto',
      confidence: 'high',
      signals: ['Detected A-Z drug monographs'],
      detectedAt: now - 10_000,
    },
    topics: [
      makeTopic({
        id: 'old_g_bucket',
        bookId: 'lib_drug',
        title: 'G',
        startPage: 120,
        endPage: 128,
      }),
      makeTopic({
        id: 'old_gaba',
        bookId: 'lib_drug',
        title: 'Gabapentin',
        startPage: 120,
        endPage: 123,
        status: 'completed',
        confidence: 'solid',
        readCount: 3,
        lastReadAt: now - 5_000,
        nextDueAt: now + 86_400_000,
        rotationTags: ['Pain'],
      }),
      makeTopic({
        id: 'old_idx',
        bookId: 'lib_drug',
        title: 'Index of drugs/classes',
        startPage: 410,
        endPage: 420,
      }),
    ],
  });

  const drugOutline: RawOutlineNode[] = [
    {
      title: 'G',
      pageNumber: 120,
      children: [
        { title: 'Gabapentin', pageNumber: 120, children: [] },
        { title: 'Glycopyrrolate', pageNumber: 124, children: [] },
      ],
    },
    { title: 'Index of drugs/classes', pageNumber: 410, children: [] },
  ];

  // Book 2: case_qa with Tier-2 outline available (flat sibling case header + question)
  const caseBook = makeBook({
    id: 'lib_case',
    title: 'Problem-Based Case Management',
    totalPages: 300,
    structuralProfile: {
      archetype: 'case_qa',
      source: 'auto',
      confidence: 'high',
      signals: ['Detected case Q&A structure'],
      detectedAt: now - 10_000,
    },
    topics: [
      makeTopic({
        id: 'old_q1',
        bookId: 'lib_case',
        title: 'A.1. What is the mechanism of bronchospasm?',
        startPage: 22,
        endPage: 24,
        status: 'completed',
        confidence: 'shaky',
        readCount: 1,
        lastReadAt: now - 3_000,
      }),
    ],
  });

  const caseOutline: RawOutlineNode[] = [
    {
      title: 'SECTION 1 The Respiratory System',
      pageNumber: 20,
      children: [
        { title: '1 Asthma and COPD', pageNumber: 20, children: [] },
        { title: 'A.1. What is the mechanism of bronchospasm?', pageNumber: 22, children: [] },
        { title: 'A.2. How do you manage intraoperative wheezing?', pageNumber: 25, children: [] },
      ],
    },
  ];

  // Book 3: unlinked Tier-1 metadata-only book with UTF-16LE mojibake + newly quarantined boilerplate
  const unlinkedBook = makeBook({
    id: 'lib_unlinked',
    title: 'Unlinked Reference Textbook',
    totalPages: 500,
    structuralProfile: {
      archetype: 'encyclopedic_reference',
      source: 'auto',
      confidence: 'medium',
      signals: ['Standard reference'],
      detectedAt: now - 10_000,
    },
    topics: [
      makeTopic({ id: 'u1', bookId: 'lib_unlinked', title: '004 - Preface', startPage: 4, endPage: 5 }),
      makeTopic({ id: 'u2', bookId: 'lib_unlinked', title: '005 - Contributors', startPage: 6, endPage: 8 }),
      makeTopic({ id: 'u3', bookId: 'lib_unlinked', title: 'Contributing Authors', startPage: 9, endPage: 10 }),
      makeTopic({ id: 'u4', bookId: 'lib_unlinked', title: 'Founding Editor', startPage: 11, endPage: 11 }),
      makeTopic({ id: 'u5', bookId: 'lib_unlinked', title: 'Acknowledgements', startPage: 12, endPage: 12 }),
      makeTopic({
        id: 'u6',
        bookId: 'lib_unlinked',
        title: 'High-Flow Nasal Cannula \u0000\u2800\u4800\u4600\u4e00\u4300)',
        startPage: 40,
        endPage: 52,
        status: 'completed',
        confidence: 'solid',
        readCount: 2,
        lastReadAt: now - 2_000,
      }),
      makeTopic({ id: 'u7', bookId: 'lib_unlinked', title: 'Resources', startPage: 495, endPage: 500 }),
    ],
  });

  const progressTicks: Array<{ done: number; total: number }> = [];

  const summary = await reoptimizeLibraryBooks(
    [drugBook, caseBook, unlinkedBook],
    async (book, targetArchetype) => {
      if (book.id === 'lib_drug' || book.id === 'lib_case') {
        const outline = book.id === 'lib_drug' ? drugOutline : caseOutline;
        const rebuilt = buildTopicsFromOutline(book.id, outline, book.totalPages, new Map(), {
          archetype: targetArchetype,
        });
        const mergedTopics = preserveTopicStudyProgress(book.topics, rebuilt.topics);
        const active = mergedTopics.filter((t) => !t.excluded);
        const quarantinedCount = mergedTopics.filter(
          (t) => t.excluded && t.quarantineReason !== 'user_excluded'
        ).length;
        return {
          book: {
            ...book,
            coreStartPage: rebuilt.coreStartPage,
            coreEndPage: rebuilt.coreEndPage,
            topics: mergedTopics,
          },
          tier: 'pdf_outline',
          activeTopicsCount: active.length,
          quarantinedCount,
          mergedCount: 0,
        };
      }
      const inMem = reoptimizeBookTopicsInMemory(book, targetArchetype, {
        source: book.structuralProfile?.source ?? 'auto',
        nowMs: now,
      });
      return {
        book: inMem.book,
        tier: 'in_memory',
        activeTopicsCount: inMem.activeTopicsCount,
        quarantinedCount: inMem.quarantinedCount,
        mergedCount: inMem.mergedCount,
      };
    },
    (done, total) => progressTicks.push({ done, total })
  );

  assert.equal(summary.totalBooks, 3);
  assert.equal(summary.fullOutlineCount, 2);
  assert.equal(summary.inMemoryCount, 1);
  assert.ok(summary.totalQuarantinedBoilerplate >= 7);
  assert.ok(
    summary.summaryText.startsWith('Re-optimized 3 books · 2 full outline + 1 metadata-only · '),
    `Unexpected summaryText: ${summary.summaryText}`
  );
  assert.equal(progressTicks[progressTicks.length - 1]?.done, 3);

  // Verify drug_monograph expanded single-letter G and preserved Gabapentin study progress
  const nextDrug = summary.updatedBooks[0];
  const gaba = nextDrug.topics.find((t) => t.title === 'Gabapentin');
  const glyco = nextDrug.topics.find((t) => t.title === 'Glycopyrrolate');
  const drugIdx = nextDrug.topics.find((t) => t.title === 'Index of drugs/classes');
  assert.ok(gaba && !gaba.excluded);
  assert.equal(gaba.status, 'completed');
  assert.equal(gaba.confidence, 'solid');
  assert.equal(gaba.readCount, 3);
  assert.equal(gaba.lastReadAt, now - 5_000);
  assert.equal(gaba.nextDueAt, now + 86_400_000);
  assert.deepEqual(gaba.rotationTags, ['Pain']);
  assert.ok(glyco && !glyco.excluded);
  assert.equal(drugIdx?.excluded, true);

  // Verify case_qa attached sibling case header and preserved question progress
  const nextCase = summary.updatedBooks[1];
  const q1 = nextCase.topics.find((t) => t.title.startsWith('A.1.'));
  assert.ok(q1);
  assert.equal(q1.chapterTitle, '1 Asthma and COPD');
  assert.deepEqual(q1.contextBreadcrumb, ['SECTION 1 The Respiratory System', '1 Asthma and COPD']);
  assert.equal(q1.status, 'completed');
  assert.equal(q1.confidence, 'shaky');
  assert.equal(q1.readCount, 1);

  // Verify Tier-1 unlinked book decoded mojibake, quarantined boilerplate, and preserved progress
  const nextUnlinked = summary.updatedBooks[2];
  const hfnc = nextUnlinked.topics.find((t) => t.id === 'u6');
  assert.ok(hfnc);
  assert.equal(hfnc.title, 'High-Flow Nasal Cannula (HFNC)');
  assert.equal(hfnc.status, 'completed');
  assert.equal(hfnc.readCount, 2);
  assert.equal(
    nextUnlinked.topics.filter((t) => t.excluded && t.quarantineReason !== 'user_excluded').length,
    6
  );
});


