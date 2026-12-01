import type {
  PdfAnnotation,
  ReadingSessionLog,
  StudyCard,
  TextbookMeta,
} from '../types/vade';
import {
  CURRENT_INDEX_VERSION,
  type IndexedPageTextEntry,
} from './searchIndexEngine';
import {
  buildStorageHealthSummary,
  findOrphanedCardImageIds,
  type BookIndexStorageStats,
  type StorageHealthSummary,
} from './storageHygiene';
import { computeMedian } from './bookArchetypeEngine';
import {
  MAX_MISSING_PAGE_SAMPLES,
  selectStratifiedSamplePages,
  type BookPageIndexScanSummary,
} from './structuralFingerprint';

export const VADE_DB_NAME = 'vade_offline_library_v1';
export const VADE_DB_VERSION = 4;

const DB_NAME = VADE_DB_NAME;
const DB_VERSION = VADE_DB_VERSION;

const STORE_BLOBS = 'pdf_blobs';
const STORE_BOOKS = 'books';
const STORE_ANNOTATIONS = 'annotations';
const STORE_CARDS = 'cards';
const STORE_LOGS = 'logs';
const STORE_CARD_IMAGES = 'card_images';
export const STORE_PAGE_TEXT = 'page_text_index';
export const STORE_INVERTED_POSTINGS = 'inverted_postings';
export const STORE_INDEX_META = 'index_meta';
export const STORE_CONCEPT_FACTS = 'concept_facts';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS);
      }
      if (!db.objectStoreNames.contains(STORE_BOOKS)) {
        db.createObjectStore(STORE_BOOKS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_ANNOTATIONS)) {
        const annStore = db.createObjectStore(STORE_ANNOTATIONS, { keyPath: 'id' });
        annStore.createIndex('by_book', 'bookId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_CARDS)) {
        db.createObjectStore(STORE_CARDS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_LOGS)) {
        db.createObjectStore(STORE_LOGS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_CARD_IMAGES)) {
        db.createObjectStore(STORE_CARD_IMAGES);
      }
      if (!db.objectStoreNames.contains(STORE_PAGE_TEXT)) {
        const idxStore = db.createObjectStore(STORE_PAGE_TEXT, { keyPath: 'id' });
        idxStore.createIndex('by_book', 'bookId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_INVERTED_POSTINGS)) {
        db.createObjectStore(STORE_INVERTED_POSTINGS, { keyPath: 'token' });
      }
      if (!db.objectStoreNames.contains(STORE_INDEX_META)) {
        db.createObjectStore(STORE_INDEX_META, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_CONCEPT_FACTS)) {
        const factStore = db.createObjectStore(STORE_CONCEPT_FACTS, { keyPath: 'id' });
        factStore.createIndex('by_book', 'bookId', { unique: false });
        factStore.createIndex('by_concept', 'conceptIds', { unique: false, multiEntry: true });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('Failed to open offline IndexedDB database.'));
    };
    req.onblocked = () => {
      dbPromise = null;
      reject(new Error('Offline database upgrade is blocked by another open tab.'));
    };
  });
  return dbPromise;
}

function txPromise<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        let settled = false;
        let hasResult = false;
        let result!: T;
        const fail = (err: unknown) => {
          if (settled) return;
          settled = true;
          reject(err ?? new Error(`IndexedDB transaction failed on ${storeName}`));
        };
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = fn(store);
        req.onsuccess = () => {
          hasResult = true;
          result = req.result;
          if (mode === 'readonly' && !settled) {
            settled = true;
            resolve(result);
          }
        };
        req.onerror = () => fail(req.error);
        tx.oncomplete = () => {
          if (!settled) {
            settled = true;
            resolve(hasResult ? result : (undefined as T));
          }
        };
        tx.onerror = () => fail(tx.error);
        tx.onabort = () => fail(tx.error ?? new Error(`IndexedDB transaction aborted on ${storeName}`));
      })
  );
}

/**
 * Requests persistent browser storage quota so Android Chrome / OnePlus
 * does not evict large imported medical textbooks under storage pressure.
 */
