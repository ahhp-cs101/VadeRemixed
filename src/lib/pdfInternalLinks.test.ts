import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import {
  formatPdfLinkLabel,
  normalizeNamedAction,
  parsePdfDestArray,
  pdfTopYToFraction,
  popJumpHistory,
  projectPdfLinkRectToViewport,
  pushJumpHistory,
  resolveNamedAction,
  sanitizeExternalLinkUrl,
} from './pdfInternalLinks';
import { buildStarterAnesthesiaPdf } from './pdfAnnotationWriter';

test('parsePdfDestArray resolves /XYZ, /FitH, /FitR, and /Fit destinations with exact top Y', async () => {
  const refMap = new Map<string, number>([
    ['ref-12', 11],
    ['ref-4', 3],
  ]);
  const resolveRef = (ref: unknown) => {
    const id = (ref as { id?: string })?.id;
    return id && refMap.has(id) ? refMap.get(id)! : null;
  };

  const xyz = await parsePdfDestArray(
    [{ id: 'ref-12' }, { name: 'XYZ' }, 0, 580, null],
    resolveRef,
    { totalPages: 16, getPageHeight: () => 842 }
  );
  assert.ok(xyz);
  assert.equal(xyz.pageNumber, 12);
  assert.equal(xyz.destTopPdfY, 580);
  assert.ok(xyz.targetYFraction !== undefined && Math.abs(xyz.targetYFraction - (842 - 580) / 842) < 0.001);

  const fitH = await parsePdfDestArray(
    [{ id: 'ref-4' }, { name: 'FitH' }, 421],
    resolveRef,
    { totalPages: 16, getPageHeight: () => 842 }
  );
  assert.ok(fitH);
  assert.equal(fitH.pageNumber, 4);
  assert.equal(fitH.targetYFraction, 0.5);

  const fitR = await parsePdfDestArray(
    [9, { name: 'FitR' }, 40, 200, 500, 631.5],
    resolveRef,
    { totalPages: 16, getPageHeight: () => 842 }
  );
  assert.ok(fitR);
  assert.equal(fitR.pageNumber, 10);
  assert.equal(fitR.targetYFraction, 0.25);

  const fit = await parsePdfDestArray(
    [{ id: 'ref-12' }, { name: 'Fit' }],
    resolveRef,
    { totalPages: 16 }
  );
  assert.deepEqual(fit, { pageNumber: 12 });

  const outOfRange = await parsePdfDestArray([99, { name: 'Fit' }], resolveRef, { totalPages: 16 });
  assert.equal(outOfRange, null);
});

test('pdfTopYToFraction clamps coordinates cleanly within [0, 0.94]', () => {
  assert.equal(pdfTopYToFraction(842, 842), 0);
  assert.equal(pdfTopYToFraction(900, 842), 0);
  assert.equal(pdfTopYToFraction(0, 842), 0.94);
  assert.equal(pdfTopYToFraction(421, 842), 0.5);
  assert.equal(pdfTopYToFraction(undefined, 842), undefined);
});

test('projectPdfLinkRectToViewport flips Y-axis accurately and expands tiny footnote hit boxes', () => {
  const box = projectPdfLinkRectToViewport([54, 680, 541, 702], 595, 842, 595, 842);
  assert.deepEqual(box, { left: 54, top: 140, width: 487, height: 22 });

  // Scaled 2x viewport
  const scaled = projectPdfLinkRectToViewport([50, 700, 150, 720], 500, 800, 1000, 1600);
  assert.deepEqual(scaled, { left: 100, top: 160, width: 200, height: 40 });

  // Tiny 4x4 superscript footnote target expands to minimum 12x12 touch target centered on box
  const tiny = projectPdfLinkRectToViewport([100, 400, 104, 404], 500, 800, 500, 800, 12);
  assert.ok(tiny);
  assert.equal(tiny.width, 12);
  assert.equal(tiny.height, 12);
  assert.equal(tiny.left, 96);
  assert.equal(tiny.top, 392);
});

