import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JobAlertItem, TextbookMeta } from '../types/vade';
import {
  clearAllPageTextIndexes,
  getIndexedPagesForBook,
  savePageTextEntries,
} from '../lib/vadeStorage';
import {
  resolveTrailingFailedPages,
  sharedPageTextLruCache,
  type IndexedPageTextEntry,
} from '../lib/searchIndexEngine';
import {
  buildIndexingJobAlert,
  type BookIndexingFailure,
} from '../lib/jobResilience';
import { intelligenceEngine } from '../lib/intelligenceClient';
import type { IntelligenceEngineStatus } from '../lib/invertedSearchEngine';
import {
  startNativeForegroundIndexing,
  stopNativeForegroundIndexing,
  subscribeNativeIndexingCancel,
  updateNativeForegroundIndexing,
} from '../lib/nativeSearchBridge';

export interface UseIndexingControllerOptions {
  loading: boolean;
  books: TextbookMeta[];
  booksRef: React.MutableRefObject<TextbookMeta[]>;
  indexedCountsByBook: Record<string, number>;
  getBookPdfSource: (
    book: TextbookMeta
  ) => Promise<Blob | { safUri: string; fileSizeBytes: number } | null>;
  refreshStorageDiagnostics: () => Promise<void>;
  setLibraryStatusMessage: (msg: string | null) => void;
  setJobAlert: (alert: JobAlertItem | null) => void;
}

