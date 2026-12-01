import test from 'node:test';
import assert from 'node:assert/strict';
import { degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber } from 'pdf-lib';
import {
  buildStarterAnesthesiaPdf,
  embedAnnotationsIntoPdf,
  exportAnnotationsAsXfdf,
} from './pdfAnnotationWriter';
import {
  buildScale1ViewportFromBox,
  rawPdfPointToCanonical,
  rawPdfQuadToCanonical,
} from './pdfCoordinateTransform';
import type { PdfAnnotation } from '../types/vade';

test('buildStarterAnesthesiaPdf creates 16-page PDF with real embedded Outlines', async () => {
  const bytes = await buildStarterAnesthesiaPdf();
  assert.ok(bytes.byteLength > 5_000);

  const doc = await PDFDocument.load(bytes);
  assert.equal(doc.getPageCount(), 16);
  const outlines = doc.catalog.lookup(PDFName.of('Outlines'));
  assert.ok(outlines instanceof PDFDict, 'Expected real /Outlines dictionary in PDF catalog');
});

test('embedAnnotationsIntoPdf writes real ISO 32000 /Highlight and /Text annotations that survive reload', async () => {
  const originalBytes = await buildStarterAnesthesiaPdf();
  const sampleAnnotations: PdfAnnotation[] = [
    {
      id: 'ann_1',
      bookId: 'starter',
      pageNumber: 4,
      kind: 'highlight',
      color: 'amber',
      rects: [{ x1: 54, y1: 680, x2: 320, y2: 696 }],
      selectedText: 'Quantitative train-of-four ratio < 0.90',
      noteText: 'Always monitor adductor pollicis quantitatively',
      createdAt: 1_700_000_000_000,
      syncedToPdf: false,
      source: 'vade',
    },
    {
      id: 'ann_2',
      bookId: 'starter',
      pageNumber: 6,
      kind: 'note',
      color: 'sage',
      rects: [{ x1: 100, y1: 520, x2: 120, y2: 540 }],
      noteText: 'Check DLT position via fiberoptic first in OLV hypoxemia',
      createdAt: 1_700_000_001_000,
      syncedToPdf: false,
      source: 'vade',
    },
  ];

  const { bytes: savedBytes, embeddedCount } = await embedAnnotationsIntoPdf(
    originalBytes,
    sampleAnnotations
  );
  assert.equal(embeddedCount, 2);

  // Round-trip reload the saved PDF bytes to verify annotations are genuinely embedded
  const reloaded = await PDFDocument.load(savedBytes);
  const page4 = reloaded.getPages()[3];
  const page6 = reloaded.getPages()[5];

  const annots4 = page4.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  assert.ok(annots4 && annots4.size() === 1, 'Expected 1 /Highlight annotation on page 4');
  const dict4 = annots4.lookup(0, PDFDict);
  assert.equal(dict4.lookup(PDFName.of('Subtype'))?.toString(), '/Highlight');
  assert.ok(dict4.lookup(PDFName.of('QuadPoints')) instanceof PDFArray);

  const annots6 = page6.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  assert.ok(annots6 && annots6.size() === 1, 'Expected 1 /Text annotation on page 6');
  const dict6 = annots6.lookup(0, PDFDict);
  assert.equal(dict6.lookup(PDFName.of('Subtype'))?.toString(), '/Text');
});

test('exportAnnotationsAsXfdf outputs valid XFDF sidecar for 400-500 MB textbook sync', () => {
  const xfdf = exportAnnotationsAsXfdf('Millers_Anesthesia_9e.pdf', [
    {
      id: 'a1',
      bookId: 'miller',
      pageNumber: 512,
      kind: 'highlight',
      color: 'sage',
      rects: [{ x1: 72, y1: 400, x2: 280, y2: 414 }],
      noteText: 'MAC decreases ~6% per decade after age 40',
      createdAt: 1_700_000_000_000,
      syncedToPdf: false,
      source: 'vade',
    },
  ]);

  assert.ok(xfdf.includes('<xfdf xmlns="http://ns.adobe.com/xfdf/"'));
  assert.ok(xfdf.includes('href="Millers_Anesthesia_9e.pdf"'));
  assert.ok(xfdf.includes('page="511"')); // 0-based XFDF page index
  assert.ok(xfdf.includes('MAC decreases ~6% per decade after age 40'));
});

