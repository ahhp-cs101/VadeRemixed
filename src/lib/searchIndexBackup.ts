/**
 * Portable Offline Search Index Backup & Smart Cross-Reinstall Restore Codec.
 *
 * Lets clinicians export their indexed medical textbook library once (gzip-compressed
 * `.vade-index.gz` on modern Web/Android or portable `.vade-index.json` fallback)
 * and restore it cleanly after an APK reinstall or device switch—automatically
 * remapping book IDs by exact ID, filename + size, normalized filename, or title.
 */

import type { TextbookMeta } from '../types/vade';
import { normalizePdfFileName } from './batchRelink';
import {
  buildPageTextEntryId,
  CURRENT_INDEX_VERSION,
  detectReferenceOrIndexPage,
  type IndexedPageTextEntry,
} from './searchIndexEngine';

export interface VadeIndexBackupPage {
  /** 1-based page number */
  p: number;
  /** Clean indexed text */
  t: string;
  /** 1 if detected as a bibliography/reference or subject-index page */
  r?: 1;
}

export interface VadeIndexBackupBook {
  bookId: string;
  title: string;
  fileName: string;
  fileSizeBytes: number;
  totalPages: number;
  indexVersion: number;
  pages: VadeIndexBackupPage[];
}

export interface VadeIndexBackupPayload {
  app: 'vade-index';
  schemaVersion: 1;
  exportedAt: number;
  books: VadeIndexBackupBook[];
}

export type IndexRestoreMode = 'merge' | 'overwrite';

export type IndexBookMatchReason =
  | 'exact_id'
  | 'filename_and_size'
  | 'normalized_filename'
  | 'title_similarity'
  | 'unmatched';

export interface IndexBookMatchResult {
  archiveBook: VadeIndexBackupBook;
  targetBook: TextbookMeta | null;
  reason: IndexBookMatchReason;
  confidenceLabel: string;
}

export interface IndexRestorePlan {
  matches: IndexBookMatchResult[];
  matchedBookCount: number;
  unmatchedBookCount: number;
  totalArchivePages: number;
  restorablePages: number;
}

function normalizeTitleTokens(title: string): Set<string> {
  const tokens = title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);
  return new Set(tokens);
}

function computeTitleOverlap(a: string, b: string): number {
  const ta = normalizeTitleTokens(a);
  const tb = normalizeTitleTokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const w of ta) {
    if (tb.has(w)) shared++;
  }
  return shared / Math.max(ta.size, tb.size);
}

/**
 * Builds a compact, portable `VadeIndexBackupPayload` from IndexedDB entries and library metadata.
 */
export function buildIndexBackupPayload(
  books: TextbookMeta[],
  indexedPagesByBook: Record<string, IndexedPageTextEntry[]>,
  options?: {
    bookIds?: string[];
    nowMs?: number;
  }
): VadeIndexBackupPayload {
  const allowedIds = options?.bookIds ? new Set(options.bookIds) : null;
  const archiveBooks: VadeIndexBackupBook[] = [];

  for (const book of books) {
    if (allowedIds && !allowedIds.has(book.id)) continue;
    const rawEntries = indexedPagesByBook[book.id] ?? [];
    if (rawEntries.length === 0) continue;

    const sorted = [...rawEntries].sort((a, b) => a.pageNumber - b.pageNumber);
    let minVersion = CURRENT_INDEX_VERSION;
    const pages: VadeIndexBackupPage[] = [];

    for (const entry of sorted) {
      const v = entry.indexVersion ?? 1;
      if (v < minVersion) minVersion = v;
      const compact: VadeIndexBackupPage = {
        p: entry.pageNumber,
        t: entry.text ?? '',
      };
      if (entry.isReferencePage) {
        compact.r = 1;
      }
      pages.push(compact);
    }

    archiveBooks.push({
      bookId: book.id,
      title: book.title,
      fileName: book.fileName,
      fileSizeBytes: book.fileSizeBytes,
      totalPages: book.totalPages,
      indexVersion: minVersion,
      pages,
    });
  }

  return {
    app: 'vade-index',
    schemaVersion: 1,
    exportedAt: options?.nowMs ?? Date.now(),
    books: archiveBooks,
  };
}

/**
 * Estimates raw and gzip-compressed byte sizes for displaying backup footprint in the UI.
 */
