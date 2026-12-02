import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Highlighter,
  Library,
  SlidersHorizontal,
} from 'lucide-react';
import type { TopicSection } from '../../types/vade';
import type { ReaderHandedness } from '../../lib/ergonomicsPreferences';
import { findTopicForPage } from '../../lib/topicEngine';
import { formatSpreadPageLabel, type SpreadPagePair } from '../../lib/readerSpread';
import type { ReaderTool } from './highlightPalette';

interface ReaderBottomDockProps {
  visible: boolean;
  tool: ReaderTool;
  readerHandedness?: ReaderHandedness;
  bookmarkCount?: number;
  isCurrentPageBookmarked?: boolean;
  showToolsSheet: boolean;
  toolsTriggerRef: React.RefObject<HTMLButtonElement | null>;
  isEinkReader: boolean;
  isDarkEink: boolean;
  pageNumber: number;
  totalPages: number;
  spreadPair: SpreadPagePair;
  topics: TopicSection[];
  onJumpToPage: (targetPage: number) => void;
  onPrevPage: () => void;
  onNextPage: () => void;
  onQuickToggleAnnotate: () => void;
  onOpenCrossLookup?: () => void;
  onToggleBookmarks: () => void;
  onToggleToolsSheet: () => void;
}

/**
 * Slim auto-hiding 56px Reader Bottom Footer:
 * - Interactive page scrubber with live floating chapter preview tooltip (commits jump on release)
 * - Tap-to-jump inline page number popover
 * - Clean 4-action thumb bar (Annotate, Compare, Bookmarks, Tools Sheet) honoring handedness
 */
