import { Capacitor, registerPlugin } from '@capacitor/core';
import { isNativeAndroid } from './nativeSafBridge';
import { computeSafeCanvasDpr } from './pdfZoom';

export type PdfEngineMode = 'native-android-pdfrenderer' | 'web-pdfjs';
export type PdfEnginePreference = 'auto' | 'native' | 'web';

export interface NativePdfPingResult {
  available: boolean;
  engine: 'native-android-pdfrenderer';
  maxOpenDocs: number;
  cacheDir?: string;
}

export interface NativePdfRenderResult {
  filePath: string;
  pageNumber: number;
  pixelWidth: number;
  pixelHeight: number;
  pdfWidthPts: number;
  pdfHeightPts: number;
  cacheHit: boolean;
  elapsedMs: number;
}

export interface NativePdfStatsResult {
  openDocsCount: number;
  cachedFilesCount: number;
  cachedBytes: number;
}

export interface NativePdfPluginInterface {
  ping(): Promise<NativePdfPingResult>;
  openDocument(options: { uri: string }): Promise<{ uri: string; pageCount: number }>;
  renderPage(options: {
    uri: string;
    pageNumber: number;
    pixelWidth: number;
    isPreview?: boolean;
  }): Promise<NativePdfRenderResult>;
  prerenderPages(options: {
    uri: string;
    centerPage: number;
    radius?: number;
    pixelWidth: number;
  }): Promise<{ queued: boolean }>;
  closeDocument(options: { uri: string }): Promise<{ closed: boolean }>;
  clearCache(): Promise<{ clearedBytes: number }>;
  getStats(): Promise<NativePdfStatsResult>;
}

export const NativePdfPlugin = registerPlugin<NativePdfPluginInterface>('NativePdf');

export const PDF_ENGINE_PREF_STORAGE_KEY = 'vade_pdf_engine_pref_v1';

let cachedAvailability: Promise<NativePdfPingResult | null> | null = null;
let cachedNativeReadySync: boolean | null = null;

export function getPdfEnginePreference(storage?: Pick<Storage, 'getItem'>): PdfEnginePreference {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    const val = store?.getItem(PDF_ENGINE_PREF_STORAGE_KEY);
    if (val === 'native' || val === 'web' || val === 'auto') {
      return val;
    }
    return 'auto';
  } catch {
    return 'auto';
  }
}

export function setPdfEnginePreference(
  pref: PdfEnginePreference,
  storage?: Pick<Storage, 'setItem'>
): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    store?.setItem(PDF_ENGINE_PREF_STORAGE_KEY, pref);
  } catch {
    // Ignore storage quota / private mode restrictions
  }
}

/**
 * Pure engine selector resolving whether native PdfRenderer or web pdf.js should rasterize PDF pages.
 */
export function resolveActivePdfEngineMode(params: {
  nativeAndroidRuntime: boolean;
  nativePluginReady: boolean;
  hasNativeSafUri: boolean;
  preference: PdfEnginePreference;
}): PdfEngineMode {
  if (params.preference === 'web') return 'web-pdfjs';
  if (!params.nativeAndroidRuntime || !params.nativePluginReady || !params.hasNativeSafUri) {
    return 'web-pdfjs';
  }
  return 'native-android-pdfrenderer';
}

export function quantizeNativePixelWidth(rawPixelWidth: number, bucketPx = 64): number {
  if (!Number.isFinite(rawPixelWidth) || rawPixelWidth <= 160) return 160;
  if (rawPixelWidth >= 2800) return 2800;
  const quantized = Math.round(rawPixelWidth / bucketPx) * bucketPx;
  return Math.max(160, Math.min(2800, quantized));
}

/**
 * Computes bounded pixel render width for native bitmap rasterization honoring device DPR
 * and memory pixel budget, quantized cleanly to reuse cached WebP renders across zooms.
 */
export function computeNativeRenderTargetWidth(params: {
  viewportWidthCss: number;
  viewportHeightCss: number;
  devicePixelRatio: number;
  isPreview?: boolean;
}): { pixelWidth: number; dpr: number } {
  const safeCssW = Math.max(120, params.viewportWidthCss);
  const safeCssH = Math.max(120, params.viewportHeightCss);
  const dpr = computeSafeCanvasDpr(safeCssW, safeCssH, params.devicePixelRatio, 5_500_000, {
    preview: params.isPreview,
    maxDpr: 2.0,
  });
  const pixelWidth = quantizeNativePixelWidth(safeCssW * dpr, 64);
  return { pixelWidth, dpr };
}

/**
 * Probes once whether the native Android `NativePdfPlugin` is compiled and ready in this APK.
 * Returns `null` cleanly on Web/PWA or older APKs without throwing.
 */