export function estimateIndexBackupBytes(
  indexedPagesByBook: Record<string, IndexedPageTextEntry[]> | Record<string, { bytes: number }>
): { rawBytes: number; estimatedCompressedBytes: number } {
  let rawBytes = 0;
  for (const val of Object.values(indexedPagesByBook)) {
    if (Array.isArray(val)) {
      for (const entry of val) {
        rawBytes += (entry.text?.length ?? 0) + 24;
      }
    } else if (val && typeof val.bytes === 'number') {
      rawBytes += val.bytes;
    }
  }
  // English clinical prose compresses cleanly to ~28% with gzip
  const estimatedCompressedBytes = rawBytes > 0 ? Math.max(512, Math.round(rawBytes * 0.28)) : 0;
  return { rawBytes, estimatedCompressedBytes };
}

/**
 * Validates and sanitizes an array of `VadeIndexBackupBook` objects (used both for
 * standalone index archives and for optional `searchIndex` embedded inside full workspace backups).
 */
export function validateIndexBackupBooks(rawBooks: unknown): VadeIndexBackupBook[] {
  if (!Array.isArray(rawBooks)) {
    throw new Error('Search index backup is missing its textbook index list.');
  }
  const cleanBooks: VadeIndexBackupBook[] = [];
  for (const item of rawBooks) {
    if (!item || typeof item !== 'object') {
      throw new Error('Search index backup contains an invalid textbook record.');
    }
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.bookId !== 'string' ||
      typeof rec.title !== 'string' ||
      !Array.isArray(rec.pages)
    ) {
      throw new Error('Search index backup textbook entry is missing required fields.');
    }

    const cleanPages: VadeIndexBackupPage[] = [];
    for (const pg of rec.pages) {
      if (!pg || typeof pg !== 'object') continue;
      const pRec = pg as Record<string, unknown>;
      const pageNum = Number(pRec.p);
      if (!Number.isInteger(pageNum) || pageNum < 1) continue;
      const text = typeof pRec.t === 'string' ? pRec.t : '';
      const compact: VadeIndexBackupPage = { p: pageNum, t: text };
      if (pRec.r === 1 || pRec.r === true) {
        compact.r = 1;
      }
      cleanPages.push(compact);
    }

    cleanBooks.push({
      bookId: rec.bookId,
      title: rec.title,
      fileName: typeof rec.fileName === 'string' ? rec.fileName : '',
      fileSizeBytes:
        typeof rec.fileSizeBytes === 'number' && Number.isFinite(rec.fileSizeBytes)
          ? rec.fileSizeBytes
          : 0,
      totalPages:
        typeof rec.totalPages === 'number' && Number.isFinite(rec.totalPages)
          ? Math.max(cleanPages.length, Math.floor(rec.totalPages))
          : cleanPages.length,
      indexVersion:
        typeof rec.indexVersion === 'number' && Number.isFinite(rec.indexVersion)
          ? Math.max(1, Math.floor(rec.indexVersion))
          : 1,
      pages: cleanPages,
    });
  }
  return cleanBooks;
}

export function serializeIndexBackupJson(payload: VadeIndexBackupPayload): string {
  return JSON.stringify(payload);
}

/**
 * Parses and validates a plain UTF-8 JSON index backup string.
 */
