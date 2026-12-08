import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Download,
  Eye,
  PenLine,
  Plus,
  Search,
  Square,
  Trash2,
  Undo2,
  Volume2,
} from 'lucide-react';
import type { ReviewRating, StudyCard } from '../types/vade';
import {
  previewFsrsIntervals,
  resolveReviewQueueState,
} from '../lib/topicEngine';
import { useBackHandler } from '../lib/backNavigation';
import {
  isEditableEventTarget,
  resolveReviewShortcutAction,
} from '../lib/ergonomicsPreferences';
import { CardDiagramView } from './CardDiagramView';
import { isClozeCardText } from '../lib/smartClozeEngine';
import { markdownToPlainText } from '../lib/clinicalMarkdown';
import { MarkdownContent } from './MarkdownContent';
import { MarkdownEditorField } from './MarkdownEditorField';
import { saveTextFileWithAndroidSafFallback } from '../lib/nativeSafBridge';

import type { EnqueueToastOptions } from '../lib/toastQueue';
import { loadSpeechPreferences, type SpeechPreferences } from '../lib/speechPreferences';
import {
  speakClinicalPassage,
  stopAllActiveVadeSpeech,
  type SpeechSessionHandle,
} from '../lib/hybridSpeechEngine';

interface ReviewViewProps {
  cards: StudyCard[];
  onGradeCard: (cardId: string, rating: ReviewRating) => void;
  onDeleteCard: (cardId: string) => void;
  onJumpToSource: (bookId: string, pageNumber: number) => void;
  onAddManualCard: (front: string, back: string) => void;
  onUpdateCard?: (cardId: string, front: string, back: string) => void;
  onOpenSmartCloze?: (initialText?: string) => void;
  onNotify?: (toast: EnqueueToastOptions) => void;
  speechPreferences?: SpeechPreferences;
  shortcutsDisabled?: boolean;
  nowMs?: number;
  canUndoGrade?: boolean;
  lastGradedRating?: ReviewRating | null;
  onUndoGrade?: () => void;
}

const RATING_BUTTONS: {
  rating: ReviewRating;
  label: string;
  shortcutKey: string;
  toneClass: string;
}[] = [
  {
    rating: 'again',
    label: 'Again',
    shortcutKey: '1',
    toneClass:
      'border-rose-300/80 dark:border-rose-900/70 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-rose-800 dark:text-rose-300 eink:text-black eink-dark:text-white eink:bg-white eink-dark:bg-black hover:bg-rose-50 dark:hover:bg-rose-950/40 eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900',
  },
  {
    rating: 'hard',
    label: 'Hard',
    shortcutKey: '2',
    toneClass:
      'border-amber-300/80 dark:border-amber-900/70 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-amber-800 dark:text-amber-300 eink:text-black eink-dark:text-white eink:bg-white eink-dark:bg-black hover:bg-amber-50 dark:hover:bg-amber-950/40 eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900',
  },
  {
    rating: 'good',
    label: 'Good',
    shortcutKey: '3',
    toneClass:
      'border-[#1E4D45]/40 dark:border-[#4DA897]/50 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-[#1E4D45] dark:text-[#7CD0BF] eink:text-white eink-dark:text-black bg-[#1E4D45]/5 dark:bg-[#4DA897]/10 eink:bg-black eink-dark:bg-white hover:bg-[#1E4D45]/10 dark:hover:bg-[#4DA897]/20 eink:hover:bg-neutral-800 eink-dark:hover:bg-neutral-200',
  },
  {
    rating: 'easy',
    label: 'Easy',
    shortcutKey: '4',
    toneClass:
      'border-slate-300 dark:border-slate-700 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white eink:bg-white eink-dark:bg-black hover:bg-slate-100 dark:hover:bg-slate-800/70 eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900',
  },
];

const ARCHIVE_PAGE_STEP = 40;

