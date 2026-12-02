import type { PDFDocumentProxy } from 'pdfjs-dist';
import { isNativeAndroid } from './nativeSafBridge';

export interface WarmPageBitmapEntry {
  pageNumber: number;
  /** Geometry + scale key (e.g. "width|zoom") to ensure crisp match */
  geometryKey: string;
  canvas: HTMLCanvasElement;
  viewportWidth: number;
  viewportHeight: number;
  pdfWidth: number;
  pdfHeight: number;
  scale: number;
  dpr: number;
  isPreview: boolean;
}

export interface WarmPdfDocumentEntry<TDoc = PDFDocumentProxy> {
  bookId: string;
  sourceKey: string;
  pdfDoc: TDoc;
  destroy: () => Promise<void>;
  openedAt: number;
  lastUsedAt: number;
  defaultAspectRatio?: number;
  bitmapCache: Map<number, WarmPageBitmapEntry>;
}

export interface OpenReaderTab {
  bookId: string;
  title: string;
  pageNumber: number;
  scrollTop?: number;
  zoom?: number;
  topicId?: string;
  reflowMode?: boolean;
}

export interface PdfDocumentPoolOptions {
  /** Max resident PDF handles (default: 2 on mobile WebView, 3 on desktop) */
  maxHandles?: number;
  /** Max cached page bitmaps per open volume (default: 5 on mobile WebView, 8 on desktop) */
  maxBitmapsPerBook?: number;
  /** Optional custom GPU canvas disposer for testing */
  onDisposeCanvas?: (canvas: HTMLCanvasElement) => void;
}

function defaultDisposeCanvas(canvas: HTMLCanvasElement): void {
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // Ignore detached canvas errors
  }
}

/**
 * Warm Multi-Volume PDF Document & Page Bitmap LRU Pool.
 *
 * Keeps the 2–3 most recently read textbooks resident in memory along with a tightly
 * bounded LRU of rendered page bitmaps so switching tabs between reference volumes
 * (e.g. Miller's ↔ Stoelting ↔ Morgan & Mikhail) completes in <50ms with zero reload
 * flicker, while strictly capping GPU & WebView RAM via deterministic eviction.
 */
export class PdfDocumentPool<TDoc = PDFDocumentProxy> {
  private readonly maxHandles: number;
  private readonly maxBitmapsPerBook: number;
  private readonly disposeCanvas: (canvas: HTMLCanvasElement) => void;
  private readonly entries = new Map<string, WarmPdfDocumentEntry<TDoc>>();
  private readonly inFlight = new Map<string, Promise<WarmPdfDocumentEntry<TDoc>>>();

  constructor(options?: PdfDocumentPoolOptions) {
    const mobile = typeof window !== 'undefined' && isNativeAndroid();
    this.maxHandles = Math.max(1, options?.maxHandles ?? (mobile ? 2 : 3));
    this.maxBitmapsPerBook = Math.max(2, options?.maxBitmapsPerBook ?? (mobile ? 5 : 8));
    this.disposeCanvas = options?.onDisposeCanvas ?? defaultDisposeCanvas;
  }

  public getMaxHandles(): number {
    return this.maxHandles;
  }

  public getMaxBitmapsPerBook(): number {
    return this.maxBitmapsPerBook;
  }

  public getWarmBookIds(): string[] {
    return Array.from(this.entries.keys());
  }

  public getEntry(bookId: string): WarmPdfDocumentEntry<TDoc> | null {
    const entry = this.entries.get(bookId) ?? null;
    if (entry) {
      entry.lastUsedAt = Date.now();
      // Promote to MRU position in Map iteration order
      this.entries.delete(bookId);
      this.entries.set(bookId, entry);
    }
    return entry;
  }

