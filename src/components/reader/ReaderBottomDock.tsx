import React from 'react';
import {
  AlignLeft,
  ArrowLeftRight,
  ArrowUpDown,
  Bookmark,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Contrast,
  Crop,
  FileText,
  Hand,
  Highlighter,
  Library,
  List,
  Maximize2,
  Moon,
  MoreHorizontal,
  PenTool,
  Plus,
  RefreshCw,
  RotateCw,
  Scan,
  Search,
  Sun,
  Underline as UnderlineIcon,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ReaderPaperMode, ReaderScrollMode } from '../../types/vade';
import type { ColumnSnapState } from '../../lib/pdfSmartViewport';
import type { ReaderOrientationMode } from '../../lib/nativeSafBridge';
import type { ReaderHandedness } from '../../lib/ergonomicsPreferences';
import { formatZoomPercent, MAX_PDF_ZOOM, MIN_PDF_ZOOM } from '../../lib/pdfZoom';
import { formatSpreadPageLabel, type SpreadPagePair } from '../../lib/readerSpread';
import type { ReaderTool } from './highlightPalette';

interface ReaderBottomDockProps {
  visible: boolean;
  tool: ReaderTool;
  readerHandedness?: ReaderHandedness;
  bookmarkCount?: number;
  isCurrentPageBookmarked?: boolean;
  onToggleToc?: () => void;
  onToggleBookmarks?: () => void;
  isVisualLandscape: boolean;
  orientationMode: ReaderOrientationMode;
  showOverflowMenu: boolean;
  overflowMenuRef: React.RefObject<HTMLDivElement | null>;
  overflowTriggerRef: React.RefObject<HTMLButtonElement | null>;
  palmRejection: boolean;
  autoCropMargins: boolean;
  columnSnap: ColumnSnapState;
  canSpread: boolean;
  twoPageSpread: boolean;
  reflowMode: boolean;
  scrollMode: ReaderScrollMode;
  paperMode: ReaderPaperMode;
  isEinkReader: boolean;
  isDarkEink: boolean;
  einkTapZones: boolean;
  zoom: number;
  pageNumber: number;
  totalPages: number;
  spreadPair: SpreadPagePair;
  pageJumpInput: string;
  onSelectTool: (next: ReaderTool) => void;
  onToggleOrientation: () => void;
  onToggleOverflowMenu: () => void;
  onOpenCompleteSheet: () => void;
  onOpenNewCardModal: () => void;
  onTogglePalmRejection: () => void;
  onToggleAutoCrop: () => void;
  onCycleColumnSnap: () => void;
  onToggleTwoPageSpread: () => void;
  onToggleReflowMode: () => void;
  onChangeScrollMode: (mode: ReaderScrollMode) => void;
  onSelectPaperMode: (mode: ReaderPaperMode) => void;
  onToggleEinkTapZones: () => void;
  onTriggerEinkRefresh: () => void;
  onEnterImmersive: () => void;
  onOpenCrossLookup?: () => void;
  onOpenGlobalSearch: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onZoomIn: () => void;
  onPrevPage: () => void;
  onNextPage: () => void;
  onChangePageJumpInput: (val: string) => void;
  onSubmitPageJump: (e: React.FormEvent) => void;
}

