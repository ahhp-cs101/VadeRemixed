import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  Calendar,
  Contrast,
  Database,
  FileText,
  Hand,
  Moon,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Tag,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import type { DisplayTheme, RotationFocusState, TextbookMeta } from '../types/vade';
import { getDaysUntilExam, getGroupedRotationTags } from '../lib/rotationFocus';
import { useBackHandler } from '../lib/backNavigation';
import {
  UI_TEXT_SCALE_OPTIONS,
  type ReaderHandedness,
  type UiTextScale,
} from '../lib/ergonomicsPreferences';
import {
  createUserConceptAliasEntry,
  type UserConceptAliasEntry,
} from '../lib/customConcepts';

interface WorkspacePreferencesDrawerProps {
  open: boolean;
  onClose: () => void;
  displayTheme: DisplayTheme;
  onChangeDisplayTheme: (theme: DisplayTheme) => void;
  uiTextScale: UiTextScale;
  onChangeUiTextScale: (scale: UiTextScale) => void;
  readerHandedness: ReaderHandedness;
  onChangeReaderHandedness: (handedness: ReaderHandedness) => void;
  books: TextbookMeta[];
  rotationFocus: RotationFocusState;
  onChangeRotationFocus: (next: RotationFocusState) => void;
  userConceptAliases?: UserConceptAliasEntry[];
  onChangeUserConceptAliases?: (next: UserConceptAliasEntry[]) => void;
  autoBackupDue: boolean;
  onOpenBackup: () => void;
  onOpenStorageHealth: () => void;
}

