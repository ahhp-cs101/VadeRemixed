import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  damerauLevenshteinBounded,
  detectCrossBookDiscrepancies,
  expandClinicalQueryTokens,
  extractClinicalFactsFromText,
  findFuzzyTokenMatches,
  normalizeClinicalToken,
  resolveConceptsForQuery,
  tokenizeForInvertedIndex,
} from './clinicalOntology';
import {
  buildAutocompleteSuggestions,
  InMemoryInvertedCorpus,
} from './invertedSearchEngine';
import {
  buildClozeCard,
  buildStructuredQaCard,
  detectSimilarExistingCards,
  extractClozeCandidates,
  isClozeCardText,
  parseClozeSegments,
  selectDefaultClozeIds,
  stripClozeSyntax,
} from './smartClozeEngine';
import {
  computeAdaptiveStudyInsights,
  findCompanionChapters,
} from './adaptiveStudyEngine';
import type { StudyCard, TextbookMeta } from '../types/vade';

describe('Clinical Ontology & Deterministic Fact Extraction (v4.0)', () => {
  it('canonicalizes UK/US medical orthography and drug synonyms cleanly', () => {
    assert.equal(normalizeClinicalToken('Adrenaline'), 'epinephrine');
    assert.equal(normalizeClinicalToken('Epinephrine'), 'epinephrine');
    assert.equal(normalizeClinicalToken('Suxamethonium'), 'succinylcholine');
    assert.equal(normalizeClinicalToken('Lignocaine'), 'lidocaine');
    assert.equal(normalizeClinicalToken('Hyperkalaemia'), 'hyperkalemia');
    assert.equal(normalizeClinicalToken('Anaesthesia'), 'anesthesia');
    assert.equal(normalizeClinicalToken('Oedema'), 'edema');

    const tokens = tokenizeForInvertedIndex(
      'Give lignocaine or adrenaline for hyperkalaemia during suxamethonium RSI'
    );
    assert.ok(tokens.includes('lidocaine'));
    assert.ok(tokens.includes('epinephrine'));
    assert.ok(tokens.includes('hyperkalemia'));
    assert.ok(tokens.includes('succinylcholine'));
  });

  it('resolves clinical concepts and expands acronyms without cloud AI', () => {
    const concepts = resolveConceptsForQuery('LAST lipid rescue');
    assert.ok(concepts.some((c) => c.id === 'last'));

    const expanded = expandClinicalQueryTokens('MH dantrolene');
    assert.ok(expanded.expandedTokens.includes('dantrolene'));
    assert.ok(expanded.expandedTokens.includes('hyperthermia'));
    assert.ok(expanded.expandedTokens.includes('ryanodine'));
  });

  it('corrects common drug typos via bounded Damerau-Levenshtein', () => {
    assert.equal(damerauLevenshteinBounded('suggamadex', 'sugammadex', 2), 2);
    assert.equal(damerauLevenshteinBounded('bupivicaine', 'bupivacaine', 2), 1);
    assert.equal(damerauLevenshteinBounded('propofol', 'rocuronium', 2), 3);

    const vocabDf: Record<string, number> = {
      sugammadex: 42,
      succinylcholine: 110,
      bupivacaine: 88,
      ropivacaine: 51,
      dantrolene: 36,
    };
    const match1 = findFuzzyTokenMatches('suggamadex', vocabDf, 2);
    assert.equal(match1[0]?.token, 'sugammadex');

    const match2 = findFuzzyTokenMatches('bupivicaine', vocabDf, 2);
    assert.equal(match2[0]?.token, 'bupivacaine');
  });

  it('extracts verbatim dosing, threshold, contraindication, protocol, and mechanism facts', () => {
    const samplePage = [
      'Malignant Hyperthermia Crisis Management',
      'Dantrolene sodium acts by blocking ryanodine receptor (RYR1) calcium release in skeletal muscle.',
      'Administer an initial bolus of dantrolene 2.5 mg/kg IV rapidly and repeat up to 10 mg/kg until signs subside.',
      'Succinylcholine and volatile anesthetics are absolutely contraindicated in malignant hyperthermia susceptible patients.',
      'Watch for an abrupt rise in ETCO2 > 55 mmHg during malignant hyperthermia crisis.',
      'First-line treatment of malignant hyperthermia includes immediately discontinuing triggering volatile agents and hyperventilating.',
    ].join('\n');

    const facts = extractClinicalFactsFromText({
      text: samplePage,
      bookId: 'miller-1',
      bookTitle: "Miller's Anesthesia",
      pageNumber: 1142,
    });
    const kinds = new Set(facts.map((f) => f.kind));
    assert.ok(kinds.has('dosing'), 'should extract dosing fact');
    assert.ok(kinds.has('contraindication'), 'should extract contraindication fact');
    assert.ok(kinds.has('threshold'), 'should extract threshold fact');
    assert.ok(kinds.has('mechanism'), 'should extract mechanism fact');
    assert.ok(kinds.has('protocol'), 'should extract protocol fact');
    assert.ok(facts.some((f) => f.conceptIds.includes('malignant_hyperthermia')));
  });

  it('detects numerical discrepancies across different textbooks for the same concept', () => {
    const factsBookA = extractClinicalFactsFromText({
      text: 'For bupivacaine without epinephrine, the maximum safe dose is 2 mg/kg perineurally.',
      bookId: 'book-a',
      bookTitle: "Miller's Anesthesia",
      pageNumber: 210,
    });
    const factsBookB = extractClinicalFactsFromText({
      text: 'In regional anesthesia, bupivacaine maximum dose is 3 mg/kg perineurally when combined with epinephrine.',
      bookId: 'book-b',
      bookTitle: 'Stoelting Pharmacology',
      pageNumber: 485,
    });
    const discrepancies = detectCrossBookDiscrepancies(
      [...factsBookA, ...factsBookB],
      {
        'book-a': "Miller's Anesthesia",
        'book-b': 'Stoelting Pharmacology',
      },
      'bupivacaine'
    );
    assert.ok(discrepancies.length >= 1, 'should detect cross-book mg/kg discrepancy');
    assert.equal(discrepancies[0].unitFamily, 'mg/kg');
    assert.equal(discrepancies[0].contextAmbiguous, false);
    assert.ok(discrepancies[0].entries.some((e) => e.min === 2));
    assert.ok(discrepancies[0].entries.some((e) => e.min === 3));
  });
});

