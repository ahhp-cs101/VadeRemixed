import test from 'node:test';
import assert from 'node:assert/strict';
import { extractTextForPdfRects, type PositionedPdfTextItem } from './pdfTextExtract';

const SAMPLE_ITEMS: PositionedPdfTextItem[] = [
  // Line 1 (higher y in PDF coordinates)
  { str: 'Administer', x1: 50, y1: 700, x2: 110, y2: 712 },
  { str: 'dantrolene', x1: 114, y1: 700, x2: 174, y2: 712 },
  { str: '2.5 mg/kg IV', x1: 178, y1: 700, x2: 255, y2: 712 },
  // Line 2
  { str: 'rapid push for', x1: 50, y1: 682, x2: 130, y2: 694 },
  { str: 'malignant hyper-', x1: 134, y1: 682, x2: 230, y2: 694 },
  // Line 3
  { str: 'thermia crisis.', x1: 50, y1: 664, x2: 140, y2: 676 },
  // Unrelated footer
  { str: 'Page 12', x1: 500, y1: 40, x2: 540, y2: 50 },
];

test('extractTextForPdfRects extracts single-line and multi-line passages in reading order', () => {
  const singleLine = extractTextForPdfRects(SAMPLE_ITEMS, [
    { x1: 112, y1: 699, x2: 256, y2: 713 },
  ]);
  assert.equal(singleLine, 'dantrolene 2.5 mg/kg IV');

  const multiLine = extractTextForPdfRects(SAMPLE_ITEMS, [
    { x1: 48, y1: 662, x2: 260, y2: 714 },
  ]);
  assert.equal(
    multiLine,
    'Administer dantrolene 2.5 mg/kg IV rapid push for malignant hyperthermia crisis.'
  );
});

test('extractTextForPdfRects returns empty string when rectangle misses text', () => {
  assert.equal(
    extractTextForPdfRects(SAMPLE_ITEMS, [{ x1: 300, y1: 300, x2: 400, y2: 320 }]),
    ''
  );
});