  public async acquire(
    bookId: string,
    sourceKey: string,
    opener: () => Promise<{ pdfDoc: TDoc; destroy: () => Promise<void> }>
  ): Promise<WarmPdfDocumentEntry<TDoc>> {
    const existing = this.entries.get(bookId);
    if (existing) {
      if (existing.sourceKey === sourceKey) {
        existing.lastUsedAt = Date.now();
        this.entries.delete(bookId);
        this.entries.set(bookId, existing);
        return existing;
      }
      // Underlying PDF file changed (e.g., relinked or saved annotations): evict stale handle first
      await this.release(bookId);
    }

    const inflightKey = `${bookId}::${sourceKey}`;
    const pending = this.inFlight.get(inflightKey);
    if (pending) {
      return pending;
    }

    const promise = (async () => {
      const opened = await opener();
      const now = Date.now();
      const entry: WarmPdfDocumentEntry<TDoc> = {
        bookId,
        sourceKey,
        pdfDoc: opened.pdfDoc,
        destroy: opened.destroy,
        openedAt: now,
        lastUsedAt: now,
        bitmapCache: new Map<number, WarmPageBitmapEntry>(),
      };

      // Evict LRU handles if adding this book exceeds capacity
      while (this.entries.size >= this.maxHandles) {
        const oldestBookId = this.entries.keys().next().value;
        if (oldestBookId === undefined || oldestBookId === bookId) break;
        await this.release(oldestBookId);
      }

      this.entries.set(bookId, entry);
      return entry;
    })().finally(() => {
      this.inFlight.delete(inflightKey);
    });

    this.inFlight.set(inflightKey, promise);
    return promise;
  }

  public getCachedBitmap(
    bookId: string,
    pageNumber: number,
    geometryKey?: string
  ): WarmPageBitmapEntry | null {
    const entry = this.entries.get(bookId);
    if (!entry) return null;
    const hit = entry.bitmapCache.get(pageNumber);
    if (!hit) return null;
    if (geometryKey && hit.geometryKey !== geometryKey) {
      return null;
    }
    if (hit.canvas.width === 0 || hit.canvas.height === 0) {
      entry.bitmapCache.delete(pageNumber);
      return null;
    }
    // Promote page to MRU
    entry.bitmapCache.delete(pageNumber);
    entry.bitmapCache.set(pageNumber, hit);
    return hit;
  }

  public putCachedBitmap(bookId: string, bitmap: WarmPageBitmapEntry): void {
    const entry = this.entries.get(bookId);
    if (!entry) {
      this.disposeCanvas(bitmap.canvas);
      return;
    }
    const existing = entry.bitmapCache.get(bitmap.pageNumber);
    if (existing && existing.canvas !== bitmap.canvas) {
      this.disposeCanvas(existing.canvas);
    }
    entry.bitmapCache.delete(bitmap.pageNumber);
    entry.bitmapCache.set(bitmap.pageNumber, bitmap);

    while (entry.bitmapCache.size > this.maxBitmapsPerBook) {
      const oldestPage = entry.bitmapCache.keys().next().value;
      if (oldestPage === undefined) break;
      const evicted = entry.bitmapCache.get(oldestPage);
      entry.bitmapCache.delete(oldestPage);
      if (evicted) {
        this.disposeCanvas(evicted.canvas);
      }
    }
  }

  public clearBitmapsForBook(bookId: string): void {
    const entry = this.entries.get(bookId);
    if (!entry) return;
    for (const bmp of entry.bitmapCache.values()) {
      this.disposeCanvas(bmp.canvas);
    }
    entry.bitmapCache.clear();
  }

  public setBookAspectRatio(bookId: string, aspectRatio: number): void {
    const entry = this.entries.get(bookId);
    if (entry && Number.isFinite(aspectRatio) && aspectRatio > 0.3 && aspectRatio < 3.5) {
      entry.defaultAspectRatio = aspectRatio;
    }
  }

  public getBookAspectRatio(bookId: string): number | undefined {
    return this.entries.get(bookId)?.defaultAspectRatio;
  }

  public async release(bookId: string): Promise<void> {
    const entry = this.entries.get(bookId);
    if (!entry) return;
    this.entries.delete(bookId);
    for (const bmp of entry.bitmapCache.values()) {
      this.disposeCanvas(bmp.canvas);
    }
    entry.bitmapCache.clear();
    try {
      await entry.destroy();
    } catch {
      // Ignore destroy errors on already-closed workers
    }
  }

  /**
   * Keeps only the specified active book warm and releases all other cached handles
   * (useful when leaving the reader or on memory pressure).
   */
  public async releaseInactive(keepBookId?: string | null): Promise<void> {
    const toDrop = Array.from(this.entries.keys()).filter((id) => id !== keepBookId);
    for (const id of toDrop) {
      await this.release(id);
    }
  }

  public async clearAll(): Promise<void> {
    await this.releaseInactive(null);
  }
}

export const sharedPdfDocumentPool = new PdfDocumentPool<PDFDocumentProxy>();
