import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeNativeRenderTargetWidth,
  getPdfEnginePreference,
  PDF_ENGINE_PREF_STORAGE_KEY,
  probeNativePdfAvailability,
  quantizeNativePixelWidth,
  resetNativePdfProbeCacheForTest,
  resolveActivePdfEngineMode,
  setPdfEnginePreference,
} from './pdfEngineAdapter';

describe('pdfEngineAdapter', () => {
  beforeEach(() => {
    resetNativePdfProbeCacheForTest();
  });

  it('resolves native Android PdfRenderer only when native runtime, plugin, SAF URI, and preference align', () => {
    assert.equal(
      resolveActivePdfEngineMode({
        nativeAndroidRuntime: true,
        nativePluginReady: true,
        hasNativeSafUri: true,
        preference: 'auto',
      }),
      'native-android-pdfrenderer'
    );

    assert.equal(
      resolveActivePdfEngineMode({
        nativeAndroidRuntime: false,
        nativePluginReady: true,
        hasNativeSafUri: true,
        preference: 'auto',
      }),
      'web-pdfjs'
    );

    assert.equal(
      resolveActivePdfEngineMode({
        nativeAndroidRuntime: true,
        nativePluginReady: false,
        hasNativeSafUri: true,
        preference: 'auto',
      }),
      'web-pdfjs'
    );

    assert.equal(
      resolveActivePdfEngineMode({
        nativeAndroidRuntime: true,
        nativePluginReady: true,
        hasNativeSafUri: false,
        preference: 'auto',
      }),
      'web-pdfjs'
    );

    assert.equal(
      resolveActivePdfEngineMode({
        nativeAndroidRuntime: true,
        nativePluginReady: true,
        hasNativeSafUri: true,
        preference: 'web',
      }),
      'web-pdfjs'
    );
  });

  it('computes bounded native pixel widths for preview and crisp modes across DPR values', () => {
    const crisp = computeNativeRenderTargetWidth({
      viewportWidthCss: 800,
      viewportHeightCss: 1050,
      devicePixelRatio: 3,
      isPreview: false,
    });
    const preview = computeNativeRenderTargetWidth({
      viewportWidthCss: 800,
      viewportHeightCss: 1050,
      devicePixelRatio: 3,
      isPreview: true,
    });

    assert.ok(crisp.pixelWidth > preview.pixelWidth);
    assert.ok(crisp.pixelWidth <= 2800);
    assert.ok(preview.pixelWidth >= 160);
  });

  it('persists and sanitizes PDF engine preferences cleanly', () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    assert.equal(getPdfEnginePreference(mockStorage), 'auto');
    setPdfEnginePreference('web', mockStorage);
    assert.equal(getPdfEnginePreference(mockStorage), 'web');

    store.set(PDF_ENGINE_PREF_STORAGE_KEY, 'unknown-engine');
    assert.equal(getPdfEnginePreference(mockStorage), 'auto');
  });

  it('probes NativePdfPlugin safely and falls back cleanly on Web or older APKs', async () => {
    const webRes = await probeNativePdfAvailability(
      true,
      { ping: async () => ({ available: true, engine: 'native-android-pdfrenderer', maxOpenDocs: 3 }) },
      () => false
    );
    assert.equal(webRes, null);

    const errRes = await probeNativePdfAvailability(
      true,
      {
        ping: async () => {
          throw new Error('Plugin not implemented');
        },
      },
      () => true
    );
    assert.equal(errRes, null);

    const okRes = await probeNativePdfAvailability(
      true,
      { ping: async () => ({ available: true, engine: 'native-android-pdfrenderer', maxOpenDocs: 3 }) },
      () => true
    );
    assert.equal(okRes?.available, true);
    assert.equal(okRes?.engine, 'native-android-pdfrenderer');
  });

  it('quantizes native pixel widths into bounded 64px buckets for WebP disk cache reuse', () => {
    assert.equal(quantizeNativePixelWidth(1437), 1408);
    assert.equal(quantizeNativePixelWidth(1450), 1472);
    assert.equal(quantizeNativePixelWidth(50), 160);
    assert.equal(quantizeNativePixelWidth(5000), 2800);
  });
});
