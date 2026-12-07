import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookMarked,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FilePlus2,
  Layers,
  Library,
  RotateCcw,
  Search,
  Shuffle,
  Square,
  X,
} from 'lucide-react';
import type {
  PdfAnnotation,
  StudyCard,
  TextbookMeta,
  TopicSection,
} from '../types/vade';
import type { IndexedPageTextEntry } from '../lib/searchIndexEngine';
import {
  buildExploreTopicFeed,
  computeBookProgress,
  findTopicForPage,
  pickBalancedRandomTopics,
  type ExploreScopeMode,
  type ExploreTopicStatusFilter,
} from '../lib/topicEngine';
import {
  buildCrossTextbookLookup,
  extractClinicalLookupKeywords,
} from '../lib/crossTextbookLookup';

interface ExploreViewProps {
  books: TextbookMeta[];
  dueCards: StudyCard[];
  allCards: StudyCard[];
  allAnnotations: PdfAnnotation[];
  indexedPagesByBook?: Record<string, IndexedPageTextEntry[]>;
  onOpenBook: (bookId: string, pageNumber?: number, topicId?: string) => void;
  onOpenReview: () => void;
  onOpenLibrary: () => void;
  onImportPdf: () => void;
  onOpenSetup?: () => void;
  onRequestLoadIndexedPages?: () => void;
  onToggleTopicComplete?: (bookId: string, topicId: string) => void;
  onMarkTopicUnread?: (bookId: string, topicId: string) => void;
}

const STATUS_TABS: { id: ExploreTopicStatusFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'completed', label: 'Done' },
];

const SCOPE_OPTIONS: { id: ExploreScopeMode; label: string }[] = [
  { id: 'all', label: 'All Library' },
  { id: 'multi', label: 'Multiple Books' },
  { id: 'single', label: 'One Book' },
];

const PAGE_STEP = 40;
const RANDOM_PICK_COUNT = 6;

interface RelatedBooksPanelProps {
  book: TextbookMeta;
  topic: TopicSection;
  allBooks: TextbookMeta[];
  allAnnotations: PdfAnnotation[];
  allCards: StudyCard[];
  indexedPagesByBook?: Record<string, IndexedPageTextEntry[]>;
  onOpenBook: (bookId: string, pageNumber?: number, topicId?: string) => void;
}