export const WorkspacePreferencesDrawer: React.FC<WorkspacePreferencesDrawerProps> = ({
  open,
  onClose,
  displayTheme,
  onChangeDisplayTheme,
  uiTextScale,
  onChangeUiTextScale,
  readerHandedness,
  onChangeReaderHandedness,
  books,
  rotationFocus,
  onChangeRotationFocus,
  userConceptAliases = [],
  onChangeUserConceptAliases,
  autoBackupDue,
  onOpenBackup,
  onOpenStorageHealth,
}) => {
  const [draftExamName, setDraftExamName] = useState(rotationFocus.examName ?? '');
  const [draftExamDate, setDraftExamDate] = useState(rotationFocus.examDateIso ?? '');
  const [examSavedNotice, setExamSavedNotice] = useState(false);
  const [draftConceptTitle, setDraftConceptTitle] = useState('');
  const [draftConceptAliases, setDraftConceptAliases] = useState('');
  const [conceptError, setConceptError] = useState<string | null>(null);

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

  const rotationTagGroups = useMemo(
    () => getGroupedRotationTags(books),
    [books]
  );

  const daysUntilExam = useMemo(
    () => getDaysUntilExam(rotationFocus.examDateIso),
    [rotationFocus.examDateIso]
  );

  if (!open) return null;

  const handleSaveExam = (e: React.FormEvent) => {
    e.preventDefault();
    onChangeRotationFocus({
      ...rotationFocus,
      examName: draftExamName.trim() || undefined,
      examDateIso: draftExamDate.trim() || undefined,
    });
    setExamSavedNotice(true);
    window.setTimeout(() => setExamSavedNotice(false), 1800);
  };

  const handleClearExam = () => {
    setDraftExamName('');
    setDraftExamDate('');
    onChangeRotationFocus({
      ...rotationFocus,
      examName: undefined,
      examDateIso: undefined,
    });
  };

  const handleAddCustomConcept = (e: React.FormEvent) => {
    e.preventDefault();
    if (!onChangeUserConceptAliases) return;
    const entry = createUserConceptAliasEntry(draftConceptTitle, draftConceptAliases);
    if (!entry) {
      setConceptError('Enter at least 2 characters for the clinical term.');
      return;
    }
    setConceptError(null);
    onChangeUserConceptAliases([entry, ...userConceptAliases]);
    setDraftConceptTitle('');
    setDraftConceptAliases('');
  };

  const handleRemoveCustomConcept = (id: string) => {
    if (!onChangeUserConceptAliases) return;
    onChangeUserConceptAliases(userConceptAliases.filter((c) => c.id !== id));
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="workspace-preferences-title"
      data-testid="preferences-drawer"
      className="fixed inset-0 z-50 flex items-end md:items-stretch md:justify-end bg-black/50 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full md:max-w-md max-h-[88vh] md:max-h-none md:h-full flex flex-col rounded-t-3xl md:rounded-none md:rounded-l-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border-t md:border-t-0 md:border-l border-slate-200 dark:border-[#232B35] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white shadow-2xl overflow-hidden pb-safe">
        {/* Mobile Sheet Grab Handle */}
        <div className="md:hidden pt-2.5 pb-1 flex justify-center shrink-0" aria-hidden="true">
          <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 eink:bg-black eink-dark:bg-white" />
        </div>

        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200/80 dark:border-[#1E252D] eink:border-black eink-dark:border-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <SlidersHorizontal
              className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <h2
                id="workspace-preferences-title"
                className="font-display text-base sm:text-lg font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white truncate"
              >
                Workspace &amp; Comfort
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 truncate">
                Display, ergonomics, study focus &amp; offline data
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close workspace preferences"
            data-testid="preferences-drawer-close"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1E2630] shrink-0"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-6">
          {/* 1. Display Mode */}
          <section aria-labelledby="pref-display-heading" className="space-y-2.5">
            <h3
              id="pref-display-heading"
              className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
            >
              Display Mode
            </h3>
            <div
              role="radiogroup"
              aria-label="Display mode"
              data-testid="display-theme-switcher"
              className="grid grid-cols-2 gap-2"
            >
              {(
                [
                  { id: 'light', label: 'Daylight', sub: 'Calm paper', Icon: Sun },
                  { id: 'dark', label: 'Night Call', sub: 'Low-glare OLED', Icon: Moon },
                  { id: 'eink', label: 'E-Ink Paper', sub: 'High-contrast mono', Icon: FileText },
                  { id: 'eink-dark', label: 'E-Ink Dark', sub: 'Inverted mono', Icon: Contrast },
                ] as const
              ).map(({ id, label, sub, Icon }) => {
                const active = displayTheme === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-testid={`theme-btn-${id}`}
                    onClick={() => onChangeDisplayTheme(id)}
                    className={`min-h-[52px] px-3 py-2 rounded-xl border text-left flex items-center gap-2.5 transition-colors ${
                      active
                        ? 'border-[#1E4D45] dark:border-[#4DA897] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white bg-[#1E4D45]/[0.07] dark:bg-[#4DA897]/15 eink:bg-black eink-dark:bg-white text-[#14191F] dark:text-white eink:text-white eink-dark:text-black'
                        : 'border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#192029]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span className="min-w-0">
                      <span className="block text-xs font-semibold truncate">{label}</span>
                      <span className="block text-[10px] opacity-75 truncate">{sub}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 2. Accessibility & Ergonomics */}
          <section
            aria-labelledby="pref-ergonomics-heading"
            className="pt-5 border-t border-slate-200/80 dark:border-[#1E252D] eink:border-black eink-dark:border-white space-y-4"
          >
            <h3
              id="pref-ergonomics-heading"
              className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
            >
              Accessibility &amp; Ergonomics
            </h3>

            {/* UI Text Scale */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Type className="w-3.5 h-3.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white" aria-hidden="true" />
                  <span>UI Comfort Size</span>
                </span>
                <span className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                  {UI_TEXT_SCALE_OPTIONS.find((o) => o.id === uiTextScale)?.percent ?? 100}%
                </span>
              </div>
              <div
                role="radiogroup"
                aria-label="Interface text size"
                data-testid="ui-scale-switcher"
                className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white"
              >
                {UI_TEXT_SCALE_OPTIONS.map((opt) => {
                  const active = uiTextScale === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-testid={`ui-scale-${opt.id}`}
                      onClick={() => onChangeUiTextScale(opt.id)}
                      className={`min-h-[40px] px-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-[#14191F] dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Reader Handedness */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Hand className="w-3.5 h-3.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white" aria-hidden="true" />
                  <span>Reader Thumb Dock</span>
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                  Mirrors bottom tools
                </span>
              </div>
              <div
                role="radiogroup"
                aria-label="Reader thumb dock handedness"
                data-testid="reader-handedness-switcher"
                className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white"
              >
                {(
                  [
                    { id: 'right', label: 'Right-Handed' },
                    { id: 'left', label: 'Left-Handed' },
                  ] as const
                ).map((opt) => {
                  const active = readerHandedness === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-testid={`reader-handedness-${opt.id}`}
                      onClick={() => onChangeReaderHandedness(opt.id)}
                      className={`min-h-[40px] px-2.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-[#14191F] dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {/* 3. Rotation Focus & Exam Countdown */}
          <section
            aria-labelledby="pref-focus-heading"
            className="pt-5 border-t border-slate-200/80 dark:border-[#1E252D] eink:border-black eink-dark:border-white space-y-3.5"
          >
            <h3
              id="pref-focus-heading"
              className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
            >
              Study Focus &amp; Exam Target
            </h3>

            <div className="space-y-1.5">
              <label
                htmlFor="pref-rotation-select"
                className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white"
              >
                <Tag className="w-3.5 h-3.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white" aria-hidden="true" />
                <span>Active Rotation Filter</span>
              </label>
              <select
                id="pref-rotation-select"
                data-testid="rotation-focus-select"
                value={rotationFocus.activeTag ?? ''}
                onChange={(e) =>
                  onChangeRotationFocus({
                    ...rotationFocus,
                    activeTag: e.target.value ? e.target.value : null,
                  })
                }
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-xs sm:text-sm text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white"
              >
                <option value="">All Rotations</option>
                {rotationTagGroups.map((group) => (
                  <optgroup key={group.id} label={group.label}>
                    {group.tags.map((tag) => (
                      <option key={tag} value={tag}>
                        {tag}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>

            <form onSubmit={handleSaveExam} className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Calendar className="w-3.5 h-3.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white" aria-hidden="true" />
                  <span>Target Exam Countdown</span>
                </span>
                {daysUntilExam !== null && (
                  <span className="font-mono-num text-[11px] font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
                    {daysUntilExam > 0
                      ? `${daysUntilExam}d left`
                      : daysUntilExam === 0
                      ? 'Today'
                      : `${Math.abs(daysUntilExam)}d ago`}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  aria-label="Exam or rotation name"
                  value={draftExamName}
                  onChange={(e) => setDraftExamName(e.target.value)}
                  placeholder="e.g. ABA Advanced"
                  className="w-full min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-xs text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white"
                />
                <input
                  type="date"
                  aria-label="Exam date"
                  value={draftExamDate}
                  onChange={(e) => setDraftExamDate(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-xs font-mono-num text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
                  {examSavedNotice ? 'Exam target saved.' : ''}
                </span>
                <div className="flex items-center gap-2">
                  {(rotationFocus.examName || rotationFocus.examDateIso) && (
                    <button
                      type="button"
                      onClick={handleClearExam}
                      className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white"
                    >
                      Clear
                    </button>
                  )}
                  <button
                    type="submit"
                    data-testid="pref-save-exam-btn"
                    className="min-h-[40px] px-4 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold"
                  >
                    Save Target
                  </button>
                </div>
              </div>
            </form>
          </section>

          {/* 4. Custom Clinical Terms & Specialty Aliases */}
          {onChangeUserConceptAliases && (
            <section
              aria-labelledby="pref-custom-concepts-heading"
              className="pt-5 border-t border-slate-200/80 dark:border-[#1E252D] eink:border-black eink-dark:border-white space-y-3"
            >
              <div className="space-y-1">
                <h3
                  id="pref-custom-concepts-heading"
                  className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
                >
                  <BookOpen
                    className="w-3.5 h-3.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
                    aria-hidden="true"
                  />
                  <span>Custom Clinical Terms &amp; Aliases</span>
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 leading-relaxed">
                  Add specialty drugs, syndromes, or abbreviations so offline search, autocomplete, and Concept Dossier link aliases automatically.
                </p>
              </div>

              <form onSubmit={handleAddCustomConcept} className="space-y-2">
                <input
                  type="text"
                  data-testid="pref-custom-concept-title"
                  aria-label="Clinical term or drug name"
                  value={draftConceptTitle}
                  onChange={(e) => {
                    setDraftConceptTitle(e.target.value);
                    if (conceptError) setConceptError(null);
                  }}
                  placeholder="Term (e.g. Diabetic Ketoacidosis, Tranexamic Acid)"
                  className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-xs text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white"
                />
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    data-testid="pref-custom-concept-aliases"
                    aria-label="Comma-separated aliases or abbreviations"
                    value={draftConceptAliases}
                    onChange={(e) => setDraftConceptAliases(e.target.value)}
                    placeholder="Aliases (e.g. DKA, ketoacidosis, TXA)"
                    className="flex-1 min-w-0 min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-xs text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white"
                  />
                  <button
                    type="submit"
                    data-testid="pref-add-custom-concept-btn"
                    className="inline-flex items-center gap-1 min-h-[42px] px-3.5 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Add</span>
                  </button>
                </div>
                {conceptError && (
                  <p className="text-[11px] text-rose-600 dark:text-rose-400 eink:text-black eink-dark:text-white">
                    {conceptError}
                  </p>
                )}
              </form>

              {userConceptAliases.length > 0 && (
                <ul className="space-y-1.5" aria-label="Saved custom clinical terms">
                  {userConceptAliases.map((item) => (
                    <li
                      key={item.id}
                      data-testid="pref-custom-concept-item"
                      className="px-3 py-2 rounded-xl border border-slate-200/85 dark:border-[#232B35] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-slate-50/60 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                          {item.title}
                        </p>
                        {item.aliases.length > 0 && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                            {item.aliases.join(' · ')}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        aria-label={`Remove custom term ${item.title}`}
                        onClick={() => handleRemoveCustomConcept(item.id)}
                        className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 eink:text-black eink-dark:text-white shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {/* 5. Data, Backups & Optional AI Status */}
          <section
            aria-labelledby="pref-data-heading"
            className="pt-5 border-t border-slate-200/80 dark:border-[#1E252D] eink:border-black eink-dark:border-white space-y-2.5"
          >
            <h3
              id="pref-data-heading"
              className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
            >
              Offline Data &amp; Search Index
            </h3>

            <button
              type="button"
              data-testid="pref-open-backup-btn"
              onClick={() => {
                onClose();
                onOpenBackup();
              }}
              className="w-full min-h-[52px] px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black hover:bg-slate-50 dark:hover:bg-[#192029] flex items-center justify-between gap-3 text-left transition-colors"
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Database
                  className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
                  aria-hidden="true"
                />
                <span className="min-w-0">
                  <span className="block text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                    Backup, Sync &amp; Index Archives
                  </span>
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                    Export workspace, sync packages &amp; portable .vade-index.gz
                  </span>
                </span>
              </span>
              {autoBackupDue && (
                <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 eink:text-black eink-dark:text-white shrink-0">
                  Due
                </span>
              )}
            </button>

            <button
              type="button"
              data-testid="pref-open-health-btn"
              onClick={() => {
                onClose();
                onOpenStorageHealth();
              }}
              className="w-full min-h-[48px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black hover:bg-slate-50 dark:hover:bg-[#192029] flex items-center gap-2.5 text-left transition-colors"
            >
              <ShieldCheck
                className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
                aria-hidden="true"
              />
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                  Storage Health &amp; Hybrid Search Engine
                </span>
                <span className="block text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                  BM25 / SQLite FTS5 indexing, PDF relinking &amp; quota
                </span>
              </span>
            </button>

            {/* Quiet Optional AI Helper Status */}
            <div
              data-testid="pref-ai-status"
              className="pt-2 flex items-start gap-2 text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300"
            >
              <Sparkles
                className="w-3.5 h-3.5 mt-0.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
                aria-hidden="true"
              />
              <p className="leading-relaxed">
                100% Offline-First Mode: Zero external AI keys required. All passage extraction, BM25 / SQLite FTS5 search, Concept Dossiers, and Smart Cloze run locally on-device.
              </p>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
