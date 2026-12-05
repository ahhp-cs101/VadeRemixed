import React from 'react';
import {
  AlignLeft,
  ArrowLeftRight,
  ArrowUpDown,
  BookOpen,
  CheckCircle2,
  Columns2,
  Contrast,
  Crop,
  Eye,
  FileText,
  Gauge,
  Hand,
  Highlighter,
  Lock,
  Maximize2,
  Minus,
  Moon,
  MousePointerClick,
  PenTool,
  Plus,
  RefreshCw,
  RotateCw,
  Scan,
  ScanLine,
  Search,
  Sparkles,
  Sun,
  Type,
  Underline as UnderlineIcon,
  Unlock,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  HighlightColor,
  ReaderPaperMode,
  ReaderScrollMode,
} from '../../types/vade';
import type { ColumnSnapState } from '../../lib/pdfSmartViewport';
import type { ReaderOrientationMode } from '../../lib/nativeSafBridge';
import type { ReaderHandedness } from '../../lib/ergonomicsPreferences';
import {
  RULER_DIM_LABELS,
  type ReadingRulerConfig,
  type RulerDimLevel,
  type RulerLineCount,
} from '../../lib/readingRuler';
import {
  BIONIC_STRENGTH_LABELS,
  MAX_PACER_WPM,
  MIN_PACER_WPM,
  PACER_WPM_STEP,
  type BionicReadingConfig,
  type BionicStrength,
  type PacerChunkSize,
  type WordPacerConfig,
} from '../../lib/bionicReading';
import { formatZoomPercent, MAX_PDF_ZOOM, MIN_PDF_ZOOM } from '../../lib/pdfZoom';
import { useScrollLock } from '../../lib/scrollLock';
import { HIGHLIGHT_STYLES, type ReaderTool } from './highlightPalette';

interface ReaderToolsSheetProps {
  open: boolean;
  sheetRef: React.RefObject<HTMLDivElement | null>;
  readerHandedness: ReaderHandedness;
  // Reading & Layout
  scrollMode: ReaderScrollMode;
  reflowMode: boolean;
  zoom: number;
  autoCropMargins: boolean;
  columnSnap: ColumnSnapState;
  canSpread: boolean;
  twoPageSpread: boolean;
  isVisualLandscape: boolean;
  orientationMode: ReaderOrientationMode;
  immersiveMode: boolean;
  readingRuler: ReadingRulerConfig;
  bionicReading: BionicReadingConfig;
  wordPacer: WordPacerConfig;
  // Paper & Display
  paperMode: ReaderPaperMode;
  isEinkReader: boolean;
  einkTapZones: boolean;
  // Study & Capture
  tool: ReaderTool;
  highlightColor: HighlightColor;
  palmRejection: boolean;
  // Callbacks
  onClose: () => void;
  onSelectReadingMode: (mode: 'vertical' | 'horizontal' | 'reflow') => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onZoomIn: () => void;
  onToggleAutoCrop: () => void;
  onCycleColumnSnap: () => void;
  onToggleTwoPageSpread: () => void;
  onToggleOrientation: () => void;
  onToggleImmersive: () => void;
  onToggleReadingRuler: () => void;
  onChangeRulerLines: (lines: RulerLineCount) => void;
  onChangeRulerDimLevel: (level: RulerDimLevel) => void;
  onToggleRulerLock: () => void;
  onRecenterRuler: () => void;
  onToggleBionicReading: () => void;
  onChangeBionicStrength: (strength: BionicStrength) => void;
  onToggleBionicDimSuffix: () => void;
  onToggleWordPacer: () => void;
  onChangePacerWpm: (wpm: number) => void;
  onChangePacerChunkSize: (chunkSize: PacerChunkSize) => void;
  onTogglePacerPunctuationPauses: () => void;
  onSelectPaperMode: (mode: ReaderPaperMode) => void;
  onToggleEinkTapZones: () => void;
  onTriggerEinkRefresh: () => void;
  onSelectTool: (next: ReaderTool) => void;
  onSelectColor: (col: HighlightColor) => void;
  onTogglePalmRejection: () => void;
  onOpenNewCardModal: () => void;
  onOpenCompleteSheet: () => void;
  onOpenGlobalSearch: () => void;
}

