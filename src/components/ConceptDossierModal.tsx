import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  FileText,
  Highlighter,
  Info,
  Layers,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { BookArchetype, PdfAnnotation, StudyCard, TextbookMeta } from '../types/vade';
import {
  formatClinicalContextLabel,
  type ClinicalFact,
  type ClinicalFactKind,
} from '../lib/clinicalOntology';
import type { ConceptDossier } from '../lib/invertedSearchEngine';
import { intelligenceEngine } from '../lib/intelligenceClient';
import { useBackHandler } from '../lib/backNavigation';
import {
  buildDossierQuickPickChips,
  type UserConceptAliasEntry,
} from '../lib/customConcepts';
import {
  executeLiveChapterTargetedScan,
  findCandidateChapterPagesForQuery,
} from '../lib/liveTargetedScan';
import { extractTargetedBookPagesOffline } from '../lib/pdfReaderEngine';

export interface SmartCardSeed {
  sourceText: string;
  noteContext?: string;
  bookId: string;
  bookTitle: string;
  topicId: string;
  topicTitle: string;
  contextBreadcrumb?: string[];
  bookArchetype?: BookArchetype;
  pageNumber: number;
}

interface ConceptDossierModalProps {
  open: boolean;
  initialQuery: string;
  books: TextbookMeta[];
  annotations: PdfAnnotation[];
  cards: StudyCard[];
  indexedCountsByBook?: Record<string, number>;
  userConceptAliases?: UserConceptAliasEntry[];
  getBookPdfSource?: (
    book: TextbookMeta
  ) => Promise<Blob | { safUri: string; fileSizeBytes: number } | null>;
  indexingBusy?: boolean;
  indexingProgressLabel?: string | null;
  onIndexRemainingBooks?: () => void;
  onLivePagesIndexed?: () => void;
  onClose: () => void;
  onOpenLocation: (bookId: string, pageNumber: number, topicId?: string) => void;
  onOpenSmartCloze: (seed: SmartCardSeed) => void;
  onOpenIndexSettings?: () => void;
}

type DossierTab = 'overview' | 'dosing' | 'safety' | 'books' | 'workspace';

const DOSSIER_TABS: Array<{ id: DossierTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'dosing', label: 'Doses & Targets' },
  { id: 'safety', label: 'Red Flags' },
  { id: 'books', label: 'Compare Books' },
  { id: 'workspace', label: 'Notes & Cards' },
];

function formatFactKindLabel(kind: ClinicalFactKind): string {
  switch (kind) {
    case 'dosing':
      return 'Dosing';
    case 'threshold':
      return 'Target / Threshold';
    case 'contraindication':
      return 'Red Flag';
    case 'protocol':
      return 'Rescue / Protocol';
    case 'mechanism':
      return 'Mechanism';
  }
}

