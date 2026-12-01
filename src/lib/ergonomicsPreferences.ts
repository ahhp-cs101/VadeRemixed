/**
 * Persistent UI Ergonomics, Accessibility & Review Keyboard Shortcut helpers.
 *
 * 100% offline local storage with strict validation so corrupted or unknown
 * values always fall back safely to standard defaults.
 */

import type { ReviewRating } from '../types/vade';

export type UiTextScale = 'standard' | 'comfortable' | 'large';
export type ReaderHandedness = 'right' | 'left';

const UI_TEXT_SCALE_KEY = 'vade_ui_text_scale_v1';
const READER_HANDEDNESS_KEY = 'vade_reader_handedness_v1';

export const UI_TEXT_SCALE_OPTIONS: ReadonlyArray<{
  id: UiTextScale;
  label: string;
  percent: number;
  description: string;
}> = [
  { id: 'standard', label: 'Standard', percent: 100, description: 'Balanced clinical density' },
  { id: 'comfortable', label: 'Comfortable', percent: 106, description: 'Easier scanning on phones & E-Ink' },
  { id: 'large', label: 'Large', percent: 113, description: 'High-legibility text & spacing' },
];

export function normalizeUiTextScale(raw: unknown): UiTextScale {
  if (raw === 'comfortable' || raw === 'large' || raw === 'standard') {
    return raw;
  }
  return 'standard';
}

export function normalizeReaderHandedness(raw: unknown): ReaderHandedness {
  if (raw === 'left' || raw === 'right') {
    return raw;
  }
  return 'right';
}

export function getUiTextScalePercent(scale: UiTextScale): number {
  const found = UI_TEXT_SCALE_OPTIONS.find((opt) => opt.id === scale);
  return found ? found.percent : 100;
}

export function loadUiTextScale(): UiTextScale {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'standard';
    return normalizeUiTextScale(window.localStorage.getItem(UI_TEXT_SCALE_KEY));
  } catch {
    return 'standard';
  }
}

export function saveUiTextScale(scale: UiTextScale): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(UI_TEXT_SCALE_KEY, normalizeUiTextScale(scale));
  } catch {
    // Ignore private-mode storage errors
  }
}

export function applyUiTextScaleToDocument(scale: UiTextScale): void {
  if (typeof document === 'undefined') return;
  const normalized = normalizeUiTextScale(scale);
  document.documentElement.dataset.uiScale = normalized;
}

export function loadReaderHandedness(): ReaderHandedness {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'right';
    return normalizeReaderHandedness(window.localStorage.getItem(READER_HANDEDNESS_KEY));
  } catch {
    return 'right';
  }
}

export function saveReaderHandedness(handedness: ReaderHandedness): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(READER_HANDEDNESS_KEY, normalizeReaderHandedness(handedness));
  } catch {
    // Ignore private-mode storage errors
  }
}

export type ReviewShortcutAction =
  | { type: 'reveal' }
  | { type: 'grade'; rating: ReviewRating }
  | { type: 'open_source' }
  | { type: 'undo' };

export interface ReviewShortcutContext {
  revealed: boolean;
  hasActiveCard: boolean;
  hasSourcePage: boolean;
  isTypingInInput: boolean;
  hasModifierKey: boolean;
  canUndo?: boolean;
  isUndoChord?: boolean;
}

/**
 * Maps a keyboard press during an active Spaced Recall session to an action.
 * Returns null whenever typing in an input, using browser shortcuts, or when
 * the key is not valid for the current reveal state.
 */
export function resolveReviewShortcutAction(
  key: string,
  ctx: ReviewShortcutContext
): ReviewShortcutAction | null {
  if (ctx.isTypingInInput) {
    return null;
  }

  // Allow Ctrl+Z / Cmd+Z or plain Z to undo the last FSRS rating even if the queue just became empty
  if (ctx.canUndo && (ctx.isUndoChord || (!ctx.hasModifierKey && (key === 'z' || key === 'Z')))) {
    return { type: 'undo' };
  }

  if (!ctx.hasActiveCard || ctx.hasModifierKey) {
    return null;
  }

  if (!ctx.revealed) {
    if (key === ' ' || key === 'Enter') {
      return { type: 'reveal' };
    }
    if ((key === 's' || key === 'S') && ctx.hasSourcePage) {
      return { type: 'open_source' };
    }
    return null;
  }

  switch (key) {
    case '1':
      return { type: 'grade', rating: 'again' };
    case '2':
      return { type: 'grade', rating: 'hard' };
    case '3':
      return { type: 'grade', rating: 'good' };
    case '4':
      return { type: 'grade', rating: 'easy' };
    case 's':
    case 'S':
      return ctx.hasSourcePage ? { type: 'open_source' } : null;
    default:
      return null;
  }
}

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}