export function parseIndexBackupJson(rawJson: string): VadeIndexBackupPayload {
  const cleaned = typeof rawJson === 'string' ? rawJson.replace(/^\uFEFF/, '').trim() : '';
  if (!cleaned) {
    throw new Error('Selected index backup file is empty.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error('Selected index backup file is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Index backup file is empty or malformed.');
  }
  const obj = parsed as Record<string, unknown>;

  // Also gracefully accept a Full Workspace Backup that includes `searchIndex`!
  if (obj.app === 'vade' && Number(obj.schemaVersion) === 1) {
    if (Array.isArray(obj.searchIndex) && obj.searchIndex.length > 0) {
      return {
        app: 'vade-index',
        schemaVersion: 1,
        exportedAt: typeof obj.exportedAt === 'number' ? obj.exportedAt : Date.now(),
        books: validateIndexBackupBooks(obj.searchIndex),
      };
    }
    throw new Error(
      'This workspace backup does not include an embedded search index. Export again with "Include extracted search text" checked, or select a .vade-index.gz file.'
    );
  }

  if (obj.app !== 'vade-index' || Number(obj.schemaVersion) !== 1) {
    throw new Error(
      'Unsupported file format. Please choose a Vade Search Index Backup (.vade-index.gz or .json) or a Full Backup with search index.'
    );
  }

  return {
    app: 'vade-index',
    schemaVersion: 1,
    exportedAt: typeof obj.exportedAt === 'number' ? obj.exportedAt : Date.now(),
    books: validateIndexBackupBooks(obj.books),
  };
}

function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

async function readStreamToUint8Array(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const STREAM_WRITE_CHUNK_BYTES = 256 * 1024;

async function writeBytesInChunks(
  writer: WritableStreamDefaultWriter<BufferSource>,
  bytes: Uint8Array
): Promise<void> {
  for (let offset = 0; offset < bytes.byteLength; offset += STREAM_WRITE_CHUNK_BYTES) {
    const slice = bytes.subarray(offset, Math.min(bytes.byteLength, offset + STREAM_WRITE_CHUNK_BYTES));
    await writer.write(slice as unknown as BufferSource);
  }
  await writer.close();
}

/**
 * Memory-bounded streaming JSON serializer for portable Search Index backups.
 * Loads ONE textbook's indexed pages at a time via `loadBookPages(book.id)` and yields small
 * UTF-8 chunks so peak JS heap stays tiny even for 30,000+ indexed medical textbook pages.
 */
export async function* streamSerializeIndexBackupJsonChunks(
  books: TextbookMeta[],
  loadBookPages: (bookId: string) => Promise<IndexedPageTextEntry[]>,
  options?: {
    bookIds?: string[];
    nowMs?: number;
    pagesPerChunk?: number;
    onProgress?: (info: {
      booksProcessed: number;
      totalBooks: number;
      exportedBooks: number;
      exportedPages: number;
      currentBookTitle: string;
    }) => void;
  }
): AsyncGenerator<Uint8Array, { exportedBooks: number; exportedPages: number }> {
  const encoder = new TextEncoder();
  const allowedIds = options?.bookIds ? new Set(options.bookIds) : null;
  const candidateBooks = allowedIds ? books.filter((b) => allowedIds.has(b.id)) : books;
  const pagesPerChunk = Math.max(25, options?.pagesPerChunk ?? 150);
  const exportedAt = options?.nowMs ?? Date.now();

  yield encoder.encode(`{"app":"vade-index","schemaVersion":1,"exportedAt":${exportedAt},"books":[`);

  let exportedBooks = 0;
  let exportedPages = 0;

  for (let bi = 0; bi < candidateBooks.length; bi++) {
    const book = candidateBooks[bi];
    const rawEntries = await loadBookPages(book.id);
    if (!rawEntries || rawEntries.length === 0) {
      options?.onProgress?.({
        booksProcessed: bi + 1,
        totalBooks: candidateBooks.length,
        exportedBooks,
        exportedPages,
        currentBookTitle: book.title,
      });
      continue;
    }

    const sorted = [...rawEntries].sort((a, b) => a.pageNumber - b.pageNumber);
    let minVersion = CURRENT_INDEX_VERSION;
    for (let i = 0; i < sorted.length; i++) {
      const v = sorted[i].indexVersion ?? 1;
      if (v < minVersion) minVersion = v;
    }

    const bookPrefix =
      (exportedBooks > 0 ? ',' : '') +
      `{"bookId":${JSON.stringify(book.id)},"title":${JSON.stringify(book.title)},"fileName":${JSON.stringify(book.fileName)},"fileSizeBytes":${Number.isFinite(book.fileSizeBytes) ? book.fileSizeBytes : 0},"totalPages":${Number.isFinite(book.totalPages) ? book.totalPages : sorted.length},"indexVersion":${minVersion},"pages":[`;
    yield encoder.encode(bookPrefix);

    for (let pi = 0; pi < sorted.length; pi += pagesPerChunk) {
      const end = Math.min(sorted.length, pi + pagesPerChunk);
      let sliceStr = '';
      for (let j = pi; j < end; j++) {
        const entry = sorted[j];
        const compact: VadeIndexBackupPage = {
          p: entry.pageNumber,
          t: entry.text ?? '',
          ...(entry.isReferencePage ? { r: 1 as const } : {}),
        };
        if (j > 0) sliceStr += ',';
        sliceStr += JSON.stringify(compact);
      }
      yield encoder.encode(sliceStr);
    }

    yield encoder.encode(']}');
    exportedBooks++;
    exportedPages += sorted.length;
    options?.onProgress?.({
      booksProcessed: bi + 1,
      totalBooks: candidateBooks.length,
      exportedBooks,
      exportedPages,
      currentBookTitle: book.title,
    });
  }

  yield encoder.encode(']}');
  return { exportedBooks, exportedPages };
}

/**
 * Streams a Search Index backup book-by-book through native `CompressionStream('gzip')` (when
 * available & preferred) directly into a chunk sink (`onChunk`), ensuring neither JS nor Android
 * Java heap ever allocates the full uncompressed JSON string or full archive buffer at once.
 */
export async function streamEncodeIndexBackupToSink(
  books: TextbookMeta[],
  loadBookPages: (bookId: string) => Promise<IndexedPageTextEntry[]>,
  onChunk: (chunk: Uint8Array) => Promise<void> | void,
  options?: {
    bookIds?: string[];
    nowMs?: number;
    preferGzip?: boolean;
    onProgress?: (info: {
      booksProcessed: number;
      totalBooks: number;
      exportedBooks: number;
      exportedPages: number;
      currentBookTitle: string;
    }) => void;
  }
): Promise<{
  exportedBooks: number;
  exportedPages: number;
  bytesWritten: number;
  compressed: boolean;
  mimeType: string;
  extension: string;
}> {
  const wantGzip = (options?.preferGzip ?? true) && typeof CompressionStream === 'function';
  let bytesWritten = 0;
  let gzipStream: CompressionStream | null = null;
  if (wantGzip) {
    try {
      gzipStream = new CompressionStream('gzip');
    } catch {
      gzipStream = null;
    }
  }

  if (gzipStream) {
    const cs = gzipStream;
    const writer = cs.writable.getWriter();
    const reader = cs.readable.getReader();

    let exportedBooks = 0;
    let exportedPages = 0;

    const pumpInput = (async () => {
      try {
        const gen = streamSerializeIndexBackupJsonChunks(books, loadBookPages, {
          bookIds: options?.bookIds,
          nowMs: options?.nowMs,
          onProgress: options?.onProgress,
        });
        for (;;) {
          const step = await gen.next();
          if (step.done) {
            exportedBooks = step.value.exportedBooks;
            exportedPages = step.value.exportedPages;
            break;
          }
          if (step.value.byteLength > 0) {
            await writer.write(step.value as unknown as BufferSource);
          }
        }
        await writer.close();
      } catch (err) {
        await writer.abort(err).catch(() => {});
        throw err;
      }
    })();

    const pumpOutput = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          bytesWritten += value.byteLength;
          await onChunk(value);
        }
      }
    })();

    await Promise.all([pumpInput, pumpOutput]);

    return {
      exportedBooks,
      exportedPages,
      bytesWritten,
      compressed: true,
      mimeType: 'application/gzip',
      extension: '.vade-index.gz',
    };
  }

  const gen = streamSerializeIndexBackupJsonChunks(books, loadBookPages, {
    bookIds: options?.bookIds,
    nowMs: options?.nowMs,
    onProgress: options?.onProgress,
  });
  let exportedBooks = 0;
  let exportedPages = 0;
  for (;;) {
    const step = await gen.next();
    if (step.done) {
      exportedBooks = step.value.exportedBooks;
      exportedPages = step.value.exportedPages;
      break;
    }
    if (step.value.byteLength > 0) {
      bytesWritten += step.value.byteLength;
      await onChunk(step.value);
    }
  }

  return {
    exportedBooks,
    exportedPages,
    bytesWritten,
    compressed: false,
    mimeType: 'application/json;charset=utf-8',
    extension: '.vade-index.json',
  };
}

