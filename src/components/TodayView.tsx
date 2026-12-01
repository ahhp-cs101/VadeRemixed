import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Flame,
  Layers,
  Library,
  Plus,
  Tag,
  Target,
  X,
} from 'lucide-react';
import type {
  LengthPreference,
  PdfAnnotation,
  ReadingGranularity,
  ReadingSessionLog,
  RotationFocusState,
  StudyCard,
  TextbookMeta,
} from '../types/vade';
import type { DiscoveryPick } from '../lib/topicEngine';
import type { IndexedPageTextEntry } from '../lib/searchIndexEngine';
import {
  formatTopicContextBreadcrumb,
  isCoarseChapterOutline,
} from '../lib/passageIntelligence';
import { getDaysUntilExam } from '../lib/rotationFocus';
import {
  buildRetentionHeatmap,
  computeFsrsRetentionSummary,
  computeWeakTopicRadar,
} from '../lib/studyAnalytics';
import {
  buildOfflineTopicPreview,
  loadRadarCollapsed,
  saveRadarCollapsed,
} from '../lib/aiStudyClient';
import { formatTextbookByline } from '../lib/bookMetadata';
import { buildPendingReviewSummary, selectRecentBooks } from '../lib/quickActionHub';
import {
  computeAdaptiveStudyInsights,
  findCompanionChapters,
} from '../lib/adaptiveStudyEngine';
import {
  BOOK_ARCHETYPE_CATALOG,
  estimateReadingMinutes,
  resolveBookArchetype,
} from '../lib/bookArchetypeEngine';
import { CrossTextbookLookupCard } from './CrossTextbookLookupCard';
import type { SmartCardSeed } from './ConceptDossierModal';

interface TodayViewProps {
  books: TextbookMeta[];
  allBooks?: TextbookMeta[];
  activeBookId: string | null;
  onSelectActiveBook: (bookId: string) => void;
  pick: DiscoveryPick | null;
  granularity: ReadingGranularity;
  onChangeGranularity: (granularity: ReadingGranularity) => void;
  activePassageIndex: number;
  onNextPassage: () => void;
  activeSubSectionIndex: number;
  onNextSubSection: () => void;
  lengthPreference: LengthPreference;
  onChangeLengthPreference: (pref: LengthPreference) => void;
  onNextPick: () => void;
  passageAnalyzing?: boolean;
  onBeginReading: (
    bookId: string,
    topicId: string,
    startPage: number,
    targetYFraction?: number,
    targetPassageLabel?: string
  ) => void;
  onOpenReview: () => void;
  onOpenLibrary: () => void;
  dueCards: StudyCard[];
  allCards: StudyCard[];
  allAnnotations: PdfAnnotation[];
  indexedPagesByBook?: Record<string, IndexedPageTextEntry[]>;
  recentLogs: ReadingSessionLog[];
  rotationFocus: RotationFocusState;
  onChangeRotationFocus: (next: RotationFocusState) => void;
  onOpenTopicLocation: (bookId: string, pageNumber: number, topicId?: string) => void;
  onOpenIndexSettings?: () => void;
  onOpenPreferences?: () => void;
  onOpenConceptDossier?: (queryOrConceptId: string) => void;
  onBuildSmartCard?: (seed: SmartCardSeed) => void;
}

const GRANULARITY_OPTIONS: { id: ReadingGranularity; label: string; ariaLabel: string }[] = [
  { id: 'passage', label: 'Passage', ariaLabel: 'Read a focused high-yield clinical passage' },
  { id: 'subsection', label: 'Section', ariaLabel: 'Read a cohesive internal subsection' },
  { id: 'topic', label: 'Chapter', ariaLabel: 'Read the full topic chapter' },
];

const LENGTH_OPTIONS: { id: LengthPreference; label: string; ariaLabel: string }[] = [
  { id: 'any', label: 'Any length', ariaLabel: 'Any section length' },
  { id: 'short', label: 'Quick (≤4p)', ariaLabel: 'Quick sections up to 4 pages' },
  { id: 'standard', label: 'Standard', ariaLabel: 'Standard length sections' },
  { id: 'deep', label: 'Deep dive', ariaLabel: 'Deep dive sections' },
];

const HEATMAP_LEVEL_CLASSES: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'bg-slate-100 dark:bg-[#1B222A] eink:bg-white eink:border eink:border-neutral-300 eink-dark:bg-black eink-dark:border eink-dark:border-neutral-700',
  1: 'bg-[#1E4D45]/25 dark:bg-[#4DA897]/25 eink:bg-neutral-300 eink:border eink:border-black eink-dark:bg-neutral-700 eink-dark:border eink-dark:border-white',
  2: 'bg-[#1E4D45]/50 dark:bg-[#4DA897]/50 eink:bg-neutral-500 eink:border eink:border-black eink-dark:bg-neutral-500 eink-dark:border eink-dark:border-white',
  3: 'bg-[#1E4D45]/75 dark:bg-[#4DA897]/75 eink:bg-neutral-800 eink:border eink:border-black eink-dark:bg-neutral-300 eink-dark:border eink-dark:border-white',
  4: 'bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink:border eink:border-black eink-dark:bg-white eink-dark:border eink-dark:border-white',
};