export const ReviewView: React.FC<ReviewViewProps> = ({
  cards,
  onGradeCard,
  onDeleteCard,
  onJumpToSource,
  onAddManualCard,
  onUpdateCard,
  onOpenSmartCloze,
  onNotify,
  speechPreferences,
  shortcutsDisabled = false,
  nowMs,
  canUndoGrade = false,
  lastGradedRating = null,
  onUndoGrade,
}) => {
  const [subMode, setSubMode] = useState<'queue' | 'archive'>('queue');
  const [revealed, setRevealed] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [archiveVisibleLimit, setArchiveVisibleLimit] = useState(ARCHIVE_PAGE_STEP);
  const [showAddForm, setShowAddForm] = useState(false);
  const [manualFront, setManualFront] = useState('');
  const [manualBack, setManualBack] = useState('');
  const [formError, setFormError] = useState('');
  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [editFrontDraft, setEditFrontDraft] = useState('');
  const [editBackDraft, setEditBackDraft] = useState('');
  const [editError, setEditError] = useState('');
  const [earlyReviewCardId, setEarlyReviewCardId] = useState<string | null>(null);
  const [fallbackNow, setFallbackNow] = useState<number>(() => Date.now());
  const [speakingSection, setSpeakingSection] = useState<'front' | 'back' | null>(null);
  const speechSessionRef = useRef<SpeechSessionHandle | null>(null);
  const speechRunNonceRef = useRef<number>(0);
  const autoReadCardIdRef = useRef<string | null>(null);

  const effectiveSpeechPrefs = useMemo(
    () => speechPreferences ?? loadSpeechPreferences(),
    [speechPreferences]
  );

  const stopCardSpeech = useCallback(() => {
    speechRunNonceRef.current += 1;
    if (speechSessionRef.current) {
      speechSessionRef.current.stop();
      speechSessionRef.current = null;
    } else {
      stopAllActiveVadeSpeech();
    }
    setSpeakingSection(null);
  }, []);

  useEffect(() => {
    speechSessionRef.current?.updatePreferences(effectiveSpeechPrefs);
  }, [effectiveSpeechPrefs]);

  useEffect(() => {
    return () => {
      speechRunNonceRef.current += 1;
      if (speechSessionRef.current) {
        speechSessionRef.current.stop();
        speechSessionRef.current = null;
      }
      stopAllActiveVadeSpeech();
    };
  }, []);

  useEffect(() => {
    if (typeof nowMs === 'number') return;
    const id = window.setInterval(() => setFallbackNow(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, [nowMs]);

  const effectiveNow = typeof nowMs === 'number' ? nowMs : fallbackNow;

  useBackHandler(
    () => {
      if (showAddForm) {
        setShowAddForm(false);
        return true;
      }
      return false;
    },
    showAddForm,
    { dismissOnEscape: true }
  );

  const {
    dueCards,
    nextUpcomingCard,
    nextUpcomingMinutes,
    activeCard,
    isEarlyReview,
    intervals,
  } = useMemo(() => {
    const queue = resolveReviewQueueState(cards, effectiveNow, earlyReviewCardId);
    return {
      ...queue,
      intervals: queue.activeCard
        ? previewFsrsIntervals(queue.activeCard, effectiveNow)
        : null,
    };
  }, [cards, effectiveNow, earlyReviewCardId]);

  useEffect(() => {
    if (dueCards.length > 0 && earlyReviewCardId !== null) {
      setEarlyReviewCardId(null);
    }
  }, [dueCards.length, earlyReviewCardId]);

  useEffect(() => {
    setRevealed(false);
    setEditingCardId(null);
    stopCardSpeech();
  }, [activeCard?.id, stopCardSpeech]);

  useEffect(() => {
    if (subMode !== 'queue' || showAddForm || editingCardId !== null || shortcutsDisabled) {
      stopCardSpeech();
    }
  }, [subMode, showAddForm, editingCardId, shortcutsDisabled, stopCardSpeech]);

  useEffect(() => {
    setArchiveVisibleLimit(ARCHIVE_PAGE_STEP);
  }, [subMode, deferredSearchQuery]);

  const speakCardSection = useCallback(
    (section: 'front' | 'back') => {
      if (!activeCard) return;
      if (speakingSection === section) {
        stopCardSpeech();
        return;
      }
      stopCardSpeech();
      const runNonce = ++speechRunNonceRef.current;
      const rawText = section === 'front' ? activeCard.front : activeCard.back;
      const shouldMaskCloze = section === 'front' && !revealed;
      setSpeakingSection(section);
      speechSessionRef.current = speakClinicalPassage({
        text: rawText,
        pageNumber: activeCard.pageNumber,
        prefs: effectiveSpeechPrefs,
        maskCloze: shouldMaskCloze,
        stripMarkdown: true,
        mediaContext: {
          title: activeCard.topicTitle || 'Spaced Recall',
          subtitle: activeCard.bookTitle || 'Clinical Flashcard',
        },
        onUnavailable: (reason) => {
          if (speechRunNonceRef.current !== runNonce) return;
          speechSessionRef.current = null;
          setSpeakingSection(null);
          onNotify?.({ message: reason, tone: 'warning' });
        },
        onComplete: () => {
          if (speechRunNonceRef.current !== runNonce) return;
          speechSessionRef.current = null;
          setSpeakingSection(null);
        },
      });
    },
    [activeCard, effectiveSpeechPrefs, onNotify, revealed, speakingSection, stopCardSpeech]
  );

  useEffect(() => {
    if (!activeCard) {
      autoReadCardIdRef.current = null;
      return;
    }
    if (
      !effectiveSpeechPrefs.autoReadReviewCards ||
      subMode !== 'queue' ||
      showAddForm ||
      shortcutsDisabled
    ) {
      return;
    }
    if (autoReadCardIdRef.current === activeCard.id) return;
    autoReadCardIdRef.current = activeCard.id;
    const runNonce = ++speechRunNonceRef.current;
    const rawText = activeCard.front;
    setSpeakingSection('front');
    speechSessionRef.current = speakClinicalPassage({
      text: rawText,
      pageNumber: activeCard.pageNumber,
      prefs: effectiveSpeechPrefs,
      maskCloze: true,
      stripMarkdown: true,
      mediaContext: {
        title: activeCard.topicTitle || 'Spaced Recall',
        subtitle: activeCard.bookTitle || 'Clinical Flashcard',
      },
      onUnavailable: (reason) => {
        if (speechRunNonceRef.current !== runNonce) return;
        speechSessionRef.current = null;
        setSpeakingSection(null);
        onNotify?.({ message: reason, tone: 'warning' });
      },
      onComplete: () => {
        if (speechRunNonceRef.current !== runNonce) return;
        speechSessionRef.current = null;
        setSpeakingSection(null);
      },
    });
  }, [
    activeCard,
    effectiveSpeechPrefs,
    onNotify,
    shortcutsDisabled,
    showAddForm,
    subMode,
  ]);

  const filteredArchive = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();
    if (!q) return cards;
    return cards.filter(
      (c) =>
        c.front.toLowerCase().includes(q) ||
        c.back.toLowerCase().includes(q) ||
        c.topicTitle.toLowerCase().includes(q) ||
        c.bookTitle.toLowerCase().includes(q)
    );
  }, [cards, deferredSearchQuery]);

  const visibleArchiveCards = useMemo(
    () => filteredArchive.slice(0, archiveVisibleLimit),
    [filteredArchive, archiveVisibleLimit]
  );

  const handleGrade = (rating: ReviewRating) => {
    if (!activeCard) return;
    autoReadCardIdRef.current = null;
    stopCardSpeech();
    onGradeCard(activeCard.id, rating);
    setEarlyReviewCardId(null);
    setRevealed(false);
  };

  const handleUndo = () => {
    if (!canUndoGrade || !onUndoGrade) return;
    autoReadCardIdRef.current = null;
    stopCardSpeech();
    onUndoGrade();
    setEarlyReviewCardId(null);
    setRevealed(false);
  };

  // Desktop & Bluetooth keyboard ergonomics: Space/Enter reveal, 1-4 FSRS grading, S open source, Z/Ctrl+Z undo
  useEffect(() => {
    if (shortcutsDisabled || subMode !== 'queue' || showAddForm || editingCardId !== null) return;
    const undoAvailable = Boolean(canUndoGrade && onUndoGrade);
    if (!activeCard && !undoAvailable) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      const isUndoChord =
        (e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 'z' || e.key === 'Z');
      const action = resolveReviewShortcutAction(e.key, {
        revealed,
        hasActiveCard: Boolean(activeCard),
        hasSourcePage: Boolean(activeCard && activeCard.bookId !== 'manual'),
        isTypingInInput: isEditableEventTarget(e.target),
        hasModifierKey: Boolean(e.metaKey || e.ctrlKey || e.altKey),
        canUndo: undoAvailable,
        isUndoChord,
      });
      if (!action) return;

      e.preventDefault();
      if (action.type === 'reveal') {
        setRevealed(true);
      } else if (action.type === 'grade' && activeCard) {
        stopCardSpeech();
        onGradeCard(activeCard.id, action.rating);
        setRevealed(false);
      } else if (action.type === 'open_source' && activeCard) {
        stopCardSpeech();
        onJumpToSource(activeCard.bookId, activeCard.pageNumber);
      } else if (action.type === 'undo' && onUndoGrade) {
        stopCardSpeech();
        onUndoGrade();
        setRevealed(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    shortcutsDisabled,
    subMode,
    showAddForm,
    editingCardId,
    activeCard,
    revealed,
    canUndoGrade,
    onUndoGrade,
    onGradeCard,
    onJumpToSource,
    stopCardSpeech,
  ]);

  const formatExportField = (label: string, raw: string) => {
    const normalized = raw.replace(/\r\n?/g, '\n').trim();
    if (!normalized.includes('\n')) {
      return `- **${label}:** ${normalized}`;
    }
    return [
      `- **${label}:**`,
      '',
      ...normalized.split('\n').map((line) => (line.length > 0 ? `  ${line}` : '')),
    ].join('\n');
  };

  const handleExportMarkdown = () => {
    const md = cards
      .map(
        (c) =>
          `### ${c.topicTitle} (${c.bookTitle}, p. ${c.pageNumber})\n${formatExportField('Prompt', c.front)}\n${formatExportField('Answer', c.back)}\n`
      )
      .join('\n');
    const fileName = `vade_clinical_pearls_${new Date().toISOString().slice(0, 10)}.md`;
    void saveTextFileWithAndroidSafFallback(fileName, md, 'text/markdown');
    onNotify?.({
      tone: 'success',
      message: `Exported ${cards.length} flashcard${cards.length === 1 ? '' : 's'} to Markdown.`,
    });
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (manualFront.trim().length < 4 || manualBack.trim().length < 4) {
      setFormError('Enter both a clinical prompt and answer (at least 4 characters each).');
      return;
    }
    onAddManualCard(manualFront.trim(), manualBack.trim());
    setManualFront('');
    setManualBack('');
    setFormError('');
    setShowAddForm(false);
    onNotify?.({
      tone: 'success',
      message: 'Flashcard saved to Spaced Recall.',
    });
  };

  return (
    <div className="mx-auto w-full max-w-5xl px-4 sm:px-6 lg:px-8 pt-6 pb-[calc(6.5rem+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] md:pb-12">
      {/* Header & mode switch */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200/80 dark:border-[#1E252D] eink:border-b-[1.5px] eink:border-black eink-dark:border-b-[1.5px] eink-dark:border-white">
        <div className="min-w-0">
          <h1 className="font-display vade-fluid-heading font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white break-words">
            Spaced Recall
          </h1>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 font-mono-num">
            {dueCards.length} due · {cards.length} total
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 max-w-full">
          <div className="inline-flex items-center gap-1 p-1 rounded-2xl bg-slate-100 dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/70 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white max-w-full">
            <button
              type="button"
              onClick={() => setSubMode('queue')}
              className={`min-h-[40px] px-3 py-1.5 vade-fluid-btn font-medium rounded-xl transition-colors ${
                subMode === 'queue'
                  ? 'bg-white dark:bg-[#1F2833] eink:bg-black eink-dark:bg-white text-[#14191F] dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              Queue ({dueCards.length})
            </button>
            <button
              type="button"
              onClick={() => setSubMode('archive')}
              className={`min-h-[40px] px-3 py-1.5 vade-fluid-btn font-medium rounded-xl transition-colors ${
                subMode === 'archive'
                  ? 'bg-white dark:bg-[#1F2833] eink:bg-black eink-dark:bg-white text-[#14191F] dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              All ({cards.length})
            </button>
          </div>

          {subMode === 'queue' && canUndoGrade && onUndoGrade && (
            <button
              type="button"
              data-testid="review-undo-btn"
              onClick={handleUndo}
              title={
                lastGradedRating
                  ? `Undo last "${lastGradedRating}" rating (Z)`
                  : 'Undo last rating (Z)'
              }
              aria-label={
                lastGradedRating
                  ? `Undo last ${lastGradedRating} rating`
                  : 'Undo last rating'
              }
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white eink:bg-white eink-dark:bg-black vade-fluid-btn font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
            >
              <Undo2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Undo</span>
              <kbd className="hidden md:inline-flex items-center justify-center px-1.5 py-0.5 rounded border border-slate-200 dark:border-[#2A333E] eink:border-black eink-dark:border-white text-[10px] font-mono-num text-slate-400 dark:text-slate-500 eink:text-black eink-dark:text-white">
                Z
              </kbd>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white eink:bg-white eink-dark:bg-black vade-fluid-btn font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
          >
            <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>New</span>
          </button>
        </div>
      </div>

      {showAddForm && (
        <form
          onSubmit={handleManualSubmit}
          className="mt-5 rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
              Add Clinical Pearl to Deck
            </h2>
            <div className="flex items-center gap-2">
              {onOpenSmartCloze && (
                <button
                  type="button"
                  onClick={() => {
                    setShowAddForm(false);
                    onOpenSmartCloze(manualFront.trim() || manualBack.trim() || undefined);
                  }}
                  className="min-h-[44px] sm:min-h-[40px] px-3 rounded-xl border border-[#1E4D45]/35 dark:border-[#4DA897]/40 eink:border eink:border-black eink-dark:border eink-dark:border-white text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white"
                >
                  Auto-Cloze Builder
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="min-h-[44px] sm:min-h-[40px] px-2.5 text-xs font-medium text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-800 dark:hover:text-slate-200 hover:underline"
              >
                Cancel
              </button>
            </div>
          </div>
          <MarkdownEditorField
            id="manual-card-front"
            label="Clinical Question / Cue (Markdown, Cloze & Tables)"
            allowClozeInsert
            rows={3}
            value={manualFront}
            onChange={(val) => {
              setManualFront(val);
              setFormError('');
            }}
            dataTestId="manual-card-front-input"
            placeholder="e.g. Initial dantrolene bolus dose in suspected malignant hyperthermia? (or tap Table)"
            previewVariant="card-front"
            previewClozeMode="masked"
          />
          <MarkdownEditorField
            id="manual-card-back"
            label="Answer / Mechanism (Markdown & Tables)"
            allowClozeInsert
            rows={4}
            value={manualBack}
            onChange={(val) => {
              setManualBack(val);
              setFormError('');
            }}
            dataTestId="manual-card-back-input"
            placeholder="e.g. **2.5 mg/kg IV** rapid push, repeating every 5–10 min—or insert a comparison table."
            previewVariant="card-back"
            previewClozeMode="revealed"
          />
          {formError && (
            <p className="text-xs font-medium text-rose-600 dark:text-rose-400 eink:text-black eink-dark:text-white">
              {formError}
            </p>
          )}
          <div className="flex justify-end">
            <button
              type="submit"
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink:hover:bg-neutral-800 eink-dark:bg-white eink-dark:hover:bg-neutral-200 text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-sm font-semibold transition-colors"
            >
              Save Card
            </button>
          </div>
        </form>
      )}

      {subMode === 'queue' ? (
        <div className="mt-6">
          {activeCard ? (
            <div className="mx-auto max-w-2xl min-h-[calc(100dvh-16rem)] sm:min-h-0 flex flex-col justify-between gap-4">
              <div className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-6 sm:p-8 overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 min-w-0">
                  <span className="min-w-0 break-words">
                    {activeCard.bookTitle} · {activeCard.topicTitle}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {onUpdateCard && editingCardId !== activeCard.id && (
                      <button
                        type="button"
                        data-testid="review-edit-card-btn"
                        onClick={() => {
                          setEditingCardId(activeCard.id);
                          setEditFrontDraft(activeCard.front);
                          setEditBackDraft(activeCard.back);
                          setEditError('');
                        }}
                        aria-label="Edit flashcard Markdown"
                        className="inline-flex items-center gap-1 min-h-[40px] px-2.5 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B]"
                      >
                        <PenLine className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="review-listen-front-btn"
                      onClick={() => speakCardSection('front')}
                      aria-label={speakingSection === 'front' ? 'Stop reading prompt aloud' : 'Read clinical prompt aloud'}
                      className={`inline-flex items-center gap-1.5 min-h-[40px] px-2.5 rounded-xl border text-xs font-medium transition-colors ${
                        speakingSection === 'front'
                          ? 'border-[#1E4D45] dark:border-[#4DA897] eink:border-black eink-dark:border-white bg-[#1E4D45]/[0.08] dark:bg-[#4DA897]/20 eink:bg-black eink-dark:bg-white text-[#1E4D45] dark:text-[#7CD0BF] eink:text-white eink-dark:text-black'
                          : 'border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B]'
                      }`}
                    >
                      {speakingSection === 'front' ? (
                        <Square className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      )}
                      <span>{speakingSection === 'front' ? 'Stop' : 'Listen'}</span>
                    </button>
                    {activeCard.bookId !== 'manual' && (
                      <button
                        type="button"
                        onClick={() => {
                          stopCardSpeech();
                          onJumpToSource(activeCard.bookId, activeCard.pageNumber);
                        }}
                        className="inline-flex items-center gap-1.5 min-h-[40px] px-2.5 -mr-1.5 rounded-xl text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white eink:underline eink-dark:underline font-medium hover:underline shrink-0"
                      >
                        <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                        <span className="font-mono-num">Open p. {activeCard.pageNumber}</span>
                        <kbd className="hidden md:inline-flex items-center justify-center px-1.5 py-0.5 rounded border border-slate-200 dark:border-[#2A333E] eink:border-black eink-dark:border-white text-[10px] font-mono-num text-slate-400 dark:text-slate-500 eink:text-black eink-dark:text-white">
                          S
                        </kbd>
                      </button>
                    )}
                  </div>
                </div>

                {editingCardId === activeCard.id && onUpdateCard ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (editFrontDraft.trim().length < 2 || editBackDraft.trim().length < 2) {
                        setEditError('Enter both a front prompt and back answer.');
                        return;
                      }
                      onUpdateCard(activeCard.id, editFrontDraft, editBackDraft);
                      setEditingCardId(null);
                      setEditError('');
                      onNotify?.({ tone: 'success', message: 'Flashcard updated.' });
                    }}
                    className="mt-5 space-y-4"
                  >
                    <MarkdownEditorField
                      compact
                      allowClozeInsert
                      rows={3}
                      label="Prompt (Markdown, Cloze & Tables)"
                      value={editFrontDraft}
                      onChange={(val) => {
                        setEditFrontDraft(val);
                        setEditError('');
                      }}
                      previewVariant="card-front"
                      previewClozeMode="masked"
                    />
                    <MarkdownEditorField
                      compact
                      allowClozeInsert
                      rows={4}
                      label="Answer (Markdown & Tables)"
                      value={editBackDraft}
                      onChange={(val) => {
                        setEditBackDraft(val);
                        setEditError('');
                      }}
                      previewVariant="card-back"
                      previewClozeMode="revealed"
                    />
                    {editError && (
                      <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                        {editError}
                      </p>
                    )}
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingCardId(null)}
                        className="min-h-[40px] px-3 rounded-xl text-xs font-medium text-slate-500 dark:text-slate-400 hover:underline"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        data-testid="review-save-edit-btn"
                        className="min-h-[40px] px-4 rounded-xl bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold"
                      >
                        Save Changes
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    {/* Front (supports Markdown, GFM tables, and {{c1::...}} Cloze Deletions) */}
                    <div className="mt-5 min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-medium text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-400">
                          {isClozeCardText(activeCard.front) ? 'Cloze Recall' : 'Prompt'}
                          {activeCard.lapses >= 2 ? ` · ${activeCard.lapses} lapses` : ''}
                          {isEarlyReview && nextUpcomingMinutes !== null
                            ? ` · Early learning review (due in ${nextUpcomingMinutes}m)`
                            : ''}
                        </p>
                        {isEarlyReview && (
                          <button
                            type="button"
                            data-testid="review-exit-early-btn"
                            onClick={() => setEarlyReviewCardId(null)}
                            className="text-xs font-medium text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:underline"
                          >
                            Wait until due
                          </button>
                        )}
                      </div>
                      <MarkdownContent
                        data-testid="review-card-front"
                        text={activeCard.front}
                        variant="card-front"
                        clozeMode={
                          isClozeCardText(activeCard.front)
                            ? revealed
                              ? 'revealed'
                              : 'masked'
                            : 'none'
                        }
                        includeClozeTestIds
                        className="mt-2"
                      />
                    </div>

                    {/* Optional Snipped Diagram / Table with Interactive Image Occlusion */}
                    {(activeCard.imageBlobId || activeCard.imageDataUrl) && (
                      <CardDiagramView card={activeCard} revealedAll={revealed} />
                    )}

                    {/* Revealed Clinical Answer */}
                    {revealed && (
                      <div
                        data-testid="review-answer-section"
                        className="mt-6 pt-6 border-t border-slate-200/80 dark:border-[#232B35] eink:border-black eink-dark:border-white min-w-0"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs font-medium text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white eink:font-semibold eink-dark:font-semibold">
                            Clinical Answer
                          </p>
                          <button
                            type="button"
                            data-testid="review-listen-back-btn"
                            onClick={() => speakCardSection('back')}
                            aria-label={speakingSection === 'back' ? 'Stop reading answer aloud' : 'Read clinical answer aloud'}
                            className={`inline-flex items-center gap-1.5 min-h-[36px] px-2.5 rounded-xl border text-xs font-medium transition-colors ${
                              speakingSection === 'back'
                                ? 'border-[#1E4D45] dark:border-[#4DA897] eink:border-black eink-dark:border-white bg-[#1E4D45]/[0.08] dark:bg-[#4DA897]/20 eink:bg-black eink-dark:bg-white text-[#1E4D45] dark:text-[#7CD0BF] eink:text-white eink-dark:text-black'
                                : 'border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B]'
                            }`}
                          >
                            {speakingSection === 'back' ? (
                              <Square className="w-3 h-3 shrink-0" aria-hidden="true" />
                            ) : (
                              <Volume2 className="w-3 h-3 shrink-0" aria-hidden="true" />
                            )}
                            <span>{speakingSection === 'back' ? 'Stop' : 'Read Answer'}</span>
                          </button>
                        </div>
                        <MarkdownContent
                          text={activeCard.back}
                          variant="card-back"
                          clozeMode="revealed"
                          className="mt-2"
                        />
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Lower Thumb-Zone FSRS Action Dock */}
              <div data-testid="review-action-dock" className="pt-1">
                {revealed ? (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    {RATING_BUTTONS.map((btn) => (
                      <button
                        key={btn.rating}
                        type="button"
                        data-testid={`rate-${btn.rating}-btn`}
                        onClick={() => handleGrade(btn.rating)}
                        className={`relative flex flex-col items-center justify-center min-h-[56px] px-3 py-2.5 rounded-xl border text-sm font-medium transition-colors ${btn.toneClass}`}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <span>{btn.label}</span>
                          <kbd className="hidden md:inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded border border-current/25 text-[10px] font-mono-num opacity-65">
                            {btn.shortcutKey}
                          </kbd>
                        </span>
                        <span className="font-mono-num text-[11px] opacity-75 mt-0.5">
                          {intervals?.[btn.rating]}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <button
                    type="button"
                    data-testid="review-show-answer-btn"
                    onClick={() => setRevealed(true)}
                    className="w-full inline-flex items-center justify-center gap-2 min-h-[52px] px-5 py-3 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink:hover:bg-neutral-800 eink-dark:bg-white eink-dark:hover:bg-neutral-200 text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-sm font-semibold transition-colors"
                  >
                    <Eye className="w-4 h-4" aria-hidden="true" />
                    <span>Show Answer</span>
                    <kbd className="hidden md:inline-flex items-center justify-center px-1.5 py-0.5 rounded bg-white/15 dark:bg-black/15 eink:bg-white/20 eink-dark:bg-black/20 text-[10px] font-mono-num">
                      Space
                    </kbd>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-lg rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-8 text-center">
              <CheckCircle2
                className="w-10 h-10 mx-auto text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
                aria-hidden="true"
              />
              <h2 className="mt-4 font-display text-xl font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white">
                {cards.length === 0 ? 'Your recall deck is empty' : 'All caught up for now'}
              </h2>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 eink:text-neutral-900 eink-dark:text-neutral-200">
                {cards.length === 0
                  ? 'Highlight passages or snip diagrams while reading to generate FSRS cards automatically, or create your first clinical pearl manually.'
                  : 'No cards are due for spaced recall right now. Highlight passages or snip clinical figures while reading to keep your deck growing naturally.'}
              </p>
              {cards.length === 0 && (
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setShowAddForm(true)}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold transition-colors"
                  >
                    <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>Create Flashcard</span>
                  </button>
                  {onOpenSmartCloze && (
                    <button
                      type="button"
                      onClick={() => onOpenSmartCloze()}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B] transition-colors"
                    >
                      <span>Cloze Builder</span>
                    </button>
                  )}
                </div>
              )}
              {nextUpcomingMinutes !== null && nextUpcomingCard && (
                <div className="mt-4 flex flex-col items-center gap-2">
                  <p
                    data-testid="review-next-due-countdown"
                    className="text-xs font-mono-num font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white"
                  >
                    Learning card due in {nextUpcomingMinutes}{' '}
                    {nextUpcomingMinutes === 1 ? 'min' : 'mins'}
                  </p>
                  <button
                    type="button"
                    data-testid="review-early-btn"
                    onClick={() => {
                      setEarlyReviewCardId(nextUpcomingCard.id);
                      setRevealed(false);
                    }}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-4 py-2 rounded-xl border border-[#1E4D45]/35 dark:border-[#4DA897]/45 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-[#1E4D45]/[0.06] dark:bg-[#4DA897]/15 eink:bg-white eink-dark:bg-black text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-[#1E4D45]/10 dark:hover:bg-[#4DA897]/25"
                  >
                    <span>
                      Again card due in {nextUpcomingMinutes}m · Review early
                    </span>
                  </button>
                </div>
              )}
              {canUndoGrade && onUndoGrade && (
                <div className="mt-4 flex justify-center">
                  <button
                    type="button"
                    data-testid="review-empty-undo-btn"
                    onClick={handleUndo}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1A2129]"
                  >
                    <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Undo Last Rating</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="mt-6 space-y-4">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search
                className="w-4 h-4 text-slate-400 dark:text-slate-500 eink:text-black eink-dark:text-white absolute left-3.5 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search pearls, textbooks, or topics..."
                aria-label="Search study cards"
                className="w-full min-h-[44px] pl-10 pr-4 rounded-xl border border-slate-200 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 eink:placeholder:text-neutral-600 eink-dark:placeholder:text-neutral-400 focus:outline-hidden focus:ring-2 focus:ring-[#1E4D45]/35 dark:focus:ring-[#4DA897]/35 eink:focus:ring-black eink-dark:focus:ring-white"
              />
            </div>

            {cards.length > 0 && (
              <button
                type="button"
                onClick={handleExportMarkdown}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Export Markdown Backup</span>
              </button>
            )}
          </div>

          {filteredArchive.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <p className="text-sm text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                {cards.length === 0 ? 'No flashcards created yet.' : 'No matching study pearls found.'}
              </p>
              {searchQuery.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="min-h-[44px] px-4 rounded-xl text-xs font-semibold text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white hover:underline"
                >
                  Clear search
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="divide-y divide-slate-200/80 dark:divide-[#1E252D] eink:divide-black eink-dark:divide-white rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white overflow-hidden">
                {visibleArchiveCards.map((card) => (
                  <div key={card.id} className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4 min-w-0">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                        <span className="break-words">{card.bookTitle}</span>
                        <span aria-hidden="true">·</span>
                        <span className="break-words">{card.topicTitle}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-num">p. {card.pageNumber}</span>
                      </div>
                      <MarkdownContent
                        text={card.front}
                        variant="compact"
                        clozeMode="revealed"
                        className="mt-1.5 font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white"
                      />
                      <MarkdownContent
                        text={card.back}
                        variant="compact"
                        clozeMode="revealed"
                        className="mt-1.5 text-slate-600 dark:text-slate-300 eink:text-neutral-900 eink-dark:text-neutral-200"
                      />
                      {(card.imageBlobId || card.imageDataUrl) && (
                        <CardDiagramView card={card} compact />
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {card.bookId !== 'manual' && (
                        <button
                          type="button"
                          onClick={() => onJumpToSource(card.bookId, card.pageNumber)}
                          aria-label={`Open page ${card.pageNumber} for ${card.topicTitle}`}
                          className="min-h-[44px] px-3 rounded-xl text-xs font-medium text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
                        >
                          Open p. {card.pageNumber}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDeleteCard(card.id)}
                        aria-label={`Delete card "${markdownToPlainText(card.front)}"`}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 eink:text-black eink-dark:text-white hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {filteredArchive.length > archiveVisibleLimit && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={() => setArchiveVisibleLimit((lim) => lim + ARCHIVE_PAGE_STEP)}
                    className="min-h-[44px] px-5 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B] transition-colors font-mono-num"
                  >
                    Show more cards ({filteredArchive.length - archiveVisibleLimit} remaining)
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
