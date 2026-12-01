/**
 * Vade v4.1 — Hybrid Intelligence Engine Client.
 *
 * Transparently routes all search, autocomplete, backfill, and Concept Dossier queries
 * through the highest-performance local backend available on the current platform:
 *  1. Native Android SQLite FTS5 (`native-sqlite-fts5`) via `NativeSearchPlugin` (<5ms, zero WebView RAM)
 *  2. Dedicated Intelligence Web Worker (`worker-idb-bm25`) on Web / Desktop / PWA / older APKs (<25ms)
 *  3. In-process IndexedDB BM25 (`main-idb-bm25`) fallback if Workers are unavailable
 */

import {
  setDynamicClinicalConcepts,
  type ClinicalConceptDefinition,
} from './clinicalOntology';
import { IdbInvertedBackend } from './idbInvertedBackend';
import type {
  AutocompleteSuggestion,
  Bm25SearchResponse,
  ConceptDossier,
  IntelligenceEngineStatus,
  SearchBackendAdapter,
} from './invertedSearchEngine';
import type { IndexedPageTextEntry } from './searchIndexEngine';
import { probeNativeSearchAvailability } from './nativeSearchBridge';
import { NativeSqliteBackend } from './nativeSqliteBackend';
import type {
  WorkerRpcMethod,
  WorkerRpcRequest,
  WorkerRpcResponse,
} from '../workers/intelligenceWorker';

type StatusListener = (status: IntelligenceEngineStatus) => void;
export type SearchBackendId = 'worker-idb-bm25' | 'main-idb-bm25' | 'native-sqlite-fts5';

/**
 * Pure backend-selection helper (unit-tested) so Android / Web routing is deterministic.
 */
export function resolveSearchBackendChoice(params: {
  isAndroidNative: boolean;
  nativePluginAvailable: boolean;
  hasWebWorker: boolean;
}): SearchBackendId {
  if (params.isAndroidNative && params.nativePluginAvailable) {
    return 'native-sqlite-fts5';
  }
  return params.hasWebWorker ? 'worker-idb-bm25' : 'main-idb-bm25';
}

class IntelligenceEngineClient implements SearchBackendAdapter {
  private nativeBackend: NativeSqliteBackend | null = null;
  private worker: Worker | null = null;
  private fallback: IdbInvertedBackend | null = null;
  private initPromise: Promise<void> | null = null;

  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();
  private statusListeners = new Set<StatusListener>();
  private lastStatus: IntelligenceEngineStatus | null = null;
  private lastDynamicConcepts: ClinicalConceptDefinition[] = [];

  public get backendId(): SearchBackendId {
    if (this.nativeBackend) return 'native-sqlite-fts5';
    return this.worker ? 'worker-idb-bm25' : 'main-idb-bm25';
  }

  private broadcastStatus(status: IntelligenceEngineStatus): void {
    this.lastStatus = status;
    for (const listener of this.statusListeners) {
      listener(status);
    }
  }

