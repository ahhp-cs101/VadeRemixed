import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPageWordSpatialIndex,
  buildReadingOrderWords,
  computeCustomSelectionDraft,
  computeGrabOffsetY,
  computeSelectionPreviewGeometry,
  detectTwoColumnGutterX,
  hitTestWordAtPdfPoint,
  hitTestWordFast,
} from './pdfWordSelection';
import type { PositionedPdfTextItem } from './pdfTextExtract';

describe('Custom Word-Snap PDF Selection Engine (Kindle/Xodo/Foxit Architecture)', () => {
  it('splits multi-word PDF.js runs proportionally and merges kerning-split fragments into whole words', () => {
    const items: PositionedPdfTextItem[] = [
      // Kerning split: "Suga" + "mmadex" touching on same baseline
      { str: 'Suga', x1: 50, y1: 700, x2: 74, y2: 712 },
      { str: 'mmadex', x1: 74.4, y1: 700, x2: 112, y2: 712 },
      // Multi-word run on same line
      { str: 'reverses rocuronium 16 mg/kg', x1: 118, y1: 700, x2: 280, y2: 712 },
    ];

    const words = buildReadingOrderWords(items, 612);
    assert.deepEqual(
      words.map((w) => w.text),
      ['Sugammadex', 'reverses', 'rocuronium', '16', 'mg/kg']
    );
    // Verify proportional horizontal geometry stays monotonic left-to-right
    for (let i = 1; i < words.length; i++) {
      assert.ok(words[i].x1 >= words[i - 1].x2 - 1, 'word boxes should advance left-to-right');
    }
  });

  it('orders 2-column medical textbook pages cleanly down Column 1 before Column 2 (preventing gutter jumps)', () => {
    const pdfWidth = 612;
    const items: PositionedPdfTextItem[] = [
      // Full-width chapter heading spanning across gutter
      { str: 'CHAPTER 42 MALIGNANT HYPERTHERMIA CRISIS MANAGEMENT', x1: 54, y1: 740, x2: 558, y2: 756 },

      // Left column (x: 54..285) — 5 lines
      { str: 'Dantrolene blocks RYR1', x1: 54, y1: 700, x2: 260, y2: 712 },
      { str: 'calcium release channels', x1: 54, y1: 684, x2: 265, y2: 696 },
      { str: 'in skeletal muscle.', x1: 54, y1: 668, x2: 240, y2: 680 },
      { str: 'Initial bolus is 2.5', x1: 54, y1: 652, x2: 255, y2: 664 },
      { str: 'mg/kg IV rapidly.', x1: 54, y1: 636, x2: 245, y2: 648 },

      // Right column (x: 325..558) — 5 lines at the exact same Y coordinates!
      { str: 'Monitor end-tidal CO2', x1: 325, y1: 700, x2: 540, y2: 712 },
      { str: 'and core temperature', x1: 325, y1: 684, x2: 535, y2: 696 },
      { str: 'continuously during', x1: 325, y1: 668, x2: 525, y2: 680 },
      { str: 'acute crisis therapy', x1: 325, y1: 652, x2: 530, y2: 664 },
      { str: 'in the ICU.', x1: 325, y1: 636, x2: 470, y2: 648 },
    ];

    const words = buildReadingOrderWords(items, pdfWidth);
    const gutter = detectTwoColumnGutterX(
      words.map((w) => ({
        text: w.text,
        x1: w.x1,
        y1: w.y1,
        x2: w.x2,
        y2: w.y2,
        fontHeight: w.y2 - w.y1,
      })),
      pdfWidth
    );
    assert.ok(gutter !== null && gutter > 270 && gutter < 340, `expected 2-column gutter near center, got ${gutter}`);

    const dantroleneIdx = words.findIndex((w) => w.text === 'Dantrolene');
    const rapidlyIdx = words.findIndex((w) => w.text === 'rapidly.');
    const monitorIdx = words.findIndex((w) => w.text === 'Monitor');

    assert.ok(dantroleneIdx > 0, 'heading words should precede column 1');
    assert.ok(rapidlyIdx > dantroleneIdx, 'column 1 end should follow column 1 start');
    assert.equal(monitorIdx, rapidlyIdx + 1, 'column 2 should start immediately after the bottom of column 1');

    // Selecting from "Dantrolene" to "rapidly." must stay 100% inside Column 1 with zero Column 2 text!
    const col1Draft = computeCustomSelectionDraft(words, dantroleneIdx, rapidlyIdx);
    assert.ok(col1Draft);
    assert.equal(
      col1Draft.text,
      'Dantrolene blocks RYR1 calcium release channels in skeletal muscle. Initial bolus is 2.5 mg/kg IV rapidly.'
    );
    assert.ok(!col1Draft.text.includes('Monitor'), 'selection must never jump across gutter into column 2');
    assert.equal(col1Draft.rects.length, 5, 'should produce 5 crisp per-line highlight rects');
  });

  it('hit-tests words accurately, rejects blank margin long-press, and supports handle crossover + de-hyphenation', () => {
    const items: PositionedPdfTextItem[] = [
      { str: 'Administer bupiva-', x1: 60, y1: 600, x2: 190, y2: 614 },
      { str: 'caine 2 mg/kg perineurally.', x1: 60, y1: 582, x2: 240, y2: 596 },
    ];
    const words = buildReadingOrderWords(items, 612);
    assert.deepEqual(
      words.map((w) => w.text),
      ['Administer', 'bupiva-', 'caine', '2', 'mg/kg', 'perineurally.']
    );

    // Direct hit on "bupiva-"
    const hitWord = hitTestWordAtPdfPoint(words, 165, 607, { maxDistancePt: 28 });
    assert.equal(hitWord?.text, 'bupiva-');

    // Blank margin far away must return null for long-press
    const marginMiss = hitTestWordAtPdfPoint(words, 520, 200, { maxDistancePt: 28 });
    assert.equal(marginMiss, null);

    // Dragging handle across reversed order (focus < anchor) swaps cleanly and de-hyphenates "bupiva-" + "caine"
    const draft = computeCustomSelectionDraft(words, 4, 1);
    assert.ok(draft);
    assert.equal(draft.startIndex, 1);
    assert.equal(draft.endIndex, 4);
    assert.equal(draft.text, 'bupivacaine 2 mg/kg');
    assert.equal(draft.startHandle.x, words[1].x1);
    assert.equal(draft.endHandle.x, words[4].x2);
  });

  it('provides fast band-pruned spatial hit-testing, zero-alloc preview geometry, and clamped thumb grab offset', () => {
    const items: PositionedPdfTextItem[] = [];
    for (let line = 0; line < 30; line++) {
      const y1 = 760 - line * 18;
      items.push({
        str: `Line${line} propofol induction 2 mg/kg IV bolus`,
        x1: 54,
        y1,
        x2: 520,
        y2: y1 + 12,
      });
    }

    const spatial = buildPageWordSpatialIndex(items, 612);
    assert.equal(spatial.bands.length, 30);

    const targetY = 760 - 15 * 18 + 6;
    const fastHit = hitTestWordFast(spatial, 140, targetY, { maxDistancePt: 24 });
    const linearHit = hitTestWordAtPdfPoint(spatial.words, 140, targetY, { maxDistancePt: 24 });
    assert.ok(fastHit);
    assert.equal(fastHit.index, linearHit?.index);
    assert.equal(fastHit.lineIndex, 15);

    // Blank bottom margin rejects cleanly
    assert.equal(hitTestWordFast(spatial, 20, 40, { maxDistancePt: 18 }), null);

    // Zero-alloc preview geometry spans 3 lines cleanly and matches full draft anchors
    const startIdx = spatial.bands[10].startIdx;
    const endIdx = spatial.bands[12].endIdx;
    const preview = computeSelectionPreviewGeometry(spatial.words, endIdx, startIdx);
    const fullDraft = computeCustomSelectionDraft(spatial.words, endIdx, startIdx);
    assert.ok(preview && fullDraft);
    assert.equal(preview.rects.length, 3);
    assert.equal(preview.startIndex, fullDraft.startIndex);
    assert.equal(preview.endIndex, fullDraft.endIndex);
    assert.deepEqual(preview.startHandle, fullDraft.startHandle);
    assert.deepEqual(preview.endHandle, fullDraft.endHandle);

    // Initial thumb grab offset clamps safely so dragging teardrop below baseline never jumps lines
    assert.equal(computeGrabOffsetY(200, 218), -18);
    assert.equal(computeGrabOffsetY(200, 290, 42), -42);
    assert.equal(computeGrabOffsetY(260, 180, 42), 42);
  });

  it('keeps vertical column reading order intact on narrow 2-column gutters (8pt) without splitting into false banners', () => {
    const pdfWidth = 612;
    // Dense medical textbook page: Left col x=48..302, Right col x=310..564 => exact 8pt narrow gutter at x=306!
    const items: PositionedPdfTextItem[] = [
      { str: 'SECTION 3 AIRWAY PHARMACOLOGY OVERVIEW', x1: 48, y1: 748, x2: 556, y2: 762 },
      // 6 dense 11pt paired lines with only 8pt between columns
      { str: 'Succinylcholine depolarizes nicotinic', x1: 48, y1: 710, x2: 302, y2: 721 },
      { str: 'Rocuronium provides rapid onset at', x1: 310, y1: 710, x2: 564, y2: 721 },

      { str: 'receptors at the motor endplate and', x1: 48, y1: 695, x2: 302, y2: 706 },
      { str: '1.2 mg/kg IV for rapid sequence', x1: 310, y1: 695, x2: 564, y2: 706 },

      { str: 'triggers transient fasciculations in', x1: 48, y1: 680, x2: 302, y2: 691 },
      { str: 'intubation without hyperkalemia risk', x1: 310, y1: 680, x2: 564, y2: 691 },

      { str: 'patients with intact neuromuscular', x1: 48, y1: 665, x2: 302, y2: 676 },
      { str: 'and is fully reversed by sugammadex', x1: 310, y1: 665, x2: 564, y2: 676 },

      { str: 'junctions before onset of paralysis', x1: 48, y1: 650, x2: 302, y2: 661 },
      { str: '16 mg/kg IV within three minutes', x1: 310, y1: 650, x2: 564, y2: 661 },

      { str: 'lasting approximately five minutes.', x1: 48, y1: 635, x2: 302, y2: 646 },
      { str: 'even during profound deep blockade.', x1: 310, y1: 635, x2: 564, y2: 646 },
    ];

    const words = buildReadingOrderWords(items, pdfWidth);
    const gutter = detectTwoColumnGutterX(
      words.map((w) => ({
        text: w.text,
        x1: w.x1,
        y1: w.y1,
        x2: w.x2,
        y2: w.y2,
        fontHeight: w.y2 - w.y1,
      })),
      pdfWidth
    );
    assert.ok(gutter !== null && gutter >= 302 && gutter <= 310, `expected narrow gutter ~306, got ${gutter}`);

    const col1Start = words.findIndex((w) => w.text === 'Succinylcholine');
    const col1End = words.findIndex((w) => w.text === 'minutes.');
    const col2Start = words.findIndex((w) => w.text === 'Rocuronium');

    assert.ok(col1Start >= 0 && col1End > col1Start);
    assert.equal(col2Start, col1End + 1, 'all 6 left-column lines must remain contiguous before column 2 starts');

    const draft = computeCustomSelectionDraft(words, col1Start, col1End);
    assert.ok(draft);
    assert.ok(!draft.text.includes('Rocuronium'), 'narrow gutter must never leak column 2 words into column 1 selection');
    assert.ok(!draft.text.includes('sugammadex'), 'narrow gutter must never split vertical selection across columns');
    assert.equal(draft.rects.length, 6);
  });

  it('does not false-positive single-column prose as 2-column layout', () => {
    const items: PositionedPdfTextItem[] = [];
    for (let i = 0; i < 8; i++) {
      const y1 = 720 - i * 16;
      items.push({
        str: 'Malignant hyperthermia is an autosomal dominant pharmacogenetic disorder requiring immediate dantrolene therapy.',
        x1: 54,
        y1,
        x2: 558,
        y2: y1 + 11,
      });
    }
    const words = buildReadingOrderWords(items, 612);
    assert.ok(words.every((w) => w.column === 0), 'single-column prose words must all stay in column 0');
  });
});
