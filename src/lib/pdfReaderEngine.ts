import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type {
  BookArchetype,
  BookStructuralProfile,
  DetectionMethod,
  EmbeddedPdfMetadata,
  FocusedPassage,
  HeadingCandidate,
  HighlightColor,
  PageTextSample,
  PdfAnnotation,
  PdfRect,
  RawOutlineNode,
  TextbookMeta,
  TopicSection,
  TopicSubSection,
} from '../types/vade';
import {
  buildScannedFallbackTopics,
  buildTopicsFromHeadings,
  buildTopicsFromOutline,
  classifyBoilerplateTitle,
} from './topicEngine';
import {
  classifyBookArchetype,
  computeMedian,
  computePageLayoutTelemetry,
  getArchetypePolicy,
  preserveTopicStudyProgress,
  reoptimizeBookTopicsInMemory,
  sanitizeOutlineTitle,
  type ReoptimizeTier,
} from './bookArchetypeEngine';
import {
  extractFocusedPassagesFromPages,
  extractIsbnFromText,
  extractSubSectionsFromPages,
  parsePrintedTocEntries,
  type PositionedPageInput,
  type PositionedSpan,
} from './passageIntelligence';
import { readPdfRangeFromNativeSaf } from './nativeSafBridge';
import {
  formatPdfLinkLabel,
  normalizeNamedAction,
  parsePdfDestArray,
  sanitizeExternalLinkUrl,
  type PdfInternalLink,
} from './pdfInternalLinks';
import {
  cleanTextbookFileName,
  extractCopyrightYearFromText,
  isSuspiciousEmbeddedTitle,
} from './bookMetadata';
import {
  rawPdfPointToCanonical,
  rawPdfQuadToCanonical,
  rawPdfRectToCanonical,
  rawPdfTextItemToCanonicalBox,
} from './pdfCoordinateTransform';
import {
  buildCleanIndexedPageTextFromSpans,
  buildPageTextEntryId,
  computeUnindexedPages,
  CURRENT_INDEX_VERSION,
  detectReferenceOrIndexPage,
  matchesPageTextQuery,
  normalizeSearchQuery,
  resolveTrailingFailedPages,
  searchPersistedBookPages,
  sharedPageTextLruCache,
  type IndexableSpan,
  type IndexedPageTextEntry,
} from './searchIndexEngine';
import {
  getIndexedPageEntry,
  getIndexedPagesForBook,
  savePageTextEntries,
} from './vadeStorage';
import { withTimeout } from './jobResilience';
import {
  buildReflowBlocksFromPositionedPage,
  classifyAndMergeVisualRegions,
  extractTextForPositionedRects,
  normalizePdfTextLigatures,
  type ReflowBlock,
  type ReflowFigureInput,
  type ReflowPdfRect,
  type ReflowVectorPrimitive,
} from './pdfReflowEngine';
import { computeSafeCanvasDpr } from './pdfZoom';

if (typeof window !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
}

const STREAM_THRESHOLD_BYTES = 4 * 1024 * 1024; // Stream byte-ranges for PDFs > 4 MB (handles 400-500 MB safely)

/**
 * Custom PDF.js range transport backed directly by an IndexedDB/File Blob.
 * Allows opening 400-500 MB medical textbooks while loading only a few megabytes
 * into RAM (cross-reference table, outline tree, and active page).
 */
class BlobRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  private blob: Blob;
  private closed = false;

  constructor(blob: Blob) {
    super(blob.size, null);
    this.blob = blob;
  }

  override abort(): void {
    this.closed = true;
    super.abort();
  }

  override requestDataRange(begin: number, end: number): void {
    const safeBegin = Math.max(0, begin);
    const safeEnd = Math.min(this.blob.size, end);
    this.blob
      .slice(safeBegin, safeEnd)
      .arrayBuffer()
      .then((buf) => {
        if (!this.closed) {
          this.onDataRange(safeBegin, new Uint8Array(buf));
        }
      })
      .catch(() => {
        if (!this.closed) {
          this.abort();
        }
      });
  }
}

export interface OpenedPdfHandle {
  pdfDoc: PDFDocumentProxy;
  destroy: () => Promise<void>;
}

export async function openPdfDocumentFromBlob(blob: Blob): Promise<OpenedPdfHandle> {
  if (blob.size > STREAM_THRESHOLD_BYTES) {
    const transport = new BlobRangeTransport(blob);
    const chunkSize = blob.size >= 50 * 1024 * 1024 ? 512 * 1024 : 256 * 1024;
    const task = pdfjsLib.getDocument({
      range: transport,
      rangeChunkSize: chunkSize,
      disableAutoFetch: true,
      disableStream: true,
    });
    const pdfDoc = await task.promise;
    return { pdfDoc, destroy: () => task.destroy() };
  }

  const buffer = await blob.arrayBuffer();
  const task = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  const pdfDoc = await task.promise;
  return { pdfDoc, destroy: () => task.destroy() };
}

/**
 * Custom PDF.js range transport backed directly by an Android SAF content:// URI
 * via Capacitor's SafPdf native plugin. Opens 250–500 MB textbooks directly from
 * Android storage with bounded range-request chunking, in-flight deduplication,
 * and a small LRU chunk cache (4–8 MB max) so XRef/catalog chunks are never
 * redundantly Base64-decoded across the WebView bridge on page turns.
 */
const MAX_SAF_CACHED_CHUNKS = 16;

class SafRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  private uri: string;
  private closed = false;
  private chunkCache = new Map<string, Uint8Array>();
  private inFlight = new Map<string, Promise<Uint8Array>>();

  constructor(uri: string, fileSizeBytes: number) {
    super(fileSizeBytes, null);
    this.uri = uri;
  }

  override abort(): void {
    this.closed = true;
    this.chunkCache.clear();
    this.inFlight.clear();
    super.abort();
  }

  override requestDataRange(begin: number, end: number): void {
    const safeBegin = Math.max(0, begin);
    const length = Math.max(0, end - safeBegin);
    if (length === 0) {
      if (!this.closed) {
        this.onDataRange(safeBegin, new Uint8Array(0));
      }
      return;
    }

    const cacheKey = `${safeBegin}:${length}`;
    const cached = this.chunkCache.get(cacheKey);
    if (cached) {
      // Promote to MRU
      this.chunkCache.delete(cacheKey);
      this.chunkCache.set(cacheKey, cached);
      if (!this.closed) {
        // Pass a copy because PDF.js transfers the ArrayBuffer to its worker thread
        this.onDataRange(safeBegin, cached.slice());
      }
      return;
    }

    const readWithRetry = async (): Promise<Uint8Array> => {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (this.closed) throw new Error('Transport closed');
        try {
          return await withTimeout(
            readPdfRangeFromNativeSaf(this.uri, safeBegin, length),
            20_000,
            'Android SAF byte-range read timed out'
          );
        } catch (err) {
          lastErr = err;
          if (this.closed || attempt === 1) break;
          await new Promise((r) => setTimeout(r, 150));
        }
      }
      throw lastErr;
    };

    let pending = this.inFlight.get(cacheKey);
    if (!pending) {
      pending = readWithRetry().finally(() => {
        this.inFlight.delete(cacheKey);
      });
      this.inFlight.set(cacheKey, pending);
    }

    pending
      .then((chunk) => {
        if (this.closed) return;
        if (!this.chunkCache.has(cacheKey) && chunk.byteLength > 0 && chunk.byteLength <= 1024 * 1024) {
          this.chunkCache.set(cacheKey, chunk);
          while (this.chunkCache.size > MAX_SAF_CACHED_CHUNKS) {
            const oldestKey = this.chunkCache.keys().next().value;
            if (oldestKey === undefined) break;
            this.chunkCache.delete(oldestKey);
          }
        }
        // Pass a copy so PDF.js worker transfer never detaches our cached buffer
        this.onDataRange(safeBegin, chunk.slice());
      })
      .catch(() => {
        if (!this.closed) {
          this.abort();
        }
      });
  }
}

export async function openPdfDocumentFromSafUri(
  uri: string,
  fileSizeBytes: number,
  options?: { rangeChunkSize?: number }
): Promise<OpenedPdfHandle> {
  const transport = new SafRangeTransport(uri, fileSizeBytes);
  const defaultChunkSize = fileSizeBytes >= 50 * 1024 * 1024 ? 512 * 1024 : 256 * 1024;
  const chunkSize = Math.max(
    128 * 1024,
    Math.min(1024 * 1024, options?.rangeChunkSize ?? defaultChunkSize)
  );
  const task = pdfjsLib.getDocument({
    range: transport,
    rangeChunkSize: chunkSize,
    disableAutoFetch: true,
    disableStream: true,
  });
  const pdfDoc = await task.promise;
  return { pdfDoc, destroy: () => task.destroy() };
}

interface PdfJsOutlineItem {
  title: string;
  dest: string | unknown[] | null;
  items?: PdfJsOutlineItem[];
}

async function resolveOutlinePageNumber(
  pdfDoc: PDFDocumentProxy,
  dest: string | unknown[] | null
): Promise<number | null> {
  if (!dest) return null;
  try {
    const resolved = typeof dest === 'string' ? await pdfDoc.getDestination(dest) : dest;
    if (!Array.isArray(resolved) || resolved.length === 0) return null;
    const ref = resolved[0];
    if (typeof ref === 'number') {
      return ref + 1;
    }
    if (ref && typeof ref === 'object') {
      const idx = await pdfDoc.getPageIndex(ref as never);
      return idx + 1;
    }
    return null;
  } catch {
    return null;
  }
}

async function convertOutlineTree(
  pdfDoc: PDFDocumentProxy,
  items: PdfJsOutlineItem[]
): Promise<RawOutlineNode[]> {
  const out: RawOutlineNode[] = [];
  for (const item of items) {
    const pageNumber = await resolveOutlinePageNumber(pdfDoc, item.dest);
    const children = item.items && item.items.length > 0
      ? await convertOutlineTree(pdfDoc, item.items)
      : [];
    const effectivePage = pageNumber ?? children[0]?.pageNumber ?? null;
    if (effectivePage !== null) {
      out.push({
        title: item.title || '',
        pageNumber: effectivePage,
        children,
      });
    }
  }
  return out;
}

async function extractPageSample(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number
): Promise<{
  sample: PageTextSample;
  linesWithFontSize: { text: string; fontSize: number }[];
}> {
  const page = await pdfDoc.getPage(pageNumber);
  const content = await page.getTextContent();
  const lineMap = new Map<number, { texts: string[]; maxFont: number }>();

  for (const rawItem of content.items) {
    if (!('str' in rawItem)) continue;
    const str = rawItem.str.trim();
    if (!str) continue;
    const transform = rawItem.transform;
    const fontSize = Math.hypot(transform[0], transform[1]) || Math.abs(transform[3]) || 10;
    const yBucket = Math.round(transform[5] / 4) * 4;
    const existing = lineMap.get(yBucket);
    if (existing) {
      existing.texts.push(str);
      existing.maxFont = Math.max(existing.maxFont, fontSize);
    } else {
      lineMap.set(yBucket, { texts: [str], maxFont: fontSize });
    }
  }

  const orderedLines = Array.from(lineMap.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([, val]) => ({
      text: val.texts.join(' ').replace(/\s+/g, ' ').trim(),
      fontSize: val.maxFont,
    }))
    .filter((l) => l.text.length > 0);

  const fullText = orderedLines.map((l) => l.text).join('\n');
  const wordCount = fullText.split(/\s+/).filter(Boolean).length;
  page.cleanup();

  return {
    sample: { pageNumber, text: fullText, wordCount },
    linesWithFontSize: orderedLines,
  };
}

/**
 * Analyzes an imported PDF textbook (from 10 MB to 500 MB) cleanly without
 * freezing the UI or loading the entire file into RAM.
 * Priority:
 *  1. Real PDF Outline / Bookmark tree + targeted layout quarantine verification
 *  2. Typography font-size heading detector (for bookmark-less PDFs)
 *  3. Honest scanned-PDF fallback
 */
