import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { isNativeAndroid } from './nativeSafBridge';

export interface NativeSearchPingResult {
  available: boolean;
  ftsModule: 'fts5' | 'fts4';
  foregroundServiceSupported: boolean;
}

export interface NativeSearchStatsResult {
  ftsModule: 'fts5' | 'fts4';
  tokenizedPages: number;
  uniqueTerms: number;
  extractedFacts: number;
  indexedBooksCount: number;
  bookCounts: Record<string, number>;
  foregroundIndexingActive?: boolean;
}

export interface NativePageUpsertItem {
  pageNumber: number;
  rawText: string;
  canonicalText: string;
  headingText: string;
  isReferencePage: boolean;
  hasDose: boolean;
  hasThreshold: boolean;
  hasRedFlag: boolean;
  docLength: number;
  vocabTermsText?: string;
}

export interface NativeFactUpsertItem {
  id: string;
  bookTitle: string;
  pageNumber: number;
  kind: string;
  sentence: string;
  highlightValue: string | null;
  route: string | null;
  score: number;
  measureJson: string | null;
  conceptTermsJson: string;
  conceptIdsJson: string;
  conceptIds: string[];
}

export interface NativeVocabDeltaItem {
  term: string;
  delta: number;
}

export interface NativeFtsHitRow {
  bookId: string;
  bookTitle: string;
  pageNumber: number;
  rawText: string;
  isReferencePage: boolean;
  hasDose: boolean;
  hasThreshold: boolean;
  hasRedFlag: boolean;
  score: number;
}

export interface NativeFtsSearchResult {
  hits: NativeFtsHitRow[];
  totalMatchedDocs: number;
  latencyMs: number;
  ftsModule: 'fts5' | 'fts4';
}

export interface NativeVocabTermRow {
  term: string;
  df: number;
}

export interface NativeFactRow {
  id: string;
  bookId: string;
  bookTitle: string;
  pageNumber: number;
  kind: string;
  sentence: string;
  highlightValue?: string | null;
  route?: string | null;
  score: number;
  measureJson?: string | null;
  conceptTermsJson?: string;
  conceptIdsJson?: string;
}

export interface NativeSearchPluginInterface {
  ping(): Promise<NativeSearchPingResult>;
  getStats(): Promise<NativeSearchStatsResult>;
  getBookPageNumbers?(options: { bookId: string }): Promise<{ pageNumbers: number[] }>;
  upsertPagesBatch(options: {
    bookId: string;
    bookTitle: string;
    pages: NativePageUpsertItem[];
    facts: NativeFactUpsertItem[];
    vocabDeltas: NativeVocabDeltaItem[];
  }): Promise<{ ok: boolean }>;
  searchFts(options: {
    ftsQuery: string;
    scopeBookIds?: string[];
    excludeBookId?: string;
    includeReferences?: boolean;
    limit?: number;
  }): Promise<NativeFtsSearchResult>;
  autocompleteTerms(options: {
    prefix: string;
    limit?: number;
  }): Promise<{ terms: NativeVocabTermRow[] }>;
  getFuzzyVocabCandidates(options: {
    token: string;
    maxLenDiff?: number;
    limit?: number;
  }): Promise<{ hasExact: boolean; candidates: NativeVocabTermRow[] }>;
  getConceptFacts(options: {
    conceptIds: string[];
    limit?: number;
  }): Promise<{ facts: NativeFactRow[] }>;
  removeBook(options: { bookId: string }): Promise<{ ok: boolean }>;
  clearAll(): Promise<{ ok: boolean }>;
  startForegroundIndexing(options: {
    title: string;
    subtitle: string;
    processed: number;
    total: number;
  }): Promise<{ started: boolean; reason?: string }>;
  updateForegroundIndexing(options: {
    title: string;
    subtitle: string;
    processed: number;
    total: number;
  }): Promise<void>;
  stopForegroundIndexing(): Promise<void>;
  addListener?(
    eventName: 'indexingCancelled',
    listenerFunc: (event: { source: string }) => void
  ): Promise<PluginListenerHandle>;
}

export const NativeSearchPlugin = registerPlugin<NativeSearchPluginInterface>('NativeSearch');

let cachedAvailability: Promise<NativeSearchPingResult | null> | null = null;
let lastForegroundUpdateAt = 0;
const FOREGROUND_UPDATE_THROTTLE_MS = 450;

/**
 * Probes once whether the native Android SQLite FTS5 Capacitor plugin is installed and ready.
 * Returns `null` immediately on Web / Desktop / PWA or older Android APK builds.
 */
export async function probeNativeSearchAvailability(
  forceRefresh = false
): Promise<NativeSearchPingResult | null> {
  if (!isNativeAndroid()) return null;
  if (!forceRefresh && cachedAvailability) {
    return cachedAvailability;
  }

  cachedAvailability = (async () => {
    try {
      const res = await NativeSearchPlugin.ping();
      if (res && res.available) {
        return res;
      }
      return null;
    } catch {
      return null;
    }
  })();

  return cachedAvailability;
}

export async function startNativeForegroundIndexing(params: {
  title: string;
  subtitle: string;
  processed: number;
  total: number;
}): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  try {
    lastForegroundUpdateAt = Date.now();
    const res = await NativeSearchPlugin.startForegroundIndexing(params);
    return Boolean(res?.started);
  } catch {
    return false;
  }
}

export async function updateNativeForegroundIndexing(
  params: {
    title: string;
    subtitle: string;
    processed: number;
    total: number;
  },
  force = false
): Promise<void> {
  if (!isNativeAndroid()) return;
  const now = Date.now();
  if (!force && now - lastForegroundUpdateAt < FOREGROUND_UPDATE_THROTTLE_MS) {
    return;
  }
  lastForegroundUpdateAt = now;
  try {
    await NativeSearchPlugin.updateForegroundIndexing(params);
  } catch {
    // Non-fatal on older builds
  }
}

export async function stopNativeForegroundIndexing(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await NativeSearchPlugin.stopForegroundIndexing();
  } catch {
    // Non-fatal
  }
}

/**
 * Listens for the native Android notification "Stop" action button during foreground indexing.
 */
export function subscribeNativeIndexingCancel(onCancel: () => void): () => void {
  if (!isNativeAndroid() || typeof NativeSearchPlugin.addListener !== 'function') {
    return () => {};
  }

  let disposed = false;
  let handle: PluginListenerHandle | null = null;

  void NativeSearchPlugin.addListener('indexingCancelled', () => {
    if (!disposed) onCancel();
  })
    .then((h) => {
      if (disposed) {
        void h.remove();
      } else {
        handle = h;
      }
    })
    .catch(() => {});

  return () => {
    disposed = true;
    if (handle) {
      void handle.remove();
      handle = null;
    }
  };
}