describe('Inverted BM25F Search Engine & 30,000-Page Performance Benchmark (v4.0)', () => {
  it('ranks heading + dense clinical hits above reference pages and supports typo fallback', () => {
    const corpus = new InMemoryInvertedCorpus();
    corpus.addPage(
      {
        id: 'miller::420',
        bookId: 'miller',
        pageNumber: 420,
        text: 'SUGAMMADEX REVERSAL\nSugammadex encapsulates rocuronium. Standard dose is 2 mg/kg for moderate block, 4 mg/kg for deep block, and 16 mg/kg for immediate rescue reversal.',
        updatedAt: Date.now(),
        isReferencePage: false,
      },
      "Miller's Anesthesia"
    );
    corpus.addPage(
      {
        id: 'miller::980',
        bookId: 'miller',
        pageNumber: 980,
        text: 'References\n1. Schaller SJ et al. Sugammadex reversal of rocuronium. Anesthesiology. 2010;113:1054. doi:10.1097/ALN.0b013e3181f4182a',
        updatedAt: Date.now(),
        isReferencePage: true,
      },
      "Miller's Anesthesia"
    );
    corpus.addPage(
      {
        id: 'stoelting::112',
        bookId: 'stoelting',
        pageNumber: 112,
        text: 'Neuromuscular Blockade Reversal\nUnlike neostigmine, sugammadex reverses rocuronium without muscarinic side effects.',
        updatedAt: Date.now(),
        isReferencePage: false,
      },
      'Stoelting Pharmacology'
    );

    const books = [
      { id: 'miller', title: "Miller's Anesthesia" },
      { id: 'stoelting', title: 'Stoelting Pharmacology' },
    ];

    const res = corpus.search('suggamadex rocuronium', books, { includeReferences: false });
    assert.ok(res.hits.length >= 1);
    assert.equal(res.hits[0].pageNumber, 420);
    assert.equal(res.hits[0].bookId, 'miller');
    assert.ok(res.fuzzyCorrections.some((c) => c.corrected === 'sugammadex'));
    assert.ok(!res.hits.some((h) => h.pageNumber === 980), 'reference page should be excluded');

    const withRefs = corpus.search('sugammadex', books, { includeReferences: true });
    assert.ok(withRefs.hits.some((h) => h.pageNumber === 980));
    assert.equal(withRefs.hits[0].pageNumber, 420, 'clinical content page must still outrank reference page');

    const suggestions = buildAutocompleteSuggestions('sugam', corpus.meta.vocabDf, 6);
    assert.ok(suggestions.some((s) => s.label.toLowerCase().includes('sugammadex')));
  });

  it('searches a 30,000-page simulated medical library in well under 25ms', () => {
    const corpus = new InMemoryInvertedCorpus();
    const books = [
      { id: 'miller', title: "Miller's Anesthesia" },
      { id: 'barash', title: 'Barash Clinical Anesthesia' },
      { id: 'stoelting', title: 'Stoelting Pharmacology' },
      { id: 'morgan', title: 'Morgan & Mikhail' },
      { id: 'marino', title: "Marino's ICU Book" },
    ];
    const fillerTopics = [
      'cardiac output preload afterload contractility stroke volume frank starling curve arterial pressure',
      'alveolar ventilation dead space shunt hypoxic pulmonary vasoconstriction compliance surfactant',
      'renal blood flow glomerular filtration rate loop diuretics potassium balance tubular reabsorption',
      'hepatic metabolism cytochrome p450 clearance extraction ratio first pass effect bilirubin',
      'cerebral perfusion pressure intracranial pressure autoregulation cerebrospinal fluid monro kellie',
      'neuraxial blockade epidural space intrathecal dermatome sympathetic block hypotension',
    ];

    const now = Date.now();
    // Seed 30,000 realistic textbook pages across 5 large textbooks
    for (let i = 0; i < 30000; i++) {
      const book = books[i % books.length];
      const pageNumber = Math.floor(i / books.length) + 1;
      let text = fillerTopics[i % fillerTopics.length] + ` chapter section ${pageNumber % 80}`;
      if (i === 14231) {
        text =
          'LOCAL ANESTHETIC SYSTEMIC TOXICITY (LAST)\nAdminister 20% lipid emulsion bolus 1.5 mL/kg IV over 1 minute followed by 0.25 mL/kg/min infusion. Avoid vasopressin, calcium channel blockers, and lidocaine. Reduce epinephrine bolus to < 1 mcg/kg.';
      } else if (i === 22105) {
        text =
          'Bupivacaine Cardiotoxicity & Lipid Rescue\nBupivacaine binds avidly to myocardial sodium channels. Treat LAST with 20% intralipid 1.5 mL/kg bolus immediately.';
      }
      corpus.addPage(
        {
          id: `${book.id}::${pageNumber}`,
          bookId: book.id,
          pageNumber,
          text,
          updatedAt: now,
          isReferencePage: false,
        },
        book.title
      );
    }

    // Warm query & measure 10-run average latency across 30,000 indexed pages
    corpus.search('lipid emulsion bupivacaine', books);
    const t0 = performance.now();
    let lastRes = corpus.search('LAST lipid emulsion bupivacaine', books);
    for (let r = 0; r < 9; r++) {
      lastRes = corpus.search('LAST lipid emulsion bupivacaine', books);
    }
    const avgMs = (performance.now() - t0) / 10;

    assert.equal(corpus.meta.totalDocs, 30000);
    assert.ok(lastRes.hits.length >= 2);
    assert.equal(lastRes.hits[0].pageNumber, Math.floor(14231 / books.length) + 1);
    assert.ok(
      avgMs < 25,
      `Expected <25ms average BM25 query latency on 30,000 pages, got ${avgMs.toFixed(2)}ms`
    );
  });
});

