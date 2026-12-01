import {
  PDFArray,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFRef,
  PDFString,
  StandardFonts,
  rgb,
} from 'pdf-lib';
import type { HighlightColor, PdfAnnotation } from '../types/vade';
import { computeInkStrokeBounds, normalizeHighlightRects } from './annotationGeometry';
import {
  buildScale1ViewportFromBox,
  canonicalRectToRawPdfQuad,
  canonicalRectToRawPdfRect,
  canonicalStrokeToRawPdf,
} from './pdfCoordinateTransform';

const HIGHLIGHT_RGB: Record<HighlightColor, [number, number, number]> = {
  amber: [0.97, 0.85, 0.30],
  sage: [0.49, 0.88, 0.71],
  slate: [0.49, 0.77, 0.97],
  rose: [0.99, 0.64, 0.69],
  violet: [0.77, 0.71, 0.99],
  peach: [0.99, 0.73, 0.45],
};

function formatPdfDate(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `D:${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(
    d.getUTCHours()
  )}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

/**
 * Embeds Vade highlights, underlines, freehand ink strokes, and sticky notes directly into
 * an existing PDF binary as standard ISO 32000-1 /Annot dictionaries (/Highlight, /Underline,
 * /Ink with /InkList, and /Text). Preserves all pre-existing annotations (e.g. Xodo, Adobe).
 */
export async function embedAnnotationsIntoPdf(
  pdfBytes: Uint8Array,
  annotations: PdfAnnotation[]
): Promise<{ bytes: Uint8Array; embeddedCount: number }> {
  const pdfDoc = await PDFDocument.load(pdfBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });

  const pending = annotations.filter((a) => a.source === 'vade' && !a.syncedToPdf);
  if (pending.length === 0) {
    return { bytes: pdfBytes, embeddedCount: 0 };
  }

  const pages = pdfDoc.getPages();
  let embeddedCount = 0;

  for (const ann of pending) {
    const pageIndex = ann.pageNumber - 1;
    if (pageIndex < 0 || pageIndex >= pages.length) continue;
    const page = pages[pageIndex];
    const [r, g, b] = HIGHLIGHT_RGB[ann.color] ?? HIGHLIGHT_RGB.amber;

    // Resolve the page's effective CropBox (falling back to MediaBox) and /Rotate angle so
    // canonical Vade coordinates invert cleanly into raw PDF user space for external readers.
    const rawCropBox =
      typeof page.getCropBox === 'function' ? page.getCropBox() : page.getMediaBox();
    const rawRotation =
      typeof page.getRotation === 'function' ? page.getRotation().angle : 0;
    const pageViewport = buildScale1ViewportFromBox(rawCropBox, rawRotation);

    const colorArray = pdfDoc.context.obj([
      PDFNumber.of(r),
      PDFNumber.of(g),
      PDFNumber.of(b),
    ]);

    const contentsText = ann.noteText?.trim() || ann.selectedText?.trim() || '';
    let annotDict;

    if (ann.kind === 'ink') {
      const validStrokes = (ann.strokes ?? []).filter((s) => s.length >= 2);
      if (validStrokes.length === 0) continue;

      const rawStrokes = validStrokes.map((stroke) =>
        canonicalStrokeToRawPdf(pageViewport, stroke)
      );
      const rawBounds = computeInkStrokeBounds(
        rawStrokes,
        Math.max(2, ann.strokeWidth ?? 2)
      );
      if (!rawBounds) continue;

      const inkListArray = pdfDoc.context.obj(
        rawStrokes.map((stroke) =>
          pdfDoc.context.obj(
            stroke.flatMap((pt) => [
              PDFNumber.of(Number(pt.x.toFixed(2))),
              PDFNumber.of(Number(pt.y.toFixed(2))),
            ])
          )
        )
      );

      annotDict = pdfDoc.context.obj({
        Type: PDFName.of('Annot'),
        Subtype: PDFName.of('Ink'),
        Rect: pdfDoc.context.obj([
          PDFNumber.of(Number(rawBounds.x1.toFixed(2))),
          PDFNumber.of(Number(rawBounds.y1.toFixed(2))),
          PDFNumber.of(Number(rawBounds.x2.toFixed(2))),
          PDFNumber.of(Number(rawBounds.y2.toFixed(2))),
        ]),
        InkList: inkListArray,
        C: colorArray,
        CA: PDFNumber.of(0.95),
        BS: pdfDoc.context.obj({
          W: PDFNumber.of(Number((ann.strokeWidth ?? 2.0).toFixed(2))),
          S: PDFName.of('S'),
        }),
        Contents: PDFHexString.fromText(contentsText || 'Freehand clinical ink'),
        T: PDFString.of('Vade'),
        M: PDFString.of(formatPdfDate(ann.createdAt)),
        F: PDFNumber.of(4),
      });
    } else {
      const normalizedRects =
        ann.kind === 'highlight' || ann.kind === 'underline'
          ? normalizeHighlightRects(ann.rects)
          : ann.rects;
      if (normalizedRects.length === 0) continue;

      if (ann.kind === 'note') {
        const anchor = normalizedRects[0];
        const anchorBox = {
          x1: Math.min(anchor.x1, anchor.x2),
          y1: Math.min(anchor.y1, anchor.y2),
          x2: Math.min(anchor.x1, anchor.x2) + 20,
          y2: Math.min(anchor.y1, anchor.y2) + 20,
        };
        const [rx1, ry1, rx2, ry2] = canonicalRectToRawPdfRect(pageViewport, anchorBox);
        annotDict = pdfDoc.context.obj({
          Type: PDFName.of('Annot'),
          Subtype: PDFName.of('Text'),
          Rect: pdfDoc.context.obj([
            PDFNumber.of(Number(rx1.toFixed(2))),
            PDFNumber.of(Number(ry1.toFixed(2))),
            PDFNumber.of(Number(rx2.toFixed(2))),
            PDFNumber.of(Number(ry2.toFixed(2))),
          ]),
          Name: PDFName.of('Comment'),
          C: colorArray,
          Contents: PDFHexString.fromText(contentsText || 'Clinical note'),
          T: PDFString.of('Vade'),
          M: PDFString.of(formatPdfDate(ann.createdAt)),
          F: PDFNumber.of(4), // Print flag
        });
      } else {
        // ISO 32000-1 QuadPoints: 8 numbers per quad in raw PDF space (CropBox + /Rotate inverted)
        const quadNumbers: PDFNumber[] = [];
        let minRawX = Infinity;
        let minRawY = Infinity;
        let maxRawX = -Infinity;
        let maxRawY = -Infinity;

        for (const rc of normalizedRects) {
          const q = canonicalRectToRawPdfQuad(pageViewport, rc);
          for (let qi = 0; qi < 8; qi += 2) {
            const qx = Number(q[qi].toFixed(2));
            const qy = Number(q[qi + 1].toFixed(2));
            if (qx < minRawX) minRawX = qx;
            if (qx > maxRawX) maxRawX = qx;
            if (qy < minRawY) minRawY = qy;
            if (qy > maxRawY) maxRawY = qy;
            quadNumbers.push(PDFNumber.of(qx), PDFNumber.of(qy));
          }
        }

        const rectArray = pdfDoc.context.obj([
          PDFNumber.of(Number(minRawX.toFixed(2))),
          PDFNumber.of(Number(minRawY.toFixed(2))),
          PDFNumber.of(Number(maxRawX.toFixed(2))),
          PDFNumber.of(Number(maxRawY.toFixed(2))),
        ]);

        const isUnderline = ann.kind === 'underline';
        annotDict = pdfDoc.context.obj({
          Type: PDFName.of('Annot'),
          Subtype: PDFName.of(isUnderline ? 'Underline' : 'Highlight'),
          Rect: rectArray,
          QuadPoints: pdfDoc.context.obj(quadNumbers),
          C: colorArray,
          CA: PDFNumber.of(isUnderline ? 0.92 : 0.42),
          Contents: PDFHexString.fromText(contentsText),
          T: PDFString.of('Vade'),
          M: PDFString.of(formatPdfDate(ann.createdAt)),
          F: PDFNumber.of(4),
        });
      }
    }

    const annotRef = pdfDoc.context.register(annotDict);
    const existingAnnots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (existingAnnots) {
      existingAnnots.push(annotRef);
    } else {
      page.node.set(PDFName.of('Annots'), pdfDoc.context.obj([annotRef]));
    }
    embeddedCount += 1;
  }

  // useObjectStreams: false preserves compatibility with Xodo, Preview, and lowers memory overhead
  const savedBytes = await pdfDoc.save({ useObjectStreams: false });
  return { bytes: savedBytes, embeddedCount };
}

export interface PdfMetadataPatch {
  title: string;
  authors?: string[];
  edition?: string;
  publisher?: string;
  publishYear?: number;
  isbn?: string;
  overview?: string;
  rotationTags?: string[];
}

/**
 * Embeds corrected bibliographic metadata directly into an existing PDF's ISO 32000-1
 * /Info dictionary (Title, Author, Subject, Keywords, ModificationDate) while preserving
 * all pages, bookmarks, internal hyperlinks, and existing annotations intact.
 */
export async function embedMetadataIntoPdf(
  pdfBytes: Uint8Array,
  metadata: PdfMetadataPatch
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(pdfBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });

  const cleanTitle = metadata.title.trim();
  if (cleanTitle) {
    pdfDoc.setTitle(cleanTitle);
  }

  const authorString = (metadata.authors ?? [])
    .map((a) => a.trim())
    .filter(Boolean)
    .join(', ');
  pdfDoc.setAuthor(authorString);

  const subjectParts = [
    metadata.edition?.trim() || null,
    metadata.publisher?.trim() || null,
    metadata.publishYear ? String(metadata.publishYear) : null,
    metadata.isbn?.trim() ? `ISBN ${metadata.isbn.trim()}` : null,
    metadata.overview?.trim() || null,
  ].filter((part): part is string => Boolean(part));
  pdfDoc.setSubject(subjectParts.join(' · '));

  const keywords = [
    ...(metadata.rotationTags ?? []).map((t) => t.trim()).filter(Boolean),
    ...(metadata.isbn?.trim() ? [`ISBN:${metadata.isbn.trim()}`] : []),
  ];
  pdfDoc.setKeywords(keywords);
  pdfDoc.setModificationDate(new Date());

  return pdfDoc.save({ useObjectStreams: false });
}

export function buildFixedMetadataPdfFileName(title: string, fallbackFileName?: string): string {
  const cleaned = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
  if (cleaned) {
    return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`;
  }
  const fallback = (fallbackFileName || 'textbook.pdf').replace(/\.pdf$/i, '').trim();
  return `${fallback || 'textbook'} - metadata fixed.pdf`;
}

