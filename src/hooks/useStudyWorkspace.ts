import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AutoBackupSettings,
  ConfidenceLevel,
  DisplayTheme,
  PdfAnnotation,
  ReadingSessionLog,
  ReviewRating,
  StudyCard,
  TextbookMeta,
} from '../types/vade';
import {
  getAppIconSrc,
  getThemeHtmlClasses,
  getThemeMetaColor,
  parseSavedDisplayTheme,
  THEME_STORAGE_KEY,
} from '../lib/displayTheme';
import {
  findTopicForPage,
  markAllTopicsUnreadInBook,
  markTopicUnreadInBook,
  recordVisitedPage,
  recordVisitedPagesBatch,
  scheduleFsrsCard,
  scheduleTopicResurface,
  toggleTopicCompleted,
} from '../lib/topicEngine';
import { applyBookDraftToMeta, type BookMetadataDraft } from '../lib/bookMetadata';
import {
  deleteAnnotation,
  deleteCard,
  getAllAnnotations,
  getAllBooks,
  getAllCards,
  getAllLogs,
  getAnnotationsForBook,
  getPdfBlob,
  getStorageHealthDiagnostics,
  purgeOrphanedCardImages,
  requestPersistentStorage,
  saveAnnotation,
  saveAnnotationsBatch,
  saveBookMeta,
  saveCard,
  saveCardsBatch,
  saveLog,
  savePdfBlob,
} from '../lib/vadeStorage';
import type { StorageHealthSummary } from '../lib/storageHygiene';
import type { NotebookEntry } from '../lib/clinicalNotebook';
import {
  isAutoBackupDue,
  loadAutoBackupSettings,
  saveAutoBackupSettings,
} from '../lib/autoBackupScheduler';
import {
  applyUiTextScaleToDocument,
  loadReaderHandedness,
  loadUiTextScale,
  saveReaderHandedness,
  saveUiTextScale,
  type ReaderHandedness,
  type UiTextScale,
} from '../lib/ergonomicsPreferences';
import {
  checkNativeSafUriAccessible,
  isNativeAndroid,
  syncNativeStudyWidget,
  syncNativeSystemBarsStyle,
} from '../lib/nativeSafBridge';
import type { CrossBookReturnEntry } from '../components/PdfReaderView';
import { sharedPdfDocumentPool, type OpenReaderTab } from '../lib/pdfDocumentPool';

const STARTER_BOOK_ID = 'vade_starter_anesthesia_v1';
const MAX_OPEN_READER_TABS = 6;

export interface ReaderSessionState {
  bookId: string;
  pageNumber: number;
  topicId?: string;
  targetYFraction?: number;
  targetPassageLabel?: string;
  initialReflowMode?: boolean;
  initialScrollTop?: number;
  initialZoom?: number;
}

export interface StorageQuotaInfo {
  persisted: boolean;
  usageBytes?: number;
  quotaBytes?: number;
}

function computeSimpleStreakDays(logs: ReadingSessionLog[], cards: StudyCard[]): number {
  const activeDates = new Set<string>();
  const toKey = (ts: number) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  };
  for (const log of logs) {
    if (log.completedAt) activeDates.add(toKey(log.completedAt));
  }
  for (const card of cards) {
    if (card.lastReviewedAt) activeDates.add(toKey(card.lastReviewedAt));
  }
  if (activeDates.size === 0) return 0;

  let streak = 0;
  const cursor = new Date();
  cursor.setHours(12, 0, 0, 0);
  if (!activeDates.has(toKey(cursor.getTime()))) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (activeDates.has(toKey(cursor.getTime()))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
    if (streak > 365) break;
  }
  return streak;
}