describe('Smart Cloze & Clinical Q&A Flashcard Engine (v4.0)', () => {
  it('detects doses, thresholds, and drugs and builds valid {{c1::...}} cloze cards', () => {
    const passage =
      'Administer dantrolene 2.5 mg/kg IV immediately when ETCO2 > 55 mmHg in malignant hyperthermia.';
    const candidates = extractClozeCandidates(passage);
    assert.ok(candidates.some((c) => c.category === 'dose' && c.text.includes('2.5 mg/kg')));
    assert.ok(candidates.some((c) => c.category === 'threshold' && c.text.includes('55 mmHg')));
    assert.ok(candidates.some((c) => c.category === 'drug' && c.text.toLowerCase() === 'dantrolene'));

    const selected = new Set(selectDefaultClozeIds(candidates, 2));
    const built = buildClozeCard(passage, candidates, selected);
    assert.ok(isClozeCardText(built.front));

    const segments = parseClozeSegments(built.front);
    assert.ok(segments.some((s) => s.kind === 'cloze'));
    assert.equal(stripClozeSyntax(built.front), passage);

    const qa = buildStructuredQaCard(passage, candidates, selected, 'Malignant Hyperthermia');
    assert.ok(qa.front.length > 12);
    assert.ok(qa.back.includes(passage));
  });

  it('detects near-duplicate existing flashcards using Jaccard/containment similarity', () => {
    const existing: StudyCard[] = [
      {
        id: 'card-1',
        bookId: 'miller',
        bookTitle: "Miller's Anesthesia",
        topicId: 'mh-1',
        topicTitle: 'Malignant Hyperthermia',
        pageNumber: 420,
        front: 'Administer {{c1::dantrolene}} {{c2::2.5 mg/kg}} IV immediately in malignant hyperthermia.',
        back: 'dantrolene · 2.5 mg/kg',
        createdAt: Date.now(),
        dueAt: Date.now(),
        stabilityDays: 2,
        difficulty: 5,
        reps: 1,
        lapses: 0,
      },
    ];
    const matches = detectSimilarExistingCards(
      'Administer dantrolene 2.5 mg/kg IV immediately in malignant hyperthermia crisis.',
      'dantrolene 2.5 mg/kg',
      existing
    );
    assert.equal(matches.length, 1);
    assert.equal(matches[0].card.id, 'card-1');
    assert.ok(matches[0].similarity >= 0.65);
  });
});