export async function requestPersistentStorage(): Promise<{
  persisted: boolean;
  usageBytes?: number;
  quotaBytes?: number;
}> {
  try {
    let persisted = false;
    if (navigator.storage?.persisted) {
      persisted = await navigator.storage.persisted();
      if (!persisted && navigator.storage.persist) {
        persisted = await navigator.storage.persist();
      }
    }
    const estimate = navigator.storage?.estimate ? await navigator.storage.estimate() : undefined;
    return {
      persisted,
      usageBytes: estimate?.usage,
      quotaBytes: estimate?.quota,
    };
  } catch {
    return { persisted: false };
  }
}

export async function savePdfBlob(bookId: string, blob: Blob): Promise<void> {
  await txPromise(STORE_BLOBS, 'readwrite', (store) => store.put(blob, bookId));
}

export async function getPdfBlob(bookId: string): Promise<Blob | undefined> {
  return txPromise<Blob | undefined>(STORE_BLOBS, 'readonly', (store) => store.get(bookId));
}

export async function deletePdfBlob(bookId: string): Promise<void> {
  await txPromise(STORE_BLOBS, 'readwrite', (store) => store.delete(bookId));
}

export async function getExistingPdfBlobBookIds(): Promise<Set<string>> {
  const keys = await txPromise<IDBValidKey[]>(STORE_BLOBS, 'readonly', (store) =>
    store.getAllKeys()
  );
  const out = new Set<string>();
  for (const key of keys) {
    if (typeof key === 'string') out.add(key);
  }
  return out;
}

export async function getAllBooks(): Promise<TextbookMeta[]> {
  const list = await txPromise<TextbookMeta[]>(STORE_BOOKS, 'readonly', (store) => store.getAll());
  return list.sort((a, b) => b.addedAt - a.addedAt);
}

export async function saveBookMeta(book: TextbookMeta): Promise<void> {
  await txPromise(STORE_BOOKS, 'readwrite', (store) => store.put(book));
}

export async function deleteBookWithOptions(
  bookId: string,
  options: { deleteLinkedCards: boolean }
): Promise<{ deletedCardIds: string[]; deletedImageIds: string[] }> {
  const db = await openDb();
  const deletedCardIds: string[] = [];
  const deletedImageIds: string[] = [];

  await new Promise<void>((resolve, reject) => {
    const stores = options.deleteLinkedCards
      ? [
          STORE_BOOKS,
          STORE_BLOBS,
          STORE_ANNOTATIONS,
          STORE_PAGE_TEXT,
          STORE_CARDS,
          STORE_CARD_IMAGES,
        ]
      : [STORE_BOOKS, STORE_BLOBS, STORE_ANNOTATIONS, STORE_PAGE_TEXT];

    const tx = db.transaction(stores, 'readwrite');
    tx.objectStore(STORE_BOOKS).delete(bookId);
    tx.objectStore(STORE_BLOBS).delete(bookId);

    const annIdx = tx.objectStore(STORE_ANNOTATIONS).index('by_book');
    const annCursorReq = annIdx.openCursor(IDBKeyRange.only(bookId));
    annCursorReq.onsuccess = () => {
      const cursor = annCursorReq.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };

    const pageIdx = tx.objectStore(STORE_PAGE_TEXT).index('by_book');
    const pageCursorReq = pageIdx.openCursor(IDBKeyRange.only(bookId));
    pageCursorReq.onsuccess = () => {
      const cursor = pageCursorReq.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };

    if (options.deleteLinkedCards) {
      const cardStore = tx.objectStore(STORE_CARDS);
      const imgStore = tx.objectStore(STORE_CARD_IMAGES);
      const getAllReq = cardStore.getAll();
      getAllReq.onsuccess = () => {
        const allCards = (getAllReq.result as StudyCard[]) ?? [];
        const remainingCards = allCards.filter((c) => c.bookId !== bookId);
        const stillReferencedImages = new Set(
          remainingCards
            .map((c) => c.imageBlobId)
            .filter((id): id is string => Boolean(id))
        );
        const candidateImageIds = new Set<string>();

        for (const card of allCards) {
          if (card.bookId !== bookId) continue;
          cardStore.delete(card.id);
          deletedCardIds.push(card.id);
          if (card.imageBlobId && !stillReferencedImages.has(card.imageBlobId)) {
            candidateImageIds.add(card.imageBlobId);
          }
        }

        for (const imgId of candidateImageIds) {
          imgStore.delete(imgId);
          deletedImageIds.push(imgId);
        }
      };
    }

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Book deletion transaction aborted'));
  });

  return { deletedCardIds, deletedImageIds };
}

