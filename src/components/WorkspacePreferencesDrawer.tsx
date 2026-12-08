import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Contrast,
  Database,
  Download,
  FileText,
  FolderOpen,
  Hand,
  Moon,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Sun,
  Trash2,
  Type,
  Volume2,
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
import {
  SPEECH_PITCH_OPTIONS,
  SPEECH_RATE_OPTIONS,
  loadSpeechPreferences,
  saveSpeechPreferences,
  type CustomPronunciationRule,
  type SpeechPreferences,
} from '../lib/speechPreferences';
import { normalizeClinicalTextForSpeech } from '../lib/clinicalSpeechNormalizer';
import {
  getDeviceSpeechCapabilities,
  installAndroidTtsVoiceData,
  openAndroidTtsSettings,
  speakClinicalPassage,
  stopAllActiveVadeSpeech,
  switchAndroidTtsEngine,
  type DeviceSpeechCapabilities,
  type SpeechSessionHandle,
} from '../lib/hybridSpeechEngine';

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
  speechPreferences?: SpeechPreferences;
  onChangeSpeechPreferences?: (
    next: SpeechPreferences | ((prev: SpeechPreferences) => SpeechPreferences)
  ) => void;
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
  speechPreferences,
  onChangeSpeechPreferences,
  onOpenBackup,
  onOpenStorageHealth,
  onOpenSetup,
}) => {
  const drawerRef = useRef<HTMLDivElement>(null);
  const previewSessionRef = useRef<SpeechSessionHandle | null>(null);
  const previewNonceRef = useRef<number>(0);
  const [localSpeechPrefs, setLocalSpeechPrefs] = useState<SpeechPreferences>(() =>
    loadSpeechPreferences()
  );
  const [isPreviewingVoice, setIsPreviewingVoice] = useState(false);
  const [speechCaps, setSpeechCaps] = useState<DeviceSpeechCapabilities | null>(null);
  const [loadingSpeechCaps, setLoadingSpeechCaps] = useState(false);
  const [speechErrorNotice, setSpeechErrorNotice] = useState<string | null>(null);
  const [newRulePattern, setNewRulePattern] = useState('');
  const [newRuleSpoken, setNewRuleSpoken] = useState('');
  const [newRuleMatchCase, setNewRuleMatchCase] = useState(true);
  const [ruleError, setRuleError] = useState('');

  const activeSpeechPrefs = speechPreferences ?? localSpeechPrefs;

  const updateSpeechPrefs = (
    updater: SpeechPreferences | ((prev: SpeechPreferences) => SpeechPreferences)
  ) => {
    if (onChangeSpeechPreferences) {
      onChangeSpeechPreferences(updater);
    } else {
      setLocalSpeechPrefs((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        return saveSpeechPreferences(next);
      });
    }
  };

  const refreshDeviceSpeechCaps = async (overrideEngine?: string | null) => {
    setLoadingSpeechCaps(true);
    try {
      const caps = await getDeviceSpeechCapabilities(
        overrideEngine !== undefined ? overrideEngine : activeSpeechPrefs.androidEnginePackage
      );
      setSpeechCaps(caps);
      if (caps.available) {
        setSpeechErrorNotice(null);
      }
    } finally {
      setLoadingSpeechCaps(false);
    }
  };

  useEffect(() => {
    previewSessionRef.current?.updatePreferences(activeSpeechPrefs);
  }, [activeSpeechPrefs]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingSpeechCaps(true);
    void getDeviceSpeechCapabilities(activeSpeechPrefs.androidEnginePackage).then((caps) => {
      if (cancelled) return;
      setSpeechCaps(caps);
      setLoadingSpeechCaps(false);
    });
    const handleFocusRefresh = () => {
      if (cancelled) return;
      void getDeviceSpeechCapabilities(activeSpeechPrefs.androidEnginePackage).then((caps) => {
        if (cancelled) return;
        setSpeechCaps(caps);
      });
    };
    window.addEventListener('focus', handleFocusRefresh);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', handleFocusRefresh);
    };
  }, [open, activeSpeechPrefs.androidEnginePackage]);

  useEffect(() => {
    if (!open && previewSessionRef.current) {
      previewNonceRef.current += 1;
      previewSessionRef.current.stop();
      previewSessionRef.current = null;
      setIsPreviewingVoice(false);
    }
  }, [open]);

  useEffect(() => {
    return () => {
      previewNonceRef.current += 1;
      if (previewSessionRef.current) {
        previewSessionRef.current.stop();
        previewSessionRef.current = null;
      }
    };
  }, []);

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
        className="w-full md:max-w-md max-h-[88dvh] md:max-h-none md:h-full flex flex-col rounded-t-3xl md:rounded-tr-none md:rounded-l-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border-t md:border-t-0 md:border-l border-slate-200 dark:border-[#232B35] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white shadow-2xl overflow-hidden pb-safe vade-sheet-up md:vade-drawer-right"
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

          {/* 4. Voice & Read Aloud */}
          <section
            aria-labelledby="pref-voice-heading"
            className="pt-5 border-t border-slate-200/80 dark:border-[#1E252D] eink:border-black eink-dark:border-white space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h3
                id="pref-voice-heading"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
              >
                <Volume2
                  className="w-3.5 h-3.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
                  aria-hidden="true"
                />
                <span>Voice &amp; Read Aloud</span>
              </h3>
              <button
                type="button"
                data-testid="pref-voice-preview-btn"
                onClick={() => {
                  if (isPreviewingVoice) {
                    previewNonceRef.current += 1;
                    previewSessionRef.current?.stop();
                    previewSessionRef.current = null;
                    stopAllActiveVadeSpeech();
                    setIsPreviewingVoice(false);
                    return;
                  }
                  previewNonceRef.current += 1;
                  const runNonce = previewNonceRef.current;
                  previewSessionRef.current?.stop();
                  const sampleText =
                    newRulePattern.trim() && newRuleSpoken.trim()
                      ? `${newRulePattern.trim()}. Administer 0.5–1.5 mcg/kg/min IV q4h PRN.`
                      : 'Start norepinephrine at 0.5–1.5 mcg/kg/min IV q4h for refractory septic shock.';
                  setSpeechErrorNotice(null);
                  setIsPreviewingVoice(true);
                  previewSessionRef.current = speakClinicalPassage({
                    text: sampleText,
                    prefs: activeSpeechPrefs,
                    mediaContext: {
                      title: 'Vade Voice Preview',
                      subtitle: activeSpeechPrefs.voiceLabel || 'Offline Device Voice',
                    },
                    onUnavailable: (reason) => {
                      if (previewNonceRef.current !== runNonce) return;
                      previewSessionRef.current = null;
                      setIsPreviewingVoice(false);
                      setSpeechErrorNotice(reason);
                    },
                    onComplete: () => {
                      if (previewNonceRef.current !== runNonce) return;
                      previewSessionRef.current = null;
                      setIsPreviewingVoice(false);
                    },
                  });
                }}
                className="inline-flex items-center gap-1.5 min-h-[36px] px-2.5 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black text-[11px] font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#192029]"
              >
                {isPreviewingVoice ? (
                  <Square className="w-3 h-3 shrink-0" aria-hidden="true" />
                ) : (
                  <Volume2 className="w-3 h-3 shrink-0" aria-hidden="true" />
                )}
                <span>{isPreviewingVoice ? 'Stop Preview' : 'Test Voice'}</span>
              </button>
            </div>

            {/* Missing / Unavailable TTS Recovery Prompt */}
            {(speechErrorNotice || (speechCaps && !speechCaps.available)) && (
              <div
                role="alert"
                data-testid="speech-missing-data-alert"
                className="rounded-xl border border-amber-300/90 dark:border-amber-700/70 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-amber-50/80 dark:bg-amber-950/30 eink:bg-white eink-dark:bg-black p-3 space-y-2.5"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle
                    className="w-4 h-4 text-amber-700 dark:text-amber-400 eink:text-black eink-dark:text-white shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 space-y-1">
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                      Offline voice data needs attention
                    </p>
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 eink:text-neutral-800 eink-dark:text-neutral-200 leading-relaxed">
                      {speechErrorNotice ||
                        speechCaps?.missingDataReason ||
                        'No active offline speech voice was found on this device.'}
                    </p>
                  </div>
                </div>
                {speechCaps?.platform === 'android-native' && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      data-testid="pref-open-android-tts-settings-btn"
                      onClick={() => {
                        void openAndroidTtsSettings();
                      }}
                      className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-[11px] font-semibold whitespace-nowrap"
                    >
                      <Settings className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Open Android TTS Settings</span>
                    </button>
                    <button
                      type="button"
                      data-testid="pref-install-android-tts-data-btn"
                      onClick={() => {
                        void installAndroidTtsVoiceData();
                      }}
                      className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white text-[11px] font-semibold whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Install Voice Data</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Android TTS Engine Selector (Native Android only when engines are enumerated) */}
            {speechCaps?.platform === 'android-native' && speechCaps.engines.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                  <span className="font-medium">Android TTS Engine</span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                    On-device
                  </span>
                </div>
                <div
                  role="radiogroup"
                  aria-label="Android text-to-speech engine"
                  data-testid="android-tts-engine-selector"
                  className="grid grid-cols-1 gap-1.5"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={activeSpeechPrefs.androidEnginePackage === null}
                    data-testid="android-engine-system-default"
                    onClick={() => {
                      setLoadingSpeechCaps(true);
                      void switchAndroidTtsEngine(null).then((nextCaps) => {
                        setSpeechCaps(nextCaps);
                        setLoadingSpeechCaps(false);
                        setSpeechErrorNotice(nextCaps.available ? null : nextCaps.missingDataReason ?? null);
                        updateSpeechPrefs((prev) => {
                          const keepVoice = nextCaps.voices.some((v) => v.id === prev.voiceId);
                          return {
                            ...prev,
                            androidEnginePackage: null,
                            voiceId: keepVoice ? prev.voiceId : null,
                            voiceLabel: keepVoice ? prev.voiceLabel : null,
                          };
                        });
                      });
                    }}
                    className={`min-h-[44px] px-3 py-2 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors ${
                      activeSpeechPrefs.androidEnginePackage === null
                        ? 'border-[#1E4D45] dark:border-[#4DA897] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white bg-[#1E4D45]/[0.07] dark:bg-[#4DA897]/15 eink:bg-black eink-dark:bg-white text-[#14191F] dark:text-white eink:text-white eink-dark:text-black'
                        : 'border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#192029]'
                    }`}
                  >
                    <span className="text-xs font-semibold truncate">System Default Engine</span>
                    <span className="text-[11px] opacity-75 shrink-0">Auto</span>
                  </button>
                  {speechCaps.engines.map((eng) => {
                    const active = activeSpeechPrefs.androidEnginePackage === eng.packageName;
                    return (
                      <button
                        key={eng.packageName}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        data-testid={`android-engine-${eng.packageName}`}
                        onClick={() => {
                          setLoadingSpeechCaps(true);
                          void switchAndroidTtsEngine(eng.packageName).then((nextCaps) => {
                            setSpeechCaps(nextCaps);
                            setLoadingSpeechCaps(false);
                            setSpeechErrorNotice(
                              nextCaps.available ? null : nextCaps.missingDataReason ?? null
                            );
                            updateSpeechPrefs((prev) => {
                              const keepVoice = nextCaps.voices.some((v) => v.id === prev.voiceId);
                              return {
                                ...prev,
                                androidEnginePackage: eng.packageName,
                                voiceId: keepVoice ? prev.voiceId : null,
                                voiceLabel: keepVoice ? prev.voiceLabel : null,
                              };
                            });
                          });
                        }}
                        className={`min-h-[44px] px-3 py-2 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors ${
                          active
                            ? 'border-[#1E4D45] dark:border-[#4DA897] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white bg-[#1E4D45]/[0.07] dark:bg-[#4DA897]/15 eink:bg-black eink-dark:bg-white text-[#14191F] dark:text-white eink:text-white eink-dark:text-black'
                            : 'border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#192029]'
                        }`}
                      >
                        <span className="min-w-0">
                          <span className="block text-xs font-semibold truncate">{eng.label}</span>
                          <span className="block text-[10px] opacity-70 truncate">{eng.packageName}</span>
                        </span>
                        {eng.isDefault && (
                          <span className="text-[11px] opacity-75 shrink-0">Default</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Installed Device Voice Selector */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                  Installed Device Voice
                </span>
                <button
                  type="button"
                  data-testid="refresh-device-voices-btn"
                  onClick={() => {
                    void refreshDeviceSpeechCaps();
                  }}
                  disabled={loadingSpeechCaps}
                  className="inline-flex items-center gap-1 min-h-[36px] px-2 rounded-lg text-[11px] font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1E2630] disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3 h-3 shrink-0 ${loadingSpeechCaps ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{loadingSpeechCaps ? 'Checking' : 'Refresh'}</span>
                </button>
              </div>

              <div
                role="radiogroup"
                aria-label="Installed device voice selection"
                data-testid="device-voice-selector"
                className="max-h-56 overflow-y-auto overscroll-contain space-y-1.5 pr-0.5"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={activeSpeechPrefs.voiceId === null}
                  data-testid="device-voice-auto"
                  onClick={() =>
                    updateSpeechPrefs((prev) => ({
                      ...prev,
                      voiceId: null,
                      voiceLabel: null,
                    }))
                  }
                  className={`w-full min-h-[44px] px-3 py-2 rounded-xl border text-left transition-colors ${
                    activeSpeechPrefs.voiceId === null
                      ? 'border-[#1E4D45] dark:border-[#4DA897] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white bg-[#1E4D45]/[0.07] dark:bg-[#4DA897]/15 eink:bg-black eink-dark:bg-white text-[#14191F] dark:text-white eink:text-white eink-dark:text-black'
                      : 'border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#192029]'
                  }`}
                >
                  <span className="block text-xs font-semibold">System Auto (Best Offline Voice)</span>
                  <span className="block text-[10px] opacity-75 truncate">
                    Matches your device locale and falls back across installed offline packs
                  </span>
                </button>

                {(speechCaps?.voices ?? []).map((v) => {
                  const active = activeSpeechPrefs.voiceId === v.id;
                  const shortLabel = v.name.replace(/\s*\([^)]*\)\s*$/, '').trim() || v.name;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-testid={`device-voice-option-${v.id}`}
                      onClick={() =>
                        updateSpeechPrefs((prev) => ({
                          ...prev,
                          voiceId: v.id,
                          voiceLabel: shortLabel.slice(0, 40),
                        }))
                      }
                      className={`w-full min-h-[44px] px-3 py-2 rounded-xl border text-left transition-colors ${
                        active
                          ? 'border-[#1E4D45] dark:border-[#4DA897] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white bg-[#1E4D45]/[0.07] dark:bg-[#4DA897]/15 eink:bg-black eink-dark:bg-white text-[#14191F] dark:text-white eink:text-white eink-dark:text-black'
                          : 'border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#192029]'
                      }`}
                    >
                      <span className="block text-xs font-semibold truncate">{v.name}</span>
                      <span className="block text-[10px] opacity-75 truncate">
                        {v.lang} · {v.isOffline ? 'Offline' : 'System'}
                        {v.isDefault ? ' · Default' : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
              {speechCaps && speechCaps.supported && speechCaps.voices.length === 0 && speechCaps.available && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                  Using your system&apos;s default speech voice automatically.
                </p>
              )}
            </div>

            {/* Voice Pitch Control */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                <span className="font-medium">Voice Pitch</span>
                <span className="font-mono-num text-[11px]">{activeSpeechPrefs.pitch.toFixed(2)}×</span>
              </div>
              <div
                role="radiogroup"
                aria-label="Read aloud voice pitch"
                data-testid="speech-pitch-selector"
                className="grid grid-cols-6 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white"
              >
                {SPEECH_PITCH_OPTIONS.map((pitch) => {
                  const active = Math.abs(activeSpeechPrefs.pitch - pitch) < 0.03;
                  return (
                    <button
                      key={pitch}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-testid={`speech-pitch-${pitch}`}
                      onClick={() => updateSpeechPrefs((prev) => ({ ...prev, pitch }))}
                      className={`min-h-[38px] px-1 rounded-lg font-mono-num text-[11px] font-semibold transition-colors ${
                        active
                          ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-[#14191F] dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-900'
                      }`}
                    >
                      {pitch}×
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Playback Speed */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                <span className="font-medium">Default Read Speed</span>
                <span className="font-mono-num text-[11px]">{activeSpeechPrefs.rate.toFixed(2)}×</span>
              </div>
              <div
                role="radiogroup"
                aria-label="Read aloud playback speed"
                className="grid grid-cols-6 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white"
              >
                {SPEECH_RATE_OPTIONS.map((rate) => {
                  const active = Math.abs(activeSpeechPrefs.rate - rate) < 0.03;
                  return (
                    <button
                      key={rate}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => updateSpeechPrefs((prev) => ({ ...prev, rate }))}
                      className={`min-h-[38px] px-1 rounded-lg font-mono-num text-[11px] font-semibold transition-colors ${
                        active
                          ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-[#14191F] dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-900'
                      }`}
                    >
                      {rate}×
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Behavior Toggles */}
            <div className="space-y-2">
              {(
                [
                  {
                    key: 'expandClinicalNotation' as const,
                    label: 'Expand clinical abbreviations & dosing',
                    sub: 'Reads mcg/kg/min, q4h, 0.5–1.5, and labs naturally',
                  },
                  {
                    key: 'autoAdvancePages' as const,
                    label: 'Auto-advance textbook pages',
                    sub: 'Turns pages cleanly during hands-free listening',
                  },
                  {
                    key: 'autoReadReviewCards' as const,
                    label: 'Auto-read Spaced Recall prompts',
                    sub: 'Speaks front prompt when a flashcard appears (clozes stay hidden)',
                  },
                ] as const
              ).map((item) => {
                const enabled = activeSpeechPrefs[item.key];
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    data-testid={`speech-toggle-${item.key}`}
                    onClick={() =>
                      updateSpeechPrefs((prev) => ({
                        ...prev,
                        [item.key]: !prev[item.key],
                      }))
                    }
                    className="w-full min-h-[48px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black hover:bg-slate-50 dark:hover:bg-[#192029] flex items-center justify-between gap-3 text-left transition-colors"
                  >
                    <span className="min-w-0">
                      <span className="block text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                        {item.label}
                      </span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                        {item.sub}
                      </span>
                    </span>
                    <span
                      aria-hidden="true"
                      className={`shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-semibold ${
                        enabled
                          ? 'bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black'
                          : 'bg-slate-100 dark:bg-[#1D252F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#2B3542] eink:border-black eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white'
                      }`}
                    >
                      {enabled ? 'On' : 'Off'}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Custom Pronunciation Dictionary */}
            <div className="pt-2 space-y-2.5">
              <div>
                <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                  Custom Pronunciation Dictionary
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                  Teach Vade institution-specific acronyms, trials, or drug names. Synced inside workspace backups.
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black p-3 space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={newRulePattern}
                    onChange={(e) => {
                      setNewRulePattern(e.target.value);
                      setRuleError('');
                    }}
                    placeholder="Written term (e.g. ROTEM)"
                    aria-label="Written clinical term"
                    data-testid="custom-pron-pattern-input"
                    className="min-h-[40px] rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black px-3 text-xs text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white focus:outline-hidden"
                  />
                  <input
                    type="text"
                    value={newRuleSpoken}
                    onChange={(e) => {
                      setNewRuleSpoken(e.target.value);
                      setRuleError('');
                    }}
                    placeholder="Spoken as (e.g. row-tem)"
                    aria-label="Spoken pronunciation"
                    data-testid="custom-pron-spoken-input"
                    className="min-h-[40px] rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black px-3 text-xs text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white focus:outline-hidden"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setNewRuleMatchCase((v) => !v)}
                    aria-pressed={newRuleMatchCase}
                    className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-[11px] font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white"
                  >
                    {newRuleMatchCase ? 'Case-sensitive: On' : 'Case-sensitive: Off'}
                  </button>
                  <div className="flex items-center gap-1.5">
                    {newRulePattern.trim() && newRuleSpoken.trim() && (
                      <button
                        type="button"
                        onClick={() => {
                          previewNonceRef.current += 1;
                          const runNonce = previewNonceRef.current;
                          previewSessionRef.current?.stop();
                          const tempRule: CustomPronunciationRule = {
                            id: 'preview',
                            pattern: newRulePattern.trim(),
                            spoken: newRuleSpoken.trim(),
                            matchCase: newRuleMatchCase,
                            wholeWord: true,
                          };
                          const normalized = normalizeClinicalTextForSpeech(
                            newRulePattern.trim(),
                            {
                              expandClinicalNotation: activeSpeechPrefs.expandClinicalNotation,
                              customRules: [tempRule, ...activeSpeechPrefs.customPronunciations],
                            }
                          );
                          setIsPreviewingVoice(true);
                          previewSessionRef.current = speakClinicalPassage({
                            text: normalized || newRuleSpoken.trim(),
                            prefs: {
                              ...activeSpeechPrefs,
                              customPronunciations: [
                                tempRule,
                                ...activeSpeechPrefs.customPronunciations,
                              ],
                            },
                            onComplete: () => {
                              if (previewNonceRef.current !== runNonce) return;
                              previewSessionRef.current = null;
                              setIsPreviewingVoice(false);
                            },
                          });
                        }}
                        className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-[11px] font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
                      >
                        Hear
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="custom-pron-add-btn"
                      onClick={() => {
                        const pattern = newRulePattern.trim();
                        const spoken = newRuleSpoken.trim();
                        if (!pattern || !spoken) {
                          setRuleError('Enter both a written term and how it should sound.');
                          return;
                        }
                        const id = `pron_${Date.now().toString(36)}_${Math.random()
                          .toString(36)
                          .slice(2, 6)}`;
                        updateSpeechPrefs((prev) => ({
                          ...prev,
                          customPronunciations: [
                            {
                              id,
                              pattern,
                              spoken,
                              matchCase: newRuleMatchCase,
                              wholeWord: true,
                            },
                            ...prev.customPronunciations.filter(
                              (r) =>
                                !(
                                  (newRuleMatchCase ? r.pattern : r.pattern.toLowerCase()) ===
                                  (newRuleMatchCase ? pattern : pattern.toLowerCase())
                                )
                            ),
                          ],
                        }));
                        setNewRulePattern('');
                        setNewRuleSpoken('');
                        setRuleError('');
                      }}
                      className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-lg bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-[11px] font-semibold"
                    >
                      <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Add Rule</span>
                    </button>
                  </div>
                </div>
                {ruleError && (
                  <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400 eink:text-black eink-dark:text-white">
                    {ruleError}
                  </p>
                )}
              </div>

              {activeSpeechPrefs.customPronunciations.length > 0 && (
                <div className="divide-y divide-slate-200/80 dark:divide-[#1E252D] eink:divide-black eink-dark:divide-white rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white overflow-hidden">
                  {activeSpeechPrefs.customPronunciations.map((rule) => (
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
                        aria-label={`Remove pronunciation rule for ${rule.pattern}`}
                        onClick={() =>
                          updateSpeechPrefs((prev) => ({
                            ...prev,
                            customPronunciations: prev.customPronunciations.filter(
                              (item) => item.id !== rule.id
                            ),
                          }))
                        }
                        className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 eink:text-black eink-dark:text-white shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
