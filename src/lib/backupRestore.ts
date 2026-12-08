import type {
  PdfAnnotation,
  ReadingSessionLog,
  StudyCard,
  TextbookMeta,
  TopicSection,
} from '../types/vade';
import { mergeBookBookmarks } from './readerBookmarks';
import {
  validateIndexBackupBooks,
  type VadeIndexBackupBook,
} from './searchIndexBackup';
import {
  CURRENT_INDEX_VERSION,
  type IndexedPageTextEntry,
} from './searchIndexEngine';
import {
  mergeCustomPronunciationLists,
  sanitizeCustomPronunciationRules,
  type CustomPronunciationRule,
} from './speechPreferences';

export interface VadeWorkspaceSnapshot {
  books: TextbookMeta[];
  annotations: PdfAnnotation[];
  cards: StudyCard[];
  logs: ReadingSessionLog[];
  /** Optional map of `imageBlobId` -> base64 data URL (image/webp or image/png) for lossless backup of diagram cards. */
  cardImages?: Record<string, string>;
  /** Optional portable offline search index books (opt-in on full backups; omitted from lightweight sync packages). */
  searchIndex?: VadeIndexBackupBook[];
  /** Optional custom medical pronunciation overrides from Voice & Read Aloud preferences. */
  speechCustomRules?: CustomPronunciationRule[];
}

export interface VadeBackupPayload extends VadeWorkspaceSnapshot {
  app: 'vade';
  schemaVersion: 1;
  exportedAt: number;
}

export type RestoreMode = 'merge' | 'replace';

/**
 * Formats a local filesystem-safe timestamp (`YYYY-MM-DD_HH-mm-ss`) for backup filenames
 * so multiple exports on the same day are distinguishable by exact date and time.
 */
