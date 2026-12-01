/**
 * Bounded LRU + adjacent-window pre-render cache for PDF pages.
 * Keeps strictly `[currentPage - radius .. currentPage + radius]` AND at most `maxEntries`
 * cached entries in memory for a given `(bookId, zoom, containerWidth)` render key, invoking
 * `onEvict` on discarded entries so offscreen canvases release GPU backing stores (`width = 0;
 * height = 0`) immediately on 1,000+ page textbooks in Android WebView.
 */
export class PagePrerenderCache<T> {
  private readonly radius: number;
  private readonly maxEntries: number;
  private readonly onEvict?: (entry: T) => void;
  private currentRenderKey: string | null = null;
  private entries = new Map<number, T>();

  constructor(options?: {
    radius?: number;
    maxEntries?: number;
    onEvict?: (entry: T) => void;
  }) {
    this.radius = Math.max(1, options?.radius ?? 1);
    this.maxEntries = Math.max(1, options?.maxEntries ?? this.radius * 2 + 1);
    this.onEvict = options?.onEvict;
  }

  getRenderKey(): string | null {
    return this.currentRenderKey;
  }

  /**
   * Invalidates all cached bitmaps whenever the book, zoom level, or target width changes.
   */
  ensureRenderKey(renderKey: string): void {
    if (this.currentRenderKey !== renderKey) {
      this.clear();
      this.currentRenderKey = renderKey;
    }
  }

  get(renderKey: string, pageNumber: number): T | undefined {
    if (this.currentRenderKey !== renderKey) return undefined;
    const entry = this.entries.get(pageNumber);
    if (entry !== undefined) {
      // Promote to MRU position in Map iteration order
      this.entries.delete(pageNumber);
      this.entries.set(pageNumber, entry);
    }
    return entry;
  }

  has(renderKey: string, pageNumber: number): boolean {
    return this.currentRenderKey === renderKey && this.entries.has(pageNumber);
  }

  set(renderKey: string, pageNumber: number, value: T, anchorPage: number): void {
    this.ensureRenderKey(renderKey);
    const existing = this.entries.get(pageNumber);
    if (existing !== undefined) {
      this.entries.delete(pageNumber);
      if (existing !== value) {
        this.onEvict?.(existing);
      }
    }
    this.entries.set(pageNumber, value);
    this.pruneAround(anchorPage);
    this.enforceMaxEntries(anchorPage);
  }

  /**
   * Evicts any pages outside `[anchorPage - radius, anchorPage + radius]`.
   */
  pruneAround(anchorPage: number): number[] {
    const evicted: number[] = [];
    for (const [page, entry] of Array.from(this.entries.entries())) {
      if (Math.abs(page - anchorPage) > this.radius) {
        this.entries.delete(page);
        this.onEvict?.(entry);
        evicted.push(page);
      }
    }
    return evicted;
  }

  /**
   * Strictly enforces `maxEntries` using LRU order, never evicting `anchorPage` if avoidable.
   */
  private enforceMaxEntries(anchorPage: number): void {
    if (this.entries.size <= this.maxEntries) return;
    for (const [page, entry] of Array.from(this.entries.entries())) {
      if (this.entries.size <= this.maxEntries) break;
      if (page === anchorPage && this.entries.size > 1) continue;
      this.entries.delete(page);
      this.onEvict?.(entry);
    }
  }

  /**
   * Returns adjacent page numbers (forward first, then backward) that are not yet cached.
   */
  getAdjacentTargetsToPrerender(
    renderKey: string,
    currentPage: number,
    totalPages: number
  ): number[] {
    if (this.currentRenderKey !== renderKey) return [];
    const targets: number[] = [];
    for (let offset = 1; offset <= this.radius; offset++) {
      const next = currentPage + offset;
      if (next <= totalPages && !this.entries.has(next)) {
        targets.push(next);
      }
      const prev = currentPage - offset;
      if (prev >= 1 && !this.entries.has(prev)) {
        targets.push(prev);
      }
    }
    return targets;
  }

  getCachedPages(renderKey: string): number[] {
    if (this.currentRenderKey !== renderKey) return [];
    return Array.from(this.entries.keys()).sort((a, b) => a - b);
  }

  size(): number {
    return this.entries.size;
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      this.onEvict?.(entry);
    }
    this.entries.clear();
  }
}
