import React from 'react';
import {
  AlignLeft,
  ArrowLeft,
  Bookmark,
  BookOpen,
  Eraser,
  FileDown,
  Hand,
  List,
  Minus,
  PenTool,
  Redo2,
  Search,
  Undo2,
} from 'lucide-react';
import type { HighlightColor, TopicSection } from '../../types/vade';
import type { ColumnSnapState } from '../../lib/pdfSmartViewport';
import { formatSpreadPageLabel, type SpreadPagePair } from '../../lib/readerSpread';
import { HIGHLIGHT_STYLES, PEN_WIDTH_OPTIONS, type ReaderTool } from './highlightPalette';
import { ReaderSearchBar } from './ReaderSearchBar';

interface ReaderTopBarProps {
  visible: boolean;
  bookTitle: string;
  currentTopic: TopicSection | null;
  spreadPair: SpreadPagePair;
  totalPages: number;
  autoCropMargins: boolean;
  columnSnap: ColumnSnapState;
  canSpread: boolean;
  twoPageSpread: boolean;
  reflowMode: boolean;
  bookmarkCount: number;
  isCurrentPageBookmarked: boolean;
  showDocSearch: boolean;
  showBookmarksDrawer: boolean;
  showToc: boolean;
  unsavedAnnotCount: number;
  // In-doc search bar
  docSearchInputRef: React.RefObject<HTMLInputElement | null>;
  docSearchQuery: string;
  docSearchScanning: boolean;
  docSearchMatchCount: number;
  docSearchIdx: number;
  onChangeDocSearchQuery: (q: string) => void;
  onStepDocSearchMatch: (delta: -1 | 1) => void;
  onCloseDocSearch: () => void;
  // Tool sub-bar
  tool: ReaderTool;
  highlightColor: HighlightColor;
  straightLineHighlight: boolean;
  penSubTool: 'draw' | 'erase';
  penStrokeWidth: number;
  palmRejection: boolean;
  canUndoInk: boolean;
  canRedoInk: boolean;
  // Actions
  onBack: () => void;
  onToggleDocSearch: () => void;
  onToggleBookmarks: () => void;
  onToggleTwoPageSpread: () => void;
  onToggleReflowMode: () => void;
  onToggleToc: () => void;
  onOpenSaveSheet: () => void;
  onSelectColor: (col: HighlightColor) => void;
  onToggleStraightLineHighlight: () => void;
  onSelectPenSubTool: (sub: 'draw' | 'erase') => void;
  onSelectPenStrokeWidth: (widthPdf: number) => void;
  onUndoInk: () => void;
  onRedoInk: () => void;
  onTogglePalmRejection: () => void;
  onFinishTool: () => void;
}

