import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AudioLines,
  Check,
  Copy,
  Highlighter,
  Library,
  MessageSquarePlus,
  Square,
  StickyNote,
  Underline as UnderlineIcon,
  Volume2,
  X,
} from 'lucide-react';
import type { HighlightColor } from '../../types/vade';
import { HIGHLIGHT_STYLES } from './highlightPalette';

interface ReaderSelectionActionBarProps {
  selectedText: string;
  anchorRect?: DOMRect | null;
  highlightColor: HighlightColor;
  isSelectionDragging: boolean;
  chromeVisible?: boolean;
  wordPacerEnabled?: boolean;
  isSpeaking?: boolean;
  onSelectColor: (col: HighlightColor) => void;
  onHighlight: (noteText?: string) => void;
  onUnderline: (noteText?: string) => void;
  onCreateCard: () => void;
  onCompare: () => void;
  onListen?: () => void;
  onAddSpeechRule?: () => void;
  onCopy: () => void;
  onDismiss: () => void;
}

const VIEWPORT_MARGIN = 10;
const ANCHOR_GAP = 12;

/**
 * Context-anchored floating selection popover with 6 color swatches, instant Highlight/Underline,
 * inline + Note capture, + Card, Compare, and Copy. Auto-flips above/below selected text and
 * stays clamped inside viewport bounds across all 4 display themes.
 */