export async function probeNativePdfAvailability(
  forceRefresh = false,
  plugin: Pick<NativePdfPluginInterface, 'ping'> = NativePdfPlugin,
  isAndroidFn: () => boolean = isNativeAndroid
): Promise<NativePdfPingResult | null> {
  if (!isAndroidFn()) {
    cachedNativeReadySync = false;
    return null;
  }
  if (!forceRefresh && cachedAvailability) {
    return cachedAvailability;
  }

  cachedAvailability = (async () => {
    try {
      const res = await plugin.ping();
      if (res && res.available) {
        cachedNativeReadySync = true;
        return res;
      }
      cachedNativeReadySync = false;
      return null;
    } catch {
      cachedNativeReadySync = false;
      return null;
    }
  })();

  return cachedAvailability;
}

export function isNativePdfReadySync(): boolean {
  return cachedNativeReadySync === true;
}

export function resetNativePdfProbeCacheForTest(): void {
  cachedAvailability = null;
  cachedNativeReadySync = null;
}

function loadDecodedImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = async () => {
      try {
        if (typeof img.decode === 'function') {
          await img.decode();
        }
      } catch {
        // Fallback to onload bitmap readiness
      }
      resolve(img);
    };
    img.onerror = () => reject(new Error('Failed to decode native PDF page image'));
    img.src = src;
  });
}

export interface RenderedNativeCanvasResult {
  pixelWidth: number;
  pixelHeight: number;
  pdfWidthPts: number;
  pdfHeightPts: number;
  cacheHit: boolean;
  elapsedMs: number;
}

/**
 * Rasterizes a single PDF page natively via Android PdfRenderer into a zero-Base64 WebP asset
 * and blits it onto `targetCanvas`. Returns `null` cleanly if native rendering is disabled,
 * unsupported, missing SAF URI, or fails—allowing transparent fallback to `pdf.js`.
 */
export async function renderNativePdfPageToCanvas(params: {
  nativeSafUri?: string;
  pageNumber: number;
  targetWidthCss: number;
  estAspectRatio: number;
  isPreview?: boolean;
  targetCanvas: HTMLCanvasElement;
  signal?: AbortSignal;
}): Promise<RenderedNativeCanvasResult | null> {
  const { nativeSafUri, pageNumber, targetWidthCss, estAspectRatio, isPreview, targetCanvas, signal } =
    params;

  if (!nativeSafUri || !isNativeAndroid()) return null;
  if (getPdfEnginePreference() === 'web') return null;

  const probe = await probeNativePdfAvailability();
  if (!probe || signal?.aborted) return null;

  const estCssH = Math.max(120, targetWidthCss * Math.max(0.5, Math.min(2.4, estAspectRatio)));
  const { pixelWidth } = computeNativeRenderTargetWidth({
    viewportWidthCss: targetWidthCss,
    viewportHeightCss: estCssH,
    devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    isPreview,
  });

  try {
    const rendered = await NativePdfPlugin.renderPage({
      uri: nativeSafUri,
      pageNumber,
      pixelWidth,
      isPreview,
    });
    if (signal?.aborted || !rendered?.filePath) return null;

    const srcUrl = Capacitor.convertFileSrc(rendered.filePath);
    const img = await loadDecodedImage(srcUrl);
    if (signal?.aborted) return null;

    targetCanvas.width = rendered.pixelWidth;
    targetCanvas.height = rendered.pixelHeight;
    const ctx = targetCanvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, rendered.pixelWidth, rendered.pixelHeight);
    ctx.drawImage(img, 0, 0, rendered.pixelWidth, rendered.pixelHeight);

    return {
      pixelWidth: rendered.pixelWidth,
      pixelHeight: rendered.pixelHeight,
      pdfWidthPts: rendered.pdfWidthPts,
      pdfHeightPts: rendered.pdfHeightPts,
      cacheHit: rendered.cacheHit,
      elapsedMs: rendered.elapsedMs,
    };
  } catch {
    return null;
  }
}

export function triggerNativePdfPrerender(params: {
  nativeSafUri?: string;
  centerPage: number;
  radius?: number;
  targetWidthCss: number;
  estAspectRatio: number;
}): void {
  if (!params.nativeSafUri || !isNativeAndroid()) return;
  if (getPdfEnginePreference() === 'web' || !isNativePdfReadySync()) return;

  const estCssH = Math.max(
    120,
    params.targetWidthCss * Math.max(0.5, Math.min(2.4, params.estAspectRatio))
  );
  const { pixelWidth } = computeNativeRenderTargetWidth({
    viewportWidthCss: params.targetWidthCss,
    viewportHeightCss: estCssH,
    devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    isPreview: false,
  });

  void NativePdfPlugin.prerenderPages({
    uri: params.nativeSafUri,
    centerPage: params.centerPage,
    radius: params.radius ?? 1,
    pixelWidth,
  }).catch(() => {});
}
