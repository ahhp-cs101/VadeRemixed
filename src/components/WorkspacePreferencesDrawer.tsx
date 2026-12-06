import React, { useRef } from 'react';
import {
  Contrast,
  Database,
  FileText,
  FolderOpen,
  Hand,
  Moon,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Type,
  X,
} from 'lucide-react';
import type { DisplayTheme } from '../types/vade';
import { useBackHandler } from '../lib/backNavigation';
import { useDialogFocus } from '../lib/focusManagement';
import { useScrollLock } from '../lib/scrollLock';
import {
  UI_TEXT_SCALE_OPTIONS,
  type ReaderHandedness,
  type UiTextScale,
} from '../lib/ergonomicsPreferences';

interface WorkspacePreferencesDrawerProps {
  open: boolean;
  onClose: () => void;
  displayTheme: DisplayTheme;
  onChangeDisplayTheme: (theme: DisplayTheme) => void;
  uiTextScale: UiTextScale;
  onChangeUiTextScale: (scale: UiTextScale) => void;
  readerHandedness: ReaderHandedness;
  onChangeReaderHandedness: (handedness: ReaderHandedness) => void;
  autoBackupDue: boolean;
  onOpenBackup: () => void;
  onOpenStorageHealth: () => void;
  onOpenSetup?: () => void;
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
  autoBackupDue,
  onOpenBackup,
  onOpenStorageHealth,
  onOpenSetup,
}) => {
  const drawerRef = useRef<HTMLDivElement>(null);
  useScrollLock(open);
  useDialogFocus(open, { containerRef: drawerRef });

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

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="workspace-preferences-title"
      data-testid="preferences-drawer"
      className="fixed inset-0 z-50 flex items-end md:items-stretch md:justify-end bg-black/50 backdrop-blur-xs overscroll-none vade-backdrop-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={drawerRef}
        className="w-full md:max-w-md max-h-[88vh] md:max-h-none md:h-full flex flex-col rounded-t-3xl md:rounded-tr-none md:rounded-l-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border-t md:border-t-0 md:border-l border-slate-200 dark:border-[#232B35] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white shadow-2xl overflow-hidden pb-safe vade-sheet-up md:vade-drawer-right"
      >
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
                Display &amp; Settings
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 truncate">
                Themes, reading ergonomics &amp; backups
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close display and settings"
            data-testid="preferences-drawer-close"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1E2630] shrink-0"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div
          data-vade-scroll-container="true"
          className="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-6"
        >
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

          {/* 2. Reading Ergonomics */}
          <section
            aria-labelledby="pref-ergonomics-heading"
            className="pt-5 border-t border-slate-200/80 dark:border-[#1E252D] eink:border-black eink-dark:border-white space-y-4"
          >
            <h3
              id="pref-ergonomics-heading"
              className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
            >
              Reading Ergonomics
            </h3>

            {/* UI Text Scale */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Type
                    className="w-3.5 h-3.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
                    aria-hidden="true"
                  />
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
                      className={`min-h-[40px] px-2 rounded-xl text-xs font-medium transition-colors whitespace-nowrap ${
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
                  <Hand
                    className="w-3.5 h-3.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
                    aria-hidden="true"
                  />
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
                      className={`min-h-[40px] px-2.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap ${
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

          {/* 3. Backups & Search Index */}
          <section
            aria-labelledby="pref-data-heading"
            className="pt-5 border-t border-slate-200/80 dark:border-[#1E252D] eink:border-black eink-dark:border-white space-y-2.5"
          >
            <h3
              id="pref-data-heading"
              className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
            >
              Offline Data &amp; Search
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
                    Backup &amp; Restore
                  </span>
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                    Export notes, highlights, flashcards &amp; scheduled backups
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
                  Search Index &amp; Storage
                </span>
                <span className="block text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                  Full-text indexing, PDF relinking &amp; local storage cleanup
                </span>
              </span>
            </button>

            {onOpenSetup && (
              <button
                type="button"
                data-testid="pref-open-setup-btn"
                onClick={() => {
                  onClose();
                  onOpenSetup();
                }}
                className="w-full min-h-[48px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black hover:bg-slate-50 dark:hover:bg-[#192029] flex items-center gap-2.5 text-left transition-colors"
              >
                <FolderOpen
                  className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
                  aria-hidden="true"
                />
                <span className="min-w-0">
                  <span className="block text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                    Setup &amp; Folder Permissions
                  </span>
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                    Persistent storage, textbook folder, alerts &amp; initial restore
                  </span>
                </span>
              </button>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