export const ReaderBottomDock: React.FC<ReaderBottomDockProps> = React.memo(
  ({
    visible,
    tool,
    readerHandedness = 'right',
    bookmarkCount = 0,
    isCurrentPageBookmarked = false,
    onToggleToc,
    onToggleBookmarks,
    isVisualLandscape,
    orientationMode,
    showOverflowMenu,
    overflowMenuRef,
    overflowTriggerRef,
    palmRejection,
    autoCropMargins,
    columnSnap,
    canSpread,
    twoPageSpread,
    reflowMode,
    scrollMode,
    paperMode,
    isEinkReader,
    isDarkEink,
    einkTapZones,
    zoom,
    pageNumber,
    totalPages,
    spreadPair,
    pageJumpInput,
    onSelectTool,
    onToggleOrientation,
    onToggleOverflowMenu,
    onOpenCompleteSheet,
    onOpenNewCardModal,
    onTogglePalmRejection,
    onToggleAutoCrop,
    onCycleColumnSnap,
    onToggleTwoPageSpread,
    onToggleReflowMode,
    onChangeScrollMode,
    onSelectPaperMode,
    onToggleEinkTapZones,
    onTriggerEinkRefresh,
    onEnterImmersive,
    onOpenCrossLookup,
    onOpenGlobalSearch,
    onZoomOut,
    onZoomReset,
    onZoomIn,
    onPrevPage,
    onNextPage,
    onChangePageJumpInput,
    onSubmitPageJump,
  }) => {
    const canGoNext = spreadPair.isSpreadActive
      ? (spreadPair.rightPage ?? spreadPair.leftPage) < totalPages
      : pageNumber < totalPages;
    const canGoPrev = spreadPair.isSpreadActive ? spreadPair.leftPage > 1 : pageNumber > 1;
    const isLeftHanded = readerHandedness === 'left';

    return (
      <>
        {/* Upward Bottom Overflow Menu (anchored to thumb side) */}
        {showOverflowMenu && (
          <div
            ref={overflowMenuRef}
            role="menu"
            aria-label="More reader tools menu"
            data-testid="bottom-overflow-menu"
            className={`fixed ${
              isLeftHanded ? 'left-2 sm:left-4' : 'right-2 sm:right-4'
            } bottom-[calc(64px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] z-50 w-72 max-w-[calc(100vw-16px)] max-h-[calc(100vh-120px)] overflow-y-auto rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white shadow-2xl p-2 space-y-1`}
          >
            {onToggleToc && (
              <button
                type="button"
                role="menuitem"
                data-testid="overflow-toc-btn"
                onClick={onToggleToc}
                className="w-full min-h-[44px] px-3 rounded-xl flex items-center gap-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15"
              >
                <List
                  className="w-4 h-4 shrink-0 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
                  aria-hidden="true"
                />
                <span className="truncate">Table of Contents</span>
              </button>
            )}

            {onToggleBookmarks && (
              <button
                type="button"
                role="menuitem"
                data-testid="overflow-bookmarks-btn"
                onClick={onToggleBookmarks}
                className="w-full min-h-[44px] px-3 rounded-xl flex items-center justify-between gap-2 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15"
              >
                <span className="inline-flex items-center gap-2.5 min-w-0">
                  <Bookmark
                    className={`w-4 h-4 shrink-0 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white ${
                      isCurrentPageBookmarked ? 'fill-current' : ''
                    }`}
                    aria-hidden="true"
                  />
                  <span className="truncate">Bookmarks &amp; Protocols</span>
                </span>
                {bookmarkCount > 0 && (
                  <span className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white shrink-0">
                    {bookmarkCount}
                  </span>
                )}
              </button>
            )}

            <button
              type="button"
              role="menuitem"
              data-testid="overflow-rotate-btn"
              onClick={onToggleOrientation}
              className="w-full min-h-[44px] px-3 rounded-xl flex items-center justify-between gap-2 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15"
            >
              <span className="inline-flex items-center gap-2.5 min-w-0">
                <RotateCw
                  className="w-4 h-4 shrink-0 text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white"
                  aria-hidden="true"
                />
                <span className="truncate">
                  {isVisualLandscape ? 'Rotate to Portrait' : 'Rotate to Landscape'}
                </span>
              </span>
              {orientationMode !== 'auto' && (
                <span className="text-[10px] font-semibold uppercase text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
                  {orientationMode}
                </span>
              )}
            </button>

            <div className="my-1 border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white" />

            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={reflowMode}
              data-testid="overflow-reading-mode-toggle"
              onClick={onToggleReflowMode}
              className="w-full min-h-[44px] px-3 rounded-xl flex items-center justify-between gap-2 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15"
            >
              <span className="inline-flex items-center gap-2.5 min-w-0">
                <AlignLeft
                  className="w-4 h-4 shrink-0 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
                  aria-hidden="true"
                />
                <span className="truncate">Reading Mode (Text Reflow)</span>
              </span>
              <span
                className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                  reflowMode
                    ? 'bg-[#1E4D45]/15 text-[#1E4D45] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                    : 'bg-slate-100 dark:bg-[#1F2731] eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white'
                }`}
              >
                {reflowMode ? 'ON' : 'OFF'}
              </span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={onOpenNewCardModal}
              className="w-full min-h-[42px] px-3 rounded-xl flex items-center gap-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15"
            >
              <Plus
                className="w-4 h-4 shrink-0 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
                aria-hidden="true"
              />
              <span className="truncate">New Clinical Pearl Card</span>
            </button>

            {canSpread && (
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={twoPageSpread}
                data-testid="overflow-two-page-spread-toggle"
                onClick={onToggleTwoPageSpread}
                className="w-full min-h-[42px] px-3 rounded-xl flex items-center justify-between gap-2 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15"
              >
                <span className="inline-flex items-center gap-2.5">
                  <BookOpen
                    className="w-4 h-4 text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white"
                    aria-hidden="true"
                  />
                  <span>2-Page Landscape Spread</span>
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                    twoPageSpread
                      ? 'bg-[#1E4D45]/15 text-[#1E4D45] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                      : 'bg-slate-100 dark:bg-[#1F2731] eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white'
                  }`}
                >
                  {twoPageSpread ? 'ON' : 'OFF'}
                </span>
              </button>
            )}

            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={palmRejection}
              onClick={onTogglePalmRejection}
              className="w-full min-h-[42px] px-3 rounded-xl flex items-center justify-between gap-2 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15"
            >
              <span className="inline-flex items-center gap-2.5">
                <Hand
                  className="w-4 h-4 text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white"
                  aria-hidden="true"
                />
                <span>Stylus Palm Rejection</span>
              </span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                  palmRejection
                    ? 'bg-[#1E4D45]/15 text-[#1E4D45] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                    : 'bg-slate-100 dark:bg-[#1F2731] eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white'
                }`}
              >
                {palmRejection ? 'ON' : 'OFF'}
              </span>
            </button>

            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={autoCropMargins}
              data-testid="auto-crop-toggle"
              onClick={onToggleAutoCrop}
              className="w-full min-h-[42px] px-3 rounded-xl flex items-center justify-between gap-2 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15"
            >
              <span className="inline-flex items-center gap-2.5">
                <Scan
                  className="w-4 h-4 text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white"
                  aria-hidden="true"
                />
                <span>Auto-Crop Margins</span>
              </span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                  autoCropMargins
                    ? 'bg-[#1E4D45]/15 text-[#1E4D45] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                    : 'bg-slate-100 dark:bg-[#1F2731] eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white'
                }`}
              >
                {autoCropMargins ? 'ON' : 'OFF'}
              </span>
            </button>

            <button
              type="button"
              role="menuitem"
              data-testid="column-snap-toggle"
              onClick={onCycleColumnSnap}
              className="w-full min-h-[42px] px-3 rounded-xl flex items-center justify-between gap-2 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15"
            >
              <span className="inline-flex items-center gap-2.5">
                <Columns2
                  className="w-4 h-4 text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white"
                  aria-hidden="true"
                />
                <span>2-Column Snap Zoom</span>
              </span>
              <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 dark:bg-[#1F2731] eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white uppercase">
                {columnSnap}
              </span>
            </button>

            {/* Scroll / Page Turn Direction Switcher (Horizontal Flip vs Continuous Vertical Scroll) */}
            {!reflowMode && (
              <div className="px-2 py-1.5">
                <p className="px-1 pb-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-white/80">
                  Page Navigation
                </p>
                <div
                  role="radiogroup"
                  aria-label="PDF page scroll direction"
                  data-testid="reader-scroll-mode-switcher"
                  className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-slate-100 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border border-slate-200/80 dark:border-[#26303B] eink:border-black eink-dark:border-white"
                >
                  {(
                    [
                      { id: 'horizontal', label: 'Horizontal Flip', Icon: ArrowLeftRight },
                      { id: 'vertical', label: 'Vertical Scroll', Icon: ArrowUpDown },
                    ] as const
                  ).map(({ id, label, Icon }) => {
                    const active = scrollMode === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        data-testid={`scroll-mode-${id}`}
                        onClick={() => onChangeScrollMode(id)}
                        className={`min-h-[34px] px-2 rounded-lg inline-flex items-center justify-center gap-1 text-[11px] font-medium whitespace-nowrap ${
                          active
                            ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-slate-900 dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                            : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-900 dark:hover:text-slate-100'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">{label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 4-Way Paper Surface Switcher (Daylight | Night | E-Ink | E-Ink Dark) */}
            <div className="px-2 py-1.5">
              <p className="px-1 pb-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-white/80">
                Paper Mode
              </p>
              <div
                role="radiogroup"
                aria-label="Reader paper display mode"
                data-testid="reader-paper-mode-switcher"
                className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-slate-100 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border border-slate-200/80 dark:border-[#26303B] eink:border-black eink-dark:border-white"
              >
                {(
                  [
                    { id: 'paper', label: 'Daylight', Icon: Sun },
                    { id: 'night', label: 'Night', Icon: Moon },
                    { id: 'eink', label: 'E-Ink', Icon: FileText },
                    { id: 'eink-dark', label: 'E-Ink Dark', Icon: Contrast },
                  ] as const
                ).map(({ id, label, Icon }) => {
                  const active = paperMode === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-testid={`paper-mode-${id}`}
                      onClick={() => onSelectPaperMode(id)}
                      className={`min-h-[34px] px-2 rounded-lg inline-flex items-center justify-center gap-1.5 text-[11px] font-medium whitespace-nowrap ${
                        active
                          ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-slate-900 dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {isEinkReader && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  data-testid="eink-tap-zones-toggle"
                  onClick={onToggleEinkTapZones}
                  className="w-full min-h-[38px] px-3 rounded-xl flex items-center justify-between gap-2 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15"
                >
                  <span className="inline-flex items-center gap-2.5 min-w-0">
                    <ArrowLeftRight
                      className="w-4 h-4 shrink-0 text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white"
                      aria-hidden="true"
                    />
                    <span className="truncate">E-Ink Tap-Zone Page Turns</span>
                  </span>
                  <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold border border-current">
                    {einkTapZones ? 'ON' : 'OFF'}
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  data-testid="eink-refresh-btn"
                  onClick={onTriggerEinkRefresh}
                  className="w-full min-h-[44px] px-3 rounded-xl flex items-center gap-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15"
                >
                  <RefreshCw
                    className="w-4 h-4 text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white"
                    aria-hidden="true"
                  />
                  <span>Refresh E-Ink Screen</span>
                </button>
              </>
            )}

            <button
              type="button"
              role="menuitem"
              onClick={onEnterImmersive}
              className="w-full min-h-[44px] px-3 rounded-xl flex items-center gap-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15"
            >
              <Maximize2
                className="w-4 h-4 text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white"
                aria-hidden="true"
              />
              <span>Hide Bars (Immersive)</span>
            </button>

            {onOpenCrossLookup && (
              <button
                type="button"
                role="menuitem"
                data-testid="overflow-cross-lookup-btn"
                onClick={onOpenCrossLookup}
                className="w-full min-h-[44px] px-3 rounded-xl flex items-center gap-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15"
              >
                <Library
                  className="w-4 h-4 shrink-0 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
                  aria-hidden="true"
                />
                <span className="truncate">Cross-Book Lookup</span>
              </button>
            )}

            <button
              type="button"
              role="menuitem"
              onClick={onOpenGlobalSearch}
              className="w-full min-h-[44px] px-3 rounded-xl flex items-center gap-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15"
            >
              <Search
                className="w-4 h-4 shrink-0 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
                aria-hidden="true"
              />
              <span className="truncate">Search Library &amp; Notes</span>
            </button>

            <div className="my-1 border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white" />

            {/* Zoom Controls */}
            <div className="px-3 py-1.5 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                Zoom
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={zoom <= MIN_PDF_ZOOM}
                  aria-label="Zoom out"
                  onClick={onZoomOut}
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-35"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label={`Current zoom ${formatZoomPercent(zoom)}. Tap to reset to 100%`}
                  onClick={onZoomReset}
                  className="min-h-[36px] min-w-[50px] px-1.5 rounded-lg border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black font-mono-num text-[11px] font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
                >
                  {formatZoomPercent(zoom)}
                </button>
                <button
                  type="button"
                  disabled={zoom >= MAX_PDF_ZOOM}
                  aria-label="Zoom in"
                  onClick={onZoomIn}
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-35"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Direct Page Jump */}
            <form
              onSubmit={onSubmitPageJump}
              className="px-3 py-1.5 flex items-center justify-between gap-2"
            >
              <label
                htmlFor="overflow-page-jump"
                className="text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white whitespace-nowrap"
              >
                Page
              </label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={!canGoPrev}
                  aria-label="Previous page"
                  onClick={onPrevPage}
                  className="min-h-[36px] min-w-[32px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-35"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <input
                  id="overflow-page-jump"
                  type="number"
                  min={1}
                  max={totalPages}
                  value={pageJumpInput}
                  onChange={(e) => onChangePageJumpInput(e.target.value)}
                  onBlur={onSubmitPageJump}
                  aria-label="Go to page number"
                  className="w-14 min-h-[36px] px-1.5 rounded-lg border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-center font-mono-num text-xs text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white"
                />
                <span className="text-[11px] font-mono-num text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-300">
                  /{totalPages}
                </span>
                <button
                  type="button"
                  disabled={!canGoNext}
                  aria-label="Next page"
                  onClick={onNextPage}
                  className="min-h-[36px] min-w-[32px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-35"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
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
            {formatSpreadPageLabel(spreadPair, totalPages)}
          </div>
        )}

        {/* Floating Ergonomic Bottom Thumb-Reach Reading Dock (mirrors cleanly for Left-Handed mode) */}
        <div
          aria-hidden={!visible}
          data-testid="pdf-bottom-toolbar"
          data-handedness={readerHandedness}
          className={`absolute bottom-0 inset-x-0 z-30 px-2 sm:px-4 py-1.5 pb-safe bg-white/95 dark:bg-[#11161C]/95 eink:bg-white eink-dark:bg-black backdrop-blur-md border-t border-slate-200 dark:border-[#1E252D] eink:border-t-[1.5px] eink:border-black eink-dark:border-t-[1.5px] eink-dark:border-white transition-transform duration-200 ease-out ${
            visible ? 'translate-y-0' : 'translate-y-full pointer-events-none'
          }`}
        >
          <div
            className={`mx-auto max-w-4xl flex items-center justify-between gap-2 ${
              isLeftHanded ? 'flex-row-reverse' : 'flex-row'
            }`}
          >
            {/* Evenly Spaced Study, Annotation, Compare & Overflow Icon Row */}
            <div
              className={`flex-1 flex items-center justify-between sm:justify-start sm:gap-1 min-w-0 ${
                isLeftHanded ? 'flex-row-reverse' : 'flex-row'
              }`}
            >
              <button
                type="button"
                aria-label="Highlight text"
                aria-pressed={tool === 'highlight'}
                onClick={() => onSelectTool(tool === 'highlight' ? 'read' : 'highlight')}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[40px] sm:min-w-[44px] px-1.5 sm:px-2.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap ${
                  tool === 'highlight'
                    ? 'bg-amber-500/20 text-amber-900 dark:text-amber-300 eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                    : 'text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15'
                }`}
              >
                <Highlighter className="w-4 h-4" aria-hidden="true" />
                <span className="hidden md:inline">Highlight</span>
              </button>

              <button
                type="button"
                aria-label="Underline text"
                aria-pressed={tool === 'underline'}
                onClick={() => onSelectTool(tool === 'underline' ? 'read' : 'underline')}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[40px] sm:min-w-[44px] px-1.5 sm:px-2.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap ${
                  tool === 'underline'
                    ? 'bg-sky-500/20 text-sky-900 dark:text-sky-300 eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                    : 'text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15'
                }`}
              >
                <UnderlineIcon className="w-4 h-4" aria-hidden="true" />
                <span className="hidden md:inline">Underline</span>
              </button>

              <button
                type="button"
                aria-label="Freehand pen tool"
                aria-pressed={tool === 'pen'}
                onClick={() => onSelectTool(tool === 'pen' ? 'read' : 'pen')}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[40px] sm:min-w-[44px] px-1.5 sm:px-2.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap ${
                  tool === 'pen'
                    ? 'bg-violet-500/20 text-violet-900 dark:text-violet-300 eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                    : 'text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15'
                }`}
              >
                <PenTool className="w-4 h-4" aria-hidden="true" />
                <span className="hidden md:inline">Pen</span>
              </button>

              <button
                type="button"
                aria-label="Snip diagram"
                aria-pressed={tool === 'snip'}
                onClick={() => onSelectTool(tool === 'snip' ? 'read' : 'snip')}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[40px] sm:min-w-[44px] px-1.5 sm:px-2.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap ${
                  tool === 'snip'
                    ? 'bg-[#1E4D45]/15 text-[#1E4D45] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                    : 'text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15'
                }`}
              >
                <Crop className="w-4 h-4" aria-hidden="true" />
                <span className="hidden md:inline">Snip</span>
              </button>

              {onOpenCrossLookup && (
                <button
                  type="button"
                  data-testid="dock-cross-lookup-btn"
                  onClick={onOpenCrossLookup}
                  aria-label="Compare across textbooks"
                  title="Cross-Textbook Clinical Lookup"
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[40px] sm:min-w-[44px] px-1.5 sm:px-2.5 rounded-xl text-xs font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15 transition-colors whitespace-nowrap"
                >
                  <Library className="w-4 h-4" aria-hidden="true" />
                  <span className="hidden md:inline">Compare</span>
                </button>
              )}

              <button
                ref={overflowTriggerRef}
                type="button"
                aria-label="More reader tools"
                aria-haspopup="menu"
                aria-expanded={showOverflowMenu}
                onClick={onToggleOverflowMenu}
                className={`inline-flex items-center justify-center min-h-[44px] min-w-[40px] sm:min-w-[44px] rounded-xl transition-colors sm:ms-auto ${
                  showOverflowMenu
                    ? 'bg-slate-200/80 dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-slate-900 dark:text-white eink:text-white eink-dark:text-black'
                    : 'text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15'
                }`}
              >
                <MoreHorizontal className="w-5 h-5" />
              </button>
            </div>

            {/* Thumb-Primary Action: Complete Topic */}
            <button
              type="button"
              onClick={onOpenCompleteSheet}
              className="inline-flex items-center gap-1.5 min-h-[44px] px-3 sm:px-4 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink:hover:bg-neutral-800 eink-dark:bg-white eink-dark:text-black text-white dark:text-[#0B0E11] eink:text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
              <span>Complete</span>
            </button>
          </div>
        </div>
      </>
    );
  }
);

ReaderBottomDock.displayName = 'ReaderBottomDock';
