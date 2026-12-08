import React, { useEffect, useRef, useState } from 'react';
import { AudioLines, Check, Plus, Square, Trash2, Volume2, X } from 'lucide-react';
import { useBackHandler } from '../../lib/backNavigation';
import { useDialogFocus } from '../../lib/focusManagement';
import { useScrollLock } from '../../lib/scrollLock';
import { normalizeClinicalTextForSpeech } from '../../lib/clinicalSpeechNormalizer';
import {
  speakClinicalPassage,
  type SpeechSessionHandle,
} from '../../lib/hybridSpeechEngine';
import type {
  CustomPronunciationRule,
  SpeechPreferences,
} from '../../lib/speechPreferences';

interface ReaderSpeechRuleModalProps {
  open: boolean;
  initialPattern: string;
  speechPrefs: SpeechPreferences;
  onSaveRule: (rule: Omit<CustomPronunciationRule, 'id'>) => void;
  onDeleteRule: (ruleId: string) => void;
  onClose: () => void;
}

export const ReaderSpeechRuleModal: React.FC<ReaderSpeechRuleModalProps> = ({
  open,
  initialPattern,
  speechPrefs,
  onSaveRule,
  onDeleteRule,
  onClose,
}) => {
  const modalRef = useRef<HTMLDivElement>(null);
  const patternInputRef = useRef<HTMLInputElement>(null);
  const spokenInputRef = useRef<HTMLInputElement>(null);
  const previewSessionRef = useRef<SpeechSessionHandle | null>(null);
  const previewNonceRef = useRef<number>(0);

  const [pattern, setPattern] = useState('');
  const [spoken, setSpoken] = useState('');
  const [matchCase, setMatchCase] = useState(true);
  const [wholeWord, setWholeWord] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [isPreviewing, setIsPreviewing] = useState(false);

  useScrollLock(open);
  useDialogFocus(open, { containerRef: modalRef });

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
    if (!open) {
      previewNonceRef.current += 1;
      previewSessionRef.current?.stop();
      previewSessionRef.current = null;
      setIsPreviewing(false);
      return;
    }

    const cleanedInit = initialPattern.replace(/\s+/g, ' ').trim().slice(0, 80);
    const existing = cleanedInit
      ? speechPrefs.customPronunciations.find((r) =>
          r.matchCase
            ? r.pattern === cleanedInit
            : r.pattern.toLowerCase() === cleanedInit.toLowerCase()
        )
      : undefined;

    setPattern(cleanedInit);
    setSpoken(existing?.spoken ?? '');
    setMatchCase(existing?.matchCase ?? true);
    setWholeWord(existing?.wholeWord ?? true);
    setErrorMsg('');

    window.setTimeout(() => {
      if (cleanedInit) {
        spokenInputRef.current?.focus();
      } else {
        patternInputRef.current?.focus();
      }
    }, 35);
  }, [open, initialPattern, speechPrefs.customPronunciations]);

  useEffect(() => {
    return () => {
      previewNonceRef.current += 1;
      previewSessionRef.current?.stop();
      previewSessionRef.current = null;
    };
  }, []);

  if (!open) return null;

  const handleTogglePreview = () => {
    if (isPreviewing) {
      previewNonceRef.current += 1;
      previewSessionRef.current?.stop();
      previewSessionRef.current = null;
      setIsPreviewing(false);
      return;
    }

    const cleanPattern = pattern.trim();
    const cleanSpoken = spoken.trim();
    if (!cleanSpoken && !cleanPattern) {
      setErrorMsg('Enter a written term and how it should sound first.');
      return;
    }

    const tempRule: CustomPronunciationRule = {
      id: 'preview',
      pattern: cleanPattern || cleanSpoken,
      spoken: cleanSpoken || cleanPattern,
      matchCase,
      wholeWord,
    };

    const previewInput = cleanPattern || cleanSpoken;
    const mergedRules = [tempRule, ...speechPrefs.customPronunciations];
    const spokenSample = normalizeClinicalTextForSpeech(previewInput, {
      expandClinicalNotation: speechPrefs.expandClinicalNotation,
      customRules: mergedRules,
    });

    previewNonceRef.current += 1;
    const nonce = previewNonceRef.current;
    previewSessionRef.current?.stop();
    setIsPreviewing(true);
    previewSessionRef.current = speakClinicalPassage({
      text: spokenSample || cleanSpoken || cleanPattern,
      prefs: {
        ...speechPrefs,
        customPronunciations: mergedRules,
      },
      onSpeechUnavailable: (info) => {
        if (previewNonceRef.current !== nonce) return;
        previewSessionRef.current = null;
        setIsPreviewing(false);
        setErrorMsg(info.message);
      },
      onComplete: () => {
        if (previewNonceRef.current !== nonce) return;
        previewSessionRef.current = null;
        setIsPreviewing(false);
      },
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPattern = pattern.trim().slice(0, 80);
    const cleanSpoken = spoken.trim().slice(0, 160);
    if (!cleanPattern || !cleanSpoken) {
      setErrorMsg('Enter both the written term and how it should sound.');
      return;
    }
    onSaveRule({
      pattern: cleanPattern,
      spoken: cleanSpoken,
      matchCase,
      wholeWord,
    });
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="reader-speech-rule-title"
      data-testid="reader-speech-rule-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs p-0 sm:p-4 overscroll-none vade-backdrop-in"
    >
      <div
        ref={modalRef}
        className="w-full sm:max-w-md max-h-[88dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border-t sm:border border-slate-200 dark:border-[#26303B] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white shadow-2xl overflow-hidden pb-safe vade-sheet-up sm:vade-modal-in"
      >
        <div className="sm:hidden flex justify-center pt-2.5 pb-0.5" aria-hidden="true">
          <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 eink:bg-black eink-dark:bg-white" />
        </div>

        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#232B35] eink:border-black eink-dark:border-white flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <AudioLines
              className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <h2
                id="reader-speech-rule-title"
                className="font-display text-base font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white truncate"
              >
                Reading Pronunciation Rule
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                Applies immediately to Follow &amp; Listen read-aloud
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close reading rule composer"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div
          data-vade-scroll-container="true"
          className="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-4"
        >
          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="space-y-1.5">
              <label
                htmlFor="reader-rule-pattern"
                className="block text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
              >
                Written term in PDF
              </label>
              <input
                ref={patternInputRef}
                id="reader-rule-pattern"
                data-testid="reader-rule-pattern-input"
                type="text"
                value={pattern}
                onChange={(e) => {
                  setPattern(e.target.value);
                  setErrorMsg('');
                }}
                placeholder="e.g. ROTEM, q.d., SpO2"
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black px-3 text-xs text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white focus:outline-hidden"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="reader-rule-spoken"
                className="block text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
              >
                Read aloud as
              </label>
              <input
                ref={spokenInputRef}
                id="reader-rule-spoken"
                data-testid="reader-rule-spoken-input"
                type="text"
                value={spoken}
                onChange={(e) => {
                  setSpoken(e.target.value);
                  setErrorMsg('');
                }}
                placeholder="e.g. row-tem, once daily"
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black px-3 text-xs text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white focus:outline-hidden"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={matchCase}
                onClick={() => setMatchCase((v) => !v)}
                className={`min-h-[40px] px-3 rounded-xl border text-[11px] font-medium transition-colors ${
                  matchCase
                    ? 'border-[#1E4D45] bg-[#1E4D45]/10 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/15 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white font-semibold'
                    : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white'
                }`}
              >
                Match case: {matchCase ? 'On' : 'Off'}
              </button>

              <button
                type="button"
                aria-pressed={wholeWord}
                onClick={() => setWholeWord((v) => !v)}
                className={`min-h-[40px] px-3 rounded-xl border text-[11px] font-medium transition-colors ${
                  wholeWord
                    ? 'border-[#1E4D45] bg-[#1E4D45]/10 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/15 dark:text-[#7CD0BF] eink:bg-black eink:text-white eink:border-black eink-dark:bg-white eink-dark:text-black eink-dark:border-white font-semibold'
                    : 'border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white'
                }`}
              >
                Whole word: {wholeWord ? 'On' : 'Off'}
              </button>
            </div>

            {errorMsg && (
              <p
                role="alert"
                className="text-[11px] font-medium text-rose-600 dark:text-rose-400 eink:text-black eink-dark:text-white"
              >
                {errorMsg}
              </p>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                data-testid="reader-rule-hear-btn"
                onClick={handleTogglePreview}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#192029]"
              >
                {isPreviewing ? (
                  <Square className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>{isPreviewing ? 'Stop' : 'Hear'}</span>
              </button>

              <button
                type="submit"
                data-testid="reader-rule-save-btn"
                className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold"
              >
                {pattern.trim() && spoken.trim() ? (
                  <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>Save Rule</span>
              </button>
            </div>
          </form>

          {speechPrefs.customPronunciations.length > 0 && (
            <div className="pt-3 border-t border-slate-200/80 dark:border-[#1E252D] eink:border-black eink-dark:border-white space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white">
                Saved Rules ({speechPrefs.customPronunciations.length})
              </p>
              <div className="max-h-44 overflow-y-auto divide-y divide-slate-200/80 dark:divide-[#1E252D] eink:divide-black eink-dark:divide-white rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white">
                {speechPrefs.customPronunciations.map((rule) => (
                  <div
                    key={rule.id}
                    className="px-3 py-2 bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white break-all">
                        {rule.pattern}
                      </span>
                      <span className="mx-1.5 text-slate-400" aria-hidden="true">
                        →
                      </span>
                      <span className="text-slate-600 dark:text-slate-300 eink:text-neutral-800 eink-dark:text-neutral-200 break-words">
                        {rule.spoken}
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove reading rule for ${rule.pattern}`}
                      onClick={() => onDeleteRule(rule.id)}
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 eink:text-black eink-dark:text-white shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
