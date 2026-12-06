import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyPageMarginChromeLines,
  isStandaloneWatermarkOrPageNumberLine,
} from './pdfMarginChrome';
import {
  buildPageWordSpatialIndex,
  buildReadingOrderWords,
  computeCustomSelectionDraft,
} from './pdfWordSelection';
import {
  computePdfWordsBionicGeometry,
  findFirstReadableWordIndex,
  findLastReadableChunkStartIndex,
  findNextReadableWordIndex,
  resolveReadableWordRange,
} from './bionicReading';
import { buildReflowBlocksFromPositionedPage } from './pdfReflowEngine';
import type { PositionedPdfTextItem } from './pdfTextExtract';

test('pdfMarginChrome: filters running book titles, page numbers, and download watermarks while protecting body headings and dense prose', () => {
  const pageHeight = 792;
  const lines = [
    // 0: Running header matching book title + page number near top (yFrac ~ 0.04)
    { y1: 754, y2: 763, text: "Miller's Anesthesia 412", fontSize: 9 },
    // 1: Genuine large section heading inside extended edge band (protected >= 1.16x body font)
    { y1: 718, y2: 734, text: 'Pharmacology of Intravenous Anesthetics', fontSize: 15 },
    // 2..5: Interior body prose
    { y1: 680, y2: 691, text: 'Propofol acts via GABA-A receptor potentiation across the CNS.', fontSize: 11 },
    { y1: 660, y2: 671, text: 'Rapid redistribution terminates the initial bolus clinical effect.', fontSize: 11 },
    { y1: 640, y2: 651, text: 'Context-sensitive half-time rises gradually after prolonged infusions.', fontSize: 11 },
    { y1: 620, y2: 631, text: 'Clearance exceeds hepatic blood flow due to extrahepatic metabolism.', fontSize: 11 },
    // 6: Publisher download watermark near bottom
    {
      y1: 42,
      y2: 50,
      text: 'Downloaded from ClinicalKey for Medical Library © 2024 Elsevier Inc. All rights reserved.',
      fontSize: 8,
    },
    // 7: Bottom page number
    { y1: 22, y2: 31, text: 'Page 412 of 2400', fontSize: 9 },
  ];

  const chrome = classifyPageMarginChromeLines(lines, {
    pageHeight,
    bookTitle: "Miller's Anesthesia, 9th Edition",
    topicTitle: 'Intravenous Anesthetics',
  });

  assert.equal(chrome.has(0), true);
  assert.equal(chrome.has(1), false);
  assert.equal(chrome.has(2), false);
  assert.equal(chrome.has(3), false);
  assert.equal(chrome.has(4), false);
  assert.equal(chrome.has(5), false);
  assert.equal(chrome.has(6), true);
  assert.equal(chrome.has(7), true);

  // Mid-sentence continuation and clinical dosage ending in number near bottom must NOT be stripped
  const denseProseLines = [
    { y1: 680, y2: 691, text: 'Initial neuromuscular blockade induction begins rapidly.', fontSize: 11 },
    { y1: 662, y2: 673, text: 'Monitoring train-of-four counts prevents residual paralysis.', fontSize: 11 },
    { y1: 644, y2: 655, text: 'Reversal dosing scales cleanly with measured block depth.', fontSize: 11 },
    { y1: 68, y2: 79, text: 'succinylcholine at doses above 1.5 mg/kg 2', fontSize: 11 },
    { y1: 52, y2: 63, text: 'while maintaining oxygenation throughout airway management.', fontSize: 11 },
  ];
  const denseChrome = classifyPageMarginChromeLines(denseProseLines, {
    pageHeight: 792,
    bookTitle: 'Barash Clinical Anesthesia',
  });
  assert.equal(denseChrome.size, 0);

  assert.equal(isStandaloneWatermarkOrPageNumberLine('412'), true);
  assert.equal(isStandaloneWatermarkOrPageNumberLine('Page 412'), true);
  assert.equal(isStandaloneWatermarkOrPageNumberLine('Copyright © 2025 Elsevier'), true);
  assert.equal(isStandaloneWatermarkOrPageNumberLine('Administer 2 mg/kg IV bolus.'), false);
});