  private async ensureReady(): Promise<void> {
    if (this.nativeBackend || this.worker || this.fallback) return;
    if (this.initPromise) {
      await this.initPromise;
      return;
    }

    this.initPromise = (async () => {
      // 1. Prefer Native Android SQLite FTS5 when available on Android Capacitor runtime
      try {
        const nativePing = await probeNativeSearchAvailability();
        if (nativePing?.available) {
          this.nativeBackend = new NativeSqliteBackend({
            ftsModule: nativePing.ftsModule,
            onStatus: (status) => this.broadcastStatus(status),
          });
          return;
        }
      } catch {
        // Fall through cleanly to Web Worker BM25
      }

      // 2. Dedicated Web Worker BM25 (Web, Desktop, PWA, or older Android APKs)
      if (typeof Worker !== 'undefined' && typeof indexedDB !== 'undefined') {
        try {
          const w = new Worker(new URL('../workers/intelligenceWorker.ts', import.meta.url), {
            type: 'module',
          });
          w.onmessage = (event: MessageEvent<WorkerRpcResponse>) => {
            const msg = event.data;
            if (!msg) return;
            if (msg.type === 'status' && msg.status) {
              this.broadcastStatus(msg.status);
              return;
            }
            if (typeof msg.id === 'number') {
              const entry = this.pending.get(msg.id);
              if (!entry) return;
              this.pending.delete(msg.id);
              if (msg.type === 'result') {
                entry.resolve(msg.result);
              } else {
                entry.reject(new Error(msg.error || 'Intelligence worker RPC failed'));
              }
            }
          };
          w.onerror = () => {
            for (const entry of this.pending.values()) {
              entry.reject(new Error('Intelligence worker terminated unexpectedly'));
            }
            this.pending.clear();
            try {
              w.terminate();
            } catch {
              // ignore
            }
            this.worker = null;
            this.initFallback();
          };
          this.worker = w;
          if (this.lastDynamicConcepts.length > 0) {
            void this.callWorker<boolean>('syncDynamicConcepts', {
              concepts: this.lastDynamicConcepts,
            }).catch(() => {});
          }
          return;
        } catch {
          // Fall through to in-process fallback
        }
      }

      // 3. In-process IndexedDB BM25 fallback
      this.initFallback();
    })();

    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private initFallback(): void {
    if (this.fallback) return;
    this.fallback = new IdbInvertedBackend('main-idb-bm25', (status) => {
      this.broadcastStatus(status);
    });
    if (this.lastDynamicConcepts.length > 0) {
      void this.fallback.syncDynamicConcepts(this.lastDynamicConcepts);
    }
  }

  private callWorker<T>(method: WorkerRpcMethod, payload?: unknown): Promise<T> {
    if (!this.worker) {
      return Promise.reject(new Error('Worker not available'));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
      });
      const req: WorkerRpcRequest = { id, method, payload };
      this.worker!.postMessage(req);
    });
  }

  public subscribeStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    if (this.lastStatus) {
      listener(this.lastStatus);
    }
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  public async syncBackfill(
    books: Array<{ id: string; title: string }>
  ): Promise<IntelligenceEngineStatus> {
    await this.ensureReady();
    if (this.nativeBackend) return this.nativeBackend.syncBackfill(books);
    if (this.worker) return this.callWorker<IntelligenceEngineStatus>('syncBackfill', { books });
    return this.fallback!.syncBackfill(books);
  }

  public async indexPagesBatch(
    bookId: string,
    bookTitle: string,
    entries: IndexedPageTextEntry[]
  ): Promise<void> {
    await this.ensureReady();
    if (this.nativeBackend) {
      await this.nativeBackend.indexPagesBatch(bookId, bookTitle, entries);
      return;
    }
    if (this.worker) {
      await this.callWorker<boolean>('indexPagesBatch', { bookId, bookTitle, entries });
      return;
    }
    await this.fallback!.indexPagesBatch(bookId, bookTitle, entries);
  }

  public async removeBook(bookId: string): Promise<void> {
    await this.ensureReady();
    if (this.nativeBackend) {
      await this.nativeBackend.removeBook(bookId);
      return;
    }
    if (this.worker) {
      await this.callWorker<boolean>('removeBook', { bookId });
      return;
    }
    await this.fallback!.removeBook(bookId);
  }

  public async clearAll(): Promise<void> {
    await this.ensureReady();
    if (this.nativeBackend) {
      await this.nativeBackend.clearAll();
      return;
    }
    if (this.worker) {
      await this.callWorker<boolean>('clearAll');
      return;
    }
    await this.fallback!.clearAll();
  }

  public async searchBM25(params: {
    query: string;
    books: Array<{ id: string; title: string }>;
    scopeBookIds?: string[];
    excludeBookId?: string;
    includeReferences?: boolean;
    limit?: number;
  }): Promise<Bm25SearchResponse> {
    await this.ensureReady();
    if (this.nativeBackend) return this.nativeBackend.searchBM25(params);
    if (this.worker) return this.callWorker<Bm25SearchResponse>('searchBM25', params);
    return this.fallback!.searchBM25(params);
  }

  public async autocomplete(prefix: string, limit = 7): Promise<AutocompleteSuggestion[]> {
    await this.ensureReady();
    if (this.nativeBackend) return this.nativeBackend.autocomplete(prefix, limit);
    if (this.worker) return this.callWorker<AutocompleteSuggestion[]>('autocomplete', { prefix, limit });
    return this.fallback!.autocomplete(prefix, limit);
  }

  public async getConceptDossier(params: {
    queryOrConceptId: string;
    books: Array<{ id: string; title: string }>;
  }): Promise<ConceptDossier> {
    await this.ensureReady();
    if (this.nativeBackend) return this.nativeBackend.getConceptDossier(params);
    if (this.worker) return this.callWorker<ConceptDossier>('getConceptDossier', params);
    return this.fallback!.getConceptDossier(params);
  }

  public async syncDynamicConcepts(concepts: ClinicalConceptDefinition[]): Promise<void> {
    this.lastDynamicConcepts = concepts;
    setDynamicClinicalConcepts(concepts);
    await this.ensureReady();
    if (this.nativeBackend) {
      await this.nativeBackend.syncDynamicConcepts(concepts);
      return;
    }
    if (this.worker) {
      await this.callWorker<boolean>('syncDynamicConcepts', { concepts });
      return;
    }
    await this.fallback!.syncDynamicConcepts(concepts);
  }

  public async getStatus(): Promise<IntelligenceEngineStatus> {
    await this.ensureReady();
    const status = this.nativeBackend
      ? await this.nativeBackend.getStatus()
      : this.worker
        ? await this.callWorker<IntelligenceEngineStatus>('getStatus')
        : await this.fallback!.getStatus();
    this.lastStatus = status;
    return status;
  }
}

export const intelligenceEngine = new IntelligenceEngineClient();
