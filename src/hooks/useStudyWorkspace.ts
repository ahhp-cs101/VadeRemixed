import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AutoBackupSettings,
  ConfidenceLevel,
  DisplayTheme,
  LengthPreference,
  PdfAnnotation,
  ReadingGranularity,
  ReadingSessionLog,
  ReviewRating,
  RotationFocusState,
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
  pickTodaysRead,
  recordVisitedPage,
  recordVisitedPagesBatch,
  scheduleFsrsCard,
  scheduleTopicResurface,
} from '../lib/topicEngine';
import { buildStarterAnesthesiaPdf } from '../lib/pdfAnnotationWriter';
import { applyBookDraftToMeta, type BookMetadataDraft } from '../lib/bookMetadata';
import {
  analyzePdfStructure,
  analyzeTopicPassagesAndSubsections,
  reoptimizeBookTopicsFromPdfOutline,
} from '../lib/pdfReaderEngine';
import {
  classifyBookArchetype,
  reoptimizeBookTopicsInMemory,
  reoptimizeLibraryBooks,
  resolveBookArchetype,
  type ReoptimizeLibrarySummary,
  type ReoptimizeTier,
} from '../lib/bookArchetypeEngine';
import type { BookArchetype } from '../types/vade';
import {
  isCoarseChapterOutline,
  pickNextSmartTopic,
} from '../lib/passageIntelligence';
import {
  loadReadingGranularity,
  saveReadingGranularity,
} from '../lib/publicMedicalApi';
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
import {
  loadActiveBookId,
  resolveActiveBookId,
  saveActiveBookId,
} from '../lib/aiStudyClient';
import type { NotebookEntry } from '../lib/clinicalNotebook';
import {
  filterBooksByRotation,
  filterCardsByRotation,
  loadRotationFocusState,
  saveRotationFocusState,
} from '../lib/rotationFocus';
import {
  isAutoBackupDue,
  loadAutoBackupSettings,
  saveAutoBackupSettings,
} from '../lib/autoBackupScheduler';
import { buildRetentionHeatmap, computeWeakTopicRadar } from '../lib/studyAnalytics';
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

const STARTER_BOOK_ID = 'vade_starter_anesthesia_v1';

export interface ReaderSessionState {
  bookId: string;
  pageNumber: number;
  topicId?: string;
  targetYFraction?: number;
  targetPassageLabel?: string;
  initialReflowMode?: boolean;
}

export interface StorageQuotaInfo {
  persisted: boolean;
  usageBytes?: number;
  quotaBytes?: number;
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

  // Discovery, Reading Granularity, Single-Textbook Shelf Selection & Rotation Focus state
  const [granularity, setGranularity] = useState<ReadingGranularity>(() => loadReadingGranularity());
  const [activePassageIndex, setActivePassageIndex] = useState(0);
  const [activeSubSectionIndex, setActiveSubSectionIndex] = useState(0);
  const [lengthPref, setLengthPref] = useState<LengthPreference>('any');
  const [preferredBookId, setPreferredBookId] = useState<string | null>(() => loadActiveBookId());
  const [pinnedTopicOverride, setPinnedTopicOverride] = useState<{
    bookId: string;
    topicId: string;
    reasonLabel: string;
  } | null>(null);
  const [skippedTopicIds, setSkippedTopicIds] = useState<Set<string>>(() => new Set());
  const [drawNonce, setDrawNonce] = useState(1);
  const [rotationFocus, setRotationFocus] = useState<RotationFocusState>(() =>
    loadRotationFocusState()
  );
  const [autoBackupSettings, setAutoBackupSettings] = useState<AutoBackupSettings>(() =>
    loadAutoBackupSettings()
  );
  const [passageAnalyzing, setPassageAnalyzing] = useState(false);