export async function analyzePdfStructure(
  bookId: string,
  source: Blob | { safUri: string; fileSizeBytes: number },
  onProgress?: (statusText: string) => void,
  fileNameHint = ''
): Promise<{
  totalPages: number;
  topics: TopicSection[];
  coreStartPage: number;
  coreEndPage: number;
  detectionMethod: DetectionMethod;
  metadataTitle?: string;
  embeddedMetadata: EmbeddedPdfMetadata;
  sampledIndexEntries: IndexedPageTextEntry[];
  structuralProfile: BookStructuralProfile;
}> {
  onProgress?.('Opening PDF structure...');
  const { pdfDoc, destroy } =
    source instanceof Blob
      ? await openPdfDocumentFromBlob(source)
      : await openPdfDocumentFromSafUri(source.safUri, source.fileSizeBytes);

  try {
    const totalPages = pdfDoc.numPages;
    let metadataTitle: string | undefined;
    let metadataAuthor: string | undefined;
    let metadataSubject: string | undefined;
    let metadataKeywords: string[] | undefined;

    try {
      const meta = await pdfDoc.getMetadata();
      const info = meta.info as Record<string, unknown> | undefined;
      if (info && typeof info.Title === 'string' && info.Title.trim().length > 0) {
        metadataTitle = info.Title.trim();
      }
      if (info && typeof info.Author === 'string' && info.Author.trim().length > 0) {
        metadataAuthor = info.Author.trim();
      }
      if (info && typeof info.Subject === 'string' && info.Subject.trim().length > 0) {
        metadataSubject = info.Subject.trim();
      }
      if (info && typeof info.Keywords === 'string' && info.Keywords.trim().length > 0) {
        const kw = info.Keywords.split(/[;,]/).map((s) => s.trim()).filter(Boolean);
        if (kw.length > 0) metadataKeywords = kw;
      }
    } catch {
      // Optional PDF metadata
    }

    const extractFrontHints = (samples: Map<number, PageTextSample>) => {
      let detectedIsbn: string | undefined;
      let detectedYear: number | undefined;
      for (let p = 1; p <= Math.min(totalPages, 8); p++) {
        const s = samples.get(p);
        if (!s?.text) continue;
        if (!detectedIsbn) detectedIsbn = extractIsbnFromText(s.text);
        if (!detectedYear) detectedYear = extractCopyrightYearFromText(s.text);
        if (detectedIsbn && detectedYear) break;
      }
      return { detectedIsbn, detectedYear };
    };

    const buildEmbeddedSummary = (samples: Map<number, PageTextSample>): EmbeddedPdfMetadata => {
      const { detectedIsbn, detectedYear } = extractFrontHints(samples);
      return {
        title: metadataTitle,
        author: metadataAuthor,
        subject: metadataSubject,
        keywords: metadataKeywords,
        detectedIsbn,
        detectedYear,
        titleLooksSuspicious: isSuspiciousEmbeddedTitle(metadataTitle, fileNameHint),
        cleanedFileName: cleanTextbookFileName(fileNameHint || metadataTitle || 'Untitled Textbook'),
      };
    };

    const buildSampledIndexEntries = (
      samples: Map<number, PageTextSample>
    ): IndexedPageTextEntry[] => {
      const now = Date.now();
      const entries: IndexedPageTextEntry[] = [];
      for (const s of samples.values()) {
        const cleanText = normalizePdfTextLigatures(s.text ?? '').trim();
        if (cleanText.length < 16) continue;
        sharedPageTextLruCache.set(bookId, s.pageNumber, cleanText);
        const isReferencePage = detectReferenceOrIndexPage(cleanText);
        entries.push({
          id: buildPageTextEntryId(bookId, s.pageNumber),
          bookId,
          pageNumber: s.pageNumber,
          text: cleanText,
          updatedAt: now,
          indexVersion: CURRENT_INDEX_VERSION,
          ...(isReferencePage ? { isReferencePage: true } : {}),
        });
      }
      entries.sort((a, b) => a.pageNumber - b.pageNumber);
      return entries;
    };

    onProgress?.('Inspecting embedded Table of Contents...');
    const rawOutline = (await pdfDoc.getOutline()) as PdfJsOutlineItem[] | null;

    if (rawOutline && rawOutline.length > 0) {
      const outlineNodes = await convertOutlineTree(pdfDoc, rawOutline);
      if (outlineNodes.length >= 2) {
        // Sample front boundary & back boundary pages to catch mislabeled boilerplate + ISBN/year
        const pageSamples = new Map<number, PageTextSample>();
        const pagesToCheck = new Set<number>();
        const frontLimit = Math.min(totalPages, Math.max(6, Math.ceil(totalPages * 0.08)));
        const backStart = Math.max(1, totalPages - Math.max(3, Math.ceil(totalPages * 0.06)));

        for (let p = 1; p <= frontLimit && pagesToCheck.size < 10; p++) pagesToCheck.add(p);
        for (let p = backStart; p <= totalPages && pagesToCheck.size < 18; p++) pagesToCheck.add(p);

        onProgress?.('Verifying front & back matter boundaries...');
        for (const p of pagesToCheck) {
          const { sample } = await extractPageSample(pdfDoc, p);
          pageSamples.set(p, sample);
        }

        const initialResult = buildTopicsFromOutline(bookId, outlineNodes, totalPages, pageSamples);
        if (initialResult.topics.length > 0) {
          // Sample 4 opening core pages + 2 mid-book pages so archetype layout telemetry & search work immediately
          const coreSampleEnd = Math.min(totalPages, initialResult.coreEndPage, initialResult.coreStartPage + 3);
          const extraPages = new Set<number>();
          for (let p = initialResult.coreStartPage; p <= coreSampleEnd; p++) extraPages.add(p);
          const coreSpan = Math.max(1, initialResult.coreEndPage - initialResult.coreStartPage);
          extraPages.add(Math.min(totalPages, Math.round(initialResult.coreStartPage + coreSpan * 0.35)));
          extraPages.add(Math.min(totalPages, Math.round(initialResult.coreStartPage + coreSpan * 0.65)));

          for (const p of extraPages) {
            if (!pageSamples.has(p)) {
              try {
                const { sample } = await extractPageSample(pdfDoc, p);
                pageSamples.set(p, sample);
              } catch {
                // Skip non-critical opening sample cleanly
              }
            }
          }

          const embeddedMetadata = buildEmbeddedSummary(pageSamples);
          const sampledIndexEntries = buildSampledIndexEntries(pageSamples);
          const coreTelemetry = computePageLayoutTelemetry(
            sampledIndexEntries
              .filter((e) => e.pageNumber >= initialResult.coreStartPage && e.pageNumber <= initialResult.coreEndPage)
              .map((e) => ({ text: e.text, isReferencePage: e.isReferencePage }))
          );
          const structuralProfile = classifyBookArchetype({
            title: embeddedMetadata.cleanedFileName || metadataTitle || fileNameHint || 'Untitled Textbook',
            fileName: fileNameHint,
            totalPages,
            topics: initialResult.topics,
            telemetry: coreTelemetry.sampleCount > 0 ? coreTelemetry : undefined,
          });

          // Rebuild outline topics using the detected archetype's word-budget & atomic-unit policy
          const result = buildTopicsFromOutline(bookId, outlineNodes, totalPages, pageSamples, {
            archetype: structuralProfile.archetype,
            medianWordsPerPage: structuralProfile.medianWordsPerPage,
          });
          const activeSpans = result.topics.filter((t) => !t.excluded).map((t) => Math.max(1, t.pageCount));
          const finalProfile: BookStructuralProfile = {
            ...structuralProfile,
            ...(activeSpans.length > 0 ? { medianTopicPages: Math.round(computeMedian(activeSpans)) } : {}),
          };

          return {
            totalPages,
            ...result,
            metadataTitle,
            embeddedMetadata,
            sampledIndexEntries,
            structuralProfile: finalProfile,
          };
        }
      }
    }

    // Fallback: Bookmark-less PDF -> bounded typography scan (capped to stay fast on huge PDFs)
    onProgress?.('No bookmarks found — scanning typography for headings...');
    const maxScanPages = Math.min(totalPages, 140);
    const step = totalPages > maxScanPages ? Math.ceil(totalPages / maxScanPages) : 1;
    const pageSamples = new Map<number, PageTextSample>();
    const allFontSizes: number[] = [];
    const scannedPages: { pageNumber: number; lines: { text: string; fontSize: number }[] }[] = [];

    // Always sample pages 1..6 for ISBN & copyright year even when step > 1 on huge books
    for (let p = 1; p <= Math.min(totalPages, 6); p++) {
      const { sample, linesWithFontSize } = await extractPageSample(pdfDoc, p);
      pageSamples.set(p, sample);
      scannedPages.push({ pageNumber: p, lines: linesWithFontSize });
      for (const l of linesWithFontSize) {
        if (l.text.length >= 24) allFontSizes.push(l.fontSize);
      }
    }

    for (let p = 1; p <= totalPages; p += step) {
      if (pageSamples.has(p)) continue;
      if (p % 15 === 1) {
        onProgress?.(`Scanning headings (${Math.min(100, Math.round((p / totalPages) * 100))}%)...`);
      }
      const { sample, linesWithFontSize } = await extractPageSample(pdfDoc, p);
      pageSamples.set(p, sample);
      scannedPages.push({ pageNumber: p, lines: linesWithFontSize });
      for (const l of linesWithFontSize) {
        if (l.text.length >= 24) {
          allFontSizes.push(l.fontSize);
        }
      }
    }

    const embeddedMetadata = buildEmbeddedSummary(pageSamples);
    const sampledIndexEntries = buildSampledIndexEntries(pageSamples);

    const telemetry = computePageLayoutTelemetry(
      sampledIndexEntries.map((e) => ({ text: e.text, isReferencePage: e.isReferencePage }))
    );

    if (allFontSizes.length < 10) {
      const scanned = buildScannedFallbackTopics(bookId, totalPages, pageSamples);
      const structuralProfile = classifyBookArchetype({
        title: embeddedMetadata.cleanedFileName || metadataTitle || fileNameHint || 'Untitled Textbook',
        fileName: fileNameHint,
        totalPages,
        topics: scanned.topics,
        telemetry: telemetry.sampleCount > 0 ? telemetry : undefined,
      });
      return {
        totalPages,
        ...scanned,
        metadataTitle,
        embeddedMetadata,
        sampledIndexEntries,
        structuralProfile,
      };
    }

    allFontSizes.sort((a, b) => a - b);
    const medianBodyFont = allFontSizes[Math.floor(allFontSizes.length * 0.5)] || 10;
    const candidates: HeadingCandidate[] = [];

    for (const sp of scannedPages) {
      for (const line of sp.lines.slice(0, 6)) {
        const ratio = line.fontSize / medianBodyFont;
        const looksLikeChapter = /^(chapter|section|unit)\s+\d+/i.test(line.text);
        if ((ratio >= 1.32 || looksLikeChapter) && line.text.length >= 4 && line.text.length <= 120) {
          candidates.push({
            title: line.text,
            pageNumber: sp.pageNumber,
            fontSizeRatio: ratio,
          });
          break;
        }
      }
    }

    const result = buildTopicsFromHeadings(bookId, candidates, totalPages, pageSamples);
    const structuralProfile = classifyBookArchetype({
      title: embeddedMetadata.cleanedFileName || metadataTitle || fileNameHint || 'Untitled Textbook',
      fileName: fileNameHint,
      totalPages,
      topics: result.topics,
      telemetry: telemetry.sampleCount > 0 ? telemetry : undefined,
    });
    return {
      totalPages,
      ...result,
      metadataTitle,
      embeddedMetadata,
      sampledIndexEntries,
      structuralProfile,
    };
  } finally {
    await destroy();
  }
}