export const ReaderBottomDock: React.FC<ReaderBottomDockProps> = React.memo(
  ({
    visible,
    tool,
    readerHandedness = 'right',
    bookmarkCount = 0,
    isCurrentPageBookmarked = false,
    showToolsSheet,
    toolsTriggerRef,
    isEinkReader,
    isDarkEink,
    pageNumber,
    totalPages,
    spreadPair,
    topics,
    onJumpToPage,
    onPrevPage,
    onNextPage,
    onQuickToggleAnnotate,
    onOpenCrossLookup,
    onToggleBookmarks,
    onToggleToolsSheet,
  }) => {
    const [scrubPage, setScrubPage] = useState<number | null>(null);
    const [showJumpPopover, setShowJumpPopover] = useState(false);
    const [jumpText, setJumpText] = useState(String(pageNumber));
    const jumpPopoverRef = useRef<HTMLDivElement>(null);
    const jumpInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
      setJumpText(String(pageNumber));
    }, [pageNumber]);

    useEffect(() => {
      if (!visible && showJumpPopover) {
        setShowJumpPopover(false);
      }
    }, [visible, showJumpPopover]);

    useEffect(() => {
      if (!showJumpPopover) return;
      window.setTimeout(() => jumpInputRef.current?.select(), 20);
      const onDown = (e: PointerEvent) => {
        const target = e.target as Node | null;
        if (target && jumpPopoverRef.current?.contains(target)) return;
        setShowJumpPopover(false);
      };
      document.addEventListener('pointerdown', onDown);
      return () => document.removeEventListener('pointerdown', onDown);
    }, [showJumpPopover]);

    const safeTotal = Math.max(1, totalPages);
    const displayPage = scrubPage ?? pageNumber;
    const scrubTopic = useMemo(
      () => (scrubPage !== null ? findTopicForPage(topics, scrubPage) : undefined),
      [topics, scrubPage]
    );

    const canGoPrev = spreadPair.isSpreadActive ? spreadPair.leftPage > 1 : pageNumber > 1;
    const canGoNext = spreadPair.isSpreadActive
      ? (spreadPair.rightPage ?? spreadPair.leftPage) < safeTotal
      : pageNumber < safeTotal;
    const isLeftHanded = readerHandedness === 'left';
    const isAnnotating = tool !== 'read';

    const commitScrub = (finalPage?: number) => {
      const target = finalPage ?? scrubPage;
      setScrubPage(null);
      if (typeof target === 'number' && target !== pageNumber) {
        onJumpToPage(Math.max(1, Math.min(safeTotal, target)));
      }
    };

    const handleJumpSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      const parsed = Number.parseInt(jumpText, 10);
      if (Number.isFinite(parsed)) {
        const clamped = Math.max(1, Math.min(safeTotal, parsed));
        onJumpToPage(clamped);
        setJumpText(String(clamped));
      } else {
        setJumpText(String(pageNumber));
      }
      setShowJumpPopover(false);
    };

    return (
      <>
        {/* Live Scrubber Chapter Preview Tooltip (shown only while scrubbing) */}
        {scrubPage !== null && (
          <div
            role="status"
            aria-live="polite"
            data-testid="reader-scrubber-tooltip"
            className="pointer-events-none fixed left-1/2 -translate-x-1/2 bottom-[calc(72px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] z-40 max-w-[calc(100vw-24px)] px-3.5 py-2 rounded-xl bg-[#14191F]/95 dark:bg-[#1C242E]/95 eink:bg-white eink-dark:bg-black text-white eink:text-black eink-dark:text-white border border-slate-700/80 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white shadow-xl backdrop-blur-md text-center"
          >
            <p className="text-xs font-mono-num font-semibold">
              p. {scrubPage} / {safeTotal}
            </p>
            {scrubTopic && (
              <p className="text-[11px] opacity-85 truncate max-w-[260px] mt-0.5">
                {scrubTopic.title}
              </p>
            )}
          </div>
        )}

        {/* Compact Tap-to-Jump Page Popover */}
        {showJumpPopover && (
          <div
            ref={jumpPopoverRef}
            data-testid="reader-page-jump-popover"
            className="fixed left-1/2 -translate-x-1/2 bottom-[calc(66px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] z-50 px-3 py-2.5 rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white shadow-2xl vade-popover-in"
          >
            <form onSubmit={handleJumpSubmit} className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!canGoPrev}
                aria-label="Previous page"
                onClick={onPrevPage}
                className="min-h-[40px] min-w-[38px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] disabled:opacity-35"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <input
                ref={jumpInputRef}
                type="number"
                min={1}
                max={safeTotal}
                value={jumpText}
                onChange={(e) => setJumpText(e.target.value)}
                aria-label="Jump to page number"
                className="w-16 min-h-[40px] px-2 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white bg-slate-50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-center font-mono-num text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white"
              />
              <span className="text-xs font-mono-num text-slate-400 dark:text-slate-500 eink:text-black eink-dark:text-white px-0.5">
                / {safeTotal}
              </span>
              <button
                type="submit"
                className="min-h-[40px] px-3 rounded-xl bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold"
              >
                Go
              </button>
              <button
                type="button"
                disabled={!canGoNext}
                aria-label="Next page"
                onClick={onNextPage}
                className="min-h-[40px] min-w-[38px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] disabled:opacity-35"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </form>
          </div>
        )}

        {/* Minimal E-Ink Corner Folio when bars are hidden */}
        {isEinkReader && !visible && (
          <div
            data-testid="eink-minimal-folio"
            className={`pointer-events-none fixed bottom-2 right-3 z-20 px-2 py-0.5 text-[11px] font-mono-num border ${
              isDarkEink
                ? 'bg-black border-white text-white'
                : 'bg-white border-black text-black'
            }`}
          >
            {formatSpreadPageLabel(spreadPair, safeTotal)}
          </div>
        )}

        {/* Slim 56px Auto-Hiding Bottom Footer */}
        <footer
          aria-hidden={!visible}
          data-testid="pdf-bottom-toolbar"
          data-handedness={readerHandedness}
          className={`absolute bottom-0 inset-x-0 z-30 px-2 sm:px-4 py-1.5 pb-safe bg-white/95 dark:bg-[#11161C]/95 eink:bg-white eink-dark:bg-black backdrop-blur-md border-t border-slate-200/90 dark:border-[#1E252D] eink:border-t-[1.5px] eink:border-black eink-dark:border-t-[1.5px] eink-dark:border-white transition-transform duration-200 ease-out ${
            visible ? 'translate-y-0' : 'translate-y-full pointer-events-none'
          }`}
        >
          <div
            className={`mx-auto max-w-5xl min-h-[44px] flex items-center gap-2 sm:gap-3 ${
              isLeftHanded ? 'flex-row-reverse' : 'flex-row'
            }`}
          >
            {/* Interactive Page Scrubber + Tap-to-Jump Folio */}
            <div className="flex-1 min-w-0 flex items-center gap-2">
              <button
                type="button"
                data-testid="reader-page-jump-trigger"
                onClick={() => setShowJumpPopover((o) => !o)}
                aria-label={`Current page ${pageNumber} of ${safeTotal}. Tap to jump to a page`}
                className="min-h-[38px] px-2 rounded-lg text-[11px] font-mono-num font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] whitespace-nowrap shrink-0"
              >
                p. {displayPage}
                <span className="opacity-55"> / {safeTotal}</span>
              </button>

              <input
                type="range"
                min={1}
                max={safeTotal}
                value={displayPage}
                aria-label="Scrub pages"
                data-testid="reader-page-scrubber"
                onChange={(e) => {
                  const val = Number.parseInt(e.target.value, 10);
                  if (Number.isFinite(val)) {
                    setScrubPage(val);
                  }
                }}
                onPointerUp={() => commitScrub()}
                onTouchEnd={() => commitScrub()}
                onKeyUp={() => commitScrub()}
                onBlur={() => commitScrub()}
                className="flex-1 min-w-[64px] h-2 accent-[#1E4D45] dark:accent-[#4DA897] eink:accent-black eink-dark:accent-white cursor-pointer"
              />
            </div>

            {/* Clean 4-Action Thumb Bar */}
            <div
              className={`flex items-center gap-0.5 sm:gap-1 shrink-0 ${
                isLeftHanded ? 'flex-row-reverse' : 'flex-row'
              }`}
            >
              <button
                type="button"
                aria-label={isAnnotating ? 'Exit annotation tool' : 'Quick highlight mode'}
                aria-pressed={isAnnotating}
                data-testid="dock-annotate-btn"
                onClick={onQuickToggleAnnotate}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[44px] px-2 sm:px-2.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap ${
                  isAnnotating
                    ? 'bg-amber-500/20 text-amber-900 dark:text-amber-300 eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                    : 'text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15'
                }`}
              >
                <Highlighter className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="hidden md:inline">Annotate</span>
              </button>

              {onOpenCrossLookup && (
                <button
                  type="button"
                  data-testid="dock-cross-lookup-btn"
                  onClick={onOpenCrossLookup}
                  aria-label="Compare across textbooks"
                  title="Cross-Textbook Lookup"
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[44px] px-2 sm:px-2.5 rounded-xl text-xs font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15 transition-colors whitespace-nowrap"
                >
                  <Library className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="hidden md:inline">Compare</span>
                </button>
              )}

              <button
                type="button"
                data-testid="reader-bookmarks-btn"
                onClick={onToggleBookmarks}
                aria-label={
                  bookmarkCount > 0
                    ? `Bookmarks and pinned protocols (${bookmarkCount})`
                    : 'Bookmark this page'
                }
                className={`inline-flex items-center justify-center gap-1 min-h-[44px] min-w-[44px] px-2 sm:px-2.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap ${
                  isCurrentPageBookmarked
                    ? 'bg-[#1E4D45]/12 text-[#1E4D45] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                    : 'text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15'
                }`}
              >
                <Bookmark
                  className={`w-4 h-4 shrink-0 ${isCurrentPageBookmarked ? 'fill-current' : ''}`}
                  aria-hidden="true"
                />
                {bookmarkCount > 0 && (
                  <span className="font-mono-num text-[11px]">{bookmarkCount}</span>
                )}
              </button>

              <button
                ref={toolsTriggerRef}
                type="button"
                data-testid="reader-tools-trigger"
                aria-label="Reader tools and display settings"
                aria-haspopup="dialog"
                aria-expanded={showToolsSheet}
                onClick={onToggleToolsSheet}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[44px] px-2.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap ${
                  showToolsSheet
                    ? 'bg-[#1E4D45] text-white dark:bg-[#4DA897] dark:text-[#0B0E11] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                    : 'bg-slate-100 dark:bg-[#1B222B] eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-200/80 dark:hover:bg-[#232C37]'
                }`}
              >
                <SlidersHorizontal className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Tools</span>
              </button>
            </div>
          </div>
        </footer>
      </>
    );
  }
);

ReaderBottomDock.displayName = 'ReaderBottomDock';