const RelatedBooksPanel: React.FC<RelatedBooksPanelProps> = React.memo(({
  book,
  topic,
  allBooks,
  allAnnotations,
  allCards,
  indexedPagesByBook,
  onOpenBook,
}) => {
  const lookup = useMemo(() => {
    const keywords = extractClinicalLookupKeywords(
      {
        topicTitle: topic.title,
        chapterTitle: topic.chapterTitle,
        contextBreadcrumb: topic.contextBreadcrumb,
        localExcerpt: topic.localExcerpt,
      },
      5
    );
    return buildCrossTextbookLookup({
      activeBookId: book.id,
      activeTopicId: topic.id,
      keywords,
      scope: 'other_books',
      books: allBooks,
      annotations: allAnnotations,
      cards: allCards,
      indexedPagesByBook,
      limit: 12,
    });
  }, [book.id, topic, allBooks, allAnnotations, allCards, indexedPagesByBook]);

  if (lookup.bookGroups.length === 0) {
    return (
      <div className="mt-3 pt-3 border-t border-slate-100 dark:border-[#1E252D] eink:border-black/40 eink-dark:border-white/40 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
        No matching chapters found in your other textbooks for this topic yet.
      </div>
    );
  }

  return (
    <div
      data-testid={`explore-related-panel-${topic.id}`}
      className="mt-3 pt-3 border-t border-slate-100 dark:border-[#1E252D] eink:border-black/40 eink-dark:border-white/40 space-y-2"
    >
      <p className="text-[11px] font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
        Connected in {lookup.bookGroups.length}{' '}
        {lookup.bookGroups.length === 1 ? 'other textbook' : 'other textbooks'}
      </p>
      <div className="divide-y divide-slate-100 dark:divide-[#1E252D] eink:divide-black/30 eink-dark:divide-white/30 rounded-xl border border-slate-200/80 dark:border-[#232B35] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-slate-50/60 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black overflow-hidden">
        {lookup.bookGroups.slice(0, 5).map((group) => {
          const hit = group.topHit;
          return (
            <button
              key={group.bookId}
              type="button"
              onClick={() => onOpenBook(hit.bookId, hit.pageNumber, hit.topicId)}
              className="w-full px-3 py-2.5 text-left flex items-center justify-between gap-2.5 hover:bg-slate-100/80 dark:hover:bg-[#171F28] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 transition-colors"
            >
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                  {hit.title}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                  {group.bookTitle} · <span className="font-mono-num">p. {hit.pageNumber}</span>
                  {group.totalHitCount > 1 ? ` · +${group.totalHitCount - 1} more` : ''}
                </p>
              </div>
              <ChevronRight
                className="w-4 h-4 text-slate-400 dark:text-slate-500 eink:text-black eink-dark:text-white shrink-0"
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>
    </div>
  );
});

export const ExploreView: React.FC<ExploreViewProps> = ({
  books,
  dueCards,
  allCards,
  allAnnotations,
  indexedPagesByBook,
  onOpenBook,
  onOpenReview,
  onOpenLibrary,
  onImportPdf,
  onOpenSetup,
  onRequestLoadIndexedPages,
  onToggleTopicComplete,
  onMarkTopicUnread,
}) => {
  const [scopeMode, setScopeMode] = useState<ExploreScopeMode>('all');
  const [singleBookId, setSingleBookId] = useState<string | null>(null);
  const [multiBookIds, setMultiBookIds] = useState<string[]>([]);
  const [statusFilter, setStatusFilter] = useState<ExploreTopicStatusFilter>('all');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [shuffleSeed, setShuffleSeed] = useState(0);
  const [randomSeed, setRandomSeed] = useState(1);
  const [excludeRandomKeys, setExcludeRandomKeys] = useState<Set<string>>(() => new Set());
  const [showAllMatching, setShowAllMatching] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(PAGE_STEP);
  const [expandedRelatedTopicKey, setExpandedRelatedTopicKey] = useState<string | null>(null);

  // Keep singleBookId and multiBookIds valid when library changes
  useEffect(() => {
    const validIds = new Set(books.map((b) => b.id));
    if (singleBookId && !validIds.has(singleBookId)) {
      setSingleBookId(books[0]?.id ?? null);
    }
    setMultiBookIds((prev) => prev.filter((id) => validIds.has(id)));
  }, [books, singleBookId]);

  const resolvedSingleBookId =
    singleBookId && books.some((b) => b.id === singleBookId)
      ? singleBookId
      : books[0]?.id ?? null;

  const activeBookIds = useMemo<string[] | null>(() => {
    if (scopeMode === 'single') {
      return resolvedSingleBookId ? [resolvedSingleBookId] : [];
    }
    if (scopeMode === 'multi') {
      return multiBookIds;
    }
    return null;
  }, [scopeMode, resolvedSingleBookId, multiBookIds]);

  const continueReadingTarget = useMemo(() => {
    if (books.length === 0) return null;
    const recent = books
      .slice()
      .sort((a, b) => (b.lastOpenedAt ?? b.addedAt) - (a.lastOpenedAt ?? a.addedAt))[0];
    if (!recent) return null;
    const page = recent.lastViewedPage ?? recent.coreStartPage;
    const topic =
      findTopicForPage(recent.topics, page) ?? recent.topics.find((t) => !t.excluded);
    const progress = computeBookProgress(recent);
    return { book: recent, page, topic, progress };
  }, [books]);

  const randomSelection = useMemo(
    () =>
      pickBalancedRandomTopics(books, {
        scopeMode,
        bookIds: activeBookIds,
        status: statusFilter,
        query: deferredQuery,
        count: RANDOM_PICK_COUNT,
        seed: randomSeed,
        excludeTopicKeys: excludeRandomKeys,
      }),
    [books, scopeMode, activeBookIds, statusFilter, deferredQuery, randomSeed, excludeRandomKeys]
  );

  const lastRandomKeysRef = useRef<string[]>([]);
  lastRandomKeysRef.current = randomSelection.picks.map((p) => `${p.book.id}:${p.topic.id}`);

  const feed = useMemo(
    () =>
      buildExploreTopicFeed(books, {
        scopeMode,
        bookIds: activeBookIds,
        status: statusFilter,
        query: deferredQuery,
        shuffleSeed,
      }),
    [books, scopeMode, activeBookIds, statusFilter, deferredQuery, shuffleSeed]
  );

  const hasSearchQuery = deferredQuery.trim().length > 0;
  const isShowingFullFeed = hasSearchQuery || showAllMatching;

  const displayedItems = useMemo(() => {
    if (isShowingFullFeed) {
      return feed.items.slice(0, visibleLimit);
    }
    return randomSelection.picks;
  }, [isShowingFullFeed, feed.items, visibleLimit, randomSelection.picks]);

  const bookTopicCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of books) {
      map.set(b.id, b.topics.filter((t) => !t.excluded).length);
    }
    return map;
  }, [books]);

  const handleSelectScopeMode = (nextMode: ExploreScopeMode) => {
    setScopeMode(nextMode);
    setExcludeRandomKeys(new Set());
    setVisibleLimit(PAGE_STEP);
    if (nextMode === 'single' && !singleBookId && books[0]) {
      setSingleBookId(books[0].id);
    }
    if (nextMode === 'multi' && multiBookIds.length === 0 && books.length > 0) {
      setMultiBookIds(books.slice(0, Math.min(2, books.length)).map((b) => b.id));
    }
  };

  const handleToggleMultiBook = (bookId: string) => {
    setMultiBookIds((prev) =>
      prev.includes(bookId) ? prev.filter((id) => id !== bookId) : [...prev, bookId]
    );
    setExcludeRandomKeys(new Set());
    setVisibleLimit(PAGE_STEP);
  };

  const handleRefreshRandomPicks = () => {
    if (isShowingFullFeed) {
      setShuffleSeed((s) => (s === 0 ? Math.floor(Date.now() % 100000) + 1 : s + 1));
      setVisibleLimit(PAGE_STEP);
      return;
    }
    const nextExclude = new Set(excludeRandomKeys);
    for (const k of lastRandomKeysRef.current) {
      nextExclude.add(k);
    }
    if (nextExclude.size >= Math.max(1, randomSelection.totalMatchingPool)) {
      nextExclude.clear();
    }
    setExcludeRandomKeys(nextExclude);
    setRandomSeed((s) => s + 1);
  };

  const handleToggleRelated = (key: string) => {
    setExpandedRelatedTopicKey((cur) => {
      const next = cur === key ? null : key;
      if (next && onRequestLoadIndexedPages) {
        onRequestLoadIndexedPages();
      }
      return next;
    });
  };

  const selectedSingleBook = books.find((b) => b.id === resolvedSingleBookId) ?? null;

  const scopeSummaryLabel =
    scopeMode === 'single'
      ? selectedSingleBook
        ? `Exclusively from ${selectedSingleBook.title}`
        : 'Choose a textbook'
      : scopeMode === 'multi'
      ? multiBookIds.length === 0
        ? 'Select one or more textbooks below'
        : `Balanced across ${randomSelection.contributingBookCount || multiBookIds.length} selected ${
            (randomSelection.contributingBookCount || multiBookIds.length) === 1
              ? 'textbook'
              : 'textbooks'
          }`
      : `Balanced across ${randomSelection.contributingBookCount || books.length} ${
          (randomSelection.contributingBookCount || books.length) === 1
            ? 'textbook'
            : 'textbooks'
        }`;

  if (books.length === 0) {
    return (
      <div className="mx-auto w-full max-w-2xl px-4 sm:px-6 pt-12 pb-[calc(6.5rem+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] text-center">
        <div className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-8 sm:p-10 space-y-4">
          <BookOpen
            className="w-10 h-10 mx-auto text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
            aria-hidden="true"
          />
          <h1 className="font-display text-2xl font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white">
            Explore Your Medical Textbooks by Topic
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200 leading-relaxed max-w-md mx-auto">
            Import your anesthesia and medical PDF textbooks to browse chapters as focused topics,
            capture highlights into spaced-repetition flashcards, and cross-reference other books in
            one tap.
          </p>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={onImportPdf}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-sm font-semibold transition-colors"
            >
              <FilePlus2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Import PDF Textbooks</span>
            </button>
            {onOpenSetup && (
              <button
                type="button"
                data-testid="explore-empty-setup-btn"
                onClick={onOpenSetup}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] transition-colors"
              >
                <span>Setup, Folders &amp; Restore</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-3.5 sm:px-6 lg:px-8 pt-5 pb-[calc(6.5rem+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] md:pb-12">
      {/* Mobile / Tablet Quick Resume + Due Flashcards Strip */}
      <div className="lg:hidden mb-5 grid grid-cols-1 sm:grid-cols-2 gap-3">
        {continueReadingTarget && (
          <button
            type="button"
            data-testid="mobile-continue-reading-btn"
            onClick={() =>
              onOpenBook(
                continueReadingTarget.book.id,
                continueReadingTarget.page,
                continueReadingTarget.topic?.id
              )
            }
            className="w-full min-h-[56px] p-3.5 rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-left flex items-center justify-between gap-3 hover:border-[#1E4D45]/45 dark:hover:border-[#4DA897]/50 transition-colors"
          >
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
                Continue Reading · <span className="font-mono-num">p. {continueReadingTarget.page}</span>
              </p>
              <p className="mt-0.5 text-sm font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white truncate">
                {continueReadingTarget.topic?.title ?? continueReadingTarget.book.title}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                {continueReadingTarget.book.title}
              </p>
            </div>
            <ChevronRight
              className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
              aria-hidden="true"
            />
          </button>
        )}

        <button
          type="button"
          data-testid="mobile-review-due-btn"
          onClick={onOpenReview}
          className="w-full min-h-[56px] p-3.5 rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-left flex items-center justify-between gap-3 hover:border-[#1E4D45]/45 dark:hover:border-[#4DA897]/50 transition-colors"
        >
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
              Spaced Recall
            </p>
            <p className="mt-0.5 text-sm font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white truncate">
              {dueCards.length > 0
                ? `${dueCards.length} flashcard${dueCards.length === 1 ? '' : 's'} due`
                : 'All caught up'}
            </p>
            <p className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
              {allCards.length} cards in deck
            </p>
          </div>
          <Layers
            className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
            aria-hidden="true"
          />
        </button>
      </div>

      {/* Main 2-Column Editorial Layout (Desktop) / Single Column (Mobile) */}
      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_310px] lg:gap-7 lg:items-start">
        {/* Left: Unified Random Topics to Read with Scope Modes, Search & Filter */}
        <section
          aria-labelledby="explore-topics-heading"
          data-testid="explore-random-picks"
          className="min-w-0 space-y-4"
        >
          {/* Unified Scope, Search & Filter Panel */}
          <div className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-4 sm:p-5 space-y-3.5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h1
                  id="explore-topics-heading"
                  className="font-display vade-fluid-heading font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white"
                >
                  Random Topics to Read
                </h1>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                  {scopeSummaryLabel} ·{' '}
                  <span className="font-mono-num">
                    {feed.items.length} matching {feed.items.length === 1 ? 'topic' : 'topics'}
                  </span>
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {isShowingFullFeed && !hasSearchQuery && (
                  <button
                    type="button"
                    data-testid="explore-back-to-random-btn"
                    onClick={() => {
                      setShowAllMatching(false);
                      setShuffleSeed(0);
                    }}
                    className="min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] whitespace-nowrap"
                  >
                    6 Random Picks
                  </button>
                )}
                <button
                  type="button"
                  data-testid="explore-random-refresh-btn"
                  disabled={feed.items.length === 0}
                  onClick={handleRefreshRandomPicks}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3.5 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-40"
                >
                  <Shuffle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{isShowingFullFeed ? 'Shuffle Matches' : 'New Random Picks'}</span>
                </button>
              </div>
            </div>

            {/* 3-Way Scope Mode Selector: All Library / Multiple Books / One Book */}
            <div
              role="radiogroup"
              aria-label="Random topic selection mode"
              data-testid="explore-scope-switcher"
              className="grid grid-cols-3 gap-1 p-1 rounded-2xl bg-slate-100 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border border-slate-200/80 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white"
            >
              {SCOPE_OPTIONS.map((opt) => {
                const active = scopeMode === opt.id;
                const disabled = opt.id === 'multi' && books.length < 2;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={disabled}
                    data-testid={`explore-scope-${opt.id}`}
                    onClick={() => handleSelectScopeMode(opt.id)}
                    className={`min-h-[40px] px-2.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap truncate disabled:opacity-40 ${
                      active
                        ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-[#14191F] dark:text-white eink:text-white eink-dark:text-black shadow-xs font-semibold'
                        : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* Single-Book Picker */}
            {scopeMode === 'single' && (
              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                <label
                  htmlFor="explore-single-book-select"
                  className="text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white shrink-0"
                >
                  Textbook:
                </label>
                <select
                  id="explore-single-book-select"
                  data-testid="explore-single-book-select"
                  value={resolvedSingleBookId ?? ''}
                  onChange={(e) => {
                    setSingleBookId(e.target.value || null);
                    setExcludeRandomKeys(new Set());
                    setVisibleLimit(PAGE_STEP);
                  }}
                  className="flex-1 min-w-0 min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-xs sm:text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white"
                >
                  {books.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title} ({bookTopicCounts.get(b.id) ?? 0} topics)
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Multi-Book Checklist Picker */}
            {scopeMode === 'multi' && (
              <div
                data-testid="explore-multi-book-picker"
                className="rounded-2xl border border-slate-200/80 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/60 dark:bg-[#0E1217]/80 eink:bg-white eink-dark:bg-black p-3 space-y-2"
              >
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <span className="text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                    Choose textbooks ({multiBookIds.length}/{books.length} selected)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setMultiBookIds(books.map((b) => b.id));
                        setExcludeRandomKeys(new Set());
                        setVisibleLimit(PAGE_STEP);
                      }}
                      className="min-h-[36px] px-2 text-[11px] font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:underline"
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMultiBookIds([]);
                        setExcludeRandomKeys(new Set());
                        setVisibleLimit(PAGE_STEP);
                      }}
                      className="min-h-[36px] px-2 text-[11px] font-medium text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:underline"
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-[190px] overflow-y-auto overscroll-contain">
                  {books.map((b) => {
                    const checked = multiBookIds.includes(b.id);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        data-testid={`explore-multi-book-${b.id}`}
                        onClick={() => handleToggleMultiBook(b.id)}
                        className={`min-h-[42px] px-2.5 py-1.5 rounded-xl border text-left flex items-center justify-between gap-2 text-xs transition-colors ${
                          checked
                            ? 'border-[#1E4D45]/45 dark:border-[#4DA897]/50 eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white bg-[#1E4D45]/[0.08] dark:bg-[#4DA897]/15 eink:bg-black eink-dark:bg-white text-[#14191F] dark:text-white eink:text-white eink-dark:text-black font-medium'
                            : 'border-slate-200/80 dark:border-[#232B35] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100/70 dark:hover:bg-[#1A2129]'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2 min-w-0 flex-1">
                          {checked ? (
                            <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          ) : (
                            <Square className="w-3.5 h-3.5 shrink-0 opacity-45" aria-hidden="true" />
                          )}
                          <span className="truncate">{b.title}</span>
                        </span>
                        <span className="font-mono-num text-[11px] opacity-75 shrink-0">
                          {bookTopicCounts.get(b.id) ?? 0}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Preserved Search Input + Status Filter Tabs inside the Unified Panel */}
            <div className="pt-1 space-y-2.5 border-t border-slate-100 dark:border-[#1E252D] eink:border-t-[1.5px] eink:border-black eink-dark:border-t-[1.5px] eink-dark:border-white">
              <div className="relative min-w-0">
                <Search
                  className="pointer-events-none w-4 h-4 text-slate-400 dark:text-slate-500 eink:text-black eink-dark:text-white absolute left-3.5 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  data-testid="explore-topic-filter-input"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setExcludeRandomKeys(new Set());
                    setVisibleLimit(PAGE_STEP);
                  }}
                  placeholder="Filter topics by title, chapter, or textbook…"
                  aria-label="Filter topics"
                  className="w-full min-h-[44px] pl-10 pr-11 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/60 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-[#1E4D45]/35 dark:focus:ring-[#4DA897]/40"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear topic filter"
                    onClick={() => {
                      setQuery('');
                      setVisibleLimit(PAGE_STEP);
                    }}
                    className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 eink:text-black eink-dark:text-white"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  role="tablist"
                  aria-label="Topic reading status"
                  className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
                >
                  {STATUS_TABS.map((tab) => {
                    const active = statusFilter === tab.id;
                    const count = feed.countsByStatus[tab.id];
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-testid={`explore-status-${tab.id}`}
                        onClick={() => {
                          setStatusFilter(tab.id);
                          setExcludeRandomKeys(new Set());
                          setVisibleLimit(PAGE_STEP);
                        }}
                        className={`min-h-[42px] sm:min-h-[40px] px-3.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          active
                            ? 'bg-[#1E4D45] text-white dark:bg-[#4DA897] dark:text-[#0B0E11] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                            : 'text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-200/60 dark:hover:bg-[#1A2129]'
                        }`}
                      >
                        {tab.label}{' '}
                        <span className="font-mono-num opacity-80">({count})</span>
                      </button>
                    );
                  })}
                </div>

                {!hasSearchQuery && feed.items.length > RANDOM_PICK_COUNT && (
                  <button
                    type="button"
                    data-testid="explore-toggle-all-btn"
                    onClick={() => {
                      setShowAllMatching((v) => !v);
                      setVisibleLimit(PAGE_STEP);
                    }}
                    className="min-h-[40px] px-3 rounded-xl text-xs font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1A2129] transition-colors whitespace-nowrap"
                  >
                    {showAllMatching
                      ? 'Show 6 random picks'
                      : `Browse all (${feed.items.length})`}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Unified Topic Results List */}
          {displayedItems.length === 0 ? (
            <div className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-8 text-center space-y-2">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                {scopeMode === 'multi' && multiBookIds.length === 0
                  ? 'Select one or more textbooks above to view balanced random topics.'
                  : 'No topics match your current search or filter.'}
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setStatusFilter('all');
                  setScopeMode('all');
                  setSingleBookId(null);
                  setShowAllMatching(false);
                }}
                className="min-h-[40px] px-4 rounded-xl text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:underline"
              >
                Clear filters
              </button>
            </div>
          ) : (
            <div
              data-testid="explore-topic-feed"
              className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white divide-y divide-slate-200/80 dark:divide-[#1E252D] eink:divide-black eink-dark:divide-white overflow-hidden"
            >
              {displayedItems.map((item) => {
                const { book, topic, derivedStatus, hasReadingActivity, resumePage } = item;
                const itemKey = `${book.id}:${topic.id}`;
                const isRelatedOpen = expandedRelatedTopicKey === itemKey;
                const canUnread = derivedStatus === 'completed' || hasReadingActivity;
                const chapterSubtitle =
                  topic.chapterTitle &&
                  topic.chapterTitle.trim().toLowerCase() !== topic.title.trim().toLowerCase()
                    ? topic.chapterTitle
                    : null;

                return (
                  <article
                    key={itemKey}
                    data-testid={`explore-topic-row-${topic.id}`}
                    className="p-4 sm:p-5 transition-colors hover:bg-slate-50/60 dark:hover:bg-[#171D24]/70 eink:hover:bg-neutral-50 eink-dark:hover:bg-neutral-950"
                  >
                    <div className="flex items-start justify-between gap-3 min-w-0">
                      <button
                        type="button"
                        onClick={() => onOpenBook(book.id, resumePage, topic.id)}
                        className="min-w-0 flex-1 text-left group"
                      >
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                          <span className="font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                            {book.title}
                          </span>
                          {' · '}
                          <span className="font-mono-num">
                            pp. {topic.startPage}–{topic.endPage} · {topic.pageCount}p
                          </span>
                          {derivedStatus === 'completed' ? (
                            <span className="text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white font-semibold">
                              {' · Done'}
                            </span>
                          ) : hasReadingActivity ? (
                            <span className="text-amber-700 dark:text-amber-400 eink:text-black eink-dark:text-white font-medium">
                              {' · In progress'}
                            </span>
                          ) : null}
                        </p>

                        <h2 className="mt-1 font-display text-base sm:text-[17px] font-medium leading-snug text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white group-hover:text-[#1E4D45] dark:group-hover:text-[#7CD0BF] transition-colors break-words">
                          {topic.title}
                        </h2>

                        {chapterSubtitle && (
                          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                            {chapterSubtitle}
                          </p>
                        )}
                      </button>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {canUnread && onMarkTopicUnread && (
                          <button
                            type="button"
                            data-testid={`explore-unread-btn-${topic.id}`}
                            aria-label={`Mark ${topic.title} unread`}
                            onClick={() => onMarkTopicUnread(book.id, topic.id)}
                            className="inline-flex items-center gap-1 min-h-[44px] px-2.5 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] transition-colors whitespace-nowrap"
                          >
                            <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span className="hidden sm:inline">Unread</span>
                          </button>
                        )}
                        {!canUnread && onToggleTopicComplete && (
                          <button
                            type="button"
                            data-testid={`explore-complete-btn-${topic.id}`}
                            aria-label={`Mark ${topic.title} done`}
                            onClick={() => onToggleTopicComplete(book.id, topic.id)}
                            className="inline-flex items-center gap-1 min-h-[44px] px-2.5 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] transition-colors whitespace-nowrap"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span className="hidden sm:inline">Done</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenBook(book.id, resumePage, topic.id)}
                          aria-label={`Open ${topic.title}`}
                          className="min-h-[44px] px-3.5 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold transition-colors whitespace-nowrap"
                        >
                          Read
                        </button>
                      </div>
                    </div>

                    {/* Lazy Cross-Book Discovery Trigger (when library has >1 textbook) */}
                    {books.length > 1 && (
                      <div className="mt-2.5 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          data-testid={`explore-related-toggle-${topic.id}`}
                          aria-expanded={isRelatedOpen}
                          onClick={() => handleToggleRelated(itemKey)}
                          className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-[36px] px-2.5 -ml-2 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:text-[#1E4D45] dark:hover:text-[#7CD0BF] hover:bg-slate-100/80 dark:hover:bg-[#1D252F] transition-colors"
                        >
                          <Library className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>Related in other books</span>
                          {isRelatedOpen ? (
                            <ChevronUp className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    )}

                    {isRelatedOpen && (
                      <RelatedBooksPanel
                        book={book}
                        topic={topic}
                        allBooks={books}
                        allAnnotations={allAnnotations}
                        allCards={allCards}
                        indexedPagesByBook={indexedPagesByBook}
                        onOpenBook={onOpenBook}
                      />
                    )}
                  </article>
                );
              })}
            </div>
          )}

          {!isShowingFullFeed && feed.items.length > displayedItems.length && (
            <div className="pt-1 flex justify-center">
              <button
                type="button"
                data-testid="explore-show-all-btn"
                onClick={() => {
                  setShowAllMatching(true);
                  setVisibleLimit(PAGE_STEP);
                }}
                className="min-h-[44px] px-5 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] transition-colors"
              >
                Browse all {feed.items.length} matching topics
              </button>
            </div>
          )}

          {isShowingFullFeed && feed.items.length > visibleLimit && (
            <div className="pt-1 flex justify-center">
              <button
                type="button"
                data-testid="explore-load-more-btn"
                onClick={() => setVisibleLimit((n) => n + PAGE_STEP)}
                className="min-h-[44px] px-5 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] transition-colors"
              >
                Show more topics ({feed.items.length - visibleLimit} remaining)
              </button>
            </div>
          )}
        </section>

        {/* Right: Calm Desktop Utility Sidebar */}
        <aside className="hidden lg:block space-y-4 lg:sticky lg:top-[76px]">
          {/* Continue Reading */}
          {continueReadingTarget && (
            <div className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-5 space-y-3">
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                Continue Reading
              </p>
              <div className="min-w-0">
                <h2 className="font-display text-base font-medium leading-snug text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white line-clamp-2">
                  {continueReadingTarget.topic?.title ?? continueReadingTarget.book.title}
                </h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                  {continueReadingTarget.book.title} ·{' '}
                  <span className="font-mono-num">p. {continueReadingTarget.page}</span>
                </p>
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-[#1E252D] eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white"
                  style={{ width: `${continueReadingTarget.progress.overallPercent}%` }}
                />
              </div>
              <button
                type="button"
                data-testid="desktop-continue-reading-btn"
                onClick={() =>
                  onOpenBook(
                    continueReadingTarget.book.id,
                    continueReadingTarget.page,
                    continueReadingTarget.topic?.id
                  )
                }
                className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold transition-colors"
              >
                <BookOpen className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Resume · p. {continueReadingTarget.page}</span>
              </button>
            </div>
          )}

          {/* Flashcards Due */}
          <div className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                Spaced Recall
              </p>
              <span className="font-mono-num text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                {allCards.length} total
              </span>
            </div>
            <p className="font-display text-2xl font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white font-mono-num">
              {dueCards.length}{' '}
              <span className="font-sans text-xs font-normal text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                {dueCards.length === 1 ? 'card due' : 'cards due'}
              </span>
            </p>
            <button
              type="button"
              data-testid="desktop-review-due-btn"
              onClick={onOpenReview}
              className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] transition-colors"
            >
              <Layers className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
              <span>{dueCards.length > 0 ? 'Review Due Cards' : 'Open Recall Deck'}</span>
            </button>
          </div>

          {/* Filter by Textbook */}
          <div className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-4 space-y-2">
            <div className="px-1 flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                Textbooks
              </p>
              <button
                type="button"
                onClick={onOpenLibrary}
                className="text-[11px] font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:underline"
              >
                Manage
              </button>
            </div>
            <div className="space-y-0.5 max-h-[300px] overflow-y-auto overscroll-contain">
              <button
                type="button"
                onClick={() => handleSelectScopeMode('all')}
                className={`w-full min-h-[42px] px-2.5 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 text-xs transition-colors ${
                  scopeMode === 'all'
                    ? 'bg-[#1E4D45]/10 dark:bg-[#4DA897]/15 eink:bg-black eink-dark:bg-white text-[#1E4D45] dark:text-[#7CD0BF] eink:text-white eink-dark:text-black font-semibold'
                    : 'text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100/80 dark:hover:bg-[#1A2129]'
                }`}
              >
                <span className="inline-flex items-center gap-2 truncate">
                  <BookMarked className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">All Textbooks</span>
                </span>
                <span className="font-mono-num text-[11px] opacity-80 shrink-0">
                  {books.length}
                </span>
              </button>
              {books.map((b) => {
                const active =
                  (scopeMode === 'single' && resolvedSingleBookId === b.id) ||
                  (scopeMode === 'multi' && multiBookIds.includes(b.id));
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => {
                      if (scopeMode === 'multi') {
                        handleToggleMultiBook(b.id);
                      } else {
                        setScopeMode('single');
                        setSingleBookId(b.id);
                        setExcludeRandomKeys(new Set());
                        setVisibleLimit(PAGE_STEP);
                      }
                    }}
                    className={`w-full min-h-[42px] px-2.5 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 text-xs transition-colors ${
                      active
                        ? 'bg-[#1E4D45]/10 dark:bg-[#4DA897]/15 eink:bg-black eink-dark:bg-white text-[#1E4D45] dark:text-[#7CD0BF] eink:text-white eink-dark:text-black font-semibold'
                        : 'text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100/80 dark:hover:bg-[#1A2129]'
                    }`}
                  >
                    <span className="truncate">{b.title}</span>
                    <span className="font-mono-num text-[11px] opacity-75 shrink-0">
                      {bookTopicCounts.get(b.id) ?? 0}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
