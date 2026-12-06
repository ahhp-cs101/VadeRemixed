import React from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Minus,
  Pause,
  Play,
  Plus,
  SkipForward,
  X,
} from 'lucide-react';
import type { ReaderPaperMode } from '../../types/vade';
import {
  MAX_PACER_WPM,
  MIN_PACER_WPM,
  type PacerChunkSize,
  type WordPacerConfig,
} from '../../lib/bionicReading';

interface ReaderWordPacerDockProps {
  config: WordPacerConfig;
  paperMode: ReaderPaperMode;
  isPlaying: boolean;
  chromeVisible: boolean;
  activePage: number;
  totalPages: number;
  activePageWordCount: number;
  hasScannedNoWords: boolean;
  onTogglePlay: () => void;
  onStepPrev: () => void;
  onStepNext: () => void;
  onAdjustWpm: (delta: number) => void;
  onCycleChunkSize: () => void;
  onSkipToNextReadablePage: () => void;
  onClose: () => void;
}

/**
 * Compact thumb-zone Word Glow Pacer transport dock.
 * Fits cleanly above the bottom reader bar or safe-area inset while staying well
 * within the 15% mobile sticky surface budget and meeting >= 44px touch targets.
 */
export const ReaderWordPacerDock: React.FC<ReaderWordPacerDockProps> = ({
  config,
  paperMode,
  isPlaying,
  chromeVisible,
  activePage,
  totalPages,
  activePageWordCount,
  hasScannedNoWords,
  onTogglePlay,
  onStepPrev,
  onStepNext,
  onAdjustWpm,
  onCycleChunkSize,
  onSkipToNextReadablePage,
  onClose,
}) => {
  if (!config.enabled) return null;

  const isEinkLight = paperMode === 'eink';
  const isEinkDark = paperMode === 'eink-dark';
  const isNight = paperMode === 'night';

  const surfaceClass = isEinkDark
    ? 'bg-black text-white border-[1.5px] border-white'
    : isEinkLight
    ? 'bg-white text-black border-[1.5px] border-black'
    : isNight
    ? 'bg-[#14191F]/95 text-slate-100 border border-[#2B3540] shadow-xl backdrop-blur-md'
    : 'bg-white/95 text-slate-900 border border-slate-200 shadow-xl backdrop-blur-md';

  const subtleBtnClass = isEinkDark
    ? 'text-white hover:bg-white/15 border border-white/70'
    : isEinkLight
    ? 'text-black hover:bg-black/10 border border-black/70'
    : isNight
    ? 'text-slate-200 hover:bg-[#212A34] border border-[#2B3540]'
    : 'text-slate-700 hover:bg-slate-100 border border-slate-200/90';

  const playBtnClass = isEinkDark
    ? 'bg-white text-black border border-white'
    : isEinkLight
    ? 'bg-black text-white border border-black'
    : isNight
    ? 'bg-[#4DA897] text-[#0B0E11] hover:bg-[#5DBBA9]'
    : 'bg-[#1E4D45] text-white hover:bg-[#173D37]';

  const bottomOffsetClass = chromeVisible
    ? 'bottom-[calc(62px+max(0.45rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
    : 'bottom-[max(0.65rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px))]';

  const chunkLabel: Record<PacerChunkSize, string> = {
    1: '1W',
    2: '2W',
    3: '3W',
  };

  return (
    <div
      role="region"
      aria-label="Word glow reading pacer controls"
      data-testid="reader-word-pacer-dock"
      onClick={(e) => e.stopPropagation()}
      className={`fixed left-1/2 -translate-x-1/2 ${bottomOffsetClass} z-40 max-w-[calc(100vw-16px)] flex flex-col items-center gap-1.5`}
    >
      {hasScannedNoWords && (
        <div
          data-testid="pacer-no-text-banner"
          className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-medium ${surfaceClass}`}
        >
          <span className="whitespace-nowrap">
            No selectable text on page {activePage}
          </span>
          {activePage < totalPages && (
            <button
              type="button"
              onClick={onSkipToNextReadablePage}
              className={`min-h-[34px] px-2.5 rounded-lg inline-flex items-center gap-1 text-[11px] font-semibold whitespace-nowrap ${playBtnClass}`}
            >
              <SkipForward className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Skip to Text</span>
            </button>
          )}
        </div>
      )}

      <div
        className={`inline-flex items-center gap-1 p-1 rounded-2xl ${surfaceClass} ${
          isEinkLight || isEinkDark ? '' : 'vade-popover-in'
        }`}
      >
        <button
          type="button"
          data-testid="pacer-step-prev-btn"
          aria-label="Previous word"
          onClick={onStepPrev}
          disabled={activePage <= 1 && activePageWordCount === 0}
          className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors disabled:opacity-40 whitespace-nowrap shrink-0 ${subtleBtnClass}`}
        >
          <ChevronLeft className="w-4 h-4" aria-hidden="true" />
        </button>

        <button
          type="button"
          data-testid="pacer-play-pause-btn"
          aria-label={isPlaying ? 'Pause word pacer' : 'Play word pacer'}
          aria-pressed={isPlaying}
          onClick={onTogglePlay}
          className={`min-h-[44px] min-w-[46px] px-3 flex items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${playBtnClass}`}
        >
          {isPlaying ? (
            <Pause className="w-4 h-4 shrink-0" aria-hidden="true" />
          ) : (
            <Play className="w-4 h-4 shrink-0" aria-hidden="true" />
          )}
          <span className="hidden sm:inline">{isPlaying ? 'Pause' : 'Read'}</span>
        </button>

        <button
          type="button"
          data-testid="pacer-step-next-btn"
          aria-label="Next word"
          onClick={onStepNext}
          disabled={activePage >= totalPages && activePageWordCount === 0}
          className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors disabled:opacity-40 whitespace-nowrap shrink-0 ${subtleBtnClass}`}
        >
          <ChevronRight className="w-4 h-4" aria-hidden="true" />
        </button>

        <div className="flex items-center gap-0.5 pl-0.5">
          <button
            type="button"
            data-testid="pacer-wpm-down-btn"
            aria-label="Decrease reading speed"
            disabled={config.wpm <= MIN_PACER_WPM}
            onClick={() => onAdjustWpm(-25)}
            className={`min-h-[44px] min-w-[40px] flex items-center justify-center rounded-xl transition-colors disabled:opacity-35 shrink-0 ${subtleBtnClass}`}
          >
            <Minus className="w-3.5 h-3.5" aria-hidden="true" />
          </button>

          <span
            data-testid="pacer-wpm-readout"
            className="px-1.5 text-center font-mono-num text-xs font-semibold whitespace-nowrap shrink-0"
          >
            {config.wpm} <span className="text-[10px] font-normal opacity-75">WPM</span>
          </span>

          <button
            type="button"
            data-testid="pacer-wpm-up-btn"
            aria-label="Increase reading speed"
            disabled={config.wpm >= MAX_PACER_WPM}
            onClick={() => onAdjustWpm(25)}
            className={`min-h-[44px] min-w-[40px] flex items-center justify-center rounded-xl transition-colors disabled:opacity-35 shrink-0 ${subtleBtnClass}`}
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          data-testid="pacer-chunk-cycle-btn"
          aria-label={`Words per step: ${config.chunkSize}. Tap to change`}
          onClick={onCycleChunkSize}
          className={`min-h-[44px] min-w-[44px] px-2 flex items-center justify-center rounded-xl font-mono-num text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${subtleBtnClass}`}
        >
          {chunkLabel[config.chunkSize]}
        </button>

        <button
          type="button"
          data-testid="pacer-close-btn"
          aria-label="Turn off word glow pacer"
          onClick={onClose}
          className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors shrink-0 ${subtleBtnClass}`}
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};
