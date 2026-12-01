import test from 'node:test';
import assert from 'node:assert/strict';
import '../polyfills.ts';
import {
  buildOfflineTopicPreview,
  normalizeAiApiBaseUrl,
  resolveActiveBookId,
} from './aiStudyClient.ts';
import { mergeAiDetectedTopics, pickTodaysRead } from './topicEngine.ts';
import { mergeVadeBackup } from './backupRestore.ts';
import type { TextbookMeta } from '../types/vade.ts';

function makeBook(id: string, title: string, topicTitles: string[]): TextbookMeta {
  return {
    id,
    title,
    fileName: `${id}.pdf`,
    fileSizeBytes: 5_000_000,
    totalPages: 500,
    addedAt: 1_700_000_000_000,
    detectionMethod: 'outline',
    coreStartPage: 10,
    coreEndPage: 480,
    unsavedAnnotationCount: 0,
    topics: topicTitles.map((t, i) => ({
      id: `${id}_t_${i + 1}`,
      bookId: id,
      title: t,
      startPage: 10 + i * 10,
      endPage: 15 + i * 10,
      pageCount: 6,
      depth: 0,
      excluded: false,
      status: 'unread',
      readCount: 0,
    })),
  };
}

test('pickTodaysRead draws strictly from the single selected activeBookId', () => {
  const miller = makeBook('miller', "Miller's Anesthesia", [
    'Airway Management',
    'Neuromuscular Blockers',
    'Cardiopulmonary Bypass',
  ]);
  const oxford = makeBook('oxford', 'Oxford Handbook of Anaesthesia', [
    'Obstetric Emergencies',
    'Pediatric Dosing',
    'Regional Blocks',
  ]);

  for (let seed = 1; seed <= 15; seed++) {
    const pick = pickTodaysRead([miller, oxford], {
      lengthPreference: 'any',
      activeBookId: 'oxford',
      seed,
    });
    assert.ok(pick, 'should return a pick');
    assert.equal(pick.book.id, 'oxford', 'must only pick topics from selected textbook');
  }

  for (let seed = 1; seed <= 10; seed++) {
    const pick = pickTodaysRead([miller, oxford], {
      lengthPreference: 'any',
      activeBookId: 'miller',
      seed,
    });
    assert.ok(pick);
    assert.equal(pick.book.id, 'miller');
  }
});

test('resolveActiveBookId preserves valid selection and falls back to first book', () => {
  const b1 = makeBook('b1', 'Book 1', ['Topic A']);
  const b2 = makeBook('b2', 'Book 2', ['Topic B']);

  assert.equal(resolveActiveBookId([b1, b2], 'b2'), 'b2');
  assert.equal(resolveActiveBookId([b1, b2], 'deleted_book'), 'b1');
  assert.equal(resolveActiveBookId([b1, b2], null), 'b1');
  assert.equal(resolveActiveBookId([], 'b1'), null);
});

test('buildOfflineTopicPreview extracts clean sentences and strips redundant title prefix', () => {
  const raw =
    '1. Neuromuscular Blockade & Sugammadex Reversal\nSugammadex encapsulates rocuronium in a 1:1 ratio within plasma. Quantitative train-of-four monitoring confirms recovery at TOF >= 0.90. Further discussion covers renal clearance.';
  const preview = buildOfflineTopicPreview(
    raw,
    '1. Neuromuscular Blockade & Sugammadex Reversal'
  );
  assert.ok(preview);
  assert.ok(!preview.startsWith('1. Neuromuscular'));
  assert.match(preview, /Sugammadex encapsulates rocuronium/);
  assert.match(preview, /TOF >= 0\.90/);
  assert.equal(buildOfflineTopicPreview('too short', 'Topic'), null);

  const withRunningHeader =
    'Chapter 5 · Perioperative Crises 12 Chapter 5 Malignant Hyperthermia Crisis Protocol Malignant hyperthermia (MH) is an autosomal dominant pharmacogenetic disorder triggered by volatile anesthetics. Immediate dantrolene 2.5 mg/kg IV reverses sarcoplasmic calcium release.';
  const cleanedHeader = buildOfflineTopicPreview(
    withRunningHeader,
    '5. Malignant Hyperthermia Crisis Protocol'
  );
  assert.ok(cleanedHeader);
  assert.ok(cleanedHeader.startsWith('Malignant hyperthermia (MH)'));
});

test('mergeAiDetectedTopics updates TOC-less book while preserving prior completion and quarantining boilerplate', () => {
  const scannedBook = makeBook('scan1', 'Scanned Airway Manual', ['Reading Section · Pages 1–10']);
  scannedBook.detectionMethod = 'scanned_fallback';
  scannedBook.topics[0].startPage = 12;
  scannedBook.topics[0].status = 'completed';
  scannedBook.topics[0].confidence = 'solid';
  scannedBook.topics[0].readCount = 2;

  const updated = mergeAiDetectedTopics(scannedBook, [
    { title: 'Table of Contents', startPage: 1, endPage: 6, excluded: false },
    { title: 'Difficult Airway Algorithm', startPage: 12, endPage: 34, excluded: false },
    { title: 'Awake Fiberoptic Intubation', startPage: 35, endPage: 58, excluded: false },
    { title: 'Index', startPage: 470, endPage: 500, excluded: true },
  ]);

  assert.equal(updated.detectionMethod, 'ai_detected');
  assert.equal(updated.coreStartPage, 12);
  assert.equal(updated.coreEndPage, 58);

  const toc = updated.topics.find((t) => t.title === 'Table of Contents');
  assert.equal(toc?.excluded, true, 'boilerplate title should be auto-quarantined');

  const airway = updated.topics.find((t) => t.title === 'Difficult Airway Algorithm');
  assert.equal(airway?.status, 'completed', 'prior reading status at same startPage is preserved');
  assert.equal(airway?.readCount, 2);
});