export async function deleteBookCompletely(bookId: string): Promise<void> {
  await deleteBookWithOptions(bookId, { deleteLinkedCards: false });
}

export async function getAnnotationsForBook(bookId: string): Promise<PdfAnnotation[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_ANNOTATIONS, 'readonly');
    const idx = tx.objectStore(STORE_ANNOTATIONS).index('by_book');
    const req = idx.getAll(IDBKeyRange.only(bookId));
    req.onsuccess = () => resolve(req.result as PdfAnnotation[]);
    req.onerror = () => reject(req.error);
    tx.onabort = () => reject(tx.error ?? new Error('Annotation read aborted'));
  });
}

export async function saveAnnotation(annotation: PdfAnnotation): Promise<void> {
  await txPromise(STORE_ANNOTATIONS, 'readwrite', (store) => store.put(annotation));
}

export async function saveAnnotationsBatch(annotations: PdfAnnotation[]): Promise<void> {
  if (annotations.length === 0) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_ANNOTATIONS, 'readwrite');
    const store = tx.objectStore(STORE_ANNOTATIONS);
    for (const ann of annotations) {
      store.put(ann);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Annotation batch save aborted'));
  });
}

export async function deleteAnnotation(id: string): Promise<void> {
  await txPromise(STORE_ANNOTATIONS, 'readwrite', (store) => store.delete(id));
}

export async function saveCardImageBlob(imageBlobId: string, blob: Blob): Promise<void> {
  await txPromise(STORE_CARD_IMAGES, 'readwrite', (store) => store.put(blob, imageBlobId));
}

export async function getCardImageBlob(imageBlobId: string): Promise<Blob | undefined> {
  return txPromise<Blob | undefined>(STORE_CARD_IMAGES, 'readonly', (store) =>
    store.get(imageBlobId)
  );
}

export async function deleteCardImageBlob(imageBlobId: string): Promise<void> {
  await txPromise(STORE_CARD_IMAGES, 'readwrite', (store) => store.delete(imageBlobId));
}

export async function getAllCardImageBlobs(): Promise<Record<string, Blob>> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const out: Record<string, Blob> = {};
    const tx = db.transaction(STORE_CARD_IMAGES, 'readonly');
    const req = tx.objectStore(STORE_CARD_IMAGES).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        if (typeof cursor.key === 'string' && cursor.value instanceof Blob) {
          out[cursor.key] = cursor.value;
        }
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Card image cursor aborted'));
  });
}

/**
 * Key-only scan of `card_images` so routine startup/lifecycle diagnostics can count
 * diagram blobs and detect orphans without deserializing multi-megabyte WebP blobs.
 */
export async function getAllCardImageKeys(): Promise<string[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const keys: string[] = [];
    const tx = db.transaction(STORE_CARD_IMAGES, 'readonly');
    const req = tx.objectStore(STORE_CARD_IMAGES).openKeyCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        keys.push(String(cursor.key));
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve(keys);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Card image key scan aborted'));
  });
}

export async function getAllCards(): Promise<StudyCard[]> {
  const list = await txPromise<StudyCard[]>(STORE_CARDS, 'readonly', (store) => store.getAll());
  return list.sort((a, b) => a.dueAt - b.dueAt);
}

export async function saveCard(card: StudyCard): Promise<void> {
  await txPromise(STORE_CARDS, 'readwrite', (store) => store.put(card));
}

export async function saveCardsBatch(cards: StudyCard[]): Promise<void> {
  if (cards.length === 0) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_CARDS, 'readwrite');
    const store = tx.objectStore(STORE_CARDS);
    for (const card of cards) {
      store.put(card);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Card batch save aborted'));
  });
}

/**
 * Deletes a StudyCard and removes its orphaned WebP diagram Blob from `card_images`
 * only if no other card shares the same `imageBlobId` (safe for multi-card image occlusion).
 */