test('pdfWordSelection: tags margin chrome words non-destructively (isBodyContent=false) across columns while keeping word-snap selection working', () => {
  const pdfWidth = 612;
  const pdfHeight = 792;
  const items: PositionedPdfTextItem[] = [
    // Split 2-sided top running header: left running title + right page number
    { str: "Miller's Anesthesia", x1: 54, y1: 752, x2: 185, y2: 761 },
    { str: '412', x1: 540, y1: 752, x2: 558, y2: 761 },
    // Full-width in-body section heading (larger font height)
    { str: 'Airway Physiology Overview', x1: 54, y1: 712, x2: 340, y2: 728 },
    // Left column body
    { str: 'Oxygenation depends on functional', x1: 54, y1: 675, x2: 280, y2: 686 },
    { str: 'residual capacity during induction.', x1: 54, y1: 659, x2: 280, y2: 670 },
    { str: 'Preoxygenation denitrogenates alveoli.', x1: 54, y1: 643, x2: 280, y2: 654 },
    { str: 'Apneic diffusion sustains saturation.', x1: 54, y1: 627, x2: 280, y2: 638 },
    // Right column body
    { str: 'Hypercapnia stimulates central chemoreceptors', x1: 324, y1: 675, x2: 558, y2: 686 },
    { str: 'to augment minute ventilation rapidly.', x1: 324, y1: 659, x2: 558, y2: 670 },
    { str: 'Opioids blunt this ventilatory drive.', x1: 324, y1: 643, x2: 558, y2: 654 },
    { str: 'Careful titration avoids apnea.', x1: 324, y1: 627, x2: 558, y2: 638 },
    // Bottom footer watermark + page number
    { str: 'Copyright © 2024 Elsevier Inc.', x1: 54, y1: 32, x2: 260, y2: 40 },
    { str: 'iv', x1: 548, y1: 32, x2: 558, y2: 40 },
  ];

  const spatial = buildPageWordSpatialIndex(items, pdfWidth, {
    pdfHeight,
    bookTitle: "Miller's Anesthesia",
  });
  const words = spatial.words;

  const headerTitleIdx = words.findIndex((w) => w.text === "Miller's");
  const headerNumIdx = words.findIndex((w) => w.text === '412');
  const footerCopyIdx = words.findIndex((w) => w.text === 'Copyright');
  const footerRomanIdx = words.findIndex((w) => w.text === 'iv');
  const bodyHeadingIdx = words.findIndex((w) => w.text === 'Airway');
  const bodyWordIdx = words.findIndex((w) => w.text === 'Oxygenation');

  assert.ok(headerTitleIdx >= 0 && headerNumIdx >= 0);
  assert.ok(footerCopyIdx >= 0 && footerRomanIdx >= 0);
  assert.ok(bodyHeadingIdx >= 0 && bodyWordIdx >= 0);

  assert.equal(words[headerTitleIdx].isBodyContent, false);
  assert.equal(words[headerNumIdx].isBodyContent, false);
  assert.equal(words[footerCopyIdx].isBodyContent, false);
  assert.equal(words[footerRomanIdx].isBodyContent, false);
  assert.equal(words[bodyHeadingIdx].isBodyContent, true);
  assert.equal(words[bodyWordIdx].isBodyContent, true);

  // Full word selection still functions across every indexed word
  const sel = computeCustomSelectionDraft(words, headerTitleIdx, headerNumIdx);
  assert.ok(sel);
  assert.equal(sel.text, "Miller's Anesthesia 412");

  // Default buildReadingOrderWords without pageHeight also keeps body words readable
  const plainWords = buildReadingOrderWords(items, pdfWidth);
  assert.ok(plainWords.some((w) => w.text === 'Oxygenation' && w.isBodyContent !== false));
});

