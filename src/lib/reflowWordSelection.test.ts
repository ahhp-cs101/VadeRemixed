import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeReflowHandleAnchors,
  findWordBoundsAtOffset,
  mergeReflowClientRects,
  normalizeReflowSelectedText,
  REFLOW_CARET_PROBE_OFFSETS,
} from './reflowWordSelection';

describe('Reflow Mode Custom Word-Snap Selection Helpers', () => {
  it('snaps character offsets cleanly to word boundaries including hyphenated drugs and adjacent punctuation', () => {
    const sentence = 'Administer dantrolene 2.5 mg/kg IV for end-tidal CO2 spikes.';
    const hitMid = findWordBoundsAtOffset(sentence, 14);
    assert.deepEqual(hitMid, { start: 11, end: 21, word: 'dantrolene' });

    const hitHyphen = findWordBoundsAtOffset(sentence, 43);
    assert.deepEqual(hitHyphen, { start: 39, end: 48, word: 'end-tidal' });

    // Tapping right on the trailing period snaps cleanly to "spikes"
    const hitPunct = findWordBoundsAtOffset(sentence, sentence.length - 1);
    assert.deepEqual(hitPunct, { start: 53, end: 59, word: 'spikes' });

    assert.equal(findWordBoundsAtOffset('   ', 1), null);
  });

  it('merges fragmented inline span rects per line and computes crisp handle anchors', () => {
    const merged = mergeReflowClientRects([
      { left: 20, top: 100, width: 80, height: 22 },
      { left: 101, top: 101, width: 65, height: 21 },
      { left: 20, top: 128, width: 110, height: 22 },
    ]);

    assert.equal(merged.length, 2);
    assert.equal(merged[0].left, 20);
    assert.equal(merged[0].width, 146);
    assert.equal(merged[1].top, 128);

    const anchors = computeReflowHandleAnchors(merged);
    assert.ok(anchors);
    assert.deepEqual(anchors.start, { x: 20, yTop: 100, yBottom: 122 });
    assert.deepEqual(anchors.end, { x: 130, yTop: 128, yBottom: 150 });
  });

  it('normalizes whitespace and bounds selected passage text', () => {
    assert.equal(
      normalizeReflowSelectedText('  Propofol \n\t 2 mg/kg   IV  '),
      'Propofol 2 mg/kg IV'
    );
  });

  it('orders REFLOW_CARET_PROBE_OFFSETS from direct hits outward across 24px paragraph gaps', () => {
    assert.deepEqual(REFLOW_CARET_PROBE_OFFSETS[0], [0, 0]);
    const maxAbsDy = Math.max(...REFLOW_CARET_PROBE_OFFSETS.map(([, dy]) => Math.abs(dy)));
    assert.ok(maxAbsDy >= 24, 'must probe across >= 24px paragraph margins');
    const idxTen = REFLOW_CARET_PROBE_OFFSETS.findIndex(([, dy]) => dy === 10);
    const idxTwentyFour = REFLOW_CARET_PROBE_OFFSETS.findIndex(([, dy]) => dy === 24);
    assert.ok(idxTen > 0 && idxTwentyFour > idxTen, 'closer probes must precede wider gap probes');
  });
});