/**
 * Tier-2 PDF-Backed Outline Re-Optimizer.
 * When the local PDF (IndexedDB Blob or Android SAF URI) is accessible, re-reads the raw
 * PDF outline tree and re-chunks topics cleanly under the target archetype's word-budget
 * and atomic-entry policy, while preserving 100% of existing reading progress, confidence,
 * rotation tags, and manual user exclusions.
 * Falls back transparently to Tier-1 in-memory re-optimization if the PDF has no outline.
 */
export async function reoptimizeBookTopicsFromPdfOutline(
  book: TextbookMeta,
  source: Blob | { safUri: string; fileSizeBytes: number },
  targetArchetype: BookArchetype,
  options?: { source?: 'auto' | 'manual'; nowMs?: number }
): Promise<{
  book: TextbookMeta;
  tier: ReoptimizeTier;
  activeTopicsCount: number;
  quarantinedCount: number;
  mergedCount: number;
}> {
  let handle: OpenedPdfHandle | null = null;
  try {
    handle =
      source instanceof Blob
        ? await openPdfDocumentFromBlob(source)
        : await openPdfDocumentFromSafUri(source.safUri, source.fileSizeBytes);

    const totalPages = handle.pdfDoc.numPages || book.totalPages;
    const rawOutline = (await handle.pdfDoc.getOutline()) as PdfJsOutlineItem[] | null;
    const outlineNodes =
      rawOutline && rawOutline.length > 0
        ? await convertOutlineTree(handle.pdfDoc, rawOutline)
        : [];

    // Load cached Clean v2 page text from IndexedDB so 1-page section splash dividers
    // and mid-book per-chapter reference pages are detected cleanly without extra PDF rendering.
    const pageSamplesMap = new Map<number, PageTextSample>();
    try {
      const indexedEntries = await getIndexedPagesForBook(book.id);
      for (const entry of indexedEntries) {
        const text = entry.text || '';
        pageSamplesMap.set(entry.pageNumber, {
          pageNumber: entry.pageNumber,
          text,
          wordCount: text.split(/\s+/).filter(Boolean).length,
        });
      }
    } catch {
      // Optional enrichment — proceed with outline alone if IndexedDB is unavailable
    }

    const policy = getArchetypePolicy(targetArchetype);
    const nowMs = options?.nowMs ?? Date.now();
    const profileSource = options?.source ?? book.structuralProfile?.source ?? 'manual';

    if (outlineNodes.length >= 2) {
      const rebuilt = buildTopicsFromOutline(book.id, outlineNodes, totalPages, pageSamplesMap, {
        archetype: targetArchetype,
        medianWordsPerPage: book.structuralProfile?.medianWordsPerPage,
      });

      const preservedTopics = preserveTopicStudyProgress(book.topics, rebuilt.topics);
      const active = preservedTopics.filter((t) => !t.excluded);
      const coreStartPage = active.length > 0 ? Math.min(...active.map((t) => t.startPage)) : 1;
      const coreEndPage =
        active.length > 0 ? Math.max(...active.map((t) => t.endPage)) : totalPages;
      const medianTopicPages =
        active.length > 0 ? Math.round(computeMedian(active.map((t) => t.pageCount))) : undefined;

      const nextProfile: BookStructuralProfile = {
        archetype: targetArchetype,
        source: profileSource,
        confidence:
          profileSource === 'manual' ? 'high' : book.structuralProfile?.confidence ?? 'medium',
        signals:
          profileSource === 'manual'
            ? [`Re-built from PDF outline as ${policy.label}`]
            : book.structuralProfile?.signals ?? [policy.description],
        medianWordsPerPage: book.structuralProfile?.medianWordsPerPage,
        medianTopicPages,
        detectedAt: nowMs,
      };

      return {
        book: {
          ...book,
          coreStartPage,
          coreEndPage,
          topics: preservedTopics,
          structuralProfile: nextProfile,
        },
        tier: 'pdf_outline',
        activeTopicsCount: active.length,
        quarantinedCount: preservedTopics.length - active.length,
        mergedCount: Math.max(0, book.topics.length - preservedTopics.length),
      };
    }

    // No embedded PDF outline: for deep_scan / bookmark-less PDFs, run the upgraded
    // wrapped-line + validated-offset printed-TOC pass while the PDF is accessible.
    if (handle) {
      await handle.destroy().catch(() => {});
      handle = null;
    }

    if (book.detectionMethod === 'deep_scan' || book.detectionMethod === 'typography') {
      const deepScan = await deepScanPdfStructure(book.id, source, totalPages);
      if (deepScan.usedPrintedToc && deepScan.sections.length >= 3) {
        const freshTopics: TopicSection[] = deepScan.sections.map((sec, idx) => {
          const cleanTitle = sanitizeOutlineTitle(sec.title) || sec.title;
          const cleanChapter = sec.chapterTitle
            ? sanitizeOutlineTitle(sec.chapterTitle)
            : undefined;
          const reason = classifyBoilerplateTitle(cleanTitle, targetArchetype);
          const excluded = Boolean(sec.excluded || reason);
          const startPage = Math.max(1, Math.min(totalPages, sec.startPage));
          const endPage = Math.max(startPage, Math.min(totalPages, sec.endPage));
          return {
            id: `${book.id}_toc_${idx + 1}`,
            bookId: book.id,
            title: cleanTitle,
            ...(cleanChapter ? { chapterTitle: cleanChapter, contextBreadcrumb: [cleanChapter] } : {}),
            startPage,
            endPage,
            pageCount: Math.max(1, endPage - startPage + 1),
            depth: 0,
            excluded,
            ...(reason ? { quarantineReason: reason } : {}),
            status: 'unread',
            readCount: 0,
          };
        });

        const preservedTopics = preserveTopicStudyProgress(book.topics, freshTopics);
        const active = preservedTopics.filter((t) => !t.excluded);
        const coreStartPage = active.length > 0 ? Math.min(...active.map((t) => t.startPage)) : 1;
        const coreEndPage =
          active.length > 0 ? Math.max(...active.map((t) => t.endPage)) : totalPages;
        const medianTopicPages =
          active.length > 0 ? Math.round(computeMedian(active.map((t) => t.pageCount))) : undefined;

        const nextProfile: BookStructuralProfile = {
          archetype: targetArchetype,
          source: profileSource,
          confidence:
            profileSource === 'manual' ? 'high' : book.structuralProfile?.confidence ?? 'medium',
          signals:
            profileSource === 'manual'
              ? [`Re-built from printed TOC as ${policy.label}`]
              : book.structuralProfile?.signals ?? [policy.description],
          medianWordsPerPage: book.structuralProfile?.medianWordsPerPage,
          medianTopicPages,
          detectedAt: nowMs,
        };

        return {
          book: {
            ...book,
            detectionMethod: 'deep_scan',
            coreStartPage,
            coreEndPage,
            topics: preservedTopics,
            structuralProfile: nextProfile,
          },
          tier: 'printed_toc',
          activeTopicsCount: active.length,
          quarantinedCount: preservedTopics.length - active.length,
          mergedCount: Math.max(0, book.topics.length - preservedTopics.length),
        };
      }
    }

    const fallback = reoptimizeBookTopicsInMemory(book, targetArchetype, options);
    return {
      book: fallback.book,
      tier: 'in_memory',
      activeTopicsCount: fallback.activeTopicsCount,
      quarantinedCount: fallback.quarantinedCount,
      mergedCount: fallback.mergedCount,
    };
  } catch {
    const fallback = reoptimizeBookTopicsInMemory(book, targetArchetype, options);
    return {
      book: fallback.book,
      tier: 'in_memory',
      activeTopicsCount: fallback.activeTopicsCount,
      quarantinedCount: fallback.quarantinedCount,
      mergedCount: fallback.mergedCount,
    };
  } finally {
    if (handle) {
      await handle.destroy().catch(() => {});
    }
  }
}

/**
 * Locates the vertical fraction (0..1 from top) of a section title on its
 * starting PDF page so mid-page clinical topics auto-scroll straight to the heading.
 */
export async function findHeadingYFraction(
  page: PDFPageProxy,
  topicTitle: string
): Promise<number | null> {
  try {
    const cleanTarget = topicTitle
      .replace(/^\d+(\.\d+)*\.?\s*/, '')
      .replace(/\s*\(Part\s+\d+\)\s*$/i, '')
      .toLowerCase()
      .trim();
    if (cleanTarget.length < 3) return null;

    const words = cleanTarget.split(/\s+/).filter((w) => w.length >= 3).slice(0, 5);
    if (words.length === 0) return null;

    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();

    let bestScore = 0;
    let bestTopFrac: number | null = null;

    for (const item of content.items) {
      if (!('str' in item)) continue;
      const trimmed = item.str.trim();
      if (trimmed.length < 3) continue;
      const lower = trimmed.toLowerCase();

      let score = 0;
      if (lower === cleanTarget) {
        score = 100;
      } else if (lower.startsWith(cleanTarget) || cleanTarget.startsWith(lower)) {
        score = 80;
      } else {
        const matchedWords = words.filter((w) => lower.includes(w)).length;
        if (matchedWords === 0) continue;
        score = (matchedWords / words.length) * 60;
      }

      // Strongly prefer short heading-like lines over long body prose sentences
      if (trimmed.length <= cleanTarget.length + 24) {
        score += 15;
      } else if (trimmed.length > 90) {
        score -= 25;
      }

      const fontHeight = Math.hypot(item.transform[2], item.transform[3]) || Math.abs(item.transform[0]) || 12;
      // Bonus for slightly larger heading typography
      score += Math.min(18, fontHeight * 0.8);

      const canonicalBox = rawPdfTextItemToCanonicalBox(viewport, {
        str: item.str,
        transform: item.transform,
        width: 'width' in item ? item.width : undefined,
        height: 'height' in item ? item.height : undefined,
      });
      // Top edge of the heading glyph box + a subtle leading cushion above it
      const topOfHeadingY = canonicalBox.y2 + fontHeight * 0.25;
      const fracFromTop = 1 - topOfHeadingY / viewport.height;

      if (fracFromTop >= 0.02 && fracFromTop <= 0.92 && score > bestScore) {
        bestScore = score;
        bestTopFrac = Math.max(0.01, fracFromTop);
      }
    }

    return bestScore >= 40 ? bestTopFrac : null;
  } catch {
    return null;
  }
}

function mapRgbToHighlightColor(c?: number[] | Uint8ClampedArray): HighlightColor {
  if (!c || c.length < 3) return 'amber';
  const r = c[0] > 1 ? c[0] / 255 : c[0];
  const g = c[1] > 1 ? c[1] / 255 : c[1];
  const b = c[2] > 1 ? c[2] / 255 : c[2];

  const palette: { key: HighlightColor; rgb: [number, number, number] }[] = [
    { key: 'amber', rgb: [0.97, 0.85, 0.30] },
    { key: 'sage', rgb: [0.49, 0.88, 0.71] },
    { key: 'slate', rgb: [0.49, 0.77, 0.97] },
    { key: 'rose', rgb: [0.99, 0.64, 0.69] },
    { key: 'violet', rgb: [0.77, 0.71, 0.99] },
    { key: 'peach', rgb: [0.99, 0.73, 0.45] },
  ];

  let best: HighlightColor = 'amber';
  let bestDist = Infinity;
  for (const entry of palette) {
    const dr = r - entry.rgb[0];
    const dg = g - entry.rgb[1];
    const db = b - entry.rgb[2];
    const dist = dr * dr + dg * dg + db * db;
    if (dist < bestDist) {
      bestDist = dist;
      best = entry.key;
    }
  }
  return best;
}

/**
 * Extracts pre-existing standard PDF /Highlight, /Underline, /Ink, and /Text annotations already
 * embedded inside the user's PDF file (e.g., created in Xodo, Preview, or Adobe)
 * so they appear visibly inside Vade without duplicating them.
 */