test('bionicReading & wordPacer: skips margin chrome words on PDF Bionic and Word Glow while supporting manual tap override', () => {
  const words = [
    { text: "Miller's", x1: 54, y1: 752, x2: 100, y2: 761, isBodyContent: false },
    { text: '412', x1: 540, y1: 752, x2: 558, y2: 761, isBodyContent: false },
    { text: 'Propofol', x1: 54, y1: 680, x2: 112, y2: 691, isBodyContent: true },
    { text: 'decreases', x1: 118, y1: 680, x2: 180, y2: 691, isBodyContent: true },
    { text: 'preload.', x1: 186, y1: 680, x2: 240, y2: 691, isBodyContent: true },
    { text: 'Copyright', x1: 54, y1: 32, x2: 110, y2: 40, isBodyContent: false },
  ];

  // Auto-pacing starts cleanly at body content ('Propofol'), skips trailing chrome, and stops cleanly
  assert.equal(findFirstReadableWordIndex(words), 2);
  assert.equal(findNextReadableWordIndex(words, 2, 1, 2), 4);
  assert.equal(findNextReadableWordIndex(words, 4, 1, 1), null);
  assert.equal(findLastReadableChunkStartIndex(words, 2), 3);

  // When a page ONLY contains margin chrome / page number (e.g., scanned plate page), pacer treats it as non-readable
  const headerOnlyPage = [
    { text: "Miller's", x1: 54, y1: 752, x2: 100, y2: 761, isBodyContent: false },
    { text: '413', x1: 540, y1: 752, x2: 558, y2: 761, isBodyContent: false },
  ];
  assert.equal(findFirstReadableWordIndex(headerOnlyPage), null);

  // Manual tap override: tapping directly on filtered word 0 glows that word, and pressing Next jumps into body text
  assert.deepEqual(resolveReadableWordRange(words, 0, 2), [0]);
  assert.equal(findNextReadableWordIndex(words, 0, 1, 1), 2);

  // PDF Bionic geometry excludes chrome words completely (only indices 2, 3, 4 get stems/suffixes)
  const bio = computePdfWordsBionicGeometry(words, 'balanced', true);
  assert.ok(bio.stemRects.length > 0);
  assert.ok(bio.stemRects.every((r) => r.wordIndex >= 2 && r.wordIndex <= 4));
  assert.ok(bio.suffixRects.every((r) => r.wordIndex >= 2 && r.wordIndex <= 4));
});

test('pdfReflowEngine: strips running book headers, copyright footers, and page numbers from Reflow blocks while retaining content headings', () => {
  const blocks = buildReflowBlocksFromPositionedPage(
    {
      pageNumber: 412,
      pageWidth: 612,
      pageHeight: 792,
      spans: [
        // Running header inside 7.5% band matching bookTitle (would have leaked past old 5.5% threshold)
        {
          str: "Miller's Anesthesia",
          x: 54,
          y: 734,
          width: 120,
          height: 9,
          fontSize: 9,
          fontName: 'Helvetica',
        },
        {
          str: '412',
          x: 540,
          y: 734,
          width: 20,
          height: 9,
          fontSize: 9,
          fontName: 'Helvetica',
        },
        // Genuine section heading inside upper area (protected larger font)
        {
          str: 'Volatile Anesthetics Uptake',
          x: 54,
          y: 702,
          width: 230,
          height: 15,
          fontSize: 15,
          fontName: 'Helvetica-Bold',
        },
        // Body paragraph
        {
          str: 'Alveolar concentration rises rapidly when blood-gas solubility is low during induction.',
          x: 54,
          y: 660,
          width: 480,
          height: 11,
          fontSize: 11,
          fontName: 'Times-Roman',
        },
        {
          str: 'Desflurane and sevoflurane achieve faster equilibration than isoflurane across tissues.',
          x: 54,
          y: 644,
          width: 480,
          height: 11,
          fontSize: 11,
          fontName: 'Times-Roman',
        },
        // Long copyright watermark near bottom (> 42 chars, previously leaked in Reflow!)
        {
          str: 'Downloaded from ClinicalKey for University Hospital © 2024 Elsevier Inc. All rights reserved.',
          x: 54,
          y: 44,
          width: 490,
          height: 8.5,
          fontSize: 8.5,
          fontName: 'Helvetica',
        },
      ],
    },
    [],
    {
      bookTitle: "Miller's Anesthesia",
      topicTitle: 'Inhaled Anesthetics',
    }
  );

  const combined = blocks.map((b) => b.text).join('\n');
  assert.equal(combined.includes("Miller's Anesthesia"), false);
  assert.equal(combined.includes('ClinicalKey'), false);
  assert.equal(combined.includes('412'), false);
  assert.match(combined, /Volatile Anesthetics Uptake/);
  assert.match(combined, /Alveolar concentration rises rapidly/);
});
