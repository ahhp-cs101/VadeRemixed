import type { BookBookmark, BookBookmarkCategory, TextbookMeta } from '../types/vade';

export const BOOKMARK_CATEGORY_META: Record<
  BookBookmarkCategory,
  {
    label: string;
    shortLabel: string;
    placeholder: string;
  }
> = {
  dosing: {
    label: 'Dosing Table',
    shortLabel: 'Dosing',
    placeholder: 'e.g., Sugammadex reversal dosing',
  },
  crisis: {
    label: 'Crisis Protocol',
    shortLabel: 'Crisis',
    placeholder: 'e.g., Malignant Hyperthermia dantrolene protocol',
  },
  table: {
    label: 'Reference Table',
    shortLabel: 'Table',
    placeholder: 'e.g., Difficult airway algorithm',
  },
  general: {
    label: 'Quick Bookmark',
    shortLabel: 'Pin',
    placeholder: 'e.g., Key chapter summary',
  },
};

export function sortBookmarks(bookmarks: BookBookmark[]): BookBookmark[] {
  return [...bookmarks].sort(
    (a, b) => a.pageNumber - b.pageNumber || b.createdAt - a.createdAt
  );
}

export function findBookmarkForPage(
  bookmarks: BookBookmark[] | undefined,
  pageNumber: number
): BookBookmark | undefined {
  return bookmarks?.find((b) => b.pageNumber === pageNumber);
}

export function addOrUpdateBookmark(
  existing: BookBookmark[] | undefined,
  input: {
    pageNumber: number;
    label: string;
    category: BookBookmarkCategory;
    id?: string;
    nowMs?: number;
  }
): BookBookmark[] {
  const list = existing ? [...existing] : [];
  const cleanLabel = input.label.trim() || `Page ${input.pageNumber}`;
  const now = input.nowMs ?? Date.now();

  if (input.id) {
    const idx = list.findIndex((b) => b.id === input.id);
    if (idx >= 0) {
      list[idx] = {
        ...list[idx],
        pageNumber: input.pageNumber,
        label: cleanLabel,
        category: input.category,
      };
      return sortBookmarks(list);
    }
  }

  // Update in place if this exact page already has a pinned bookmark
  const samePageIdx = list.findIndex((b) => b.pageNumber === input.pageNumber);
  if (samePageIdx >= 0) {
    list[samePageIdx] = {
      ...list[samePageIdx],
      label: cleanLabel,
      category: input.category,
    };
    return sortBookmarks(list);
  }

  const created: BookBookmark = {
    id: `bm_${input.pageNumber}_${now}_${Math.random().toString(36).slice(2, 6)}`,
    pageNumber: input.pageNumber,
    label: cleanLabel,
    category: input.category,
    createdAt: now,
  };
  list.push(created);
  return sortBookmarks(list);
}

export function removeBookmark(
  existing: BookBookmark[] | undefined,
  bookmarkId: string
): BookBookmark[] {
  if (!existing || existing.length === 0) return [];
  return existing.filter((b) => b.id !== bookmarkId);
}

export function mergeBookBookmarks(
  existing: BookBookmark[] | undefined,
  incoming: BookBookmark[] | undefined
): BookBookmark[] {
  const byId = new Map<string, BookBookmark>();
  const byPageAndLabel = new Set<string>();

  for (const bm of existing ?? []) {
    byId.set(bm.id, bm);
    byPageAndLabel.add(`${bm.pageNumber}::${bm.label.toLowerCase()}`);
  }
  for (const bm of incoming ?? []) {
    const sig = `${bm.pageNumber}::${bm.label.toLowerCase()}`;
    if (!byId.has(bm.id) && !byPageAndLabel.has(sig)) {
      byId.set(bm.id, bm);
      byPageAndLabel.add(sig);
    }
  }
  return sortBookmarks(Array.from(byId.values()));
}

export function applyBookmarksToBook(
  book: TextbookMeta,
  bookmarks: BookBookmark[]
): TextbookMeta {
  return {
    ...book,
    bookmarks: bookmarks.length > 0 ? sortBookmarks(bookmarks) : undefined,
  };
}
