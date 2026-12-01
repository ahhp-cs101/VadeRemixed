import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  attributeConceptByProximity,
  detectCrossBookDiscrepancies,
  extractClinicalFactsFromText,
  extractDynamicFactsForQuery,
  formatClinicalContextLabel,
  inferClinicalFactContext,
  isRateUnitFamily,
  resolveConceptsForQuery,
  setDynamicClinicalConcepts,
} from './clinicalOntology';
import { buildAutocompleteSuggestions } from './invertedSearchEngine';
import {
  buildDossierQuickPickChips,
  buildMergedDynamicConcepts,
  createUserConceptAliasEntry,
  deriveLibraryConceptsFromBooks,
} from './customConcepts';
import { findCandidateChapterPagesForQuery } from './liveTargetedScan';
import { NativeSqliteBackend } from './nativeSqliteBackend';
import type {
  NativeFactRow,
  NativeFtsHitRow,
  NativePageUpsertItem,
  NativeSearchPluginInterface,
} from './nativeSearchBridge';
import type { IndexedPageTextEntry } from './searchIndexEngine';
import type { TextbookMeta } from '../types/vade';

function makeBook(overrides: Partial<TextbookMeta> & { id: string; title: string }): TextbookMeta {
  const now = Date.now();
  return {
    fileName: `${overrides.id}.pdf`,
    fileSizeBytes: 12_000_000,
    totalPages: 400,
    addedAt: now,
    lastOpenedAt: now,
    lastViewedPage: 1,
    detectionMethod: 'outline',
    coreStartPage: 1,
    coreEndPage: overrides.totalPages ?? 400,
    unsavedAnnotationCount: 0,
    topics: [],
    ...overrides,
  };
}