export const ConceptDossierModal: React.FC<ConceptDossierModalProps> = ({
  open,
  initialQuery,
  books,
  annotations,
  cards,
  indexedCountsByBook,
  userConceptAliases = [],
  getBookPdfSource,
  indexingBusy = false,
  indexingProgressLabel = null,
  onIndexRemainingBooks,
  onLivePagesIndexed,
  onClose,
  onOpenLocation,
  onOpenSmartCloze,
  onOpenIndexSettings,
}) => {
  const [queryInput, setQueryInput] = useState(initialQuery);
  const [activeQuery, setActiveQuery] = useState(initialQuery);
  const [activeTab, setActiveTab] = useState<DossierTab>('overview');
  const [dossier, setDossier] = useState<ConceptDossier | null>(null);
  const [loading, setLoading] = useState(false);
  const [liveScanningLabel, setLiveScanningLabel] = useState<string | null>(null);
  const scannedQueriesRef = useRef<Set<string>>(new Set());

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
    if (!open) {
      scannedQueriesRef.current.clear();
      setLiveScanningLabel(null);
      return;
    }
    setQueryInput(initialQuery);
    setActiveQuery(initialQuery);
    setActiveTab('overview');
  }, [open, initialQuery]);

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

  const unindexedBooksCount = useMemo(
    () =>
      books.filter((b) => b.totalPages > 0 && (effectiveIndexedCounts[b.id] ?? 0) < b.totalPages)
        .length,
    [books, effectiveIndexedCounts]
  );

  const quickPickChips = useMemo(
    () => buildDossierQuickPickChips(books, userConceptAliases, 10),
    [books, userConceptAliases]
  );

  useEffect(() => {
    if (!open) return;
    const trimmed = activeQuery.trim();
    if (!trimmed) {
      setDossier(null);
      setLoading(false);
      setLiveScanningLabel(null);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    setLiveScanningLabel(null);

    void (async () => {
      try {
        const res = await intelligenceEngine.getConceptDossier({
          queryOrConceptId: trimmed,
          books: compactBooks,
        });
        if (cancelled || controller.signal.aborted) return;
        setDossier(res);
        setLoading(false);

        // Live chapter-targeted scan when unindexed textbooks have matching TOC chapters
        const scanKey = trimmed.toLowerCase();
        if (
          getBookPdfSource &&
          !scannedQueriesRef.current.has(scanKey) &&
          (res.totalFacts < 3 || res.bookComparisons.length === 0)
        ) {
          const plans = findCandidateChapterPagesForQuery({
            books,
            query: res.title || trimmed,
            indexedCountsByBook: effectiveIndexedCounts,
            maxPagesPerBook: 10,
            maxTotalPages: 24,
          });
          if (plans.length > 0) {
            scannedQueriesRef.current.add(scanKey);
            setLiveScanningLabel(
              `Scanning ${plans.length} matching chapter${plans.length === 1 ? '' : 's'} live…`
            );
            const scanRes = await executeLiveChapterTargetedScan({
              plans,
              books,
              getBookPdfSource,
              extractPagesFromSource: extractTargetedBookPagesOffline,
              onBatchIndexed: async (bookId, bookTitle, entries) => {
                await intelligenceEngine.indexPagesBatch(bookId, bookTitle, entries);
              },
              onProgress: (prog) => {
                if (!cancelled && !controller.signal.aborted) {
                  setLiveScanningLabel(
                    `Scanning ${prog.bookTitle} (${prog.scannedPages}/${prog.totalPages} pp)…`
                  );
                }
              },
              signal: controller.signal,
            });

            if (cancelled || controller.signal.aborted) return;
            setLiveScanningLabel(null);

            if (scanRes.scannedPagesCount > 0) {
              onLivePagesIndexed?.();
              const refreshed = await intelligenceEngine.getConceptDossier({
                queryOrConceptId: trimmed,
                books: compactBooks,
              });
              if (!cancelled && !controller.signal.aborted) {
                setDossier(refreshed);
              }
            }
          }
        }
      } catch {
        if (!cancelled) {
          setDossier(null);
          setLoading(false);
          setLiveScanningLabel(null);
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    open,
    activeQuery,
    compactBooks,
    books,
    effectiveIndexedCounts,
    getBookPdfSource,
    onLivePagesIndexed,
  ]);

  // Match user highlights & FSRS cards locally for this concept
  const matchingWorkspace = useMemo(() => {
    const terms = new Set<string>();
    const base = (dossier?.title || activeQuery).toLowerCase().trim();
    if (base.length >= 2) terms.add(base);
    if (dossier?.concept) {
      for (const a of dossier.concept.aliases) {
        if (a.length >= 3) terms.add(a.toLowerCase());
      }
    }
    const termList = Array.from(terms);
    if (termList.length === 0) return { annotations: [], cards: [] };

    const bookTitleById = new Map(books.map((b) => [b.id, b.title]));
    const matchedAnns = annotations
      .filter((a) => {
        const hay = `${a.selectedText ?? ''} ${a.noteText ?? ''}`.toLowerCase();
        return termList.some((t) => hay.includes(t));
      })
      .slice(0, 16)
      .map((a) => ({
        ...a,
        bookTitle: bookTitleById.get(a.bookId) ?? 'Textbook',
      }));

    const matchedCards = cards
      .filter((c) => {
        const hay = `${c.front} ${c.back} ${c.topicTitle}`.toLowerCase();
        return termList.some((t) => hay.includes(t));
      })
      .slice(0, 16);

    return { annotations: matchedAnns, cards: matchedCards };
  }, [dossier, activeQuery, annotations, cards, books]);

  if (!open) return null;

  const handleSubmitQuery = (e: React.FormEvent) => {
    e.preventDefault();
    if (queryInput.trim().length >= 2) {
      setActiveQuery(queryInput.trim());
    }
  };

  const renderFactCard = (fact: ClinicalFact) => {
    const bookTitle = fact.bookTitle || books.find((b) => b.id === fact.bookId)?.title || 'Textbook';
    const hasSpecificContext =
      fact.context &&
      (fact.context.population !== 'adult' ||
        fact.context.regimen !== 'unspecified' ||
        fact.context.route !== 'unspecified');
    return (
      <article
        key={fact.id}
        data-testid="dossier-fact-item"
        className="p-3.5 rounded-xl border border-slate-200/85 dark:border-[#232B35] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-slate-50/50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
          <div className="flex flex-wrap items-center gap-x-1.5 min-w-0">
            <span className="font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
              {formatFactKindLabel(fact.kind)}
            </span>
            {fact.highlightValue && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono-num font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                  {fact.highlightValue}
                </span>
              </>
            )}
            {hasSpecificContext && fact.context && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                  {formatClinicalContextLabel(fact.context)}
                </span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="truncate">{bookTitle}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-num shrink-0">p. {fact.pageNumber}</span>
          </div>
        </div>

        <p className="text-xs sm:text-[13px] leading-relaxed text-slate-800 dark:text-slate-200 eink:text-black eink-dark:text-white break-words">
          {fact.sentence}
        </p>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenLocation(fact.bookId, fact.pageNumber);
            }}
            className="inline-flex items-center gap-1 min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-[#2A333E] eink:border eink:border-black eink-dark:border eink-dark:border-white text-[11px] font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-white dark:hover:bg-[#19212A] whitespace-nowrap"
          >
            <BookOpen className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="font-mono-num">Open p. {fact.pageNumber}</span>
          </button>

          <button
            type="button"
            data-testid="dossier-make-cloze-btn"
            onClick={() =>
              onOpenSmartCloze({
                sourceText: fact.sentence,
                bookId: fact.bookId,
                bookTitle,
                topicId: dossier?.concept?.id ?? 'concept',
                topicTitle: dossier?.title ?? activeQuery,
                pageNumber: fact.pageNumber,
              })
            }
            className="inline-flex items-center gap-1 min-h-[36px] px-2.5 rounded-lg border border-[#1E4D45]/30 dark:border-[#4DA897]/40 eink:border eink:border-black eink-dark:border eink-dark:border-white text-[11px] font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-[#1E4D45]/[0.06] dark:hover:bg-[#4DA897]/15 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Make Cloze Card</span>
          </button>
        </div>
      </article>
    );
  };

  const hasAnyFacts = (dossier?.totalFacts ?? 0) > 0;
  const hasAnyBookHits = (dossier?.bookComparisons.length ?? 0) > 0;
  const confirmedConflicts = (dossier?.discrepancies ?? []).filter((d) => !d.contextAmbiguous);
  const contextChecks = (dossier?.discrepancies ?? []).filter((d) => d.contextAmbiguous);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Clinical Concept Dossier"
      data-testid="concept-dossier-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs sm:p-4"
    >
      <div className="w-full sm:max-w-3xl max-h-[92vh] sm:max-h-[88vh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border-t sm:border border-slate-200 dark:border-[#26303B] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white shadow-2xl overflow-hidden">
        {/* Mobile grab handle */}
        <div className="sm:hidden pt-2.5 pb-1 flex justify-center">
          <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 eink:bg-black eink-dark:bg-white" />
        </div>

        {/* Header */}
        <div className="px-4 sm:px-5 pt-2.5 sm:pt-4 pb-3 border-b border-slate-200 dark:border-[#232B35] eink:border-black eink-dark:border-white space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                <span className="font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
                  Offline Clinical Dossier
                </span>
                {dossier?.concept?.drugClass && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{dossier.concept.drugClass}</span>
                  </>
                )}
                {dossier && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-num">
                      {dossier.totalFacts} facts · {dossier.bookComparisons.length}{' '}
                      {dossier.bookComparisons.length === 1 ? 'volume' : 'volumes'} ·{' '}
                      {dossier.latencyMs}ms
                    </span>
                  </>
                )}
              </div>
              <h2 className="mt-1 font-display text-lg sm:text-xl font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white truncate">
                {dossier?.title || activeQuery}
              </h2>
            </div>

            <button
              type="button"
              aria-label="Close Concept Dossier"
              onClick={onClose}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Inline quick concept pivot search */}
          <form onSubmit={handleSubmitQuery} className="flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400 eink:text-black eink-dark:text-white"
                aria-hidden="true"
              />
              <input
                type="text"
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder="Inspect any drug, disease, or protocol (e.g. Amiodarone, DKA, Preeclampsia, Sugammadex)…"
                aria-label="Switch concept dossier topic"
                className="w-full min-h-[40px] pl-8 pr-3 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-xs text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white focus:outline-none focus:border-[#1E4D45] dark:focus:border-[#4DA897]"
              />
            </div>
            <button
              type="submit"
              className="min-h-[40px] px-3.5 rounded-xl bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold whitespace-nowrap shrink-0"
            >
              Inspect
            </button>
          </form>

          {/* Clean Segmented Tabs */}
          <div
            role="tablist"
            aria-label="Concept Dossier sections"
            className="flex items-center gap-1 overflow-x-auto pb-0.5"
          >
            {DOSSIER_TABS.map((tab) => {
              const active = activeTab === tab.id;
              let count: number | null = null;
              if (dossier) {
                if (tab.id === 'dosing') {
                  count = dossier.dosingFacts.length + dossier.thresholdFacts.length;
                } else if (tab.id === 'safety') {
                  count = dossier.contraindicationFacts.length + dossier.protocolFacts.length;
                } else if (tab.id === 'books') {
                  count = dossier.bookComparisons.length;
                } else if (tab.id === 'workspace') {
                  count = matchingWorkspace.annotations.length + matchingWorkspace.cards.length;
                }
              }
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`dossier-tab-${tab.id}`}
                  onClick={() => setActiveTab(tab.id)}
                  className={`min-h-[38px] px-3 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-[#1E4D45] text-white dark:bg-[#4DA897] dark:text-[#0B0E11] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                      : 'text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F]'
                  }`}
                >
                  <span>{tab.label}</span>
                  {count !== null && count > 0 && (
                    <span className="ml-1.5 font-mono-num opacity-80">{count}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
          {liveScanningLabel && (
            <div
              data-testid="dossier-live-scan-banner"
              className="px-3.5 py-2.5 rounded-xl border border-[#1E4D45]/30 dark:border-[#4DA897]/40 eink:border eink:border-black eink-dark:border eink-dark:border-white bg-[#1E4D45]/[0.05] dark:bg-[#4DA897]/10 eink:bg-white eink-dark:bg-black flex items-center gap-2 text-xs text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white"
            >
              <span className="h-3 w-3 rounded-full border-2 border-current border-t-transparent animate-spin shrink-0" />
              <span className="truncate font-medium">{liveScanningLabel}</span>
            </div>
          )}

          {loading ? (
            <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white">
              Synthesizing verbatim textbook facts offline…
            </div>
          ) : !activeQuery.trim() || (!hasAnyFacts && !hasAnyBookHits) ? (
            <div className="py-6 space-y-5">
              <div className="text-center space-y-2">
                <p className="text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                  {activeQuery.trim()
                    ? `No indexed clinical passages found for "${activeQuery}" yet`
                    : 'Inspect any drug, condition, or specialty topic offline'}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 max-w-md mx-auto leading-relaxed">
                  {unindexedBooksCount > 0
                    ? `${unindexedBooksCount} textbook${unindexedBooksCount === 1 ? ' is' : 's are'} not yet fully indexed. Tap a library topic below for instant chapter lookup or index your remaining books directly.`
                    : 'Type any drug, physiologic target, or syndrome above—or pick a topic from your library below.'}
                </p>
              </div>

              {/* Inline 1-tap Indexing CTA right inside Dossier */}
              {unindexedBooksCount > 0 && (onIndexRemainingBooks || onOpenIndexSettings) && (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {onIndexRemainingBooks && (
                    <button
                      type="button"
                      data-testid="dossier-index-remaining-btn"
                      disabled={indexingBusy}
                      onClick={() => onIndexRemainingBooks()}
                      className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-xl bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold disabled:opacity-60"
                    >
                      <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        {indexingBusy
                          ? indexingProgressLabel || 'Indexing textbooks…'
                          : `Index ${unindexedBooksCount} remaining book${unindexedBooksCount === 1 ? '' : 's'} now`}
                      </span>
                    </button>
                  )}
                  {onOpenIndexSettings && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenIndexSettings();
                      }}
                      className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#19212A]"
                    >
                      <span>Storage Health</span>
                      <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}

              {/* Library-Derived Quick-Pick Chips */}
              {quickPickChips.length > 0 && (
                <div className="pt-3 border-t border-slate-200/80 dark:border-[#232B35] eink:border-black eink-dark:border-white space-y-2.5">
                  <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white text-center">
                    Quick-Pick Topics From Your Library
                  </p>
                  <div className="flex flex-wrap justify-center gap-1.5">
                    {quickPickChips.map((chip) => (
                      <button
                        key={chip.id}
                        type="button"
                        data-testid="dossier-quick-pick-chip"
                        onClick={() => {
                          setQueryInput(chip.label);
                          setActiveQuery(chip.query);
                        }}
                        className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-[#2A333E] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:border-[#1E4D45] dark:hover:border-[#4DA897] transition-colors"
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
          ) : (
            <>
              {/* Subtle inline prompt if more textbooks are still unindexed */}
              {unindexedBooksCount > 0 && onIndexRemainingBooks && (
                <div className="px-3.5 py-2 rounded-xl border border-slate-200/80 dark:border-[#232B35] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                    {unindexedBooksCount} more textbook{unindexedBooksCount === 1 ? '' : 's'} not yet fully indexed.
                  </span>
                  <button
                    type="button"
                    data-testid="dossier-index-remaining-inline-btn"
                    disabled={indexingBusy}
                    onClick={() => onIndexRemainingBooks()}
                    className="min-h-[32px] px-2.5 rounded-lg bg-[#1E4D45]/10 dark:bg-[#4DA897]/15 text-[#1E4D45] dark:text-[#7CD0BF] eink:bg-white eink:text-black eink:border eink:border-black eink-dark:bg-black eink-dark:text-white eink-dark:border eink-dark:border-white font-semibold whitespace-nowrap disabled:opacity-60"
                  >
                    {indexingBusy
                      ? indexingProgressLabel || 'Indexing…'
                      : `Index ${unindexedBooksCount} remaining book${unindexedBooksCount === 1 ? '' : 's'} now`}
                  </button>
                </div>
              )}

              {/* Confirmed Same-Context Cross-Book Discrepancy Alert */}
              {confirmedConflicts.length > 0 &&
                (activeTab === 'overview' || activeTab === 'dosing' || activeTab === 'books') && (
                  <section
                    data-testid="dossier-discrepancy-box"
                    aria-label="Cross-book numerical differences"
                    className="p-3.5 sm:p-4 rounded-xl border border-amber-300/90 dark:border-amber-700/60 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-amber-50/70 dark:bg-amber-950/25 eink:bg-white eink-dark:bg-black space-y-2.5"
                  >
                    <div className="flex items-center gap-2 text-xs font-semibold text-amber-900 dark:text-amber-300 eink:text-black eink-dark:text-white">
                      <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>
                        Cross-Textbook Difference Detected ({confirmedConflicts.length})
                      </span>
                    </div>
                    {confirmedConflicts.map((disc) => (
                      <div
                        key={disc.id}
                        className="space-y-1.5 pt-1.5 border-t border-amber-200/70 dark:border-amber-800/40 eink:border-black/30 eink-dark:border-white/30"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-medium text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                            {disc.summary}
                          </p>
                          <span className="text-[10px] font-mono-num font-semibold text-amber-900 dark:text-amber-200 eink:text-black eink-dark:text-white">
                            {disc.contextLabel}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {disc.entries.map((entry) => (
                            <button
                              key={`${entry.bookId}_${entry.pageNumber}`}
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenLocation(entry.bookId, entry.pageNumber);
                              }}
                              className="text-left p-2.5 rounded-lg bg-white/90 dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-amber-200/80 dark:border-[#26303B] eink:border eink:border-black eink-dark:border eink-dark:border-white hover:border-[#1E4D45] transition-colors"
                            >
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                                  {entry.bookTitle}
                                </span>
                                <span className="font-mono-num text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white shrink-0">
                                  {entry.rawValue} · p. {entry.pageNumber}
                                </span>
                              </div>
                              <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200 line-clamp-2">
                                {entry.sentence}
                              </p>
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </section>
                )}

              {/* Neutral Context-Check Comparison Card (when regimen or route is unspecified/ambiguous) */}
              {contextChecks.length > 0 &&
                (activeTab === 'overview' || activeTab === 'dosing' || activeTab === 'books') && (
                  <section
                    data-testid="dossier-context-check-box"
                    aria-label="Values across books to verify clinical context"
                    className="p-3.5 sm:p-4 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/80 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black space-y-2.5"
                  >
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200 eink:text-black eink-dark:text-white">
                      <Info className="w-4 h-4 shrink-0 text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white" aria-hidden="true" />
                      <span>
                        Values Across Books (Verify Clinical Context) ({contextChecks.length})
                      </span>
                    </div>
                    {contextChecks.map((disc) => (
                      <div
                        key={disc.id}
                        className="space-y-1.5 pt-1.5 border-t border-slate-200/80 dark:border-[#232B35] eink:border-black/30 eink-dark:border-white/30"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-medium text-slate-800 dark:text-slate-200 eink:text-black eink-dark:text-white">
                            {disc.summary}
                          </p>
                          <span className="text-[10px] font-mono-num text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white">
                            {disc.contextLabel}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {disc.entries.map((entry) => (
                            <button
                              key={`${entry.bookId}_${entry.pageNumber}`}
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenLocation(entry.bookId, entry.pageNumber);
                              }}
                              className="text-left p-2.5 rounded-lg bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#26303B] eink:border eink:border-black eink-dark:border eink-dark:border-white hover:border-[#1E4D45] transition-colors"
                            >
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                                  {entry.bookTitle}
                                </span>
                                <span className="font-mono-num text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white shrink-0">
                                  {entry.rawValue} · p. {entry.pageNumber}
                                </span>
                              </div>
                              <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200 line-clamp-2">
                                {entry.sentence}
                              </p>
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </section>
                )}

              {/* OVERVIEW TAB */}
              {activeTab === 'overview' && dossier && (
                <div className="space-y-4">
                  {/* Compact 4-metric clinical fact counts (tabular-nums) */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    {[
                      { label: 'Dosing', count: dossier.dosingFacts.length, tab: 'dosing' as DossierTab },
                      { label: 'Targets', count: dossier.thresholdFacts.length, tab: 'dosing' as DossierTab },
                      { label: 'Red Flags', count: dossier.contraindicationFacts.length, tab: 'safety' as DossierTab },
                      { label: 'Protocols', count: dossier.protocolFacts.length, tab: 'safety' as DossierTab },
                    ].map((stat) => (
                      <button
                        key={stat.label}
                        type="button"
                        onClick={() => setActiveTab(stat.tab)}
                        className="p-3 rounded-xl border border-slate-200/80 dark:border-[#232B35] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-slate-50/50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-left hover:border-[#1E4D45]/45 transition-colors"
                      >
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                          {stat.label}
                        </div>
                        <div className="mt-0.5 font-mono-num text-xl font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                          {stat.count}
                        </div>
                      </button>
                    ))}
                  </div>

                  {/* Top Verbatim Clinical Facts */}
                  {hasAnyFacts ? (
                    <div className="space-y-2.5">
                      <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                        Highest-Yield Verbatim Citations
                      </h3>
                      {[
                        ...dossier.dosingFacts.slice(0, 3),
                        ...dossier.contraindicationFacts.slice(0, 2),
                        ...dossier.thresholdFacts.slice(0, 2),
                        ...dossier.protocolFacts.slice(0, 2),
                        ...dossier.mechanismFacts.slice(0, 1),
                      ]
                        .slice(0, 8)
                        .map(renderFactCard)}
                    </div>
                  ) : hasAnyBookHits ? (
                    <div className="space-y-2.5">
                      <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                        Matched Verbatim Textbook Passages
                      </h3>
                      {dossier.bookComparisons.slice(0, 4).flatMap((book) =>
                        book.topPages.slice(0, 2).map((pg) => (
                          <div
                            key={`${book.bookId}_ov_${pg.pageNumber}`}
                            className="p-3.5 rounded-xl border border-slate-200/80 dark:border-[#232B35] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-white dark:bg-[#11161C] eink:bg-white eink-dark:bg-black space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2 text-[11px] font-mono-num text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                              <span className="truncate font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                                {book.bookTitle}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  onClose();
                                  onOpenLocation(book.bookId, pg.pageNumber);
                                }}
                                className="inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-lg bg-[#1E4D45]/10 dark:bg-[#4DA897]/15 text-[#1E4D45] dark:text-[#7CD0BF] eink:bg-white eink:text-black eink:border eink:border-black eink-dark:bg-black eink-dark:text-white eink-dark:border eink-dark:border-white font-semibold shrink-0"
                              >
                                <span>Open p. {pg.pageNumber}</span>
                              </button>
                            </div>
                            <p className="text-[13px] leading-relaxed text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                              {pg.snippet}
                            </p>
                          </div>
                        ))
                      )}
                    </div>
                  ) : null}

                  {/* Related ontology concepts for 1-tap graph pivoting */}
                  {dossier.concept?.relatedIds && dossier.concept.relatedIds.length > 0 && (
                    <div className="pt-2 border-t border-slate-200/80 dark:border-[#232B35] eink:border-black eink-dark:border-white">
                      <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white mb-2">
                        Connected Clinical Concepts
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {dossier.concept.relatedIds.map((rid) => (
                          <button
                            key={rid}
                            type="button"
                            onClick={() => {
                              setQueryInput(rid.replace(/_/g, ' '));
                              setActiveQuery(rid);
                            }}
                            className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-[#2A333E] eink:border eink:border-black eink-dark:border eink-dark:border-white text-xs font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129]"
                          >
                            {rid.replace(/_/g, ' ')}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* DOSES & TARGETS TAB */}
              {activeTab === 'dosing' && dossier && (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                      Dosing & Regimens ({dossier.dosingFacts.length})
                    </h3>
                    {dossier.dosingFacts.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        No explicit numerical dosing regimens extracted for this concept yet.
                      </p>
                    ) : (
                      dossier.dosingFacts.map(renderFactCard)
                    )}
                  </div>

                  <div className="space-y-2 pt-2 border-t border-slate-200/80 dark:border-[#232B35] eink:border-black eink-dark:border-white">
                    <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                      Physiologic Targets & Thresholds ({dossier.thresholdFacts.length})
                    </h3>
                    {dossier.thresholdFacts.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        No explicit numerical thresholds extracted for this concept yet.
                      </p>
                    ) : (
                      dossier.thresholdFacts.map(renderFactCard)
                    )}
                  </div>
                </div>
              )}

              {/* RED FLAGS & RESCUE TAB */}
              {activeTab === 'safety' && dossier && (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                      Contraindications & Red Flags ({dossier.contraindicationFacts.length})
                    </h3>
                    {dossier.contraindicationFacts.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        No explicit contraindications extracted for this concept yet.
                      </p>
                    ) : (
                      dossier.contraindicationFacts.map(renderFactCard)
                    )}
                  </div>

                  <div className="space-y-2 pt-2 border-t border-slate-200/80 dark:border-[#232B35] eink:border-black eink-dark:border-white">
                    <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                      Rescue Protocols & Mechanisms (
                      {dossier.protocolFacts.length + dossier.mechanismFacts.length})
                    </h3>
                    {[...dossier.protocolFacts, ...dossier.mechanismFacts].length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        No rescue protocols or mechanism statements extracted yet.
                      </p>
                    ) : (
                      [...dossier.protocolFacts, ...dossier.mechanismFacts].map(renderFactCard)
                    )}
                  </div>
                </div>
              )}

              {/* COMPARE BOOKS TAB */}
              {activeTab === 'books' && dossier && (
                <div className="space-y-3">
                  {dossier.bookComparisons.map((bc) => (
                    <div
                      key={bc.bookId}
                      className="rounded-xl border border-slate-200/85 dark:border-[#232B35] eink:border eink:border-black eink-dark:border eink-dark:border-white overflow-hidden"
                    >
                      <div className="px-3.5 py-2.5 bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border-b border-slate-200/70 dark:border-[#1E252D] eink:border-black eink-dark:border-white flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white truncate">
                          {bc.bookTitle}
                        </span>
                        <span className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white shrink-0">
                          {bc.factCount} facts · {bc.hitCount} pages
                        </span>
                      </div>
                      <div className="p-3 space-y-2">
                        {bc.facts.length > 0
                          ? bc.facts.slice(0, 3).map(renderFactCard)
                          : bc.topPages.map((p) => (
                              <button
                                key={`${bc.bookId}_${p.pageNumber}`}
                                type="button"
                                onClick={() => {
                                  onClose();
                                  onOpenLocation(bc.bookId, p.pageNumber);
                                }}
                                className="w-full text-left p-2.5 rounded-lg hover:bg-slate-50 dark:hover:bg-[#19212A] transition-colors flex items-start justify-between gap-2"
                              >
                                <div className="min-w-0">
                                  <div className="text-[11px] font-mono-num font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
                                    p. {p.pageNumber}
                                  </div>
                                  <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200 line-clamp-2">
                                    {p.snippet}
                                  </p>
                                </div>
                                <FileText className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" aria-hidden="true" />
                              </button>
                            ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* WORKSPACE NOTES & CARDS TAB */}
              {activeTab === 'workspace' && (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                      Your Highlights & Notes ({matchingWorkspace.annotations.length})
                    </h3>
                    {matchingWorkspace.annotations.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        No highlights or notes mention this concept yet.
                      </p>
                    ) : (
                      matchingWorkspace.annotations.map((ann) => (
                        <div
                          key={ann.id}
                          className="p-3 rounded-xl border border-slate-200/80 dark:border-[#232B35] eink:border eink:border-black eink-dark:border eink-dark:border-white space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                            <span className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-200 truncate">
                              <Highlighter className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span className="truncate">{ann.bookTitle}</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenLocation(ann.bookId, ann.pageNumber);
                              }}
                              className="font-mono-num text-[#1E4D45] dark:text-[#7CD0BF] hover:underline shrink-0"
                            >
                              p. {ann.pageNumber}
                            </button>
                          </div>
                          {ann.selectedText && (
                            <p className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
                              {ann.selectedText}
                            </p>
                          )}
                          {ann.noteText && (
                            <p className="text-xs italic text-slate-600 dark:text-slate-300">
                              Note: {ann.noteText}
                            </p>
                          )}
                        </div>
                      ))
                    )}
                  </div>

                  <div className="space-y-2 pt-2 border-t border-slate-200/80 dark:border-[#232B35] eink:border-black eink-dark:border-white">
                    <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                      Your FSRS Flashcards ({matchingWorkspace.cards.length})
                    </h3>
                    {matchingWorkspace.cards.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        No flashcards cover this concept yet. Tap &ldquo;Make Cloze Card&rdquo; on any citation above.
                      </p>
                    ) : (
                      matchingWorkspace.cards.map((card) => (
                        <div
                          key={card.id}
                          className="p-3 rounded-xl border border-slate-200/80 dark:border-[#232B35] eink:border eink:border-black eink-dark:border eink-dark:border-white space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                            <span className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-200 truncate">
                              <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span className="truncate">{card.topicTitle}</span>
                            </span>
                            <span className="font-mono-num shrink-0">
                              {card.stabilityDays.toFixed(1)}d stability · {card.lapses} lapses
                            </span>
                          </div>
                          <p className="text-xs font-medium text-slate-900 dark:text-slate-100">
                            {card.front}
                          </p>
                          <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2">
                            {card.back}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