export const ReaderSelectionActionBar: React.FC<ReaderSelectionActionBarProps> = ({
  selectedText,
  anchorRect,
  highlightColor,
  isSelectionDragging,
  chromeVisible = true,
  wordPacerEnabled = false,
  isSpeaking = false,
  onSelectColor,
  onHighlight,
  onUnderline,
  onCreateCard,
  onCompare,
  onListen,
  onAddSpeechRule,
  onCopy,
  onDismiss,
}) => {
  const barRef = useRef<HTMLDivElement>(null);
  const noteInputRef = useRef<HTMLTextAreaElement>(null);
  const [showNoteComposer, setShowNoteComposer] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);

  // Reset note composer whenever selected text changes
  useEffect(() => {
    setShowNoteComposer(false);
    setNoteDraft('');
  }, [selectedText]);

  useEffect(() => {
    if (showNoteComposer) {
      window.setTimeout(() => noteInputRef.current?.focus(), 20);
    }
  }, [showNoteComposer]);

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const el = barRef.current;
    const barW = el ? el.offsetWidth : Math.min(vw - 20, 360);
    const barH = el ? el.offsetHeight : showNoteComposer ? 176 : 92;

    if (
      !anchorRect ||
      anchorRect.width <= 0 ||
      anchorRect.bottom < 0 ||
      anchorRect.top > vh
    ) {
      setCoords(null);
      return;
    }

    const centerX = anchorRect.left + anchorRect.width / 2;
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(vw - barW - VIEWPORT_MARGIN, Math.round(centerX - barW / 2))
    );

    const aboveTop = anchorRect.top - barH - ANCHOR_GAP;
    const belowTop = anchorRect.bottom + ANCHOR_GAP + 22; // extra clearance below teardrop handles
    const topSafeMin = chromeVisible ? 62 : 16;
    const bottomClearance = wordPacerEnabled
      ? chromeVisible
        ? 140
        : 86
      : chromeVisible
      ? 76
      : 20;
    const bottomSafeMax = vh - barH - bottomClearance;

    let top: number;
    if (aboveTop >= topSafeMin) {
      top = Math.round(aboveTop);
    } else if (belowTop <= bottomSafeMax) {
      top = Math.round(belowTop);
    } else {
      top = Math.max(topSafeMin, Math.min(bottomSafeMax, Math.round(aboveTop)));
    }

    setCoords({ left, top });
  }, [anchorRect, showNoteComposer, selectedText, chromeVisible, wordPacerEnabled]);

  const handleSaveNoteHighlight = (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleaned = noteDraft.trim();
    onHighlight(cleaned || undefined);
    setShowNoteComposer(false);
    setNoteDraft('');
  };

  const positionStyle: React.CSSProperties | undefined = coords
    ? { left: `${coords.left}px`, top: `${coords.top}px` }
    : undefined;

  const fallbackBottomClass = wordPacerEnabled
    ? chromeVisible
      ? 'bottom-[calc(134px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] left-1/2 -translate-x-1/2'
      : 'bottom-[calc(80px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] left-1/2 -translate-x-1/2'
    : chromeVisible
    ? 'bottom-[calc(72px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] left-1/2 -translate-x-1/2'
    : 'bottom-[calc(18px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] left-1/2 -translate-x-1/2';

  return (
    <div
      ref={barRef}
      data-testid="text-selection-action-bar"
      data-dragging-hidden={isSelectionDragging ? 'true' : 'false'}
      aria-hidden={isSelectionDragging || undefined}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      style={positionStyle}
      className={`fixed z-50 max-w-[calc(100vw-20px)] flex flex-col gap-1.5 px-2.5 py-2 rounded-2xl bg-[#14191F]/96 dark:bg-[#1C242E]/96 eink:bg-white eink-dark:bg-black text-white eink:text-black eink-dark:text-white shadow-2xl border border-slate-700/85 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white backdrop-blur-md vade-popover-in transition-[opacity,transform] duration-150 ease-out ${
        coords ? '' : fallbackBottomClass
      } ${
        isSelectionDragging
          ? 'opacity-0 translate-y-1.5 pointer-events-none'
          : 'opacity-100 translate-y-0'
      }`}
    >
      {/* Row 1: 6 Clinical Swatches + Dismiss */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {(Object.keys(HIGHLIGHT_STYLES) as HighlightColor[]).map((col) => (
            <button
              key={col}
              type="button"
              aria-label={`Select ${HIGHLIGHT_STYLES[col].label} highlight color`}
              onClick={() => onSelectColor(col)}
              className={`w-7 h-7 rounded-full ${HIGHLIGHT_STYLES[col].swatch} transition-transform ${
                highlightColor === col
                  ? 'ring-2 ring-white ring-offset-2 ring-offset-[#14191F] eink:ring-black eink:ring-offset-white eink-dark:ring-white eink-dark:ring-offset-black scale-105'
                  : 'opacity-80 hover:opacity-100'
              }`}
            />
          ))}
        </div>
        <button
          type="button"
          aria-label="Dismiss selection actions"
          onClick={onDismiss}
          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-300 eink:text-black eink-dark:text-white hover:bg-white/10 eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 hover:text-white shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Row 2: Action Controls */}
      <div className="flex items-center gap-1 flex-wrap">
        <button
          type="button"
          onClick={() => onHighlight()}
          className="inline-flex items-center gap-1 min-h-[42px] sm:min-h-[38px] px-2.5 rounded-xl bg-white/12 hover:bg-white/20 eink:bg-white eink:border eink:border-black eink:text-black eink:hover:bg-black eink:hover:text-white eink-dark:bg-black eink-dark:border eink-dark:border-white eink-dark:text-white eink-dark:hover:bg-white eink-dark:hover:text-black text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
        >
          <Highlighter
            className="w-3.5 h-3.5 text-[#F5D142] eink:text-current eink-dark:text-current"
            aria-hidden="true"
          />
          <span>Highlight</span>
        </button>

        <button
          type="button"
          onClick={() => onUnderline()}
          className="inline-flex items-center gap-1 min-h-[42px] sm:min-h-[38px] px-2.5 rounded-xl bg-white/12 hover:bg-white/20 eink:bg-white eink:border eink:border-black eink:text-black eink:hover:bg-black eink:hover:text-white eink-dark:bg-black eink-dark:border eink-dark:border-white eink-dark:text-white eink-dark:hover:bg-white eink-dark:hover:text-black text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
        >
          <UnderlineIcon
            className="w-3.5 h-3.5 text-[#7DD3FC] eink:text-current eink-dark:text-current"
            aria-hidden="true"
          />
          <span>Underline</span>
        </button>

        <button
          type="button"
          data-testid="selection-inline-note-btn"
          aria-expanded={showNoteComposer}
          onClick={() => setShowNoteComposer((open) => !open)}
          className={`inline-flex items-center gap-1 min-h-[42px] sm:min-h-[38px] px-2.5 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
            showNoteComposer
              ? 'bg-amber-400/25 text-amber-200 eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
              : 'bg-white/12 hover:bg-white/20 eink:bg-white eink:border eink:border-black eink:text-black eink:hover:bg-black eink:hover:text-white eink-dark:bg-black eink-dark:border eink-dark:border-white eink-dark:text-white eink-dark:hover:bg-white eink-dark:hover:text-black'
          }`}
        >
          <StickyNote className="w-3.5 h-3.5 text-amber-300 eink:text-current eink-dark:text-current" aria-hidden="true" />
          <span>+ Note</span>
        </button>

        <button
          type="button"
          onClick={onCreateCard}
          className="inline-flex items-center gap-1 min-h-[42px] sm:min-h-[38px] px-2.5 rounded-xl bg-[#4DA897] eink:bg-black eink-dark:bg-white text-[#0B0E11] eink:text-white eink-dark:text-black hover:opacity-90 text-xs font-semibold whitespace-nowrap shrink-0 transition-opacity"
        >
          <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
          <span>+ Card</span>
        </button>

        <button
          type="button"
          data-testid="page-select-compare"
          onClick={onCompare}
          className="inline-flex items-center gap-1 min-h-[42px] sm:min-h-[38px] px-2.5 rounded-xl bg-white/12 hover:bg-white/20 eink:bg-white eink:border eink:border-black eink:text-black eink:hover:bg-black eink:hover:text-white eink-dark:bg-black eink-dark:border eink-dark:border-white eink-dark:text-white eink-dark:hover:bg-white eink-dark:hover:text-black text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
        >
          <Library
            className="w-3.5 h-3.5 text-[#7CD0BF] eink:text-current eink-dark:text-current"
            aria-hidden="true"
          />
          <span>Compare</span>
        </button>

        {onListen && (
          <button
            type="button"
            data-testid="page-select-listen"
            aria-label={isSpeaking ? 'Stop reading selection aloud' : 'Read selection aloud'}
            aria-pressed={isSpeaking}
            onClick={onListen}
            className={`inline-flex items-center gap-1 min-h-[42px] sm:min-h-[38px] px-2.5 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              isSpeaking
                ? 'bg-[#4DA897]/25 text-[#7CD0BF] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black'
                : 'bg-white/12 hover:bg-white/20 eink:bg-white eink:border eink:border-black eink:text-black eink:hover:bg-black eink:hover:text-white eink-dark:bg-black eink-dark:border eink-dark:border-white eink-dark:text-white eink-dark:hover:bg-white eink-dark:hover:text-black'
            }`}
          >
            {isSpeaking ? (
              <Square className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Volume2
                className="w-3.5 h-3.5 text-[#7CD0BF] eink:text-current eink-dark:text-current shrink-0"
                aria-hidden="true"
              />
            )}
            <span>{isSpeaking ? 'Stop' : 'Listen'}</span>
          </button>
        )}

        {onAddSpeechRule && (
          <button
            type="button"
            data-testid="page-select-add-rule"
            aria-label="Add pronunciation reading rule for selected text"
            onClick={onAddSpeechRule}
            className="inline-flex items-center gap-1 min-h-[42px] sm:min-h-[38px] px-2.5 rounded-xl bg-white/12 hover:bg-white/20 eink:bg-white eink:border eink:border-black eink:text-black eink:hover:bg-black eink:hover:text-white eink-dark:bg-black eink-dark:border eink-dark:border-white eink-dark:text-white eink-dark:hover:bg-white eink-dark:hover:text-black text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
          >
            <AudioLines
              className="w-3.5 h-3.5 text-[#7CD0BF] eink:text-current eink-dark:text-current shrink-0"
              aria-hidden="true"
            />
            <span>+ Rule</span>
          </button>
        )}

        <button
          type="button"
          aria-label="Copy selected text"
          onClick={onCopy}
          className="inline-flex items-center justify-center min-h-[42px] min-w-[42px] sm:min-h-[38px] sm:min-w-[38px] rounded-xl text-slate-300 eink:border eink:border-black eink:text-black eink:hover:bg-black eink:hover:text-white eink-dark:border eink-dark:border-white eink-dark:text-white eink-dark:hover:bg-white eink-dark:hover:text-black hover:bg-white/10 hover:text-white shrink-0 transition-colors"
        >
          <Copy className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Inline Clinical Note Composer (saves highlight + note in one step) */}
      {showNoteComposer && (
        <form
          onSubmit={handleSaveNoteHighlight}
          className="pt-1.5 border-t border-white/15 eink:border-black eink-dark:border-white/40 flex flex-col gap-1.5"
        >
          <textarea
            ref={noteInputRef}
            rows={2}
            value={noteDraft}
            onChange={(e) => setNoteDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                handleSaveNoteHighlight();
              }
            }}
            placeholder="Add a clinical takeaway, dose, or pearl…"
            className="w-full min-w-[min(240px,100%)] rounded-xl px-2.5 py-2 text-xs bg-white/10 dark:bg-black/35 eink:bg-white eink-dark:bg-black text-white eink:text-black eink-dark:text-white placeholder:text-slate-400 eink:placeholder:text-neutral-500 border border-white/15 eink:border-black eink-dark:border-white focus:outline-hidden focus:ring-1 focus:ring-[#4DA897]"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
              Saves highlight + note to page
            </span>
            <button
              type="submit"
              data-testid="selection-save-note-btn"
              className="inline-flex items-center gap-1 min-h-[40px] px-3 rounded-lg bg-[#4DA897] eink:bg-black eink-dark:bg-white text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold hover:opacity-90 shrink-0"
            >
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Save Note</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
