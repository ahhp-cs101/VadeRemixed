import type {
  PdfAnnotation,
  StudyCard,
  TextbookMeta,
} from '../types/vade';

export interface BookDeleteImpact {
  bookId: string;
  bookTitle: string;
  annotationCount: number;
  bookmarkCount: number;
  linkedCardCount: number;
  exclusiveImageBlobIds: string[];
  sharedImageBlobCount: number;
}

export interface BookIndexStorageStats {
  total: number;
  v2: number;
  legacy: number;
  bytes: number;
}

export interface StorageHealthSummary {
  persisted: boolean;
  usageBytes?: number;
  quotaBytes?: number;
  usagePercent?: number;
  totalBooks: number;
  totalPdfBlobs: number;
  missingPdfBookIds: string[];
  totalAnnotations: number;
  totalUnsavedAnnotations: number;
  unsavedByBook: Array<{ bookId: string; bookTitle: string; count: number }>;
  totalCards: number;
  totalCardImageBlobs: number;
  orphanedCardImageIds: string[];
  orphanedCardImageBytes: number;
  totalIndexedPages: number;
  totalLibraryPages: number;
  indexedPercent: number;
  indexStatsByBook: Record<string, BookIndexStorageStats>;
  totalIndexBytes: number;
  legacyIndexedBooksCount: number;
  /** True only when full-table index byte/version and diagram blob-size scans ran (Storage Health tab). */
  hasDeepStats?: boolean;
}

/**
 * Computes exactly what deleting a textbook will affect so the user can make an
 * informed choice between keeping linked flashcards/diagrams or removing them too.
 */
export function computeBookDeleteImpact(
  book: TextbookMeta,
  allAnnotations: PdfAnnotation[],
  allCards: StudyCard[]
): BookDeleteImpact {
  const annotationCount = allAnnotations.filter((a) => a.bookId === book.id).length;
  const bookmarkCount = book.bookmarks?.length ?? 0;

  const linkedCards = allCards.filter((c) => c.bookId === book.id);
  const otherCards = allCards.filter((c) => c.bookId !== book.id);
  const otherImageIds = new Set(
    otherCards.map((c) => c.imageBlobId).filter((id): id is string => Boolean(id))
  );

  const exclusiveSet = new Set<string>();
  const sharedSet = new Set<string>();

  for (const card of linkedCards) {
    if (!card.imageBlobId) continue;
    if (otherImageIds.has(card.imageBlobId)) {
      sharedSet.add(card.imageBlobId);
    } else {
      exclusiveSet.add(card.imageBlobId);
    }
  }

  return {
    bookId: book.id,
    bookTitle: book.title,
    annotationCount,
    bookmarkCount,
    linkedCardCount: linkedCards.length,
    exclusiveImageBlobIds: Array.from(exclusiveSet),
    sharedImageBlobCount: sharedSet.size,
  };
}

/**
 * Identifies diagram image blobs stored in IndexedDB `card_images` that are no longer
 * referenced by any StudyCard (orphans left behind by interrupted operations or legacy deletes).
 */
export function findOrphanedCardImageIds(
  storedImageIds: string[],
  cards: StudyCard[]
): string[] {
  const referenced = new Set(
    cards.map((c) => c.imageBlobId).filter((id): id is string => Boolean(id))
  );
  return storedImageIds.filter((id) => !referenced.has(id));
}

/**
 * Computes which books lack a local PDF file (neither an IndexedDB blob nor a valid Android SAF URI).
 */
export function findMissingPdfBookIds(
  books: TextbookMeta[],
  existingBlobBookIds: Set<string>,
  accessibleSafUris?: Set<string>
): string[] {
  const missing: string[] = [];
  for (const book of books) {
    const hasBlob = existingBlobBookIds.has(book.id);
    const hasValidSaf = Boolean(
      book.nativeSafUri &&
        (accessibleSafUris ? accessibleSafUris.has(book.nativeSafUri) : true)
    );
    if (!hasBlob && !hasValidSaf) {
      missing.push(book.id);
    }
  }
  return missing;
}

/**
 * Pure aggregation for the Storage Health & Hygiene diagnostics panel.
 */