function createFakeNativePluginForV42(): NativeSearchPluginInterface {
  const pagesByBook = new Map<string, Map<number, NativePageUpsertItem & { bookTitle: string }>>();
  const factsById = new Map<string, NativeFactRow & { conceptIds: string[] }>();
  const vocabDf = new Map<string, number>();

  return {
    async ping() {
      return { available: true, ftsModule: 'fts5', foregroundServiceSupported: true };
    },
    async getStats() {
      let tokenizedPages = 0;
      const bookCounts: Record<string, number> = {};
      for (const [bookId, map] of pagesByBook.entries()) {
        bookCounts[bookId] = map.size;
        tokenizedPages += map.size;
      }
      return {
        ftsModule: 'fts5',
        tokenizedPages,
        uniqueTerms: vocabDf.size,
        extractedFacts: factsById.size,
        indexedBooksCount: Object.values(bookCounts).filter((n) => n > 0).length,
        bookCounts,
        foregroundIndexingActive: false,
      };
    },
    async upsertPagesBatch({ bookId, bookTitle, pages, facts, vocabDeltas }) {
      let bookMap = pagesByBook.get(bookId);
      if (!bookMap) {
        bookMap = new Map();
        pagesByBook.set(bookId, bookMap);
      }
      for (const p of pages) {
        bookMap.set(p.pageNumber, { ...p, bookTitle });
      }
      for (const v of vocabDeltas) {
        vocabDf.set(v.term, (vocabDf.get(v.term) ?? 0) + v.delta);
      }
      for (const f of facts) {
        factsById.set(f.id, {
          id: f.id,
          bookId,
          bookTitle: f.bookTitle,
          pageNumber: f.pageNumber,
          kind: f.kind,
          sentence: f.sentence,
          highlightValue: f.highlightValue,
          route: f.route,
          score: f.score,
          measureJson: f.measureJson,
          conceptTermsJson: f.conceptTermsJson,
          conceptIdsJson: f.conceptIdsJson,
          conceptIds: f.conceptIds,
        });
      }
      return { ok: true };
    },
    async searchFts({ ftsQuery, includeReferences, limit = 40 }) {
      const isAnd = ftsQuery.includes(' AND ');
      const groups = (isAnd ? ftsQuery.split(' AND ') : [ftsQuery]).map((grp) => {
        const matches = grp.match(/"([a-z0-9]+)"\*/g) ?? [];
        return matches.map((m) => m.replace(/["*]/g, ''));
      });

      const hits: NativeFtsHitRow[] = [];
      for (const [bookId, bookMap] of pagesByBook.entries()) {
        for (const p of bookMap.values()) {
          if (!includeReferences && p.isReferencePage) continue;
          const tokens = `${p.canonicalText} ${p.headingText}`.toLowerCase().split(/\s+/);
          const matched = isAnd
            ? groups.every((alts) => alts.some((t) => tokens.some((w) => w.startsWith(t))))
            : groups.some((alts) => alts.some((t) => tokens.some((w) => w.startsWith(t))));
          if (!matched) continue;
          hits.push({
            bookId,
            bookTitle: p.bookTitle,
            pageNumber: p.pageNumber,
            rawText: p.rawText,
            isReferencePage: p.isReferencePage,
            hasDose: p.hasDose,
            hasThreshold: p.hasThreshold,
            hasRedFlag: p.hasRedFlag,
            score: 10,
          });
        }
      }
      return {
        hits: hits.slice(0, limit),
        totalMatchedDocs: hits.length,
        latencyMs: 1.0,
        ftsModule: 'fts5',
      };
    },
    async autocompleteTerms({ prefix, limit = 10 }) {
      return {
        terms: Array.from(vocabDf.entries())
          .filter(([t]) => t.startsWith(prefix))
          .slice(0, limit)
          .map(([term, df]) => ({ term, df })),
      };
    },
    async getFuzzyVocabCandidates({ token }) {
      return { hasExact: vocabDf.has(token), candidates: [] };
    },
    async getConceptFacts({ conceptIds, limit = 160 }) {
      const set = new Set(conceptIds);
      return {
        facts: Array.from(factsById.values())
          .filter((f) => f.conceptIds.some((id) => set.has(id)))
          .slice(0, limit),
      };
    },
    async removeBook({ bookId }) {
      pagesByBook.delete(bookId);
      for (const [id, f] of factsById.entries()) {
        if (f.bookId === bookId) factsById.delete(id);
      }
      return { ok: true };
    },
    async clearAll() {
      pagesByBook.clear();
      factsById.clear();
      vocabDf.clear();
      return { ok: true };
    },
    async startForegroundIndexing() {
      return { started: true };
    },
    async updateForegroundIndexing() {},
    async stopForegroundIndexing() {},
  };
}

describe('Vade v4.2 — Pillar 1: Open-Vocabulary Extraction & Dynamic Concepts', () => {
  afterEach(() => {
    setDynamicClinicalConcepts([]);
  });

  it('extracts index-time open-vocabulary facts for drugs/conditions outside the 52-concept ontology', () => {
    const labetalolPage = [
      'Labetalol in Severe Preeclampsia',
      'Administer an initial bolus of labetalol 20 mg IV over 2 minutes for acute severe hypertension.',
      'Labetalol is absolutely contraindicated in severe asthma or decompensated heart block.',
    ].join('\n');

    const facts = extractClinicalFactsFromText({
      bookId: 'ob-1',
      bookTitle: 'Chestnut Obstetric Anesthesia',
      pageNumber: 785,
      text: labetalolPage,
    });

    assert.ok(facts.some((f) => f.kind === 'dosing' && f.measure?.min === 20), 'should extract open-vocab dosing');
    assert.ok(
      facts.some((f) => f.kind === 'contraindication'),
      'should extract open-vocab contraindication'
    );
    assert.ok(
      facts.some((f) => f.conceptIds.some((id) => id === 'term:labetalol')),
      'should tag open-vocab facts with term:labetalol'
    );
  });

  it('populates Doses, Thresholds, Red Flags, Protocols, and Compare Books dynamically for non-ontology queries', async () => {
    // Verify pure extractDynamicFactsForQuery for non-ontology drugs/conditions (labetalol & preeclampsia)
    const { facts: labFacts } = extractDynamicFactsForQuery({
      query: 'labetalol',
      pages: [
        {
          bookId: 'ob-1',
          bookTitle: 'Chestnut Obstetric Anesthesia',
          pageNumber: 785,
          text: [
            'Labetalol in Severe Preeclampsia',
            'Labetalol blocks alpha and beta adrenergic receptors to lower blood pressure without reflex tachycardia.',
            'First-line treatment of choice for acute hypertension in preeclampsia includes labetalol 20 mg IV initial bolus.',
            'Labetalol is absolutely contraindicated in uncontrolled asthma or severe bradycardia.',
          ].join('\n'),
        },
        {
          bookId: 'em-1',
          bookTitle: "Tintinalli's Emergency Medicine",
          pageNumber: 412,
          text: [
            'Labetalol Hypertensive Emergency Protocol',
            'Give labetalol 20 mg IV bolus over 2 minutes and double every 10 minutes as needed.',
            'Target SBP < 160 mmHg in acute severe preeclampsia.',
          ].join('\n'),
        },
      ],
    });

    const kinds = new Set(labFacts.map((f) => f.kind));
    assert.ok(kinds.has('dosing'), 'dynamic extraction should find dosing');
    assert.ok(kinds.has('contraindication'), 'dynamic extraction should find red flag');
    assert.ok(kinds.has('mechanism'), 'dynamic extraction should find mechanism');
    assert.ok(kinds.has('threshold'), 'dynamic extraction should find threshold under matching heading');

    // Verify end-to-end NativeSqliteBackend.getConceptDossier works for non-ontology query "meropenem"
    const plugin = createFakeNativePluginForV42();
    const now = Date.now();
    const idbPages: Record<string, IndexedPageTextEntry[]> = {
      idBook: [
        {
          id: 'idBook::101',
          bookId: 'idBook',
          pageNumber: 101,
          text: [
            'MEROPENEM SEPSIS DOSING',
            'For septic shock, administer meropenem 1000 mg IV bolus as first-line broad-spectrum therapy.',
            'Meropenem is contraindicated in patients with severe carbapenem anaphylaxis.',
          ].join('\n'),
          updatedAt: now,
          isReferencePage: false,
        },
      ],
      icu: [
        {
          id: 'icu::210',
          bookId: 'icu',
          pageNumber: 210,
          text: [
            'ICU MENINGITIS DOSING',
            'For bacterial meningitis, administer meropenem 2000 mg IV bolus every 8 hours.',
          ].join('\n'),
          updatedAt: now,
          isReferencePage: false,
        },
      ],
    };

    const books = [
      { id: 'idBook', title: 'Mandell Infectious Diseases' },
      { id: 'icu', title: "Marino's ICU Book" },
    ];

    const backend = new NativeSqliteBackend({
      plugin,
      idbSource: {
        getIdbCountsByBook: async () => ({ idBook: 1, icu: 1 }),
        getIdbPagesForBook: async (id) => idbPages[id] ?? [],
      },
    });
    await backend.syncBackfill(books);

    const dossier = await backend.getConceptDossier({
      queryOrConceptId: 'meropenem',
      books,
    });

    assert.equal(dossier.dosingFacts.length >= 2, true, 'should populate dosing facts across both books');
    assert.equal(dossier.contraindicationFacts.length >= 1, true, 'should populate red flags');
    assert.equal(dossier.bookComparisons.length, 2, 'should populate Compare Books for open-vocab query');
    assert.ok(dossier.discrepancies.length >= 1, 'should detect 1000 mg vs 2000 mg same-context IV bolus difference');
  });

  it('derives TOC library concepts and merges user custom aliases into resolution and autocomplete', () => {
    const obBook = makeBook({
      id: 'chestnut',
      title: 'Chestnut Obstetric Anesthesia',
      topics: [
        {
          id: 't1',
          bookId: 'chestnut',
          title: 'Chapter 36: Preeclampsia and Eclampsia',
          startPage: 780,
          endPage: 825,
          pageCount: 46,
          depth: 0,
          excluded: false,
          readCount: 0,
          status: 'unread',
        },
        {
          id: 't2',
          bookId: 'chestnut',
          title: 'Diabetic Ketoacidosis (DKA) Management',
          startPage: 910,
          endPage: 935,
          pageCount: 26,
          depth: 0,
          excluded: false,
          readCount: 0,
          status: 'unread',
        },
      ],
    });

    const derived = deriveLibraryConceptsFromBooks([obBook]);
    assert.ok(derived.some((c) => c.title.includes('Preeclampsia')));
    assert.ok(derived.some((c) => c.aliases.includes('dka')));

    const custom = createUserConceptAliasEntry('Meropenem', 'Merrem, carbapenem');
    assert.ok(custom);

    const merged = buildMergedDynamicConcepts([obBook], [custom!]);
    setDynamicClinicalConcepts(merged);

    const resolvedMero = resolveConceptsForQuery('Merrem');
    assert.ok(resolvedMero.some((c) => c.title === 'Meropenem'));

    const resolvedDka = resolveConceptsForQuery('DKA');
    assert.ok(resolvedDka.some((c) => c.title.includes('Diabetic Ketoacidosis')));

    const suggestions = buildAutocompleteSuggestions('merop', {}, 6);
    assert.ok(suggestions.some((s) => s.label === 'Meropenem'));
  });
});

describe('Vade v4.2 — Pillar 2: Context-Aware Discrepancy Detection & Proximity Attribution', () => {
  it('tags population, regimen, and route deterministically and distinguishes single doses from rates', () => {
    assert.equal(isRateUnitFamily('mg/kg'), false);
    assert.equal(isRateUnitFamily('mg/kg/hr'), true);
    assert.equal(isRateUnitFamily('mcg/kg/min'), true);

    const pedsCtx = inferClinicalFactContext(
      'In pediatric patients, induction bolus of propofol is 3 mg/kg IV.',
      'IV',
      undefined,
      'mg/kg'
    );
    assert.equal(pedsCtx.population, 'pediatric');
    assert.equal(pedsCtx.regimen, 'induction');
    assert.equal(pedsCtx.route, 'iv');
    assert.equal(formatClinicalContextLabel(pedsCtx), 'Pediatric · Induction · IV');

    const obCtx = inferClinicalFactContext(
      'For parturients undergoing cesarean delivery, epidural bupivacaine infusion is titrated carefully.',
      'epidural',
      undefined,
      'mg/kg/hr'
    );
    assert.equal(obCtx.population, 'obstetric');
    assert.equal(obCtx.route, 'epidural');
  });

  it('does NOT trigger false discrepancies across different populations, regimens, routes, or single-vs-rate units', () => {
    const titles = { 'book-a': 'Miller', 'book-b': 'Stoelting' };

    // 1. Pediatric vs Adult
    const peds = extractClinicalFactsFromText({
      bookId: 'book-a',
      bookTitle: 'Miller',
      pageNumber: 10,
      text: 'In pediatric patients, propofol induction dose is 3.5 mg/kg IV.',
    });
    const adult = extractClinicalFactsFromText({
      bookId: 'book-b',
      bookTitle: 'Stoelting',
      pageNumber: 20,
      text: 'In adult patients, propofol induction dose is 2 mg/kg IV.',
    });
    assert.equal(detectCrossBookDiscrepancies([...peds, ...adult], titles, 'propofol').length, 0);

    // 2. Obstetric vs Adult
    const ob = extractClinicalFactsFromText({
      bookId: 'book-a',
      bookTitle: 'Miller',
      pageNumber: 30,
      text: 'In pregnant parturients, rocuronium induction dose is 0.6 mg/kg IV.',
    });
    const adultRoc = extractClinicalFactsFromText({
      bookId: 'book-b',
      bookTitle: 'Stoelting',
      pageNumber: 31,
      text: 'In adult patients, rocuronium induction dose is 1.2 mg/kg IV.',
    });
    assert.equal(detectCrossBookDiscrepancies([...ob, ...adultRoc], titles, 'rocuronium').length, 0);

    // 3. Induction bolus vs Maintenance infusion / single vs rate unit
    const bolus = extractClinicalFactsFromText({
      bookId: 'book-a',
      bookTitle: 'Miller',
      pageNumber: 40,
      text: 'Propofol induction dose is 2 mg/kg IV.',
    });
    const rate = extractClinicalFactsFromText({
      bookId: 'book-b',
      bookTitle: 'Stoelting',
      pageNumber: 41,
      text: 'Propofol maintenance infusion is 6 mg/kg/hr IV.',
    });
    assert.equal(detectCrossBookDiscrepancies([...bolus, ...rate], titles, 'propofol').length, 0);

    // 4. IV vs Epidural route
    const ivMorphine = extractClinicalFactsFromText({
      bookId: 'book-a',
      bookTitle: 'Miller',
      pageNumber: 50,
      text: 'Administer fentanyl 2 mcg/kg IV bolus for analgesia.',
    });
    const epiMorphine = extractClinicalFactsFromText({
      bookId: 'book-b',
      bookTitle: 'Stoelting',
      pageNumber: 51,
      text: 'Administer fentanyl 5 mcg/kg epidural bolus for labor analgesia.',
    });
    assert.equal(detectCrossBookDiscrepancies([...ivMorphine, ...epiMorphine], titles, 'fentanyl').length, 0);
  });

  it('binds multi-drug sentence doses by token proximity without cross-contaminating concepts', () => {
    const multiDrugSentence =
      'For adult induction, administer propofol 2 mg/kg IV and fentanyl 3 mcg/kg IV prior to intubation.';
    const idxFentDose = multiDrugSentence.indexOf('3 mcg/kg');
    const idxPropDose = multiDrugSentence.indexOf('2 mg/kg');

    assert.equal(
      attributeConceptByProximity(multiDrugSentence, idxPropDose, ['propofol', 'fentanyl']),
      'propofol'
    );
    assert.equal(
      attributeConceptByProximity(multiDrugSentence, idxFentDose, ['propofol', 'fentanyl']),
      'fentanyl'
    );

    const factsBookA = extractClinicalFactsFromText({
      bookId: 'book-a',
      bookTitle: 'Miller',
      pageNumber: 120,
      text: multiDrugSentence,
    });
    const factsBookB = extractClinicalFactsFromText({
      bookId: 'book-b',
      bookTitle: 'Barash',
      pageNumber: 220,
      text: 'For adult induction, administer propofol 2 mg/kg IV for general anesthesia.',
    });

    // Fentanyl's 3 mcg/kg must NOT leak into propofol discrepancies
    const propDiscrepancies = detectCrossBookDiscrepancies(
      [...factsBookA, ...factsBookB],
      { 'book-a': 'Miller', 'book-b': 'Barash' },
      'propofol'
    );
    assert.equal(propDiscrepancies.length, 0);
  });

  it('suppresses false discrepancy when Book A has ANY matching-context fact overlapping Book B, and marks ambiguous contexts calmly', () => {
    const titles = { 'book-a': 'Miller', 'book-b': 'Stoelting' };

    // Book A has both 1.5 mg/kg (higher score) AND 2-2.5 mg/kg; Book B has 2 mg/kg -> overlap exists -> suppress!
    const bookAFacts = extractClinicalFactsFromText({
      bookId: 'book-a',
      bookTitle: 'Miller',
      pageNumber: 70,
      text: [
        'For adult induction, give propofol 1.5 mg/kg IV slowly.',
        'Typical adult propofol induction dose is 2-2.5 mg/kg IV.',
      ].join(' '),
    });
    const bookBFacts = extractClinicalFactsFromText({
      bookId: 'book-b',
      bookTitle: 'Stoelting',
      pageNumber: 80,
      text: 'Typical adult propofol induction dose is 2 mg/kg IV.',
    });
    assert.equal(
      detectCrossBookDiscrepancies([...bookAFacts, ...bookBFacts], titles, 'propofol').length,
      0,
      'overlapping range in Book A should suppress false conflict'
    );

    // Ambiguous context (unspecified regimen & unspecified route) -> contextAmbiguous === true
    const ambA = extractClinicalFactsFromText({
      bookId: 'book-a',
      bookTitle: 'Miller',
      pageNumber: 90,
      text: 'Ketamine dose is 1 mg/kg for procedural sedation.',
    });
    const ambB = extractClinicalFactsFromText({
      bookId: 'book-b',
      bookTitle: 'Stoelting',
      pageNumber: 91,
      text: 'Ketamine dose is 4 mg/kg for procedural sedation.',
    });
    const ambDiscrepancies = detectCrossBookDiscrepancies([...ambA, ...ambB], titles, 'ketamine');
    assert.equal(ambDiscrepancies.length, 1);
    assert.equal(ambDiscrepancies[0].contextAmbiguous, true);
  });
});

describe('Vade v4.2 — Pillar 3: Cold-Start Targeted Scanning & Library Quick-Picks', () => {
  it('plans targeted chapter pages only for unindexed books and skips books >= 95% indexed', () => {
    const indexedBook = makeBook({
      id: 'miller',
      title: "Miller's Anesthesia",
      totalPages: 100,
      topics: [
        {
          id: 'm1',
          bookId: 'miller',
          title: 'Malignant Hyperthermia Crisis',
          startPage: 40,
          endPage: 55,
          pageCount: 16,
          depth: 0,
          excluded: false,
          readCount: 0,
          status: 'unread',
        },
      ],
    });

    const unindexedBook = makeBook({
      id: 'barash',
      title: 'Barash Clinical Anesthesia',
      totalPages: 200,
      topics: [
        {
          id: 'b1',
          bookId: 'barash',
          title: 'Malignant Hyperthermia & Dantrolene',
          startPage: 88,
          endPage: 102,
          pageCount: 15,
          depth: 0,
          excluded: false,
          readCount: 0,
          status: 'unread',
        },
        {
          id: 'b2',
          bookId: 'barash',
          title: 'Renal Physiology',
          startPage: 120,
          endPage: 140,
          pageCount: 21,
          depth: 0,
          excluded: false,
          readCount: 0,
          status: 'unread',
        },
      ],
    });

    const plans = findCandidateChapterPagesForQuery({
      books: [indexedBook, unindexedBook],
      query: 'malignant hyperthermia',
      indexedCountsByBook: { miller: 98, barash: 4 },
      maxPagesPerBook: 6,
    });

    assert.equal(plans.length, 1);
    assert.equal(plans[0].bookId, 'barash');
    assert.deepEqual(plans[0].pages, [88, 89, 90, 91, 92, 93]);
  });

  it('builds quick-pick dossier chips prioritizing custom aliases and library TOCs', () => {
    const custom = createUserConceptAliasEntry('Tranexamic Acid', 'TXA')!;
    const obBook = makeBook({
      id: 'ob',
      title: 'Obstetric Anesthesia',
      topics: [
        {
          id: 't1',
          bookId: 'ob',
          title: 'Preeclampsia and Eclampsia',
          startPage: 120,
          endPage: 145,
          pageCount: 26,
          depth: 0,
          excluded: false,
          readCount: 0,
          status: 'unread',
        },
      ],
    });

    const chips = buildDossierQuickPickChips([obBook], [custom], 8);
    assert.ok(chips.length >= 2);
    assert.equal(chips[0].label, 'Tranexamic Acid');
    assert.equal(chips[0].kind, 'custom');
    assert.ok(chips.some((c) => c.label.includes('Preeclampsia')));
  });
});