export async function deleteCard(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_CARDS, STORE_CARD_IMAGES], 'readwrite');
    const cardStore = tx.objectStore(STORE_CARDS);
    const imgStore = tx.objectStore(STORE_CARD_IMAGES);
    const getAllReq = cardStore.getAll();

    getAllReq.onsuccess = () => {
      const allCards = (getAllReq.result as StudyCard[]) ?? [];
      const target = allCards.find((c) => c.id === id);
      cardStore.delete(id);

      if (target?.imageBlobId) {
        const stillReferenced = allCards.some(
          (c) => c.id !== id && c.imageBlobId === target.imageBlobId
        );
        if (!stillReferenced) {
          imgStore.delete(target.imageBlobId);
        }
      }
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Card deletion aborted'));
  });
}

export async function getAllLogs(): Promise<ReadingSessionLog[]> {
  const list = await txPromise<ReadingSessionLog[]>(STORE_LOGS, 'readonly', (store) => store.getAll());
  return list.sort((a, b) => b.completedAt - a.completedAt);
}

export async function saveLog(log: ReadingSessionLog): Promise<void> {
  await txPromise(STORE_LOGS, 'readwrite', (store) => store.put(log));
}

export async function getAllAnnotations(): Promise<PdfAnnotation[]> {
  const list = await txPromise<PdfAnnotation[]>(STORE_ANNOTATIONS, 'readonly', (store) =>
    store.getAll()
  );
  return list.sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Atomically writes a merged or replaced workspace snapshot (books, annotations, cards, logs,
 * and optional card image WebP blobs) into IndexedDB without touching local PDF binary blobs.
 */
export async function restoreWorkspaceSnapshot(snapshot: {
  books: TextbookMeta[];
  annotations: PdfAnnotation[];
  cards: StudyCard[];
  logs: ReadingSessionLog[];
  cardImageBlobs?: Record<string, Blob>;
  replaceCardImages?: boolean;
}): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(
      [STORE_BOOKS, STORE_ANNOTATIONS, STORE_CARDS, STORE_LOGS, STORE_CARD_IMAGES],
      'readwrite'
    );

    const bookStore = tx.objectStore(STORE_BOOKS);
    bookStore.clear();
    for (const book of snapshot.books) {
      bookStore.put(book);
    }

    const annStore = tx.objectStore(STORE_ANNOTATIONS);
    annStore.clear();
    for (const ann of snapshot.annotations) {
      annStore.put(ann);
    }

    const cardStore = tx.objectStore(STORE_CARDS);
    cardStore.clear();
    for (const card of snapshot.cards) {
      cardStore.put(card);
    }

    const logStore = tx.objectStore(STORE_LOGS);
    logStore.clear();
    for (const log of snapshot.logs) {
      logStore.put(log);
    }

    const imgStore = tx.objectStore(STORE_CARD_IMAGES);
    if (snapshot.replaceCardImages) {
      imgStore.clear();
    }
    if (snapshot.cardImageBlobs) {
      for (const [id, blob] of Object.entries(snapshot.cardImageBlobs)) {
        imgStore.put(blob, id);
      }
    }

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Workspace restore aborted'));
  });
}

export async function savePageTextEntries(entries: IndexedPageTextEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_PAGE_TEXT, 'readwrite');
    const store = tx.objectStore(STORE_PAGE_TEXT);
    for (const entry of entries) {
      store.put(entry);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Page text index save aborted'));
  });
}

export async function savePageTextEntriesChunked(
  entries: IndexedPageTextEntry[],
  chunkSize = 400,
  onProgress?: (saved: number, total: number) => void
): Promise<void> {
  if (entries.length === 0) return;
  const step = Math.max(50, chunkSize);
  let saved = 0;
  for (let i = 0; i < entries.length; i += step) {
    const slice = entries.slice(i, i + step);
    await savePageTextEntries(slice);
    saved += slice.length;
    onProgress?.(saved, entries.length);
    if (i + step < entries.length) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }
}

export async function getIndexedPageEntry(
  bookId: string,
  pageNumber: number
): Promise<IndexedPageTextEntry | undefined> {
  const id = `${bookId}::${pageNumber}`;
  return txPromise<IndexedPageTextEntry | undefined>(STORE_PAGE_TEXT, 'readonly', (store) =>
    store.get(id)
  );
}

