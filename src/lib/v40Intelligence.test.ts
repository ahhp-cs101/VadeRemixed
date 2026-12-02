import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  boundedEditDistance,
  findFuzzyVocabMatches,
  normalizeSearchToken,
  tokenizeForSearchIndex,
} from './textTokenizer';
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
import type { StudyCard } from '../types/vade';

describe('Lightweight Medical Tokenizer & Fuzzy Matching', () => {
  it('canonicalizes UK/US medical orthography and common drug synonyms cleanly', () => {
    assert.equal(normalizeSearchToken('Adrenaline'), 'epinephrine');
    assert.equal(normalizeSearchToken('Epinephrine'), 'epinephrine');
    assert.equal(normalizeSearchToken('Suxamethonium'), 'succinylcholine');
    assert.equal(normalizeSearchToken('Lignocaine'), 'lidocaine');
    assert.equal(normalizeSearchToken('Hyperkalaemia'), 'hyperkalemia');
    assert.equal(normalizeSearchToken('Anaesthesia'), 'anesthesia');
    assert.equal(normalizeSearchToken('Oedema'), 'edema');

    const tokens = tokenizeForSearchIndex(
      'Give lignocaine or adrenaline for hyperkalaemia during suxamethonium RSI'
    );
    assert.ok(tokens.includes('lidocaine'));
    assert.ok(tokens.includes('epinephrine'));
    assert.ok(tokens.includes('hyperkalemia'));
    assert.ok(tokens.includes('succinylcholine'));
  });

  it('corrects common drug typos via bounded Damerau-Levenshtein', () => {
    assert.equal(boundedEditDistance('suggamadex', 'sugammadex', 2), 2);
    assert.equal(boundedEditDistance('bupivicaine', 'bupivacaine', 2), 1);
    assert.equal(boundedEditDistance('propofol', 'rocuronium', 2), 3);

    const vocabDf: Record<string, number> = {
      sugammadex: 42,
      succinylcholine: 110,
      bupivacaine: 88,
      ropivacaine: 51,
      dantrolene: 36,
    };
    const match1 = findFuzzyVocabMatches('suggamadex', vocabDf, 2);
    assert.equal(match1[0], 'sugammadex');

    const match2 = findFuzzyVocabMatches('bupivicaine', vocabDf, 2);
    assert.equal(match2[0], 'bupivacaine');
  });
});

describe('Inverted BM25F Search Engine & 30,000-Page Performance Benchmark', () => {
  it('ranks heading + dense clinical hits above reference pages and supports typo fallback', () => {
    const corpus = new InMemoryInvertedCorpus();
    corpus.addPage({
      id: 'miller::420',
      bookId: 'miller',
      pageNumber: 420,
      text: 'SUGAMMADEX REVERSAL\nSugammadex encapsulates rocuronium. Standard dose is 2 mg/kg for moderate block, 4 mg/kg for deep block, and 16 mg/kg for immediate rescue reversal.',
      updatedAt: Date.now(),
      isReferencePage: false,
    });
    corpus.addPage({
      id: 'miller::980',
      bookId: 'miller',
      pageNumber: 980,
      text: 'References\n1. Schaller SJ et al. Sugammadex reversal of rocuronium. Anesthesiology. 2010;113:1054. doi:10.1097/ALN.0b013e3181f4182a',
      updatedAt: Date.now(),
      isReferencePage: true,
    });
    corpus.addPage({
      id: 'stoelting::112',
      bookId: 'stoelting',
      pageNumber: 112,
      text: 'Neuromuscular Blockade Reversal\nUnlike neostigmine, sugammadex reverses rocuronium without muscarinic side effects.',
      updatedAt: Date.now(),
      isReferencePage: false,
    });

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
      corpus.addPage({
        id: `${book.id}::${pageNumber}`,
        bookId: book.id,
        pageNumber,
        text,
        updatedAt: now,
        isReferencePage: false,
      });
    }

    corpus.search('lipid emulsion bupivacaine', books);
    const t0 = performance.now();
    let lastRes = corpus.search('LAST lipid emulsion bupivacaine', books);
    for (let r = 0; r < 9; r++) {
      lastRes = corpus.search('LAST lipid emulsion bupivacaine', books);
    }
    const avgMs = (performance.now() - t0) / 10;

    assert.equal(corpus.meta.totalDocs, 30000);
    assert.ok(lastRes.hits.length >= 2);
    const page1 = Math.floor(14231 / books.length) + 1;
    const page2 = Math.floor(22105 / books.length) + 1;
    assert.deepEqual(
      new Set(lastRes.hits.slice(0, 2).map((h) => h.pageNumber)),
      new Set([page1, page2])
    );
    assert.ok(
      avgMs < 25,
      `Expected <25ms average BM25 query latency on 30,000 pages, got ${avgMs.toFixed(2)}ms`
    );
  });
});

describe('Smart Cloze & Clinical Q&A Flashcard Engine', () => {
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