test('mergeVadeBackup preserves cached AI book profiles and topic clinical briefs offline', () => {
  const currentBook = makeBook('b1', "Miller's Anesthesia", ['Airway']);
  currentBook.aiProfile = {
    overview: 'Comprehensive reference in anesthesiology.',
    clinicalScope: 'Core Anesthesiology',
    suggestedRotationTags: ['Board Prep'],
    sources: [{ title: 'Elsevier', uri: 'https://example.com' }],
    fetchedAt: 1000,
  };

  const incomingBook = makeBook('b1', "Miller's Anesthesia", ['Airway']);
  incomingBook.topics[0].aiBrief = {
    summary: 'Preoxygenation maximizes functional residual capacity oxygen reserve.',
    clinicalPearls: ['Target EtO2 > 85% before induction'],
    sources: [],
    fetchedAt: 2000,
  };

  const merged = mergeVadeBackup(
    { books: [currentBook], annotations: [], cards: [], logs: [] },
    { books: [incomingBook], annotations: [], cards: [], logs: [] },
    'merge'
  );

  assert.equal(merged.books[0].aiProfile?.clinicalScope, 'Core Anesthesiology');
  assert.equal(
    merged.books[0].topics[0].aiBrief?.summary,
    'Preoxygenation maximizes functional residual capacity oxygen reserve.'
  );
});

test('normalizeAiApiBaseUrl accepts valid http(s) origins and rejects accidental API keys or invalid strings', () => {
  assert.equal(normalizeAiApiBaseUrl('https://vade.example.com///'), 'https://vade.example.com');
  assert.equal(normalizeAiApiBaseUrl('http://192.168.1.50:3000/'), 'http://192.168.1.50:3000');
  assert.equal(normalizeAiApiBaseUrl('AQ.Ab8RN6L2xcW1WHgRUoMuRDhBJzew'), '');
  assert.equal(normalizeAiApiBaseUrl(''), '');
  assert.equal(normalizeAiApiBaseUrl(undefined), '');
});

test('Android WebView polyfills provide Map.getOrInsertComputed, Promise.withResolvers, Promise.try, and URL.parse', async () => {
  const m = new Map<string, number[]>() as Map<string, number[]> & {
    getOrInsertComputed: (k: string, fn: (key: string) => number[]) => number[];
  };
  m.getOrInsertComputed('a', () => []).push(42);
  m.getOrInsertComputed('a', () => [99]).push(7);
  assert.deepEqual(m.get('a'), [42, 7]);

  const parsed = (URL as unknown as { parse: (u: string) => URL | null }).parse('https://localhost/assets/app.js');
  assert.equal(parsed?.hostname, 'localhost');
  assert.equal((URL as unknown as { parse: (u: string) => URL | null }).parse('not a valid url'), null);

  const tried = await (Promise as unknown as { try: <T>(fn: () => T) => Promise<T> }).try(() => 123);
  assert.equal(tried, 123);

  assert.equal(typeof (globalThis as unknown as { Iterator?: unknown }).Iterator, 'function');
  assert.equal(Object.hasOwn({ a: 1 }, 'a'), true);

  const u8 = Uint8Array as unknown as { fromBase64: (s: string) => Uint8Array };
  const decoded = u8.fromBase64('VmFkZQ==');
  assert.equal(Buffer.from(decoded).toString('utf8'), 'Vade');
  const encoded = (decoded as Uint8Array & { toBase64: () => string }).toBase64();
  assert.equal(encoded, 'VmFkZQ==');
});

test('PDF engine and bundled worker use official pdfjs-dist legacy builds for HarmonyOS 3.0 / Chromium <122', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const root = process.cwd();

  const engineSrc = readFileSync(resolve(root, 'src/lib/pdfReaderEngine.ts'), 'utf8');
  assert.match(
    engineSrc,
    /import \* as pdfjsLib from ['"]pdfjs-dist\/legacy\/build\/pdf\.mjs['"]/,
    'pdfReaderEngine must import the legacy PDF.js build'
  );
  assert.doesNotMatch(
    engineSrc,
    /import \* as pdfjsLib from ['"]pdfjs-dist['"]/,
    'pdfReaderEngine must not import non-legacy pdfjs-dist at runtime'
  );

  const publicWorker = readFileSync(resolve(root, 'public/pdf.worker.min.mjs'));
  const legacyWorker = readFileSync(
    resolve(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs')
  );
  assert.equal(
    publicWorker.equals(legacyWorker),
    true,
    'public/pdf.worker.min.mjs must match pdfjs-dist/legacy/build/pdf.worker.min.mjs'
  );

  const indexHtml = readFileSync(resolve(root, 'index.html'), 'utf8');
  const shimPos = indexHtml.indexOf('globalThis.Iterator');
  const modulePos = indexHtml.indexOf('<script type="module" src=');
  assert.ok(shimPos > 0 && modulePos > shimPos, 'index.html must shim globalThis.Iterator before module script');
});


