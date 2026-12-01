import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import {
  applyBookDraftToMeta,
  buildInitialBookDraft,
  chooseBestInitialTitle,
  cleanTextbookFileName,
  extractCopyrightYearFromText,
  formatBookEditionContext,
  isSuspiciousEmbeddedTitle,
  normalizeIsbnInput,
  parseAuthorsInput,
  parseCrossrefItems,
  parseOpenLibraryDocs,
} from './bookMetadata';
import { buildFixedMetadataPdfFileName, embedMetadataIntoPdf } from './pdfAnnotationWriter';
import type { TextbookMeta } from '../types/vade';

const SAMPLE_BOOK: TextbookMeta = {
  id: 'book_meta_test',
  title: 'Millers Anesthesia 10th ed',
  fileName: 'Millers_Anesthesia_10th_ed_(z-lib.org).pdf',
  fileSizeBytes: 12_000_000,
  totalPages: 3200,
  addedAt: 1_700_000_000_000,
  detectionMethod: 'outline',
  coreStartPage: 15,
  coreEndPage: 3100,
  topics: [],
  unsavedAnnotationCount: 0,
};

test('isSuspiciousEmbeddedTitle and chooseBestInitialTitle reject garbled PDF titles and clean filenames', () => {
  assert.equal(isSuspiciousEmbeddedTitle('Microsoft Word - chap1_final.docx'), true);
  assert.equal(isSuspiciousEmbeddedTitle('Untitled'), true);
  assert.equal(isSuspiciousEmbeddedTitle('9780323935920'), true);
  assert.equal(isSuspiciousEmbeddedTitle('Layout 1'), true);
  assert.equal(isSuspiciousEmbeddedTitle("Miller's Anesthesia"), false);

  assert.equal(
    cleanTextbookFileName('Millers_Anesthesia_10th_ed_(z-lib.org).pdf'),
    'Millers Anesthesia 10th ed'
  );

  const fallback = chooseBestInitialTitle(
    'Microsoft Word - draft_v2.docx',
    'Barash_Clinical_Anesthesia_9th_ed.pdf'
  );
  assert.equal(fallback.title, 'Barash Clinical Anesthesia 9th ed');
  assert.equal(fallback.usedFilenameFallback, true);
  assert.equal(fallback.titleLooksSuspicious, true);

  const valid = chooseBestInitialTitle("Miller's Anesthesia", '9780323935920.pdf');
  assert.equal(valid.title, "Miller's Anesthesia");
  assert.equal(valid.usedFilenameFallback, false);
  assert.equal(valid.titleLooksSuspicious, false);
});

test('extractCopyrightYearFromText, normalizeIsbnInput, and parseAuthorsInput normalize metadata cleanly', () => {
  assert.equal(
    extractCopyrightYearFromText('Copyright © 2025 by Elsevier, Inc. All rights reserved.'),
    2025
  );
  assert.equal(normalizeIsbnInput('978-0-323-93592-0'), '9780323935920');
  assert.equal(normalizeIsbnInput('0-323-93592-X'), '032393592X');
  assert.equal(normalizeIsbnInput('not-an-isbn'), undefined);

  assert.deepEqual(parseAuthorsInput('Michael A. Gropper, Ronald D. Miller; Neal H. Cohen'), [
    'Michael A. Gropper',
    'Ronald D. Miller',
    'Neal H. Cohen',
  ]);
  assert.equal(
    formatBookEditionContext({
      authors: ['Michael A. Gropper', 'Ronald D. Miller', 'Neal H. Cohen'],
      edition: '10th ed.',
      publisher: 'Elsevier',
      publishYear: 2025,
    }),
    'Michael A. Gropper, Ronald D. Miller et al. · 10th ed. · Elsevier · 2025'
  );
});