export async function getIndexedPagesForBook(bookId: string): Promise<IndexedPageTextEntry[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PAGE_TEXT, 'readonly');
    const idx = tx.objectStore(STORE_PAGE_TEXT).index('by_book');
    const req = idx.getAll(IDBKeyRange.only(bookId));
    req.onsuccess = () => resolve((req.result as IndexedPageTextEntry[]) ?? []);
    req.onerror = () => reject(req.error);
    tx.onabort = () => reject(tx.error ?? new Error('Page text index read aborted'));
  });
}

/**
 * Targeted O(K) fetch of specific `${bookId}::${pageNumber}` entries after BM25 inverted ranking.
 * Reads only the top-K matching pages instead of loading 28,000+ pages into memory.
 */
export async function getIndexedPagesByIds(
  ids: string[]
): Promise<Record<string, IndexedPageTextEntry>> {
  if (ids.length === 0) return {};
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const out: Record<string, IndexedPageTextEntry> = {};
    const tx = db.transaction(STORE_PAGE_TEXT, 'readonly');
    const store = tx.objectStore(STORE_PAGE_TEXT);
    for (const id of ids) {
      const req = store.get(id);
      req.onsuccess = () => {
        if (req.result) {
          out[id] = req.result as IndexedPageTextEntry;
        }
      };
    }
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Targeted page lookup aborted'));
  });
}

export async function getAllIndexedPagesByBook(): Promise<Record<string, IndexedPageTextEntry[]>> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const byBook: Record<string, IndexedPageTextEntry[]> = {};
    const tx = db.transaction(STORE_PAGE_TEXT, 'readonly');
    const req = tx.objectStore(STORE_PAGE_TEXT).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        const entry = cursor.value as IndexedPageTextEntry;
        if (entry && entry.bookId) {
          if (!byBook[entry.bookId]) byBook[entry.bookId] = [];
          byBook[entry.bookId].push(entry);
        }
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve(byBook);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Full page text index export read aborted'));
  });
}

export async function getBookIndexStatsByBook(): Promise<Record<string, BookIndexStorageStats>> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const stats: Record<string, BookIndexStorageStats> = {};
    const tx = db.transaction(STORE_PAGE_TEXT, 'readonly');
    const req = tx.objectStore(STORE_PAGE_TEXT).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        const entry = cursor.value as IndexedPageTextEntry;
        if (entry && entry.bookId) {
          const cur = stats[entry.bookId] ?? { total: 0, v2: 0, legacy: 0, bytes: 0 };
          cur.total += 1;
          if ((entry.indexVersion ?? 1) >= CURRENT_INDEX_VERSION) {
            cur.v2 += 1;
          } else {
            cur.legacy += 1;
          }
          cur.bytes += (entry.text?.length ?? 0) + 28;
          stats[entry.bookId] = cur;
        }
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve(stats);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Page text stats scan aborted'));
  });
}

/**
 * Streams across Vade's canonical Clean v2 `page_text_index` store for a single textbook
 * using an IDB cursor (O(1) RAM — never loads 13,485 pages into memory on mobile/Android).
 * Computes exact missing/failed page numbers, v2 vs legacy counts, low-text pages,
 * reference pages, median words/page, and 6 valid stratified sample page targets.
 */
