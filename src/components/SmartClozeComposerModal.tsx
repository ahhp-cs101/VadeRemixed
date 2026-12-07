import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Layers, X } from 'lucide-react';
import type { StudyCard } from '../types/vade';
import {
  buildClozeCard,
  buildStructuredQaCard,
  detectSimilarExistingCards,
  extractClozeCandidates,
  parseClozeSegments,
  selectDefaultClozeIds,
} from '../lib/smartClozeEngine';
import { useBackHandler } from '../lib/backNavigation';
import { useDialogFocus } from '../lib/focusManagement';
import { useScrollLock } from '../lib/scrollLock';

export interface SmartCardSeed {
  sourceText: string;
  noteContext?: string;
  bookId: string;
  bookTitle: string;
  topicId: string;
  topicTitle: string;
  contextBreadcrumb?: string[];
  pageNumber: number;
}

interface SmartClozeComposerModalProps {
  open: boolean;
  seed: SmartCardSeed | null;
  existingCards: StudyCard[];
  onClose: () => void;
  onSaveCard: (card: {
    front: string;
    back: string;
    bookId: string;
    bookTitle: string;
    topicId: string;
    topicTitle: string;
    pageNumber: number;
  }) => void;
}

export const SmartClozeComposerModal: React.FC<SmartClozeComposerModalProps> = ({
  open,
  seed,
  existingCards,
  onClose,
  onSaveCard,
}) => {
  const [sourceText, setSourceText] = useState('');
  const [mode, setMode] = useState<'cloze' | 'qa'>('cloze');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [customFront, setCustomFront] = useState<string | null>(null);
  const [customBack, setCustomBack] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  useScrollLock(open && Boolean(seed));
  useDialogFocus(open && Boolean(seed), { containerRef: dialogRef });

  useBackHandler(
    () => {
      if (open) {
        onClose();
        return true;
      }
      return false;
    },
    open,
    { dismissOnEscape: true }
  );

  useEffect(() => {
    if (!open || !seed) {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      return;
    }
    const clean = seed.sourceText.replace(/\s+/g, ' ').trim();
    setSourceText(clean);
    setMode('cloze');
    setCustomFront(null);
    setCustomBack(null);
    setSavedNotice(false);
    const detected = extractClozeCandidates(clean);
    setSelectedIds(new Set(selectDefaultClozeIds(detected, 2)));
  }, [open, seed]);

  const candidates = useMemo(() => extractClozeCandidates(sourceText), [sourceText]);

  useEffect(() => {
    if (candidates.length === 0) return;
    setSelectedIds((prev) => {
      const valid = new Set(candidates.map((c) => c.id));
      const kept = Array.from(prev).filter((id) => valid.has(id));
      if (kept.length > 0) return new Set(kept);
      return new Set(selectDefaultClozeIds(candidates, 2));
    });
  }, [candidates]);

  const generated = useMemo(() => {
    if (mode === 'cloze') {
      return buildClozeCard(sourceText, candidates, selectedIds, seed?.noteContext, {
        topicTitle: seed?.topicTitle,
        contextBreadcrumb: seed?.contextBreadcrumb,
      });
    }
    return buildStructuredQaCard(sourceText, candidates, selectedIds, seed?.topicTitle);
  }, [
    mode,
    sourceText,
    candidates,
    selectedIds,
    seed?.noteContext,
    seed?.topicTitle,
    seed?.contextBreadcrumb,
  ]);

  const effectiveFront = customFront !== null ? customFront : generated.front;
  const effectiveBack = customBack !== null ? customBack : generated.back;

  const duplicateWarnings = useMemo(
    () => detectSimilarExistingCards(effectiveFront, effectiveBack, existingCards, 0.48, 2),
    [effectiveFront, effectiveBack, existingCards]
  );

  const clozePreviewSegments = useMemo(
    () => parseClozeSegments(effectiveFront),
    [effectiveFront]
  );

  if (!open || !seed) return null;

  const toggleCandidate = (id: string) => {
    setCustomFront(null);
    setCustomBack(null);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSave = () => {
    if (effectiveFront.trim().length < 4 || effectiveBack.trim().length < 2) return;
    onSaveCard({
      front: effectiveFront.trim(),
      back: effectiveBack.trim(),
      bookId: seed.bookId,
      bookTitle: seed.bookTitle,
      topicId: seed.topicId,
      topicTitle: seed.topicTitle,
      pageNumber: seed.pageNumber,
    });
    setSavedNotice(true);
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      onClose();
    }, 320);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Smart Cloze Flashcard Composer"
      data-testid="smart-cloze-composer"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs sm:p-4 overscroll-none vade-backdrop-in"
    >
      <div
        ref={dialogRef}
        className="w-full sm:max-w-xl max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border-t sm:border border-slate-200 dark:border-[#26303B] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white shadow-2xl overflow-hidden vade-sheet-up sm:vade-modal-in"
      >
        {/* Grab handle on mobile */}
        <div className="sm:hidden pt-2.5 pb-1 flex justify-center">
          <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 eink:bg-black eink-dark:bg-white" />
        </div>

        {/* Header */}
        <div className="px-4 sm:px-5 pt-2.5 sm:pt-4 pb-3 border-b border-slate-200 dark:border-[#232B35] eink:border-black eink-dark:border-white flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="font-display text-base sm:text-lg font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white truncate">
              Flashcard Builder
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 truncate font-mono-num">
              {seed.bookTitle} · p. {seed.pageNumber}
            </p>
          </div>

          <button
            type="button"
            aria-label="Close flashcard builder"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div
          data-vade-scroll-container="true"
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-5 py-4 space-y-4"
        >
          {/* Format Mode Switch */}
          <div
            role="tablist"
            aria-label="Card format"
            className="grid grid-cols-2 gap-1 p-1 rounded-2xl bg-slate-100 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black eink:border eink:border-black eink-dark:border eink-dark:border-white"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'cloze'}
              data-testid="cloze-mode-cloze"
              onClick={() => {
                setMode('cloze');
                setCustomFront(null);
                setCustomBack(null);
              }}
              className={`min-h-[40px] rounded-xl text-xs font-semibold transition-colors ${
                mode === 'cloze'
                  ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-slate-900 dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white'
              }`}
            >
              Cloze Deletion
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'qa'}
              data-testid="cloze-mode-qa"
              onClick={() => {
                setMode('qa');
                setCustomFront(null);
                setCustomBack(null);
              }}
              className={`min-h-[40px] rounded-xl text-xs font-semibold transition-colors ${
                mode === 'qa'
                  ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-slate-900 dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white'
              }`}
            >
              Clinical Q&amp;A
            </button>
          </div>

          {/* Detected Terms to Blank */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                Tap clinical terms to test
              </span>
              <span className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                {selectedIds.size} selected
              </span>
            </div>

            {candidates.length > 0 ? (
              <div className="flex flex-wrap gap-1.5" data-testid="cloze-candidate-list">
                {candidates.map((cand) => {
                  const active = selectedIds.has(cand.id);
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleCandidate(cand.id)}
                      className={`min-h-[42px] sm:min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-medium transition-colors inline-flex items-center gap-1.5 ${
                        active
                          ? 'bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black'
                          : 'border border-slate-200 dark:border-[#2A333E] eink:border eink:border-black eink-dark:border eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129]'
                      }`}
                    >
                      <span className="font-mono-num">{cand.text}</span>
                      <span className="text-[10px] opacity-75">· {cand.categoryLabel}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No doses, thresholds, or drugs detected automatically—edit the prompt below directly.
              </p>
            )}
          </div>

          {/* Live Front Preview */}
          <div className="p-3.5 rounded-xl border border-slate-200/85 dark:border-[#232B35] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-slate-50/60 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black space-y-1.5">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
              Recall Preview (Before Reveal)
            </div>
            <p
              data-testid="cloze-front-preview"
              className="text-sm leading-relaxed text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white"
            >
              {mode === 'cloze'
                ? clozePreviewSegments.map((seg, i) =>
                    seg.kind === 'cloze' ? (
                      <span
                        key={i}
                        className="inline-block mx-0.5 px-2 py-0.5 rounded-md bg-[#1E4D45]/15 dark:bg-[#4DA897]/25 eink:bg-neutral-200 eink-dark:bg-neutral-800 text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white font-mono-num font-semibold text-xs"
                      >
                        [ … ]
                      </span>
                    ) : (
                      <React.Fragment key={i}>{seg.text}</React.Fragment>
                    )
                  )
                : effectiveFront}
            </p>
          </div>

          {/* Near-Duplicate Card Warning */}
          {duplicateWarnings.length > 0 && (
            <div
              data-testid="cloze-duplicate-warning"
              className="p-3 rounded-xl border border-amber-300/90 dark:border-amber-700/60 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-amber-50/75 dark:bg-amber-950/25 eink:bg-white eink-dark:bg-black space-y-1.5"
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-900 dark:text-amber-300 eink:text-black eink-dark:text-white">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Similar card already in your deck</span>
              </div>
              {duplicateWarnings.map((w) => (
                <p
                  key={w.card.id}
                  className="text-[11px] text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200 line-clamp-2"
                >
                  <span className="font-mono-num font-semibold">{w.overlapPercent}% match:</span>{' '}
                  {w.card.front}
                </p>
              ))}
            </div>
          )}

          {/* Direct Edit Fields */}
          <div className="space-y-2.5">
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                Front Prompt {mode === 'cloze' ? '(uses {{c1::answer}} syntax)' : ''}
              </span>
              <textarea
                rows={3}
                value={effectiveFront}
                onChange={(e) => setCustomFront(e.target.value)}
                className="w-full p-2.5 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-xs text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white focus:outline-none focus:border-[#1E4D45]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                Back Answer &amp; Context
              </span>
              <textarea
                rows={3}
                value={effectiveBack}
                onChange={(e) => setCustomBack(e.target.value)}
                className="w-full p-2.5 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-xs text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white focus:outline-none focus:border-[#1E4D45]"
              />
            </label>
          </div>
        </div>

        {/* Thumb-Zone Pinned Save Bar */}
        <div className="px-4 sm:px-5 pt-3 pb-[calc(0.75rem+max(0px,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] border-t border-slate-200 dark:border-[#232B35] eink:border-black eink-dark:border-white flex items-center justify-end gap-2 bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="cloze-save-btn"
            disabled={effectiveFront.trim().length < 4 || savedNotice}
            onClick={handleSave}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-5 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold disabled:opacity-45"
          >
            {savedNotice ? (
              <>
                <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Saved</span>
              </>
            ) : (
              <>
                <Layers className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Save Flashcard</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
