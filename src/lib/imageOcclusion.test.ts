import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOcclusionStudyCards,
  normalizeOcclusionRect,
  type NewStudyCardDraft,
} from './imageOcclusion';

const BASE_DRAFT: NewStudyCardDraft = {
  bookId: 'starter',
  bookTitle: 'Anesthesia Compendium',
  topicId: 't_olv',
  topicTitle: 'One-Lung Ventilation',
  pageNumber: 6,
  front: 'Recall the occluded steps in Figure 2-1',
  back: 'Confirm DLT position, recruit dependent lung, CPAP non-dependent lung.',
  imageBlobId: 'img_blob_1',
};

test('normalizeOcclusionRect clamps bounds to 0..1 and filters accidental tiny taps', () => {
  const tiny = normalizeOcclusionRect(10, 10, 12, 12, 400, 300);
  assert.equal(tiny, null);

  const valid = normalizeOcclusionRect(100, 60, 260, 120, 400, 300, 'm1');
  assert.ok(valid);
  assert.equal(valid.id, 'm1');
  assert.equal(valid.x, 0.25);
  assert.equal(valid.y, 0.2);
  assert.equal(valid.width, 0.4);
  assert.equal(valid.height, 0.2);
});

test('buildOcclusionStudyCards supports both single multi-mask card and Anki-style 1-card-per-mask', () => {
  const masks = [
    { id: 'm1', x: 0.1, y: 0.2, width: 0.3, height: 0.1, label: 'FiO2 1.0 & Fiberoptic DLT' },
    { id: 'm2', x: 0.1, y: 0.5, width: 0.3, height: 0.1, label: 'CPAP 5 cmH2O' },
  ];

  const single = buildOcclusionStudyCards({
    baseDraft: BASE_DRAFT,
    masks,
    mode: 'all_in_one',
  });
  assert.equal(single.length, 1);
  assert.equal(single[0].occlusionMasks?.length, 2);
  assert.equal(single[0].imageBlobId, 'img_blob_1');

  const multi = buildOcclusionStudyCards({
    baseDraft: BASE_DRAFT,
    masks,
    mode: 'one_per_mask',
  });
  assert.equal(multi.length, 2);
  assert.equal(multi[0].activeOcclusionMaskId, 'm1');
  assert.equal(multi[1].activeOcclusionMaskId, 'm2');
  assert.equal(multi[0].imageBlobId, 'img_blob_1');
  assert.equal(multi[1].imageBlobId, 'img_blob_1');
  assert.ok(multi[0].front.includes('Mask #1 of 2'));
  assert.ok(multi[1].back.includes('CPAP 5 cmH2O'));
});