export async function readEmbeddedPdfAnnotations(
  page: PDFPageProxy,
  bookId: string,
  pageNumber: number
): Promise<PdfAnnotation[]> {
  try {
    const baseViewport = page.getViewport({ scale: 1 });
    const rawAnnots = await page.getAnnotations();
    const out: PdfAnnotation[] = [];

    for (let i = 0; i < rawAnnots.length; i++) {
      const a = rawAnnots[i] as {
        subtype?: string;
        rect?: number[];
        quadPoints?: Float32Array | number[];
        inkLists?: (Float32Array | number[])[];
        borderStyle?: { width?: number };
        color?: Uint8ClampedArray | number[];
        contentsObj?: { str?: string };
        contents?: string;
        id?: string;
      };

      if (
        a.subtype !== 'Highlight' &&
        a.subtype !== 'Underline' &&
        a.subtype !== 'Ink' &&
        a.subtype !== 'Text'
      ) {
        continue;
      }

      const rects: PdfRect[] = [];
      if (a.quadPoints && a.quadPoints.length >= 8) {
        for (let q = 0; q + 7 < a.quadPoints.length; q += 8) {
          rects.push(rawPdfQuadToCanonical(baseViewport, a.quadPoints, q));
        }
      } else if (a.rect && a.rect.length === 4) {
        rects.push(rawPdfRectToCanonical(baseViewport, a.rect));
      }

      let strokes: { x: number; y: number }[][] | undefined;
      if (a.subtype === 'Ink' && Array.isArray(a.inkLists) && a.inkLists.length > 0) {
        strokes = a.inkLists
          .map((list) => {
            const pts: { x: number; y: number }[] = [];
            for (let k = 0; k + 1 < list.length; k += 2) {
              pts.push(
                rawPdfPointToCanonical(baseViewport, Number(list[k]), Number(list[k + 1]))
              );
            }
            return pts;
          })
          .filter((s) => s.length >= 2);
        if (strokes.length === 0) continue;
      }

      if (rects.length === 0 && (!strokes || strokes.length === 0)) continue;

      const noteText = a.contentsObj?.str || a.contents || undefined;
      const kind: PdfAnnotation['kind'] =
        a.subtype === 'Text'
          ? 'note'
          : a.subtype === 'Underline'
          ? 'underline'
          : a.subtype === 'Ink'
          ? 'ink'
          : 'highlight';

      out.push({
        id: `pdf_${bookId}_p${pageNumber}_${a.id ?? i}`,
        bookId,
        pageNumber,
        kind,
        color: mapRgbToHighlightColor(a.color),
        rects,
        strokes,
        strokeWidth: a.borderStyle?.width ?? (kind === 'ink' ? 2.0 : undefined),
        noteText,
        createdAt: 0,
        syncedToPdf: true,
        source: 'imported_pdf',
      });
    }

    return out;
  } catch {
    return [];
  }
}

/**
 * Extracts clickable PDF /Link annotations (internal destinations, named actions, and
 * safe external URLs) from a page. Uses per-call memoization for destination strings
 * and page references so dense Table of Contents pages in 1,000+ page medical textbooks
 * resolve without redundant worker round-trips.
 */
export async function readPageInternalLinks(
  pdfDoc: PDFDocumentProxy,
  page: PDFPageProxy,
  pageNumber: number
): Promise<PdfInternalLink[]> {
  try {
    const baseViewport = page.getViewport({ scale: 1 });
    const rawAnnots = await page.getAnnotations({ intent: 'display' });
    if (!Array.isArray(rawAnnots) || rawAnnots.length === 0) return [];

    const destStringCache = new Map<string, unknown>();
    const pageRefCache = new Map<string, number | null>();
    const totalPages = pdfDoc.numPages;

    const resolvePageIndex = async (ref: unknown): Promise<number | null> => {
      if (!ref || typeof ref !== 'object') return null;
      const r = ref as { num?: number; gen?: number };
      const cacheKey =
        typeof r.num === 'number' && typeof r.gen === 'number'
          ? `${r.num}_${r.gen}`
          : null;
      if (cacheKey && pageRefCache.has(cacheKey)) {
        return pageRefCache.get(cacheKey) ?? null;
      }
      try {
        const idx = await pdfDoc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
        if (cacheKey) pageRefCache.set(cacheKey, idx);
        return idx;
      } catch {
        if (cacheKey) pageRefCache.set(cacheKey, null);
        return null;
      }
    };

    const links: PdfInternalLink[] = [];

    for (let i = 0; i < rawAnnots.length; i++) {
      const a = rawAnnots[i] as {
        id?: string;
        subtype?: string;
        rect?: number[];
        dest?: string | unknown[];
        action?: string;
        url?: string;
        unsafeUrl?: string;
      };

      if (a.subtype !== 'Link') continue;
      if (!Array.isArray(a.rect) || a.rect.length !== 4) continue;
      const rawLinkRect: [number, number, number, number] = [
        Number(a.rect[0]),
        Number(a.rect[1]),
        Number(a.rect[2]),
        Number(a.rect[3]),
      ];
      if (!rawLinkRect.every((n) => Number.isFinite(n))) continue;
      const canonicalLinkRect = rawPdfRectToCanonical(baseViewport, rawLinkRect);
      const rect: [number, number, number, number] = [
        canonicalLinkRect.x1,
        canonicalLinkRect.y1,
        canonicalLinkRect.x2,
        canonicalLinkRect.y2,
      ];
      if (Math.abs(rect[2] - rect[0]) < 1 || Math.abs(rect[3] - rect[1]) < 1) continue;

      const linkId = `link_p${pageNumber}_${a.id ?? i}`;

      // 1. Internal PDF destination (named destination string OR explicit array)
      if (a.dest !== undefined && a.dest !== null) {
        let destArray: unknown = a.dest;
        if (typeof a.dest === 'string') {
          if (destStringCache.has(a.dest)) {
            destArray = destStringCache.get(a.dest);
          } else {
            try {
              destArray = await pdfDoc.getDestination(a.dest);
            } catch {
              destArray = null;
            }
            destStringCache.set(a.dest, destArray);
          }
        }

        const parsed = await parsePdfDestArray(destArray, resolvePageIndex, {
          totalPages,
        });
        if (parsed) {
          links.push({
            id: linkId,
            kind: 'internal',
            rect,
            targetPage: parsed.pageNumber,
            destTopPdfY: parsed.destTopPdfY,
            targetYFraction: parsed.targetYFraction,
            label: formatPdfLinkLabel({
              kind: 'internal',
              targetPage: parsed.pageNumber,
            }),
          });
          continue;
        }
      }

      // 2. Standard PDF Named Action (FirstPage, PrevPage, NextPage, LastPage, GoBack)
      const namedAction = normalizeNamedAction(a.action);
      if (namedAction) {
        links.push({
          id: linkId,
          kind: 'named_action',
          rect,
          namedAction,
          label: formatPdfLinkLabel({
            kind: 'named_action',
            namedAction,
          }),
        });
        continue;
      }

      // 3. Sanitized external URI (https:, http:, mailto: only)
      const safeUrl = sanitizeExternalLinkUrl(a.url ?? a.unsafeUrl);
      if (safeUrl) {
        links.push({
          id: linkId,
          kind: 'external',
          rect,
          url: safeUrl,
          label: formatPdfLinkLabel({
            kind: 'external',
            url: safeUrl,
          }),
        });
      }
    }

    return links;
  } catch {
    return [];
  }
}

/**
 * Extracts clean, ligature-normalized, de-hyphenated, column-ordered text for a single PDF page
 * alongside a reference/subject-index flag for Indexing v2.
 */
async function extractCleanPageTextForIndex(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number
): Promise<{ text: string; isReferencePage: boolean }> {
  const page = await pdfDoc.getPage(pageNumber);
  try {
    const viewport = page.getViewport({ scale: 1 });
    const originX =
      Array.isArray(viewport.viewBox) && Number.isFinite(viewport.viewBox[0])
        ? viewport.viewBox[0]
        : 0;
    const originY =
      Array.isArray(viewport.viewBox) && Number.isFinite(viewport.viewBox[1])
        ? viewport.viewBox[1]
        : 0;
    const content = await page.getTextContent();
    const spans: IndexableSpan[] = [];
    for (const rawItem of content.items) {
      if (!('str' in rawItem) || !rawItem.str) continue;
      const tr = rawItem.transform;
      const fontSize = Math.hypot(tr[0], tr[1]) || Math.abs(tr[3]) || 10;
      const width =
        typeof rawItem.width === 'number' && Number.isFinite(rawItem.width) ? rawItem.width : 0;
      spans.push({
        str: rawItem.str,
        x: tr[4] - originX,
        y: tr[5] - originY,
        width,
        height: fontSize,
      });
    }
    const text = buildCleanIndexedPageTextFromSpans(spans, viewport.width);
    const isReferencePage = detectReferenceOrIndexPage(text);
    return { text, isReferencePage };
  } finally {
    page.cleanup();
  }
}

/**
 * Passively persists a single already-viewed PDF page into IndexedDB as a clean v2 index entry
 * without blocking rendering or duplicating existing v2 entries.
 */