export async function scanBookPageIndexForFingerprint(
  bookId: string,
  totalPages: number,
  coreStartPage: number,
  coreEndPage: number
): Promise<BookPageIndexScanSummary> {
  const db = await openDb();
  const safeTotal = Math.max(1, totalPages);

  return new Promise((resolve, reject) => {
    const presentPages = new Set<number>();
    const wordCounts: number[] = [];
    let indexedPages = 0;
    let v2Pages = 0;
    let legacyPages = 0;
    let lowTextPagesCount = 0;
    let referencePagesCount = 0;

    const tx = db.transaction(STORE_PAGE_TEXT, 'readonly');
    const idx = tx.objectStore(STORE_PAGE_TEXT).index('by_book');
    const req = idx.openCursor(IDBKeyRange.only(bookId));

    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        const entry = cursor.value as IndexedPageTextEntry;
        if (entry && typeof entry.pageNumber === 'number') {
          indexedPages += 1;
          presentPages.add(entry.pageNumber);
          if ((entry.indexVersion ?? 1) >= CURRENT_INDEX_VERSION) {
            v2Pages += 1;
          } else {
            legacyPages += 1;
          }
          if (entry.isReferencePage) {
            referencePagesCount += 1;
          }
          const text = entry.text || '';
          const trimmed = text.trim();
          if (trimmed.length < 40) {
            lowTextPagesCount += 1;
          } else {
            // Keep bounded reservoir of word counts (every page up to 600, then strided) for fast median
            if (wordCounts.length < 600 || indexedPages % 10 === 0) {
              const wc = trimmed.split(/\s+/).filter(Boolean).length;
              if (wc > 0) wordCounts.push(wc);
            }
          }
        }
        cursor.continue();
      }
    };

    tx.oncomplete = () => {
      const missingPageSamples: number[] = [];
      let missingOrFailedPagesCount = 0;
      for (let p = 1; p <= safeTotal; p++) {
        if (!presentPages.has(p)) {
          missingOrFailedPagesCount += 1;
          if (missingPageSamples.length < MAX_MISSING_PAGE_SAMPLES) {
            missingPageSamples.push(p);
          }
        }
      }

      const presentSorted = Array.from(presentPages).sort((a, b) => a - b);
      const sampledTargetPages = selectStratifiedSamplePages(
        safeTotal,
        coreStartPage,
        coreEndPage,
        presentSorted
      );
      const medianWordsPerPage =
        wordCounts.length > 0 ? Math.round(computeMedian(wordCounts)) : 0;

      resolve({
        indexedPages,
        v2Pages,
        legacyPages,
        missingOrFailedPagesCount,
        missingPageSamples,
        lowTextPagesCount,
        referencePagesCount,
        medianWordsPerPage,
        sampledTargetPages,
      });
    };

    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Fingerprint index scan aborted'));
  });
}

/**
 * Loads streaming scan summary + ONLY the 6 stratified Clean v2 page entries for one textbook.
 */
export async function loadBookFingerprintData(book: TextbookMeta): Promise<{
  scanSummary: BookPageIndexScanSummary;
  sampledEntries: IndexedPageTextEntry[];
}> {
  const scanSummary = await scanBookPageIndexForFingerprint(
    book.id,
    book.totalPages,
    book.coreStartPage,
    book.coreEndPage
  );
  const ids = scanSummary.sampledTargetPages.map((p) => `${book.id}::${p}`);
  const fetched = await getIndexedPagesByIds(ids);
  const sampledEntries = ids
    .map((id) => fetched[id])
    .filter((entry): entry is IndexedPageTextEntry => Boolean(entry));
  return { scanSummary, sampledEntries };
}

export async function getAllIndexedPageCountsByBook(): Promise<Record<string, number>> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const counts: Record<string, number> = {};
    const tx = db.transaction(STORE_PAGE_TEXT, 'readonly');
    const idx = tx.objectStore(STORE_PAGE_TEXT).index('by_book');
    const req = idx.openKeyCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        const bookId = String(cursor.key);
        counts[bookId] = (counts[bookId] ?? 0) + 1;
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve(counts);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Page text count aborted'));
  });
}

/**
 * Scans ONLY primary keys (`${bookId}::${pageNumber}`) via openKeyCursor() without
 * reading any page text strings into memory — safe for 30,000+ indexed pages on mobile.
 */
export async function getIndexedPageNumbersByBook(): Promise<Record<string, Set<number>>> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const byBook: Record<string, Set<number>> = {};
    const tx = db.transaction(STORE_PAGE_TEXT, 'readonly');
    const req = tx.objectStore(STORE_PAGE_TEXT).openKeyCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        const key = String(cursor.key);
        const sepIdx = key.lastIndexOf('::');
        if (sepIdx > 0) {
          const bookId = key.slice(0, sepIdx);
          const pageNum = Number(key.slice(sepIdx + 2));
          if (Number.isInteger(pageNum) && pageNum >= 1) {
            let set = byBook[bookId];
            if (!set) {
              set = new Set<number>();
              byBook[bookId] = set;
            }
            set.add(pageNum);
          }
        }
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve(byBook);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Indexed page number scan aborted'));
  });
}

