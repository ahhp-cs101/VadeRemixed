import React from 'react';
import {
  AudioLines,
  ChevronLeft,
  ChevronRight,
  Eye,
  Loader2,
  Minus,
  Pause,
  Play,
  Plus,
  SkipForward,
  Volume2,
  X,
} from 'lucide-react';
import type { ReaderPaperMode } from '../../types/vade';
import {
  MAX_PACER_WPM,
  MIN_PACER_WPM,
  type PacerChunkSize,
  type WordPacerConfig,
} from '../../lib/bionicReading';
import type {
  SpeechPreferences,
  WordGlowDockMode,
} from '../../lib/speechPreferences';
import type { SpeechEngineSource, SpeechPlaybackStatus } from '../../lib/hybridSpeechEngine';

interface ReaderWordPacerDockProps {
  config: WordPacerConfig;
  paperMode: ReaderPaperMode;
  isPlaying: boolean;
  chromeVisible: boolean;
  activePage: number;
  totalPages: number;
  activePageWordCount: number;
  hasScannedNoWords: boolean;
  // Smart Medical Speech state & controls
  dockMode: WordGlowDockMode;
  speechPrefs: SpeechPreferences;
  speechStatus: SpeechPlaybackStatus;
  speechActiveSource: SpeechEngineSource | null;
  onChangeDockMode: (mode: WordGlowDockMode) => void;
  onToggleSpeechPlay: () => void;
  onSpeechStepPrev: () => void;
  onSpeechStepNext: () => void;
  onStepSpeechRate: () => void;
  onOpenRuleComposer?: () => void;
  onTogglePlay: () => void;
  onStepPrev: () => void;
  onStepNext: () => void;
  onAdjustWpm: (delta: number) => void;
  onCycleChunkSize: () => void;
  onSkipToNextReadablePage: () => void;
  onClose: () => void;
}

