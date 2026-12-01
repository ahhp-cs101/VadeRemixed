import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getUiTextScalePercent,
  normalizeReaderHandedness,
  normalizeUiTextScale,
  resolveReviewShortcutAction,
} from './ergonomicsPreferences';

test('Ergonomics preferences: validates UI text scale and reader handedness with safe defaults', () => {
  assert.equal(normalizeUiTextScale('standard'), 'standard');
  assert.equal(normalizeUiTextScale('comfortable'), 'comfortable');
  assert.equal(normalizeUiTextScale('large'), 'large');
  assert.equal(normalizeUiTextScale('huge'), 'standard');
  assert.equal(normalizeUiTextScale(null), 'standard');

  assert.equal(getUiTextScalePercent('standard'), 100);
  assert.equal(getUiTextScalePercent('comfortable'), 106);
  assert.equal(getUiTextScalePercent('large'), 113);

  assert.equal(normalizeReaderHandedness('left'), 'left');
  assert.equal(normalizeReaderHandedness('right'), 'right');
  assert.equal(normalizeReaderHandedness('center'), 'right');
});

test('Review keyboard shortcuts: maps Space/Enter to reveal, 1-4 to FSRS ratings, and S to open source', () => {
  const hiddenCtx = {
    revealed: false,
    hasActiveCard: true,
    hasSourcePage: true,
    isTypingInInput: false,
    hasModifierKey: false,
  };
  assert.deepEqual(resolveReviewShortcutAction(' ', hiddenCtx), { type: 'reveal' });
  assert.deepEqual(resolveReviewShortcutAction('Enter', hiddenCtx), { type: 'reveal' });
  assert.equal(resolveReviewShortcutAction('3', hiddenCtx), null);
  assert.deepEqual(resolveReviewShortcutAction('s', hiddenCtx), { type: 'open_source' });

  const revealedCtx = { ...hiddenCtx, revealed: true };
  assert.deepEqual(resolveReviewShortcutAction('1', revealedCtx), { type: 'grade', rating: 'again' });
  assert.deepEqual(resolveReviewShortcutAction('2', revealedCtx), { type: 'grade', rating: 'hard' });
  assert.deepEqual(resolveReviewShortcutAction('3', revealedCtx), { type: 'grade', rating: 'good' });
  assert.deepEqual(resolveReviewShortcutAction('4', revealedCtx), { type: 'grade', rating: 'easy' });
  assert.equal(resolveReviewShortcutAction(' ', revealedCtx), null);

  // Never hijack typing in inputs or browser modifier combos
  assert.equal(
    resolveReviewShortcutAction('3', { ...revealedCtx, isTypingInInput: true }),
    null
  );
  assert.equal(
    resolveReviewShortcutAction('3', { ...revealedCtx, hasModifierKey: true }),
    null
  );
  assert.equal(
    resolveReviewShortcutAction('s', { ...revealedCtx, hasSourcePage: false }),
    null
  );

  // Undo shortcuts (Z and Ctrl/Cmd+Z) work both during active review and when the queue just emptied
  assert.deepEqual(
    resolveReviewShortcutAction('z', { ...hiddenCtx, canUndo: true }),
    { type: 'undo' }
  );
  assert.deepEqual(
    resolveReviewShortcutAction('Z', {
      ...hiddenCtx,
      hasActiveCard: false,
      canUndo: true,
      hasModifierKey: true,
      isUndoChord: true,
    }),
    { type: 'undo' }
  );
  assert.equal(
    resolveReviewShortcutAction('z', { ...hiddenCtx, canUndo: false }),
    null
  );
});
