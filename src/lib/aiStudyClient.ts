import type { BookArchetype, TextbookMeta } from '../types/vade';

export const ACTIVE_BOOK_STORAGE_KEY = 'vade_active_book_id_v1';
export const RADAR_COLLAPSED_STORAGE_KEY = 'vade_radar_collapsed_v1';
export const SHELF_COLLAPSED_STORAGE_KEY = 'vade_library_shelf_collapsed_v1';
export const LOOKUP_COLLAPSED_STORAGE_KEY = 'vade_cross_lookup_collapsed_v1';

export function loadActiveBookId(): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(ACTIVE_BOOK_STORAGE_KEY);
    return raw && raw.trim().length > 0 ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function saveActiveBookId(bookId: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (bookId) {
      localStorage.setItem(ACTIVE_BOOK_STORAGE_KEY, bookId);
    } else {
      localStorage.removeItem(ACTIVE_BOOK_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota / private browsing errors
  }
}

/**
 * Resolves which single textbook is currently active on the Library Shelf for Today's Read.
 * Falls back cleanly to the first available textbook if the saved ID no longer exists
 * or is filtered out by the active rotation tag.
 */
export function resolveActiveBookId(
  books: TextbookMeta[],
  preferredBookId: string | null | undefined
): string | null {
  if (books.length === 0) return null;
  if (preferredBookId && books.some((b) => b.id === preferredBookId)) {
    return preferredBookId;
  }
  return books[0].id;
}

export function loadRadarCollapsed(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true;
    const raw = localStorage.getItem(RADAR_COLLAPSED_STORAGE_KEY);
    return raw === null ? true : raw === '1';
  } catch {
    return true;
  }
}

export function saveRadarCollapsed(collapsed: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(RADAR_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    // Ignore storage quota errors
  }
}

export function loadShelfCollapsed(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(SHELF_COLLAPSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveShelfCollapsed(collapsed: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SHELF_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    // Ignore storage quota errors
  }
}

export function loadLookupCollapsed(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true;
    const raw = localStorage.getItem(LOOKUP_COLLAPSED_STORAGE_KEY);
    return raw === null ? true : raw === '1';
  } catch {
    return true;
  }
}

export function saveLookupCollapsed(collapsed: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LOOKUP_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    // Ignore storage quota errors
  }
}

const CASE_SPOILER_BOUNDARY_RX =
  /\b(?:answer|answers|discussion|explanation|rationale|resolution|management\s+summary|key\s+points?|take[- ]home\s+(?:message|points?)|reality|clinical\s+pearl|bottom\s+line)\s*[:–-]/i;

/**
 * Strips answer/discussion/key-point spoiler blocks from Case Q&A and Error/Pitfall excerpts
 * so Today's Read invites active recall before revealing the solution.
 */
export function stripSpoilerFromPreviewText(
  text: string,
  archetype?: BookArchetype | null
): string {
  if (archetype !== 'case_qa' && archetype !== 'error_pearls') {
    return text;
  }
  const match = text.match(CASE_SPOILER_BOUNDARY_RX);
  if (match && typeof match.index === 'number' && match.index >= 28) {
    return text.slice(0, match.index).replace(/[\s\-–—:;]+$/, '').trim();
  }
  // For case_qa, if a clear question ends with '?', stop cleanly right after the question stem
  if (archetype === 'case_qa') {
    const qIdx = text.indexOf('?');
    if (qIdx >= 24 && qIdx <= 280) {
      return text.slice(0, qIdx + 1).trim();
    }
  }
  return text;
}

/**
 * Cleans locally extracted PDF page text into a concise 2-sentence offline preview
 * so Today's Read shows real textbook prose even when completely offline.
 * For Case Q&A and Error/Pitfall books, truncates before Answer/Discussion/Key Points spoilers.
 */
export function buildOfflineTopicPreview(
  rawExcerpt: string | undefined,
  topicTitle: string,
  archetype?: BookArchetype | null
): string | null {
  if (!rawExcerpt) return null;
  const cleaned = rawExcerpt
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 30) return null;

  // Strip a leading copy of the topic title (even if preceded by a running page header + page number)
  const rawTitle = topicTitle.replace(/\s+/g, ' ').trim();
  const cleanTitle = rawTitle.replace(/^(?:chapter\s+)?\d+(\.\d+)*[:.\s-]*/i, '').trim();
  let body = cleaned;
  for (const candidate of [rawTitle, cleanTitle]) {
    if (candidate.length < 4) continue;
    const idx = body.toLowerCase().indexOf(candidate.toLowerCase());
    if (idx >= 0 && idx <= 140) {
      const after = body.slice(idx + candidate.length).replace(/^[\s:\-–—.]+/, '').trim();
      if (after.length >= 28) {
        body = after;
        break;
      }
    }
  }
  if (body.length < 24) body = cleaned;

  // Apply spoiler-safe truncation for Case Q&A and Error & Pitfall books
  body = stripSpoilerFromPreviewText(body, archetype);
  if (body.length < 20) return null;

  // Prefer the first 2 complete sentences up to ~265 chars (preserve decimal numbers like 0.90 or 7.35)
  const sentences = body.match(/(?:[^.!?]|\.(?=\d))+[.!?]+(?=\s|$)/g);
  if (sentences && sentences.length > 0) {
    let out = sentences[0].trim();
    if (sentences.length > 1 && out.length < 150) {
      const candidate = `${out} ${sentences[1].trim()}`;
      if (candidate.length <= 265) {
        out = candidate;
      }
    }
    return out.length > 265 ? `${out.slice(0, 262).trimEnd()}…` : out;
  }

  return body.length > 240 ? `${body.slice(0, 237).trimEnd()}…` : body;
}

export function normalizeAiApiBaseUrl(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(trimmed)) {
    return '';
  }
  return trimmed.replace(/\/+$/, '');
}
