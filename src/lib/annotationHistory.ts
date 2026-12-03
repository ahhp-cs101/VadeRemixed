import type { PdfAnnotation } from '../types/vade';

export type AnnotationHistoryAction =
  | { type: 'add'; ann: PdfAnnotation }
  | { type: 'delete'; ann: PdfAnnotation }
  | { type: 'update'; before: PdfAnnotation; after: PdfAnnotation };

export interface AnnotationHistoryState {
  undo: AnnotationHistoryAction[];
  redo: AnnotationHistoryAction[];
}

export const EMPTY_ANNOTATION_HISTORY: AnnotationHistoryState = {
  undo: [],
  redo: [],
};

export const DEFAULT_ANNOTATION_HISTORY_LIMIT = 50;

export function pushAnnotationAction(
  history: AnnotationHistoryState,
  action: AnnotationHistoryAction,
  maxEntries = DEFAULT_ANNOTATION_HISTORY_LIMIT
): AnnotationHistoryState {
  const cap = Math.max(1, maxEntries);
  const nextUndo = [...history.undo, action];
  return {
    undo: nextUndo.length > cap ? nextUndo.slice(nextUndo.length - cap) : nextUndo,
    redo: [],
  };
}

export function popUndoAnnotationAction(
  history: AnnotationHistoryState,
  maxEntries = DEFAULT_ANNOTATION_HISTORY_LIMIT
): {
  action: AnnotationHistoryAction | null;
  next: AnnotationHistoryState;
} {
  if (history.undo.length === 0) {
    return { action: null, next: history };
  }
  const cap = Math.max(1, maxEntries);
  const action = history.undo[history.undo.length - 1];
  const nextRedo = [...history.redo, action];
  return {
    action,
    next: {
      undo: history.undo.slice(0, -1),
      redo: nextRedo.length > cap ? nextRedo.slice(nextRedo.length - cap) : nextRedo,
    },
  };
}

export function popRedoAnnotationAction(
  history: AnnotationHistoryState,
  maxEntries = DEFAULT_ANNOTATION_HISTORY_LIMIT
): {
  action: AnnotationHistoryAction | null;
  next: AnnotationHistoryState;
} {
  if (history.redo.length === 0) {
    return { action: null, next: history };
  }
  const cap = Math.max(1, maxEntries);
  const action = history.redo[history.redo.length - 1];
  const nextUndo = [...history.undo, action];
  return {
    action,
    next: {
      undo: nextUndo.length > cap ? nextUndo.slice(nextUndo.length - cap) : nextUndo,
      redo: history.redo.slice(0, -1),
    },
  };
}

function getKindNoun(ann: PdfAnnotation): string {
  switch (ann.kind) {
    case 'underline':
      return 'underline';
    case 'ink':
      return 'pen stroke';
    case 'note':
      return 'note';
    case 'highlight':
    default:
      return ann.noteText ? 'highlight & note' : 'highlight';
  }
}

export function describeAnnotationHistoryStep(
  action: AnnotationHistoryAction,
  direction: 'undo' | 'redo'
): string {
  if (action.type === 'add') {
    const noun = getKindNoun(action.ann);
    return direction === 'undo' ? `Undid ${noun}` : `Restored ${noun}`;
  }
  if (action.type === 'delete') {
    const noun = getKindNoun(action.ann);
    return direction === 'undo' ? `Restored removed ${noun}` : `Removed ${noun}`;
  }
  const colorChanged = action.before.color !== action.after.color;
  const noteChanged = (action.before.noteText ?? '') !== (action.after.noteText ?? '');
  if (colorChanged && !noteChanged) {
    return direction === 'undo' ? 'Undid color change' : 'Redid color change';
  }
  if (noteChanged) {
    return direction === 'undo' ? 'Undid note edit' : 'Redid note edit';
  }
  return direction === 'undo' ? 'Undid annotation change' : 'Redid annotation change';
}
