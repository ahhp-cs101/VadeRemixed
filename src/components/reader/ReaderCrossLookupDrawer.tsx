import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  BookOpen,
  ChevronRight,
  FileText,
  Highlighter,
  Layers,
  Library,
  Search,
  SearchCheck,
  X,
} from 'lucide-react';
import type {
  PdfAnnotation,
  StudyCard,
  TextbookMeta,
  TopicSection,
} from '../../types/vade';
import type { IndexedPageTextEntry } from '../../lib/searchIndexEngine';
import {
  buildCrossTextbookLookup,
  extractClinicalLookupKeywords,
  type CrossLookupHit,
  type CrossLookupHitKind,
  type CrossLookupScope,
  type HighlightedSnippetSegment,
} from '../../lib/crossTextbookLookup';
import { useBackHandler } from '../../lib/backNavigation';
import { useDialogFocus } from '../../lib/focusManagement';
import { useScrollLock } from '../../lib/scrollLock';

interface ReaderCrossLookupDrawerProps {
  open: boolean;
  initialQuery: string;
  activeBook: TextbookMeta;
  activeTopic?: TopicSection | null;
  allBooks: TextbookMeta[];
  annotations: PdfAnnotation[];
  cards: StudyCard[];
  indexedPagesByBook?: Record<string, IndexedPageTextEntry[]>;
  onClose: () => void;
  onJumpToLocation: (bookId: string, pageNumber: number, topicId?: string) => void;
  onOpenIndexSettings?: () => void;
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

export const ReaderCrossLookupDrawer: React.FC<ReaderCrossLookupDrawerProps> = ({
  open,
  initialQuery,
  activeBook,
  activeTopic,
  allBooks,
  annotations,
  cards,
  indexedPagesByBook,
  onClose,
  onJumpToLocation,
  onOpenIndexSettings,
}) => {
  const drawerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(initialQuery);
  const [scope, setScope] = useState<CrossLookupScope>(() =>
    allBooks.length > 1 ? 'other_books' : 'all'
  );
  const [expandedBookIds, setExpandedBookIds] = useState<Set<string>>(() => new Set());

  useScrollLock(open);
  useDialogFocus(open, { initialFocusRef: inputRef, containerRef: drawerRef });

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
    if (open) {
      setQuery(initialQuery);
      setExpandedBookIds(new Set());
      setScope(allBooks.length > 1 ? 'other_books' : 'all');
    }
  }, [open, initialQuery, allBooks.length]);

  const topicKeywords = useMemo(() => {
    if (!open || !activeTopic) return [];
    return extractClinicalLookupKeywords(
      {
        topicTitle: activeTopic.title,
        chapterTitle: activeTopic.chapterTitle,
        contextBreadcrumb: activeTopic.contextBreadcrumb,
        localExcerpt: activeTopic.localExcerpt,
      },
      5
    );
  }, [open, activeTopic]);

  const lookup = useMemo(() => {
    if (!open) return null;
    return buildCrossTextbookLookup({
      activeBookId: activeBook.id,
      activeTopicId: activeTopic?.id,
      keywords: topicKeywords,
      customQuery: query.trim() || undefined,
      scope,
      books: allBooks,
      annotations,
      cards,
      indexedPagesByBook,
      limit: 30,
    });
  }, [
    open,
    activeBook.id,
    activeTopic?.id,
    topicKeywords,
    query,
    scope,
    allBooks,
    annotations,
    cards,
    indexedPagesByBook,
  ]);

  const extraSynonymHints = useMemo(() => {
    if (!open || !lookup) return [];
    const activeTerm = query.trim().toLowerCase();
    if (!activeTerm) return [];
    return lookup.expandedVariants
      .filter((v) => v.toLowerCase() !== activeTerm && v.length >= 3)
      .slice(0, 4);
  }, [open, query, lookup]);

  const otherBooksIndexedPagesCount = useMemo(() => {
    if (!open || !indexedPagesByBook) return 0;
    let total = 0;
    for (const b of allBooks) {
      if (b.id === activeBook.id) continue;
      total += indexedPagesByBook[b.id]?.length ?? 0;
    }
    return total;
  }, [open, allBooks, activeBook.id, indexedPagesByBook]);

  if (!open || !lookup) return null;

  const toggleExpandBook = (bookId: string) => {
    setExpandedBookIds((prev) => {
      const next = new Set(prev);
      if (next.has(bookId)) next.delete(bookId);
      else next.add(bookId);
      return next;
    });
  };

  const handleSelectHit = (hit: CrossLookupHit) => {
    if (hit.bookId === 'manual') return;
    onJumpToLocation(hit.bookId, hit.pageNumber, hit.topicId);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="In-reader cross-textbook lookup"
      data-testid="reader-cross-lookup-drawer"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/45 flex justify-end overscroll-none vade-backdrop-in"
    >
      <div
        ref={drawerRef}
        className="w-full max-w-md h-full rounded-l-2xl bg-white dark:bg-[#11161C] eink:bg-white eink-dark:bg-black border-l border-slate-200 dark:border-[#232B35] eink:border-l-[1.5px] eink:border-black eink-dark:border-l-[1.5px] eink-dark:border-white shadow-2xl flex flex-col overflow-hidden vade-drawer-right"
      >
        {/* Header */}
        <div className="pt-safe border-b border-slate-200 dark:border-[#1E252D] eink:border-black eink-dark:border-white shrink-0">
          <div className="px-4 py-3.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Library
                className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <h2 className="font-display text-sm font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white truncate">
                  Cross-Book Lookup
                </h2>
                <p className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                  {lookup.hits.length} {lookup.hits.length === 1 ? 'match' : 'matches'}
                  {lookup.otherBookVolumeCount > 0
                    ? ` across ${lookup.otherBookVolumeCount} other ${lookup.otherBookVolumeCount === 1 ? 'book' : 'books'}`
                    : ''}
                </p>
              </div>
            </div>
            <button
              type="button"
              aria-label="Close cross-book lookup"
              data-testid="reader-cross-lookup-close"
              onClick={onClose}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white eink:text-black eink-dark:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Controls */}
        <div className="px-4 py-3 border-b border-slate-100 dark:border-[#1B222A] eink:border-black eink-dark:border-white space-y-2.5 shrink-0">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400 dark:text-slate-500 eink:text-black eink-dark:text-white"
              aria-hidden="true"
            />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search drug, syndrome, or passage across library…"
              aria-label="Cross-book lookup query"
              data-testid="reader-cross-lookup-query-input"
              className="w-full min-h-[42px] pl-8 pr-10 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-xs text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white focus:outline-none focus:border-[#1E4D45] dark:focus:border-[#4DA897]"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear query"
                onClick={() => setQuery('')}
                className="absolute right-0.5 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 eink:text-black eink-dark:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div
            role="tablist"
            aria-label="Reader lookup scope"
            className="grid grid-cols-3 gap-0.5 p-0.5 rounded-2xl bg-slate-100 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black eink:border eink:border-black eink-dark:border eink-dark:border-white"
          >
            {SCOPE_TABS.map((tab) => {
              const active = scope === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`reader-lookup-scope-${tab.id}`}
                  onClick={() => setScope(tab.id)}
                  className={`min-h-[40px] px-2 rounded-xl text-[11px] font-medium transition-colors whitespace-nowrap ${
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

          {topicKeywords.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {topicKeywords.map((kw) => {
                const active = query.trim().toLowerCase() === kw.toLowerCase();
                return (
                  <button
                    key={kw}
                    type="button"
                    onClick={() => setQuery(active ? '' : kw)}
                    className={`min-h-[38px] sm:min-h-[34px] max-w-[180px] px-2.5 py-1 rounded-xl text-[11px] font-medium truncate transition-colors ${
                      active
                        ? 'bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black'
                        : 'border border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white'
                    }`}
                  >
                    {kw}
                  </button>
                );
              })}
            </div>
          )}

          {extraSynonymHints.length > 0 && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 truncate">
              Also matching: {extraSynonymHints.join(' · ')}
            </p>
          )}
        </div>

        {/* Grouped Results */}
        <div
          data-vade-scroll-container="true"
          className="flex-1 overflow-y-auto overscroll-contain p-4 pb-[calc(1rem+max(0px,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] space-y-2.5"
        >
          {lookup.bookGroups.length > 0 ? (
            lookup.bookGroups.map((group) => {
              const isExpanded = expandedBookIds.has(group.bookId);
              const groupHits = [group.topHit, ...group.extraHits];
              const visibleHits = isExpanded ? groupHits : groupHits.slice(0, 3);
              const hiddenCount = Math.max(0, groupHits.length - visibleHits.length);

              return (
                <div
                  key={group.bookId}
                  className="rounded-xl border border-slate-200/85 dark:border-[#232B35] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-slate-50/55 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black overflow-hidden"
                >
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

                  <div className="divide-y divide-slate-200/60 dark:divide-[#1D242C] eink:divide-black/30 eink-dark:divide-white/30">
                    {visibleHits.map((hit) => (
                      <button
                        key={hit.id}
                        type="button"
                        data-testid="reader-cross-lookup-hit"
                        onClick={() => handleSelectHit(hit)}
                        className="w-full text-left px-3 py-2.5 hover:bg-slate-100/80 dark:hover:bg-[#161E26] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 transition-colors"
                      >
                        <div className="flex items-start justify-between gap-2 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0 flex-1">
                            <span className="text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0">
                              <HitKindIcon kind={hit.kind} />
                            </span>
                            <span className="text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                              {hit.title}
                            </span>
                          </div>
                          <span className="inline-flex items-center gap-0.5 text-[11px] font-mono-num text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white shrink-0">
                            <span>p. {hit.pageNumber}</span>
                            <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          </span>
                        </div>
                        {hit.snippet && (
                          <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200 line-clamp-3 break-words">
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
                      className="w-full min-h-[40px] px-3 py-2 text-left text-[11px] font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white border-t border-slate-200/70 dark:border-[#1E252D] eink:border-black/40 eink-dark:border-white/40"
                    >
                      Show +{hiddenCount} more in {group.bookTitle}
                    </button>
                  )}
                </div>
              );
            })
          ) : (
            <div className="rounded-xl border border-slate-200/80 dark:border-[#232B35] eink:border-black eink-dark:border-white p-4 space-y-2.5">
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200">
                {query.trim()
                  ? `No offline matches for "${query.trim()}" in ${
                      scope === 'other_books'
                        ? 'other textbooks'
                        : scope === 'notes_pins'
                        ? 'notes & flashcards'
                        : 'your library'
                    }.`
                  : 'Enter a clinical drug, syndrome, or concept—or tap a topic term above—to compare how your other textbooks cover it.'}
              </p>
              {scope === 'other_books' && allBooks.length > 1 && (
                <button
                  type="button"
                  onClick={() => setScope('all')}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-black eink-dark:border-white text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
                >
                  Search All Library Instead
                </button>
              )}
              {allBooks.length > 1 && otherBooksIndexedPagesCount === 0 && onOpenIndexSettings && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenIndexSettings();
                  }}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl border border-[#1E4D45]/35 dark:border-[#4DA897]/40 eink:border-black eink-dark:border-white text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white"
                >
                  <SearchCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Index Library Offline</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