export async function persistPassivePageIndex(
  bookId: string,
  pdfDoc: PDFDocumentProxy,
  pageNumber: number
): Promise<boolean> {
  try {
    const hit = await getIndexedPageEntry(bookId, pageNumber);
    if (hit && (hit.indexVersion ?? 1) >= CURRENT_INDEX_VERSION) {
      return false;
    }
    const { text, isReferencePage } = await extractCleanPageTextForIndex(pdfDoc, pageNumber);
    sharedPageTextLruCache.set(bookId, pageNumber, text);
    await savePageTextEntries([
      {
        id: buildPageTextEntryId(bookId, pageNumber),
        bookId,
        pageNumber,
        text,
        updatedAt: Date.now(),
        indexVersion: CURRENT_INDEX_VERSION,
        ...(isReferencePage ? { isReferencePage: true } : {}),
      },
    ]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Extracts clean v2 text for a targeted list of candidate chapter pages (using streaming
 * byte-range access), persists any unindexed pages into IndexedDB, and returns them for
 * immediate BM25 / Concept Dossier indexing.
 */
export async function extractTargetedBookPagesOffline(
  bookId: string,
  source: Blob | { safUri: string; fileSizeBytes: number },
  pageNumbers: number[],
  signal?: AbortSignal,
  onPageExtracted?: (pageNumber: number) => void
): Promise<IndexedPageTextEntry[]> {
  const uniquePages = Array.from(
    new Set(pageNumbers.filter((p) => Number.isFinite(p) && p >= 1).map((p) => Math.floor(p)))
  ).sort((a, b) => a - b);
  if (uniquePages.length === 0 || signal?.aborted) return [];

  const pagesToExtract: number[] = [];
  for (const p of uniquePages) {
    if (signal?.aborted) break;
    try {
      const existing = await getIndexedPageEntry(bookId, p);
      if (existing && (existing.indexVersion ?? 1) >= CURRENT_INDEX_VERSION) {
        onPageExtracted?.(p);
        continue;
      }
    } catch {
      // Proceed with extraction
    }
    pagesToExtract.push(p);
  }

  if (pagesToExtract.length === 0 || signal?.aborted) return [];

  let handle: OpenedPdfHandle | null = null;
  const extracted: IndexedPageTextEntry[] = [];
  try {
    handle = await withTimeout(
      source instanceof Blob
        ? openPdfDocumentFromBlob(source)
        : openPdfDocumentFromSafUri(source.safUri, source.fileSizeBytes, {
            rangeChunkSize: 512 * 1024,
          }),
      18_000,
      'Timed out opening PDF for targeted chapter scan'
    );
    const totalPages = handle.pdfDoc.numPages;

    for (const p of pagesToExtract) {
      if (signal?.aborted) break;
      if (p < 1 || p > totalPages) continue;
      try {
        const { text, isReferencePage } = await withTimeout(
          extractCleanPageTextForIndex(handle.pdfDoc, p),
          12_000,
          `Page ${p} targeted scan timed out`
        );
        sharedPageTextLruCache.set(bookId, p, text);
        extracted.push({
          id: buildPageTextEntryId(bookId, p),
          bookId,
          pageNumber: p,
          text,
          updatedAt: Date.now(),
          indexVersion: CURRENT_INDEX_VERSION,
          ...(isReferencePage ? { isReferencePage: true } : {}),
        });
      } catch {
        // Skip unreadable page without failing the live scan
      }
      onPageExtracted?.(p);
    }

    if (extracted.length > 0) {
      await savePageTextEntries(extracted).catch(() => {});
    }
    return extracted;
  } catch {
    return extracted;
  } finally {
    if (handle) {
      await handle.destroy().catch(() => {});
    }
  }
}

export interface IndexingDetailedProgress {
  indexedCount: number;
  totalPages: number;
  skippedCount: number;
  pagesPerSec: number;
  etaSeconds: number | null;
}

/**
 * Incrementally extracts and persists clean v2 page text for EVERY page of a textbook into IndexedDB
 * (no 180-page cap) with bounded concurrency, ligature/de-hyphenation/2-column normalization,
 * pause/resume safety, and v1 -> v2 index upgrade support.
 */
export async function indexBookFullTextOffline(
  bookId: string,
  source: Blob | { safUri: string; fileSizeBytes: number },
  options?: {
    signal?: AbortSignal;
    batchSize?: number;
    concurrency?: number;
    pageTimeoutMs?: number;
    forceReindex?: boolean;
    upgradeLegacyOnly?: boolean;
    onProgress?: (indexedCount: number, totalPages: number) => void;
    onDetailedProgress?: (progress: IndexingDetailedProgress) => void;
  }
): Promise<{
  indexedCount: number;
  totalPages: number;
  skippedPages: number[];
  skippedPageReasons?: Record<number, string>;
  aborted: boolean;
  fatalError?: string;
}> {
  const signal = options?.signal;
  const isSafSource = !(source instanceof Blob);
  const batchSize = Math.max(6, options?.batchSize ?? 18);
  // Android SAF bridge executes plugin calls sequentially; concurrency=1 avoids bridge queue timeouts
  const defaultConcurrency = isSafSource ? 1 : 2;
  const concurrency = Math.max(1, Math.min(4, options?.concurrency ?? defaultConcurrency));
  const pageTimeoutMs = Math.max(5_000, options?.pageTimeoutMs ?? 20_000);
  const forceReindex = Boolean(options?.forceReindex);
  const upgradeLegacyOnly = Boolean(options?.upgradeLegacyOnly);
  // Recycle the PDF.js worker document every ~350 pages so XRef/stream/font caches stay flat on 4,000+ page textbooks
  const recycleHandleEveryPages = 350;

  let existingEntries: IndexedPageTextEntry[] = [];
  try {
    existingEntries = await getIndexedPagesForBook(bookId);
  } catch {
    existingEntries = [];
  }

  // Pages already satisfying the requested quality threshold do not need re-extraction
  const satisfiedSet = new Set<number>();
  if (!forceReindex) {
    for (const entry of existingEntries) {
      if (upgradeLegacyOnly) {
        if ((entry.indexVersion ?? 1) >= CURRENT_INDEX_VERSION) {
          satisfiedSet.add(entry.pageNumber);
        }
      } else {
        satisfiedSet.add(entry.pageNumber);
      }
    }
  }
  // Free full text entries immediately after building the satisfied page-number set
  existingEntries = [];

  const skippedPages: number[] = [];
  const skippedPageReasons: Record<number, string> = {};
  const startedAtMs = Date.now();
  let newlyProcessed = 0;

  const openHandle = async (): Promise<OpenedPdfHandle> =>
    withTimeout(
      source instanceof Blob
        ? openPdfDocumentFromBlob(source)
        : openPdfDocumentFromSafUri(source.safUri, source.fileSizeBytes, {
            rangeChunkSize: 512 * 1024,
          }),
      25_000,
      'Timed out opening PDF document (file may be missing or locked)'
    );

  const reportProgress = (indexedCount: number, totalPages: number) => {
    options?.onProgress?.(indexedCount, totalPages);
    if (options?.onDetailedProgress) {
      const elapsedSec = Math.max(0.25, (Date.now() - startedAtMs) / 1000);
      const pagesPerSec = newlyProcessed > 0 ? Math.round((newlyProcessed / elapsedSec) * 10) / 10 : 0;
      const remaining = Math.max(0, totalPages - indexedCount);
      const etaSeconds = pagesPerSec > 0.2 ? Math.ceil(remaining / pagesPerSec) : null;
      options.onDetailedProgress({
        indexedCount,
        totalPages,
        skippedCount: skippedPages.length,
        pagesPerSec,
        etaSeconds,
      });
    }
  };

  let handle: OpenedPdfHandle | null = null;
  let totalPages = Math.max(satisfiedSet.size, 0);
  let indexedCount = satisfiedSet.size;

  try {
    handle = await openHandle();
    totalPages = handle.pdfDoc.numPages;
    const pagesToProcess = computeUnindexedPages(totalPages, satisfiedSet);
    indexedCount = totalPages - pagesToProcess.length;
    reportProgress(indexedCount, totalPages);

    if (pagesToProcess.length === 0) {
      return { indexedCount, totalPages, skippedPages, aborted: false };
    }

    let pendingBatch: IndexedPageTextEntry[] = [];
    let pagesSinceCleanup = 0;
    let pagesSinceRecycle = 0;
    let consecutiveFailures = 0;
    const retryQueue: { pageNumber: number; firstError: string }[] = [];

    for (let cursor = 0; cursor < pagesToProcess.length; cursor += concurrency) {
      if (signal?.aborted) {
        if (pendingBatch.length > 0) {
          await savePageTextEntries(pendingBatch).catch(() => {});
        }
        return { indexedCount, totalPages, skippedPages, aborted: true };
      }

      // Periodically recycle the PDF handle so worker memory & buffered byte-ranges never bloat near page 4,000+
      if (pagesSinceRecycle >= recycleHandleEveryPages && handle) {
        if (pendingBatch.length > 0) {
          await savePageTextEntries(pendingBatch).catch(() => {});
          pendingBatch = [];
          reportProgress(indexedCount, totalPages);
        }
        await handle.destroy().catch(() => {});
        handle = null;
        pagesSinceRecycle = 0;
        pagesSinceCleanup = 0;
        await new Promise((r) => setTimeout(r, 16));
        if (signal?.aborted) {
          return { indexedCount, totalPages, skippedPages, aborted: true };
        }
        handle = await openHandle();
      }

      const slice = pagesToProcess.slice(cursor, cursor + concurrency);
      const results = await Promise.all(
        slice.map(async (p) => {
          try {
            const { text, isReferencePage } = await withTimeout(
              extractCleanPageTextForIndex(handle!.pdfDoc, p),
              pageTimeoutMs,
              `Page ${p} timed out after ${Math.round(pageTimeoutMs / 1000)}s`
            );
            sharedPageTextLruCache.set(bookId, p, text);
            return { ok: true as const, pageNumber: p, text, isReferencePage };
          } catch (pageErr) {
            return { ok: false as const, pageNumber: p, error: pageErr };
          }
        })
      );

      for (const res of results) {
        if (res.ok) {
          pendingBatch.push({
            id: buildPageTextEntryId(bookId, res.pageNumber),
            bookId,
            pageNumber: res.pageNumber,
            text: res.text,
            updatedAt: Date.now(),
            indexVersion: CURRENT_INDEX_VERSION,
            ...(res.isReferencePage ? { isReferencePage: true } : {}),
          });
          indexedCount++;
          newlyProcessed++;
          consecutiveFailures = 0;
        } else {
          const errReason =
            res.error instanceof Error && res.error.message
              ? res.error.message
              : 'Page text extraction failed';
          consecutiveFailures++;
          newlyProcessed++;
          // Do NOT permanently write an empty entry — queue for fresh-handle sequential recovery
          // so transient timeouts recover cleanly and clicking Retry genuinely retries failed pages.
          retryQueue.push({ pageNumber: res.pageNumber, firstError: errReason });

          if (consecutiveFailures >= 5) {
            // Try recycling the handle once before declaring a fatal halt (recovers from aborted SAF transport)
            if (pendingBatch.length > 0) {
              await savePageTextEntries(pendingBatch).catch(() => {});
              pendingBatch = [];
            }
            let recoveredHandle = false;
            try {
              if (handle) {
                await handle.destroy().catch(() => {});
                handle = null;
              }
              await new Promise((r) => setTimeout(r, 100));
              handle = await openHandle();
              // Probe the next page once with the fresh handle
              const probePage = res.pageNumber;
              const probe = await withTimeout(
                extractCleanPageTextForIndex(handle.pdfDoc, probePage),
                25_000,
                `Page ${probePage} timed out on recovery`
              );
              // Transport recovered! Save probe page and remove it from retryQueue
              const idxInRetry = retryQueue.findIndex((q) => q.pageNumber === probePage);
              if (idxInRetry >= 0) retryQueue.splice(idxInRetry, 1);
              pendingBatch.push({
                id: buildPageTextEntryId(bookId, probePage),
                bookId,
                pageNumber: probePage,
                text: probe.text,
                updatedAt: Date.now(),
                indexVersion: CURRENT_INDEX_VERSION,
                ...(probe.isReferencePage ? { isReferencePage: true } : {}),
              });
              indexedCount++;
              consecutiveFailures = 0;
              pagesSinceRecycle = 0;
              recoveredHandle = true;
            } catch {
              recoveredHandle = false;
            }

            if (!recoveredHandle) {
              for (const q of retryQueue) {
                if (!skippedPages.includes(q.pageNumber)) {
                  skippedPages.push(q.pageNumber);
                  skippedPageReasons[q.pageNumber] = q.firstError;
                }
              }
              return {
                indexedCount,
                totalPages,
                skippedPages,
                skippedPageReasons,
                aborted: false,
                fatalError: `Halted after 5 consecutive unreadable/stalled pages (${errReason}).`,
              };
            }
          }
        }
      }

      pagesSinceCleanup += slice.length;
      pagesSinceRecycle += slice.length;
      if (pendingBatch.length >= batchSize) {
        await savePageTextEntries(pendingBatch).catch(() => {});
        pendingBatch = [];
        reportProgress(indexedCount, totalPages);
        if (pagesSinceCleanup >= 60 && handle) {
          pagesSinceCleanup = 0;
          await handle.pdfDoc.cleanup().catch(() => {});
        }
        await new Promise((r) => setTimeout(r, 4));
      }
    }

    if (pendingBatch.length > 0) {
      await savePageTextEntries(pendingBatch).catch(() => {});
      pendingBatch = [];
      reportProgress(indexedCount, totalPages);
    }

    // Automatic single-page recovery pass with a fresh PDF handle for any pages that stalled under load
    if (retryQueue.length > 0 && !signal?.aborted) {
      const toRetry = retryQueue.slice(0, 30);
      const overflowSkipped = retryQueue.slice(30);
      for (const q of overflowSkipped) {
        skippedPages.push(q.pageNumber);
        skippedPageReasons[q.pageNumber] = q.firstError;
      }

      try {
        if (handle) {
          await handle.destroy().catch(() => {});
          handle = null;
        }
        await new Promise((r) => setTimeout(r, 50));
        handle = await openHandle();

        const recoveredBatch: IndexedPageTextEntry[] = [];
        const failedAfterRetry: Array<{ pageNumber: number; reason: string }> = [];

        for (const item of toRetry) {
          if (signal?.aborted) break;
          try {
            const { text, isReferencePage } = await withTimeout(
              extractCleanPageTextForIndex(handle.pdfDoc, item.pageNumber),
              25_000,
              `Page ${item.pageNumber} timed out on retry (25s)`
            );
            sharedPageTextLruCache.set(bookId, item.pageNumber, text);
            recoveredBatch.push({
              id: buildPageTextEntryId(bookId, item.pageNumber),
              bookId,
              pageNumber: item.pageNumber,
              text,
              updatedAt: Date.now(),
              indexVersion: CURRENT_INDEX_VERSION,
              ...(isReferencePage ? { isReferencePage: true } : {}),
            });
            indexedCount++;
          } catch (retryErr) {
            const reason =
              retryErr instanceof Error && retryErr.message
                ? retryErr.message
                : item.firstError;
            failedAfterRetry.push({ pageNumber: item.pageNumber, reason });
          }
        }

        if (failedAfterRetry.length > 0 && !signal?.aborted) {
          const { trailingPlaceholders, remainingSkippedPages, remainingSkippedReasons } =
            resolveTrailingFailedPages({
              bookId,
              totalPages,
              failedPages: failedAfterRetry,
            });
          for (const placeholder of trailingPlaceholders) {
            sharedPageTextLruCache.set(bookId, placeholder.pageNumber, '');
            recoveredBatch.push(placeholder);
            indexedCount++;
          }
          for (const pageNum of remainingSkippedPages) {
            skippedPages.push(pageNum);
            skippedPageReasons[pageNum] = remainingSkippedReasons[pageNum];
          }
        }

        if (recoveredBatch.length > 0) {
          await savePageTextEntries(recoveredBatch).catch(() => {});
          reportProgress(indexedCount, totalPages);
        }
      } catch {
        const { trailingPlaceholders, remainingSkippedPages, remainingSkippedReasons } =
          resolveTrailingFailedPages({
            bookId,
            totalPages,
            failedPages: toRetry.map((item) => ({
              pageNumber: item.pageNumber,
              reason: item.firstError,
            })),
          });
        if (trailingPlaceholders.length > 0) {
          for (const placeholder of trailingPlaceholders) {
            sharedPageTextLruCache.set(bookId, placeholder.pageNumber, '');
          }
          indexedCount += trailingPlaceholders.length;
          await savePageTextEntries(trailingPlaceholders).catch(() => {});
          reportProgress(indexedCount, totalPages);
        }
        for (const pageNum of remainingSkippedPages) {
          if (!skippedPages.includes(pageNum)) {
            skippedPages.push(pageNum);
            skippedPageReasons[pageNum] = remainingSkippedReasons[pageNum];
          }
        }
      }
    }

    return {
      indexedCount,
      totalPages,
      skippedPages,
      ...(Object.keys(skippedPageReasons).length > 0 ? { skippedPageReasons } : {}),
      aborted: Boolean(signal?.aborted),
    };
  } catch (err) {
    const fatalError =
      err instanceof Error ? err.message : 'Failed to open or index this PDF file.';
    return {
      indexedCount,
      totalPages,
      skippedPages,
      ...(Object.keys(skippedPageReasons).length > 0 ? { skippedPageReasons } : {}),
      aborted: false,
      fatalError,
    };
  } finally {
    if (handle) {
      await handle.destroy().catch(() => {});
    }
  }
}

/**
 * Full-book offline text search with ZERO 180-page cap and bounded LRU memory usage:
 * 1. Immediately searches any pages already persisted in IndexedDB `page_text_index` (instant offline).
 * 2. Streams any remaining unindexed pages across the ENTIRE textbook (1..totalPages),
 *    caching them in the bounded LRU cache AND persisting them incrementally to IndexedDB
 *    so subsequent searches are 100% instant.
 */
export async function searchPdfBookTextPages(
  bookId: string,
  bookTitle: string,
  source: Blob | { safUri: string; fileSizeBytes: number } | null,
  query: string,
  options?: {
    startPage?: number;
    endPage?: number;
    maxHits?: number;
    signal?: AbortSignal;
    onHit?: (hit: { bookId: string; bookTitle: string; pageNumber: number; text: string }) => void;
    onProgress?: (scannedPages: number, totalPages: number) => void;
  }
): Promise<{ bookId: string; bookTitle: string; pageNumber: number; text: string }[]> {
  const { normalized, terms } = normalizeSearchQuery(query);
  if (normalized.length < 2) return [];
  const signal = options?.signal;
  const maxHits = options?.maxHits ?? 20;

  const hits: { bookId: string; bookTitle: string; pageNumber: number; text: string }[] = [];
  const hitPages = new Set<number>();

  // Phase 1: Instant search over IndexedDB persistent full-book page index
  let persistedEntries: IndexedPageTextEntry[] = [];
  try {
    persistedEntries = await getIndexedPagesForBook(bookId);
  } catch {
    persistedEntries = [];
  }
  const indexedPageSet = new Set(persistedEntries.map((e) => e.pageNumber));

  if (persistedEntries.length > 0) {
    const persistedHits = searchPersistedBookPages(
      bookId,
      bookTitle,
      persistedEntries,
      query,
      maxHits
    );
    for (const hit of persistedHits) {
      if (signal?.aborted || hits.length >= maxHits) break;
      hits.push(hit);
      hitPages.add(hit.pageNumber);
      options?.onHit?.(hit);
    }
  }

  if (signal?.aborted || hits.length >= maxHits || !source) {
    return hits;
  }

  // Phase 2: Stream any unindexed pages across the full textbook (no 180-page cap!)
  let handle: OpenedPdfHandle | null = null;
  try {
    handle =
      source instanceof Blob
        ? await openPdfDocumentFromBlob(source)
        : await openPdfDocumentFromSafUri(source.safUri, source.fileSizeBytes);
    if (signal?.aborted) return hits;

    const total = handle.pdfDoc.numPages;
    const start = Math.max(1, Math.min(total, options?.startPage ?? 1));
    const end = Math.max(start, Math.min(total, options?.endPage ?? total));

    let pendingPersist: IndexedPageTextEntry[] = [];
    let scannedCount = indexedPageSet.size;

    for (let p = start; p <= end; p++) {
      if (signal?.aborted || hits.length >= maxHits) break;
      if (indexedPageSet.has(p)) continue;

      let pageText = sharedPageTextLruCache.get(bookId, p);
      if (pageText === undefined) {
        const { sample } = await extractPageSample(handle.pdfDoc, p);
        pageText = sample.text;
        sharedPageTextLruCache.set(bookId, p, pageText);
      }

      pendingPersist.push({
        id: buildPageTextEntryId(bookId, p),
        bookId,
        pageNumber: p,
        text: pageText,
        updatedAt: Date.now(),
      });
      scannedCount++;

      if (pageText && !hitPages.has(p) && matchesPageTextQuery(pageText, normalized, terms)) {
        const hit = { bookId, bookTitle, pageNumber: p, text: pageText };
        hits.push(hit);
        hitPages.add(p);
        options?.onHit?.(hit);
      }

      if (pendingPersist.length >= 12) {
        await savePageTextEntries(pendingPersist).catch(() => {});
        pendingPersist = [];
        options?.onProgress?.(Math.min(total, scannedCount), total);
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    if (pendingPersist.length > 0) {
      await savePageTextEntries(pendingPersist).catch(() => {});
      options?.onProgress?.(Math.min(total, scannedCount), total);
    }
  } catch {
    // Ignore read errors on unlinked/corrupt PDFs during global search
  } finally {
    if (handle) {
      await handle.destroy();
    }
  }

  return hits;
}

/**
 * Extracts a clean opening text excerpt (~1,200 chars) from the first 1–2 pages of a topic
 * using streaming byte-range access (never loads a full textbook into RAM).
 */
export async function extractTopicOpeningExcerpt(
  bookId: string,
  source: Blob | { safUri: string; fileSizeBytes: number },
  startPage: number,
  endPage: number
): Promise<string> {
  const cachedFirst = sharedPageTextLruCache.get(bookId, startPage);
  if (cachedFirst && cachedFirst.trim().length >= 80) {
    return cachedFirst.slice(0, 1400);
  }

  let handle: OpenedPdfHandle | null = null;
  try {
    handle =
      source instanceof Blob
        ? await openPdfDocumentFromBlob(source)
        : await openPdfDocumentFromSafUri(source.safUri, source.fileSizeBytes);
    const total = handle.pdfDoc.numPages;
    const p1 = Math.max(1, Math.min(total, startPage));
    const p2 = Math.min(total, endPage, p1 + 1);

    const parts: string[] = [];
    for (let p = p1; p <= p2; p++) {
      let text = sharedPageTextLruCache.get(bookId, p);
      if (text === undefined) {
        const { sample } = await extractPageSample(handle.pdfDoc, p);
        text = sample.text;
        sharedPageTextLruCache.set(bookId, p, text);
      }
      if (text.trim()) parts.push(text.trim());
      if (parts.join('\n').length >= 1200) break;
    }

    return parts.join('\n').slice(0, 1400);
  } catch {
    return '';
  } finally {
    if (handle) {
      await handle.destroy();
    }
  }
}

/**
 * Samples representative front, middle, and back page headers/opening lines
 * so Gemini can recognize clinical chapter boundaries on TOC-less textbooks.
 */
export async function samplePagesForAiTopicDetection(
  source: Blob | { safUri: string; fileSizeBytes: number },
  totalPages: number,
  maxSamples: number = 30
): Promise<{ pageNumber: number; snippet: string }[]> {
  let handle: OpenedPdfHandle | null = null;
  try {
    handle =
      source instanceof Blob
        ? await openPdfDocumentFromBlob(source)
        : await openPdfDocumentFromSafUri(source.safUri, source.fileSizeBytes);

    const pages = Math.max(1, handle.pdfDoc.numPages || totalPages);
    const sampleSet = new Set<number>();

    // Always inspect front pages (where printed TOCs often live!)
    const frontCount = Math.min(pages, 10);
    for (let p = 1; p <= frontCount; p++) sampleSet.add(p);

    // Evenly sample through the body
    const remainingBudget = Math.max(6, maxSamples - sampleSet.size - 2);
    const step = Math.max(1, Math.floor(pages / remainingBudget));
    for (let p = frontCount + 1; p < pages; p += step) {
      sampleSet.add(p);
      if (sampleSet.size >= maxSamples - 2) break;
    }

    // Include back boundary pages
    if (pages > 12) {
      sampleSet.add(Math.max(1, Math.floor(pages * 0.92)));
      sampleSet.add(pages);
    }

    const ordered = Array.from(sampleSet).sort((a, b) => a - b);
    const results: { pageNumber: number; snippet: string }[] = [];

    for (const p of ordered) {
      const { sample } = await extractPageSample(handle.pdfDoc, p);
      const snippet = sample.text
        .split(/\r?\n/)
        .slice(0, 8)
        .join(' | ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 320);
      if (snippet.length > 0) {
        results.push({ pageNumber: p, snippet });
      }
    }

    return results;
  } catch {
    return [];
  } finally {
    if (handle) {
      await handle.destroy();
    }
  }
}

async function extractPositionedPageInput(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number
): Promise<PositionedPageInput> {
  const page = await pdfDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const originX = Array.isArray(viewport.viewBox) && Number.isFinite(viewport.viewBox[0]) ? viewport.viewBox[0] : 0;
  const originY = Array.isArray(viewport.viewBox) && Number.isFinite(viewport.viewBox[1]) ? viewport.viewBox[1] : 0;
  const content = await page.getTextContent();
  const styles = (content.styles ?? {}) as Record<string, { fontFamily?: string }>;
  const spans: PositionedSpan[] = [];

  let pendingSpaceBefore = false;
  let prevRawY: number | null = null;

  for (const rawItem of content.items) {
    if (!('str' in rawItem)) continue;
    const rawStr = rawItem.str;
    if (typeof rawStr !== 'string' || rawStr.length === 0) continue;

    const normalized = normalizePdfTextLigatures(rawStr);
    const tr = rawItem.transform;
    const yNorm = tr[5] - originY;
    const fontSize = Math.hypot(tr[0], tr[1]) || Math.abs(tr[3]) || 10;

    // Preserve explicit space-only items (common at italic/font transitions in publisher PDFs)
    if (!normalized.trim()) {
      if (prevRawY === null || Math.abs(prevRawY - yNorm) <= Math.max(4, fontSize * 0.6)) {
        pendingSpaceBefore = true;
      }
      continue;
    }

    const sameLineAsPrev =
      prevRawY !== null && Math.abs(prevRawY - yNorm) <= Math.max(4, fontSize * 0.6);
    const spaceBefore = (sameLineAsPrev && pendingSpaceBefore) || /^\s/.test(normalized);
    const hasTrailingSpace = /\s$/.test(normalized);
    const fontKey = 'fontName' in rawItem && typeof rawItem.fontName === 'string' ? rawItem.fontName : '';
    const fontFamily = styles[fontKey]?.fontFamily ?? '';

    spans.push({
      str: normalized,
      x: tr[4] - originX,
      y: yNorm,
      width:
        'width' in rawItem && typeof rawItem.width === 'number' && rawItem.width > 0
          ? rawItem.width
          : normalized.trim().length * fontSize * 0.48,
      height:
        'height' in rawItem && typeof rawItem.height === 'number' && rawItem.height > 0
          ? rawItem.height
          : fontSize,
      fontSize,
      fontName: `${fontKey} ${fontFamily}`.trim(),
      fontKey: fontKey || undefined,
      spaceBefore: spaceBefore || undefined,
    });

    pendingSpaceBefore = hasTrailingSpace;
    prevRawY = yNorm;
  }

  page.cleanup();
  return {
    pageNumber,
    pageWidth: viewport.width,
    pageHeight: viewport.height,
    spans,
    viewBoxOffsetX: originX || undefined,
    viewBoxOffsetY: originY || undefined,
  };
}

/**
 * 100% On-device byte-streamed passage & subsection analyzer.
 * Streams 1–4 pages of a topic, reconstructs multi-column paragraphs, detects
 * internal subheadings, and scores the top 3 high-yield clinical passages with exact
 * (pageNumber, yFraction) landing coordinates.
 */
export async function analyzeTopicPassagesAndSubsections(
  bookId: string,
  source: Blob | { safUri: string; fileSizeBytes: number },
  topic: Pick<TopicSection, 'id' | 'title' | 'startPage' | 'endPage'>,
  archetype?: BookArchetype
): Promise<{
  passages: FocusedPassage[];
  subSections: TopicSubSection[];
  localExcerpt: string;
  clinicalDensityScore: number;
}> {
  let handle: OpenedPdfHandle | null = null;
  try {
    handle =
      source instanceof Blob
        ? await openPdfDocumentFromBlob(source)
        : await openPdfDocumentFromSafUri(source.safUri, source.fileSizeBytes);

    const total = handle.pdfDoc.numPages;
    const start = Math.max(1, Math.min(total, topic.startPage));
    const end = Math.max(start, Math.min(total, topic.endPage));
    const span = end - start + 1;

    // Stream up to 8 representative pages for long coarse chapters (span >= 14), else up to 4
    const targetPages = new Set<number>([start]);
    if (end >= start + 1) targetPages.add(start + 1);
    if (span >= 14) {
      const sampleFractions = [0.15, 0.3, 0.45, 0.6, 0.75, 0.88];
      for (const frac of sampleFractions) {
        targetPages.add(Math.min(end, Math.max(start, start + Math.floor(span * frac))));
      }
    } else {
      if (span >= 4) targetPages.add(Math.min(end, start + Math.floor(span * 0.45)));
      if (span >= 6) targetPages.add(Math.min(end, start + Math.floor(span * 0.78)));
    }

    const ordered = Array.from(targetPages).sort((a, b) => a - b);
    const positionedPages: PositionedPageInput[] = [];

    for (const p of ordered) {
      positionedPages.push(await extractPositionedPageInput(handle.pdfDoc, p));
    }

    const { passages, localExcerpt, clinicalDensityScore } = extractFocusedPassagesFromPages(
      topic,
      positionedPages,
      3,
      archetype
    );
    const subSections = extractSubSectionsFromPages(topic, positionedPages);

    if (localExcerpt && !sharedPageTextLruCache.has(bookId, start)) {
      sharedPageTextLruCache.set(bookId, start, localExcerpt);
    }

    return {
      passages,
      subSections,
      localExcerpt,
      clinicalDensityScore,
    };
  } catch {
    return {
      passages: [],
      subSections: [],
      localExcerpt: '',
      clinicalDensityScore: 0,
    };
  } finally {
    if (handle) {
      await handle.destroy();
    }
  }
}

/**
 * 100% Offline Deep Structure Scan (replaces Gemini TOC detection).
 * 1. Scans front pages for a printed Table of Contents AND extracts any ISBN.
 * 2. Scans representative body pages for typography/bold chapter headings and
 *    auto-calibrates the printed-page-to-PDF-page offset.
 */
export async function deepScanPdfStructure(
  bookId: string,
  source: Blob | { safUri: string; fileSizeBytes: number },
  totalPages: number,
  onProgress?: (statusText: string) => void
): Promise<{
  sections: Array<{
    title: string;
    chapterTitle?: string;
    startPage: number;
    endPage: number;
    excluded?: boolean;
  }>;
  isbn?: string;
  usedPrintedToc: boolean;
}> {
  let handle: OpenedPdfHandle | null = null;
  try {
    onProgress?.('Streaming front pages for printed TOC & ISBN…');
    handle =
      source instanceof Blob
        ? await openPdfDocumentFromBlob(source)
        : await openPdfDocumentFromSafUri(source.safUri, source.fileSizeBytes);

    const numPages = Math.max(1, handle.pdfDoc.numPages || totalPages);
    const frontLimit = Math.min(numPages, 22);
    const frontSamples: Array<{ pageNumber: number; text: string }> = [];
    let isbn: string | undefined;

    for (let p = 1; p <= frontLimit; p++) {
      const { sample } = await extractPageSample(handle.pdfDoc, p);
      frontSamples.push({ pageNumber: p, text: sample.text });
      if (!isbn && p <= 10) {
        isbn = extractIsbnFromText(sample.text);
      }
    }

    onProgress?.('Scanning typography headings & calibrating page offsets…');
    const maxBodyScan = Math.min(numPages, 160);
    const step = numPages > maxBodyScan ? Math.ceil(numPages / maxBodyScan) : 1;
    const bodySamples: Array<{ pageNumber: number; text: string }> = [];
    const pageSamplesMap = new Map<number, PageTextSample>();
    const allFontSizes: number[] = [];
    const scannedPages: { pageNumber: number; lines: { text: string; fontSize: number }[] }[] = [];

    for (let p = 1; p <= numPages; p += step) {
      if (p % 25 === 1) {
        onProgress?.(`Deep scanning headings (${Math.min(100, Math.round((p / numPages) * 100))}%)…`);
      }
      const { sample, linesWithFontSize } = await extractPageSample(handle.pdfDoc, p);
      bodySamples.push({ pageNumber: p, text: sample.text });
      pageSamplesMap.set(p, sample);
      scannedPages.push({ pageNumber: p, lines: linesWithFontSize });
      for (const l of linesWithFontSize) {
        if (l.text.length >= 20) allFontSizes.push(l.fontSize);
      }
    }

    // 1. Prefer printed TOC with calibrated offset when available
    const printedToc = parsePrintedTocEntries(frontSamples, bodySamples, numPages);
    if (printedToc.entries.length >= 3) {
      return {
        sections: printedToc.entries,
        isbn,
        usedPrintedToc: true,
      };
    }

    // 2. Fallback to enhanced typography + numbered chapter scan
    allFontSizes.sort((a, b) => a - b);
    const medianBodyFont = allFontSizes[Math.floor(allFontSizes.length * 0.5)] || 10;
    const candidates: HeadingCandidate[] = [];

    for (const sp of scannedPages) {
      for (const line of sp.lines.slice(0, 8)) {
        const ratio = line.fontSize / medianBodyFont;
        const looksLikeChapter = /^(?:chapter|section|unit|part)\s+\d+/i.test(line.text);
        if ((ratio >= 1.24 || looksLikeChapter) && line.text.length >= 4 && line.text.length <= 125) {
          candidates.push({
            title: line.text,
            pageNumber: sp.pageNumber,
            fontSizeRatio: ratio,
          });
          break;
        }
      }
    }

    if (candidates.length >= 2) {
      const built = buildTopicsFromHeadings(bookId, candidates, numPages, pageSamplesMap);
      return {
        sections: built.topics.map((t) => ({
          title: t.title,
          chapterTitle: t.chapterTitle,
          startPage: t.startPage,
          endPage: t.endPage,
          excluded: t.excluded,
        })),
        isbn,
        usedPrintedToc: false,
      };
    }

    const fallback = buildScannedFallbackTopics(bookId, numPages, pageSamplesMap);
    return {
      sections: fallback.topics.map((t) => ({
        title: t.title,
        startPage: t.startPage,
        endPage: t.endPage,
        excluded: t.excluded,
      })),
      isbn,
      usedPrintedToc: false,
    };
  } finally {
    if (handle) {
      await handle.destroy();
    }
  }
}

/**
 * Quickly scans the first 1..6 front-matter pages for an ISBN to power Open Library lookups.
 */
export async function extractFrontMatterIsbn(
  source: Blob | { safUri: string; fileSizeBytes: number },
  totalPages: number
): Promise<string | undefined> {
  let handle: OpenedPdfHandle | null = null;
  try {
    handle =
      source instanceof Blob
        ? await openPdfDocumentFromBlob(source)
        : await openPdfDocumentFromSafUri(source.safUri, source.fileSizeBytes);
    const limit = Math.min(handle.pdfDoc.numPages || totalPages, 6);
    for (let p = 1; p <= limit; p++) {
      const { sample } = await extractPageSample(handle.pdfDoc, p);
      const found = extractIsbnFromText(sample.text);
      if (found) return found;
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    if (handle) {
      await handle.destroy();
    }
  }
}

function multiplyPdfMatrices(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMatrixToPoint(m: number[], x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function transformRectWithMatrix(
  ctm: number[],
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  pageWidth: number,
  pageHeight: number
): ReflowPdfRect {
  const p0 = applyMatrixToPoint(ctm, x1, y1);
  const p1 = applyMatrixToPoint(ctm, x2, y1);
  const p2 = applyMatrixToPoint(ctm, x2, y2);
  const p3 = applyMatrixToPoint(ctm, x1, y2);
  return {
    x1: Math.max(0, Math.min(pageWidth, Math.min(p0[0], p1[0], p2[0], p3[0]))),
    x2: Math.max(0, Math.min(pageWidth, Math.max(p0[0], p1[0], p2[0], p3[0]))),
    y1: Math.max(0, Math.min(pageHeight, Math.min(p0[1], p1[1], p2[1], p3[1]))),
    y2: Math.max(0, Math.min(pageHeight, Math.max(p0[1], p1[1], p2[1], p3[1]))),
  };
}

/**
 * Extracts semantic text blocks AND cropped inline figures, vector clinical diagrams,
 * and high-clarity table snapshots from a PDF page for Reading Mode (Text Reflow).
 */
export async function extractPdfPageReflowContent(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  bookId?: string
): Promise<{
  pageNumber: number;
  blocks: ReflowBlock[];
  hasScannedFallback: boolean;
  positioned: PositionedPageInput;
  embeddedAnnotations: PdfAnnotation[];
}> {
  const positioned = await extractPositionedPageInput(pdfDoc, pageNumber);
  const page = await pdfDoc.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const figures: ReflowFigureInput[] = [];
  let hasScannedFallback = false;
  let embeddedAnnotations: PdfAnnotation[] = [];

  if (bookId) {
    try {
      const rawEmbedded = await readEmbeddedPdfAnnotations(page, bookId, pageNumber);
      const ox = positioned.viewBoxOffsetX ?? 0;
      const oy = positioned.viewBoxOffsetY ?? 0;
      embeddedAnnotations = rawEmbedded.map((ann) => {
        if (ann.selectedText?.trim() || ann.kind === 'ink' || ann.rects.length === 0) {
          return ann;
        }
        const normRects =
          ox !== 0 || oy !== 0
            ? ann.rects.map((r) => ({
                x1: r.x1 - ox,
                y1: r.y1 - oy,
                x2: r.x2 - ox,
                y2: r.y2 - oy,
              }))
            : ann.rects;
        const resolved = extractTextForPositionedRects(positioned, normRects);
        return resolved ? { ...ann, selectedText: resolved } : ann;
      });
    } catch {
      embeddedAnnotations = [];
    }
  }

  try {
    const ops = await page.getOperatorList();
    const OPS = pdfjsLib.OPS;
    const ctmStack: number[][] = [];
    let ctm: number[] = [1, 0, 0, 1, 0, 0];

    const rasterRects: ReflowPdfRect[] = [];
    const vectorPrimitives: ReflowVectorPrimitive[] = [];

    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i];
      if (fn === OPS.save) {
        ctmStack.push([...ctm]);
      } else if (fn === OPS.restore) {
        ctm = ctmStack.pop() ?? [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
        ctm = multiplyPdfMatrices(ctm, args as number[]);
      } else if (fn === OPS.paintFormXObjectBegin) {
        ctmStack.push([...ctm]);
        if (Array.isArray(args?.[0]) && args[0].length >= 6) {
          ctm = multiplyPdfMatrices(ctm, args[0] as number[]);
        }
      } else if (fn === OPS.paintFormXObjectEnd) {
        ctm = ctmStack.pop() ?? [1, 0, 0, 1, 0, 0];
      } else if (
        fn === OPS.paintImageXObject ||
        fn === OPS.paintInlineImageXObject ||
        fn === OPS.paintImageXObjectRepeat ||
        fn === OPS.paintImageMaskXObject ||
        fn === OPS.paintImageMaskXObjectGroup
      ) {
        // Unit square [0..1]x[0..1] transformed into PDF page coordinates
        const rect = transformRectWithMatrix(
          ctm,
          0,
          0,
          1,
          1,
          baseViewport.width,
          baseViewport.height
        );
        if (rect.x2 - rect.x1 >= 48 && rect.y2 - rect.y1 >= 40) {
          rasterRects.push(rect);
        }
      } else if (fn === OPS.constructPath && Array.isArray(args)) {
        // PDF.js v5 constructPath args: [paintOp, [Float32Array], minMaxFloat32Array(4)]
        // Skip pure endPath / clip-only paths without visible paint
        const paintOp = typeof args[0] === 'number' ? args[0] : null;
        if (paintOp === OPS.endPath) continue;

        const minMax = args[2];
        if (minMax && typeof minMax.length === 'number' && minMax.length >= 4) {
          const lx1 = Number(minMax[0]);
          const ly1 = Number(minMax[1]);
          const lx2 = Number(minMax[2]);
          const ly2 = Number(minMax[3]);
          if (
            Number.isFinite(lx1) &&
            Number.isFinite(ly1) &&
            Number.isFinite(lx2) &&
            Number.isFinite(ly2)
          ) {
            const rect = transformRectWithMatrix(
              ctm,
              lx1,
              ly1,
              lx2,
              ly2,
              baseViewport.width,
              baseViewport.height
            );
            const w = rect.x2 - rect.x1;
            const h = rect.y2 - rect.y1;
            const isRule = (w >= 40 && h <= 3.5) || (h >= 30 && w <= 3.5);
            if (isRule || (w >= 14 && h >= 12)) {
              vectorPrimitives.push({ ...rect, isRule });
            }
          }
        }
      }
    }

    const totalTextWords = positioned.spans
      .map((s) => s.str.trim())
      .filter(Boolean)
      .join(' ')
      .split(/\s+/)
      .filter(Boolean).length;

    const shouldRenderFullPageFigure = totalTextWords < 12;

    const visualRegions = shouldRenderFullPageFigure
      ? [
          {
            rect: { x1: 0, y1: 0, x2: baseViewport.width, y2: baseViewport.height },
            kind: 'figure' as const,
            caption: `Page ${pageNumber} (scanned figure / diagram)`,
            suppressText: false,
          },
        ]
      : classifyAndMergeVisualRegions({
          page: positioned,
          rasterRects,
          vectorPrimitives,
        });

    if (visualRegions.length > 0 && typeof document !== 'undefined') {
      const desiredScale = shouldRenderFullPageFigure ? 1.45 : 1.85;
      const safeScale = computeSafeCanvasDpr(baseViewport.width, baseViewport.height, desiredScale);
      const renderViewport = page.getViewport({ scale: safeScale });
      const offscreen = document.createElement('canvas');
      offscreen.width = Math.max(1, Math.floor(renderViewport.width));
      offscreen.height = Math.max(1, Math.floor(renderViewport.height));
      const ctx = offscreen.getContext('2d');

      if (ctx) {
        try {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, offscreen.width, offscreen.height);
          await page.render({ canvas: offscreen, canvasContext: ctx, viewport: renderViewport }).promise;

          const [ta, tb, tc, td, te, tf] = renderViewport.transform;
          const projectCorner = (x: number, y: number): [number, number] => [
            ta * x + tc * y + te,
            tb * x + td * y + tf,
          ];

          for (let idx = 0; idx < visualRegions.length; idx++) {
            const region = visualRegions[idx];
            const r = region.rect;
            const corners = [
              projectCorner(r.x1, r.y1),
              projectCorner(r.x2, r.y1),
              projectCorner(r.x2, r.y2),
              projectCorner(r.x1, r.y2),
            ];
            const minX = Math.min(...corners.map((p) => p[0]));
            const maxX = Math.max(...corners.map((p) => p[0]));
            const minY = Math.min(...corners.map((p) => p[1]));
            const maxY = Math.max(...corners.map((p) => p[1]));
            const sx = Math.max(0, Math.floor(minX));
            const sy = Math.max(0, Math.floor(minY));
            const sw = Math.min(offscreen.width - sx, Math.ceil(maxX - minX));
            const sh = Math.min(offscreen.height - sy, Math.ceil(maxY - minY));
            if (sw < 36 || sh < 32) continue;

            const crop = document.createElement('canvas');
            crop.width = sw;
            crop.height = sh;
            const cropCtx = crop.getContext('2d');
            if (!cropCtx) {
              crop.width = 0;
              crop.height = 0;
              continue;
            }
            cropCtx.fillStyle = '#ffffff';
            cropCtx.fillRect(0, 0, sw, sh);
            cropCtx.drawImage(offscreen, sx, sy, sw, sh, 0, 0, sw, sh);

            const dataUrl = crop.toDataURL('image/jpeg', region.kind === 'table' ? 0.91 : 0.88);
            crop.width = 0;
            crop.height = 0;

            const yFraction = Math.max(
              0,
              Math.min(1, 1 - r.y2 / Math.max(1, baseViewport.height))
            );

            figures.push({
              id: `p${pageNumber}-${region.kind}-${idx}`,
              pageNumber,
              kind: region.kind,
              yFraction,
              width: sw,
              height: sh,
              dataUrl,
              pdfRect: r,
              suppressText: region.suppressText,
              caption:
                region.caption ||
                (region.kind === 'table'
                  ? `Table · p. ${pageNumber}`
                  : `Figure · p. ${pageNumber}`),
            });
          }

          if (shouldRenderFullPageFigure && figures.length > 0) {
            hasScannedFallback = true;
          }
        } finally {
          offscreen.width = 0;
          offscreen.height = 0;
        }
      }
    }
  } catch {
    // Graceful text-only reflow if visual extraction fails on an unusual page
  } finally {
    page.cleanup();
  }

  const blocks = buildReflowBlocksFromPositionedPage(positioned, figures);
  return {
    pageNumber,
    blocks,
    hasScannedFallback,
    positioned,
    embeddedAnnotations,
  };
}

/**
 * Renders either a specific cropped PDF region (for high-DPI lightbox zoom of tables/figures)
 * or a full original PDF page (for per-page "Peek Page" preview inside Reading Mode).
 */
export async function renderPdfPageRegionDataUrl(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  options?: {
    pdfRect?: ReflowPdfRect;
    desiredScale?: number;
  }
): Promise<{ dataUrl: string; width: number; height: number }> {
  if (typeof document === 'undefined') {
    throw new Error('Canvas rendering requires a browser environment');
  }
  const safePage = Math.max(1, Math.min(pdfDoc.numPages, pageNumber));
  const page = await pdfDoc.getPage(safePage);
  const offscreen = document.createElement('canvas');
  let crop: HTMLCanvasElement | null = null;

  try {
    const baseViewport = page.getViewport({ scale: 1 });
    const targetScale = options?.desiredScale ?? (options?.pdfRect ? 2.75 : 2.05);
    const safeScale = computeSafeCanvasDpr(baseViewport.width, baseViewport.height, targetScale);
    const renderViewport = page.getViewport({ scale: safeScale });

    offscreen.width = Math.max(1, Math.floor(renderViewport.width));
    offscreen.height = Math.max(1, Math.floor(renderViewport.height));
    const ctx = offscreen.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize canvas rendering context');
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, offscreen.width, offscreen.height);
    await page.render({ canvas: offscreen, canvasContext: ctx, viewport: renderViewport }).promise;

    if (!options?.pdfRect) {
      const dataUrl = offscreen.toDataURL('image/jpeg', 0.9);
      return { dataUrl, width: offscreen.width, height: offscreen.height };
    }

    const r = options.pdfRect;
    const [ta, tb, tc, td, te, tf] = renderViewport.transform;
    const project = (x: number, y: number): [number, number] => [
      ta * x + tc * y + te,
      tb * x + td * y + tf,
    ];
    const corners = [
      project(r.x1, r.y1),
      project(r.x2, r.y1),
      project(r.x2, r.y2),
      project(r.x1, r.y2),
    ];
    const minX = Math.min(...corners.map((p) => p[0]));
    const maxX = Math.max(...corners.map((p) => p[0]));
    const minY = Math.min(...corners.map((p) => p[1]));
    const maxY = Math.max(...corners.map((p) => p[1]));

    const sx = Math.max(0, Math.floor(minX));
    const sy = Math.max(0, Math.floor(minY));
    const sw = Math.min(offscreen.width - sx, Math.ceil(maxX - minX));
    const sh = Math.min(offscreen.height - sy, Math.ceil(maxY - minY));

    if (sw < 16 || sh < 16) {
      const dataUrl = offscreen.toDataURL('image/jpeg', 0.9);
      return { dataUrl, width: offscreen.width, height: offscreen.height };
    }

    crop = document.createElement('canvas');
    crop.width = sw;
    crop.height = sh;
    const cropCtx = crop.getContext('2d');
    if (!cropCtx) {
      throw new Error('Could not initialize crop canvas context');
    }
    cropCtx.fillStyle = '#ffffff';
    cropCtx.fillRect(0, 0, sw, sh);
    cropCtx.drawImage(offscreen, sx, sy, sw, sh, 0, 0, sw, sh);

    const dataUrl = crop.toDataURL('image/jpeg', 0.92);
    return { dataUrl, width: sw, height: sh };
  } finally {
    offscreen.width = 0;
    offscreen.height = 0;
    if (crop) {
      crop.width = 0;
      crop.height = 0;
    }
    page.cleanup();
  }
}





