import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  FileText,
  Highlighter,
  Layers,
  Library,
  Search,
  X,
} from 'lucide-react';
import type { PdfAnnotation, StudyCard, TextbookMeta } from '../types/vade';
import {
  type GlobalSearchResult,
  type PageTextSearchHit,
  searchWorkspace,
} from '../lib/globalSearch';
import {
  extractTargetedBookPagesOffline,
  searchPdfBookTextPages,
} from '../lib/pdfReaderEngine';
import { getPdfBlob } from '../lib/vadeStorage';
import { isNativeAndroid } from '../lib/nativeSafBridge';
import { useBackHandler } from '../lib/backNavigation';
import { intelligenceEngine } from '../lib/intelligenceClient';
import {
  buildDossierQuickPickChips,
  type UserConceptAliasEntry,
} from '../lib/customConcepts';
import {
  executeLiveChapterTargetedScan,
  findCandidateChapterPagesForQuery,
} from '../lib/liveTargetedScan';
import type {
  AutocompleteSuggestion,
  Bm25SearchResponse,
} from '../lib/invertedSearchEngine';

type SearchFilter = 'all' | 'textbooks' | 'annotations' | 'cards';

interface GlobalSearchModalProps {
  open: boolean;
  books: TextbookMeta[];
  annotations: PdfAnnotation[];
  cards: StudyCard[];
  indexedCountsByBook?: Record<string, number>;
  userConceptAliases?: UserConceptAliasEntry[];
  getBookPdfSource?: (
    book: TextbookMeta
  ) => Promise<Blob | { safUri: string; fileSizeBytes: number } | null>;
  onClose: () => void;
  onOpenLocation: (bookId: string, pageNumber: number, topicId?: string) => void;
  onOpenReview: () => void;
  onOpenConceptDossier?: (queryOrConceptId: string) => void;
  onLivePagesIndexed?: () => void;
}

const FILTER_TABS: { id: SearchFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'textbooks', label: 'Textbooks' },
  { id: 'annotations', label: 'Highlights' },
  { id: 'cards', label: 'Cards' },
];