/**
 * Encodes a `VadeIndexBackupPayload` using native `CompressionStream('gzip')` when supported
 * (shrinking textbook text ~70–75%), falling back cleanly to compact UTF-8 JSON otherwise.
 */
export async function encodeIndexBackupArchive(
  payload: VadeIndexBackupPayload,
  options?: { preferGzip?: boolean }
): Promise<{ bytes: Uint8Array; compressed: boolean; mimeType: string; extension: string }> {
  const jsonText = serializeIndexBackupJson(payload);
  const rawBytes = new TextEncoder().encode(jsonText);
  const wantGzip = options?.preferGzip ?? true;

  if (wantGzip && typeof CompressionStream === 'function') {
    try {
      const cs = new CompressionStream('gzip');
      const writer = cs.writable.getWriter();
      const writePromise = writeBytesInChunks(writer, rawBytes);
      const readPromise = readStreamToUint8Array(cs.readable);
      const [, compressedBytes] = await Promise.all([writePromise, readPromise]);
      if (compressedBytes.byteLength > 0 && isGzipBytes(compressedBytes)) {
        return {
          bytes: compressedBytes,
          compressed: true,
          mimeType: 'application/gzip',
          extension: '.vade-index.gz',
        };
      }
    } catch {
      // Fall through cleanly to plain UTF-8 JSON
    }
  }

  return {
    bytes: rawBytes,
    compressed: false,
    mimeType: 'application/json;charset=utf-8',
    extension: '.vade-index.json',
  };
}