test('sanitizeExternalLinkUrl permits only https/http/mailto and rejects script/data URLs', () => {
  assert.equal(sanitizeExternalLinkUrl('https://pubmed.ncbi.nlm.nih.gov/12345/'), 'https://pubmed.ncbi.nlm.nih.gov/12345/');
  assert.equal(sanitizeExternalLinkUrl('http://example.org/guideline'), 'http://example.org/guideline');
  assert.equal(sanitizeExternalLinkUrl('mailto:editor@vade.med'), 'mailto:editor@vade.med');
  assert.equal(sanitizeExternalLinkUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeExternalLinkUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeExternalLinkUrl('vbscript:msgbox(1)'), null);
  assert.equal(sanitizeExternalLinkUrl('file:///etc/passwd'), null);
  assert.equal(sanitizeExternalLinkUrl('not-a-url'), null);
});

test('named actions and jump-back history stack work predictably', () => {
  assert.equal(normalizeNamedAction('NextPage'), 'NextPage');
  assert.equal(normalizeNamedAction('/GoBack'), 'GoBack');
  assert.equal(normalizeNamedAction('JavaScript'), null);

  assert.deepEqual(resolveNamedAction('FirstPage', 7, 16), { type: 'page', pageNumber: 1 });
  assert.deepEqual(resolveNamedAction('PrevPage', 1, 16), { type: 'page', pageNumber: 1 });
  assert.deepEqual(resolveNamedAction('NextPage', 7, 16), { type: 'page', pageNumber: 8 });
  assert.deepEqual(resolveNamedAction('LastPage', 7, 16), { type: 'page', pageNumber: 16 });
  assert.deepEqual(resolveNamedAction('GoBack', 7, 16), { type: 'back' });

  let stack = pushJumpHistory([], { pageNumber: 3, scrollTop: 120, scrollLeft: 0 });
  // Duplicate near-identical jump is deduplicated
  stack = pushJumpHistory(stack, { pageNumber: 3, scrollTop: 130, scrollLeft: 0 });
  assert.equal(stack.length, 1);

  stack = pushJumpHistory(stack, { pageNumber: 12, scrollTop: 340, scrollLeft: 0 });
  assert.equal(stack.length, 2);

  const popped1 = popJumpHistory(stack);
  assert.equal(popped1.entry?.pageNumber, 12);
  assert.equal(popped1.entry?.scrollTop, 340);

  const popped2 = popJumpHistory(popped1.nextStack);
  assert.equal(popped2.entry?.pageNumber, 3);
  assert.equal(popped2.nextStack.length, 0);

  assert.equal(formatPdfLinkLabel({ kind: 'internal', targetPage: 12 }), 'Jump to page 12');
  assert.equal(
    formatPdfLinkLabel({ kind: 'external', url: 'https://pubmed.ncbi.nlm.nih.gov/12345/' }),
    'Open external link (pubmed.ncbi.nlm.nih.gov)'
  );
});

test('buildStarterAnesthesiaPdf embeds real clickable /Link annotations on TOC, Chapter 1 cross-ref, and Subject Index', async () => {
  const bytes = await buildStarterAnesthesiaPdf();
  const doc = await PDFDocument.load(bytes);
  const pages = doc.getPages();

  // Page 3 (Table of Contents): 9 clickable internal /Link annotations
  const tocAnnots = pages[2].node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  assert.ok(tocAnnots && tocAnnots.size() >= 9, `Expected >= 9 /Link annotations on TOC page 3, got ${tocAnnots?.size() ?? 0}`);
  for (let i = 0; i < tocAnnots.size(); i++) {
    const linkDict: PDFDict = tocAnnots.lookup(i, PDFDict);
    assert.equal(linkDict.lookup(PDFName.of('Subtype'))?.toString(), '/Link');
    assert.ok(linkDict.lookup(PDFName.of('Dest')) instanceof PDFArray);
  }

  // Page 5 (Chapter 1 second page): inline cross-reference link to Malignant Hyperthermia (p. 12) with /XYZ
  const ch1Annots = pages[4].node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  assert.ok(ch1Annots && ch1Annots.size() >= 1, 'Expected inline cross-reference /Link on page 5');
  const firstLink: PDFDict = ch1Annots.lookup(0, PDFDict);
  assert.equal(firstLink.lookup(PDFName.of('Subtype'))?.toString(), '/Link');
  const dest: PDFArray = firstLink.lookup(PDFName.of('Dest'), PDFArray);
  assert.equal(dest.get(1)?.toString(), '/XYZ');

  // Page 16 (Subject Index): clickable index links
  const idxAnnots = pages[15].node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  assert.ok(idxAnnots && idxAnnots.size() >= 5, 'Expected clickable /Link annotations in Subject Index on page 16');
});