describe('Adaptive Weakness Radar & Cross-Book Companion Chapters (v4.0)', () => {
  it('flags fragile/leech concepts, computes exam pacing, and matches companion chapters', () => {
    const now = Date.now();
    const cards: StudyCard[] = [
      {
        id: 'c1',
        bookId: 'miller',
        bookTitle: "Miller's Anesthesia",
        topicId: 'miller-t1',
        topicTitle: 'Local Anesthetic Systemic Toxicity (LAST)',
        pageNumber: 900,
        front: 'What is the initial lipid emulsion bolus for LAST?',
        back: '1.5 mL/kg of 20% lipid emulsion IV over 1 min.',
        createdAt: now - 86400_000 * 10,
        dueAt: now - 3600_000,
        stabilityDays: 1.2,
        difficulty: 8.6,
        reps: 2,
        lapses: 4,
      },
      {
        id: 'c2',
        bookId: 'miller',
        bookTitle: "Miller's Anesthesia",
        topicId: 'miller-t1',
        topicTitle: 'Local Anesthetic Systemic Toxicity (LAST)',
        pageNumber: 902,
        front: 'What epinephrine dose cap is recommended in LAST?',
        back: '< 1 mcg/kg IV',
        createdAt: now - 86400_000 * 5,
        dueAt: now - 1800_000,
        stabilityDays: 1.8,
        difficulty: 7.9,
        reps: 2,
        lapses: 2,
      },
    ];

    const millerBook: TextbookMeta = {
      id: 'miller',
      title: "Miller's Anesthesia",
      fileName: 'miller.pdf',
      fileSizeBytes: 50_000_000,
      totalPages: 1200,
      addedAt: now - 86400_000 * 30,
      lastOpenedAt: now,
      lastViewedPage: 900,
      detectionMethod: 'outline',
      coreStartPage: 1,
      coreEndPage: 1200,
      unsavedAnnotationCount: 0,
      topics: [
        {
          id: 'miller-t1',
          bookId: 'miller',
          title: 'Local Anesthetics and Systemic Toxicity',
          startPage: 890,
          endPage: 920,
          pageCount: 31,
          depth: 0,
          excluded: false,
          readCount: 0,
          status: 'unread',
        },
      ],
    };

    const stoeltingBook: TextbookMeta = {
      id: 'stoelting',
      title: 'Stoelting Pharmacology',
      fileName: 'stoelting.pdf',
      fileSizeBytes: 30_000_000,
      totalPages: 800,
      addedAt: now - 86400_000 * 20,
      lastOpenedAt: now - 86400_000,
      lastViewedPage: 10,
      detectionMethod: 'outline',
      coreStartPage: 1,
      coreEndPage: 800,
      unsavedAnnotationCount: 0,
      topics: [
        {
          id: 'st-t1',
          bookId: 'stoelting',
          title: 'Bupivacaine and Local Anesthetic Toxicity Management',
          startPage: 210,
          endPage: 242,
          pageCount: 33,
          depth: 0,
          excluded: false,
          readCount: 0,
          status: 'unread',
        },
        {
          id: 'st-t2',
          bookId: 'stoelting',
          title: 'Renal Physiology and Diuretics',
          startPage: 510,
          endPage: 540,
          pageCount: 31,
          depth: 0,
          excluded: false,
          readCount: 0,
          status: 'unread',
        },
      ],
    };

    const books: TextbookMeta[] = [millerBook, stoeltingBook];
    const examDateIso = new Date(now + 86400_000 * 30).toISOString().slice(0, 10);

    const insights = computeAdaptiveStudyInsights({
      cards,
      books,
      logs: [],
      rotationFocus: {
        activeTag: null,
        examName: 'Primary FRCA',
        examDateIso,
      },
      now,
    });

    assert.ok(insights.fragileConcepts.length >= 1);
    assert.equal(insights.fragileConcepts[0].label, 'Local Anesthetic Systemic Toxicity (LAST)');
    assert.equal(insights.fragileConcepts[0].severity, 'leech');
    assert.ok(insights.examPacing);
    assert.equal(insights.examPacing?.examName, 'Primary FRCA');
    assert.ok((insights.examPacing?.daysRemaining ?? 0) >= 28);

    const companions = findCompanionChapters({
      activeBook: millerBook,
      activeTopic: millerBook.topics[0],
      allBooks: books,
    });
    assert.equal(companions.length, 1);
    assert.equal(companions[0].bookId, 'stoelting');
    assert.equal(companions[0].startPage, 210);
  });
});