/**
 * Parses either a gzip-compressed `.vade-index.gz` binary buffer OR a plain UTF-8 JSON string.
 */
export async function parseIndexBackupInput(
  input: string | Uint8Array | ArrayBuffer
): Promise<VadeIndexBackupPayload> {
  if (typeof input === 'string') {
    return parseIndexBackupJson(input);
  }
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength === 0) {
    throw new Error('Selected index backup file is empty.');
  }
  if (isGzipBytes(bytes)) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error(
        'This browser does not support native gzip decompression. Export a plain JSON index backup instead.'
      );
    }
    let decompressed: Uint8Array;
    try {
      const ds = new DecompressionStream('gzip');
      const writer = ds.writable.getWriter();
      const writePromise = writeBytesInChunks(writer, bytes);
      const readPromise = readStreamToUint8Array(ds.readable);
      [, decompressed] = await Promise.all([writePromise, readPromise]);
    } catch {
      throw new Error(
        'Could not decompress this gzip search index backup. The file may be incomplete or corrupted.'
      );
    }
    const text = new TextDecoder('utf-8').decode(decompressed);
    return parseIndexBackupJson(text);
  }

  const text = new TextDecoder('utf-8').decode(bytes);
  return parseIndexBackupJson(text);
}

/**
 * Triggers a reliable browser download for binary/compressed index backup files or chunk arrays.
 */