export function useIndexingController({
  loading,
  books,
  booksRef,
  indexedCountsByBook,
  getBookPdfSource,
  refreshStorageDiagnostics,
  setLibraryStatusMessage,
  setJobAlert,
}: UseIndexingControllerOptions) {
  const [indexedPagesByBook, setIndexedPagesByBook] = useState<
    Record<string, IndexedPageTextEntry[]>
  >({});
  const indexedPagesCountSnapRef = useRef<Record<string, number>>({});
  const [indexingBookId, setIndexingBookId] = useState<string | null>(null);
  const [indexingProgressLabel, setIndexingProgressLabel] = useState<string | null>(null);
  const [intelligenceStatus, setIntelligenceStatus] =
    useState<IntelligenceEngineStatus | null>(null);
  const indexingAbortRef = useRef<AbortController | null>(null);

  // Quiet low-priority background auto-indexing queue after PDF import
  const [autoIndexQueue, setAutoIndexQueue] = useState<string[]>([]);
  const [autoIndexActiveBookId, setAutoIndexActiveBookId] = useState<string | null>(null);
  const [autoIndexPaused, setAutoIndexPaused] = useState(false);
  const [autoIndexDismissed, setAutoIndexDismissed] = useState(false);
  const [autoIndexProgressLabel, setAutoIndexProgressLabel] = useState<string | null>(null);
  const autoIndexAbortRef = useRef<AbortController | null>(null);
  const autoIndexRunningRef = useRef(false);
  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      autoIndexAbortRef.current?.abort();
    };
  }, []);

  // Subscribe to off-thread Hybrid Search Engine status + Android foreground cancel action
  useEffect(() => {
    const unsubscribe = intelligenceEngine.subscribeStatus((status) => {
      setIntelligenceStatus(status);
    });
    const unsubNativeCancel = subscribeNativeIndexingCancel(() => {
      if (indexingAbortRef.current) {
        indexingAbortRef.current.abort();
        setIndexingProgressLabel('Stopping indexing…');
      }
    });
    void intelligenceEngine.getStatus().then(setIntelligenceStatus).catch(() => {});
    return () => {
      unsubscribe();
      unsubNativeCancel();
    };
  }, []);

  // Stabilized signatures so page turns / annotation edits never re-trigger search backfill
  const booksBackfillSig = useMemo(
    () => books.map((b) => `${b.id}:${b.title}`).sort().join('|'),
    [books]
  );

  const indexedCountsBackfillSig = useMemo(
    () =>
      Object.entries(indexedCountsByBook)
        .filter(([, count]) => count > 0)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([bookId, count]) => `${bookId}:${count}`)
        .join('|'),
    [indexedCountsByBook]
  );

  useEffect(() => {
    if (loading || !booksBackfillSig || !indexedCountsBackfillSig) return;
    const compactBooks = booksRef.current.map((b) => ({ id: b.id, title: b.title }));
    if (compactBooks.length === 0) return;
    void intelligenceEngine.syncBackfill(compactBooks).catch(() => {});
  }, [loading, booksBackfillSig, indexedCountsBackfillSig, booksRef]);

  const resetIndexedPagesSnapshot = useCallback((clearLoaded = false) => {
    indexedPagesCountSnapRef.current = {};
    if (clearLoaded) {
      setIndexedPagesByBook({});
    }
  }, []);

  // Memory-safe hydration: only hydrate into main-thread state on explicit reader request when <4,000 pp
  const hydrateIndexedPages = useCallback(
    async (force = false) => {
      const currentCounts = indexedCountsByBook;
      const totalIndexed = Object.values(currentCounts).reduce((s, n) => s + n, 0);
      if (totalIndexed > 4000) {
        return;
      }
      const prevCounts = force ? {} : indexedPagesCountSnapRef.current;

      const booksToLoad = Object.entries(currentCounts)
        .filter(([bookId, count]) => count > 0 && prevCounts[bookId] !== count)
        .map(([bookId]) => bookId);
      const booksToPrune = Object.keys(prevCounts).filter(
        (bookId) => !(currentCounts[bookId] > 0)
      );

      if (booksToLoad.length === 0 && booksToPrune.length === 0) return;

      const loadedEntries: Record<string, IndexedPageTextEntry[]> = {};
      for (const bookId of booksToLoad) {
        try {
          loadedEntries[bookId] = await getIndexedPagesForBook(bookId);
        } catch {
          loadedEntries[bookId] = [];
        }
      }

      setIndexedPagesByBook((prev) => {
        const next: Record<string, IndexedPageTextEntry[]> = force ? {} : { ...prev };
        for (const bookId of booksToPrune) {
          delete next[bookId];
        }
        for (const [bookId, entries] of Object.entries(loadedEntries)) {
          next[bookId] = entries;
        }
        return next;
      });
      indexedPagesCountSnapRef.current = { ...currentCounts };
    },
    [indexedCountsByBook]
  );

  const enqueueAutoIndexBooks = useCallback((bookIds: string[]) => {
    const cleanIds = bookIds.filter(Boolean);
    if (cleanIds.length === 0) return;
    setAutoIndexDismissed(false);
    setAutoIndexQueue((prev) => {
      const next = [...prev];
      for (const id of cleanIds) {
        if (!next.includes(id)) next.push(id);
      }
      return next;
    });
  }, []);

  const togglePauseAutoIndexing = useCallback(() => {
    setAutoIndexPaused((prev) => {
      const nextPaused = !prev;
      if (nextPaused && autoIndexAbortRef.current) {
        autoIndexAbortRef.current.abort();
      }
      return nextPaused;
    });
  }, []);

  const dismissAutoIndexBanner = useCallback(() => {
    setAutoIndexDismissed(true);
  }, []);

  // Quiet low-priority background auto-indexing worker loop (concurrency=1, yields cleanly, zero modal interruption).
  // Cancellation is driven strictly by controller.signal.aborted + unmountedRef so appending a 2nd book
  // to autoIndexQueue never cancels or freezes the active book's progress.
  useEffect(() => {
    if (loading || autoIndexPaused || indexingBookId || autoIndexRunningRef.current) return;
    if (autoIndexQueue.length === 0) return;

    const targetBookId = autoIndexQueue[0];
    const book = booksRef.current.find((b) => b.id === targetBookId);
    if (!book) {
      setAutoIndexQueue((prev) => prev.filter((id) => id !== targetBookId));
      return;
    }

    const controller = new AbortController();
    autoIndexAbortRef.current = controller;
    autoIndexRunningRef.current = true;
    setAutoIndexActiveBookId(targetBookId);
    setAutoIndexProgressLabel(`Preparing "${book.title}"…`);

    void (async () => {
      let shouldDequeue = false;
      try {
        const source = await getBookPdfSource(book);
        if (controller.signal.aborted || unmountedRef.current) {
          return;
        }
        if (!source) {
          shouldDequeue = true;
          return;
        }
        const { indexBookFullTextOffline } = await import('../lib/pdfReaderEngine');
        if (controller.signal.aborted || unmountedRef.current) {
          return;
        }
        const res = await indexBookFullTextOffline(book.id, source, {
          signal: controller.signal,
          concurrency: 1,
          batchSize: 10,
          onDetailedProgress: (p) => {
            if (unmountedRef.current || controller.signal.aborted) return;
            const pct = p.totalPages > 0 ? Math.round((p.indexedCount / p.totalPages) * 100) : 0;
            setAutoIndexProgressLabel(
              `${book.title} · ${p.indexedCount}/${p.totalPages} pp (${pct}%)`
            );
          },
        });
        indexedPagesCountSnapRef.current = {};
        if (!unmountedRef.current) {
          await refreshStorageDiagnostics();
          void intelligenceEngine
            .syncBackfill(booksRef.current.map((b) => ({ id: b.id, title: b.title })))
            .catch(() => {});
        }

        // Only dequeue if finished (or errored); if paused/aborted, keep at head so Resume continues cleanly
        if (!res.aborted && !controller.signal.aborted && !unmountedRef.current) {
          shouldDequeue = true;
        }
      } catch {
        if (!controller.signal.aborted && !unmountedRef.current) {
          shouldDequeue = true;
        }
      } finally {
        autoIndexAbortRef.current = null;
        autoIndexRunningRef.current = false;
        if (!unmountedRef.current) {
          if (shouldDequeue) {
            setAutoIndexQueue((prev) => prev.filter((id) => id !== targetBookId));
          }
          setAutoIndexActiveBookId(null);
          setAutoIndexProgressLabel(null);
        }
      }
    })();
  }, [
    loading,
    autoIndexQueue,
    autoIndexActiveBookId,
    autoIndexPaused,
    indexingBookId,
    booksRef,
    getBookPdfSource,
    refreshStorageDiagnostics,
  ]);

  const handleCancelIndexing = useCallback(() => {
    if (indexingAbortRef.current) {
      indexingAbortRef.current.abort();
      setIndexingProgressLabel('Stopping indexing…');
    }
  }, []);

  const handleIndexBookOffline = useCallback(
    async (
      bookId: string,
      options?: { forceReindex?: boolean; upgradeLegacyOnly?: boolean }
    ) => {
      const book = booksRef.current.find((b) => b.id === bookId);
      if (!book || indexingBookId) return;
      if (autoIndexAbortRef.current) {
        autoIndexAbortRef.current.abort();
      }
      setAutoIndexQueue((prev) => prev.filter((id) => id !== bookId));
      const controller = new AbortController();
      indexingAbortRef.current = controller;
      setIndexingBookId(bookId);
      setIndexingProgressLabel(`Indexing 0/${book.totalPages}…`);
      const failures: BookIndexingFailure[] = [];
      let totalPagesIndexed = 0;

      void startNativeForegroundIndexing({
        title: `Indexing ${book.title}`,
        subtitle: `0 / ${book.totalPages} pages`,
        processed: 0,
        total: book.totalPages,
      });

      try {
        const source = await getBookPdfSource(book);
        if (!source) {
          failures.push({
            bookId: book.id,
            bookTitle: book.title,
            reason:
              'Local PDF file is missing or moved. Use Auto-Relink Folder or Relink PDF first.',
            skippedPages: [],
          });
        } else {
          if (options?.forceReindex || options?.upgradeLegacyOnly) {
            await intelligenceEngine.removeBook(book.id).catch(() => {});
          }
          const { indexBookFullTextOffline } = await import('../lib/pdfReaderEngine');
          const res = await indexBookFullTextOffline(book.id, source, {
            signal: controller.signal,
            forceReindex: options?.forceReindex,
            upgradeLegacyOnly: options?.upgradeLegacyOnly,
            onDetailedProgress: (p) => {
              const ratePart = p.pagesPerSec > 0 ? ` · ${p.pagesPerSec} p/s` : '';
              const etaPart =
                typeof p.etaSeconds === 'number' && p.etaSeconds > 0
                  ? p.etaSeconds >= 60
                    ? ` · ~${Math.ceil(p.etaSeconds / 60)}m`
                    : ` · ~${p.etaSeconds}s`
                  : '';
              const label = `p. ${p.indexedCount}/${p.totalPages}${ratePart}${etaPart}`;
              setIndexingProgressLabel(label);
              void updateNativeForegroundIndexing({
                title: `Indexing ${book.title}`,
                subtitle: label,
                processed: p.indexedCount,
                total: p.totalPages,
              });
            },
          });
          totalPagesIndexed += res.indexedCount;
          let remainingSkipped = res.skippedPages;
          if (!res.fatalError && !res.aborted && remainingSkipped.length > 0) {
            const { trailingPlaceholders, remainingSkippedPages } = resolveTrailingFailedPages({
              bookId: book.id,
              totalPages: res.totalPages || book.totalPages,
              failedPages: remainingSkipped.map((pageNumber) => ({
                pageNumber,
                reason: res.skippedPageReasons?.[pageNumber] ?? 'Skipped after retry',
              })),
            });
            if (trailingPlaceholders.length > 0) {
              await savePageTextEntries(trailingPlaceholders).catch(() => {});
              totalPagesIndexed += trailingPlaceholders.length;
              remainingSkipped = remainingSkippedPages;
            }
          }
          if (res.fatalError) {
            failures.push({
              bookId: book.id,
              bookTitle: book.title,
              reason: res.fatalError,
              skippedPages: remainingSkipped,
              pageErrorSamples: res.skippedPageReasons
                ? Array.from(new Set(Object.values(res.skippedPageReasons))).slice(0, 2)
                : undefined,
            });
          } else if (remainingSkipped.length > 0) {
            failures.push({
              bookId: book.id,
              bookTitle: book.title,
              reason:
                'Some pages timed out or could not be extracted after retry and were safely skipped.',
              skippedPages: remainingSkipped,
              pageErrorSamples: res.skippedPageReasons
                ? Array.from(new Set(Object.values(res.skippedPageReasons))).slice(0, 2)
                : undefined,
            });
          } else if (!res.aborted) {
            setLibraryStatusMessage(
              `Indexed ${Math.min(res.totalPages, totalPagesIndexed)}/${res.totalPages} pages of "${book.title}" with Search Engine v2.`
            );
            window.setTimeout(() => setLibraryStatusMessage(null), 3500);
          }
        }
      } catch (err) {
        failures.push({
          bookId: book.id,
          bookTitle: book.title,
          reason: err instanceof Error ? err.message : 'Unexpected indexing error.',
          skippedPages: [],
        });
      } finally {
        indexingAbortRef.current = null;
        setIndexingBookId(null);
        setIndexingProgressLabel(null);
        void stopNativeForegroundIndexing();
        indexedPagesCountSnapRef.current = {};
        await refreshStorageDiagnostics();
        void intelligenceEngine
          .syncBackfill(booksRef.current.map((b) => ({ id: b.id, title: b.title })))
          .catch(() => {});
      }

      const alert = buildIndexingJobAlert({
        totalBooksAttempted: 1,
        totalPagesIndexed,
        failures,
        abortedByUser: controller.signal.aborted,
        onRetry: () => void handleIndexBookOffline(bookId, options),
      });
      if (alert) {
        setJobAlert(alert);
      }
    },
    [
      booksRef,
      getBookPdfSource,
      indexingBookId,
      refreshStorageDiagnostics,
      setJobAlert,
      setLibraryStatusMessage,
    ]
  );

  const handleIndexAllBooksOffline = useCallback(
    async (options?: { upgradeLegacyOnly?: boolean; onlyBookIds?: string[] }) => {
      if (indexingBookId) return;
      if (autoIndexAbortRef.current) {
        autoIndexAbortRef.current.abort();
      }
      const allBooks = options?.onlyBookIds
        ? booksRef.current.filter((b) => options.onlyBookIds!.includes(b.id))
        : [...booksRef.current];
      if (allBooks.length === 0) return;
      setAutoIndexQueue((prev) =>
        prev.filter((id) => !allBooks.some((b) => b.id === id))
      );

      const controller = new AbortController();
      indexingAbortRef.current = controller;
      const failures: BookIndexingFailure[] = [];
      let totalPagesIndexed = 0;

      void startNativeForegroundIndexing({
        title: `Indexing Library (${allBooks.length} textbooks)`,
        subtitle: 'Preparing offline search index…',
        processed: 0,
        total: allBooks.reduce((sum, b) => sum + b.totalPages, 0),
      });

      try {
        for (let i = 0; i < allBooks.length; i++) {
          if (controller.signal.aborted) break;
          const book = allBooks[i];
          setIndexingBookId(book.id);
          setIndexingProgressLabel(`(${i + 1}/${allBooks.length}) ${book.title}: starting…`);
          try {
            const source = await getBookPdfSource(book);
            if (!source) {
              failures.push({
                bookId: book.id,
                bookTitle: book.title,
                reason: 'Local PDF file is missing or moved (relink required).',
                skippedPages: [],
              });
              continue;
            }
            if (options?.upgradeLegacyOnly) {
              await intelligenceEngine.removeBook(book.id).catch(() => {});
            }
            const { indexBookFullTextOffline } = await import('../lib/pdfReaderEngine');
            const res = await indexBookFullTextOffline(book.id, source, {
              signal: controller.signal,
              upgradeLegacyOnly: options?.upgradeLegacyOnly,
              onDetailedProgress: (p) => {
                const ratePart = p.pagesPerSec > 0 ? ` · ${p.pagesPerSec} p/s` : '';
                const etaPart =
                  typeof p.etaSeconds === 'number' && p.etaSeconds > 0
                    ? p.etaSeconds >= 60
                      ? ` · ~${Math.ceil(p.etaSeconds / 60)}m`
                      : ` · ~${p.etaSeconds}s`
                    : '';
                const label = `(${i + 1}/${allBooks.length}) ${book.title}: p. ${p.indexedCount}/${p.totalPages}${ratePart}${etaPart}`;
                setIndexingProgressLabel(label);
                void updateNativeForegroundIndexing({
                  title: `Indexing (${i + 1}/${allBooks.length}) ${book.title}`,
                  subtitle: `p. ${p.indexedCount}/${p.totalPages}${ratePart}${etaPart}`,
                  processed: p.indexedCount,
                  total: p.totalPages,
                });
              },
            });
            totalPagesIndexed += res.indexedCount;
            let remainingSkipped = res.skippedPages;
            if (!res.fatalError && !res.aborted && remainingSkipped.length > 0) {
              const { trailingPlaceholders, remainingSkippedPages } = resolveTrailingFailedPages({
                bookId: book.id,
                totalPages: res.totalPages || book.totalPages,
                failedPages: remainingSkipped.map((pageNumber) => ({
                  pageNumber,
                  reason: res.skippedPageReasons?.[pageNumber] ?? 'Skipped after retry',
                })),
              });
              if (trailingPlaceholders.length > 0) {
                await savePageTextEntries(trailingPlaceholders).catch(() => {});
                totalPagesIndexed += trailingPlaceholders.length;
                remainingSkipped = remainingSkippedPages;
              }
            }
            if (res.fatalError) {
              failures.push({
                bookId: book.id,
                bookTitle: book.title,
                reason: res.fatalError,
                skippedPages: remainingSkipped,
                pageErrorSamples: res.skippedPageReasons
                  ? Array.from(new Set(Object.values(res.skippedPageReasons))).slice(0, 2)
                  : undefined,
              });
            } else if (remainingSkipped.length > 0) {
              failures.push({
                bookId: book.id,
                bookTitle: book.title,
                reason:
                  'Some pages stalled or were unreadable after retry and were safely skipped.',
                skippedPages: remainingSkipped,
                pageErrorSamples: res.skippedPageReasons
                  ? Array.from(new Set(Object.values(res.skippedPageReasons))).slice(0, 2)
                  : undefined,
              });
            }
          } catch (err) {
            failures.push({
              bookId: book.id,
              bookTitle: book.title,
              reason: err instanceof Error ? err.message : 'Unexpected indexing error.',
              skippedPages: [],
            });
          }
        }
      } finally {
        indexingAbortRef.current = null;
        setIndexingBookId(null);
        setIndexingProgressLabel(null);
        void stopNativeForegroundIndexing();
        indexedPagesCountSnapRef.current = {};
        await refreshStorageDiagnostics();
        void intelligenceEngine
          .syncBackfill(booksRef.current.map((b) => ({ id: b.id, title: b.title })))
          .catch(() => {});
      }

      const alert = buildIndexingJobAlert({
        totalBooksAttempted: allBooks.length,
        totalPagesIndexed,
        failures,
        abortedByUser: controller.signal.aborted,
        onRetry: () => void handleIndexAllBooksOffline(options),
      });
      if (alert) {
        setJobAlert(alert);
      }
    },
    [booksRef, getBookPdfSource, indexingBookId, refreshStorageDiagnostics, setJobAlert]
  );

  const handleIndexRemainingBooksOffline = useCallback(async () => {
    const remainingIds = booksRef.current
      .filter((b) => (indexedCountsByBook[b.id] ?? 0) < b.totalPages)
      .map((b) => b.id);
    if (remainingIds.length === 0) return;
    await handleIndexAllBooksOffline({ onlyBookIds: remainingIds });
  }, [booksRef, handleIndexAllBooksOffline, indexedCountsByBook]);

  const handleClearSearchIndex = useCallback(async () => {
    if (autoIndexAbortRef.current) {
      autoIndexAbortRef.current.abort();
    }
    setAutoIndexQueue([]);
    await clearAllPageTextIndexes();
    await intelligenceEngine.clearAll().catch(() => {});
    sharedPageTextLruCache.clear();
    indexedPagesCountSnapRef.current = {};
    setIndexedPagesByBook({});
    await refreshStorageDiagnostics();
  }, [refreshStorageDiagnostics]);

  return {
    indexedPagesByBook,
    indexingBookId,
    indexingProgressLabel,
    intelligenceStatus,
    autoIndexQueue,
    autoIndexActiveBookId,
    autoIndexPaused,
    autoIndexDismissed,
    autoIndexProgressLabel,
    enqueueAutoIndexBooks,
    togglePauseAutoIndexing,
    dismissAutoIndexBanner,
    hydrateIndexedPages,
    resetIndexedPagesSnapshot,
    handleCancelIndexing,
    handleIndexBookOffline,
    handleIndexAllBooksOffline,
    handleIndexRemainingBooksOffline,
    handleClearSearchIndex,
  };
}