test('embedAnnotationsIntoPdf and exportAnnotationsAsXfdf support /Underline and /Ink annotations', async () => {
  const originalBytes = await buildStarterAnesthesiaPdf();
  const annots: PdfAnnotation[] = [
    {
      id: 'ul_1',
      bookId: 'starter',
      pageNumber: 4,
      kind: 'underline',
      color: 'rose',
      rects: [{ x1: 54, y1: 640, x2: 260, y2: 652 }],
      selectedText: 'Sugammadex 4 mg/kg for deep block',
      createdAt: 1_700_000_002_000,
      syncedToPdf: false,
      source: 'vade',
    },
    {
      id: 'ink_1',
      bookId: 'starter',
      pageNumber: 6,
      kind: 'ink',
      color: 'violet',
      rects: [{ x1: 80, y1: 420, x2: 180, y2: 460 }],
      strokes: [
        [
          { x: 80, y: 420 },
          { x: 130, y: 445 },
          { x: 180, y: 460 },
        ],
      ],
      strokeWidth: 2.5,
      createdAt: 1_700_000_003_000,
      syncedToPdf: false,
      source: 'vade',
    },
  ];

  const { bytes, embeddedCount } = await embedAnnotationsIntoPdf(originalBytes, annots);
  assert.equal(embeddedCount, 2);

  const reloaded = await PDFDocument.load(bytes);
  const annots4 = reloaded.getPages()[3].node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  assert.ok(annots4 && annots4.size() === 1);
  assert.equal(annots4.lookup(0, PDFDict).lookup(PDFName.of('Subtype'))?.toString(), '/Underline');

  const annots6 = reloaded.getPages()[5].node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  assert.ok(annots6 && annots6.size() === 1);
  const inkDict = annots6.lookup(0, PDFDict);
  assert.equal(inkDict.lookup(PDFName.of('Subtype'))?.toString(), '/Ink');
  assert.ok(inkDict.lookup(PDFName.of('InkList')) instanceof PDFArray);

  const xfdf = exportAnnotationsAsXfdf('Starter.pdf', annots);
  assert.ok(xfdf.includes('<underline '));
  assert.ok(xfdf.includes('<ink '));
  assert.ok(xfdf.includes('<gesture>80.00,420.00;130.00,445.00;180.00,460.00</gesture>'));
});

test('embedAnnotationsIntoPdf inverts non-zero /CropBox and /Rotate 90 into raw PDF user-space', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.setCropBox(48, 72, 500, 688);
  page.setRotation(degrees(90));
  const srcBytes = await doc.save();

  const canonicalHighlight = { x1: 120, y1: 210, x2: 340, y2: 226 };
  const canonicalInk = [
    { x: 90, y: 150 },
    { x: 165, y: 185 },
  ];

  const { bytes: outBytes, embeddedCount } = await embedAnnotationsIntoPdf(srcBytes, [
    {
      id: 'rot_hl',
      bookId: 'journal',
      pageNumber: 1,
      kind: 'highlight',
      color: 'amber',
      rects: [canonicalHighlight],
      createdAt: 1_700_000_000_000,
      syncedToPdf: false,
      source: 'vade',
    },
    {
      id: 'rot_ink',
      bookId: 'journal',
      pageNumber: 1,
      kind: 'ink',
      color: 'violet',
      rects: [{ x1: 90, y1: 150, x2: 165, y2: 185 }],
      strokes: [canonicalInk],
      strokeWidth: 2,
      createdAt: 1_700_000_000_001,
      syncedToPdf: false,
      source: 'vade',
    },
  ]);

  assert.equal(embeddedCount, 2);
  const reloaded = await PDFDocument.load(outBytes);
  const p0 = reloaded.getPages()[0];
  const vp = buildScale1ViewportFromBox({ x: 48, y: 72, width: 500, height: 688 }, 90);
  const annots = p0.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  assert.ok(annots && annots.size() === 2);

  // Verify highlight /QuadPoints round-trips back to canonical coordinates
  const hlDict = annots.lookup(0, PDFDict);
  const quadArr = hlDict.lookup(PDFName.of('QuadPoints'), PDFArray);
  const quadNums: number[] = [];
  for (let i = 0; i < quadArr.size(); i++) {
    quadNums.push((quadArr.lookup(i) as PDFNumber).asNumber());
  }
  const roundTripped = rawPdfQuadToCanonical(vp, quadNums);
  assert.ok(Math.abs(roundTripped.x1 - canonicalHighlight.x1) < 1e-3);
  assert.ok(Math.abs(roundTripped.y1 - canonicalHighlight.y1) < 1e-3);
  assert.ok(Math.abs(roundTripped.x2 - canonicalHighlight.x2) < 1e-3);
  assert.ok(Math.abs(roundTripped.y2 - canonicalHighlight.y2) < 1e-3);

  // Verify ink /InkList round-trips back to canonical stroke coordinates
  const inkDict = annots.lookup(1, PDFDict);
  const inkList = inkDict.lookup(PDFName.of('InkList'), PDFArray);
  const strokeArr = inkList.lookup(0, PDFArray);
  const p1 = rawPdfPointToCanonical(
    vp,
    (strokeArr.lookup(0) as PDFNumber).asNumber(),
    (strokeArr.lookup(1) as PDFNumber).asNumber()
  );
  const p2 = rawPdfPointToCanonical(
    vp,
    (strokeArr.lookup(2) as PDFNumber).asNumber(),
    (strokeArr.lookup(3) as PDFNumber).asNumber()
  );
  assert.ok(Math.abs(p1.x - canonicalInk[0].x) < 1e-3);
  assert.ok(Math.abs(p1.y - canonicalInk[0].y) < 1e-3);
  assert.ok(Math.abs(p2.x - canonicalInk[1].x) < 1e-3);
  assert.ok(Math.abs(p2.y - canonicalInk[1].y) < 1e-3);
});