export function triggerWebBinaryDownload(
  fileName: string,
  bytesOrChunks: Uint8Array | Uint8Array[],
  mimeType: string
): void {
  const parts: BlobPart[] = Array.isArray(bytesOrChunks)
    ? (bytesOrChunks as unknown as BlobPart[])
    : [bytesOrChunks as unknown as BlobPart];
  const blob = new Blob(parts, { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 15_000);
}

/**
 * Matches archived index books to the user's installed library books across reinstalls:
 *   1. Exact `bookId`
 *   2. Exact `fileName` (case-insensitive) + matching `fileSizeBytes`
 *   3. Normalized `fileName` (strips copy suffixes & punctuation)
 *   4. Title token similarity (>= 0.65 overlap, optionally reinforced by totalPages proximity)
 */
export function matchIndexBackupBooksToLibrary(
  archiveBooks: VadeIndexBackupBook[],
  libraryBooks: TextbookMeta[]
): IndexRestorePlan {
  const usedLibraryIds = new Set<string>();
  const matches: IndexBookMatchResult[] = [];

  for (const arch of archiveBooks) {
    let target: TextbookMeta | null = null;
    let reason: IndexBookMatchReason = 'unmatched';
    let confidenceLabel = 'Not in library yet';

    // 1. Exact bookId
    const exactId = libraryBooks.find((b) => b.id === arch.bookId && !usedLibraryIds.has(b.id));
    if (exactId) {
      target = exactId;
      reason = 'exact_id';
      confidenceLabel = 'Exact match';
    }

    // 2. Exact filename + file size
    if (!target && arch.fileName) {
      const archLower = arch.fileName.trim().toLowerCase();
      const byFileAndSize = libraryBooks.find(
        (b) =>
          !usedLibraryIds.has(b.id) &&
          b.fileName.trim().toLowerCase() === archLower &&
          arch.fileSizeBytes > 0 &&
          b.fileSizeBytes === arch.fileSizeBytes
      );
      if (byFileAndSize) {
        target = byFileAndSize;
        reason = 'filename_and_size';
        confidenceLabel = 'Matched by file & size';
      }
    }

    // 3. Normalized filename
    if (!target && arch.fileName) {
      const archNorm = normalizePdfFileName(arch.fileName);
      if (archNorm.length >= 4) {
        const normHits = libraryBooks.filter(
          (b) => !usedLibraryIds.has(b.id) && normalizePdfFileName(b.fileName) === archNorm
        );
        if (normHits.length > 1) {
          normHits.sort(
            (a, b) =>
              Math.abs(a.fileSizeBytes - arch.fileSizeBytes) -
                Math.abs(b.fileSizeBytes - arch.fileSizeBytes) ||
              Math.abs(a.totalPages - arch.totalPages) -
                Math.abs(b.totalPages - arch.totalPages)
          );
        }
        const byNormName = normHits[0];
        if (byNormName) {
          target = byNormName;
          reason = 'normalized_filename';
          confidenceLabel = 'Matched by filename';
        }
      }
    }

    // 4. Title similarity
    if (!target && arch.title) {
      let bestBook: TextbookMeta | null = null;
      let bestScore = 0;
      for (const lib of libraryBooks) {
        if (usedLibraryIds.has(lib.id)) continue;
        const overlap = computeTitleOverlap(arch.title, lib.title);
        const pageBonus =
          arch.totalPages > 0 && lib.totalPages > 0 && Math.abs(arch.totalPages - lib.totalPages) <= 4
            ? 0.1
            : 0;
        const score = overlap + pageBonus;
        if (overlap >= 0.6 && score > bestScore) {
          bestScore = score;
          bestBook = lib;
        }
      }
      if (bestBook) {
        target = bestBook;
        reason = 'title_similarity';
        confidenceLabel = 'Matched by title';
      }
    }

    if (target) {
      usedLibraryIds.add(target.id);
    }

    matches.push({
      archiveBook: arch,
      targetBook: target,
      reason,
      confidenceLabel,
    });
  }

  let matchedBookCount = 0;
  let unmatchedBookCount = 0;
  let totalArchivePages = 0;
  let restorablePages = 0;

  for (const m of matches) {
    totalArchivePages += m.archiveBook.pages.length;
    if (m.targetBook) {
      matchedBookCount++;
      restorablePages += m.archiveBook.pages.length;
    } else {
      unmatchedBookCount++;
    }
  }

  return {
    matches,
    matchedBookCount,
    unmatchedBookCount,
    totalArchivePages,
    restorablePages,
  };
}

/**
 * Converts a matched `IndexRestorePlan` into ready-to-persist `IndexedPageTextEntry[]`
 * remapped to each installed textbook's current `bookId`.
 */
export function buildRestoredIndexEntries(
  plan: IndexRestorePlan,
  existingPageNumsByBook: Record<string, Set<number>>,
  mode: IndexRestoreMode,
  nowMs: number = Date.now()
): {
  entriesToSave: IndexedPageTextEntry[];
  bookIdsToClearFirst: string[];
  booksUpdated: number;
  pagesAdded: number;
  pagesSkipped: number;
} {
  const entriesToSave: IndexedPageTextEntry[] = [];
  const bookIdsToClearFirst: string[] = [];
  let booksUpdated = 0;
  let pagesAdded = 0;
  let pagesSkipped = 0;

  for (const match of plan.matches) {
    if (!match.targetBook) continue;
    const targetBookId = match.targetBook.id;
    const existingSet = existingPageNumsByBook[targetBookId] ?? new Set<number>();

    if (mode === 'overwrite') {
      bookIdsToClearFirst.push(targetBookId);
    }

    let addedForBook = 0;
    for (const pg of match.archiveBook.pages) {
      if (mode === 'merge' && existingSet.has(pg.p)) {
        pagesSkipped++;
        continue;
      }
      const isRef = pg.r === 1 ? true : detectReferenceOrIndexPage(pg.t);
      entriesToSave.push({
        id: buildPageTextEntryId(targetBookId, pg.p),
        bookId: targetBookId,
        pageNumber: pg.p,
        text: pg.t,
        updatedAt: nowMs,
        indexVersion: match.archiveBook.indexVersion || CURRENT_INDEX_VERSION,
        ...(isRef ? { isReferencePage: true } : {}),
      });
      addedForBook++;
      pagesAdded++;
    }

    if (addedForBook > 0) {
      booksUpdated++;
    }
  }

  return {
    entriesToSave,
    bookIdsToClearFirst,
    booksUpdated,
    pagesAdded,
    pagesSkipped,
  };
}