export function formatBackupTimestampSlug(nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${day}_${hh}-${mm}-${ss}`;
}

export function buildVadeBackupPayload(
  snapshot: VadeWorkspaceSnapshot,
  nowMs: number = Date.now()
): VadeBackupPayload {
  return {
    app: 'vade',
    schemaVersion: 1,
    exportedAt: nowMs,
    books: snapshot.books,
    annotations: snapshot.annotations,
    cards: snapshot.cards,
    logs: snapshot.logs,
    ...(snapshot.cardImages && Object.keys(snapshot.cardImages).length > 0
      ? { cardImages: snapshot.cardImages }
      : {}),
    ...(snapshot.searchIndex && snapshot.searchIndex.length > 0
      ? { searchIndex: snapshot.searchIndex }
      : {}),
    ...(snapshot.speechCustomRules && snapshot.speechCustomRules.length > 0
      ? { speechCustomRules: sanitizeCustomPronunciationRules(snapshot.speechCustomRules) }
      : {}),
  };
}

export function serializeVadeBackup(
  snapshot: VadeWorkspaceSnapshot,
  nowMs: number = Date.now()
): string {
  const payload = buildVadeBackupPayload(snapshot, nowMs);
  // Pretty-printing 15,000+ indexed pages doubles string size & memory; keep compact when searchIndex is included
  if (payload.searchIndex && payload.searchIndex.length > 0) {
    return JSON.stringify(payload);
  }
  return JSON.stringify(payload, null, 2);
}

/**
 * Streams a Full Workspace Backup or Cross-Device Sync Package (including diagram `cardImages`
 * and optional per-book `searchIndex`) directly into a UTF-8 chunk sink without ever loading
 * all indexed pages or allocating one giant JSON string.
 */
export async function streamSerializeVadeBackupToSink(
  snapshot: Omit<VadeWorkspaceSnapshot, 'searchIndex'>,
  onChunk: (chunk: Uint8Array) => Promise<void> | void,
  options?: {
    nowMs?: number;
    stripDeviceSafFields?: boolean;
    streamCardImages?: {
      blobs: Record<string, Blob>;
      encodeBlob: (blob: Blob) => Promise<string>;
      onImageProgress?: (done: number, total: number) => void;
    };
    loadBookPages?: (bookId: string) => Promise<IndexedPageTextEntry[]>;
    pagesPerChunk?: number;
    onIndexProgress?: (booksDone: number, totalBooks: number, pagesExported: number) => void;
  }
): Promise<{ bytesWritten: number; exportedIndexPages: number; exportedIndexBooks: number }> {
  const encoder = new TextEncoder();
  let bytesWritten = 0;
  const emit = async (text: string) => {
    if (!text) return;
    const bytes = encoder.encode(text);
    bytesWritten += bytes.byteLength;
    await onChunk(bytes);
  };

  const nowMs = options?.nowMs ?? Date.now();
  const exportBooks = options?.stripDeviceSafFields
    ? snapshot.books.map((book) => {
        const { nativeSafUri: _uri, nativeSafWritable: _writable, ...portable } = book;
        return portable;
      })
    : snapshot.books;

  // Emit core workspace metadata and arrays incrementally
  await emit(`{"app":"vade","schemaVersion":1,"exportedAt":${nowMs},"books":`);
  await emit(JSON.stringify(exportBooks));
  await emit(',"annotations":');
  await emit(JSON.stringify(snapshot.annotations));
  await emit(',"cards":');
  await emit(JSON.stringify(snapshot.cards));
  await emit(',"logs":');
  await emit(JSON.stringify(snapshot.logs));
  if (snapshot.speechCustomRules && snapshot.speechCustomRules.length > 0) {
    await emit(',"speechCustomRules":');
    await emit(JSON.stringify(sanitizeCustomPronunciationRules(snapshot.speechCustomRules)));
  }

  // Stream diagram cardImages one entry at a time so base64 payloads never accumulate in a single string
  if (options?.streamCardImages) {
    const entries = Object.entries(options.streamCardImages.blobs);
    let openedImages = false;
    for (let i = 0; i < entries.length; i++) {
      const [id, blob] = entries[i];
      const dataUrl = await options.streamCardImages.encodeBlob(blob);
      if (!openedImages) {
        await emit(',"cardImages":{');
        openedImages = true;
      } else {
        await emit(',');
      }
      await emit(`${JSON.stringify(id)}:${JSON.stringify(dataUrl)}`);
      options.streamCardImages.onImageProgress?.(i + 1, entries.length);
    }
    if (openedImages) {
      await emit('}');
    }
  } else if (snapshot.cardImages && Object.keys(snapshot.cardImages).length > 0) {
    const entries = Object.entries(snapshot.cardImages);
    await emit(',"cardImages":{');
    for (let i = 0; i < entries.length; i++) {
      const [id, dataUrl] = entries[i];
      await emit(`${i > 0 ? ',' : ''}${JSON.stringify(id)}:${JSON.stringify(dataUrl)}`);
    }
    await emit('}');
  }

  let exportedIndexBooks = 0;
  let exportedIndexPages = 0;

  if (options?.loadBookPages) {
    const pagesPerChunk = Math.max(25, options.pagesPerChunk ?? 150);
    let openedArray = false;

    for (let bi = 0; bi < snapshot.books.length; bi++) {
      const book = snapshot.books[bi];
      const rawEntries = await options.loadBookPages(book.id);
      if (!rawEntries || rawEntries.length === 0) {
        options.onIndexProgress?.(bi + 1, snapshot.books.length, exportedIndexPages);
        continue;
      }

      if (!openedArray) {
        await emit(',"searchIndex":[');
        openedArray = true;
      } else {
        await emit(',');
      }

      const sorted = [...rawEntries].sort((a, b) => a.pageNumber - b.pageNumber);
      let minVersion = CURRENT_INDEX_VERSION;
      for (let i = 0; i < sorted.length; i++) {
        const v = sorted[i].indexVersion ?? 1;
        if (v < minVersion) minVersion = v;
      }

      await emit(
        `{"bookId":${JSON.stringify(book.id)},"title":${JSON.stringify(book.title)},"fileName":${JSON.stringify(book.fileName)},"fileSizeBytes":${Number.isFinite(book.fileSizeBytes) ? book.fileSizeBytes : 0},"totalPages":${Number.isFinite(book.totalPages) ? book.totalPages : sorted.length},"indexVersion":${minVersion},"pages":[`
      );

      for (let pi = 0; pi < sorted.length; pi += pagesPerChunk) {
        const end = Math.min(sorted.length, pi + pagesPerChunk);
        let sliceStr = '';
        for (let j = pi; j < end; j++) {
          const entry = sorted[j];
          const compact = {
            p: entry.pageNumber,
            t: entry.text ?? '',
            ...(entry.isReferencePage ? { r: 1 as const } : {}),
          };
          if (j > 0) sliceStr += ',';
          sliceStr += JSON.stringify(compact);
        }
        await emit(sliceStr);
      }

      await emit(']}');
      exportedIndexBooks++;
      exportedIndexPages += sorted.length;
      options.onIndexProgress?.(bi + 1, snapshot.books.length, exportedIndexPages);
    }

    if (openedArray) {
      await emit(']');
    }
  }

  await emit('}');

  return { bytesWritten, exportedIndexPages, exportedIndexBooks };
}

function isGzipMagicBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

const GZIP_STREAM_CHUNK_BYTES = 256 * 1024;

async function writeUint8ChunksAndClose(
  writer: WritableStreamDefaultWriter<BufferSource>,
  bytes: Uint8Array
): Promise<void> {
  for (let offset = 0; offset < bytes.byteLength; offset += GZIP_STREAM_CHUNK_BYTES) {
    const slice = bytes.subarray(
      offset,
      Math.min(bytes.byteLength, offset + GZIP_STREAM_CHUNK_BYTES)
    );
    await writer.write(slice as unknown as BufferSource);
  }
  await writer.close();
}

async function readReadableStreamToBytes(
  stream: ReadableStream<Uint8Array>
): Promise<Uint8Array> {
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

/**
 * Streams a combined workspace + optional search-index backup through `CompressionStream('gzip')`
 * directly into `onChunk`, producing a compact `.vade.json.gz` archive (~70-75% smaller than JSON)
 * without holding the entire uncompressed payload in JS or Android Java heap. Falls back cleanly
 * to uncompressed UTF-8 `.json` only if `CompressionStream` is unavailable.
 */
export async function streamSerializeVadeBackupToGzipSink(
  snapshot: Omit<VadeWorkspaceSnapshot, 'searchIndex'>,
  onChunk: (chunk: Uint8Array) => Promise<void> | void,
  options?: Parameters<typeof streamSerializeVadeBackupToSink>[2] & {
    preferGzip?: boolean;
  }
): Promise<{
  bytesWritten: number;
  exportedIndexPages: number;
  exportedIndexBooks: number;
  compressed: boolean;
  mimeType: string;
  extension: string;
}> {
  const wantGzip = (options?.preferGzip ?? true) && typeof CompressionStream === 'function';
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
    let bytesWritten = 0;
    let stats = { bytesWritten: 0, exportedIndexPages: 0, exportedIndexBooks: 0 };

    const pumpInput = (async () => {
      try {
        stats = await streamSerializeVadeBackupToSink(
          snapshot,
          async (chunk) => {
            if (chunk.byteLength > 0) {
              await writer.write(chunk as unknown as BufferSource);
            }
          },
          options
        );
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
      bytesWritten,
      exportedIndexPages: stats.exportedIndexPages,
      exportedIndexBooks: stats.exportedIndexBooks,
      compressed: true,
      mimeType: 'application/gzip',
      extension: '.vade.json.gz',
    };
  }

  const rawStats = await streamSerializeVadeBackupToSink(snapshot, onChunk, options);
  return {
    bytesWritten: rawStats.bytesWritten,
    exportedIndexPages: rawStats.exportedIndexPages,
    exportedIndexBooks: rawStats.exportedIndexBooks,
    compressed: false,
    mimeType: 'application/json;charset=utf-8',
    extension: '.json',
  };
}

const SAFE_RASTER_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeHttpSources(
  sources: unknown
): Array<{ title: string; uri: string }> | undefined {
  if (!Array.isArray(sources)) return undefined;
  return sources.filter((entry): entry is { title: string; uri: string } => {
    if (!entry || typeof entry !== 'object') return false;
    const rec = entry as { title?: unknown; uri?: unknown };
    if (typeof rec.title !== 'string' || typeof rec.uri !== 'string') return false;
    try {
      const parsed = new URL(rec.uri);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
      return false;
    }
  });
}

/**
 * Parses and validates a JSON backup file produced by Vade.
 * Throws a human-readable Error if the file is corrupted or from an incompatible format.
 */
export function parseAndValidateVadeBackup(rawJson: string): VadeBackupPayload {
  const cleaned = typeof rawJson === 'string' ? rawJson.replace(/^\uFEFF/, '').trim() : '';
  if (!cleaned) {
    throw new Error('Selected backup file is empty.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error('This file is not valid JSON.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Backup file is empty or malformed.');
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.app === 'vade-index') {
    throw new Error(
      'This is a standalone Search Index Backup. Use Restore Index in Search Index & Storage instead.'
    );
  }
  const schemaVer = Number(obj.schemaVersion);
  if (obj.app !== 'vade' || schemaVer !== 1) {
    throw new Error('Unsupported backup format. Please select a Vade backup JSON file.');
  }
  const rawLogs = obj.logs === undefined ? [] : obj.logs;
  if (
    !Array.isArray(obj.books) ||
    !Array.isArray(obj.annotations) ||
    !Array.isArray(obj.cards) ||
    !Array.isArray(rawLogs)
  ) {
    throw new Error('Backup file is missing required library, annotation, card, or log sections.');
  }

  const sanitizedBooks: TextbookMeta[] = [];
  for (const b of obj.books) {
    if (
      !b ||
      typeof b !== 'object' ||
      typeof (b as TextbookMeta).id !== 'string' ||
      typeof (b as TextbookMeta).title !== 'string' ||
      !Array.isArray((b as TextbookMeta).topics)
    ) {
      throw new Error('Backup contains an invalid textbook entry.');
    }
    const book = { ...(b as TextbookMeta) };
    if (book.bookInfo && typeof book.bookInfo === 'object') {
      const safeSources = sanitizeHttpSources(book.bookInfo.sources);
      book.bookInfo = {
        ...book.bookInfo,
        sources: safeSources ?? [],
      };
    }
    if (book.aiProfile && typeof book.aiProfile === 'object') {
      const safeSources = sanitizeHttpSources(book.aiProfile.sources);
      book.aiProfile = {
        ...book.aiProfile,
        sources: safeSources ?? [],
      };
    }
    sanitizedBooks.push(book);
  }
  for (const a of obj.annotations) {
    if (
      !a ||
      typeof a !== 'object' ||
      typeof (a as PdfAnnotation).id !== 'string' ||
      typeof (a as PdfAnnotation).bookId !== 'string'
    ) {
      throw new Error('Backup contains an invalid annotation entry.');
    }
  }
  for (const c of obj.cards) {
    if (!c || typeof c !== 'object' || typeof (c as StudyCard).id !== 'string' || typeof (c as StudyCard).front !== 'string') {
      throw new Error('Backup contains an invalid flashcard entry.');
    }
  }
  for (const l of rawLogs) {
    if (
      !l ||
      typeof l !== 'object' ||
      typeof (l as ReadingSessionLog).id !== 'string' ||
      typeof (l as ReadingSessionLog).bookId !== 'string'
    ) {
      throw new Error('Backup contains an invalid reading log entry.');
    }
  }

  let cardImages: Record<string, string> | undefined;
  if (obj.cardImages && typeof obj.cardImages === 'object' && !Array.isArray(obj.cardImages)) {
    const cleanImages: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const [key, val] of Object.entries(obj.cardImages as Record<string, unknown>)) {
      if (
        typeof key === 'string' &&
        key.length > 0 &&
        !FORBIDDEN_OBJECT_KEYS.has(key) &&
        typeof val === 'string' &&
        SAFE_RASTER_IMAGE_DATA_URL_RE.test(val)
      ) {
        cleanImages[key] = val;
      }
    }
    if (Object.keys(cleanImages).length > 0) {
      cardImages = cleanImages;
    }
  }

  let searchIndex: VadeIndexBackupBook[] | undefined;
  if (Array.isArray(obj.searchIndex) && obj.searchIndex.length > 0) {
    searchIndex = validateIndexBackupBooks(obj.searchIndex);
  }

  const speechCustomRules = sanitizeCustomPronunciationRules(obj.speechCustomRules);

  return {
    app: 'vade',
    schemaVersion: 1,
    exportedAt: typeof obj.exportedAt === 'number' ? obj.exportedAt : Date.now(),
    books: sanitizedBooks,
    annotations: obj.annotations as PdfAnnotation[],
    cards: obj.cards as StudyCard[],
    logs: rawLogs as ReadingSessionLog[],
    ...(cardImages ? { cardImages } : {}),
    ...(searchIndex ? { searchIndex } : {}),
    ...(speechCustomRules.length > 0 ? { speechCustomRules } : {}),
  };
}

/**
 * Parses and validates either a plain UTF-8 `.json` Vade backup or a gzip-compressed
 * `.vade.json.gz` combined workspace archive.
 */
export async function parseAndValidateVadeBackupInput(
  input: string | Uint8Array | ArrayBuffer
): Promise<VadeBackupPayload> {
  if (typeof input === 'string') {
    return parseAndValidateVadeBackup(input);
  }
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength === 0) {
    throw new Error('Selected backup file is empty.');
  }

  if (isGzipMagicBytes(bytes)) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error(
        'This browser does not support native gzip decompression. Please open in an updated browser or export an uncompressed JSON backup.'
      );
    }
    let decompressed: Uint8Array;
    try {
      const ds = new DecompressionStream('gzip');
      const writer = ds.writable.getWriter();
      const writePromise = writeUint8ChunksAndClose(writer, bytes);
      const readPromise = readReadableStreamToBytes(ds.readable);
      [, decompressed] = await Promise.all([writePromise, readPromise]);
    } catch {
      throw new Error(
        'Could not decompress this gzip backup file. The archive may be incomplete or corrupted.'
      );
    }
    const text = new TextDecoder('utf-8').decode(decompressed);
    return parseAndValidateVadeBackup(text);
  }

  const text = new TextDecoder('utf-8').decode(bytes);
  return parseAndValidateVadeBackup(text);
}

/**
 * Reads a browser File as UTF-8 text with a FileReader fallback for older Android/HarmonyOS WebViews.
 */
export async function readFileAsUtf8Text(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    try {
      return await file.text();
    } catch {
      // Fall back to FileReader below
    }
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('Unable to read selected file.'));
    reader.readAsText(file, 'utf-8');
  });
}

/**
 * Triggers a reliable browser JSON download by mounting the anchor to document.body
 * and deferring Blob URL revocation so Safari, Firefox, and mobile Chrome finish reading the blob.
 */
export function triggerWebJsonDownload(fileName: string, jsonText: string): void {
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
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

function mergeTopicSections(existing: TopicSection[], incoming: TopicSection[]): TopicSection[] {
  const incomingById = new Map(incoming.map((t) => [t.id, t]));
  const merged = existing.map((cur) => {
    const inc = incomingById.get(cur.id);
    if (!inc) return cur;
    incomingById.delete(cur.id);

    const curLast = cur.lastReadAt ?? 0;
    const incLast = inc.lastReadAt ?? 0;
    const useIncomingProgress =
      (inc.status === 'completed' && cur.status !== 'completed') ||
      incLast > curLast;

    const mergedTopicTags = Array.from(
      new Set([...(cur.rotationTags ?? []), ...(inc.rotationTags ?? [])])
    );

    const mergedAiBrief =
      (inc.aiBrief?.fetchedAt ?? 0) > (cur.aiBrief?.fetchedAt ?? 0)
        ? inc.aiBrief
        : cur.aiBrief ?? inc.aiBrief;

    const mergedMedicalContext =
      (inc.medicalContext?.fetchedAt ?? 0) > (cur.medicalContext?.fetchedAt ?? 0)
        ? inc.medicalContext
        : cur.medicalContext ?? inc.medicalContext;

    const mergedPassages =
      (inc.passages?.length ?? 0) > (cur.passages?.length ?? 0)
        ? inc.passages
        : cur.passages ?? inc.passages;

    const mergedSubSections =
      (inc.subSections?.length ?? 0) > (cur.subSections?.length ?? 0)
        ? inc.subSections
        : cur.subSections ?? inc.subSections;

    const mergedBreadcrumb =
      (cur.contextBreadcrumb?.length ?? 0) >= (inc.contextBreadcrumb?.length ?? 0)
        ? cur.contextBreadcrumb
        : inc.contextBreadcrumb;

    return {
      ...cur,
      ...(mergedTopicTags.length > 0 ? { rotationTags: mergedTopicTags } : {}),
      ...(mergedBreadcrumb && mergedBreadcrumb.length > 0
        ? { contextBreadcrumb: mergedBreadcrumb }
        : {}),
      ...(mergedSubSections && mergedSubSections.length > 0
        ? { subSections: mergedSubSections }
        : {}),
      ...(mergedPassages && mergedPassages.length > 0 ? { passages: mergedPassages } : {}),
      ...(mergedMedicalContext ? { medicalContext: mergedMedicalContext } : {}),
      ...(mergedAiBrief ? { aiBrief: mergedAiBrief } : {}),
      ...(cur.localExcerpt || inc.localExcerpt
        ? { localExcerpt: cur.localExcerpt ?? inc.localExcerpt }
        : {}),
      ...(typeof cur.clinicalDensityScore === 'number' || typeof inc.clinicalDensityScore === 'number'
        ? { clinicalDensityScore: inc.clinicalDensityScore ?? cur.clinicalDensityScore }
        : {}),
      ...(cur.aimedPickReason || inc.aimedPickReason
        ? { aimedPickReason: inc.aimedPickReason ?? cur.aimedPickReason }
        : {}),
      ...(typeof cur.aiPriorityScore === 'number' || typeof inc.aiPriorityScore === 'number'
        ? { aiPriorityScore: inc.aiPriorityScore ?? cur.aiPriorityScore }
        : {}),
      ...(cur.aiPickReason || inc.aiPickReason
        ? { aiPickReason: inc.aiPickReason ?? cur.aiPickReason }
        : {}),
      ...(useIncomingProgress
        ? {
            status: inc.status,
            confidence: inc.confidence ?? cur.confidence,
            lastReadAt: inc.lastReadAt ?? cur.lastReadAt,
            nextDueAt: inc.nextDueAt ?? cur.nextDueAt,
            readCount: Math.max(cur.readCount, inc.readCount),
          }
        : {
            readCount: Math.max(cur.readCount, inc.readCount),
          }),
    };
  });

  for (const extra of incomingById.values()) {
    merged.push(extra);
  }
  return merged;
}

function mergeBookRecords(existing: TextbookMeta, incoming: TextbookMeta): TextbookMeta {
  const visitedSet = new Set<number>([
    ...(existing.visitedPages ?? []),
    ...(incoming.visitedPages ?? []),
  ]);
  const visitedPages = Array.from(visitedSet).sort((a, b) => a - b);
  const mergedBookTags = Array.from(
    new Set([...(existing.rotationTags ?? []), ...(incoming.rotationTags ?? [])])
  );
  const mergedBookmarks = mergeBookBookmarks(existing.bookmarks, incoming.bookmarks);
  const mergedAiProfile =
    (incoming.aiProfile?.fetchedAt ?? 0) > (existing.aiProfile?.fetchedAt ?? 0)
      ? incoming.aiProfile
      : existing.aiProfile ?? incoming.aiProfile;
  const mergedBookInfo =
    (incoming.bookInfo?.fetchedAt ?? 0) > (existing.bookInfo?.fetchedAt ?? 0)
      ? incoming.bookInfo
      : existing.bookInfo ?? incoming.bookInfo;

  return {
    ...existing,
    lastOpenedAt: Math.max(existing.lastOpenedAt ?? 0, incoming.lastOpenedAt ?? 0) || undefined,
    lastViewedPage:
      (incoming.lastOpenedAt ?? 0) > (existing.lastOpenedAt ?? 0)
        ? incoming.lastViewedPage ?? existing.lastViewedPage
        : existing.lastViewedPage ?? incoming.lastViewedPage,
    visitedPages,
    ...(mergedBookmarks.length > 0 ? { bookmarks: mergedBookmarks } : {}),
    topics: mergeTopicSections(existing.topics, incoming.topics),
    ...(mergedBookTags.length > 0 ? { rotationTags: mergedBookTags } : {}),
    ...(mergedBookInfo ? { bookInfo: mergedBookInfo } : {}),
    ...(mergedAiProfile ? { aiProfile: mergedAiProfile } : {}),
    nativeSafUri: existing.nativeSafUri ?? incoming.nativeSafUri,
    nativeSafWritable: existing.nativeSafWritable ?? incoming.nativeSafWritable,
  };
}

/**
 * Recomputes each textbook's `unsavedAnnotationCount` from the authoritative annotations array
 * so backup restores, cross-device merges, and deletions never leave stale counts.
 */
export function reconcileBookUnsavedCounts(
  books: TextbookMeta[],
  annotations: PdfAnnotation[]
): TextbookMeta[] {
  const unsavedByBook = new Map<string, number>();
  for (const ann of annotations) {
    if (ann.source === 'vade' && !ann.syncedToPdf) {
      unsavedByBook.set(ann.bookId, (unsavedByBook.get(ann.bookId) ?? 0) + 1);
    }
  }
  return books.map((book) => {
    const actual = unsavedByBook.get(book.id) ?? 0;
    return book.unsavedAnnotationCount === actual
      ? book
      : { ...book, unsavedAnnotationCount: actual };
  });
}

/**
 * Merges or replaces workspace state cleanly without losing study progress.
 */
export function mergeVadeBackup(
  current: VadeWorkspaceSnapshot,
  incoming: VadeWorkspaceSnapshot,
  mode: RestoreMode
): VadeWorkspaceSnapshot {
  if (mode === 'replace') {
    const existingById = new Map(current.books.map((b) => [b.id, b]));
    const existingByFileName = new Map(
      current.books
        .filter((b) => b.nativeSafUri)
        .map((b) => [b.fileName.trim().toLowerCase(), b])
    );
    const preservedBooks = incoming.books.map((incBook) => {
      const localMatch =
        existingById.get(incBook.id) ??
        existingByFileName.get(incBook.fileName.trim().toLowerCase());
      if (localMatch?.nativeSafUri) {
        return {
          ...incBook,
          nativeSafUri: localMatch.nativeSafUri,
          nativeSafWritable: localMatch.nativeSafWritable,
        };
      }
      return incBook;
    });
    const replacedAnnots = [...incoming.annotations];
    const replacedSpeechRules = sanitizeCustomPronunciationRules(incoming.speechCustomRules ?? []);
    return {
      books: reconcileBookUnsavedCounts(preservedBooks, replacedAnnots),
      annotations: replacedAnnots,
      cards: [...incoming.cards],
      logs: [...incoming.logs],
      cardImages: incoming.cardImages ? { ...incoming.cardImages } : undefined,
      ...(replacedSpeechRules.length > 0 ? { speechCustomRules: replacedSpeechRules } : {}),
    };
  }

  // Merge books
  const booksMap = new Map<string, TextbookMeta>(current.books.map((b) => [b.id, b]));
  for (const incBook of incoming.books) {
    const existing = booksMap.get(incBook.id);
    booksMap.set(incBook.id, existing ? mergeBookRecords(existing, incBook) : incBook);
  }

  // Merge annotations by id using last-write-wins via updatedAt ?? createdAt
  const annMap = new Map<string, PdfAnnotation>(current.annotations.map((a) => [a.id, a]));
  for (const incAnn of incoming.annotations) {
    const existing = annMap.get(incAnn.id);
    if (!existing) {
      annMap.set(incAnn.id, incAnn);
    } else {
      const existingTs = existing.updatedAt ?? existing.createdAt;
      const incomingTs = incAnn.updatedAt ?? incAnn.createdAt;
      if (incomingTs > existingTs) {
        annMap.set(incAnn.id, { ...existing, ...incAnn });
      } else if (incomingTs === existingTs && !existing.noteText && incAnn.noteText) {
        annMap.set(incAnn.id, { ...existing, noteText: incAnn.noteText });
      }
    }
  }

  // Merge cards by id (keep whichever was reviewed more recently)
  const cardMap = new Map<string, StudyCard>(current.cards.map((c) => [c.id, c]));
  for (const incCard of incoming.cards) {
    const existing = cardMap.get(incCard.id);
    if (!existing || (incCard.lastReviewedAt ?? 0) > (existing.lastReviewedAt ?? 0)) {
      cardMap.set(incCard.id, incCard);
    }
  }

  // Merge logs by id
  const logMap = new Map<string, ReadingSessionLog>(current.logs.map((l) => [l.id, l]));
  for (const incLog of incoming.logs) {
    if (!logMap.has(incLog.id)) {
      logMap.set(incLog.id, incLog);
    }
  }

  const mergedImages: Record<string, string> = {
    ...(current.cardImages ?? {}),
    ...(incoming.cardImages ?? {}),
  };

  const mergedAnnotations = Array.from(annMap.values());
  const mergedBooks = reconcileBookUnsavedCounts(
    Array.from(booksMap.values()).sort((a, b) => b.addedAt - a.addedAt),
    mergedAnnotations
  );

  const mergedSpeechRules = mergeCustomPronunciationLists(
    current.speechCustomRules ?? [],
    incoming.speechCustomRules ?? []
  );

  return {
    books: mergedBooks,
    annotations: mergedAnnotations,
    cards: Array.from(cardMap.values()).sort((a, b) => a.dueAt - b.dueAt),
    logs: Array.from(logMap.values()).sort((a, b) => b.completedAt - a.completedAt),
    ...(Object.keys(mergedImages).length > 0 ? { cardImages: mergedImages } : {}),
    ...(mergedSpeechRules.length > 0 ? { speechCustomRules: mergedSpeechRules } : {}),
  };
}

/**
 * Serializes a compact Cross-Device Sync Package (reading progress, highlights, bookmarks,
 * and FSRS cards) stripped of device-specific Android SAF URIs and optionally without
 * diagram blobs for ultra-fast transfer via AirDrop, Nearby Share, Syncthing, or Drive.
 */
export function serializeLightweightSyncPackage(
  snapshot: VadeWorkspaceSnapshot,
  nowMs: number = Date.now()
): string {
  const portableBooks = snapshot.books.map((book) => {
    const { nativeSafUri: _uri, nativeSafWritable: _writable, ...portable } = book;
    return portable;
  });
  return serializeVadeBackup(
    {
      books: portableBooks,
      annotations: snapshot.annotations,
      cards: snapshot.cards,
      logs: snapshot.logs,
      cardImages: snapshot.cardImages,
      speechCustomRules: snapshot.speechCustomRules,
    },
    nowMs
  );
}