export function triggerWebPdfDownload(fileName: string, pdfBytes: Uint8Array): void {
  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);
  const blob = new Blob([copy.buffer], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 15_000);
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function rgbToHex(color: HighlightColor): string {
  const [r, g, b] = HIGHLIGHT_RGB[color] ?? HIGHLIGHT_RGB.amber;
  const h = (v: number) => Math.round(v * 255).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

/**
 * Generates an Adobe / Xodo standards-compliant XFDF sidecar annotation file.
 * Supports Highlight, Underline, Ink (freehand strokes), and Text notes.
 */
export function exportAnnotationsAsXfdf(
  bookFileName: string,
  annotations: PdfAnnotation[]
): string {
  const items = annotations
    .filter((a) => a.source === 'vade' && (a.rects.length > 0 || (a.strokes?.length ?? 0) > 0))
    .map((ann) => {
      const page0 = Math.max(0, ann.pageNumber - 1);
      const hex = rgbToHex(ann.color);
      const contents = escapeXml(ann.noteText?.trim() || ann.selectedText?.trim() || '');
      const dateStr = formatPdfDate(ann.createdAt);

      if (ann.kind === 'ink' && ann.strokes && ann.strokes.length > 0) {
        const bounds = computeInkStrokeBounds(ann.strokes, ann.strokeWidth ?? 2) ?? ann.rects[0];
        if (!bounds) return '';
        const rect = `${bounds.x1.toFixed(2)},${bounds.y1.toFixed(2)},${bounds.x2.toFixed(2)},${bounds.y2.toFixed(2)}`;
        const width = (ann.strokeWidth ?? 2).toFixed(2);
        const gestures = ann.strokes
          .filter((s) => s.length >= 2)
          .map(
            (s) =>
              `<gesture>${s.map((pt) => `${pt.x.toFixed(2)},${pt.y.toFixed(2)}`).join(';')}</gesture>`
          )
          .join('');
        return `    <ink page="${page0}" rect="${rect}" color="${hex}" width="${width}" opacity="0.95" title="Vade" date="${dateStr}"><inklist>${gestures}</inklist><contents>${contents}</contents></ink>`;
      }

      const normalizedRects =
        ann.kind === 'highlight' || ann.kind === 'underline'
          ? normalizeHighlightRects(ann.rects)
          : ann.rects;
      if (normalizedRects.length === 0) return '';

      const minX = Math.min(...normalizedRects.map((rc) => Math.min(rc.x1, rc.x2)));
      const minY = Math.min(...normalizedRects.map((rc) => Math.min(rc.y1, rc.y2)));
      const maxX = Math.max(...normalizedRects.map((rc) => Math.max(rc.x1, rc.x2)));
      const maxY = Math.max(...normalizedRects.map((rc) => Math.max(rc.y1, rc.y2)));
      const rect = `${minX.toFixed(2)},${minY.toFixed(2)},${maxX.toFixed(2)},${maxY.toFixed(2)}`;

      if (ann.kind === 'note') {
        return `    <text page="${page0}" rect="${rect}" color="${hex}" title="Vade" icon="Comment" date="${dateStr}"><contents>${contents}</contents></text>`;
      }

      const coords = normalizedRects
        .map((rc) => {
          const xl = Math.min(rc.x1, rc.x2).toFixed(2);
          const xr = Math.max(rc.x1, rc.x2).toFixed(2);
          const yb = Math.min(rc.y1, rc.y2).toFixed(2);
          const yt = Math.max(rc.y1, rc.y2).toFixed(2);
          return `${xl},${yt},${xr},${yt},${xl},${yb},${xr},${yb}`;
        })
        .join(',');

      const tag = ann.kind === 'underline' ? 'underline' : 'highlight';
      const opacity = ann.kind === 'underline' ? '0.92' : '0.42';
      return `    <${tag} page="${page0}" rect="${rect}" coords="${coords}" color="${hex}" opacity="${opacity}" title="Vade" date="${dateStr}"><contents>${contents}</contents></${tag}>`;
    })
    .filter(Boolean)
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">
  <f href="${escapeXml(bookFileName)}"/>
  <annots>
${items}
  </annots>
</xfdf>
`;
}

interface OutlineSpec {
  title: string;
  pageIndex: number; // 0-based
}

/**
 * Adds a real ISO PDF Outline (Bookmark tree) to a generated pdf-lib document.
 */
function attachPdfOutlines(pdfDoc: PDFDocument, items: OutlineSpec[]) {
  if (items.length === 0) return;
  const pages = pdfDoc.getPages();
  const outlinesRef = pdfDoc.context.nextRef();
  const itemRefs: PDFRef[] = items.map(() => pdfDoc.context.nextRef());

  items.forEach((item, idx) => {
    const pageRef = pages[item.pageIndex].ref;
    const dictObj: {
      Title: PDFHexString;
      Parent: PDFRef;
      Dest: PDFArray;
      Prev?: PDFRef;
      Next?: PDFRef;
    } = {
      Title: PDFHexString.fromText(item.title),
      Parent: outlinesRef,
      Dest: pdfDoc.context.obj([pageRef, PDFName.of('Fit')]),
    };
    if (idx > 0) dictObj.Prev = itemRefs[idx - 1];
    if (idx < items.length - 1) dictObj.Next = itemRefs[idx + 1];
    pdfDoc.context.assign(itemRefs[idx], pdfDoc.context.obj(dictObj));
  });

  const outlinesDict = pdfDoc.context.obj({
    Type: PDFName.of('Outlines'),
    First: itemRefs[0],
    Last: itemRefs[itemRefs.length - 1],
    Count: PDFNumber.of(items.length),
  });
  pdfDoc.context.assign(outlinesRef, outlinesDict);
  pdfDoc.catalog.set(PDFName.of('Outlines'), outlinesRef);
}

/**
 * Attaches a standards-compliant ISO 32000-1 internal /Link annotation pointing to a target page
 * (optionally with an explicit /XYZ top Y-coordinate for mid-page landing).
 */
function attachInternalLinkAnnot(
  pdfDoc: PDFDocument,
  sourcePage: ReturnType<PDFDocument['addPage']>,
  targetPage: ReturnType<PDFDocument['addPage']>,
  rect: [number, number, number, number],
  destTopY?: number
) {
  const destArray =
    typeof destTopY === 'number'
      ? pdfDoc.context.obj([
          targetPage.ref,
          PDFName.of('XYZ'),
          PDFNull,
          PDFNumber.of(Number(destTopY.toFixed(2))),
          PDFNull,
        ])
      : pdfDoc.context.obj([targetPage.ref, PDFName.of('Fit')]);

  const linkDict = pdfDoc.context.obj({
    Type: PDFName.of('Annot'),
    Subtype: PDFName.of('Link'),
    Rect: pdfDoc.context.obj([
      PDFNumber.of(Number(rect[0].toFixed(2))),
      PDFNumber.of(Number(rect[1].toFixed(2))),
      PDFNumber.of(Number(rect[2].toFixed(2))),
      PDFNumber.of(Number(rect[3].toFixed(2))),
    ]),
    Border: pdfDoc.context.obj([PDFNumber.of(0), PDFNumber.of(0), PDFNumber.of(0)]),
    Dest: destArray,
  });

  const linkRef = pdfDoc.context.register(linkDict);
  const existingAnnots = sourcePage.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (existingAnnots) {
    existingAnnots.push(linkRef);
  } else {
    sourcePage.node.set(PDFName.of('Annots'), pdfDoc.context.obj([linkRef]));
  }
}

function wrapText(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    if ((current + ' ' + w).trim().length <= maxChars) {
      current = (current + ' ' + w).trim();
    } else {
      if (current) lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Generates a realistic 16-page Anesthesia & Critical Care reference PDF with:
 * - Real embedded PDF Outline bookmarks
 * - Front matter (Cover, Copyright, Preface, Table of Contents) to demonstrate automatic quarantine
 * - 6 clinical study sections with vector diagrams and dosing tables
 * - Back matter (References & Subject Index) to demonstrate automatic quarantine
 */
export async function buildStarterAnesthesiaPdf(): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle('Clinical Compendium of Anesthesia & Critical Care');
  pdfDoc.setAuthor('Vade Editorial Reference');

  const serif = await pdfDoc.embedFont(StandardFonts.TimesRoman);
  const serifBold = await pdfDoc.embedFont(StandardFonts.TimesRomanBold);
  const sans = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const sansBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const ink = rgb(0.08, 0.11, 0.14);
  const muted = rgb(0.36, 0.42, 0.47);
  const teal = rgb(0.12, 0.30, 0.27);
  const lineCol = rgb(0.84, 0.87, 0.89);
  const tintBg = rgb(0.95, 0.97, 0.96);

  const W = 595;
  const H = 842;

  function addPageWithHeader(runningTitle: string, pageNum: number) {
    const page = pdfDoc.addPage([W, H]);
    page.drawText(runningTitle, { x: 54, y: H - 40, size: 8.5, font: sans, color: muted });
    page.drawText(`${pageNum}`, { x: W - 66, y: H - 40, size: 8.5, font: sansBold, color: muted });
    page.drawLine({ start: { x: 54, y: H - 48 }, end: { x: W - 54, y: H - 48 }, thickness: 0.6, color: lineCol });
    return page;
  }

  function drawParagraphs(
    page: ReturnType<PDFDocument['addPage']>,
    startY: number,
    paragraphs: string[],
    font = serif,
    size = 11.2,
    lineHeight = 16.5,
    maxChars = 84
  ): number {
    let y = startY;
    for (const para of paragraphs) {
      const lines = wrapText(para, maxChars);
      for (const line of lines) {
        page.drawText(line, { x: 54, y, size, font, color: ink });
        y -= lineHeight;
      }
      y -= 8;
    }
    return y;
  }

  // Page 1: Cover (Front Matter -> should be quarantined)
  const p1 = pdfDoc.addPage([W, H]);
  p1.drawRectangle({ x: 0, y: 0, width: W, height: H, color: rgb(0.97, 0.98, 0.98) });
  p1.drawRectangle({ x: 54, y: 510, width: 56, height: 4, color: teal });
  p1.drawText('CLINICAL COMPENDIUM OF', { x: 54, y: 590, size: 12, font: sansBold, color: teal });
  p1.drawText('Anesthesia &', { x: 54, y: 545, size: 34, font: serifBold, color: ink });
  p1.drawText('Critical Care', { x: 54, y: 505, size: 34, font: serifBold, color: ink });
  p1.drawText('Starter Reference Monograph · 16 Pages', { x: 54, y: 460, size: 11, font: sans, color: muted });
  p1.drawText('ISBN 978-0-00-000001-0 · All rights reserved · Copyright 2026', { x: 54, y: 92, size: 9, font: sans, color: muted });

  // Page 2: Preface (Front Matter -> should be quarantined)
  const p2 = addPageWithHeader('Preface', 2);
  p2.drawText('Preface', { x: 54, y: H - 94, size: 22, font: serifBold, color: ink });
  drawParagraphs(p2, H - 130, [
    'This starter reference volume is bundled offline inside Vade so you can immediately evaluate distraction-free textbook reading, native PDF highlighting, diagram snipping, and spaced active recall before importing your full personal library.',
    'Notice that this Preface, the Cover page, the Table of Contents on page 3, the References on page 15, and the Subject Index on page 16 are all present in the PDF outline—and are automatically quarantined by Vade so they are never suggested as Today\'s Read.',
  ]);

  // Page 3: Table of Contents (Front Matter -> should be quarantined)
  const p3 = addPageWithHeader('Table of Contents', 3);
  p3.drawText('Table of Contents', { x: 54, y: H - 94, size: 22, font: serifBold, color: ink });
  const tocEntries: { text: string; targetPageIndex: number; y: number }[] = [
    { text: 'Preface ............................................................................. 2', targetPageIndex: 1, y: 0 },
    { text: '1. Neuromuscular Blockade & Sugammadex Reversal ..................................... 4', targetPageIndex: 3, y: 0 },
    { text: '2. One-Lung Ventilation & Hypoxemia Management ...................................... 6', targetPageIndex: 5, y: 0 },
    { text: '3. Vasopressors & Inotropes in Septic Shock ......................................... 8', targetPageIndex: 7, y: 0 },
    { text: '4. Difficult Airway & The Vortex Approach .......................................... 10', targetPageIndex: 9, y: 0 },
    { text: '5. Malignant Hyperthermia Crisis Protocol .......................................... 12', targetPageIndex: 11, y: 0 },
    { text: '6. Acid-Base & Strong Ion Difference in the ICU .................................... 14', targetPageIndex: 13, y: 0 },
    { text: 'References ......................................................................... 15', targetPageIndex: 14, y: 0 },
    { text: 'Subject Index ...................................................................... 16', targetPageIndex: 15, y: 0 },
  ];
  let tocY = H - 136;
  for (const row of tocEntries) {
    row.y = tocY;
    p3.drawText(row.text, { x: 54, y: tocY, size: 10.5, font: sans, color: ink });
    tocY -= 24;
  }

  // Pages 4-5: Chapter 1 - Neuromuscular Blockade & Sugammadex Reversal
  const p4 = addPageWithHeader('Chapter 1 · Neuromuscular Blockade', 4);
  p4.drawText('Chapter 1', { x: 54, y: H - 86, size: 10, font: sansBold, color: teal });
  p4.drawText('Neuromuscular Blockade & Sugammadex Reversal', { x: 54, y: H - 114, size: 19, font: serifBold, color: ink });
  let y4 = drawParagraphs(p4, H - 150, [
    'Residual neuromuscular blockade (defined as a quantitative train-of-four ratio < 0.90 at the adductor pollicis) remains one of the most frequent preventable causes of postoperative respiratory failure, silent aspiration, and impaired hypoxic ventilatory drive in the PACU.',
    'Quantitative monitoring (electromyography or calibrated acceleromyography) is strongly favored over qualitative peripheral nerve stimulation because visual and tactile fade detection reliably fails once the TOF ratio exceeds 0.40.',
    'Sugammadex is a modified gamma-cyclodextrin engineered to encapsulate aminosteroid neuromuscular blocking agents (rocuronium > vecuronium >> pancuronium) in a 1:1 molar complex within plasma, creating a steep concentration gradient that draws drug away from the neuromuscular junction.',
  ]);
  // Dosing box
  p4.drawRectangle({ x: 54, y: y4 - 132, width: W - 108, height: 122, color: tintBg, borderColor: lineCol, borderWidth: 0.8 });
  p4.drawText('Table 1-1. Sugammadex Dosing by Depth of Block', { x: 68, y: y4 - 28, size: 10, font: sansBold, color: teal });
  const nmbaRows = [
    ['Moderate Block (TOF >= 2 twitches)', '2 mg/kg IV (actual body weight)'],
    ['Deep Block (PTC >= 1, TOF = 0)', '4 mg/kg IV'],
    ['Immediate Rescue (3 min post 1.2 mg/kg Roc)', '16 mg/kg IV'],
    ['Severe Renal Impairment (CrCl < 30 mL/min)', 'Avoid routine use; complex clearance prolonged'],
  ];
  let rowY = y4 - 52;
  for (const [k, v] of nmbaRows) {
    p4.drawText(k, { x: 68, y: rowY, size: 9.5, font: sansBold, color: ink });
    p4.drawText(v, { x: 310, y: rowY, size: 9.5, font: sans, color: ink });
    rowY -= 20;
  }

  const p5 = addPageWithHeader('Chapter 1 · Neuromuscular Blockade', 5);
  p5.drawText('Neostigmine Ceiling Effect & Clinical Pitfalls', { x: 54, y: H - 88, size: 14, font: serifBold, color: ink });
  const y5 = drawParagraphs(p5, H - 118, [
    'Anticholinesterases such as neostigmine inhibit acetylcholinesterase to increase synaptic acetylcholine, but they exhibit a strict ceiling effect: once acetylcholinesterase inhibition approaches 100%, higher doses (above 50–70 mcg/kg) do not accelerate recovery and may paradoxically induce depolarizing weakness.',
    'Crucially, neostigmine should never be administered until at least 2—and ideally 4—twitches are present on TOF stimulation. Giving neostigmine during deep blockade leaves patients vulnerable to prolonged weakness and cholinergic side effects.',
    'Special consideration for sugammadex: patients taking hormonal contraceptives must use a non-hormonal backup method for 7 days following sugammadex administration due to transient progesterone binding, equivalent to one missed oral contraceptive dose.',
  ]);
  const ch1CrossRefY = y5 - 32;
  p5.drawRectangle({ x: 54, y: ch1CrossRefY - 34, width: W - 108, height: 56, color: tintBg, borderColor: lineCol, borderWidth: 0.8 });
  p5.drawText('Cross-reference: See Chapter 5 · Malignant Hyperthermia Crisis Protocol (p. 12)', {
    x: 68,
    y: ch1CrossRefY + 4,
    size: 10,
    font: sansBold,
    color: teal,
  });
  p5.drawText('Return to Table of Contents (p. 3)', {
    x: 68,
    y: ch1CrossRefY - 18,
    size: 9.5,
    font: sans,
    color: teal,
  });

  // Pages 6-7: Chapter 2 - One-Lung Ventilation & Hypoxemia
  const p6 = addPageWithHeader('Chapter 2 · Thoracic Anesthesia', 6);
  p6.drawText('Chapter 2', { x: 54, y: H - 86, size: 10, font: sansBold, color: teal });
  p6.drawText('One-Lung Ventilation & Hypoxemia Management', { x: 54, y: H - 114, size: 19, font: serifBold, color: ink });
  let y6 = drawParagraphs(p6, H - 150, [
    'During lateral decubitus one-lung ventilation (OLV), gravitational redistribution increases perfusion to the dependent ventilated lung, while hypoxic pulmonary vasoconstriction (HPV) diverts roughly 40–50% of blood flow away from the non-dependent collapsed lung to limit right-to-left transpulmonary shunt.',
    'HPV exhibits a biphasic response: an initial rapid phase peaking at 15–30 minutes and a secondary sustained phase peaking around 2 hours. Volatile anesthetics above 1.0 MAC blunt HPV in a dose-dependent manner, whereas propofol-based TIVA preserves HPV.',
  ]);
  // Vector Clinical Flowchart Diagram (perfect for testing Diagram Snip!)
  p6.drawRectangle({ x: 54, y: y6 - 230, width: W - 108, height: 220, color: tintBg, borderColor: lineCol, borderWidth: 0.8 });
  p6.drawText('Figure 2-1. Stepwise Algorithm for Hypoxemia During One-Lung Ventilation', { x: 68, y: y6 - 26, size: 10, font: sansBold, color: teal });
  const boxes = [
    { label: '1. FiO2 -> 1.0 & Confirm DLT Position via Fiberoptic Bronchoscopy', y: y6 - 68 },
    { label: '2. Recruit Dependent Lung & Titrate PEEP (5-10 cmH2O)', y: y6 - 114 },
    { label: '3. Apply CPAP (5 cmH2O, O2) to Non-Dependent Operative Lung', y: y6 - 160 },
    { label: '4. Intermittent Two-Lung Ventilation or PA Clamping if Refractory', y: y6 - 206 },
  ];
  boxes.forEach((b, i) => {
    p6.drawRectangle({ x: 82, y: b.y, width: W - 164, height: 28, color: rgb(1, 1, 1), borderColor: teal, borderWidth: 0.9 });
    p6.drawText(b.label, { x: 94, y: b.y + 10, size: 9.2, font: sansBold, color: ink });
    if (i < boxes.length - 1) {
      p6.drawLine({ start: { x: W / 2, y: b.y }, end: { x: W / 2, y: b.y - 18 }, thickness: 1.2, color: teal });
    }
  });

  const p7 = addPageWithHeader('Chapter 2 · Thoracic Anesthesia', 7);
  p7.drawText('Lung-Protective OLV Ventilator Targets', { x: 54, y: H - 88, size: 14, font: serifBold, color: ink });
  drawParagraphs(p7, H - 118, [
    'Modern thoracic anesthesia applies lung-protective ventilation during OLV: tidal volume 4–6 mL/kg predicted body weight (PBW), individualized PEEP to minimize driving pressure (< 15 cmH2O), plateau pressure kept below 25–30 cmH2O, and permissive hypercapnia (PaCO2 45–55 mmHg) provided pH remains > 7.25 and pulmonary hypertension is absent.',
    'The single most common reversible cause of sudden desaturation after lateral positioning is double-lumen tube (DLT) migration—particularly advancement into the left mainstem or occlusion of the right upper lobe bronchus. Always verify depth fiberoptically before escalating maneuvers.',
  ]);

  // Pages 8-9: Chapter 3 - Vasopressors & Inotropes in Septic Shock
  const p8 = addPageWithHeader('Chapter 3 · Critical Care Hemodynamics', 8);
  p8.drawText('Chapter 3', { x: 54, y: H - 86, size: 10, font: sansBold, color: teal });
  p8.drawText('Vasopressors & Inotropes in Septic Shock', { x: 54, y: H - 114, size: 19, font: serifBold, color: ink });
  let y8 = drawParagraphs(p8, H - 150, [
    'Norepinephrine is the first-line vasopressor for septic shock (target initial MAP >= 65 mmHg). Its potent alpha-1 agonism restores systemic vascular resistance and recruits unstressed venous volume to augment preload, while modest beta-1 activity preserves stroke volume with lower arrhythmia risk than dopamine.',
    'Vasopressin (fixed dose 0.03 units/min, non-titrated) acts on V1a receptors independently of adrenergic pathways—retaining efficacy during severe acidemia and adrenergic receptor downregulation. Add vasopressin early once norepinephrine reaches 0.25–0.5 mcg/kg/min.',
  ]);
  p8.drawRectangle({ x: 54, y: y8 - 154, width: W - 108, height: 144, color: tintBg, borderColor: lineCol, borderWidth: 0.8 });
  p8.drawText('Table 3-1. Receptor Profiles & ICU Dosing Ranges', { x: 68, y: y8 - 26, size: 10, font: sansBold, color: teal });
  const vasoRows = [
    ['Norepinephrine', 'a1 +++  b1 ++  b2 0', '0.02–0.5 mcg/kg/min'],
    ['Vasopressin', 'V1a +++ (non-adrenergic)', '0.03 units/min fixed'],
    ['Epinephrine', 'a1 +++  b1 +++  b2 ++', '0.01–0.3 mcg/kg/min'],
    ['Dobutamine', 'b1 +++  b2 ++  a1 +', '2–20 mcg/kg/min'],
    ['Phenylephrine', 'a1 +++  b1 0  b2 0', '0.5–5 mcg/kg/min'],
  ];
  let vy = y8 - 48;
  for (const [drug, rec, dose] of vasoRows) {
    p8.drawText(drug, { x: 68, y: vy, size: 9.2, font: sansBold, color: ink });
    p8.drawText(rec, { x: 205, y: vy, size: 9, font: sans, color: muted });
    p8.drawText(dose, { x: 375, y: vy, size: 9.2, font: sans, color: ink });
    vy -= 20;
  }

  const p9 = addPageWithHeader('Chapter 3 · Critical Care Hemodynamics', 9);
  p9.drawText('Adjunctive Hydrocortisone & Catecholamine-Sparing Strategy', { x: 54, y: H - 88, size: 14, font: serifBold, color: ink });
  drawParagraphs(p9, H - 118, [
    'In refractory septic shock requiring escalating vasopressors (typically norepinephrine >= 0.25 mcg/kg/min for >= 4 hours), IV hydrocortisone 200 mg/day (50 mg IV every 6 hours or continuous infusion) hastens shock reversal and shortens mechanical ventilation duration.',
    'Beware of epinephrine-induced beta-2 mediated aerobic glycolysis, which elevates serum lactate without reflecting worsening tissue hypoperfusion—always interpret lactate trends alongside capillary refill time, ScvO2, and veno-arterial PCO2 gap.',
  ]);

  // Pages 10-11: Chapter 4 - Difficult Airway & The Vortex Approach
  const p10 = addPageWithHeader('Chapter 4 · Airway Management', 10);
  p10.drawText('Chapter 4', { x: 54, y: H - 86, size: 10, font: sansBold, color: teal });
  p10.drawText('Difficult Airway & The Vortex Approach', { x: 54, y: H - 114, size: 19, font: serifBold, color: ink });
  drawParagraphs(p10, H - 150, [
    'The Vortex cognitive aid reframes airway crises around a single physiological imperative: maintaining alveolar oxygen delivery via any of three upper-airway lifelines—face mask ventilation, supraglottic airway (SGA), or endotracheal intubation.',
    'Each lifeline permits a maximum of three optimized attempts (changing position, adjuncts, blade/device, or operator between attempts). Reaching the "green zone" (confirmed alveolar oxygenation via waveform capnography) pauses the crisis and restores time for a calm definitive plan.',
    'When best effort fails across all three lifelines, the team immediately enters "Cannot Intubate, Cannot Oxygenate" (CICO) and executes front-of-neck airway access (scalpel-bougie-tube cricothyroidotomy) without hesitation.',
  ]);

  const p11 = addPageWithHeader('Chapter 4 · Airway Management', 11);
  p11.drawText('Physiologically Difficult Airway in the ICU', { x: 54, y: H - 88, size: 14, font: serifBold, color: ink });
  drawParagraphs(p11, H - 118, [
    'Even when anatomy appears reassuring (Mallampati I, full neck mobility), critically ill patients frequently present a physiologically difficult airway driven by four threats: severe hypoxemia, hypotension/vasoplegia, severe metabolic acidosis, and right ventricular failure.',
    'Before induction in right ventricular failure or severe pulmonary hypertension, avoid abrupt drops in systemic vascular resistance (which collapse right coronary perfusion) and prevent hypercapnia/hypoxia—consider awake intubation or etomidate/ketamine paired with early norepinephrine support.',
  ]);

  // Pages 12-13: Chapter 5 - Malignant Hyperthermia Crisis Protocol
  const p12 = addPageWithHeader('Chapter 5 · Perioperative Crises', 12);
  p12.drawText('Chapter 5', { x: 54, y: H - 86, size: 10, font: sansBold, color: teal });
  p12.drawText('Malignant Hyperthermia Crisis Protocol', { x: 54, y: H - 114, size: 19, font: serifBold, color: ink });
  drawParagraphs(p12, H - 150, [
    'Malignant hyperthermia (MH) is an autosomal dominant pharmacogenetic disorder—most commonly linked to RYR1 (ryanodine receptor 1) or CACNA1S mutations—triggered by volatile anesthetics and succinylcholine. Uncontrolled sarcoplasmic reticulum calcium release drives fulminant hypermetabolism.',
    'The earliest and most sensitive intraoperative sign is an unexplained, steep rise in end-tidal CO2 (EtCO2) despite increased minute ventilation, accompanied by sinus tachycardia and masseter muscle rigidity. Hyperthermia is often a late sign—never wait for fever to initiate dantrolene.',
    'Immediate management: call for help and the MH cart, discontinue all volatile triggers, hyperventilate with 100% O2 at >= 10 L/min, insert charcoal filters on inspiratory and expiratory limbs, and administer dantrolene 2.5 mg/kg IV rapid bolus (repeat every 5–10 min until hypermetabolism abates; may exceed 10 mg/kg).',
  ]);

  const p13 = addPageWithHeader('Chapter 5 · Perioperative Crises', 13);
  p13.drawText('Metabolic Rescue & ICU Post-Crisis Surveillance', { x: 54, y: H - 88, size: 14, font: serifBold, color: ink });
  drawParagraphs(p13, H - 118, [
    'Treat hyperkalemia aggressively with calcium chloride (10–20 mg/kg), IV insulin/dextrose, and sodium bicarbonate. Strictly avoid calcium channel blockers (verapamil, diltiazem) when dantrolene is given, as co-administration can precipitate lethal hyperkalemia and cardiovascular collapse.',
    'Because MH recrudescence occurs in up to 20–25% of cases within the first 24 hours, observe the patient in the ICU for at least 24 hours with maintenance dantrolene (1 mg/kg IV q4–6h or 0.25 mg/kg/hr infusion), serial creatine kinase, urine myoglobin, coagulation panels, and urine output >= 1–2 mL/kg/hr.',
  ]);

  // Page 14: Chapter 6 - Acid-Base & Strong Ion Difference
  const p14 = addPageWithHeader('Chapter 6 · Critical Care Physiology', 14);
  p14.drawText('Chapter 6', { x: 54, y: H - 86, size: 10, font: sansBold, color: teal });
  p14.drawText('Acid-Base & Strong Ion Difference in the ICU', { x: 54, y: H - 114, size: 19, font: serifBold, color: ink });
  drawParagraphs(p14, H - 150, [
    'In Stewart\'s physicochemical model, plasma pH is governed by three independent variables: PaCO2, total weak non-volatile acids (Atot, primarily albumin and phosphate), and the Strong Ion Difference (SID = [Na+] + [K+] + [Ca2+] + [Mg2+] - [Cl-] - [Lactate-], normally 38–42 mEq/L).',
    'Large-volume resuscitation with 0.9% normal saline (SID = 0 mEq/L, [Cl-] = 154 mEq/L) narrows plasma SID and causes hyperchloremic metabolic acidosis, which may impair renal cortical perfusion compared with balanced crystalloids (Lactated Ringer\'s or Plasma-Lyte).',
    'Conversely, severe hypoalbuminemia in critically ill patients lowers Atot and creates a baseline metabolic alkalosis that can mask a concurrent high-anion-gap lactic or uremic acidosis—always correct the anion gap by adding 2.5 mEq/L for every 1 g/dL drop in serum albumin below 4.0 g/dL.',
  ]);

  // Page 15: References (Back Matter -> should be quarantined)
  const p15 = addPageWithHeader('References', 15);
  p15.drawText('References', { x: 54, y: H - 94, size: 22, font: serifBold, color: ink });
  const refs = [
    '1. Thilen SR, Weigel WA, Todd MM, et al. 2023 ASA Practice Guidelines for Monitoring and Antagonism of Neuromuscular Blockade. Anesthesiology. 2023;138(1):13-41.',
    '2. Evans L, Rhodes A, Alhazzani W, et al. Surviving Sepsis Campaign: International Guidelines for Management of Sepsis and Septic Shock. Intensive Care Med. 2021;47:1181-1247.',
    '3. Chrimes N. The Vortex: a universal high-acuity implementation tool for emergency airway management. Br J Anaesth. 2016;117(Suppl 1):i20-i27.',
    '4. Rosenberg H, Pollock N, Schiemann A, et al. Malignant hyperthermia: a review. Orphanet J Rare Dis. 2015;10:93.',
    '5. Stewart PA. Modern quantitative acid-base chemistry. Can J Physiol Pharmacol. 1983;61(12):1444-1461.',
  ];
  drawParagraphs(p15, H - 134, refs, sans, 9.5, 15, 92);

  // Page 16: Subject Index (Back Matter -> should be quarantined)
  const p16 = addPageWithHeader('Subject Index', 16);
  p16.drawText('Subject Index', { x: 54, y: H - 94, size: 22, font: serifBold, color: ink });
  const indexEntries: { text: string; targetPageIndex: number; destTopY?: number; y: number }[] = [
    { text: 'Acid-base physiology, 14', targetPageIndex: 13, y: 0 },
    { text: 'Albumin, anion gap correction, 14', targetPageIndex: 13, y: 0 },
    { text: 'Cricothyroidotomy, 10', targetPageIndex: 9, y: 0 },
    { text: 'Dantrolene, dosing protocol, 12, 13', targetPageIndex: 11, destTopY: 580, y: 0 },
    { text: 'Double-lumen tube migration, 6, 7', targetPageIndex: 5, y: 0 },
    { text: 'Hypoxic pulmonary vasoconstriction, 6', targetPageIndex: 5, y: 0 },
    { text: 'Malignant hyperthermia, 12–13', targetPageIndex: 11, y: 0 },
    { text: 'Neostigmine, ceiling effect, 5', targetPageIndex: 4, y: 0 },
    { text: 'Norepinephrine, septic shock, 8, 9', targetPageIndex: 7, y: 0 },
    { text: 'One-lung ventilation, 6–7', targetPageIndex: 5, y: 0 },
    { text: 'Right ventricular failure, airway, 11', targetPageIndex: 10, y: 0 },
    { text: 'Strong ion difference (SID), 14', targetPageIndex: 13, y: 0 },
    { text: 'Sugammadex, dosing table, 4, 5', targetPageIndex: 3, destTopY: 520, y: 0 },
    { text: 'Vasopressin, fixed dosing, 8', targetPageIndex: 7, y: 0 },
    { text: 'Vortex airway approach, 10', targetPageIndex: 9, y: 0 },
  ];
  let idxY = H - 134;
  for (const entry of indexEntries) {
    entry.y = idxY;
    p16.drawText(entry.text, { x: 54, y: idxY, size: 10, font: sans, color: ink });
    idxY -= 20;
  }

  // Attach real clickable internal /Link annotations across TOC (p.3), Ch.1 cross-ref (p.5), and Index (p.16)
  const allPages = pdfDoc.getPages();
  for (const row of tocEntries) {
    attachInternalLinkAnnot(
      pdfDoc,
      p3,
      allPages[row.targetPageIndex],
      [52, row.y - 4, W - 52, row.y + 14]
    );
  }
  attachInternalLinkAnnot(
    pdfDoc,
    p5,
    p12,
    [64, ch1CrossRefY - 2, W - 64, ch1CrossRefY + 18],
    580
  );
  attachInternalLinkAnnot(
    pdfDoc,
    p5,
    p3,
    [64, ch1CrossRefY - 22, 260, ch1CrossRefY - 4]
  );
  for (const entry of indexEntries) {
    attachInternalLinkAnnot(
      pdfDoc,
      p16,
      allPages[entry.targetPageIndex],
      [52, entry.y - 4, 340, entry.y + 13],
      entry.destTopY
    );
  }

  attachPdfOutlines(pdfDoc, [
    { title: 'Cover', pageIndex: 0 },
    { title: 'Preface', pageIndex: 1 },
    { title: 'Table of Contents', pageIndex: 2 },
    { title: '1. Neuromuscular Blockade & Sugammadex Reversal', pageIndex: 3 },
    { title: '2. One-Lung Ventilation & Hypoxemia Management', pageIndex: 5 },
    { title: '3. Vasopressors & Inotropes in Septic Shock', pageIndex: 7 },
    { title: '4. Difficult Airway & The Vortex Approach', pageIndex: 9 },
    { title: '5. Malignant Hyperthermia Crisis Protocol', pageIndex: 11 },
    { title: '6. Acid-Base & Strong Ion Difference in the ICU', pageIndex: 13 },
    { title: 'References', pageIndex: 14 },
    { title: 'Subject Index', pageIndex: 15 },
  ]);

  return pdfDoc.save({ useObjectStreams: false });
}