export async function deletePageTextIndexForBook(bookId: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_PAGE_TEXT, 'readwrite');
    const idx = tx.objectStore(STORE_PAGE_TEXT).index('by_book');
    const req = idx.openCursor(IDBKeyRange.only(bookId));
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Page text index deletion aborted'));
  });
}

export async function clearAllPageTextIndexes(): Promise<void> {
  await txPromise(STORE_PAGE_TEXT, 'readwrite', (store) => store.clear());
}

/**
 * Deletes any diagram image blobs in `card_images` that are no longer referenced by any StudyCard.
 */
export async function purgeOrphanedCardImages(): Promise<{
  purgedCount: number;
  freedBytes: number;
}> {
  const [cards, blobsMap] = await Promise.all([getAllCards(), getAllCardImageBlobs()]);
  const orphanIds = findOrphanedCardImageIds(Object.keys(blobsMap), cards);
  if (orphanIds.length === 0) {
    return { purgedCount: 0, freedBytes: 0 };
  }

  let freedBytes = 0;
  for (const id of orphanIds) {
    freedBytes += blobsMap[id]?.size ?? 0;
  }

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_CARD_IMAGES, 'readwrite');
    const store = tx.objectStore(STORE_CARD_IMAGES);
    for (const id of orphanIds) {
      store.delete(id);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Orphaned image cleanup aborted'));
  });

  return { purgedCount: orphanIds.length, freedBytes };
}

/**
 * Computes offline Storage Health & Hygiene diagnostics.
 * - Default (`deep: false`): key-only IndexedDB cursors (`getAllIndexedPageCountsByBook`,
 *   `getAllCardImageKeys`) so startup, imports, indexing batches, and live scans never
 *   deserialize tens of megabytes of stored page text or diagram image blobs.
 * - Deep (`deep: true`): reserved for the Storage Health tab inside BackupRestoreModal,
 *   computing exact v2/legacy page counts, raw index byte size, and orphaned diagram blob bytes.
 */
export async function getStorageHealthDiagnostics(
  accessibleSafUris?: Set<string>,
  options?: { deep?: boolean }
): Promise<StorageHealthSummary> {
  const deep = Boolean(options?.deep);

  if (!deep) {
    const [
      storage,
      books,
      existingBlobBookIds,
      annotations,
      cards,
      imageKeys,
      indexedCounts,
    ] = await Promise.all([
      requestPersistentStorage(),
      getAllBooks(),
      getExistingPdfBlobBookIds(),
      getAllAnnotations(),
      getAllCards(),
      getAllCardImageKeys(),
      getAllIndexedPageCountsByBook(),
    ]);

    const storedCardImages = imageKeys.map((id) => ({ id, sizeBytes: 0 }));

    return buildStorageHealthSummary({
      persisted: storage.persisted,
      usageBytes: storage.usageBytes,
      quotaBytes: storage.quotaBytes,
      books,
      existingBlobBookIds,
      accessibleSafUris,
      annotations,
      cards,
      storedCardImages,
      indexedPageCountsByBook: indexedCounts,
      hasDeepStats: false,
    });
  }

  const [
    storage,
    books,
    existingBlobBookIds,
    annotations,
    cards,
    blobsMap,
    indexedCounts,
    indexStatsByBook,
  ] = await Promise.all([
    requestPersistentStorage(),
    getAllBooks(),
    getExistingPdfBlobBookIds(),
    getAllAnnotations(),
    getAllCards(),
    getAllCardImageBlobs(),
    getAllIndexedPageCountsByBook(),
    getBookIndexStatsByBook(),
  ]);

  const storedCardImages = Object.entries(blobsMap).map(([id, blob]) => ({
    id,
    sizeBytes: blob.size,
  }));

  return buildStorageHealthSummary({
    persisted: storage.persisted,
    usageBytes: storage.usageBytes,
    quotaBytes: storage.quotaBytes,
    books,
    existingBlobBookIds,
    accessibleSafUris,
    annotations,
    cards,
    storedCardImages,
    indexedPageCountsByBook: indexedCounts,
    indexStatsByBook,
    hasDeepStats: true,
  });
}

