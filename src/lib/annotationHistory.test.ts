import test from 'node:test';
import assert from 'node:assert/strict';
import type { PdfAnnotation } from '../types/vade';
import {
  EMPTY_ANNOTATION_HISTORY,
  describeAnnotationHistoryStep,
  popRedoAnnotationAction,
  popUndoAnnotationAction,
  pushAnnotationAction,
} from './annotationHistory';

function makeAnn(overrides: Partial<PdfAnnotation> = {}): PdfAnnotation {
  return {
    id: overrides.id ?? 'ann_1',
    bookId: 'book_1',
    pageNumber: 12,
    kind: 'highlight',
    color: 'amber',
    rects: [{ x1: 10, y1: 20, x2: 110, y2: 34 }],
    selectedText: 'Mean arterial pressure',
    createdAt: 1000,
    syncedToPdf: false,
    source: 'vade',
    ...overrides,
  };
}

test('annotationHistory pushes actions, clears redo on new edit, and steps undo/redo symmetrically', () => {
  const hl = makeAnn({ id: 'hl_1', kind: 'highlight' });
  const ul = makeAnn({ id: 'ul_1', kind: 'underline' });
  const hlUpdated = makeAnn({ id: 'hl_1', color: 'sage', noteText: 'Target MAP >= 65' });

  let history = pushAnnotationAction(EMPTY_ANNOTATION_HISTORY, { type: 'add', ann: hl });
  history = pushAnnotationAction(history, { type: 'add', ann: ul });
  history = pushAnnotationAction(history, { type: 'update', before: hl, after: hlUpdated });

  assert.equal(history.undo.length, 3);
  assert.equal(history.redo.length, 0);

  // Undo update -> moves update to redo
  const step1 = popUndoAnnotationAction(history);
  assert.deepEqual(step1.action, { type: 'update', before: hl, after: hlUpdated });
  assert.equal(describeAnnotationHistoryStep(step1.action!, 'undo'), 'Undid note edit');
  history = step1.next;
  assert.equal(history.undo.length, 2);
  assert.equal(history.redo.length, 1);

  // Redo update -> restores update back onto undo stack
  const redoStep = popRedoAnnotationAction(history);
  assert.deepEqual(redoStep.action, { type: 'update', before: hl, after: hlUpdated });
  assert.equal(describeAnnotationHistoryStep(redoStep.action!, 'redo'), 'Redid note edit');
  history = redoStep.next;
  assert.equal(history.undo.length, 3);
  assert.equal(history.redo.length, 0);

  // Undo twice then push a new delete action -> clears redo stack
  const u1 = popUndoAnnotationAction(history);
  const u2 = popUndoAnnotationAction(u1.next);
  assert.equal(u2.next.redo.length, 2);

  const ink = makeAnn({ id: 'ink_1', kind: 'ink' });
  const branched = pushAnnotationAction(u2.next, { type: 'delete', ann: ink });
  assert.equal(branched.redo.length, 0);
  assert.equal(branched.undo.length, 2);
  assert.equal(
    describeAnnotationHistoryStep({ type: 'delete', ann: ink }, 'undo'),
    'Restored removed pen stroke'
  );
});

test('annotationHistory caps history length at maxEntries', () => {
  let history = EMPTY_ANNOTATION_HISTORY;
  for (let i = 0; i < 12; i++) {
    history = pushAnnotationAction(history, { type: 'add', ann: makeAnn({ id: `a_${i}` }) }, 5);
  }
  assert.equal(history.undo.length, 5);
  assert.equal((history.undo[0] as { type: 'add'; ann: PdfAnnotation }).ann.id, 'a_7');
  assert.equal((history.undo[4] as { type: 'add'; ann: PdfAnnotation }).ann.id, 'a_11');
});

test('annotationHistory returns null gracefully when stacks are empty', () => {
  assert.equal(popUndoAnnotationAction(EMPTY_ANNOTATION_HISTORY).action, null);
  assert.equal(popRedoAnnotationAction(EMPTY_ANNOTATION_HISTORY).action, null);
});

test('annotationHistory describes color-only updates and add/redo labels accurately', () => {
  const before = makeAnn({ id: 'hl_c', color: 'amber' });
  const after = makeAnn({ id: 'hl_c', color: 'sage' });
  assert.equal(
    describeAnnotationHistoryStep({ type: 'update', before, after }, 'undo'),
    'Undid color change'
  );
  assert.equal(
    describeAnnotationHistoryStep({ type: 'update', before, after }, 'redo'),
    'Redid color change'
  );
  assert.equal(
    describeAnnotationHistoryStep({ type: 'add', ann: before }, 'undo'),
    'Undid highlight'
  );
  assert.equal(
    describeAnnotationHistoryStep({ type: 'add', ann: before }, 'redo'),
    'Restored highlight'
  );
});
