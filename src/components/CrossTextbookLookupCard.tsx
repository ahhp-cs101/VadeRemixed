import React, { useEffect, useMemo, useState } from 'react';
import {
  Bookmark,
  BookOpen,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FileText,
  Highlighter,
  Layers,
  Library,
  Search,
  SearchCheck,
  X,
} from 'lucide-react';
import type {
  FocusedPassage,
  PdfAnnotation,
  StudyCard,
  TextbookMeta,
  TopicSection,
} from '../types/vade';
import type { IndexedPageTextEntry } from '../lib/searchIndexEngine';
import {
  buildCrossTextbookLookup,
  extractClinicalLookupKeywords,
  type CrossLookupHit,
  type CrossLookupHitKind,
  type CrossLookupScope,
  type HighlightedSnippetSegment,
} from '../lib/crossTextbookLookup';
import { loadLookupCollapsed, saveLookupCollapsed } from '../lib/aiStudyClient';
import { intelligenceEngine } from '../lib/intelligenceClient';
import type { Bm25SearchHit } from '../lib/invertedSearchEngine';

interface CrossTextbookLookupCardProps {
  activeBook: TextbookMeta;
  activeTopic: TopicSection;
  activePassage?: FocusedPassage | null;
  allBooks: TextbookMeta[];
  annotations: PdfAnnotation[];
  cards: StudyCard[];
  indexedPagesByBook?: Record<string, IndexedPageTextEntry[]>;
  onOpenLocation: (bookId: string, pageNumber: number, topicId?: string) => void;
  onOpenReview: () => void;
  onOpenIndexSettings?: () => void;
  onOpenConceptDossier?: (queryOrConceptId: string) => void;
}

const SCOPE_TABS: { id: CrossLookupScope; label: string }[] = [
  { id: 'other_books', label: 'Other Books' },
  { id: 'all', label: 'All Library' },
  { id: 'notes_pins', label: 'Notes & Pins' },
];

function HitKindIcon({ kind }: { kind: CrossLookupHitKind }) {
  const cls = 'w-3.5 h-3.5 shrink-0';
  switch (kind) {
    case 'topic':
      return <BookOpen className={cls} aria-hidden="true" />;
    case 'page_text':
      return <FileText className={cls} aria-hidden="true" />;
    case 'bookmark':
      return <Bookmark className={cls} aria-hidden="true" />;
    case 'annotation':
      return <Highlighter className={cls} aria-hidden="true" />;
    case 'card':
      return <Layers className={cls} aria-hidden="true" />;
  }
}

function HighlightedSnippet({
  segments,
  fallback,
}: {
  segments?: HighlightedSnippetSegment[];
  fallback?: string;
}) {
  if (!segments || segments.length === 0) {
    return fallback ? <>{fallback}</> : null;
  }
  return (
    <>
      {segments.map((seg, idx) =>
        seg.highlighted ? (
          <mark
            key={idx}
            className="rounded-xs bg-[#1E4D45]/15 dark:bg-[#4DA897]/25 eink:bg-neutral-200 eink-dark:bg-neutral-700 text-[#143731] dark:text-[#A3E4D7] eink:text-black eink-dark:text-white font-semibold px-0.5"
          >
            {seg.text}
          </mark>
        ) : (
          <React.Fragment key={idx}>{seg.text}</React.Fragment>
        )
      )}
    </>
  );
}