test('parseOpenLibraryDocs and parseCrossrefItems normalize multi-candidate lookup matches', () => {
  const ol = parseOpenLibraryDocs([
    {
      key: '/works/OL123W',
      title: "Miller's Anesthesia",
      author_name: ['Michael A. Gropper', 'Ronald D. Miller'],
      first_publish_year: 2025,
      publisher: ['Elsevier'],
      subject: ['Anesthesiology', 'Airway management'],
      isbn: ['9780323935920'],
      edition_count: 10,
    },
  ]);
  assert.equal(ol.length, 1);
  assert.equal(ol[0].source, 'Open Library');
  assert.equal(ol[0].publisher, 'Elsevier');
  assert.equal(ol[0].publishYear, 2025);
  assert.equal(ol[0].isbn, '9780323935920');
  assert.ok(ol[0].suggestedRotationTags.includes('Board Prep'));

  const cr = parseCrossrefItems([
    {
      DOI: '10.1016/C2021-0-00123-4',
      title: ['Clinical Anesthesiology'],
      editor: [{ given: 'John F.', family: 'Butterworth' }],
      publisher: 'McGraw Hill',
      'edition-number': '7',
      ISBN: ['9781260473797'],
      issued: { 'date-parts': [[2022]] },
      URL: 'https://doi.org/10.1016/C2021-0-00123-4',
    },
    {
      DOI: '10.1016/evil',
      title: ['Malicious Link Book With DOI'],
      URL: 'javascript:alert(1)',
    },
    {
      title: ['Malicious Link Book Without DOI'],
      URL: 'javascript:alert(1)',
    },
  ]);
  assert.equal(cr.length, 3);
  assert.equal(cr[0].source, 'Crossref');
  assert.equal(cr[0].edition, '7th ed.');
  assert.deepEqual(cr[0].authors, ['John F. Butterworth']);
  assert.equal(cr[0].publishYear, 2022);
  assert.equal(cr[0].sourceUrl, 'https://doi.org/10.1016/C2021-0-00123-4');
  assert.equal(cr[1].sourceUrl, 'https://doi.org/10.1016%2Fevil');
  assert.equal(cr[2].sourceUrl, undefined);

  const olUnsafe = parseOpenLibraryDocs([
    {
      key: 'javascript:alert(1)',
      title: 'Suspicious Key Textbook',
    },
  ]);
  assert.equal(olUnsafe.length, 1);
  assert.equal(olUnsafe[0].sourceUrl, undefined);
});

test('buildInitialBookDraft and applyBookDraftToMeta persist all edited bibliographic fields and userEdited flag', () => {
  const draft = buildInitialBookDraft(SAMPLE_BOOK, {
    title: 'Microsoft Word - bad.docx',
    author: 'Ronald D. Miller',
    detectedIsbn: '9780323935920',
    detectedYear: 2025,
    titleLooksSuspicious: true,
    cleanedFileName: 'Millers Anesthesia 10th ed',
  });
  assert.equal(draft.isbn, '9780323935920');
  assert.equal(draft.publishYearText, '2025');
  assert.equal(draft.edition, '10th ed.');

  const updated = applyBookDraftToMeta(SAMPLE_BOOK, {
    ...draft,
    title: "Miller's Anesthesia",
    authorsText: 'Michael A. Gropper, Ronald D. Miller',
    publisher: 'Elsevier',
    overview: 'Definitive clinical reference in perioperative anesthesia.',
    rotationTags: ['Airway Management', 'Board Prep'],
  });

  assert.equal(updated.title, "Miller's Anesthesia");
  assert.deepEqual(updated.bookInfo?.authors, ['Michael A. Gropper', 'Ronald D. Miller']);
  assert.equal(updated.bookInfo?.edition, '10th ed.');
  assert.equal(updated.bookInfo?.publisher, 'Elsevier');
  assert.equal(updated.bookInfo?.publishYear, 2025);
  assert.equal(updated.bookInfo?.isbn, '9780323935920');
  assert.equal(updated.bookInfo?.userEdited, true);
  assert.deepEqual(updated.rotationTags, ['Airway Management', 'Board Prep']);
});

test('embedMetadataIntoPdf writes corrected Title, Author, Subject, and Keywords into PDF /Info cleanly', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([500, 700]);
  doc.setTitle('Microsoft Word - broken_export.docx');
  doc.setAuthor('unknown_scanner');
  const rawBytes = await doc.save();

  const fixedBytes = await embedMetadataIntoPdf(rawBytes, {
    title: "Miller's Anesthesia",
    authors: ['Michael A. Gropper', 'Ronald D. Miller'],
    edition: '10th ed.',
    publisher: 'Elsevier',
    publishYear: 2025,
    isbn: '9780323935920',
    overview: 'Core anesthesiology reference.',
    rotationTags: ['Board Prep', 'Airway Management'],
  });

  const reloaded = await PDFDocument.load(fixedBytes);
  assert.equal(reloaded.getPageCount(), 1);
  assert.equal(reloaded.getTitle(), "Miller's Anesthesia");
  assert.equal(reloaded.getAuthor(), 'Michael A. Gropper, Ronald D. Miller');
  assert.ok(reloaded.getSubject()?.includes('10th ed.'));
  assert.ok(reloaded.getSubject()?.includes('Elsevier'));
  assert.ok(reloaded.getSubject()?.includes('ISBN 9780323935920'));
  assert.ok(reloaded.getKeywords()?.includes('Board Prep'));
  assert.equal(
    buildFixedMetadataPdfFileName("Miller's Anesthesia: 10th ed."),
    "Miller's Anesthesia 10th ed..pdf"
  );
});