  // Active full-book reader session
  const [readerState, setReaderState] = useState<ReaderSessionState | null>(null);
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
  const readerStateRef = useRef<ReaderSessionState | null>(readerState);
  readerStateRef.current = readerState;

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
            structuralProfile: parsed.structuralProfile,
            rotationTags: ['Board Prep', 'ICU / Critical Care'],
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
          // Lazily classify any existing books missing a structuralProfile (zero re-importing needed)
          const classifiedBooks: TextbookMeta[] = [];
          const booksToPersist: TextbookMeta[] = [];
          for (const b of existingBooks) {
            if (!b.structuralProfile) {
              const profile = classifyBookArchetype({
                title: b.title,
                fileName: b.fileName,
                totalPages: b.totalPages,
                topics: b.topics,
              });
              const enriched: TextbookMeta = { ...b, structuralProfile: profile };
              classifiedBooks.push(enriched);
              booksToPersist.push(enriched);
            } else {
              classifiedBooks.push(b);
            }
          }
          setBooks(classifiedBooks);
          setAllAnnotations(existingAnnots);
          setCards(existingCards);
          setLogs(existingLogs);
          if (booksToPersist.length > 0) {
            void Promise.all(booksToPersist.map((b) => saveBookMeta(b))).catch(() => {});
          }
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
  // Default `deep: false` uses key-only IndexedDB cursors so startup, imports, and live
  // scans never deserialize stored page text or diagram blobs; `deep: true` is reserved
  // for the Storage Health tab inside BackupRestoreModal.
  const refreshStorageDiagnostics = useCallback(async (options?: { deep?: boolean }) => {
    try {
      const deep = Boolean(options?.deep);
      let accessibleSafUris: Set<string> | undefined;
      if (isNativeAndroid()) {
        accessibleSafUris = new Set<string>();
        const safBooks = booksRef.current.filter((b) => Boolean(b.nativeSafUri));
        await Promise.all(
          safBooks.map(async (b) => {
            if (!b.nativeSafUri) return;
            const ok = await checkNativeSafUriAccessible(b.nativeSafUri);
            if (ok) accessibleSafUris!.add(b.nativeSafUri);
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
        // Preserve previously measured deep byte/version breakdown for unchanged books while updating live counts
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

  const rotationFilteredBooks = useMemo(
    () => filterBooksByRotation(books, rotationFocus.activeTag),
    [books, rotationFocus.activeTag]
  );

  const activeBookId = useMemo(
    () => resolveActiveBookId(rotationFilteredBooks, preferredBookId),
    [rotationFilteredBooks, preferredBookId]
  );

  const todaysPick = useMemo(() => {
    if (pinnedTopicOverride && pinnedTopicOverride.bookId === activeBookId) {
      const book = rotationFilteredBooks.find((b) => b.id === pinnedTopicOverride.bookId);
      const topic = book?.topics.find(
        (t) => t.id === pinnedTopicOverride.topicId && !t.excluded
      );
      if (book && topic) {
        return {
          book,
          topic,
          reasonLabel: pinnedTopicOverride.reasonLabel,
        };
      }
    }
    return pickTodaysRead(rotationFilteredBooks, {
      lengthPreference: lengthPref,
      activeBookId,
      excludeTopicIds: skippedTopicIds,
      seed: drawNonce,
    });
  }, [
    rotationFilteredBooks,
    lengthPref,
    activeBookId,
    skippedTopicIds,
    drawNonce,
    pinnedTopicOverride,
  ]);

  const rotationFilteredCards = useMemo(
    () => filterCardsByRotation(cards, books, rotationFocus.activeTag),
    [cards, books, rotationFocus.activeTag]
  );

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

  // Also arm an exact timer for the soonest upcoming due card within the next hour
  useEffect(() => {
    let soonestDueAt = Infinity;
    for (const c of rotationFilteredCards) {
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
  }, [rotationFilteredCards, reviewClockNow]);

  const filteredDueCards = useMemo(() => {
    return rotationFilteredCards.filter((c) => c.dueAt <= reviewClockNow);
  }, [rotationFilteredCards, reviewClockNow]);

  const autoBackupDue = useMemo(
    () => isAutoBackupDue(autoBackupSettings, reviewClockNow, 'startup'),
    [autoBackupSettings, reviewClockNow]
  );

  const handleChangeGranularity = useCallback((next: ReadingGranularity) => {
    setGranularity(next);
    saveReadingGranularity(next);
  }, []);

  const handleNextPassage = useCallback(() => {
    setActivePassageIndex((n) => n + 1);
  }, []);

  const handleNextSubSection = useCallback(() => {
    setActiveSubSectionIndex((n) => n + 1);
  }, []);

  const handleSelectActiveBook = useCallback((bookId: string) => {
    setPreferredBookId(bookId);
    saveActiveBookId(bookId);
    setPinnedTopicOverride(null);
    setSkippedTopicIds(new Set());
    setActivePassageIndex(0);
    setActiveSubSectionIndex(0);
    setDrawNonce((n) => n + 1);
  }, []);

  const handleChangeRotationFocus = useCallback((next: RotationFocusState) => {
    setRotationFocus((prev) => {
      if (prev.activeTag !== next.activeTag) {
        setPinnedTopicOverride(null);
        setSkippedTopicIds(new Set());
        setActivePassageIndex(0);
        setActiveSubSectionIndex(0);
        setDrawNonce((n) => n + 1);
      }
      saveRotationFocusState(next);
      return next;
    });
  }, []);

  const handleChangeAutoBackupSettings = useCallback((next: AutoBackupSettings) => {
    setAutoBackupSettings(next);
    saveAutoBackupSettings(next);
  }, []);

  // Reset passage/subsection steppers whenever Today's Read topic changes
  useEffect(() => {
    setActivePassageIndex(0);
    setActiveSubSectionIndex(0);
  }, [todaysPick?.book.id, todaysPick?.topic.id]);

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

  const coarseHydratedTopicIdsRef = useRef<Set<string>>(new Set());

  // 100% Offline On-Device Passage & Subsection Hydration for Today's Read
  // Paused while full-screen PDF reader is open so background PDF parsing never competes with page turns
  useEffect(() => {
    if (loading || !todaysPick || readerState) return;
    const { book, topic } = todaysPick;

    const needsCoarseSubSections =
      isCoarseChapterOutline(book, topic) &&
      (!topic.subSections || topic.subSections.length === 0) &&
      !coarseHydratedTopicIdsRef.current.has(topic.id);

    if (topic.passages && topic.passages.length > 0 && !needsCoarseSubSections) {
      setPassageAnalyzing(false);
      return;
    }

    let cancelled = false;
    setPassageAnalyzing(true);
    if (needsCoarseSubSections) {
      coarseHydratedTopicIdsRef.current.add(topic.id);
    }

    void (async () => {
      try {
        const source = await getBookPdfSource(book);
        if (!source || cancelled) return;

        const analyzed = await analyzeTopicPassagesAndSubsections(
          book.id,
          source,
          topic,
          resolveBookArchetype(book)
        );
        if (cancelled) return;

        if (
          analyzed.passages.length > 0 ||
          analyzed.subSections.length > 0 ||
          analyzed.localExcerpt
        ) {
          setBooks((prev) =>
            prev.map((b) => {
              if (b.id !== book.id) return b;
              const updated: TextbookMeta = {
                ...b,
                topics: b.topics.map((t) =>
                  t.id === topic.id
                    ? {
                        ...t,
                        passages:
                          analyzed.passages.length > 0 ? analyzed.passages : t.passages,
                        subSections:
                          analyzed.subSections.length > 0 ? analyzed.subSections : t.subSections,
                        localExcerpt: analyzed.localExcerpt || t.localExcerpt,
                        clinicalDensityScore:
                          analyzed.clinicalDensityScore > 0
                            ? analyzed.clinicalDensityScore
                            : t.clinicalDensityScore,
                      }
                    : t
                ),
              };
              void saveBookMeta(updated);
              return updated;
            })
          );
        }
      } catch {
        // Silent degradation — never block reading
      } finally {
        if (!cancelled) {
          setPassageAnalyzing(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    loading,
    readerState !== null,
    todaysPick?.book.id,
    todaysPick?.topic.id,
    todaysPick?.topic.passages?.length,
    getBookPdfSource,
  ]);

  // Keep Android Home-Screen Widget synced with today's topic, due count, and streak
  useEffect(() => {
    if (loading || !isNativeAndroid()) return;
    const heatmap = buildRetentionHeatmap(logs, cards, 84);
    const topicTitle = todaysPick
      ? todaysPick.topic.title
      : books.length > 0
        ? 'Open Vade to pick a topic'
        : 'Add your first medical PDF';
    const bookSubtitle = todaysPick
      ? `${todaysPick.book.title} · pp. ${todaysPick.topic.startPage}–${todaysPick.topic.endPage}`
      : 'Offline Clinical Reader & Recall';
    void syncNativeStudyWidget({
      topicTitle,
      bookSubtitle,
      dueCount: filteredDueCards.length,
      streakDays: heatmap.currentStreakDays,
    });
  }, [loading, todaysPick, books.length, filteredDueCards.length, logs, cards]);

  // Unified 100% On-Device "Next Pick"
  const handleNextPick = useCallback(() => {
    const activeBook =
      rotationFilteredBooks.find((b) => b.id === activeBookId) ??
      books.find((b) => b.id === activeBookId);

    if (!activeBook) {
      setPinnedTopicOverride(null);
      setActivePassageIndex(0);
      setActiveSubSectionIndex(0);
      setDrawNonce((n) => n + 1);
      return;
    }

    const weakEntries = computeWeakTopicRadar(cards, books, 6);
    const weakTopicIds = new Set(weakEntries.map((w) => w.topicId));
    const weakTopicTitles = weakEntries.map((w) => w.topicTitle);

    const smart = pickNextSmartTopic({
      book: activeBook,
      currentTopicId: todaysPick?.topic.id,
      skippedTopicIds,
      weakTopicIds,
      weakTopicTitles,
      rotationTag: rotationFocus.activeTag,
      lengthPreference: lengthPref,
      granularity,
    });

    if (!smart) {
      setPinnedTopicOverride(null);
      setActivePassageIndex(0);
      setActiveSubSectionIndex(0);
      setDrawNonce((n) => n + 1);
      return;
    }

    setSkippedTopicIds(smart.nextSkippedTopicIds);

    setBooks((prev) =>
      prev.map((b) => {
        if (b.id !== activeBook.id) return b;
        const updated: TextbookMeta = {
          ...b,
          topics: b.topics.map((t) => {
            if (t.id !== smart.pick.topic.id) return t;
            return {
              ...t,
              aimedPickReason: smart.pick.reasonLabel,
              clinicalDensityScore: t.clinicalDensityScore ?? smart.pick.score,
            };
          }),
        };
        void saveBookMeta(updated);
        return updated;
      })
    );

    setActivePassageIndex(0);
    setActiveSubSectionIndex(0);
    setPinnedTopicOverride({
      bookId: activeBook.id,
      topicId: smart.pick.topic.id,
      reasonLabel: smart.pick.reasonLabel,
    });
  }, [
    rotationFilteredBooks,
    activeBookId,
    todaysPick?.topic.id,
    skippedTopicIds,
    cards,
    books,
    rotationFocus.activeTag,
    lengthPref,
    granularity,
  ]);

  const handleOpenBook = useCallback(
    (
      bookId: string,
      pageNumber?: number,
      topicId?: string,
      targetYFraction?: number,
      targetPassageLabel?: string,
      options?: { preserveReturnStack?: boolean; initialReflowMode?: boolean }
    ) => {
      const book = booksRef.current.find((b) => b.id === bookId);
      if (!book) return;
      if (!options?.preserveReturnStack) {
        setCrossBookReturnStack([]);
      }
      const targetPage = pageNumber ?? book.lastViewedPage ?? book.coreStartPage;
      const visited = recordVisitedPage(book.visitedPages, targetPage);
      const updatedBook: TextbookMeta = {
        ...book,
        lastOpenedAt: Date.now(),
        lastViewedPage: targetPage,
        visitedPages: visited.next,
      };
      setBooks((prev) => prev.map((b) => (b.id === bookId ? updatedBook : b)));
      void saveBookMeta(updatedBook);
      setReaderState({
        bookId,
        pageNumber: targetPage,
        topicId,
        targetYFraction,
        targetPassageLabel,
        initialReflowMode: options?.initialReflowMode,
      });
    },
    []
  );

  const handleCrossBookJump = useCallback(
    (
      target: { bookId: string; pageNumber: number; topicId?: string },
      origin: CrossBookReturnEntry
    ) => {
      setCrossBookReturnStack((prev) => [...prev.slice(-7), origin]);
      handleOpenBook(target.bookId, target.pageNumber, target.topicId, undefined, undefined, {
        preserveReturnStack: true,
        initialReflowMode: origin.reflowMode,
      });
    },
    [handleOpenBook]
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
        setBooks((prev) => prev.map((b) => (b.id === bookId ? updatedBook : b)));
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
        setLogs((prev) => [log, ...prev]);
        void saveLog(log);
      }

      setSkippedTopicIds((prev) => {
        const next = new Set(prev);
        next.add(topicId);
        return next;
      });
      setDrawNonce((n) => n + 1);
      return now;
    },
    []
  );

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
    setDrawNonce((n) => n + 1);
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

  const handleReoptimizeBookTopics = useCallback(
    async (
      bookId: string,
      targetArchetype: BookArchetype
    ): Promise<{
      tier: ReoptimizeTier;
      activeTopicsCount: number;
      quarantinedCount: number;
      mergedCount: number;
    } | null> => {
      const targetBook = booksRef.current.find((b) => b.id === bookId);
      if (!targetBook) return null;

      const pdfSource = await getBookPdfSource(targetBook);
      let updatedBook: TextbookMeta;
      let tier: ReoptimizeTier = 'in_memory';
      let activeTopicsCount = 0;
      let quarantinedCount = 0;
      let mergedCount = 0;

      if (pdfSource) {
        const res = await reoptimizeBookTopicsFromPdfOutline(
          targetBook,
          pdfSource,
          targetArchetype,
          { source: 'manual' }
        );
        updatedBook = res.book;
        tier = res.tier;
        activeTopicsCount = res.activeTopicsCount;
        quarantinedCount = res.quarantinedCount;
        mergedCount = res.mergedCount;
      } else {
        const res = reoptimizeBookTopicsInMemory(targetBook, targetArchetype, {
          source: 'manual',
        });
        updatedBook = res.book;
        tier = 'in_memory';
        activeTopicsCount = res.activeTopicsCount;
        quarantinedCount = res.quarantinedCount;
        mergedCount = res.mergedCount;
      }

      await saveBookMeta(updatedBook);
      setBooks((prev) => prev.map((b) => (b.id === updatedBook.id ? updatedBook : b)));
      return { tier, activeTopicsCount, quarantinedCount, mergedCount };
    },
    [getBookPdfSource]
  );

  const handleReoptimizeAllBooks = useCallback(
    async (
      onProgress?: (done: number, total: number, currentTitle: string) => void
    ): Promise<ReoptimizeLibrarySummary> => {
      const currentBooks = [...booksRef.current];
      const summary = await reoptimizeLibraryBooks(
        currentBooks,
        async (book, targetArchetype) => {
          const preservedSource = book.structuralProfile?.source ?? 'auto';
          const pdfSource = await getBookPdfSource(book);
          const res = pdfSource
            ? await reoptimizeBookTopicsFromPdfOutline(book, pdfSource, targetArchetype, {
                source: preservedSource,
              })
            : (() => {
                const mem = reoptimizeBookTopicsInMemory(book, targetArchetype, {
                  source: preservedSource,
                });
                return {
                  book: mem.book,
                  tier: 'in_memory' as const,
                  activeTopicsCount: mem.activeTopicsCount,
                  quarantinedCount: mem.quarantinedCount,
                  mergedCount: mem.mergedCount,
                };
              })();
          await saveBookMeta(res.book);
          return res;
        },
        onProgress
      );

      setBooks(summary.updatedBooks);
      return summary;
    },
    [getBookPdfSource]
  );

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
    loading,

    // Display & Ergonomics
    displayTheme,
    handleChangeDisplayTheme,
    uiTextScale,
    handleChangeUiTextScale,
    readerHandedness,
    handleChangeReaderHandedness,

    // Discovery & Rotation
    granularity,
    handleChangeGranularity,
    activePassageIndex,
    setActivePassageIndex,
    handleNextPassage,
    activeSubSectionIndex,
    setActiveSubSectionIndex,
    handleNextSubSection,
    lengthPref,
    setLengthPref,
    preferredBookId,
    setPreferredBookId,
    pinnedTopicOverride,
    setPinnedTopicOverride,
    skippedTopicIds,
    setSkippedTopicIds,
    drawNonce,
    setDrawNonce,
    rotationFocus,
    handleChangeRotationFocus,
    autoBackupSettings,
    setAutoBackupSettings,
    handleChangeAutoBackupSettings,
    autoBackupDue,
    passageAnalyzing,
    rotationFilteredBooks,
    activeBookId,
    todaysPick,
    rotationFilteredCards,
    filteredDueCards,
    reviewClockNow,
    canUndoGrade: gradeUndoStack.length > 0,
    lastGradedRating:
      gradeUndoStack.length > 0 ? gradeUndoStack[gradeUndoStack.length - 1].rating : null,
    handleUndoLastGrade,
    handleSelectActiveBook,
    handleNextPick,

    // Reader state & navigation
    readerState,
    setReaderState,
    readerStateRef,
    readerAnnotations,
    setReaderAnnotations,
    crossBookReturnStack,
    setCrossBookReturnStack,
    activeReaderBook,
    activeTopicCards,
    handleOpenBook,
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
    handleExcludeTopic,
    handleUpdateBook,
    handleReoptimizeBookTopics,
    handleReoptimizeAllBooks,
    persistBookMetadataDraft,
  };
}