export const CrossTextbookLookupCard: React.FC<CrossTextbookLookupCardProps> = ({
  activeBook,
  activeTopic,
  activePassage,
  allBooks,
  annotations,
  cards,
  indexedPagesByBook,
  onOpenLocation,
  onOpenReview,
  onOpenIndexSettings,
  onOpenConceptDossier,
}) => {
  const [collapsed, setCollapsed] = useState<boolean>(() => loadLookupCollapsed());
  const [selectedKeyword, setSelectedKeyword] = useState<string | null>(null);
  const [customQuery, setCustomQuery] = useState<string>('');
  const [scope, setScope] = useState<CrossLookupScope>(() =>
    allBooks.length > 1 ? 'other_books' : 'all'
  );
  const [expandedBookIds, setExpandedBookIds] = useState<Set<string>>(() => new Set());
  const [workerBm25Hits, setWorkerBm25Hits] = useState<Bm25SearchHit[]>([]);
  const [workerLatencyMs, setWorkerLatencyMs] = useState<number | null>(null);

  useEffect(() => {
    setSelectedKeyword(null);
    setCustomQuery('');
    setExpandedBookIds(new Set());
  }, [activeBook.id, activeTopic.id, activePassage?.id]);

  // Default to All Library if only 1 book is imported, Other Books when 2+ books exist
  useEffect(() => {
    if (allBooks.length <= 1 && scope === 'other_books') {
      setScope('all');
    }
  }, [allBooks.length, scope]);

  const keywords = useMemo(
    () =>
      extractClinicalLookupKeywords(
        {
          topicTitle: activeTopic.title,
          chapterTitle: activeTopic.chapterTitle,
          contextBreadcrumb: activeTopic.contextBreadcrumb,
          passageHeading: activePassage?.heading,
          passageExcerpt: activePassage?.excerpt,
          clinicalTerms: activePassage?.clinicalTerms,
          localExcerpt: activeTopic.localExcerpt,
        },
        6
      ),
    [
      activeTopic.title,
      activeTopic.chapterTitle,
      activeTopic.contextBreadcrumb,
      activeTopic.localExcerpt,
      activePassage?.heading,
      activePassage?.excerpt,
      activePassage?.clinicalTerms,
    ]
  );

  const activeLookupQuery = useMemo(() => {
    if (customQuery.trim()) return customQuery.trim();
    if (selectedKeyword) return selectedKeyword;
    return keywords.slice(0, 3).join(' ');
  }, [customQuery, selectedKeyword, keywords]);

  // Off-thread BM25 inverted query when expanded (zero 50MB main-thread page hydration!)
  useEffect(() => {
    if (collapsed || scope === 'notes_pins') {
      setWorkerBm25Hits([]);
      setWorkerLatencyMs(null);
      return;
    }
    const q = activeLookupQuery.trim();
    if (q.length < 2) {
      setWorkerBm25Hits([]);
      setWorkerLatencyMs(null);
      return;
    }

    let cancelled = false;
    const compactBooks = allBooks.map((b) => ({ id: b.id, title: b.title }));
    intelligenceEngine
      .searchBM25({
        query: q,
        books: compactBooks,
        excludeBookId: scope === 'other_books' ? activeBook.id : undefined,
        includeReferences: false,
        limit: 24,
      })
      .then((res) => {
        if (!cancelled) {
          setWorkerBm25Hits(res.hits);
          setWorkerLatencyMs(res.latencyMs);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setWorkerBm25Hits([]);
          setWorkerLatencyMs(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [collapsed, scope, activeLookupQuery, allBooks, activeBook.id]);

  // Convert off-thread BM25 hits into lightweight per-book entries when main-thread map isn't provided
  const effectiveIndexedPagesByBook = useMemo(() => {
    if (indexedPagesByBook && Object.keys(indexedPagesByBook).length > 0) {
      return indexedPagesByBook;
    }
    if (workerBm25Hits.length === 0) return undefined;
    const map: Record<string, IndexedPageTextEntry[]> = {};
    for (const hit of workerBm25Hits) {
      if (!map[hit.bookId]) map[hit.bookId] = [];
      map[hit.bookId].push({
        id: `${hit.bookId}::${hit.pageNumber}`,
        bookId: hit.bookId,
        pageNumber: hit.pageNumber,
        text: hit.snippet,
        updatedAt: 0,
        indexVersion: 2,
        isReferencePage: hit.isReferencePage,
      });
    }
    return map;
  }, [indexedPagesByBook, workerBm25Hits]);

  const lookup = useMemo(
    () =>
      buildCrossTextbookLookup({
        activeBookId: activeBook.id,
        activeTopicId: activeTopic.id,
        keywords,
        selectedKeyword: customQuery.trim() ? null : selectedKeyword,
        customQuery: customQuery.trim() || undefined,
        scope,
        books: allBooks,
        annotations,
        cards,
        indexedPagesByBook: effectiveIndexedPagesByBook,
        limit: 24,
      }),
    [
      activeBook.id,
      activeTopic.id,
      keywords,
      selectedKeyword,
      customQuery,
      scope,
      allBooks,
      annotations,
      cards,
      effectiveIndexedPagesByBook,
    ]
  );

  const otherBooksIndexedPagesCount = useMemo(() => {
    let total = 0;
    for (const book of allBooks) {
      if (book.id === activeBook.id) continue;
      total += book.indexedPageCount ?? indexedPagesByBook?.[book.id]?.length ?? 0;
    }
    return total;
  }, [allBooks, activeBook.id, indexedPagesByBook]);

  const handleToggle = () => {
    setCollapsed((prev) => {
      const next = !prev;
      saveLookupCollapsed(next);
      return next;
    });
  };

  const handleSelectHit = (hit: CrossLookupHit) => {
    if (hit.kind === 'card' && hit.bookId === 'manual') {
      onOpenReview();
      return;
    }
    onOpenLocation(hit.bookId, hit.pageNumber, hit.topicId);
  };

  const toggleExpandBook = (bookId: string) => {
    setExpandedBookIds((prev) => {
      const next = new Set(prev);
      if (next.has(bookId)) next.delete(bookId);
      else next.add(bookId);
      return next;
    });
  };

  const totalHits = lookup.hits.length;
  const otherVolumeCount = lookup.otherBookVolumeCount;

  // Show expanded synonyms only when user has a focused query or single keyword and synonyms exist
  const extraSynonymHints = useMemo(() => {
    const activeTerm = (customQuery.trim() || selectedKeyword || '').toLowerCase();
    if (!activeTerm) return [];
    return lookup.expandedVariants
      .filter((v) => v.toLowerCase() !== activeTerm && v.length >= 3)
      .slice(0, 4);
  }, [customQuery, selectedKeyword, lookup.expandedVariants]);

  return (
    <section
      aria-labelledby="cross-lookup-heading"
      data-testid="cross-lookup-panel"
      className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white overflow-hidden"
    >
      <button
        type="button"
        onClick={handleToggle}
        aria-expanded={!collapsed}
        data-testid="cross-lookup-toggle"
        className="w-full px-4 py-3 sm:px-5 flex items-center justify-between gap-2 text-left hover:bg-slate-50/80 dark:hover:bg-[#182028] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 transition-colors"
      >
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 min-w-0">
          <span className="inline-flex items-center gap-1.5 min-w-0">
            <Library
              className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
              aria-hidden="true"
            />
            <h2
              id="cross-lookup-heading"
              className="font-display text-sm sm:text-base font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white truncate"
            >
              Cross-Textbook Lookup
            </h2>
          </span>

          <span className="text-[11px] font-mono-num text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white shrink-0">
            {totalHits === 0
              ? 'No matches'
              : otherVolumeCount > 0
              ? `${otherVolumeCount} other ${otherVolumeCount === 1 ? 'volume' : 'volumes'} · ${totalHits} ${totalHits === 1 ? 'match' : 'matches'}`
              : `${totalHits} ${totalHits === 1 ? 'match' : 'matches'}`}
          </span>
        </div>

        <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg text-slate-400 dark:text-slate-500 eink:text-black eink-dark:text-white shrink-0">
          {collapsed ? (
            <ChevronDown className="w-4 h-4" aria-hidden="true" />
          ) : (
            <ChevronUp className="w-4 h-4" aria-hidden="true" />
          )}
        </span>
      </button>

      {!collapsed && (
        <div
          data-testid="cross-lookup-body"
          className="px-4 pb-4 pt-3 sm:px-5 border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white space-y-3"
        >
          {/* Custom Clinical Query Input + Scope Tabs */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400 dark:text-slate-500 eink:text-black eink-dark:text-white"
                aria-hidden="true"
              />
              <input
                type="text"
                value={customQuery}
                onChange={(e) => {
                  setCustomQuery(e.target.value);
                  if (e.target.value.trim()) setSelectedKeyword(null);
                }}
                placeholder="Compare drug, protocol, or concept across books…"
                aria-label="Search across textbooks"
                data-testid="cross-lookup-query-input"
                className="w-full min-h-[36px] pl-8 pr-7 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-xs text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#1E4D45] dark:focus:border-[#4DA897]"
              />
              {customQuery && (
                <button
                  type="button"
                  aria-label="Clear lookup search"
                  onClick={() => setCustomQuery('')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 eink:text-black eink-dark:text-white"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            <div
              role="tablist"
              aria-label="Cross-textbook lookup scope"
              className="grid grid-cols-3 gap-0.5 p-0.5 rounded-xl bg-slate-100 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black eink:border eink:border-black eink-dark:border eink-dark:border-white shrink-0"
            >
              {SCOPE_TABS.map((tab) => {
                const active = scope === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`cross-lookup-scope-${tab.id}`}
                    onClick={() => setScope(tab.id)}
                    className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-slate-900 dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Clickable clinical keyword filters */}
          {keywords.length > 0 && (
            <div
              role="group"
              aria-label="Filter cross-textbook lookup by clinical keyword"
              className="flex flex-wrap items-center gap-1.5"
            >
              <button
                type="button"
                data-testid="cross-lookup-kw-all"
                aria-pressed={!customQuery.trim() && selectedKeyword === null}
                onClick={() => {
                  setCustomQuery('');
                  setSelectedKeyword(null);
                }}
                className={`min-h-[30px] max-w-full px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors truncate ${
                  !customQuery.trim() && selectedKeyword === null
                    ? 'bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black'
                    : 'border border-slate-200 dark:border-[#252E38] eink:border eink:border-black eink-dark:border eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900'
                }`}
              >
                Topic Terms
              </button>
              {keywords.map((kw) => {
                const active = !customQuery.trim() && selectedKeyword === kw;
                return (
                  <button
                    key={kw}
                    type="button"
                    data-testid={`cross-lookup-kw-${kw.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
                    aria-pressed={active}
                    onClick={() => {
                      setCustomQuery('');
                      setSelectedKeyword((prev) => (prev === kw ? null : kw));
                    }}
                    className={`min-h-[30px] max-w-[200px] px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors truncate ${
                      active
                        ? 'bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black'
                        : 'border border-slate-200 dark:border-[#252E38] eink:border eink:border-black eink-dark:border eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900'
                    }`}
                  >
                    {kw}
                  </button>
                );
              })}
            </div>
          )}

          {/* Subtle synonym / latency + 1-tap Concept Dossier action row */}
          {(extraSynonymHints.length > 0 || onOpenConceptDossier) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p
                data-testid="cross-lookup-synonyms-note"
                className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 truncate min-w-0"
              >
                {extraSynonymHints.length > 0
                  ? `Also matching: ${extraSynonymHints.join(' · ')}`
                  : workerLatencyMs !== null
                  ? `BM25 offline index · ${workerLatencyMs}ms`
                  : 'Compare extracted doses, targets & red flags across volumes'}
              </p>

              {onOpenConceptDossier && activeLookupQuery.trim().length >= 2 && (
                <button
                  type="button"
                  data-testid="cross-lookup-open-dossier-btn"
                  onClick={() => onOpenConceptDossier(customQuery.trim() || selectedKeyword || activeTopic.title)}
                  className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg border border-[#1E4D45]/35 dark:border-[#4DA897]/40 eink:border eink:border-black eink-dark:border eink-dark:border-white text-[11px] font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-[#1E4D45]/[0.06] dark:hover:bg-[#4DA897]/15 whitespace-nowrap shrink-0"
                >
                  <span>Concept Dossier</span>
                  <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {/* Grouped Per-Textbook Comparison Cards */}
          {lookup.bookGroups.length > 0 ? (
            <div className="space-y-2.5">
              {lookup.bookGroups.map((group) => {
                const isExpanded = expandedBookIds.has(group.bookId);
                const groupHits = [group.topHit, ...group.extraHits];
                const visibleHits = isExpanded ? groupHits : groupHits.slice(0, 2);
                const hiddenCount = Math.max(0, groupHits.length - visibleHits.length);

                return (
                  <div
                    key={group.bookId}
                    data-testid={`cross-lookup-book-group-${group.bookId}`}
                    className="rounded-xl border border-slate-200/85 dark:border-[#232B35] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-slate-50/55 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black overflow-hidden"
                  >
                    {/* Textbook Group Header */}
                    <div className="px-3 py-2 flex items-center justify-between gap-2 border-b border-slate-200/70 dark:border-[#1E252D] eink:border-black eink-dark:border-white">
                      <span
                        className={`text-xs font-semibold truncate ${
                          group.isOtherBook
                            ? 'text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white'
                            : 'text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white'
                        }`}
                      >
                        {group.bookTitle}
                      </span>
                      <span className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 shrink-0">
                        {group.totalHitCount} {group.totalHitCount === 1 ? 'hit' : 'hits'}
                      </span>
                    </div>

                    {/* Hits inside this textbook */}
                    <div className="divide-y divide-slate-200/60 dark:divide-[#1D242C] eink:divide-black/30 eink-dark:divide-white/30">
                      {visibleHits.map((hit) => (
                        <button
                          key={hit.id}
                          type="button"
                          data-testid="cross-lookup-hit"
                          onClick={() => handleSelectHit(hit)}
                          aria-label={`Open ${hit.title} in ${hit.bookTitle}, page ${hit.pageNumber}`}
                          className="w-full text-left px-3 py-2.5 hover:bg-slate-100/80 dark:hover:bg-[#161E26] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 transition-colors overflow-hidden"
                        >
                          <div className="flex items-start justify-between gap-2 min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0 flex-1">
                              <span
                                className={
                                  hit.isOtherBook
                                    ? 'text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0'
                                    : 'text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white shrink-0'
                                }
                              >
                                <HitKindIcon kind={hit.kind} />
                              </span>
                              <span className="text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                                {hit.title}
                              </span>
                              {hit.categoryLabel && (
                                <span className="hidden sm:inline text-[11px] text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-300 shrink-0">
                                  · {hit.categoryLabel}
                                </span>
                              )}
                            </div>

                            <span className="inline-flex items-center gap-0.5 text-[11px] font-mono-num text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white shrink-0">
                              <span>
                                {hit.bookId === 'manual' ? 'Review' : `p. ${hit.pageNumber}`}
                              </span>
                              <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            </span>
                          </div>

                          {hit.snippet && (
                            <p className="mt-1 text-[11px] sm:text-xs leading-relaxed text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200 line-clamp-2 break-words">
                              <HighlightedSnippet
                                segments={hit.snippetSegments}
                                fallback={hit.snippet}
                              />
                            </p>
                          )}
                        </button>
                      ))}
                    </div>

                    {hiddenCount > 0 && (
                      <button
                        type="button"
                        onClick={() => toggleExpandBook(group.bookId)}
                        className="w-full px-3 py-1.5 text-left text-[11px] font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white border-t border-slate-200/70 dark:border-[#1E252D] eink:border-black/40 eink-dark:border-white/40 hover:bg-slate-100/70 dark:hover:bg-[#161E26]"
                      >
                        Show +{hiddenCount} more in {group.bookTitle}
                      </button>
                    )}
                    {isExpanded && groupHits.length > 2 && (
                      <button
                        type="button"
                        onClick={() => toggleExpandBook(group.bookId)}
                        className="w-full px-3 py-1.5 text-left text-[11px] font-medium text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white border-t border-slate-200/70 dark:border-[#1E252D] eink:border-black/40 eink-dark:border-white/40 hover:bg-slate-100/70 dark:hover:bg-[#161E26]"
                      >
                        Collapse extra matches
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2.5">
              <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 break-words">
                {customQuery.trim()
                  ? `No offline cross-references matched "${customQuery.trim()}" in ${
                      scope === 'other_books'
                        ? 'other textbooks'
                        : scope === 'notes_pins'
                        ? 'notes & flashcards'
                        : 'your library'
                    }.`
                  : selectedKeyword
                  ? `No offline cross-references matched "${selectedKeyword}" yet. Switch to "All Library" or tap "Topic Terms" to broaden.`
                  : allBooks.length <= 1
                  ? 'Import additional textbooks or index your current volume offline to cross-reference drugs, protocols, and parallel chapters.'
                  : 'No parallel sections or indexed pages matched yet. Index your textbooks offline for full-text cross-referencing across every volume.'}
              </p>

              {allBooks.length > 1 && otherBooksIndexedPagesCount === 0 && onOpenIndexSettings && (
                <button
                  type="button"
                  data-testid="cross-lookup-index-cta"
                  onClick={onOpenIndexSettings}
                  className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg border border-[#1E4D45]/35 dark:border-[#4DA897]/40 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-[#1E4D45]/[0.06] dark:hover:bg-[#4DA897]/10"
                >
                  <SearchCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Index Library Offline</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