export function useStudyWorkspace() {
  const [books, setBooks] = useState<TextbookMeta[]>([]);
  const [allAnnotations, setAllAnnotations] = useState<PdfAnnotation[]>([]);
  const [cards, setCards] = useState<StudyCard[]>([]);
  const [logs, setLogs] = useState<ReadingSessionLog[]>([]);
  const [loading, setLoading] = useState(true);

  const [uiTextScale, setUiTextScale] = useState<UiTextScale>(() => loadUiTextScale());
  const [readerHandedness, setReaderHandedness] = useState<ReaderHandedness>(() =>
    loadReaderHandedness()
  );
  const [crossBookReturnStack, setCrossBookReturnStack] = useState<CrossBookReturnEntry[]>([]);

  const [storageInfo, setStorageInfo] = useState<StorageQuotaInfo>({ persisted: false });
  const [storageHealth, setStorageHealth] = useState<StorageHealthSummary | null>(null);
  const [missingPdfBookIds, setMissingPdfBookIds] = useState<Set<string>>(() => new Set());
  const [indexedCountsByBook, setIndexedCountsByBook] = useState<Record<string, number>>({});

  const [autoBackupSettings, setAutoBackupSettings] = useState<AutoBackupSettings>(() =>
    loadAutoBackupSettings()
  );

  // Active full-book reader session + multi-volume open tabs
  const [readerState, setReaderState] = useState<ReaderSessionState | null>(null);
  const [openReaderTabs, setOpenReaderTabs] = useState<OpenReaderTab[]>([]);
  const [readerAnnotations, setReaderAnnotations] = useState<PdfAnnotation[]>([]);

  // 4-mode display theme synced with <html>
  const [displayTheme, setDisplayTheme] = useState<DisplayTheme>(() => {
    if (typeof document !== 'undefined') {
      if (document.documentElement.classList.contains('eink-dark')) return 'eink-dark';
      if (document.documentElement.classList.contains('eink')) return 'eink';
      if (document.documentElement.classList.contains('dark')) return 'dark';
    }
    try {
      const saved =
        typeof localStorage !== 'undefined' ? localStorage.getItem(THEME_STORAGE_KEY) : null;
      const prefersDark =
        typeof window !== 'undefined' &&
        Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
      return parseSavedDisplayTheme(saved, prefersDark);
    } catch {
      return 'light';
    }
  });

  const booksRef = useRef<TextbookMeta[]>(books);
  booksRef.current = books;
  const allAnnotationsRef = useRef<PdfAnnotation[]>(allAnnotations);
  allAnnotationsRef.current = allAnnotations;
  const cardsRef = useRef<StudyCard[]>(cards);
  cardsRef.current = cards;
  const logsRef = useRef<ReadingSessionLog[]>(logs);
  logsRef.current = logs;
  const autoBackupSettingsRef = useRef<AutoBackupSettings>(autoBackupSettings);
  autoBackupSettingsRef.current = autoBackupSettings;
  const readerStateRef = useRef<ReaderSessionState | null>(readerState);
  readerStateRef.current = readerState;
  const openReaderTabsRef = useRef<OpenReaderTab[]>(openReaderTabs);
  openReaderTabsRef.current = openReaderTabs;

  useEffect(() => {
    const classes = getThemeHtmlClasses(displayTheme);
    document.documentElement.classList.toggle('dark', classes.dark);
    document.documentElement.classList.toggle('eink', classes.eink);
    document.documentElement.classList.toggle('eink-dark', classes.einkDark);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', getThemeMetaColor(displayTheme));
    }
    const dynamicFavicon = document.getElementById('vade-dynamic-favicon');
    if (dynamicFavicon) {
      dynamicFavicon.setAttribute('href', getAppIconSrc(displayTheme));
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, displayTheme);
    } catch {
      // Ignore private browsing quota errors
    }
    void syncNativeSystemBarsStyle(displayTheme === 'dark' || displayTheme === 'eink-dark');
  }, [displayTheme]);

  useEffect(() => {
    applyUiTextScaleToDocument(uiTextScale);
    saveUiTextScale(uiTextScale);
  }, [uiTextScale]);

  const handleChangeDisplayTheme = useCallback((next: DisplayTheme) => {
    setDisplayTheme(next);
  }, []);

  const handleChangeUiTextScale = useCallback((next: UiTextScale) => {
    setUiTextScale(next);
  }, []);

  const handleChangeReaderHandedness = useCallback((next: ReaderHandedness) => {
    setReaderHandedness(next);
    saveReaderHandedness(next);
  }, []);

  // Bootstrap offline IndexedDB library & seed Anesthesia starter PDF on first launch
  useEffect(() => {
    let cancelled = false;

    async function bootstrap() {
      try {
        const [existingBooks, existingAnnots, existingCards, existingLogs, storage] =
          await Promise.all([
            getAllBooks(),
            getAllAnnotations(),
            getAllCards(),
            getAllLogs(),
            requestPersistentStorage(),
          ]);

        if (cancelled) return;
        setStorageInfo(storage);

        if (existingBooks.length === 0) {
          const [{ buildStarterAnesthesiaPdf }, { analyzePdfStructure }] = await Promise.all([
            import('../lib/pdfAnnotationWriter'),
            import('../lib/pdfReaderEngine'),
          ]);
          const starterBytes = await buildStarterAnesthesiaPdf();
          const starterBlob = new Blob([new Uint8Array(starterBytes)], {
            type: 'application/pdf',
          });
          await savePdfBlob(STARTER_BOOK_ID, starterBlob);

          const parsed = await analyzePdfStructure(STARTER_BOOK_ID, starterBlob);
          const starterBook: TextbookMeta = {
            id: STARTER_BOOK_ID,
            title: 'Clinical Compendium of Anesthesia & Critical Care',
            fileName: 'Anesthesia_Critical_Care_Compendium.pdf',
            fileSizeBytes: starterBlob.size,
            totalPages: parsed.totalPages,
            addedAt: Date.now(),
            isStarterBook: true,
            detectionMethod: parsed.detectionMethod,
            coreStartPage: parsed.coreStartPage,
            coreEndPage: parsed.coreEndPage,
            topics: parsed.topics,
            unsavedAnnotationCount: 0,
          };
          await saveBookMeta(starterBook);

          const now = Date.now();
          const seedCards: StudyCard[] = [
            {
              id: 'seed_card_nmba',
              bookId: STARTER_BOOK_ID,
              bookTitle: starterBook.title,
              topicId:
                starterBook.topics.find((t) => !t.excluded)?.id ?? `${STARTER_BOOK_ID}_t_4`,
              topicTitle: '1. Neuromuscular Blockade & Sugammadex Reversal',
              pageNumber: 4,
              front:
                'What quantitative train-of-four (TOF) ratio defines adequate recovery from neuromuscular blockade, and why is tactile fade unreliable?',
              back: 'Quantitative TOF ratio >= 0.90 at the adductor pollicis is required. Visual and tactile fade detection fails once the TOF ratio rises above ~0.40.',
              createdAt: now - 86_400_000,
              stabilityDays: 1,
              difficulty: 4.5,
              reps: 0,
              lapses: 0,
              dueAt: now - 1000,
            },
            {
              id: 'seed_card_mh',
              bookId: STARTER_BOOK_ID,
              bookTitle: starterBook.title,
              topicId: `${STARTER_BOOK_ID}_t_8`,
              topicTitle: '5. Malignant Hyperthermia Crisis Protocol',
              pageNumber: 12,
              front:
                'What is the earliest sensitive intraoperative sign of malignant hyperthermia and the initial IV dantrolene bolus?',
              back: 'Unexplained steep rise in EtCO2 despite increased minute ventilation (do not wait for fever). Initial bolus: dantrolene 2.5 mg/kg IV rapid push.',
              createdAt: now - 43_200_000,
              stabilityDays: 1,
              difficulty: 5.0,
              reps: 0,
              lapses: 0,
              dueAt: now - 500,
            },
          ];

          for (const c of seedCards) {
            await saveCard(c);
          }

          if (!cancelled) {
            setBooks([starterBook]);
            setAllAnnotations(existingAnnots);
            setCards(seedCards);
            setLogs(existingLogs);
          }
        } else if (!cancelled) {
          setBooks(existingBooks);
          setAllAnnotations(existingAnnots);
          setCards(existingCards);
          setLogs(existingLogs);
        }
      } catch (err) {
        console.error('Vade initialization error:', err);
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  // Storage hygiene, missing-PDF detection, and offline search index diagnostics.
  const refreshStorageDiagnostics = useCallback(async (options?: { deep?: boolean }) => {
    try {
      const deep = Boolean(options?.deep);
      const accessibleSafUris = new Set<string>();
      if (isNativeAndroid()) {
        const safBooks = booksRef.current.filter((b) => Boolean(b.nativeSafUri));
        await Promise.all(
          safBooks.map(async (b) => {
            if (!b.nativeSafUri) return;
            const ok = await checkNativeSafUriAccessible(b.nativeSafUri);
            if (ok) accessibleSafUris.add(b.nativeSafUri);
          })
        );
      }
      const diag = await getStorageHealthDiagnostics(accessibleSafUris, { deep });
      const indexedCounts: Record<string, number> = {};
      for (const [bookId, stats] of Object.entries(diag.indexStatsByBook)) {
        if (stats.total > 0) indexedCounts[bookId] = stats.total;
      }
      setStorageHealth((prev) => {
        if (deep || !prev?.hasDeepStats) return diag;
        const mergedIndexStats: typeof diag.indexStatsByBook = {};
        let totalIndexBytes = 0;
        let legacyIndexedBooksCount = 0;
        for (const [bookId, lightStats] of Object.entries(diag.indexStatsByBook)) {
          const prevStats = prev.indexStatsByBook[bookId];
          if (prevStats && prevStats.total === lightStats.total) {
            mergedIndexStats[bookId] = prevStats;
            totalIndexBytes += prevStats.bytes;
            if (prevStats.legacy > 0) legacyIndexedBooksCount++;
          } else {
            mergedIndexStats[bookId] = lightStats;
          }
        }
        return {
          ...diag,
          indexStatsByBook: mergedIndexStats,
          totalIndexBytes,
          legacyIndexedBooksCount,
          orphanedCardImageBytes:
            diag.orphanedCardImageIds.length === prev.orphanedCardImageIds.length
              ? prev.orphanedCardImageBytes
              : diag.orphanedCardImageBytes,
          hasDeepStats: false,
        };
      });
      setMissingPdfBookIds(new Set(diag.missingPdfBookIds));
      setIndexedCountsByBook(indexedCounts);
      setStorageInfo({
        persisted: diag.persisted,
        usageBytes: diag.usageBytes,
        quotaBytes: diag.quotaBytes,
      });
    } catch {
      // Non-fatal diagnostic refresh
    }
  }, []);

  useEffect(() => {
    if (!loading) {
      void refreshStorageDiagnostics({ deep: false });
    }
  }, [loading, books.length, refreshStorageDiagnostics]);

  // Load annotations when entering the PDF Reader
  useEffect(() => {
    if (!readerState) {
      setReaderAnnotations([]);
      return;
    }
    let cancelled = false;
    getAnnotationsForBook(readerState.bookId)
      .then((list) => {
        if (!cancelled) setReaderAnnotations(list);
      })
      .catch(() => {
        if (!cancelled) setReaderAnnotations([]);
      });
    return () => {
      cancelled = true;
    };
  }, [readerState?.bookId]);

  // Live clock for Spaced Recall due queues so cards rated "Again" (+10 min) resurface on time
  const [reviewClockNow, setReviewClockNow] = useState<number>(() => Date.now());

  useEffect(() => {
    const syncClock = () => setReviewClockNow(Date.now());
    const intervalId = window.setInterval(syncClock, 15_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncClock();
    };
    window.addEventListener('focus', syncClock);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', syncClock);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Arm an exact timer for the soonest upcoming due card within the next hour
  useEffect(() => {
    let soonestDueAt = Infinity;
    for (const c of cards) {
      if (c.dueAt > reviewClockNow && c.dueAt < soonestDueAt) {
        soonestDueAt = c.dueAt;
      }
    }
    const deltaMs = soonestDueAt - reviewClockNow;
    if (!Number.isFinite(deltaMs) || deltaMs <= 0 || deltaMs > 3_600_000) return;
    const timer = window.setTimeout(() => {
      setReviewClockNow(Date.now());
    }, Math.min(deltaMs + 150, 3_600_000));
    return () => window.clearTimeout(timer);
  }, [cards, reviewClockNow]);

  const dueCards = useMemo(() => {
    return cards.filter((c) => c.dueAt <= reviewClockNow);
  }, [cards, reviewClockNow]);

  const autoBackupDue = useMemo(
    () => isAutoBackupDue(autoBackupSettings, reviewClockNow, 'startup'),
    [autoBackupSettings, reviewClockNow]
  );

  const handleChangeAutoBackupSettings = useCallback((next: AutoBackupSettings) => {
    autoBackupSettingsRef.current = next;
    setAutoBackupSettings(next);
    saveAutoBackupSettings(next);
  }, []);

  // Resolve local PDF source (IndexedDB Blob or Android SAF URI)
  const getBookPdfSource = useCallback(
    async (
      book: TextbookMeta
    ): Promise<Blob | { safUri: string; fileSizeBytes: number } | null> => {
      if (isNativeAndroid() && book.nativeSafUri) {
        return { safUri: book.nativeSafUri, fileSizeBytes: book.fileSizeBytes };
      }
      return (await getPdfBlob(book.id)) ?? null;
    },
    []
  );

  // Keep Android Home-Screen Widget synced with latest book/topic and due flashcard count
  useEffect(() => {
    if (loading || !isNativeAndroid()) return;
    const recentBook =
      books
        .slice()
        .sort((a, b) => (b.lastOpenedAt ?? b.addedAt) - (a.lastOpenedAt ?? a.addedAt))[0] ?? null;
    const currentTopic = recentBook
      ? findTopicForPage(
          recentBook.topics,
          recentBook.lastViewedPage ?? recentBook.coreStartPage
        ) ?? recentBook.topics.find((t) => !t.excluded)
      : undefined;

    const topicTitle = currentTopic
      ? currentTopic.title
      : books.length > 0
        ? 'Browse topics in Vade'
        : 'Add your first medical PDF';
    const bookSubtitle =
      recentBook && currentTopic
        ? `${recentBook.title} · pp. ${currentTopic.startPage}–${currentTopic.endPage}`
        : 'Offline Clinical Reader & Recall';
    void syncNativeStudyWidget({
      topicTitle,
      bookSubtitle,
      dueCount: dueCards.length,
      streakDays: computeSimpleStreakDays(logs, cards),
    });
  }, [loading, books, dueCards.length, logs, cards]);

  const upsertReaderTab = useCallback((tab: OpenReaderTab) => {
    setOpenReaderTabs((prev) => {
      const idx = prev.findIndex((t) => t.bookId === tab.bookId);
      if (idx >= 0) {
        const next = prev.slice();
        next[idx] = { ...prev[idx], ...tab };
        return next;
      }
      const trimmed =
        prev.length >= MAX_OPEN_READER_TABS ? prev.slice(prev.length - (MAX_OPEN_READER_TABS - 1)) : prev;
      return [...trimmed, tab];
    });
  }, []);

  const handleUpdateActiveTabSnapshot = useCallback(
    (snapshot: {
      bookId: string;
      pageNumber: number;
      scrollTop?: number;
      zoom?: number;
      topicId?: string;
      reflowMode?: boolean;
    }) => {
      setOpenReaderTabs((prev) => {
        const idx = prev.findIndex((t) => t.bookId === snapshot.bookId);
        if (idx < 0) return prev;
        const cur = prev[idx];
        if (
          cur.pageNumber === snapshot.pageNumber &&
          cur.scrollTop === snapshot.scrollTop &&
          cur.zoom === snapshot.zoom &&
          cur.topicId === snapshot.topicId &&
          cur.reflowMode === snapshot.reflowMode
        ) {
          return prev;
        }
        const next = prev.slice();
        next[idx] = { ...cur, ...snapshot };
        return next;
      });
    },
    []
  );

  const handleOpenBook = useCallback(
    (
      bookId: string,
      pageNumber?: number,
      topicId?: string,
      targetYFraction?: number,
      targetPassageLabel?: string,
      options?: {
        preserveReturnStack?: boolean;
        initialReflowMode?: boolean;
        initialScrollTop?: number;
        initialZoom?: number;
      }
    ) => {
      const book = booksRef.current.find((b) => b.id === bookId);
      if (!book) return;
      if (!options?.preserveReturnStack) {
        setCrossBookReturnStack([]);
      }
      const existingTab = openReaderTabsRef.current.find((t) => t.bookId === bookId);
      const targetPage =
        pageNumber ?? existingTab?.pageNumber ?? book.lastViewedPage ?? book.coreStartPage;
      const visited = recordVisitedPage(book.visitedPages, targetPage);
      const updatedBook: TextbookMeta = {
        ...book,
        lastOpenedAt: Date.now(),
        lastViewedPage: targetPage,
        visitedPages: visited.next,
      };
      setBooks((prev) => prev.map((b) => (b.id === bookId ? updatedBook : b)));
      void saveBookMeta(updatedBook);

      const resolvedScrollTop =
        pageNumber !== undefined && existingTab && existingTab.pageNumber !== pageNumber
          ? undefined
          : (options?.initialScrollTop ?? existingTab?.scrollTop);
      const resolvedZoom = options?.initialZoom ?? existingTab?.zoom;
      const resolvedReflow = options?.initialReflowMode ?? existingTab?.reflowMode;

      upsertReaderTab({
        bookId,
        title: book.title,
        pageNumber: targetPage,
        scrollTop: resolvedScrollTop,
        zoom: resolvedZoom,
        topicId: topicId ?? existingTab?.topicId,
        reflowMode: resolvedReflow,
      });

      setReaderState({
        bookId,
        pageNumber: targetPage,
        topicId: topicId ?? existingTab?.topicId,
        targetYFraction,
        targetPassageLabel,
        initialReflowMode: resolvedReflow,
        initialScrollTop: resolvedScrollTop,
        initialZoom: resolvedZoom,
      });
    },
    [upsertReaderTab]
  );

  const handleSwitchReaderTab = useCallback(
    (
      targetBookId: string,
      outgoingSnapshot?: {
        bookId: string;
        pageNumber: number;
        scrollTop?: number;
        zoom?: number;
        topicId?: string;
        reflowMode?: boolean;
      }
    ) => {
      if (outgoingSnapshot) {
        handleUpdateActiveTabSnapshot(outgoingSnapshot);
      }
      if (readerStateRef.current?.bookId === targetBookId) return;
      const targetTab = openReaderTabsRef.current.find((t) => t.bookId === targetBookId);
      const book = booksRef.current.find((b) => b.id === targetBookId);
      if (!book) return;
      const targetPage = targetTab?.pageNumber ?? book.lastViewedPage ?? book.coreStartPage;
      setReaderState({
        bookId: targetBookId,
        pageNumber: targetPage,
        topicId: targetTab?.topicId,
        initialReflowMode: targetTab?.reflowMode,
        initialScrollTop: targetTab?.scrollTop,
        initialZoom: targetTab?.zoom,
      });
    },
    [handleUpdateActiveTabSnapshot]
  );

  const handleAddReaderTab = useCallback(
    (
      targetBookId: string,
      outgoingSnapshot?: {
        bookId: string;
        pageNumber: number;
        scrollTop?: number;
        zoom?: number;
        topicId?: string;
        reflowMode?: boolean;
      }
    ) => {
      if (outgoingSnapshot) {
        handleUpdateActiveTabSnapshot(outgoingSnapshot);
      }
      handleOpenBook(targetBookId, undefined, undefined, undefined, undefined, {
        preserveReturnStack: true,
      });
    },
    [handleOpenBook, handleUpdateActiveTabSnapshot]
  );

  const handleCloseReaderTab = useCallback((bookIdToClose: string) => {
    void sharedPdfDocumentPool.release(bookIdToClose);
    const currentTabs = openReaderTabsRef.current;
    const remaining = currentTabs.filter((t) => t.bookId !== bookIdToClose);
    setOpenReaderTabs(remaining);

    if (readerStateRef.current?.bookId === bookIdToClose) {
      if (remaining.length === 0) {
        setCrossBookReturnStack([]);
        setReaderState(null);
      } else {
        const closedIdx = currentTabs.findIndex((t) => t.bookId === bookIdToClose);
        const fallback = remaining[Math.max(0, Math.min(remaining.length - 1, closedIdx - 1))];
        setReaderState({
          bookId: fallback.bookId,
          pageNumber: fallback.pageNumber,
          topicId: fallback.topicId,
          initialReflowMode: fallback.reflowMode,
          initialScrollTop: fallback.scrollTop,
          initialZoom: fallback.zoom,
        });
      }
    }
  }, []);

  const handleCloseReader = useCallback(() => {
    const activeBookId = readerStateRef.current?.bookId ?? null;
    setCrossBookReturnStack([]);
    setReaderState(null);
    // Keep the most recent book warm for quick re-entry, release inactive background handles
    void sharedPdfDocumentPool.releaseInactive(activeBookId);
  }, []);

  const handleCrossBookJump = useCallback(
    (
      target: { bookId: string; pageNumber: number; topicId?: string },
      origin: CrossBookReturnEntry
    ) => {
      handleUpdateActiveTabSnapshot({
        bookId: origin.bookId,
        pageNumber: origin.pageNumber,
        topicId: origin.topicId,
        reflowMode: origin.reflowMode,
      });
      setCrossBookReturnStack((prev) => [...prev.slice(-7), origin]);
      handleOpenBook(target.bookId, target.pageNumber, target.topicId, undefined, undefined, {
        preserveReturnStack: true,
        initialReflowMode: origin.reflowMode,
      });
    },
    [handleOpenBook, handleUpdateActiveTabSnapshot]
  );

  const handleReturnToOriginBook = useCallback(() => {
    setCrossBookReturnStack((prev) => {
      if (prev.length === 0) return prev;
      const origin = prev[prev.length - 1];
      const next = prev.slice(0, -1);
      window.setTimeout(() => {
        handleOpenBook(origin.bookId, origin.pageNumber, origin.topicId, undefined, undefined, {
          preserveReturnStack: true,
          initialReflowMode: origin.reflowMode,
        });
      }, 0);
      return next;
    });
  }, [handleOpenBook]);

  // Receives settled page updates (debounced inside PdfReaderView) + batched visitedPages
  const handleReaderPageChange = useCallback((page: number, visitedBatch?: number[]) => {
    const curBookId = readerStateRef.current?.bookId ?? null;
    const currentBook = curBookId
      ? booksRef.current.find((b) => b.id === curBookId) ?? null
      : null;
    setReaderState((prev) => {
      if (!prev) return null;
      if (prev.pageNumber === page && !prev.targetYFraction && !prev.targetPassageLabel) {
        return prev;
      }
      let nextTopicId = prev.topicId;
      if (currentBook) {
        const matched = findTopicForPage(currentBook.topics, page, prev.topicId);
        nextTopicId = matched?.id;
      }
      return {
        ...prev,
        pageNumber: page,
        topicId: nextTopicId,
        targetYFraction: undefined,
        targetPassageLabel: undefined,
      };
    });
    if (curBookId) {
      setOpenReaderTabs((prev) => {
        let changed = false;
        const next = prev.map((t) => {
          if (t.bookId === curBookId && t.pageNumber !== page) {
            changed = true;
            return { ...t, pageNumber: page };
          }
          return t;
        });
        return changed ? next : prev;
      });
    }
    if (!curBookId || !currentBook) return;
    const pagesToRecord =
      visitedBatch && visitedBatch.length > 0 ? [...visitedBatch, page] : [page];
    const visited = recordVisitedPagesBatch(currentBook.visitedPages, pagesToRecord);
    if (currentBook.lastViewedPage === page && !visited.changed) return;
    const updatedBook: TextbookMeta = {
      ...currentBook,
      lastViewedPage: page,
      visitedPages: visited.next,
    };
    setBooks((prev) => prev.map((b) => (b.id === curBookId ? updatedBook : b)));
    void saveBookMeta(updatedBook);
  }, []);

  const handleAddAnnotation = useCallback((ann: PdfAnnotation) => {
    setReaderAnnotations((prev) => [...prev, ann]);
    setAllAnnotations((prev) => [ann, ...prev]);
    void saveAnnotation(ann);
    const targetBook = booksRef.current.find((b) => b.id === ann.bookId);
    if (targetBook && ann.source === 'vade' && !ann.syncedToPdf) {
      const updated: TextbookMeta = {
        ...targetBook,
        unsavedAnnotationCount: (targetBook.unsavedAnnotationCount || 0) + 1,
      };
      setBooks((prev) => prev.map((b) => (b.id === ann.bookId ? updated : b)));
      void saveBookMeta(updated);
    }
  }, []);

  const handleUpdateAnnotation = useCallback((updatedAnn: PdfAnnotation) => {
    const previous = allAnnotationsRef.current.find((a) => a.id === updatedAnn.id);
    const becameUnsynced = Boolean(
      previous && previous.source === 'vade' && previous.syncedToPdf && !updatedAnn.syncedToPdf
    );

    setReaderAnnotations((prev) =>
      prev.map((a) => (a.id === updatedAnn.id ? updatedAnn : a))
    );
    setAllAnnotations((prev) =>
      prev.map((a) => (a.id === updatedAnn.id ? updatedAnn : a))
    );
    void saveAnnotation(updatedAnn);

    if (becameUnsynced) {
      const targetBook = booksRef.current.find((b) => b.id === updatedAnn.bookId);
      if (targetBook) {
        const nextBook: TextbookMeta = {
          ...targetBook,
          unsavedAnnotationCount: (targetBook.unsavedAnnotationCount || 0) + 1,
        };
        setBooks((prev) => prev.map((b) => (b.id === updatedAnn.bookId ? nextBook : b)));
        void saveBookMeta(nextBook);
      }
    }
  }, []);

  const handleDeleteAnnotation = useCallback((id: string) => {
    const target = allAnnotationsRef.current.find((a) => a.id === id);
    setAllAnnotations((prev) => prev.filter((a) => a.id !== id));
    setReaderAnnotations((prev) => prev.filter((a) => a.id !== id));
    void deleteAnnotation(id);

    if (target && target.source === 'vade' && !target.syncedToPdf) {
      const targetBook = booksRef.current.find((b) => b.id === target.bookId);
      if (targetBook) {
        const updated: TextbookMeta = {
          ...targetBook,
          unsavedAnnotationCount: Math.max(0, (targetBook.unsavedAnnotationCount || 0) - 1),
        };
        setBooks((prev) => prev.map((b) => (b.id === target.bookId ? updated : b)));
        void saveBookMeta(updated);
      }
    }
  }, []);

  const handleMarkAnnotationsSynced = useCallback(
    (bookId: string, updatedFileSizeBytes?: number) => {
      const syncedForBook = allAnnotationsRef.current
        .filter((a) => a.bookId === bookId && a.source === 'vade')
        .map((a) => ({ ...a, syncedToPdf: true }));

      setAllAnnotations((prev) =>
        prev.map((a) =>
          a.bookId === bookId && a.source === 'vade' ? { ...a, syncedToPdf: true } : a
        )
      );
      setReaderAnnotations((prev) =>
        prev.map((a) =>
          a.bookId === bookId && a.source === 'vade' ? { ...a, syncedToPdf: true } : a
        )
      );
      if (syncedForBook.length > 0) {
        void saveAnnotationsBatch(syncedForBook);
      }

      const targetBook = booksRef.current.find((b) => b.id === bookId);
      if (targetBook) {
        const updated: TextbookMeta = {
          ...targetBook,
          unsavedAnnotationCount: 0,
          lastPdfSavedAt: Date.now(),
          ...(typeof updatedFileSizeBytes === 'number' && updatedFileSizeBytes > 0
            ? { fileSizeBytes: updatedFileSizeBytes }
            : {}),
        };
        setBooks((prev) => prev.map((b) => (b.id === bookId ? updated : b)));
        void saveBookMeta(updated);
      }
    },
    []
  );

  const handleAddCard = useCallback(
    (
      draft: Omit<
        StudyCard,
        'id' | 'createdAt' | 'stabilityDays' | 'difficulty' | 'reps' | 'lapses' | 'dueAt'
      >
    ) => {
      const now = Date.now();
      const newCard: StudyCard = {
        ...draft,
        id: `card_${now}_${Math.random().toString(36).slice(2, 6)}`,
        createdAt: now,
        stabilityDays: 1,
        difficulty: 5.0,
        reps: 0,
        lapses: 0,
        dueAt: now,
      };
      setCards((prev) => [newCard, ...prev]);
      void saveCard(newCard);
    },
    []
  );

  const handleAddCards = useCallback(
    (
      drafts: Omit<
        StudyCard,
        'id' | 'createdAt' | 'stabilityDays' | 'difficulty' | 'reps' | 'lapses' | 'dueAt'
      >[]
    ) => {
      if (drafts.length === 0) return;
      const now = Date.now();
      const newCards: StudyCard[] = drafts.map((draft, idx) => ({
        ...draft,
        id: `card_${now}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        createdAt: now + idx,
        stabilityDays: 1,
        difficulty: 5.0,
        reps: 0,
        lapses: 0,
        dueAt: now + idx,
      }));
      setCards((prev) => [...newCards, ...prev]);
      void saveCardsBatch(newCards);
    },
    []
  );

  const handleAddManualCard = useCallback(
    (front: string, back: string) => {
      const firstBook = booksRef.current[0];
      handleAddCard({
        bookId: firstBook?.id ?? 'manual',
        bookTitle: firstBook?.title ?? 'Personal Clinical Notes',
        topicId: 'manual',
        topicTitle: 'Clinical Pearl',
        pageNumber: firstBook?.lastViewedPage ?? 1,
        front,
        back,
      });
    },
    [handleAddCard]
  );

  const handleCreateCardFromNotebookEntry = useCallback(
    (entry: NotebookEntry) => {
      const front = entry.noteText
        ? entry.noteText
        : `Recall key ${entry.colorMeta.shortLabel.toLowerCase()} from ${entry.chapterTitle} (p. ${entry.pageNumber}):`;
      const back = entry.excerpt || entry.noteText;
      if (!back.trim()) return;
      handleAddCard({
        bookId: entry.bookId,
        bookTitle: entry.bookTitle,
        topicId: entry.topicId ?? 'notebook',
        topicTitle: entry.chapterTitle,
        pageNumber: entry.pageNumber,
        front,
        back,
      });
    },
    [handleAddCard]
  );

  const [gradeUndoStack, setGradeUndoStack] = useState<
    Array<{ previousCard: StudyCard; rating: ReviewRating; ratedAt: number }>
  >([]);
  const gradeUndoStackRef = useRef(gradeUndoStack);
  gradeUndoStackRef.current = gradeUndoStack;

  const handleGradeCard = useCallback((cardId: string, rating: ReviewRating) => {
    const now = Date.now();
    setReviewClockNow(now);
    const existing = cardsRef.current.find((c) => c.id === cardId);
    if (existing) {
      const nextStack = [
        ...gradeUndoStackRef.current.slice(-19),
        { previousCard: existing, rating, ratedAt: now },
      ];
      gradeUndoStackRef.current = nextStack;
      setGradeUndoStack(nextStack);
    }
    setCards((prev) =>
      prev.map((c) => {
        if (c.id !== cardId) return c;
        const { updated } = scheduleFsrsCard(c, rating, now);
        void saveCard(updated);
        return updated;
      })
    );
  }, []);

  const handleUndoLastGrade = useCallback((): StudyCard | null => {
    const currentStack = gradeUndoStackRef.current;
    if (currentStack.length === 0) return null;
    const last = currentStack[currentStack.length - 1];
    const nextStack = currentStack.slice(0, -1);
    gradeUndoStackRef.current = nextStack;
    setGradeUndoStack(nextStack);

    const cardToRestore = last.previousCard;
    setReviewClockNow(Date.now());
    setCards((prev) => {
      const exists = prev.some((c) => c.id === cardToRestore.id);
      if (!exists) return [cardToRestore, ...prev];
      return prev.map((c) => (c.id === cardToRestore.id ? cardToRestore : c));
    });
    void saveCard(cardToRestore);
    return cardToRestore;
  }, []);

  const handleDeleteCard = useCallback((cardId: string) => {
    setCards((prev) => prev.filter((c) => c.id !== cardId));
    setGradeUndoStack((stack) => stack.filter((entry) => entry.previousCard.id !== cardId));
    void deleteCard(cardId);
  }, []);

  const completeTopicCore = useCallback(
    (
      bookId: string,
      topicId: string,
      confidence: ConfidenceLevel,
      cardsCaptured: number
    ): number => {
      const now = Date.now();
      const targetBook = booksRef.current.find((b) => b.id === bookId);
      const targetTopic = targetBook?.topics.find((t) => t.id === topicId);

      if (targetBook && targetTopic) {
        const updatedBook: TextbookMeta = {
          ...targetBook,
          topics: targetBook.topics.map((t) =>
            t.id === topicId ? scheduleTopicResurface(t, confidence, now) : t
          ),
        };
        const nextBooks = booksRef.current.map((b) => (b.id === bookId ? updatedBook : b));
        booksRef.current = nextBooks;
        setBooks(nextBooks);
        void saveBookMeta(updatedBook);

        const log: ReadingSessionLog = {
          id: `log_${now}_${Math.random().toString(36).slice(2, 6)}`,
          bookId,
          bookTitle: targetBook.title,
          topicId,
          topicTitle: targetTopic.title,
          pageRange: `pp. ${targetTopic.startPage}–${targetTopic.endPage}`,
          completedAt: now,
          confidence,
          cardsCaptured,
        };
        const nextLogs = [log, ...logsRef.current];
        logsRef.current = nextLogs;
        setLogs(nextLogs);
        void saveLog(log);
      }

      return now;
    },
    []
  );

  const toggleTopicCompleteCore = useCallback(
    (
      bookId: string,
      topicId: string
    ): { nextStatus: 'completed' | 'unread'; completedAt?: number } | null => {
      const targetBook = booksRef.current.find((b) => b.id === bookId);
      const targetTopic = targetBook?.topics.find((t) => t.id === topicId);
      if (!targetBook || !targetTopic) return null;

      const now = Date.now();
      const updatedTopic = toggleTopicCompleted(targetTopic, 'solid', now);
      const updatedBook: TextbookMeta =
        updatedTopic.status === 'unread'
          ? markTopicUnreadInBook(targetBook, topicId)
          : {
              ...targetBook,
              topics: targetBook.topics.map((t) => (t.id === topicId ? updatedTopic : t)),
            };
      const nextBooks = booksRef.current.map((b) => (b.id === bookId ? updatedBook : b));
      booksRef.current = nextBooks;
      setBooks(nextBooks);
      void saveBookMeta(updatedBook);

      if (updatedTopic.status === 'completed') {
        const log: ReadingSessionLog = {
          id: `log_${now}_${Math.random().toString(36).slice(2, 6)}`,
          bookId,
          bookTitle: targetBook.title,
          topicId,
          topicTitle: targetTopic.title,
          pageRange: `pp. ${targetTopic.startPage}–${targetTopic.endPage}`,
          completedAt: now,
          confidence: updatedTopic.confidence ?? 'solid',
          cardsCaptured: 0,
        };
        const nextLogs = [log, ...logsRef.current];
        logsRef.current = nextLogs;
        setLogs(nextLogs);
        void saveLog(log);
        return { nextStatus: 'completed', completedAt: now };
      }

      return { nextStatus: 'unread' };
    },
    []
  );

  const markTopicUnreadCore = useCallback((bookId: string, topicId: string) => {
    const targetBook = booksRef.current.find((b) => b.id === bookId);
    if (!targetBook) return;
    const updatedBook = markTopicUnreadInBook(targetBook, topicId);
    setBooks((prev) => prev.map((b) => (b.id === bookId ? updatedBook : b)));
    void saveBookMeta(updatedBook);
  }, []);

  const markAllTopicsUnreadInBookCore = useCallback((bookId: string) => {
    const targetBook = booksRef.current.find((b) => b.id === bookId);
    if (!targetBook) return;
    const updatedBook = markAllTopicsUnreadInBook(targetBook);
    setBooks((prev) => prev.map((b) => (b.id === bookId ? updatedBook : b)));
    void saveBookMeta(updatedBook);
  }, []);

  const handleExcludeTopic = useCallback((bookId: string, topicId: string) => {
    setBooks((prev) =>
      prev.map((b) => {
        if (b.id !== bookId) return b;
        const updated = {
          ...b,
          topics: b.topics.map((t) =>
            t.id === topicId
              ? { ...t, excluded: true, quarantineReason: 'user_excluded' as const }
              : t
          ),
        };
        void saveBookMeta(updated);
        return updated;
      })
    );
  }, []);

  const handleUpdateBook = useCallback((updated: TextbookMeta) => {
    setBooks((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
    void saveBookMeta(updated);
  }, []);

  const persistBookMetadataDraft = useCallback(
    async (bookId: string, draft: BookMetadataDraft): Promise<TextbookMeta | null> => {
      const existing = booksRef.current.find((b) => b.id === bookId);
      if (!existing) return null;
      const updated = applyBookDraftToMeta(existing, draft);
      await saveBookMeta(updated);
      setBooks((prev) => prev.map((b) => (b.id === bookId ? updated : b)));

      if (updated.title !== existing.title) {
        const affectedCards = cardsRef.current
          .filter((c) => c.bookId === bookId)
          .map((c) => ({ ...c, bookTitle: updated.title }));
        if (affectedCards.length > 0) {
          setCards((prev) =>
            prev.map((c) => (c.bookId === bookId ? { ...c, bookTitle: updated.title } : c))
          );
          void saveCardsBatch(affectedCards);
        }
      }
      return updated;
    },
    []
  );

  const handlePassivePageIndexed = useCallback((bookId: string) => {
    setIndexedCountsByBook((prev) => ({
      ...prev,
      [bookId]: (prev[bookId] ?? 0) + 1,
    }));
  }, []);

  const handlePurgeOrphanedImages = useCallback(async () => {
    const res = await purgeOrphanedCardImages();
    await refreshStorageDiagnostics({ deep: true });
    return res;
  }, [refreshStorageDiagnostics]);

  const activeReaderBook = readerState
    ? books.find((b) => b.id === readerState.bookId) ?? null
    : null;

  const activeTopicCards = useMemo(() => {
    if (!readerState) return [];
    const matchedTopic = activeReaderBook
      ? findTopicForPage(activeReaderBook.topics, readerState.pageNumber, readerState.topicId)
      : undefined;
    const resolvedTopicId = matchedTopic?.id ?? readerState.topicId;
    return cards.filter(
      (c) =>
        c.bookId === readerState.bookId &&
        (!resolvedTopicId || c.topicId === resolvedTopicId)
    );
  }, [cards, readerState, activeReaderBook]);

  return {
    // Core entities & refs
    books,
    setBooks,
    booksRef,
    allAnnotations,
    setAllAnnotations,
    allAnnotationsRef,
    cards,
    setCards,
    cardsRef,
    logs,
    setLogs,
    logsRef,
    loading,

    // Display & Ergonomics
    displayTheme,
    handleChangeDisplayTheme,
    uiTextScale,
    handleChangeUiTextScale,
    readerHandedness,
    handleChangeReaderHandedness,

    // Auto-backup & Spaced Recall
    autoBackupSettings,
    autoBackupSettingsRef,
    setAutoBackupSettings,
    handleChangeAutoBackupSettings,
    autoBackupDue,
    dueCards,
    reviewClockNow,
    canUndoGrade: gradeUndoStack.length > 0,
    lastGradedRating:
      gradeUndoStack.length > 0 ? gradeUndoStack[gradeUndoStack.length - 1].rating : null,
    handleUndoLastGrade,

    // Reader state & navigation
    readerState,
    setReaderState,
    readerStateRef,
    openReaderTabs,
    setOpenReaderTabs,
    readerAnnotations,
    setReaderAnnotations,
    crossBookReturnStack,
    setCrossBookReturnStack,
    activeReaderBook,
    activeTopicCards,
    handleOpenBook,
    handleSwitchReaderTab,
    handleAddReaderTab,
    handleCloseReaderTab,
    handleCloseReader,
    handleUpdateActiveTabSnapshot,
    handleCrossBookJump,
    handleReturnToOriginBook,
    handleReaderPageChange,

    // Storage & diagnostics
    storageInfo,
    setStorageInfo,
    storageHealth,
    missingPdfBookIds,
    indexedCountsByBook,
    refreshStorageDiagnostics,
    getBookPdfSource,
    handlePassivePageIndexed,
    handlePurgeOrphanedImages,

    // CRUD
    handleAddAnnotation,
    handleUpdateAnnotation,
    handleDeleteAnnotation,
    handleMarkAnnotationsSynced,
    handleAddCard,
    handleAddCards,
    handleAddManualCard,
    handleCreateCardFromNotebookEntry,
    handleGradeCard,
    handleDeleteCard,
    completeTopicCore,
    toggleTopicCompleteCore,
    markTopicUnreadCore,
    markAllTopicsUnreadInBookCore,
    handleExcludeTopic,
    handleUpdateBook,
    persistBookMetadataDraft,
  };
}