export function buildStorageHealthSummary(params: {
  persisted: boolean;
  usageBytes?: number;
  quotaBytes?: number;
  books: TextbookMeta[];
  existingBlobBookIds: Set<string>;
  accessibleSafUris?: Set<string>;
  annotations: PdfAnnotation[];
  cards: StudyCard[];
  storedCardImages: Array<{ id: string; sizeBytes: number }>;
  indexedPageCountsByBook: Record<string, number>;
  indexStatsByBook?: Record<string, BookIndexStorageStats>;
  hasDeepStats?: boolean;
}): StorageHealthSummary {
  const missingPdfBookIds = findMissingPdfBookIds(
    params.books,
    params.existingBlobBookIds,
    params.accessibleSafUris
  );

  const orphanedIds = findOrphanedCardImageIds(
    params.storedCardImages.map((img) => img.id),
    params.cards
  );
  const orphanSet = new Set(orphanedIds);
  const orphanedCardImageBytes = params.storedCardImages
    .filter((img) => orphanSet.has(img.id))
    .reduce((sum, img) => sum + img.sizeBytes, 0);

  const unsavedByBookMap = new Map<string, number>();
  for (const ann of params.annotations) {
    if (ann.source === 'vade' && !ann.syncedToPdf) {
      unsavedByBookMap.set(ann.bookId, (unsavedByBookMap.get(ann.bookId) ?? 0) + 1);
    }
  }
  const bookTitleById = new Map(params.books.map((b) => [b.id, b.title]));
  const unsavedByBook = Array.from(unsavedByBookMap.entries())
    .map(([bookId, count]) => ({
      bookId,
      bookTitle: bookTitleById.get(bookId) ?? 'Removed textbook',
      count,
    }))
    .sort((a, b) => b.count - a.count);

  const totalUnsavedAnnotations = unsavedByBook.reduce((sum, item) => sum + item.count, 0);

  const totalLibraryPages = params.books.reduce((sum, b) => sum + Math.max(0, b.totalPages), 0);
  const totalIndexedPages = params.books.reduce(
    (sum, b) => sum + Math.min(b.totalPages, params.indexedPageCountsByBook[b.id] ?? 0),
    0
  );
  const indexedPercent =
    totalLibraryPages > 0 ? Math.min(100, Math.round((totalIndexedPages / totalLibraryPages) * 100)) : 0;

  const indexStatsByBook: Record<string, BookIndexStorageStats> = {};
  let totalIndexBytes = 0;
  let legacyIndexedBooksCount = 0;
  const hasDeepIndexStats = params.indexStatsByBook !== undefined;
  for (const book of params.books) {
    const raw = params.indexStatsByBook?.[book.id];
    const total = raw?.total ?? (params.indexedPageCountsByBook[book.id] ?? 0);
    // In lightweight mode (no full-table page_text cursor), do not fabricate false legacy counts
    const v2 = hasDeepIndexStats ? (raw?.v2 ?? 0) : total;
    const legacy = hasDeepIndexStats ? (raw?.legacy ?? Math.max(0, total - v2)) : 0;
    const bytes = raw?.bytes ?? 0;
    indexStatsByBook[book.id] = { total, v2, legacy, bytes };
    totalIndexBytes += bytes;
    if (legacy > 0) legacyIndexedBooksCount++;
  }

  const usagePercent =
    typeof params.usageBytes === 'number' &&
    typeof params.quotaBytes === 'number' &&
    params.quotaBytes > 0
      ? Math.min(100, Math.round((params.usageBytes / params.quotaBytes) * 1000) / 10)
      : undefined;

  return {
    persisted: params.persisted,
    usageBytes: params.usageBytes,
    quotaBytes: params.quotaBytes,
    usagePercent,
    totalBooks: params.books.length,
    totalPdfBlobs: params.existingBlobBookIds.size,
    missingPdfBookIds,
    totalAnnotations: params.annotations.length,
    totalUnsavedAnnotations,
    unsavedByBook,
    totalCards: params.cards.length,
    totalCardImageBlobs: params.storedCardImages.length,
    orphanedCardImageIds: orphanedIds,
    orphanedCardImageBytes,
    totalIndexedPages,
    totalLibraryPages,
    indexedPercent,
    indexStatsByBook,
    totalIndexBytes,
    legacyIndexedBooksCount,
    hasDeepStats: params.hasDeepStats ?? hasDeepIndexStats,
  };
}