/**
 * Unified thumb-zone Follow & Listen Dock supporting both silent Visual Pacer and
 * Smart Medical Read Aloud in a single compact floating bar across all 4 themes.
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
  dockMode,
  speechPrefs,
  speechStatus,
  speechActiveSource,
  onChangeDockMode,
  onToggleSpeechPlay,
  onSpeechStepPrev,
  onSpeechStepNext,
  onStepSpeechRate,
  onOpenRuleComposer,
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
  const isSpeechMode = dockMode === 'speech';
  const speechActive = speechStatus === 'playing' || speechStatus === 'loading';

  const surfaceClass = isEinkDark
    ? 'bg-black text-white border-[1.5px] border-white'
    : isEinkLight
    ? 'bg-white text-black border-[1.5px] border-black'
    : isNight
    ? 'bg-[#14191F]/95 text-slate-100 border border-[#2B3540] shadow-xl backdrop-blur-md'
    : 'bg-white/95 text-slate-900 border border-slate-200/90 shadow-xl backdrop-blur-md';

  const ghostBtnClass = isEinkDark
    ? 'text-white hover:bg-white/15 active:bg-white/25'
    : isEinkLight
    ? 'text-black hover:bg-black/10 active:bg-black/15'
    : isNight
    ? 'text-slate-200 hover:bg-[#212A34] active:bg-[#28333F]'
    : 'text-slate-700 hover:bg-slate-100 active:bg-slate-200/80';

  const subtlePillClass = isEinkDark
    ? 'text-white border border-white/75 bg-black hover:bg-white/15'
    : isEinkLight
    ? 'text-black border border-black/75 bg-white hover:bg-black/10'
    : isNight
    ? 'text-slate-200 border border-[#2B3540] bg-[#1B222B]/80 hover:bg-[#232C37]'
    : 'text-slate-700 border border-slate-200/90 bg-slate-50/90 hover:bg-slate-100';

  const segmentTrackClass = isEinkDark
    ? 'border border-white/75 bg-black text-white'
    : isEinkLight
    ? 'border border-black/75 bg-white text-black'
    : isNight
    ? 'border border-[#2B3540] bg-[#1B222B]/85 text-slate-100'
    : 'border border-slate-200/90 bg-slate-50/95 text-slate-800';

  const dividerClass = isEinkDark
    ? 'bg-white/35'
    : isEinkLight
    ? 'bg-black/25'
    : isNight
    ? 'bg-[#2B3540]'
    : 'bg-slate-200';

  const playBtnClass = isEinkDark
    ? 'bg-white text-black border border-white'
    : isEinkLight
    ? 'bg-black text-white border border-black'
    : isNight
    ? 'bg-[#4DA897] text-[#0B0E11] hover:bg-[#5DBBA9]'
    : 'bg-[#1E4D45] text-white hover:bg-[#173D37]';

  const modeActiveClass = isEinkDark
    ? 'bg-white text-black'
    : isEinkLight
    ? 'bg-black text-white'
    : isNight
    ? 'bg-[#26323F] text-white'
    : 'bg-white text-[#14191F] shadow-xs';

  const bottomOffsetClass = chromeVisible
    ? 'bottom-[calc(64px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
    : 'bottom-[max(0.75rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px))]';

  const chunkLabel: Record<PacerChunkSize, string> = {
    1: '1W',
    2: '2W',
    3: '3W',
  };

  return (
    <div
      role="region"
      aria-label={
        isSpeechMode
          ? 'Follow & Listen read aloud controls'
          : 'Follow & Listen reading pacer controls'
      }
      data-testid="reader-word-pacer-dock"
      onClick={(e) => e.stopPropagation()}
      className={`pointer-events-none fixed inset-x-2 sm:inset-x-4 ${bottomOffsetClass} z-40 flex flex-col items-center gap-2`}
    >
      {hasScannedNoWords && (
        <div
          data-testid="pacer-no-text-banner"
          className={`pointer-events-auto max-w-full inline-flex flex-wrap items-center justify-center gap-2 px-3 py-1.5 rounded-xl text-xs font-medium ${surfaceClass}`}
        >
          <span className="truncate">
            No selectable text on page {activePage}
          </span>
          {activePage < totalPages && (
            <button
              type="button"
              onClick={onSkipToNextReadablePage}
              className={`min-h-[40px] sm:min-h-[36px] px-3 rounded-lg inline-flex items-center gap-1 text-[11px] font-semibold whitespace-nowrap shrink-0 ${playBtnClass}`}
            >
              <SkipForward className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Skip to Text</span>
            </button>
          )}
        </div>
      )}

      <div
        className={`pointer-events-auto w-fit max-w-full overflow-x-auto vade-no-scrollbar flex items-center gap-1 sm:gap-2 px-1.5 py-1.5 sm:px-2.5 sm:py-2 rounded-2xl ${surfaceClass} ${
          isEinkLight || isEinkDark ? '' : 'vade-popover-in'
        }`}
      >
        {/* Mode Selector: Visual Pace vs Read Aloud */}
        <div
          role="tablist"
          aria-label="Follow & Listen mode"
          className={`h-11 p-0.5 rounded-xl flex items-center gap-0.5 shrink-0 ${segmentTrackClass}`}
        >
          <button
            type="button"
            role="tab"
            aria-selected={!isSpeechMode}
            data-testid="pacer-mode-visual-btn"
            aria-label="Visual pace mode"
            onClick={() => onChangeDockMode('pacer')}
            className={`h-full min-w-[38px] px-2 flex items-center justify-center gap-1 rounded-[10px] text-[11px] font-semibold transition-colors whitespace-nowrap ${
              !isSpeechMode ? modeActiveClass : 'opacity-70 hover:opacity-100'
            }`}
          >
            <Eye className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden md:inline">Pace</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isSpeechMode}
            data-testid="pacer-mode-speech-btn"
            aria-label="Smart medical read aloud mode"
            onClick={() => onChangeDockMode('speech')}
            className={`h-full min-w-[38px] px-2 flex items-center justify-center gap-1 rounded-[10px] text-[11px] font-semibold transition-colors whitespace-nowrap ${
              isSpeechMode ? modeActiveClass : 'opacity-70 hover:opacity-100'
            }`}
          >
            <Volume2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden md:inline">Voice</span>
          </button>
        </div>

        <div aria-hidden="true" className={`w-px h-6 shrink-0 ${dividerClass}`} />

        {isSpeechMode ? (
          <>
            {/* Speech Transport: Prev Sentence / Play-Pause / Next Sentence */}
            <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
              <button
                type="button"
                data-testid="speech-prev-sentence-btn"
                aria-label="Previous sentence"
                onClick={onSpeechStepPrev}
                disabled={activePage <= 1 && activePageWordCount === 0}
                className={`h-11 min-w-[36px] sm:min-w-[42px] flex items-center justify-center rounded-xl transition-colors disabled:opacity-35 whitespace-nowrap shrink-0 ${ghostBtnClass}`}
              >
                <ChevronLeft className="w-4 h-4" aria-hidden="true" />
              </button>

              <button
                type="button"
                data-testid="speech-play-pause-btn"
                aria-label={speechActive ? 'Pause read aloud' : 'Start read aloud'}
                aria-pressed={speechActive}
                onClick={onToggleSpeechPlay}
                className={`h-11 min-w-[44px] sm:min-w-[48px] px-2.5 sm:px-3.5 flex items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${playBtnClass}`}
              >
                {speechStatus === 'loading' ? (
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
                ) : speechStatus === 'playing' ? (
                  <Pause className="w-4 h-4 shrink-0" aria-hidden="true" />
                ) : (
                  <Play className="w-4 h-4 shrink-0" aria-hidden="true" />
                )}
                <span className="hidden sm:inline">
                  {speechStatus === 'loading'
                    ? 'Loading'
                    : speechStatus === 'playing'
                    ? 'Pause'
                    : 'Listen'}
                </span>
              </button>

              <button
                type="button"
                data-testid="speech-next-sentence-btn"
                aria-label="Next sentence"
                onClick={onSpeechStepNext}
                disabled={activePage >= totalPages && activePageWordCount === 0}
                className={`h-11 min-w-[36px] sm:min-w-[42px] flex items-center justify-center rounded-xl transition-colors disabled:opacity-35 whitespace-nowrap shrink-0 ${ghostBtnClass}`}
              >
                <ChevronRight className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div aria-hidden="true" className={`w-px h-6 shrink-0 ${dividerClass}`} />

            {/* Playback Rate & Quick Pronunciation Rule */}
            <button
              type="button"
              data-testid="speech-rate-btn"
              aria-label={`Playback speed ${speechPrefs.rate}x. Tap to adjust`}
              onClick={onStepSpeechRate}
              className={`h-11 min-w-[44px] px-2.5 flex items-center justify-center rounded-xl font-mono-num text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${subtlePillClass}`}
            >
              {speechPrefs.rate.toFixed(speechPrefs.rate % 1 === 0 ? 1 : 2).replace(/\.00$/, '.0')}×
            </button>

            {onOpenRuleComposer && (
              <button
                type="button"
                data-testid="dock-add-speech-rule-btn"
                aria-label="Add pronunciation reading rule"
                onClick={onOpenRuleComposer}
                className={`h-11 min-w-[44px] px-2.5 flex items-center justify-center gap-1 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${subtlePillClass}`}
              >
                <AudioLines className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>+ Rule</span>
              </button>
            )}
          </>
        ) : (
          <>
            {/* Transport Controls: Prev / Play-Pause / Next */}
            <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
              <button
                type="button"
                data-testid="pacer-step-prev-btn"
                aria-label="Previous word"
                onClick={onStepPrev}
                disabled={activePage <= 1 && activePageWordCount === 0}
                className={`h-11 min-w-[36px] sm:min-w-[42px] flex items-center justify-center rounded-xl transition-colors disabled:opacity-35 whitespace-nowrap shrink-0 ${ghostBtnClass}`}
              >
                <ChevronLeft className="w-4 h-4" aria-hidden="true" />
              </button>

              <button
                type="button"
                data-testid="pacer-play-pause-btn"
                aria-label={isPlaying ? 'Pause word pacer' : 'Play word pacer'}
                aria-pressed={isPlaying}
                onClick={onTogglePlay}
                className={`h-11 min-w-[44px] sm:min-w-[48px] px-2.5 sm:px-3.5 flex items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${playBtnClass}`}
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
                className={`h-11 min-w-[36px] sm:min-w-[42px] flex items-center justify-center rounded-xl transition-colors disabled:opacity-35 whitespace-nowrap shrink-0 ${ghostBtnClass}`}
              >
                <ChevronRight className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div aria-hidden="true" className={`w-px h-6 shrink-0 ${dividerClass}`} />

            {/* Unified Speed Segmented Control */}
            <div
              className={`h-11 flex items-center rounded-xl overflow-hidden shrink-0 ${segmentTrackClass}`}
            >
              <button
                type="button"
                data-testid="pacer-wpm-down-btn"
                aria-label="Decrease reading speed"
                disabled={config.wpm <= MIN_PACER_WPM}
                onClick={() => onAdjustWpm(-25)}
                className={`h-full min-w-[36px] sm:min-w-[40px] px-1.5 flex items-center justify-center transition-colors disabled:opacity-30 shrink-0 ${ghostBtnClass}`}
              >
                <Minus className="w-3.5 h-3.5" aria-hidden="true" />
              </button>

              <div
                data-testid="pacer-wpm-readout"
                className="px-1 sm:px-2 flex flex-col items-center justify-center leading-none select-none shrink-0 min-w-[36px] sm:min-w-[44px]"
              >
                <span className="font-mono-num text-[11px] sm:text-xs font-bold leading-none">
                  {config.wpm}
                </span>
                <span className="text-[8px] sm:text-[9px] font-medium uppercase tracking-wider opacity-65 leading-none mt-0.5">
                  WPM
                </span>
              </div>

              <button
                type="button"
                data-testid="pacer-wpm-up-btn"
                aria-label="Increase reading speed"
                disabled={config.wpm >= MAX_PACER_WPM}
                onClick={() => onAdjustWpm(25)}
                className={`h-full min-w-[36px] sm:min-w-[40px] px-1.5 flex items-center justify-center transition-colors disabled:opacity-30 shrink-0 ${ghostBtnClass}`}
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>

            <div aria-hidden="true" className={`w-px h-6 shrink-0 ${dividerClass}`} />

            <button
              type="button"
              data-testid="pacer-chunk-cycle-btn"
              aria-label={`Words per step: ${config.chunkSize}. Tap to change`}
              onClick={onCycleChunkSize}
              className={`h-11 min-w-[38px] sm:min-w-[44px] px-2 flex items-center justify-center rounded-xl font-mono-num text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${subtlePillClass}`}
            >
              {chunkLabel[config.chunkSize]}
            </button>
          </>
        )}

        <button
          type="button"
          data-testid="pacer-close-btn"
          aria-label="Turn off Follow & Listen dock"
          onClick={onClose}
          className={`h-11 min-w-[38px] sm:min-w-[42px] flex items-center justify-center rounded-xl transition-colors shrink-0 ${ghostBtnClass}`}
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};