export const TodayView: React.FC<TodayViewProps> = ({
  books,
  allBooks,
  activeBookId,
  onSelectActiveBook,
  pick,
  granularity,
  onChangeGranularity,
  activePassageIndex,
  onNextPassage,
  activeSubSectionIndex,
  onNextSubSection,
  lengthPreference,
  onChangeLengthPreference,
  onNextPick,
  passageAnalyzing = false,
  onBeginReading,
  onOpenReview,
  onOpenLibrary,
  dueCards,
  allCards,
  allAnnotations,
  indexedPagesByBook,
  recentLogs,
  rotationFocus,
  onChangeRotationFocus,
  onOpenTopicLocation,
  onOpenIndexSettings,
  onOpenPreferences,
  onOpenConceptDossier,
  onBuildSmartCard,
}) => {
  const [radarCollapsed, setRadarCollapsed] = useState<boolean>(() => loadRadarCollapsed());
  const [briefExpanded, setBriefExpanded] = useState<boolean>(false);
  const [userForcedChapterTopicId, setUserForcedChapterTopicId] = useState<string | null>(null);

  const daysUntilExam = useMemo(
    () => getDaysUntilExam(rotationFocus.examDateIso),
    [rotationFocus.examDateIso]
  );

  const heatmap = useMemo(
    () => buildRetentionHeatmap(recentLogs, allCards, 84),
    [recentLogs, allCards]
  );

  const retentionStats = useMemo(
    () => computeFsrsRetentionSummary(allCards, recentLogs),
    [allCards, recentLogs]
  );

  const weakTopics = useMemo(
    () => computeWeakTopicRadar(allCards, books, 4),
    [allCards, books]
  );

  const adaptiveInsights = useMemo(
    () =>
      computeAdaptiveStudyInsights({
        books: allBooks && allBooks.length > 0 ? allBooks : books,
        cards: allCards,
        logs: recentLogs,
        rotationFocus,
        maxFragile: 4,
      }),
    [allBooks, books, allCards, recentLogs, rotationFocus]
  );

  const companionChapters = useMemo(() => {
    if (!pick) return [];
    return findCompanionChapters({
      activeBook: pick.book,
      activeTopic: pick.topic,
      allBooks: allBooks && allBooks.length > 0 ? allBooks : books,
      limit: 3,
    });
  }, [pick, allBooks, books]);

  const heatmapWeeks = useMemo(() => {
    const weeks: (typeof heatmap.cells)[] = [];
    for (let i = 0; i < heatmap.cells.length; i += 7) {
      weeks.push(heatmap.cells.slice(i, i + 7));
    }
    return weeks;
  }, [heatmap.cells]);

  const recentBookTiles = useMemo(
    () => selectRecentBooks(books, activeBookId, recentLogs, 4),
    [books, activeBookId, recentLogs]
  );

  const pendingReview = useMemo(
    () => buildPendingReviewSummary(dueCards, allCards),
    [dueCards, allCards]
  );

  const activeBookArchetype = useMemo(
    () => (pick ? resolveBookArchetype(pick.book) : null),
    [pick]
  );

  const offlinePreview = useMemo(() => {
    if (!pick) return null;
    return buildOfflineTopicPreview(
      pick.topic.localExcerpt,
      pick.topic.title,
      activeBookArchetype ?? undefined
    );
  }, [pick, activeBookArchetype]);

  const passages = pick?.topic.passages ?? [];
  const subSections = pick?.topic.subSections ?? [];
  const safePassageIndex = passages.length > 0 ? activePassageIndex % passages.length : 0;
  const safeSubSectionIndex =
    subSections.length > 0 ? activeSubSectionIndex % subSections.length : 0;
  const activePassage = passages.length > 0 ? passages[safePassageIndex] : null;
  const activeSubSection = subSections.length > 0 ? subSections[safeSubSectionIndex] : null;

  const isCoarseTopic = useMemo(
    () => (pick ? isCoarseChapterOutline(pick.book, pick.topic) : false),
    [pick]
  );

  // Auto-drill down coarse chapter-only books into subsections/passages unless user explicitly selects Chapter
  const effectiveGranularity: ReadingGranularity = useMemo(() => {
    if (!pick) return granularity;
    if (
      granularity === 'topic' &&
      isCoarseTopic &&
      userForcedChapterTopicId !== pick.topic.id
    ) {
      if (subSections.length > 0) return 'subsection';
      if (passages.length > 0) return 'passage';
    }
    return granularity;
  }, [
    pick,
    granularity,
    isCoarseTopic,
    userForcedChapterTopicId,
    subSections.length,
    passages.length,
  ]);

  const focusTarget = useMemo(() => {
    if (!pick) return null;
    const topicClean = pick.topic.title.replace(/^\d+(?:\.\d+)*[.)]?\s+/, '').trim().toLowerCase();
    const baseBreadcrumb = formatTopicContextBreadcrumb(pick.topic);

    if (effectiveGranularity === 'passage' && activePassage) {
      const passageClean = activePassage.heading
        .replace(/^\d+(?:\.\d+)*[.)]?\s+/, '')
        .trim()
        .toLowerCase();
      const hasDistinctHeading =
        Boolean(passageClean) && passageClean !== topicClean && activePassage.heading.length >= 4;
      const crumbParts = [
        baseBreadcrumb,
        hasDistinctHeading ? pick.topic.title : null,
      ].filter((v): v is string => Boolean(v));

      return {
        displayTitle: hasDistinctHeading ? activePassage.heading : pick.topic.title,
        breadcrumb: crumbParts.length > 0 ? crumbParts.join(' · ') : null,
        pageLabel: `p. ${activePassage.pageNumber}`,
        estimatedMinutes: Math.max(2, Math.ceil((activePassage.wordCount || 150) / 110)),
        targetPage: activePassage.pageNumber,
        targetYFraction: activePassage.yFraction,
        targetLabel: `Focused passage · p. ${activePassage.pageNumber}`,
      };
    }

    if (effectiveGranularity === 'subsection' && activeSubSection) {
      const crumbParts = [baseBreadcrumb, pick.topic.title].filter(
        (v): v is string => Boolean(v)
      );
      const subPages = Math.max(1, activeSubSection.endPage - activeSubSection.startPage + 1);
      return {
        displayTitle: activeSubSection.title,
        breadcrumb: crumbParts.length > 0 ? crumbParts.join(' · ') : null,
        pageLabel:
          activeSubSection.startPage === activeSubSection.endPage
            ? `p. ${activeSubSection.startPage}`
            : `pp. ${activeSubSection.startPage}–${activeSubSection.endPage}`,
        estimatedMinutes: estimateReadingMinutes(subPages, {
          medianWordsPerPage: pick.book.structuralProfile?.medianWordsPerPage,
          archetype: activeBookArchetype ?? undefined,
        }),
        targetPage: activeSubSection.startPage,
        targetYFraction: activeSubSection.yFraction,
        targetLabel: `Subsection · p. ${activeSubSection.startPage}`,
      };
    }

    return {
      displayTitle: pick.topic.title,
      breadcrumb: baseBreadcrumb,
      pageLabel:
        pick.topic.startPage === pick.topic.endPage
          ? `p. ${pick.topic.startPage}`
          : `pp. ${pick.topic.startPage}–${pick.topic.endPage}`,
      estimatedMinutes: estimateReadingMinutes(pick.topic.pageCount, {
        medianWordsPerPage: pick.book.structuralProfile?.medianWordsPerPage,
        archetype: activeBookArchetype ?? undefined,
      }),
      targetPage: pick.topic.startPage,
      targetYFraction: undefined,
      targetLabel: undefined,
    };
  }, [pick, effectiveGranularity, activePassage, activeSubSection, activeBookArchetype]);

  const handleToggleRadar = () => {
    setRadarCollapsed((prev) => {
      const next = !prev;
      saveRadarCollapsed(next);
      return next;
    });
  };

  const examCountdownShort =
    daysUntilExam === null
      ? null
      : daysUntilExam > 0
      ? `${daysUntilExam}d`
      : daysUntilExam === 0
      ? 'Today'
      : `${Math.abs(daysUntilExam)}d ago`;

  const hasActiveFocus = Boolean(rotationFocus.activeTag || examCountdownShort);
  const hasExpandableBriefDetails = Boolean(
    activePassage && (activePassage.pearls.length > 0 || activePassage.focusQuestion)
  );

  return (
    <div className="vade-landscape-compact mx-auto w-full max-w-6xl px-3.5 sm:px-6 lg:px-8 pt-4 sm:pt-5 pb-24 md:pb-10">
      {/* Quiet Conditional Active Focus Strip — appears only when a Rotation or Exam target is active */}
      {hasActiveFocus && (
        <div
          data-testid="active-focus-banner"
          className="mb-4 px-3.5 py-2 rounded-xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white flex flex-wrap items-center justify-between gap-2 text-xs"
        >
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0 text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
            {rotationFocus.activeTag && (
              <span className="inline-flex items-center gap-1.5 font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
                <Tag className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{rotationFocus.activeTag}</span>
              </span>
            )}
            {rotationFocus.activeTag && examCountdownShort && (
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-600 eink:text-neutral-500 eink-dark:text-neutral-500">·</span>
            )}
            {examCountdownShort && (
              <span
                data-testid="exam-countdown-badge"
                className="inline-flex items-center gap-1.5 font-mono-num"
              >
                <Calendar className="w-3.5 h-3.5 shrink-0 text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white" aria-hidden="true" />
                <span>
                  {rotationFocus.examName ? `${rotationFocus.examName} · ` : ''}
                  {examCountdownShort}
                </span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {onOpenPreferences && (
              <button
                type="button"
                onClick={onOpenPreferences}
                className="min-h-[44px] px-3 rounded-xl text-xs font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 whitespace-nowrap"
              >
                Adjust
              </button>
            )}
            {rotationFocus.activeTag && (
              <button
                type="button"
                onClick={() => onChangeRotationFocus({ ...rotationFocus, activeTag: null })}
                aria-label="Clear rotation filter"
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Grid-Based Quick Action Hub: Today's Read + Pending Review + Recent Books */}
      <section
        aria-label="Quick Action Hub"
        data-testid="quick-action-hub"
        className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-5 items-stretch"
      >
        {/* Tile 1: Today's Read — Dominant Focal Anchor */}
        <article
          aria-labelledby="todays-read-heading"
          data-testid="hub-todays-read-tile"
          className="lg:col-span-7 rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-4 sm:p-6 flex flex-col justify-between min-w-0 overflow-hidden"
        >
          <div className="min-w-0">
            {/* Compact Single-Row Scope Controls */}
            {pick && (
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 sm:pb-4 border-b border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white">
                <div
                  role="radiogroup"
                  aria-label="Reading granularity"
                  data-testid="granularity-switcher"
                  className="inline-grid grid-cols-3 gap-0.5 p-0.5 rounded-xl bg-slate-100 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black eink:border eink:border-black eink-dark:border eink-dark:border-white"
                >
                  {GRANULARITY_OPTIONS.map((opt) => {
                    const active = effectiveGranularity === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        aria-label={opt.ariaLabel}
                        data-testid={`granularity-${opt.id}`}
                        onClick={() => {
                          if (opt.id === 'topic' && pick) {
                            setUserForcedChapterTopicId(pick.topic.id);
                          } else {
                            setUserForcedChapterTopicId(null);
                          }
                          onChangeGranularity(opt.id);
                        }}
                        className={`min-h-[40px] px-2.5 sm:px-3 text-xs font-medium rounded-[9px] transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-[#14191F] dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                            : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  <select
                    aria-label="Reading length preference"
                    data-testid="length-preference-select"
                    value={lengthPreference}
                    onChange={(e) => onChangeLengthPreference(e.target.value as LengthPreference)}
                    className="min-h-[44px] px-2.5 sm:px-3 rounded-xl border border-slate-200 dark:border-[#252E38] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
                  >
                    {LENGTH_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>

                  {effectiveGranularity === 'passage' && passages.length > 1 && (
                    <button
                      type="button"
                      onClick={onNextPassage}
                      data-testid="next-passage-btn"
                      className="inline-flex items-center gap-1 min-h-[44px] px-3 rounded-xl border border-slate-200/80 dark:border-[#252E38] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] whitespace-nowrap shrink-0"
                    >
                      <span className="font-mono-num">
                        {safePassageIndex + 1}/{passages.length}
                      </span>
                      <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    </button>
                  )}

                  {effectiveGranularity === 'subsection' && subSections.length > 1 && (
                    <button
                      type="button"
                      onClick={onNextSubSection}
                      data-testid="next-subsection-btn"
                      className="inline-flex items-center gap-1 min-h-[44px] px-3 rounded-xl border border-slate-200/80 dark:border-[#252E38] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] whitespace-nowrap shrink-0"
                    >
                      <span className="font-mono-num">
                        Sub {safeSubSectionIndex + 1}/{subSections.length}
                      </span>
                      <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            )}

            {pick && focusTarget ? (
              <div className="mt-3.5 sm:mt-4 min-w-0">
                {/* Quiet Unboxed Context Metadata */}
                <div
                  data-testid="topic-context-breadcrumb"
                  className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 min-w-0"
                >
                  <span className="font-medium text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white">
                    {pick.reasonLabel}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white truncate max-w-full">
                    {pick.book.title}
                  </span>
                  {activeBookArchetype && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span
                        data-testid="today-book-archetype-label"
                        className="shrink-0 text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300"
                      >
                        {BOOK_ARCHETYPE_CATALOG[activeBookArchetype].shortLabel}
                      </span>
                    </>
                  )}
                  {focusTarget.breadcrumb && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="truncate max-w-full">{focusTarget.breadcrumb}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-num shrink-0">{focusTarget.pageLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-num shrink-0">~{focusTarget.estimatedMinutes}m</span>
                </div>
                {formatTextbookByline(pick.book) && (
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                    {formatTextbookByline(pick.book)}
                  </p>
                )}

                <h1
                  id="todays-read-heading"
                  className="mt-2 font-display vade-fluid-hero font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white break-words [text-wrap:balance]"
                >
                  {focusTarget.displayTitle}
                </h1>

                {/* Calm Concise Clinical Preview (optional progressive disclosure for extra pearls) */}
                <div
                  data-testid="topic-clinical-brief"
                  className="mt-3 sm:mt-4 pt-3 border-t border-slate-200/75 dark:border-[#1E2630] eink:border-black eink-dark:border-white space-y-2 min-w-0"
                >
                  {activePassage ? (
                    <>
                      <p className="text-[14px] sm:text-[15px] leading-relaxed text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white break-words line-clamp-3 sm:line-clamp-4">
                        {activePassage.excerpt}
                      </p>

                      {briefExpanded && activePassage.pearls.length > 0 && (
                        <ul className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-[#1B222B] eink:border-neutral-300 eink-dark:border-neutral-700">
                          {activePassage.pearls.map((pearl, idx) => (
                            <li
                              key={idx}
                              className="flex items-start gap-2 text-xs sm:text-[13px] leading-relaxed text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white"
                            >
                              <span
                                className="mt-2 w-1 h-1 rounded-full bg-[#1E4D45] dark:bg-[#66BFAF] eink:bg-black eink-dark:bg-white shrink-0"
                                aria-hidden="true"
                              />
                              <span className="min-w-0 break-words">{pearl}</span>
                            </li>
                          ))}
                        </ul>
                      )}

                      {briefExpanded && activePassage.focusQuestion && (
                        <div className="pt-2 border-t border-slate-100 dark:border-[#1B222B] eink:border-neutral-300 eink-dark:border-neutral-700 flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs italic text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 break-words flex-1 min-w-[200px]">
                            Focus: {activePassage.focusQuestion}
                          </p>
                          {onBuildSmartCard && (
                            <button
                              type="button"
                              data-testid="today-build-flashcard-btn"
                              onClick={() =>
                                onBuildSmartCard({
                                  sourceText: activePassage.excerpt,
                                  noteContext: activePassage.focusQuestion,
                                  bookId: pick.book.id,
                                  bookTitle: pick.book.title,
                                  topicId: pick.topic.id,
                                  topicTitle: pick.topic.title,
                                  contextBreadcrumb: pick.topic.contextBreadcrumb,
                                  bookArchetype: activeBookArchetype ?? undefined,
                                  pageNumber: activePassage.pageNumber,
                                })
                              }
                              className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] shrink-0 whitespace-nowrap"
                            >
                              <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>Build Flashcard</span>
                            </button>
                          )}
                        </div>
                      )}
                    </>
                  ) : passageAnalyzing ? (
                    <div
                      className="space-y-2 py-0.5"
                      aria-busy="true"
                      aria-label="Analyzing textbook passage locally"
                    >
                      <div className="text-[11px] font-medium text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white">
                        Extracting high-yield passage locally…
                      </div>
                      <div className="h-3 w-11/12 rounded bg-slate-200/80 dark:bg-[#1E2630] eink:bg-neutral-200 eink-dark:bg-neutral-800" />
                      <div className="h-3 w-3/4 rounded bg-slate-200/70 dark:bg-[#1E2630] eink:bg-neutral-200 eink-dark:bg-neutral-800" />
                    </div>
                  ) : offlinePreview ? (
                    <p className="text-[14px] sm:text-[15px] leading-relaxed text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white break-words line-clamp-3">
                      {offlinePreview}
                    </p>
                  ) : (
                    <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 break-words">
                      {pick.topic.chapterTitle
                        ? `${pick.topic.chapterTitle} · ${pick.topic.pageCount} ${pick.topic.pageCount === 1 ? 'page' : 'pages'}`
                        : `${pick.topic.pageCount} ${pick.topic.pageCount === 1 ? 'page' : 'pages'} ready in ${pick.book.title}`}
                    </p>
                  )}

                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <p className="text-[11px] text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-300 truncate font-mono-num">
                      {activePassage
                        ? `Extracted locally · p. ${activePassage.pageNumber}`
                        : 'Offline textbook preview'}
                    </p>
                    {hasExpandableBriefDetails && (
                      <button
                        type="button"
                        data-testid="brief-expand-toggle"
                        aria-expanded={briefExpanded}
                        onClick={() => setBriefExpanded((prev) => !prev)}
                        className="inline-flex items-center gap-1 min-h-[40px] px-2.5 rounded-lg text-xs font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-slate-100/80 dark:hover:bg-[#1C242E] whitespace-nowrap shrink-0"
                      >
                        <span>{briefExpanded ? 'Less context' : 'Key points'}</span>
                        {briefExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="mt-5 py-3">
                <h1
                  id="todays-read-heading"
                  className="font-display vade-fluid-heading font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white [text-wrap:balance]"
                >
                  {rotationFocus.activeTag
                    ? `No sections tagged ${rotationFocus.activeTag}`
                    : 'Add a textbook to begin'}
                </h1>
                <p className="mt-1.5 text-xs sm:text-sm text-slate-500 dark:text-slate-400 eink:text-neutral-900 eink-dark:text-neutral-200 max-w-md">
                  {rotationFocus.activeTag
                    ? 'Select another textbook in Recent Books, tag chapters in Library, or clear the rotation filter.'
                    : 'Import any medical PDF to start structured daily reading and offline active recall.'}
                </p>
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={onOpenLibrary}
                    className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs sm:text-sm font-semibold"
                  >
                    <span>Open Library</span>
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </button>
                  {rotationFocus.activeTag && (
                    <button
                      type="button"
                      onClick={() => onChangeRotationFocus({ ...rotationFocus, activeTag: null })}
                      className="inline-flex items-center gap-2 min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
                    >
                      <span>All Rotations</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Primary Thumb-Reach Action Bar — pinned cleanly at card base */}
          {pick && focusTarget && (
            <div className="mt-5 pt-4 border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:gap-2.5">
              <button
                type="button"
                data-testid="begin-reading-btn"
                onClick={() =>
                  onBeginReading(
                    pick.book.id,
                    pick.topic.id,
                    focusTarget.targetPage,
                    focusTarget.targetYFraction,
                    focusTarget.targetLabel
                  )
                }
                className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 sm:px-5 py-2.5 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink:hover:bg-neutral-800 eink-dark:bg-white eink-dark:hover:bg-neutral-200 text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-sm font-semibold transition-colors whitespace-nowrap"
              >
                <BookOpen className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="truncate">Begin Reading</span>
                <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
              </button>

              <button
                type="button"
                data-testid="next-pick-btn"
                onClick={onNextPick}
                aria-label="Pick next highest-priority topic in this textbook"
                title="Advance to the next highest-priority topic in this textbook"
                className="inline-flex items-center justify-center gap-1.5 min-h-[48px] px-3.5 sm:px-4 py-2 rounded-xl border border-[#1E4D45]/30 dark:border-[#4DA897]/35 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-[#1E4D45]/[0.05] dark:bg-[#4DA897]/10 eink:bg-white eink-dark:bg-black text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-[#1E4D45]/12 dark:hover:bg-[#4DA897]/20 eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
              >
                <Target className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Next Pick</span>
              </button>
            </div>
          )}
        </article>

        {/* Companion Quick Action Column: Pending Review + Recent Books Grid */}
        <div className="lg:col-span-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-4 min-w-0">
          {/* Tile 2: Pending Review Quick Action Tile */}
          <article
            aria-labelledby="pending-review-heading"
            data-testid="hub-pending-review-tile"
            className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-4 sm:p-5 flex flex-col justify-between gap-3.5 min-w-0 overflow-hidden"
          >
            <div className="min-w-0">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Layers
                    className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
                    aria-hidden="true"
                  />
                  <h2
                    id="pending-review-heading"
                    className="font-display text-sm sm:text-base font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white truncate"
                  >
                    Pending Review
                  </h2>
                </div>
                <span className="font-mono-num text-xs text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white shrink-0">
                  {pendingReview.statusLabel}
                </span>
              </div>

              <div className="mt-3 flex items-baseline justify-between gap-3">
                <div className="flex items-baseline gap-2 min-w-0">
                  <span
                    data-testid="hub-pending-due-count"
                    className="font-mono-num text-3xl font-semibold tracking-tight text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white"
                  >
                    {pendingReview.dueCount}
                  </span>
                  <span className="text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 font-mono-num truncate">
                    {pendingReview.dueCount === 1 ? 'card due' : 'cards due'}
                    {pendingReview.estimatedMinutes > 0 ? ` · ~${pendingReview.estimatedMinutes}m` : ''}
                  </span>
                </div>
                <span className="font-mono-num text-[11px] text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-300 shrink-0">
                  {pendingReview.totalCount} total
                </span>
              </div>

              {pendingReview.nextCardTopic && (
                <p className="mt-2 pt-2 border-t border-slate-100 dark:border-[#1E252D] eink:border-neutral-300 eink-dark:border-neutral-700 text-xs text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200 truncate">
                  Next: <span className="font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">{pendingReview.nextCardTopic}</span>
                </p>
              )}
            </div>

            <button
              type="button"
              data-testid="hub-start-review-btn"
              onClick={onOpenReview}
              className={`w-full inline-flex items-center justify-center gap-2 min-h-[48px] px-4 py-2 rounded-xl text-sm font-semibold transition-colors whitespace-nowrap ${
                pendingReview.dueCount > 0
                  ? 'border border-[#1E4D45]/35 dark:border-[#4DA897]/45 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-[#1E4D45]/[0.07] hover:bg-[#1E4D45]/14 dark:bg-[#4DA897]/14 dark:hover:bg-[#4DA897]/22 eink:bg-black eink:hover:bg-neutral-800 eink-dark:bg-white eink-dark:hover:bg-neutral-200 text-[#1E4D45] dark:text-[#7CD0BF] eink:text-white eink-dark:text-black'
                  : 'border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] eink-dark:hover:bg-neutral-900'
              }`}
            >
              <span>{pendingReview.dueCount > 0 ? 'Start Review' : 'Browse Deck'}</span>
              <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
            </button>
          </article>

          {/* Tile 3: Recent Books 2-Column Quick Grid */}
          <article
            aria-labelledby="recent-books-heading"
            data-testid="hub-recent-books-tile"
            className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-4 sm:p-5 flex flex-col justify-between gap-3 min-w-0 overflow-hidden"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Library
                  className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
                  aria-hidden="true"
                />
                <h2
                  id="recent-books-heading"
                  className="font-display text-sm sm:text-base font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white truncate"
                >
                  Recent Books
                </h2>
                <span className="font-mono-num text-[11px] text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-300 shrink-0">
                  {books.length}
                </span>
              </div>

              <button
                type="button"
                data-testid="hub-all-books-btn"
                onClick={onOpenLibrary}
                className="inline-flex items-center gap-1 min-h-[44px] px-2.5 rounded-xl text-xs font-medium text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1A2129] eink-dark:hover:bg-neutral-900 whitespace-nowrap shrink-0"
              >
                <span>Library</span>
                <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              </button>
            </div>

            {recentBookTiles.length === 0 ? (
              <button
                type="button"
                onClick={onOpenLibrary}
                className="w-full min-h-[96px] p-4 rounded-xl border border-dashed border-slate-300 dark:border-[#2A333E] eink:border-black eink-dark:border-white flex flex-col items-center justify-center gap-1.5 text-center text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#182028] transition-colors"
              >
                <Plus className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white" aria-hidden="true" />
                <span>Import your first medical PDF</span>
              </button>
            ) : (
              <div
                data-testid="recent-books-grid"
                className="grid grid-cols-2 gap-2.5 flex-1"
              >
                {recentBookTiles.map((tile) => {
                  const { book, isActive, resumePage, hasResumeProgress, completionPct } = tile;
                  return (
                    <div
                      key={book.id}
                      data-testid={`recent-book-tile-${book.id}`}
                      className={`rounded-xl border p-3 flex flex-col justify-between gap-2.5 min-w-0 transition-colors ${
                        isActive
                          ? 'border-[#1E4D45]/45 dark:border-[#4DA897]/55 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-[#1E4D45]/[0.04] dark:bg-[#4DA897]/[0.08] eink:bg-neutral-100 eink-dark:bg-neutral-900'
                          : 'border-slate-200/80 dark:border-[#232B35] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-slate-50/50 dark:bg-[#10151B] eink:bg-white eink-dark:bg-black'
                      }`}
                    >
                      <button
                        type="button"
                        data-testid={`shelf-book-${book.id}`}
                        aria-pressed={isActive}
                        onClick={() => onSelectActiveBook(book.id)}
                        className="text-left min-w-0 group focus:outline-hidden"
                      >
                        <div className="flex items-center justify-between gap-1.5 text-[11px] font-mono-num text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                          <span className={isActive ? 'font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white inline-flex items-center gap-1' : ''}>
                            {isActive && <Check className="w-3 h-3 shrink-0" aria-hidden="true" />}
                            <span>{isActive ? 'On Desk' : `p. ${resumePage}`}</span>
                          </span>
                          <span>{completionPct}%</span>
                        </div>

                        <p className="mt-1 text-xs sm:text-[13px] font-semibold leading-snug text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white line-clamp-2 group-hover:text-[#1E4D45] dark:group-hover:text-[#7CD0BF] transition-colors">
                          {book.title}
                        </p>

                        <div className="mt-2 h-1 w-full rounded-full bg-slate-200/80 dark:bg-[#1E252D] eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white transition-all"
                            style={{ width: `${completionPct}%` }}
                          />
                        </div>
                      </button>

                      <button
                        type="button"
                        data-testid={`recent-book-open-${book.id}`}
                        onClick={() => {
                          const matchedTopic = book.topics.find(
                            (t) => !t.excluded && resumePage >= t.startPage && resumePage <= t.endPage
                          );
                          onOpenTopicLocation(book.id, resumePage, matchedTopic?.id);
                        }}
                        className="w-full min-h-[40px] px-2.5 rounded-lg bg-white dark:bg-[#171E26] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#29333F] eink:border eink:border-black eink-dark:border eink-dark:border-white hover:bg-slate-50 dark:hover:bg-[#1F2833] text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap"
                      >
                        <span className="truncate font-mono-num">
                          {hasResumeProgress ? `Resume p.${resumePage}` : 'Open PDF'}
                        </span>
                        <ArrowRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}

                {/* Balanced Companion Tile when 1 textbook is present */}
                {recentBookTiles.length === 1 && (
                  <button
                    type="button"
                    data-testid="recent-books-add-tile"
                    onClick={onOpenLibrary}
                    className="rounded-xl border border-dashed border-slate-300/90 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-3 flex flex-col items-center justify-center gap-1.5 text-center hover:bg-slate-50 dark:hover:bg-[#182028] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 transition-colors min-h-[116px]"
                  >
                    <Plus
                      className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
                      aria-hidden="true"
                    />
                    <span className="text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                      Add Textbook
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                      Import local PDF
                    </span>
                  </button>
                )}
              </div>
            )}
          </article>
        </div>
      </section>

      {/* Secondary Tools Row: Collapsed by Default to Prevent Sensory Overload */}
      <div className="mt-4 lg:mt-5 grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-5 items-start">
        <div className="lg:col-span-7 min-w-0">
          {pick && (
            <CrossTextbookLookupCard
              activeBook={pick.book}
              activeTopic={pick.topic}
              activePassage={activePassage}
              allBooks={allBooks && allBooks.length > 0 ? allBooks : books}
              annotations={allAnnotations}
              cards={allCards}
              indexedPagesByBook={indexedPagesByBook}
              onOpenLocation={onOpenTopicLocation}
              onOpenReview={onOpenReview}
              onOpenIndexSettings={onOpenIndexSettings}
              onOpenConceptDossier={onOpenConceptDossier}
            />
          )}
        </div>

        <section
          aria-labelledby="retention-radar-heading"
          data-testid="study-analytics-panel"
          className="lg:col-span-5 rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white overflow-hidden min-w-0"
        >
          <button
            type="button"
            onClick={handleToggleRadar}
            aria-expanded={!radarCollapsed}
            data-testid="retention-radar-toggle"
            className="w-full min-h-[52px] px-4 py-3 sm:px-5 flex items-center justify-between gap-2 text-left hover:bg-slate-50/80 dark:hover:bg-[#182028] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 transition-colors"
          >
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
              <h2
                id="retention-radar-heading"
                className="font-display text-sm sm:text-base font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white"
              >
                Retention Radar
              </h2>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white font-mono-num">
                <Flame className="w-3 h-3 shrink-0" aria-hidden="true" />
                <span>{heatmap.currentStreakDays}d</span>
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 font-mono-num">
                {retentionStats.estimatedRetentionPct}%
              </span>
              {weakTopics.length > 0 && (
                <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400 eink:text-black eink-dark:text-white font-mono-num">
                  <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>{weakTopics.length}</span>
                </span>
              )}
            </div>

            <span className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-slate-400 dark:text-slate-500 eink:text-black eink-dark:text-white shrink-0">
              {radarCollapsed ? (
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              ) : (
                <ChevronUp className="w-4 h-4" aria-hidden="true" />
              )}
            </span>
          </button>

          {!radarCollapsed && (
            <div
              data-testid="retention-radar-body"
              className="px-4 pb-4 pt-2 sm:px-5 border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white space-y-3"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                <span>
                  <strong className="font-mono-num font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                    {heatmap.activeDaysCount}d
                  </strong>{' '}
                  / 12w
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  <strong className="font-mono-num font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                    {retentionStats.masteredCards}
                  </strong>{' '}
                  mastered
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  <strong className="font-mono-num font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                    {retentionStats.totalLapses}
                  </strong>{' '}
                  {retentionStats.totalLapses === 1 ? 'lapse' : 'lapses'}
                </span>
              </div>

              <div className="space-y-3">
                <div className="overflow-x-auto max-w-full">
                  <div
                    role="img"
                    aria-label={`12-week study activity heatmap: ${heatmap.activeDaysCount} active days, ${heatmap.currentStreakDays}-day streak`}
                    className="inline-grid grid-cols-12 gap-[3px]"
                  >
                    {heatmapWeeks.map((week, wIdx) => (
                      <div key={wIdx} className="grid grid-rows-7 gap-[3px]">
                        {week.map((cell) => (
                          <div
                            key={cell.dateIso}
                            title={`${cell.dateIso}: ${cell.count} study event${cell.count === 1 ? '' : 's'}`}
                            className={`w-[11px] h-[11px] rounded-[2px] ${HEATMAP_LEVEL_CLASSES[cell.level]}`}
                          />
                        ))}
                      </div>
                    ))}
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                    <span className="font-mono-num">{heatmap.totalEvents} events</span>
                    <div className="inline-flex items-center gap-[3px]" aria-hidden="true">
                      <span>Less</span>
                      {([0, 1, 2, 3, 4] as const).map((lvl) => (
                        <span
                          key={lvl}
                          className={`w-2 h-2 rounded-[2px] ${HEATMAP_LEVEL_CLASSES[lvl]}`}
                        />
                      ))}
                      <span>More</span>
                    </div>
                  </div>
                </div>

                <div className="min-w-0 pt-2.5 border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white">
                      <AlertTriangle
                        className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 eink:text-black eink-dark:text-white shrink-0"
                        aria-hidden="true"
                      />
                      <span>Weak Topics</span>
                    </span>
                    {weakTopics.length > 0 && (
                      <span className="font-mono-num text-[10px] text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-300">
                        {weakTopics.length} flagged
                      </span>
                    )}
                  </div>

                  {adaptiveInsights.examPacing && (
                    <p
                      data-testid="adaptive-exam-pacing"
                      className="mb-2.5 text-[11px] font-mono-num text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white"
                    >
                      {adaptiveInsights.examPacing.examName} pacing: ~
                      {adaptiveInsights.examPacing.recommendedTopicsPerDay} topics/day ·{' '}
                      {adaptiveInsights.examPacing.recommendedReviewsPerDay} reviews/day ({adaptiveInsights.examPacing.daysRemaining}d left)
                    </p>
                  )}

                  {weakTopics.length === 0 && adaptiveInsights.fragileConcepts.length === 0 ? (
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                      None flagged yet. Shaky chapters or lapsed cards surface here.
                    </p>
                  ) : (
                    <ul className="mt-1.5 divide-y divide-slate-100 dark:divide-[#1E252D] eink:divide-neutral-300 eink-dark:divide-neutral-700">
                      {(adaptiveInsights.fragileConcepts.length > 0
                        ? adaptiveInsights.fragileConcepts.map((fc) => ({
                            key: fc.id,
                            title: fc.label,
                            bookTitle: fc.bookTitle,
                            reason: fc.reason,
                            bookId: fc.bookId,
                            page: fc.pageNumber,
                            topicId: fc.topicId,
                            dossierQuery: fc.conceptQuery,
                          }))
                        : weakTopics.map((item) => ({
                            key: `${item.bookId}-${item.topicId}`,
                            title: item.topicTitle,
                            bookTitle: item.bookTitle,
                            reason: item.reason,
                            bookId: item.bookId,
                            page: item.startPage,
                            topicId: item.topicId,
                            dossierQuery: item.topicTitle,
                          }))
                      ).map((row) => (
                        <li
                          key={row.key}
                          className="py-1.5 first:pt-0.5 last:pb-0 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                              {row.title}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                              {row.bookTitle} · {row.reason}
                            </p>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {onOpenConceptDossier && (
                              <button
                                type="button"
                                onClick={() => onOpenConceptDossier(row.dossierQuery)}
                                className="inline-flex items-center min-h-[36px] px-2 rounded-lg border border-slate-200 dark:border-[#2A333E] eink:border eink:border-black eink-dark:border eink-dark:border-white text-[11px] font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129]"
                              >
                                Dossier
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                onOpenTopicLocation(row.bookId, row.page, row.topicId)
                              }
                              className="inline-flex items-center min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-[11px] font-medium text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129]"
                            >
                              <span className="font-mono-num">p.{row.page}</span>
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}

                  {/* Deterministic Companion Chapters ("Smart Next Read") across other textbooks */}
                  {companionChapters.length > 0 && (
                    <div
                      data-testid="companion-chapters-section"
                      className="mt-3 pt-2.5 border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white"
                    >
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white">
                          Companion Chapters
                        </span>
                        <span className="text-[10px] font-mono-num text-slate-400 dark:text-slate-500">
                          Cross-book match
                        </span>
                      </div>
                      <ul className="divide-y divide-slate-100 dark:divide-[#1E252D] eink:divide-neutral-300 eink-dark:divide-neutral-700">
                        {companionChapters.map((comp) => (
                          <li
                            key={comp.id}
                            className="py-1.5 first:pt-0.5 last:pb-0 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                                {comp.topicTitle}
                              </p>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                                {comp.bookTitle}
                                {comp.archetypeLabel ? ` · ${comp.archetypeLabel}` : ''}
                                {' · '}
                                {comp.sharedConcepts.join(', ')}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                onOpenTopicLocation(comp.bookId, comp.startPage, comp.topicId)
                              }
                              className="inline-flex items-center min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-[#2A333E] eink:border eink:border-black eink-dark:border eink-dark:border-white text-[11px] font-medium text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] shrink-0"
                            >
                              <span className="font-mono-num">{comp.pageRangeLabel}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