export const GlobalSearchModal: React.FC<GlobalSearchModalProps> = ({
  open,
  books,
  annotations,
  cards,
  indexedCountsByBook,
  userConceptAliases = [],
  getBookPdfSource,
  onClose,
  onOpenLocation,
  onOpenReview,
  onOpenConceptDossier,
  onLivePagesIndexed,
}) => {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SearchFilter>('all');
  const [includeReferences, setIncludeReferences] = useState(false);
  const [bm25Response, setBm25Response] = useState<Bm25SearchResponse | null>(null);
  const [suggestions, setSuggestions] = useState<AutocompleteSuggestion[]>([]);
  const [fallbackPageHits, setFallbackPageHits] = useState<PageTextSearchHit[]>([]);
  const [scanningPages, setScanningPages] = useState(false);
  const [scanProgressLabel, setScanProgressLabel] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useBackHandler(
    () => {
      if (open) {
        onClose();
        return true;
      }
      return false;
    },
    open,
    { dismissOnEscape: true }
  );

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 40);
    return () => window.clearTimeout(timer);
  }, [open]);

  const compactBooks = useMemo(
    () => books.map((b) => ({ id: b.id, title: b.title })),
    [books]
  );

  const effectiveIndexedCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const b of books) {
      counts[b.id] = indexedCountsByBook?.[b.id] ?? b.indexedPageCount ?? 0;
    }
    return counts;
  }, [books, indexedCountsByBook]);

  const effectiveIndexedCountsRef = useRef(effectiveIndexedCounts);
  effectiveIndexedCountsRef.current = effectiveIndexedCounts;
  const getBookPdfSourceRef = useRef(getBookPdfSource);
  getBookPdfSourceRef.current = getBookPdfSource;
  const onLivePagesIndexedRef = useRef(onLivePagesIndexed);
  onLivePagesIndexedRef.current = onLivePagesIndexed;

  const quickPickChips = useMemo(
    () => buildDossierQuickPickChips(books, userConceptAliases, 8),
    [books, userConceptAliases]
  );

  // Instant off-thread prefix & concept autocomplete (<5ms)
  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    intelligenceEngine
      .autocomplete(trimmed, 6)
      .then((list) => {
        if (!cancelled) setSuggestions(list);
      })
      .catch(() => {
        if (!cancelled) setSuggestions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, query]);

  // Off-thread BM25 inverted search (<25ms across 30,000+ indexed pages) with graceful fallback ONLY for unindexed books
  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (trimmed.length < 2 || (filter !== 'all' && filter !== 'textbooks')) {
      setBm25Response(null);
      setFallbackPageHits([]);
      setScanningPages(false);
      setScanProgressLabel(null);
      return;
    }

    const controller = new AbortController();
    let active = true;

    const timer = window.setTimeout(async () => {
      setFallbackPageHits([]);
      setScanProgressLabel(null);

      // 1. Instant off-thread BM25 inverted index query
      let bm25BookIds = new Set<string>();
      try {
        const res = await intelligenceEngine.searchBM25({
          query: trimmed,
          books: compactBooks,
          includeReferences,
          limit: 36,
        });
        if (!active || controller.signal.aborted) return;
        setBm25Response(res);
        bm25BookIds = new Set(res.hits.map((h) => h.bookId));
      } catch {
        if (!active || controller.signal.aborted) return;
        setBm25Response(null);
      }

      // 2. Targeted live chapter scan first for unindexed books with matching TOC chapters,
      //    then fall back to bounded sequential scan only for books without TOC matches.
      const countsSnapshot = effectiveIndexedCountsRef.current;
      const unindexedBooks = books.filter(
        (b) => (countsSnapshot[b.id] ?? 0) < b.totalPages && !bm25BookIds.has(b.id)
      );
      if (unindexedBooks.length === 0) {
        setScanningPages(false);
        return;
      }

      const resolveSource =
        getBookPdfSourceRef.current ??
        (async (book: TextbookMeta) => {
          if (isNativeAndroid() && book.nativeSafUri) {
            return { safUri: book.nativeSafUri, fileSizeBytes: book.fileSizeBytes };
          }
          return (await getPdfBlob(book.id)) ?? null;
        });

      setScanningPages(true);
      const collected: PageTextSearchHit[] = [];

      try {
        const chapterPlans = findCandidateChapterPagesForQuery({
          books: unindexedBooks,
          query: trimmed,
          indexedCountsByBook: countsSnapshot,
          maxPagesPerBook: 10,
          maxTotalPages: 24,
        });

        const chapterScannedBookIds = new Set<string>();
        if (chapterPlans.length > 0 && active && !controller.signal.aborted) {
          const scanRes = await executeLiveChapterTargetedScan({
            plans: chapterPlans,
            books: unindexedBooks,
            getBookPdfSource: resolveSource,
            extractPagesFromSource: extractTargetedBookPagesOffline,
            onBatchIndexed: async (bookId, bookTitle, entries) => {
              chapterScannedBookIds.add(bookId);
              await intelligenceEngine.indexPagesBatch(bookId, bookTitle, entries);
            },
            onProgress: (prog) => {
              if (!active || controller.signal.aborted) return;
              setScanProgressLabel(`chapter p. ${prog.scannedPages}/${prog.totalPages}`);
            },
            signal: controller.signal,
          });

          if (scanRes.scannedPagesCount > 0 && active && !controller.signal.aborted) {
            onLivePagesIndexedRef.current?.();
            try {
              const refreshed = await intelligenceEngine.searchBM25({
                query: trimmed,
                books: compactBooks,
                includeReferences,
                limit: 36,
              });
              if (active && !controller.signal.aborted) {
                setBm25Response(refreshed);
                for (const h of refreshed.hits) bm25BookIds.add(h.bookId);
              }
            } catch {
              // Keep existing hits cleanly
            }
          }
        }

        const remainingZeroIndexed = unindexedBooks.filter(
          (b) =>
            (countsSnapshot[b.id] ?? 0) === 0 &&
            !chapterScannedBookIds.has(b.id) &&
            !bm25BookIds.has(b.id)
        );

        for (const book of remainingZeroIndexed) {
          if (controller.signal.aborted || !active) break;

          const source = await resolveSource(book);
          if (controller.signal.aborted || !active) break;

          await searchPdfBookTextPages(book.id, book.title, source, trimmed, {
            startPage: 1,
            endPage: Math.min(book.totalPages, 240),
            maxHits: 12,
            signal: controller.signal,
            onHit: (hit) => {
              if (!active || controller.signal.aborted) return;
              collected.push(hit);
              setFallbackPageHits([...collected]);
            },
            onProgress: (scanned, total) => {
              if (!active || controller.signal.aborted) return;
              setScanProgressLabel(`unindexed p. ${scanned}/${total}`);
            },
          });
        }
      } finally {
        if (active && !controller.signal.aborted) {
          setScanningPages(false);
          setScanProgressLabel(null);
        }
      }
    }, 90);

    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, filter, includeReferences, books, compactBooks]);

  const results = useMemo(() => {
    const baseResults = searchWorkspace({
      query,
      books,
      annotations,
      cards,
      pageTextHits: fallbackPageHits,
      filter,
      limit: 40,
    });

    if (
      !bm25Response ||
      bm25Response.hits.length === 0 ||
      (filter !== 'all' && filter !== 'textbooks')
    ) {
      return baseResults;
    }

    // Merge off-thread BM25 hits cleanly without duplicating pages
    const seenIds = new Set(baseResults.map((r) => r.id));
    const merged: GlobalSearchResult[] = [...baseResults];

    for (const hit of bm25Response.hits) {
      const id = `page_${hit.bookId}_${hit.pageNumber}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const flags: string[] = [];
      if (hit.hasDose) flags.push('Dosing');
      if (hit.hasRedFlag) flags.push('Red Flag');
      if (hit.hasThreshold) flags.push('Target');

      merged.push({
        id,
        kind: 'page_text',
        bookId: hit.bookId,
        bookTitle: flags.length > 0 ? `${hit.bookTitle} · ${flags.join(' · ')}` : hit.bookTitle,
        pageNumber: hit.pageNumber,
        title: `${hit.bookTitle} · p. ${hit.pageNumber}`,
        snippet: hit.snippet,
        score: Math.min(96, 62 + hit.score * 4),
      });
    }

    merged.sort((a, b) => b.score - a.score);
    return merged.slice(0, 60);
  }, [query, books, annotations, cards, fallbackPageHits, filter, bm25Response]);

  if (!open) return null;

  const handleSelectResult = (item: GlobalSearchResult) => {
    onClose();
    if (item.kind === 'card' && item.bookId === 'manual') {
      onOpenReview();
      return;
    }
    onOpenLocation(item.bookId, item.pageNumber, item.topicId);
  };

  const primaryConcept = bm25Response?.matchedConcepts[0] ?? null;
  const fuzzyCorrection = bm25Response?.fuzzyCorrections[0] ?? null;

  const renderKindIcon = (kind: GlobalSearchResult['kind']) => {
    switch (kind) {
      case 'topic':
        return (
          <BookOpen
            className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
            aria-hidden="true"
          />
        );
      case 'page_text':
        return (
          <FileText
            className="w-4 h-4 text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white"
            aria-hidden="true"
          />
        );
      case 'annotation':
        return (
          <Highlighter
            className="w-4 h-4 text-amber-600 dark:text-amber-400 eink:text-black eink-dark:text-white"
            aria-hidden="true"
          />
        );
      case 'card':
        return (
          <Layers
            className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
            aria-hidden="true"
          />
        );
    }
  };

  const renderKindLabel = (kind: GlobalSearchResult['kind']) => {
    switch (kind) {
      case 'topic':
        return 'Section';
      case 'page_text':
        return 'PDF Page';
      case 'annotation':
        return 'Highlight';
      case 'card':
        return 'Card';
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Global clinical search"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 backdrop-blur-xs pt-safe px-3 sm:px-4 pt-3 sm:pt-12 pb-6"
    >
      <div className="w-full max-w-2xl max-h-[86vh] flex flex-col rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#26303B] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white shadow-2xl overflow-hidden">
        {/* Search Input Header */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-[#232B35] eink:border-black eink-dark:border-white flex items-center gap-2.5">
          <Search
            className="w-4 h-4 text-slate-400 eink:text-black eink-dark:text-white shrink-0"
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            type="text"
            enterKeyHint="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search drugs, protocols, doses, highlights, flashcards…"
            aria-label="Search across textbooks, annotations, and cards"
            data-testid="global-search-input"
            className="flex-1 min-w-0 bg-transparent text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 eink:placeholder:text-neutral-600 eink-dark:placeholder:text-neutral-400 focus:outline-hidden"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search query"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-700 dark:hover:text-slate-200"
            >
              <X className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            aria-label="Close global search"
            onClick={onClose}
            className="min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 shrink-0"
          >
            Done
          </button>
        </div>

        {/* Category Filter Tabs + Reference Toggle + BM25 Latency */}
        <div className="px-4 py-2 border-b border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-[#0E1217]/70 eink:bg-white eink-dark:bg-black">
          <div className="flex items-center gap-1 overflow-x-auto min-w-0">
            {FILTER_TABS.map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`min-h-[36px] px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[#1E4D45] text-white dark:bg-[#4DA897] dark:text-[#0B0E11] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                      : 'text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-200/70 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {(filter === 'all' || filter === 'textbooks') && (
              <button
                type="button"
                aria-pressed={includeReferences}
                onClick={() => setIncludeReferences((v) => !v)}
                className="min-h-[32px] px-2 rounded-lg text-[11px] font-medium text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:bg-slate-200/60 dark:hover:bg-[#1D252F] whitespace-nowrap"
              >
                {includeReferences ? 'Refs: Shown' : 'Refs: Hidden'}
              </button>
            )}

            {scanningPages ? (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-mono-num text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white whitespace-nowrap shrink-0">
                <span className="h-2.5 w-2.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
                <span>{scanProgressLabel ? `Scanning ${scanProgressLabel}…` : 'Scanning…'}</span>
              </span>
            ) : (
              bm25Response &&
              query.trim().length >= 2 && (
                <span
                  data-testid="global-search-latency"
                  className="text-[11px] font-mono-num text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-300 whitespace-nowrap"
                >
                  {bm25Response.totalMatchedDocs} hits · {bm25Response.latencyMs}ms
                  {bm25Response.backend === 'native-sqlite-fts5' ? ' · FTS5' : ''}
                </span>
              )
            )}
          </div>
        </div>

        {/* Instant Autocomplete / Concept Suggestions */}
        {query.trim().length >= 2 && suggestions.length > 0 && (
          <div className="px-4 py-2 border-b border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white flex items-center gap-1.5 overflow-x-auto">
            {suggestions.map((sug) => (
              <button
                key={`${sug.kind}_${sug.label}`}
                type="button"
                onClick={() => {
                  if (sug.kind === 'concept' && sug.conceptId && onOpenConceptDossier) {
                    onClose();
                    onOpenConceptDossier(sug.conceptId);
                  } else {
                    setQuery(sug.label);
                  }
                }}
                className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 dark:border-[#26303B] eink:border eink:border-black eink-dark:border eink-dark:border-white text-[11px] font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B232C] whitespace-nowrap shrink-0"
              >
                {sug.kind === 'concept' ? `Dossier: ${sug.label}` : sug.label}
              </button>
            ))}
          </div>
        )}

        {/* Typo Correction & Clinical Concept Dossier Banner */}
        {query.trim().length >= 2 && (fuzzyCorrection || (onOpenConceptDossier && (primaryConcept || (bm25Response && bm25Response.hits.length > 0)))) && (
          <div className="px-4 py-2.5 border-b border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white bg-[#1E4D45]/[0.04] dark:bg-[#4DA897]/[0.08] eink:bg-white eink-dark:bg-black flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 text-xs text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
              {fuzzyCorrection ? (
                <span>
                  Typo matched:{' '}
                  <strong className="font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
                    {fuzzyCorrection.corrected}
                  </strong>{' '}
                  <span className="text-slate-500 dark:text-slate-400">
                    (for &ldquo;{fuzzyCorrection.original}&rdquo;)
                  </span>
                </span>
              ) : primaryConcept ? (
                <span className="truncate">
                  <strong className="font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
                    {primaryConcept.title}
                  </strong>
                  {primaryConcept.drugClass ? ` · ${primaryConcept.drugClass}` : ''}
                </span>
              ) : (
                <span className="truncate">
                  Compare extracted doses, targets &amp; red flags for &ldquo;{query.trim()}&rdquo;
                </span>
              )}
            </div>

            {onOpenConceptDossier && (
              <button
                type="button"
                data-testid="global-search-open-dossier-btn"
                onClick={() => {
                  onClose();
                  onOpenConceptDossier(
                    primaryConcept?.id ?? fuzzyCorrection?.corrected ?? query.trim()
                  );
                }}
                className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-lg bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold whitespace-nowrap shrink-0"
              >
                <Library className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Open Concept Dossier</span>
              </button>
            )}
          </div>
        )}

        {/* Results List */}
        <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-slate-100 dark:divide-[#1E252D] eink:divide-black eink-dark:divide-white/35">
          {query.trim().length < 2 ? (
            <div className="px-5 py-7 space-y-5">
              <div className="text-center space-y-2">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                  Instant Offline Clinical Search (BM25)
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 max-w-md mx-auto leading-relaxed">
                  Search across {books.length} offline textbook{books.length === 1 ? '' : 's'},{' '}
                  {annotations.length} highlight{annotations.length === 1 ? '' : 's'}, and{' '}
                  {cards.length} flashcard{cards.length === 1 ? '' : 's'} with UK/US synonym expansion, typo tolerance, and open-vocabulary Concept Dossiers.
                </p>
              </div>

              {quickPickChips.length > 0 && (
                <div className="pt-3 border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white space-y-2.5">
                  <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white text-center">
                    Quick-Pick Concept Dossiers
                  </p>
                  <div className="flex flex-wrap justify-center gap-1.5">
                    {quickPickChips.map((chip) => (
                      <button
                        key={chip.id}
                        type="button"
                        data-testid="global-search-quick-pick-chip"
                        onClick={() => {
                          if (onOpenConceptDossier) {
                            onClose();
                            onOpenConceptDossier(chip.query);
                          } else {
                            setQuery(chip.label);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-[#26303B] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:border-[#1E4D45] dark:hover:border-[#4DA897] transition-colors"
                      >
                        <span>{chip.label}</span>
                        <span className="text-[10px] font-mono-num text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-300">
                          {chip.sourceLabel}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : results.length === 0 ? (
            <div className="px-6 py-10 text-center">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                {scanningPages ? 'Searching textbook pages…' : `No matches for "${query.trim()}"`}
              </p>
              {!scanningPages && (
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                  Try another clinical term, switch filters, or index textbooks offline in Storage Health.
                </p>
              )}
            </div>
          ) : (
            results.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectResult(item)}
                className="w-full px-4 py-3.5 text-left flex items-start gap-3 hover:bg-slate-50 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 transition-colors group"
              >
                <span className="mt-0.5 w-8 h-8 rounded-xl bg-slate-100 dark:bg-[#1C232C] eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white flex items-center justify-center shrink-0">
                  {renderKindIcon(item.kind)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white truncate group-hover:text-[#1E4D45] dark:group-hover:text-[#66BFAF] eink:group-hover:text-black eink-dark:group-hover:text-white min-w-0">
                      {item.title}
                    </p>
                    <span className="text-[11px] font-mono-num text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-300 shrink-0">
                      {renderKindLabel(item.kind)} · p. {item.pageNumber}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200 line-clamp-2 leading-relaxed break-words">
                    {item.snippet}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-400 truncate">
                    {item.bookTitle}
                  </p>
                </div>
                <ArrowRight
                  className="w-4 h-4 mt-1 text-slate-300 dark:text-slate-600 eink:text-black eink-dark:text-white group-hover:text-[#1E4D45] dark:group-hover:text-[#66BFAF] eink:group-hover:text-black eink-dark:group-hover:text-white shrink-0"
                  aria-hidden="true"
                />
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
