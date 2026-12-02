import React, { useMemo, useState } from 'react';
import {
  BookMarked,
  BookOpen,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FilePlus2,
  Layers,
  Library,
  Search,
  Shuffle,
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
  onRequestLoadIndexedPages?: () => void;
}

const STATUS_TABS: { id: ExploreTopicStatusFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'in_progress', label: 'In Progress' },
  { id: 'completed', label: 'Done' },
];

const PAGE_STEP = 40;

interface RelatedBooksPanelProps {
  book: TextbookMeta;
  topic: TopicSection;
  allBooks: TextbookMeta[];
  allAnnotations: PdfAnnotation[];
  allCards: StudyCard[];
  indexedPagesByBook?: Record<string, IndexedPageTextEntry[]>;
  onOpenBook: (bookId: string, pageNumber?: number, topicId?: string) => void;
}

const RelatedBooksPanel: React.FC<RelatedBooksPanelProps> = ({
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
};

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
  onRequestLoadIndexedPages,
}) => {
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<ExploreTopicStatusFilter>('all');
  const [query, setQuery] = useState('');
  const [shuffleSeed, setShuffleSeed] = useState(0);
  const [visibleLimit, setVisibleLimit] = useState(PAGE_STEP);
  const [expandedRelatedTopicKey, setExpandedRelatedTopicKey] = useState<string | null>(null);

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

  const feed = useMemo(
    () =>
      buildExploreTopicFeed(books, {
        bookId: selectedBookId,
        status: statusFilter,
        query,
        shuffleSeed,
      }),
    [books, selectedBookId, statusFilter, query, shuffleSeed]
  );

  const visibleItems = useMemo(
    () => feed.items.slice(0, visibleLimit),
    [feed.items, visibleLimit]
  );

  const bookTopicCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of books) {
      map.set(b.id, b.topics.filter((t) => !t.excluded).length);
    }
    return map;
  }, [books]);

  const handleToggleRelated = (key: string) => {
    setExpandedRelatedTopicKey((cur) => {
      const next = cur === key ? null : key;
      if (next && onRequestLoadIndexedPages) {
        onRequestLoadIndexedPages();
      }
      return next;
    });
  };

  if (books.length === 0) {
    return (
      <div className="mx-auto w-full max-w-2xl px-4 sm:px-6 pt-12 pb-24 text-center">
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
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-3.5 sm:px-6 lg:px-8 pt-5 pb-24 md:pb-12">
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
        {/* Left: Browseable Topic Feed */}
        <section aria-labelledby="explore-topics-heading" className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3 pb-3 border-b border-slate-200/80 dark:border-[#1E252D] eink:border-b-[1.5px] eink:border-black eink-dark:border-b-[1.5px] eink-dark:border-white">
            <div className="min-w-0">
              <h1
                id="explore-topics-heading"
                className="font-display vade-fluid-heading font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white"
              >
                Explore Topics
              </h1>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 font-mono-num">
                {feed.countsByStatus.all} topics across{' '}
                {selectedBookId ? '1 textbook' : `${books.length} ${books.length === 1 ? 'textbook' : 'textbooks'}`}
                {shuffleSeed > 0 ? ' · shuffled' : ''}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {shuffleSeed > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setShuffleSeed(0);
                    setVisibleLimit(PAGE_STEP);
                  }}
                  className="min-h-[40px] px-2.5 rounded-xl text-xs font-medium text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:underline whitespace-nowrap"
                >
                  Reset order
                </button>
              )}
              <button
                type="button"
                data-testid="explore-shuffle-btn"
                onClick={() => {
                  setShuffleSeed((s) => (s === 0 ? Math.floor(Date.now() % 100000) + 1 : s + 1));
                  setVisibleLimit(PAGE_STEP);
                }}
                className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3.5 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] transition-colors whitespace-nowrap"
              >
                <Shuffle className="w-3.5 h-3.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                <span>Shuffle</span>
              </button>
            </div>
          </div>

          {/* Search + Status + Mobile Book Filter */}
          <div className="space-y-2.5">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <div className="relative flex-1 min-w-0">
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
                    setVisibleLimit(PAGE_STEP);
                  }}
                  placeholder="Filter topics by title, chapter, or textbook…"
                  aria-label="Filter topics"
                  className="w-full min-h-[44px] pl-10 pr-9 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-[#1E4D45]/35 dark:focus:ring-[#4DA897]/40"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear topic filter"
                    onClick={() => setQuery('')}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 eink:text-black eink-dark:text-white"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Mobile/Tablet Book Dropdown (Desktop has sidebar list) */}
              {books.length > 1 && (
                <select
                  aria-label="Filter by textbook"
                  data-testid="explore-mobile-book-select"
                  value={selectedBookId ?? ''}
                  onChange={(e) => {
                    setSelectedBookId(e.target.value || null);
                    setVisibleLimit(PAGE_STEP);
                  }}
                  className="lg:hidden min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs sm:text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white"
                >
                  <option value="">All Textbooks ({books.length})</option>
                  {books.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* Status Filter Tabs */}
            <div
              role="tablist"
              aria-label="Topic reading status"
              className="flex items-center gap-1 overflow-x-auto pb-0.5"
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
                      setVisibleLimit(PAGE_STEP);
                    }}
                    className={`min-h-[38px] px-3 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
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
          </div>

          {/* Topic Feed List */}
          {visibleItems.length === 0 ? (
            <div className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-8 text-center space-y-2">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                No topics match your current filter.
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setStatusFilter('all');
                  setSelectedBookId(null);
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
              {visibleItems.map((item) => {
                const { book, topic, progressPct, derivedStatus, resumePage } = item;
                const itemKey = `${book.id}:${topic.id}`;
                const isRelatedOpen = expandedRelatedTopicKey === itemKey;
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
                        {/* Unboxed Zero-Pill Metadata Line */}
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
                          ) : derivedStatus === 'in_progress' ? (
                            <span className="text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white font-mono-num font-medium">
                              {` · ${progressPct}%`}
                            </span>
                          ) : null}
                        </p>

                        {/* Topic Title */}
                        <h2 className="mt-1 font-display text-base sm:text-[17px] font-medium leading-snug text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white group-hover:text-[#1E4D45] dark:group-hover:text-[#7CD0BF] transition-colors break-words">
                          {topic.title}
                        </h2>

                        {chapterSubtitle && (
                          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                            {chapterSubtitle}
                          </p>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => onOpenBook(book.id, resumePage, topic.id)}
                        aria-label={`Open ${topic.title}`}
                        className="min-h-[42px] px-3.5 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                      >
                        {derivedStatus === 'in_progress' ? `p. ${resumePage}` : 'Read'}
                      </button>
                    </div>

                    {/* Progress Bar when partially read */}
                    {progressPct > 0 && progressPct < 100 && (
                      <div className="mt-2.5 h-1 w-full rounded-full bg-slate-100 dark:bg-[#1E252D] eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white"
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                    )}

                    {/* Lazy Cross-Book Discovery Trigger (when library has >1 textbook) */}
                    {books.length > 1 && (
                      <div className="mt-2.5 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          data-testid={`explore-related-toggle-${topic.id}`}
                          aria-expanded={isRelatedOpen}
                          onClick={() => handleToggleRelated(itemKey)}
                          className="inline-flex items-center gap-1.5 min-h-[34px] px-2 -ml-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:text-[#1E4D45] dark:hover:text-[#7CD0BF] hover:bg-slate-100/80 dark:hover:bg-[#1D252F] transition-colors"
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

          {feed.items.length > visibleLimit && (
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
            <div className="space-y-0.5 max-h-[300px] overflow-y-auto">
              <button
                type="button"
                onClick={() => {
                  setSelectedBookId(null);
                  setVisibleLimit(PAGE_STEP);
                }}
                className={`w-full min-h-[38px] px-2.5 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 text-xs transition-colors ${
                  selectedBookId === null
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
                const active = selectedBookId === b.id;
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => {
                      setSelectedBookId(b.id);
                      setVisibleLimit(PAGE_STEP);
                    }}
                    className={`w-full min-h-[38px] px-2.5 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 text-xs transition-colors ${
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
