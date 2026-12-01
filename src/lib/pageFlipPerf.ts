/**
 * Lightweight dev-only / opt-in diagnostics for PDF page-flip performance profiling
 * on Android WebView and desktop browsers.
 *
 * Toggle at runtime from Chrome DevTools / WebView Remote Inspector via:
 *   window.__VADE_PAGE_FLIP_DEBUG__ = true
 * or persistently via:
 *   localStorage.setItem('vade_page_flip_debug', '1')
 */

export interface PageFlipTimingBreakdown {
  pageNumber: number;
  cacheHit: boolean;
  rapidFlip: boolean;
  dpr: number;
  reactCommitMs: number;
  pdfGetPageMs: number;
  canvasRenderMs: number;
  textLayerMs: number;
  activeCacheCount: number;
}

declare global {
  interface Window {
    __VADE_PAGE_FLIP_DEBUG__?: boolean;
    __VADE_LAST_PAGE_FLIP_METRICS__?: PageFlipTimingBreakdown;
  }
}

export function isPageFlipDebugEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.__VADE_PAGE_FLIP_DEBUG__ === true) return true;
  if (window.__VADE_PAGE_FLIP_DEBUG__ === false) return false;
  try {
    if (localStorage.getItem('vade_page_flip_debug') === '1') return true;
  } catch {
    // Ignore storage access restrictions
  }
  return false;
}

export function nowPerfMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function logPageFlipTiming(metrics: PageFlipTimingBreakdown): void {
  if (typeof window !== 'undefined') {
    window.__VADE_LAST_PAGE_FLIP_METRICS__ = metrics;
  }
  if (!isPageFlipDebugEnabled()) return;
  const r = (n: number) => Number(n.toFixed(1));
  console.log(
    `[Vade PageFlip] p.${metrics.pageNumber} ` +
      `(${metrics.cacheHit ? 'CACHE' : metrics.rapidFlip ? 'PREVIEW' : 'FULL'} @${r(metrics.dpr)}x) ` +
      `reactCommitMs=${r(metrics.reactCommitMs)} ` +
      `pdfGetPageMs=${r(metrics.pdfGetPageMs)} ` +
      `canvasRenderMs=${r(metrics.canvasRenderMs)} ` +
      `textLayerMs=${r(metrics.textLayerMs)} ` +
      `activeCacheCount=${metrics.activeCacheCount}`
  );
}