export const ReaderTopBar: React.FC<ReaderTopBarProps> = React.memo(
  ({
    visible,
    bookTitle,
    currentTopic,
    spreadPair,
    totalPages,
    autoCropMargins,
    columnSnap,
    canSpread,
    twoPageSpread,
    reflowMode,
    bookmarkCount,
    isCurrentPageBookmarked,
    showDocSearch,
    showBookmarksDrawer,
    showToc,
    unsavedAnnotCount,
    docSearchInputRef,
    docSearchQuery,
    docSearchScanning,
    docSearchMatchCount,
    docSearchIdx,
    onChangeDocSearchQuery,
    onStepDocSearchMatch,
    onCloseDocSearch,
    tool,
    highlightColor,
    straightLineHighlight,
    penSubTool,
    penStrokeWidth,
    palmRejection,
    canUndoInk,
    canRedoInk,
    onBack,
    onToggleDocSearch,
    onToggleBookmarks,
    onToggleTwoPageSpread,
    onToggleReflowMode,
    onToggleToc,
    onOpenSaveSheet,
    onSelectColor,
    onToggleStraightLineHighlight,
    onSelectPenSubTool,
    onSelectPenStrokeWidth,
    onUndoInk,
    onRedoInk,
    onTogglePalmRejection,
    onFinishTool,
  }) => {
    return (
      <header
        aria-hidden={!visible}
        className={`absolute top-0 inset-x-0 z-30 pt-safe bg-white/95 dark:bg-[#11161C]/95 eink:bg-white eink-dark:bg-black backdrop-blur-md border-b border-slate-200 dark:border-[#1E252D] eink:border-b-[1.5px] eink:border-black eink-dark:border-b-[1.5px] eink-dark:border-white transition-transform duration-200 ease-out ${
          visible ? 'translate-y-0' : '-translate-y-full pointer-events-none'
        }`}
      >
        <div className="h-[52px] sm:h-[56px] px-2 sm:px-4 flex items-center justify-between gap-1 sm:gap-2">
          <div className="flex items-center gap-1 min-w-0 flex-1">
            <button
              type="button"
              onClick={onBack}
              aria-label="Return to reading desk"
              className="min-h-[44px] min-w-[44px] shrink-0 flex items-center justify-center rounded-xl text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div className="min-w-0 flex-1">
              <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white truncate leading-tight">
                {currentTopic ? currentTopic.title : bookTitle}
              </p>
              <p
                data-testid="reader-folio-label"
                className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 font-mono-num truncate leading-tight mt-0.5"
              >
                {formatSpreadPageLabel(spreadPair, totalPages)}
                {autoCropMargins ? ' · Cropped' : ''}
                {columnSnap !== 'full'
                  ? ` · ${columnSnap === 'left' ? 'Left col' : 'Right col'}`
                  : ''}
                {currentTopic ? (
                  <span className="hidden md:inline">
                    {currentTopic.endPage > currentTopic.startPage
                      ? ` · Section pp. ${currentTopic.startPage}–${currentTopic.endPage}`
                      : ` · Section p. ${currentTopic.startPage}`}
                  </span>
                ) : null}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              data-testid="reading-mode-toggle"
              onClick={onToggleReflowMode}
              aria-label={
                reflowMode ? 'Exit Reading Mode (Text Reflow)' : 'Enable Reading Mode (Text Reflow)'
              }
              aria-pressed={reflowMode}
              title={reflowMode ? 'Return to Page Layout' : 'Reading Mode (Text Reflow)'}
              className={`min-h-[44px] min-w-[44px] px-2.5 flex items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap ${
                reflowMode
                  ? 'bg-[#1E4D45] text-white dark:bg-[#4DA897] dark:text-[#0B0E11] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                  : 'text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15'
              }`}
            >
              <AlignLeft className="w-4 h-4 shrink-0" />
              <span className="hidden md:inline">{reflowMode ? 'Page View' : 'Reflow'}</span>
            </button>

            <button
              type="button"
              onClick={onToggleDocSearch}
              aria-label="Search inside this textbook"
              aria-pressed={showDocSearch}
              className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors ${
                showDocSearch
                  ? 'bg-[#1E4D45]/12 text-[#1E4D45] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                  : 'text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15'
              }`}
            >
              <Search className="w-4 h-4" />
            </button>

            <button
              type="button"
              data-testid="reader-bookmarks-btn"
              onClick={onToggleBookmarks}
              aria-label={
                bookmarkCount > 0
                  ? `Pinned protocols and bookmarks (${bookmarkCount})`
                  : 'Pin protocol or bookmark this page'
              }
              aria-pressed={showBookmarksDrawer}
              title="Pinned Protocols & Bookmarks"
              className={`hidden sm:flex relative min-h-[44px] min-w-[44px] items-center justify-center rounded-xl transition-colors ${
                showBookmarksDrawer || isCurrentPageBookmarked
                  ? 'bg-[#1E4D45]/12 text-[#1E4D45] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                  : 'text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15'
              }`}
            >
              <Bookmark
                className={`w-4 h-4 ${isCurrentPageBookmarked ? 'fill-current' : ''}`}
              />
              {bookmarkCount > 0 && (
                <span className="absolute top-1 right-1 min-w-[15px] h-[15px] px-1 rounded-full bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-[9px] font-mono-num font-bold text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black flex items-center justify-center">
                  {bookmarkCount > 9 ? '9+' : bookmarkCount}
                </span>
              )}
            </button>

            {canSpread && !reflowMode && (
              <button
                type="button"
                data-testid="two-page-spread-toggle"
                onClick={onToggleTwoPageSpread}
                aria-label={
                  twoPageSpread ? 'Switch to single page view' : 'Switch to 2-page landscape spread'
                }
                aria-pressed={twoPageSpread}
                title={twoPageSpread ? 'Single-Page View' : '2-Page Spread View'}
                className={`hidden md:flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl transition-colors ${
                  twoPageSpread
                    ? 'bg-[#1E4D45]/12 text-[#1E4D45] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                    : 'text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15'
                }`}
              >
                <BookOpen className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              data-testid="reader-toc-btn"
              onClick={onToggleToc}
              aria-label="Open textbook table of contents"
              aria-pressed={showToc}
              className={`hidden sm:flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl transition-colors ${
                showToc
                  ? 'bg-[#1E4D45]/12 text-[#1E4D45] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                  : 'text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15'
              }`}
            >
              <List className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={onOpenSaveSheet}
              aria-label={
                unsavedAnnotCount > 0
                  ? `Save ${unsavedAnnotCount} highlights into PDF`
                  : 'Save highlights into PDF'
              }
              className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[44px] px-2.5 sm:px-3.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap ${
                unsavedAnnotCount > 0
                  ? 'bg-amber-700/12 text-amber-800 dark:bg-amber-500/18 dark:text-amber-300 eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black border border-amber-600/30 eink:border-black eink-dark:border-white'
                  : 'border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1C232C] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15'
              }`}
            >
              <FileDown className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">
                {unsavedAnnotCount > 0 ? `Save (${unsavedAnnotCount})` : 'Save PDF'}
              </span>
            </button>
          </div>
        </div>

        {/* In-Document Page Search & Jump-to-Match Bar */}
        {showDocSearch && (
          <ReaderSearchBar
            inputRef={docSearchInputRef}
            query={docSearchQuery}
            scanning={docSearchScanning}
            matchCount={docSearchMatchCount}
            activeMatchIdx={docSearchIdx}
            onChangeQuery={onChangeDocSearchQuery}
            onStepMatch={onStepDocSearchMatch}
            onClose={onCloseDocSearch}
          />
        )}

        {/* Tool sub-bar when Highlight, Underline, Free Pen, or Snip is active */}
        {tool !== 'read' && (
          <div
            data-testid="pdf-tool-subbar"
            className="px-3 sm:px-4 py-2 bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border-t border-slate-200 dark:border-[#1E252D] eink:border-black eink-dark:border-white flex flex-wrap items-center justify-between gap-2 text-xs"
          >
            {tool === 'highlight' || tool === 'underline' || tool === 'pen' ? (
              <div className="flex items-center gap-2.5 flex-wrap">
                {/* 6 Clinical Color Swatches */}
                <div className="flex items-center gap-1.5">
                  {(Object.keys(HIGHLIGHT_STYLES) as HighlightColor[]).map((col) => (
                    <button
                      key={col}
                      type="button"
                      data-testid={`subbar-color-${col}`}
                      aria-label={`${
                        tool === 'pen' ? 'Pen' : tool === 'underline' ? 'Underline' : 'Highlight'
                      } color ${HIGHLIGHT_STYLES[col].label}`}
                      aria-pressed={highlightColor === col}
                      onClick={() => onSelectColor(col)}
                      className={`w-6 h-6 rounded-full ${HIGHLIGHT_STYLES[col].swatch} transition-transform ${
                        highlightColor === col
                          ? 'ring-2 ring-offset-2 ring-slate-900 dark:ring-white dark:ring-offset-[#14191F] eink:ring-black eink-dark:ring-white eink-dark:ring-offset-black scale-105'
                          : 'opacity-75 hover:opacity-100'
                      }`}
                    />
                  ))}
                </div>

                {reflowMode && (tool === 'highlight' || tool === 'underline') && (
                  <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white/85 whitespace-nowrap">
                    {tool === 'underline'
                      ? 'Select text to underline'
                      : 'Select text to highlight'}
                  </span>
                )}

                {/* Straight-Line Highlighter Mode toggle (Page View only) */}
                {!reflowMode && tool === 'highlight' && (
                  <button
                    type="button"
                    aria-pressed={straightLineHighlight}
                    data-testid="straight-line-hl-toggle"
                    onClick={onToggleStraightLineHighlight}
                    className={`inline-flex items-center gap-1 min-h-[28px] px-2 rounded-lg border text-[11px] font-medium transition-colors whitespace-nowrap ${
                      straightLineHighlight
                        ? 'border-[#1E4D45] bg-[#1E4D45]/10 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/18 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white'
                        : 'border-slate-200 dark:border-[#2A333E] eink:border-black eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white'
                    }`}
                  >
                    <Minus className="w-3 h-3" aria-hidden="true" />
                    <span>Straight Line</span>
                  </button>
                )}

                {/* Pen Draw/Eraser, Stroke Width, Undo & Redo controls */}
                {tool === 'pen' && (
                  <div className="flex items-center gap-1 pl-1.5 border-l border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white/50 flex-wrap">
                    <button
                      type="button"
                      aria-pressed={penSubTool === 'draw'}
                      aria-label="Pen draw mode"
                      onClick={() => onSelectPenSubTool('draw')}
                      className={`inline-flex items-center gap-1 min-h-[28px] px-2 rounded-lg text-[11px] font-medium transition-colors ${
                        penSubTool === 'draw'
                          ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                          : 'text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F]'
                      }`}
                    >
                      <PenTool className="w-3 h-3" aria-hidden="true" />
                      <span>Draw</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={penSubTool === 'erase'}
                      data-testid="pen-eraser-toggle"
                      aria-label="Single-stroke eraser"
                      onClick={() =>
                        onSelectPenSubTool(penSubTool === 'erase' ? 'draw' : 'erase')
                      }
                      className={`inline-flex items-center gap-1 min-h-[28px] px-2 rounded-lg text-[11px] font-medium transition-colors ${
                        penSubTool === 'erase'
                          ? 'bg-rose-600 text-white eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                          : 'text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F]'
                      }`}
                    >
                      <Eraser className="w-3 h-3" aria-hidden="true" />
                      <span>Eraser</span>
                    </button>

                    {penSubTool === 'draw' &&
                      PEN_WIDTH_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          aria-label={`Pen stroke ${opt.label}`}
                          aria-pressed={penStrokeWidth === opt.widthPdf}
                          onClick={() => onSelectPenStrokeWidth(opt.widthPdf)}
                          className={`min-h-[28px] px-2 rounded-lg text-[11px] font-medium transition-colors ${
                            penStrokeWidth === opt.widthPdf
                              ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                              : 'text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}

                    <button
                      type="button"
                      disabled={!canUndoInk}
                      onClick={onUndoInk}
                      aria-label="Undo last pen stroke"
                      className="min-h-[28px] min-w-[28px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] disabled:opacity-35"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={!canRedoInk}
                      onClick={onRedoInk}
                      aria-label="Redo pen stroke"
                      className="min-h-[28px] min-w-[28px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] disabled:opacity-35"
                    >
                      <Redo2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {/* Stylus Palm Rejection quick toggle (Page View only) */}
                {!reflowMode && (
                  <button
                    type="button"
                    aria-pressed={palmRejection}
                    data-testid="palm-rejection-toggle"
                    onClick={onTogglePalmRejection}
                    className={`inline-flex items-center gap-1 min-h-[28px] px-2 rounded-lg border text-[11px] font-medium transition-colors whitespace-nowrap ${
                      palmRejection
                        ? 'border-[#1E4D45] bg-[#1E4D45]/10 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/18 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white'
                        : 'border-slate-200 dark:border-[#2A333E] eink:border-black eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white'
                    }`}
                  >
                    <Hand className="w-3 h-3" aria-hidden="true" />
                    <span>{palmRejection ? 'Stylus Only' : 'Palm Guard'}</span>
                  </button>
                )}
              </div>
            ) : (
              <span className="font-medium text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white">
                Drag a box over any diagram or table to snip &amp; place occlusion masks.
              </span>
            )}
            <button
              type="button"
              data-testid="tool-subbar-done"
              onClick={onFinishTool}
              className="min-h-[30px] px-3 rounded-lg bg-slate-100 dark:bg-[#1F2731] eink:bg-black eink-dark:bg-white text-slate-700 dark:text-slate-200 eink:text-white eink-dark:text-black font-semibold shrink-0 whitespace-nowrap"
            >
              Done
            </button>
          </div>
        )}
      </header>
    );
  }
);

ReaderTopBar.displayName = 'ReaderTopBar';
