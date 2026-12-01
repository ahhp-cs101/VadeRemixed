/**
 * Vade v4.0 — Dedicated Clinical Intelligence Web Worker (Off Main UI Thread).
 *
 * Handles inverted BM25 search, typo-tolerant fuzzy vocabulary lookup, incremental
 * v3->v4 backfill from IndexedDB `page_text_index`, and deterministic Concept Dossier
 * synthesis completely off the UI thread so scrolling and reading stay 60-120 FPS.
 */

import '../polyfills';
import { IdbInvertedBackend } from '../lib/idbInvertedBackend';
import type { IndexedPageTextEntry } from '../lib/searchIndexEngine';
import type { IntelligenceEngineStatus } from '../lib/invertedSearchEngine';

import type { ClinicalConceptDefinition } from '../lib/clinicalOntology';

export type WorkerRpcMethod =
  | 'syncBackfill'
  | 'indexPagesBatch'
  | 'removeBook'
  | 'clearAll'
  | 'searchBM25'
  | 'autocomplete'
  | 'getConceptDossier'
  | 'syncDynamicConcepts'
  | 'getStatus';

export interface WorkerRpcRequest {
  id: number;
  method: WorkerRpcMethod;
  payload?: unknown;
}

export interface WorkerRpcResponse {
  id?: number;
  type: 'result' | 'error' | 'status';
  result?: unknown;
  error?: string;
  status?: IntelligenceEngineStatus;
}

const backend = new IdbInvertedBackend('worker-idb-bm25', (status) => {
  const msg: WorkerRpcResponse = { type: 'status', status };
  self.postMessage(msg);
});

self.onmessage = async (event: MessageEvent<WorkerRpcRequest>) => {
  const req = event.data;
  if (!req || typeof req.id !== 'number') return;

  try {
    let result: unknown;
    switch (req.method) {
      case 'syncBackfill': {
        const p = req.payload as { books: Array<{ id: string; title: string }> };
        result = await backend.syncBackfill(p?.books ?? []);
        break;
      }
      case 'indexPagesBatch': {
        const p = req.payload as {
          bookId: string;
          bookTitle: string;
          entries: IndexedPageTextEntry[];
        };
        await backend.indexPagesBatch(p.bookId, p.bookTitle, p.entries);
        result = true;
        break;
      }
      case 'removeBook': {
        const p = req.payload as { bookId: string };
        await backend.removeBook(p.bookId);
        result = true;
        break;
      }
      case 'clearAll': {
        await backend.clearAll();
        result = true;
        break;
      }
      case 'searchBM25': {
        const p = req.payload as Parameters<IdbInvertedBackend['searchBM25']>[0];
        result = await backend.searchBM25(p);
        break;
      }
      case 'autocomplete': {
        const p = req.payload as { prefix: string; limit?: number };
        result = await backend.autocomplete(p.prefix, p.limit);
        break;
      }
      case 'getConceptDossier': {
        const p = req.payload as Parameters<IdbInvertedBackend['getConceptDossier']>[0];
        result = await backend.getConceptDossier(p);
        break;
      }
      case 'syncDynamicConcepts': {
        const p = req.payload as { concepts: ClinicalConceptDefinition[] };
        await backend.syncDynamicConcepts(p?.concepts ?? []);
        result = true;
        break;
      }
      case 'getStatus': {
        result = await backend.getStatus();
        break;
      }
      default:
        throw new Error(`Unknown intelligence worker method: ${String(req.method)}`);
    }

    const msg: WorkerRpcResponse = { id: req.id, type: 'result', result };
    self.postMessage(msg);
  } catch (err) {
    const msg: WorkerRpcResponse = {
      id: req.id,
      type: 'error',
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(msg);
  }
};