/**
 * Grouped Reader Tools Sheet organizing all reading layout, display paper, and study capture
 * tools into 3 scannable sections. Renders as a responsive bottom sheet on phones and an
 * anchored floating panel on desktop/tablets.
 */
export const ReaderToolsSheet: React.FC<ReaderToolsSheetProps> = ({
  open,
  sheetRef,
  readerHandedness,
  scrollMode,
  reflowMode,
  zoom,
  autoCropMargins,
  columnSnap,
  canSpread,
  twoPageSpread,
  isVisualLandscape,
  orientationMode,
  immersiveMode,
  readingRuler,
  bionicReading,
  wordPacer,
  paperMode,
  isEinkReader,
  einkTapZones,
  tool,
  highlightColor,
  palmRejection,
  onClose,
  onSelectReadingMode,
  onZoomOut,
  onZoomReset,
  onZoomIn,
  onToggleAutoCrop,
  onCycleColumnSnap,
  onToggleTwoPageSpread,
  onToggleOrientation,
  onToggleImmersive,
  onToggleReadingRuler,
  onChangeRulerLines,
  onChangeRulerDimLevel,
  onToggleRulerLock,
  onRecenterRuler,
  onToggleBionicReading,
  onChangeBionicStrength,
  onToggleBionicDimSuffix,
  onToggleWordPacer,
  onChangePacerWpm,
  onChangePacerChunkSize,
  onTogglePacerPunctuationPauses,
  onSelectPaperMode,
  onToggleEinkTapZones,
  onTriggerEinkRefresh,
  onSelectTool,
  onSelectColor,
  onTogglePalmRejection,
  onOpenNewCardModal,
  onOpenCompleteSheet,
  onOpenGlobalSearch,
}) => {
  useScrollLock(open);

  if (!open) return null;

  const activeReadingMode: 'vertical' | 'horizontal' | 'reflow' = reflowMode
    ? 'reflow'
    : scrollMode;
  const isLeftHanded = readerHandedness === 'left';

  return (
    <>
      {/* Subtle Mobile Backdrop */}
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 z-40 bg-black/35 sm:bg-transparent backdrop-blur-[1px] sm:backdrop-blur-none overscroll-none vade-backdrop-in sm:animate-none"
      />

      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="false"
        aria-label="Reader tools"
        data-testid="reader-tools-sheet"
        data-vade-scroll-container="true"
        className={`fixed z-50 inset-x-0 bottom-0 sm:inset-x-auto ${
          isLeftHanded ? 'sm:left-4' : 'sm:right-4'
        } sm:bottom-[calc(66px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] w-full sm:w-[372px] max-h-[82vh] overflow-y-auto overscroll-contain rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border-t sm:border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white shadow-2xl pb-safe vade-sheet-up sm:vade-popover-in`}
      >
        {/* Mobile Sheet Grab Handle & Header */}
        <div className="sticky top-0 z-10 bg-white/95 dark:bg-[#14191F]/95 eink:bg-white eink-dark:bg-black backdrop-blur-md px-4 pt-2.5 pb-2 border-b border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white/40">
          <div className="sm:hidden mx-auto mb-2 w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600 eink:bg-black eink-dark:bg-white" />
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white">
              Reader Tools
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close reader tools"
              className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1E2630]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-3.5 space-y-4">
          {/* SECTION 1: READING & LAYOUT */}
          <section aria-label="Reading and layout" className="space-y-2.5">
            <h3 className="px-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-300">
              Reading &amp; Layout
            </h3>

            {/* 3-Way Mode Segmented Control */}
            <div
              role="radiogroup"
              aria-label="Reading layout mode"
              data-testid="reader-layout-mode-switcher"
              className="grid grid-cols-3 gap-1 p-1 rounded-2xl bg-slate-100 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border border-slate-200/80 dark:border-[#26303B] eink:border-black eink-dark:border-white"
            >
              {(
                [
                  { id: 'vertical', label: 'Scroll', Icon: ArrowUpDown },
                  { id: 'horizontal', label: 'Page Flip', Icon: ArrowLeftRight },
                  { id: 'reflow', label: 'Reflow', Icon: AlignLeft },
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = activeReadingMode === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-testid={`layout-mode-${id}`}
                    onClick={() => onSelectReadingMode(id)}
                    className={`min-h-[40px] px-2 rounded-xl inline-flex items-center justify-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-slate-900 dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>

            {/* Zoom Control Row (Page modes only) */}
            {!reflowMode && (
              <div className="flex items-center justify-between gap-2 px-1">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                  Page Zoom
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={zoom <= MIN_PDF_ZOOM}
                    aria-label="Zoom out"
                    onClick={onZoomOut}
                    className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] disabled:opacity-35"
                  >
                    <ZoomOut className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Current zoom ${formatZoomPercent(zoom)}. Tap to reset to 100%`}
                    onClick={onZoomReset}
                    className="min-h-[38px] min-w-[56px] px-2 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white font-mono-num text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F]"
                  >
                    {formatZoomPercent(zoom)}
                  </button>
                  <button
                    type="button"
                    disabled={zoom >= MAX_PDF_ZOOM}
                    aria-label="Zoom in"
                    onClick={onZoomIn}
                    className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] disabled:opacity-35"
                  >
                    <ZoomIn className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            {/* Compact Layout Toggles Grid */}
            <div className="grid grid-cols-2 gap-1.5">
              {!reflowMode && (
                <>
                  <button
                    type="button"
                    aria-pressed={autoCropMargins}
                    data-testid="auto-crop-toggle"
                    onClick={onToggleAutoCrop}
                    className={`min-h-[44px] px-3 rounded-xl border flex items-center justify-between gap-2 text-xs font-medium transition-colors ${
                      autoCropMargins
                        ? 'border-[#1E4D45] bg-[#1E4D45]/10 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/15 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white'
                        : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 truncate">
                      <Scan className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">Auto-Crop</span>
                    </span>
                    <span className="text-[10px] font-semibold opacity-80">
                      {autoCropMargins ? 'On' : 'Off'}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="column-snap-toggle"
                    onClick={onCycleColumnSnap}
                    className={`min-h-[44px] px-3 rounded-xl border flex items-center justify-between gap-2 text-xs font-medium transition-colors ${
                      columnSnap !== 'full'
                        ? 'border-[#1E4D45] bg-[#1E4D45]/10 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/15 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white'
                        : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 truncate">
                      <Columns2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">2-Col Snap</span>
                    </span>
                    <span className="text-[10px] font-semibold capitalize opacity-80">
                      {columnSnap}
                    </span>
                  </button>
                </>
              )}

              {canSpread && !reflowMode && (
                <button
                  type="button"
                  aria-pressed={twoPageSpread}
                  data-testid="two-page-spread-toggle"
                  onClick={onToggleTwoPageSpread}
                  className={`min-h-[44px] px-3 rounded-xl border flex items-center justify-between gap-2 text-xs font-medium transition-colors ${
                    twoPageSpread
                      ? 'border-[#1E4D45] bg-[#1E4D45]/10 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/15 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white'
                      : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B]'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 truncate">
                    <BookOpen className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">2-Page Spread</span>
                  </span>
                  <span className="text-[10px] font-semibold opacity-80">
                    {twoPageSpread ? 'On' : 'Off'}
                  </span>
                </button>
              )}

              <button
                type="button"
                data-testid="tools-rotate-btn"
                onClick={onToggleOrientation}
                className="min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white flex items-center justify-between gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B] transition-colors"
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <RotateCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    {isVisualLandscape ? 'Portrait' : 'Landscape'}
                  </span>
                </span>
                {orientationMode !== 'auto' && (
                  <span className="text-[10px] font-semibold capitalize opacity-75">
                    {orientationMode}
                  </span>
                )}
              </button>

              <button
                type="button"
                aria-pressed={readingRuler.enabled}
                data-testid="tools-focus-ruler-toggle"
                onClick={onToggleReadingRuler}
                className={`min-h-[44px] px-3 rounded-xl border flex items-center justify-between gap-2 text-xs font-medium transition-colors ${
                  readingRuler.enabled
                    ? 'border-[#1E4D45] bg-[#1E4D45]/10 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/15 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white'
                    : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B]'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <ScanLine className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">Focus Ruler</span>
                </span>
                <span className="text-[10px] font-semibold opacity-80">
                  {readingRuler.enabled ? `${readingRuler.lines}L` : 'Off'}
                </span>
              </button>

              <button
                type="button"
                aria-pressed={immersiveMode}
                data-testid="tools-immersive-toggle"
                onClick={onToggleImmersive}
                className={`min-h-[44px] px-3 rounded-xl border flex items-center justify-between gap-2 text-xs font-medium transition-colors ${
                  immersiveMode
                    ? 'border-[#1E4D45] bg-[#1E4D45]/10 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/15 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white'
                    : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B]'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <Maximize2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">Immersive</span>
                </span>
                <span className="text-[10px] font-semibold opacity-80">
                  {immersiveMode ? 'On' : 'Off'}
                </span>
              </button>

              <button
                type="button"
                aria-pressed={bionicReading.enabled}
                data-testid="tools-bionic-reading-toggle"
                onClick={onToggleBionicReading}
                className={`min-h-[44px] px-3 rounded-xl border flex items-center justify-between gap-2 text-xs font-medium transition-colors ${
                  bionicReading.enabled
                    ? 'border-[#1E4D45] bg-[#1E4D45]/10 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/15 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white'
                    : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B]'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <Type className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">Bionic Text</span>
                </span>
                <span className="text-[10px] font-semibold opacity-80">
                  {bionicReading.enabled ? BIONIC_STRENGTH_LABELS[bionicReading.strength] : 'Off'}
                </span>
              </button>

              <button
                type="button"
                aria-pressed={wordPacer.enabled}
                data-testid="tools-word-pacer-toggle"
                onClick={onToggleWordPacer}
                className={`min-h-[44px] px-3 rounded-xl border flex items-center justify-between gap-2 text-xs font-medium transition-colors ${
                  wordPacer.enabled
                    ? 'border-[#1E4D45] bg-[#1E4D45]/10 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/15 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white'
                    : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B]'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">Word Glow</span>
                </span>
                <span className="text-[10px] font-mono-num font-semibold opacity-80">
                  {wordPacer.enabled ? `${wordPacer.wpm}` : 'Off'}
                </span>
              </button>
            </div>

            {/* Inline Focus Ruler Configuration Strip (shown when active) */}
            {readingRuler.enabled && (
              <div
                data-testid="tools-focus-ruler-panel"
                className="rounded-xl border border-slate-200/90 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/80 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black p-2.5 space-y-2"
              >
                {/* Line Height Selector (1-3 Lines) */}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                    Window Height
                  </span>
                  <div
                    role="radiogroup"
                    aria-label="Focus ruler height in lines"
                    className="inline-flex items-center gap-1"
                  >
                    {([1, 2, 3] as RulerLineCount[]).map((n) => {
                      const active = readingRuler.lines === n;
                      return (
                        <button
                          key={n}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          data-testid={`tools-ruler-lines-${n}`}
                          onClick={() => onChangeRulerLines(n)}
                          className={`min-h-[34px] min-w-[44px] px-2 rounded-xl border text-[11px] font-mono-num font-medium transition-colors ${
                            active
                              ? 'border-[#1E4D45] bg-[#1E4D45]/12 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white font-semibold'
                              : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white'
                          }`}
                        >
                          {n}L
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Dimming Strength Selector */}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                    Mask Dim
                  </span>
                  <div
                    role="radiogroup"
                    aria-label="Focus ruler dimming strength"
                    className="inline-flex items-center gap-1"
                  >
                    {(['soft', 'medium', 'deep'] as RulerDimLevel[]).map((level) => {
                      const active = readingRuler.dimLevel === level;
                      return (
                        <button
                          key={level}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          data-testid={`tools-ruler-dim-${level}`}
                          onClick={() => onChangeRulerDimLevel(level)}
                          className={`min-h-[34px] px-2.5 rounded-xl border text-[11px] font-medium transition-colors ${
                            active
                              ? 'border-[#1E4D45] bg-[#1E4D45]/12 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white font-semibold'
                              : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white'
                          }`}
                        >
                          {RULER_DIM_LABELS[level]}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Lock Position + Recenter */}
                <div className="flex items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    aria-pressed={readingRuler.locked}
                    data-testid="tools-ruler-lock-toggle"
                    onClick={onToggleRulerLock}
                    className={`flex-1 min-h-[36px] px-2.5 rounded-xl border inline-flex items-center justify-center gap-1.5 text-[11px] font-medium transition-colors ${
                      readingRuler.locked
                        ? 'border-[#1E4D45] bg-[#1E4D45]/12 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white font-semibold'
                        : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white'
                    }`}
                  >
                    {readingRuler.locked ? (
                      <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <Unlock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span>{readingRuler.locked ? 'Position Locked' : 'Lock Position'}</span>
                  </button>

                  <button
                    type="button"
                    data-testid="tools-ruler-recenter-btn"
                    onClick={onRecenterRuler}
                    className="min-h-[36px] px-3 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-[11px] font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1B222B]"
                  >
                    Center
                  </button>
                </div>
              </div>
            )}

            {/* Inline Bionic Reading Configuration Strip (Reflow Mode typography) */}
            {bionicReading.enabled && (
              <div
                data-testid="tools-bionic-panel"
                className="rounded-xl border border-slate-200/90 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/80 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black p-2.5 space-y-2"
              >
                {!reflowMode && (
                  <div className="flex items-center justify-between gap-2 pb-1 border-b border-slate-200/70 dark:border-[#222B36] eink:border-black/25 eink-dark:border-white/25">
                    <span className="text-[11px] text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                      Bionic text shapes live Reflow prose
                    </span>
                    <button
                      type="button"
                      data-testid="tools-bionic-open-reflow"
                      onClick={() => onSelectReadingMode('reflow')}
                      className="min-h-[34px] px-2.5 rounded-lg bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-[11px] font-semibold whitespace-nowrap shrink-0"
                    >
                      Open Reflow
                    </button>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                    Fixation Strength
                  </span>
                  <div
                    role="radiogroup"
                    aria-label="Bionic fixation strength"
                    className="inline-flex items-center gap-1"
                  >
                    {(['subtle', 'balanced', 'strong'] as BionicStrength[]).map((strength) => {
                      const active = bionicReading.strength === strength;
                      return (
                        <button
                          key={strength}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          data-testid={`tools-bionic-strength-${strength}`}
                          onClick={() => onChangeBionicStrength(strength)}
                          className={`min-h-[34px] px-2.5 rounded-xl border text-[11px] font-medium transition-colors whitespace-nowrap ${
                            active
                              ? 'border-[#1E4D45] bg-[#1E4D45]/12 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white font-semibold'
                              : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white'
                          }`}
                        >
                          {BIONIC_STRENGTH_LABELS[strength]}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                    Soften Word Endings
                  </span>
                  <button
                    type="button"
                    aria-pressed={bionicReading.dimSuffix}
                    data-testid="tools-bionic-dim-toggle"
                    onClick={onToggleBionicDimSuffix}
                    className={`min-h-[34px] px-3 rounded-xl border inline-flex items-center gap-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                      bionicReading.dimSuffix
                        ? 'border-[#1E4D45] bg-[#1E4D45]/12 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white font-semibold'
                        : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white'
                    }`}
                  >
                    <Eye className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{bionicReading.dimSuffix ? 'Softened' : 'Full Ink'}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Inline Word Glow Pacer Configuration Strip */}
            {wordPacer.enabled && (
              <div
                data-testid="tools-word-pacer-panel"
                className="rounded-xl border border-slate-200/90 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/80 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black p-2.5 space-y-2.5"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                      <Gauge className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Pacing Speed</span>
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label="Decrease WPM by 25"
                        disabled={wordPacer.wpm <= MIN_PACER_WPM}
                        onClick={() => onChangePacerWpm(wordPacer.wpm - PACER_WPM_STEP)}
                        className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white disabled:opacity-35"
                      >
                        <Minus className="w-3 h-3" aria-hidden="true" />
                      </button>
                      <span
                        data-testid="tools-pacer-wpm-value"
                        className="min-w-[66px] text-center font-mono-num text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white"
                      >
                        {wordPacer.wpm} WPM
                      </span>
                      <button
                        type="button"
                        aria-label="Increase WPM by 25"
                        disabled={wordPacer.wpm >= MAX_PACER_WPM}
                        onClick={() => onChangePacerWpm(wordPacer.wpm + PACER_WPM_STEP)}
                        className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white disabled:opacity-35"
                      >
                        <Plus className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  <input
                    type="range"
                    aria-label="Word pacer speed in words per minute"
                    data-testid="tools-pacer-wpm-slider"
                    min={MIN_PACER_WPM}
                    max={MAX_PACER_WPM}
                    step={10}
                    value={wordPacer.wpm}
                    onChange={(e) => onChangePacerWpm(Number(e.target.value))}
                    className="w-full accent-[#1E4D45] dark:accent-[#4DA897] eink:accent-black eink-dark:accent-white cursor-pointer"
                  />
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                    Words Per Step
                  </span>
                  <div
                    role="radiogroup"
                    aria-label="Words highlighted per pacer step"
                    className="inline-flex items-center gap-1"
                  >
                    {([1, 2, 3] as PacerChunkSize[]).map((size) => {
                      const active = wordPacer.chunkSize === size;
                      return (
                        <button
                          key={size}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          data-testid={`tools-pacer-chunk-${size}`}
                          onClick={() => onChangePacerChunkSize(size)}
                          className={`min-h-[34px] min-w-[46px] px-2 rounded-xl border text-[11px] font-mono-num font-medium transition-colors whitespace-nowrap ${
                            active
                              ? 'border-[#1E4D45] bg-[#1E4D45]/12 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white font-semibold'
                              : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white'
                          }`}
                        >
                          {size} {size === 1 ? 'word' : 'words'}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                    Natural Punctuation Pause
                  </span>
                  <button
                    type="button"
                    aria-pressed={wordPacer.punctuationPauses}
                    data-testid="tools-pacer-pause-toggle"
                    onClick={onTogglePacerPunctuationPauses}
                    className={`min-h-[34px] px-3 rounded-xl border text-[11px] font-medium transition-colors whitespace-nowrap ${
                      wordPacer.punctuationPauses
                        ? 'border-[#1E4D45] bg-[#1E4D45]/12 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white font-semibold'
                        : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white'
                    }`}
                  >
                    {wordPacer.punctuationPauses ? 'On' : 'Off'}
                  </button>
                </div>
              </div>
            )}
          </section>

          <div className="border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white/40" />

          {/* SECTION 2: PAPER & DISPLAY */}
          <section aria-label="Paper and display" className="space-y-2.5">
            <h3 className="px-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-300">
              Paper &amp; Display
            </h3>

            <div
              role="radiogroup"
              aria-label="Reader paper display mode"
              data-testid="reader-paper-mode-switcher"
              className="grid grid-cols-2 gap-1.5"
            >
              {(
                [
                  {
                    id: 'paper',
                    label: 'Daylight',
                    Icon: Sun,
                    swatch: 'bg-[#FAF9F6] border-slate-300',
                  },
                  {
                    id: 'night',
                    label: 'Night Call',
                    Icon: Moon,
                    swatch: 'bg-[#181C21] border-slate-600',
                  },
                  {
                    id: 'eink',
                    label: 'E-Ink',
                    Icon: FileText,
                    swatch: 'bg-white border-black',
                  },
                  {
                    id: 'eink-dark',
                    label: 'E-Ink Dark',
                    Icon: Contrast,
                    swatch: 'bg-black border-white',
                  },
                ] as const
              ).map(({ id, label, Icon, swatch }) => {
                const active = paperMode === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-testid={`paper-mode-${id}`}
                    onClick={() => onSelectPaperMode(id)}
                    className={`min-h-[44px] px-3 rounded-xl border flex items-center justify-between gap-2 text-xs font-medium transition-colors ${
                      active
                        ? 'border-[#1E4D45] bg-[#1E4D45]/10 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/15 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white font-semibold'
                        : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 truncate">
                      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{label}</span>
                    </span>
                    <span
                      aria-hidden="true"
                      className={`w-3.5 h-3.5 rounded-full border shrink-0 ${swatch}`}
                    />
                  </button>
                );
              })}
            </div>

            {isEinkReader && (
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  data-testid="eink-tap-zones-toggle"
                  onClick={onToggleEinkTapZones}
                  className="min-h-[44px] px-3 rounded-xl border border-black eink-dark:border-white flex items-center justify-between gap-1.5 text-xs font-medium text-black eink-dark:text-white"
                >
                  <span className="truncate">Tap Zones</span>
                  <span className="text-[10px] font-bold">
                    {einkTapZones ? 'ON' : 'OFF'}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid="eink-refresh-btn"
                  onClick={onTriggerEinkRefresh}
                  className="min-h-[44px] px-3 rounded-xl border border-black eink-dark:border-white flex items-center justify-center gap-1.5 text-xs font-medium text-black eink-dark:text-white"
                >
                  <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">Full Refresh</span>
                </button>
              </div>
            )}
          </section>

          <div className="border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white/40" />

          {/* SECTION 3: STUDY & CAPTURE */}
          <section aria-label="Study and capture" className="space-y-2.5">
            <h3 className="px-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-300">
              Study &amp; Capture
            </h3>

            {/* 5-Way Annotation Mode Selector */}
            <div className="grid grid-cols-5 gap-1">
              {(
                [
                  { id: 'read', label: 'Read', Icon: MousePointerClick },
                  { id: 'highlight', label: 'Highlight', Icon: Highlighter },
                  { id: 'underline', label: 'Underline', Icon: UnderlineIcon },
                  { id: 'pen', label: 'Pen', Icon: PenTool },
                  { id: 'snip', label: 'Snip', Icon: Crop },
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = tool === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    data-testid={`tools-mode-${id}`}
                    onClick={() => onSelectTool(id)}
                    className={`min-h-[48px] px-1 py-1.5 rounded-xl border flex flex-col items-center justify-center gap-1 text-[10px] font-medium transition-colors ${
                      active
                        ? 'border-[#1E4D45] bg-[#1E4D45]/12 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/20 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white font-semibold'
                        : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span className="truncate max-w-full">{label}</span>
                  </button>
                );
              })}
            </div>

            {/* Color Swatches + Palm Rejection */}
            <div className="flex items-center justify-between gap-2 px-1">
              <div className="flex items-center gap-1.5">
                {(Object.keys(HIGHLIGHT_STYLES) as HighlightColor[]).map((col) => (
                  <button
                    key={col}
                    type="button"
                    aria-label={`Default highlight color ${HIGHLIGHT_STYLES[col].label}`}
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
              <button
                type="button"
                aria-pressed={palmRejection}
                onClick={onTogglePalmRejection}
                className={`inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-xl border text-[11px] font-medium transition-colors whitespace-nowrap ${
                  palmRejection
                    ? 'border-[#1E4D45] bg-[#1E4D45]/10 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/15 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white'
                    : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white'
                }`}
              >
                <Hand className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{palmRejection ? 'Stylus Only' : 'Palm Guard'}</span>
              </button>
            </div>

            {/* Quick Study Actions */}
            <div className="space-y-1">
              <button
                type="button"
                onClick={onOpenNewCardModal}
                className="w-full min-h-[44px] px-3 rounded-xl flex items-center gap-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15 transition-colors"
              >
                <Plus
                  className="w-4 h-4 shrink-0 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
                  aria-hidden="true"
                />
                <span>New Clinical Pearl Flashcard</span>
              </button>

              <button
                type="button"
                onClick={onOpenCompleteSheet}
                className="w-full min-h-[44px] px-3 rounded-xl flex items-center gap-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15 transition-colors"
              >
                <CheckCircle2
                  className="w-4 h-4 shrink-0 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
                  aria-hidden="true"
                />
                <span>Mark Section Complete</span>
              </button>

              <button
                type="button"
                onClick={onOpenGlobalSearch}
                className="w-full min-h-[44px] px-3 rounded-xl flex items-center gap-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-white/15 transition-colors"
              >
                <Search
                  className="w-4 h-4 shrink-0 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
                  aria-hidden="true"
                />
                <span>Search Entire Library &amp; Notes</span>
              </button>
            </div>
          </section>
        </div>
      </div>
    </>
  );
};
