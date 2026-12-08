import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Bell,
  BookOpen,
  Check,
  CheckCircle2,
  Contrast,
  Database,
  FilePlus2,
  FileText,
  FolderOpen,
  FolderSearch,
  FolderSync,
  HardDrive,
  Moon,
  SearchCheck,
  Square,
  Sun,
  Upload,
} from 'lucide-react';
import type {
  AutoBackupFrequency,
  AutoBackupSettings,
  DisplayTheme,
  PdfAnnotation,
  StudyCard,
  TextbookMeta,
} from '../types/vade';
import type { RelinkCandidateFile } from '../lib/batchRelink';
import { getAppIconSrc } from '../lib/displayTheme';
import {
  getNotificationPermissionStatus,
  requestStudyNotificationPermission,
  type NotificationPermissionStatus,
} from '../lib/firstRunSetup';
import {
  parseAndValidateVadeBackup,
  readFileAsUtf8Text,
  type RestoreMode,
  type VadeBackupPayload,
} from '../lib/backupRestore';
import {
  matchIndexBackupBooksToLibrary,
  parseIndexBackupInput,
  type IndexRestoreMode,
  type VadeIndexBackupPayload,
} from '../lib/searchIndexBackup';
import { formatFileSize } from '../lib/topicEngine';
import {
  isNativeAndroid,
  isUserCancelledSafError,
  pickBackupBytesViaNativeSaf,
} from '../lib/nativeSafBridge';
import type {
  RestoreBackupResult,
  RestoreIndexBackupResult,
} from './BackupRestoreModal';

interface FirstRunSetupViewProps {
  displayTheme: DisplayTheme;
  onChangeDisplayTheme: (theme: DisplayTheme) => void;
  books: TextbookMeta[];
  annotations: PdfAnnotation[];
  cards: StudyCard[];
  missingPdfBookIds: Set<string>;
  indexedCountsByBook: Record<string, number>;
  storageInfo: { persisted: boolean; usageBytes?: number; quotaBytes?: number };
  savedTextbookFolderName: string | null;
  autoBackupSettings: AutoBackupSettings;
  importingStatus: string | null;
  onGrantPersistentStorage: () => Promise<{
    persisted: boolean;
    usageBytes?: number;
    quotaBytes?: number;
  }>;
  onGrantAndScanTextbookFolder: () => Promise<{
    cancelled?: boolean;
    folderName: string;
    candidates: RelinkCandidateFile[];
    autoRelinkedCount: number;
    message: string;
  }>;
  onImportFolderCandidates: (
    candidates: RelinkCandidateFile[]
  ) => Promise<{ importedCount: number }>;
  onImportIndividualFiles: (files: FileList | File[]) => Promise<number> | void;
  onNativeImportIndividual?: () => Promise<number> | void;
  onAutoRelinkMissingPdfs: (
    mode?: 'saved_or_pick' | 'pick_new'
  ) => Promise<{ matchedCount: number; unmatchedCount: number; message: string }>;
  onRestoreBackup: (
    payload: VadeBackupPayload,
    mode: RestoreMode
  ) => Promise<RestoreBackupResult>;
  onRestoreIndexBackup: (
    payload: VadeIndexBackupPayload,
    mode: IndexRestoreMode
  ) => Promise<RestoreIndexBackupResult>;
  onPickAutoBackupFolder: () => Promise<{ ok: boolean; message: string }>;
  onChangeAutoBackupSettings: (next: AutoBackupSettings) => void;
  onCompleteSetup: (destination?: 'today' | 'library') => void;
}

const THEME_OPTIONS: {
  id: DisplayTheme;
  label: string;
  Icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
}[] = [
  { id: 'light', label: 'Daylight', Icon: Sun },
  { id: 'dark', label: 'Night Call', Icon: Moon },
  { id: 'eink', label: 'E-Ink', Icon: FileText },
  { id: 'eink-dark', label: 'E-Ink Dark', Icon: Contrast },
];

const FREQUENCY_OPTIONS: { id: AutoBackupFrequency; label: string }[] = [
  { id: 'session', label: 'After sessions' },
  { id: 'daily', label: 'Daily' },
  { id: 'weekly', label: 'Weekly' },
];

function isGzipHeaderBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export const FirstRunSetupView: React.FC<FirstRunSetupViewProps> = ({
  displayTheme,
  onChangeDisplayTheme,
  books,
  annotations,
  cards,
  missingPdfBookIds,
  indexedCountsByBook,
  storageInfo,
  savedTextbookFolderName,
  autoBackupSettings,
  importingStatus,
  onGrantPersistentStorage,
  onGrantAndScanTextbookFolder,
  onImportFolderCandidates,
  onImportIndividualFiles,
  onNativeImportIndividual,
  onAutoRelinkMissingPdfs,
  onRestoreBackup,
  onRestoreIndexBackup,
  onPickAutoBackupFolder,
  onChangeAutoBackupSettings,
  onCompleteSetup,
}) => {
  const pdfFileInputRef = useRef<HTMLInputElement>(null);
  const backupFileInputRef = useRef<HTMLInputElement>(null);
  const indexFileInputRef = useRef<HTMLInputElement>(null);

  const [notificationStatus, setNotificationStatus] = useState<NotificationPermissionStatus>(
    () => getNotificationPermissionStatus()
  );
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  const [discoveredFolderName, setDiscoveredFolderName] = useState<string | null>(null);
  const [discoveredCandidates, setDiscoveredCandidates] = useState<RelinkCandidateFile[]>([]);
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<Set<string>>(
    () => new Set()
  );

  const [pendingBackupPayload, setPendingBackupPayload] = useState<VadeBackupPayload | null>(
    null
  );
  const [pendingBackupFileName, setPendingBackupFileName] = useState('');
  const [restoreMode, setRestoreMode] = useState<RestoreMode>('replace');

  const [pendingIndexPayload, setPendingIndexPayload] =
    useState<VadeIndexBackupPayload | null>(null);
  const [pendingIndexFileName, setPendingIndexFileName] = useState('');
  const [indexRestoreMode, setIndexRestoreMode] = useState<IndexRestoreMode>('merge');

  const existingBookSignatureSet = useMemo(() => {
    const keys = new Set<string>();
    for (const b of books) {
      keys.add(`${b.fileName.toLowerCase()}::${b.fileSizeBytes}`);
      if (b.nativeSafUri) keys.add(b.nativeSafUri);
    }
    return keys;
  }, [books]);

  const unimportedDiscoveredCandidates = useMemo(
    () =>
      discoveredCandidates.filter((c) => {
        if (c.uri && existingBookSignatureSet.has(c.uri)) return false;
        if (existingBookSignatureSet.has(`${c.fileName.toLowerCase()}::${c.fileSizeBytes}`)) {
          return false;
        }
        return true;
      }),
    [discoveredCandidates, existingBookSignatureSet]
  );

  const totalIndexedPages = useMemo(
    () => Object.values(indexedCountsByBook).reduce((sum, count) => sum + count, 0),
    [indexedCountsByBook]
  );

  const pendingIndexPlan = useMemo(() => {
    if (!pendingIndexPayload) return null;
    return matchIndexBackupBooksToLibrary(pendingIndexPayload.books, books);
  }, [pendingIndexPayload, books]);

  const bundledIndexPages =
    pendingBackupPayload?.searchIndex?.reduce((sum, b) => sum + b.pages.length, 0) ?? 0;

  const isBusy = Boolean(busyAction || importingStatus);

  const handleGrantStorage = async () => {
    setBusyAction('storage');
    setFeedback(null);
    try {
      const info = await onGrantPersistentStorage();
      setFeedback({
        tone: info.persisted ? 'success' : 'info',
        message: info.persisted
          ? 'Persistent offline storage granted. Your textbooks and notes are protected from automatic eviction.'
          : 'Browser currently uses standard quota. Importing PDFs or installing Vade to your Home Screen upgrades persistence automatically.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleGrantNotifications = async () => {
    setBusyAction('notifications');
    setFeedback(null);
    try {
      const next = await requestStudyNotificationPermission();
      setNotificationStatus(next);
      setFeedback({
        tone: next === 'granted' ? 'success' : 'info',
        message:
          next === 'granted'
            ? 'Study reminder notifications enabled.'
            : next === 'denied'
              ? 'Notifications are blocked in browser or device settings. You can still review due cards anytime inside Vade.'
              : 'Notification permission remains unchanged.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleScanTextbookFolder = async () => {
    setBusyAction('folder');
    setFeedback(null);
    try {
      const res = await onGrantAndScanTextbookFolder();
      if (res.cancelled) return;
      setDiscoveredFolderName(res.folderName || savedTextbookFolderName);
      setDiscoveredCandidates(res.candidates);
      const nextSelected = new Set<string>();
      for (const c of res.candidates) {
        const alreadyInLibrary =
          (c.uri && existingBookSignatureSet.has(c.uri)) ||
          existingBookSignatureSet.has(`${c.fileName.toLowerCase()}::${c.fileSizeBytes}`);
        if (!alreadyInLibrary) nextSelected.add(c.id);
      }
      setSelectedCandidateIds(nextSelected);
      setFeedback({
        tone: res.candidates.length > 0 || res.autoRelinkedCount > 0 ? 'success' : 'info',
        message: res.message,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleCandidate = (id: string) => {
    setSelectedCandidateIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleImportSelectedFromFolder = async () => {
    const selected = unimportedDiscoveredCandidates.filter((c) =>
      selectedCandidateIds.has(c.id)
    );
    if (selected.length === 0) return;
    setBusyAction('import-folder');
    setFeedback(null);
    try {
      const res = await onImportFolderCandidates(selected);
      setFeedback({
        tone: res.importedCount > 0 ? 'success' : 'info',
        message:
          res.importedCount > 0
            ? `Imported ${res.importedCount} medical PDF textbook${res.importedCount === 1 ? '' : 's'} into your offline library.`
            : 'Selected textbooks were already present in your library.',
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message:
          err instanceof Error ? err.message : 'Could not import one or more folder PDFs.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handlePickIndividualPdfs = async () => {
    if (onNativeImportIndividual && isNativeAndroid()) {
      setBusyAction('import-individual');
      setFeedback(null);
      try {
        const count = await onNativeImportIndividual();
        if (typeof count === 'number' && count > 0) {
          setFeedback({
            tone: 'success',
            message: `Imported ${count} textbook${count === 1 ? '' : 's'} cleanly.`,
          });
        }
      } finally {
        setBusyAction(null);
      }
      return;
    }
    pdfFileInputRef.current?.click();
  };

  const handleLoadBackupText = (text: string, fileName: string) => {
    setFeedback(null);
    try {
      const payload = parseAndValidateVadeBackup(text);
      setPendingBackupPayload(payload);
      setPendingBackupFileName(fileName);
      setRestoreMode(books.length === 0 ? 'replace' : 'merge');
    } catch (err) {
      setPendingBackupPayload(null);
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Invalid Vade backup file.',
      });
    }
  };

  const handlePickBackupFile = async () => {
    if (isNativeAndroid()) {
      setBusyAction('pick-backup');
      setFeedback(null);
      try {
        const picked = await pickBackupBytesViaNativeSaf();
        if (isGzipHeaderBytes(picked.bytes)) {
          setFeedback({
            tone: 'error',
            message:
              'That file is a compressed Search Index Archive (.vade-index.gz). Use Restore Search Index below instead.',
          });
          return;
        }
        const text = new TextDecoder('utf-8').decode(picked.bytes);
        handleLoadBackupText(text, picked.fileName);
      } catch (err) {
        if (!isUserCancelledSafError(err)) {
          setFeedback({
            tone: 'error',
            message: err instanceof Error ? err.message : 'Could not read backup file.',
          });
        }
      } finally {
        setBusyAction(null);
      }
      return;
    }
    backupFileInputRef.current?.click();
  };

  const handleConfirmRestoreBackup = async () => {
    if (!pendingBackupPayload) return;
    setBusyAction('restore-backup');
    setFeedback(null);
    try {
      const res = await onRestoreBackup(pendingBackupPayload, restoreMode);
      const parts: string[] = ['Workspace backup restored cleanly.'];
      if (res.restoredIndexPagesCount && res.restoredIndexPagesCount > 0) {
        parts.push(
          `Restored ${res.restoredIndexPagesCount.toLocaleString()} indexed search pp.`
        );
      }
      if (res.autoRelinkedCount > 0) {
        parts.push(`Auto-relinked ${res.autoRelinkedCount} PDF(s) from your saved folder.`);
      }
      if (res.missingPdfCount > 0) {
        parts.push(
          `Link your textbooks folder above to relink ${res.missingPdfCount} local PDF${res.missingPdfCount === 1 ? '' : 's'}.`
        );
      }
      setFeedback({ tone: 'success', message: parts.join(' ') });
      setPendingBackupPayload(null);
      setPendingBackupFileName('');
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Workspace restore failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleLoadIndexBytes = async (input: Uint8Array | ArrayBuffer, fileName: string) => {
    setFeedback(null);
    try {
      const payload = await parseIndexBackupInput(input);
      if (payload.books.length === 0) {
        setFeedback({
          tone: 'error',
          message: 'Selected search index archive contains no indexed books.',
        });
        setPendingIndexPayload(null);
        return;
      }
      setPendingIndexPayload(payload);
      setPendingIndexFileName(fileName);
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Invalid Search Index backup file.',
      });
      setPendingIndexPayload(null);
    }
  };

  const handlePickIndexFile = async () => {
    if (isNativeAndroid()) {
      setBusyAction('pick-index');
      setFeedback(null);
      try {
        const picked = await pickBackupBytesViaNativeSaf();
        await handleLoadIndexBytes(picked.bytes, picked.fileName);
      } catch (err) {
        if (!isUserCancelledSafError(err)) {
          setFeedback({
            tone: 'error',
            message:
              err instanceof Error ? err.message : 'Could not open search index backup.',
          });
        }
      } finally {
        setBusyAction(null);
      }
      return;
    }
    indexFileInputRef.current?.click();
  };

  const handleConfirmRestoreIndex = async () => {
    if (!pendingIndexPayload) return;
    setBusyAction('restore-index');
    setFeedback(null);
    try {
      const res = await onRestoreIndexBackup(pendingIndexPayload, indexRestoreMode);
      setFeedback({
        tone: res.restoredPages > 0 || res.matchedBooks > 0 ? 'success' : 'error',
        message:
          res.restoredPages > 0
            ? `Restored ${res.restoredPages.toLocaleString()} searchable pages across ${res.matchedBooks} textbook${res.matchedBooks === 1 ? '' : 's'}.`
            : res.matchedBooks > 0
              ? `Matched ${res.matchedBooks} textbook(s) — all archived pages were already indexed.`
              : 'No textbooks in your library matched this index archive yet. Restore your workspace backup or import PDFs first.',
      });
      setPendingIndexPayload(null);
      setPendingIndexFileName('');
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Search index restore failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleLinkBackupFolder = async () => {
    setBusyAction('backup-folder');
    setFeedback(null);
    try {
      const res = await onPickAutoBackupFolder();
      setFeedback({
        tone: res.ok ? 'success' : 'info',
        message: res.message,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleAutoRelinkFromSetup = async () => {
    setBusyAction('relink');
    setFeedback(null);
    try {
      const res = await onAutoRelinkMissingPdfs('saved_or_pick');
      if (res.message) {
        setFeedback({
          tone: res.matchedCount > 0 ? 'success' : 'info',
          message: res.message,
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const missingCount = missingPdfBookIds.size;
  const linkedPdfsCount = Math.max(0, books.length - missingCount);
  const activeFolderLabel = discoveredFolderName || savedTextbookFolderName;

  return (
    <div
      data-testid="first-run-setup-view"
      data-display-theme={displayTheme}
      className="min-h-dvh flex flex-col bg-[#F7F8FA] text-[#14191F] dark:bg-[#0B0E11] dark:text-[#E8EDF2] eink:bg-white eink:text-black eink-dark:bg-black eink-dark:text-white touch-manipulation"
    >
      {/* Hidden inputs for Web file selection */}
      <input
        ref={pdfFileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        className="hidden"
        data-testid="setup-individual-pdf-input"
        onChange={async (e) => {
          const files = e.target.files;
          if (!files || files.length === 0) return;
          setBusyAction('import-individual');
          setFeedback(null);
          try {
            const count = await onImportIndividualFiles(files);
            if (typeof count === 'number' && count > 0) {
              setFeedback({
                tone: 'success',
                message: `Imported ${count} textbook${count === 1 ? '' : 's'} into your offline library.`,
              });
            }
          } finally {
            e.target.value = '';
            setBusyAction(null);
          }
        }}
      />

      <input
        ref={backupFileInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        data-testid="setup-backup-file-input"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          try {
            const headerBuf = await file.slice(0, 2).arrayBuffer();
            if (isGzipHeaderBytes(new Uint8Array(headerBuf))) {
              setFeedback({
                tone: 'error',
                message:
                  'That file is a compressed Search Index Archive (.vade-index.gz). Use Restore Search Index instead.',
              });
              return;
            }
            const text = await readFileAsUtf8Text(file);
            handleLoadBackupText(text, file.name);
          } catch (err) {
            setFeedback({
              tone: 'error',
              message: err instanceof Error ? err.message : 'Could not read backup file.',
            });
          }
        }}
      />

      <input
        ref={indexFileInputRef}
        type="file"
        accept=".gz,.vade-index.gz,.json,.vade-index.json,application/gzip,application/json,*/*"
        className="hidden"
        data-testid="setup-index-file-input"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          setBusyAction('pick-index');
          try {
            const buf = await file.arrayBuffer();
            await handleLoadIndexBytes(buf, file.name);
          } catch (err) {
            setFeedback({
              tone: 'error',
              message:
                err instanceof Error ? err.message : 'Failed to read search index backup.',
            });
          } finally {
            setBusyAction(null);
          }
        }}
      />

      {/* Setup Header */}
      <header className="pt-safe border-b border-slate-200/80 dark:border-[#1E252D] eink:border-b-[1.5px] eink:border-black eink-dark:border-b-[1.5px] eink-dark:border-white bg-white/95 dark:bg-[#0E1217]/95 eink:bg-white eink-dark:bg-black">
        <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src={getAppIconSrc(displayTheme)}
              alt=""
              aria-hidden="true"
              className="w-10 h-10 rounded-xl shrink-0 object-cover ring-1 ring-black/10 dark:ring-white/15 eink:ring-0 eink:border-[1.5px] eink:border-black eink-dark:ring-0 eink-dark:border-[1.5px] eink-dark:border-white eink-monochrome-media"
            />
            <div className="min-w-0">
              <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white leading-tight">
                Set Up Vade
              </h1>
              <p className="mt-0.5 text-xs sm:text-sm text-slate-600 dark:text-slate-300 eink:text-neutral-800 eink-dark:text-neutral-200">
                Configure offline storage, folder permissions, and workspace backups on this device.
              </p>
            </div>
          </div>

          {/* 4-Mode Display Switcher */}
          <div
            role="radiogroup"
            aria-label="Display theme"
            className="grid grid-cols-4 gap-1 p-1 rounded-2xl bg-slate-100 dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/80 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white shrink-0"
          >
            {THEME_OPTIONS.map(({ id, label, Icon }) => {
              const active = displayTheme === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={`setup-theme-${id}`}
                  onClick={() => onChangeDisplayTheme(id)}
                  className={`min-h-[40px] px-2.5 rounded-xl text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-[#14191F] dark:text-white eink:text-white eink-dark:text-black shadow-xs font-semibold'
                      : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden={true} />
                  <span className="hidden sm:inline">{label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 mx-auto w-full max-w-5xl px-4 sm:px-6 lg:px-8 py-6 pb-28 sm:pb-12 space-y-5">
        {/* Feedback Banner */}
        {(importingStatus || feedback) && (
          <div
            role={feedback?.tone === 'error' ? 'alert' : 'status'}
            data-testid="setup-feedback-banner"
            className={`rounded-2xl border px-4 py-3 flex items-start gap-2.5 text-xs sm:text-sm ${
              feedback?.tone === 'error'
                ? 'border-rose-300 dark:border-rose-800 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-rose-50 dark:bg-rose-950/30 eink:bg-white eink-dark:bg-black text-rose-900 dark:text-rose-200 eink:text-black eink-dark:text-white'
                : 'border-[#1E4D45]/30 dark:border-[#4DA897]/35 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-[#1E4D45]/[0.06] dark:bg-[#4DA897]/12 eink:bg-white eink-dark:bg-black text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white'
            }`}
          >
            {feedback?.tone === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <span className="min-w-0 break-words">
              {importingStatus || feedback?.message}
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,0.9fr)] gap-5 items-start">
          {/* Left Column: Permissions, Folder Access & Restore */}
          <div className="space-y-5 min-w-0">
            {/* 1. Permissions & Offline Storage */}
            <section
              aria-labelledby="setup-permissions-heading"
              className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-5 space-y-4"
            >
              <div>
                <h2
                  id="setup-permissions-heading"
                  className="font-display text-lg font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white"
                >
                  1. Device Permissions &amp; Storage
                </h2>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 eink:text-neutral-800 eink-dark:text-neutral-300 leading-relaxed">
                  Keep large clinical PDFs, annotations, and FSRS flashcards protected offline without automatic browser eviction.
                </p>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-[#1E252D] eink:divide-black/35 eink-dark:divide-white/35 border border-slate-200/80 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white rounded-xl overflow-hidden">
                {/* Persistent Offline Storage */}
                <div className="p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <HardDrive
                      className="w-4 h-4 mt-0.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                        Persistent Offline Storage
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                        {storageInfo.persisted
                          ? 'Granted — offline textbooks are protected from automatic cleanup.'
                          : 'Protects PDFs and search indexes during device storage pressure.'}
                        {typeof storageInfo.quotaBytes === 'number' && storageInfo.quotaBytes > 0 && (
                          <span className="font-mono-num">
                            {' · '}
                            {formatFileSize(storageInfo.usageBytes ?? 0)} /{' '}
                            {formatFileSize(storageInfo.quotaBytes)}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isBusy || storageInfo.persisted}
                    data-testid="setup-grant-storage-btn"
                    onClick={() => void handleGrantStorage()}
                    className={`min-h-[44px] px-3.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                      storageInfo.persisted
                        ? 'border border-[#1E4D45]/30 dark:border-[#4DA897]/40 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white bg-[#1E4D45]/[0.06] dark:bg-[#4DA897]/12 eink:bg-white eink-dark:bg-black'
                        : 'bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black disabled:opacity-50'
                    }`}
                  >
                    {storageInfo.persisted ? 'Granted' : 'Grant Storage'}
                  </button>
                </div>

                {/* Notifications (shown when supported by runtime) */}
                {notificationStatus !== 'unsupported' && (
                  <div className="p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <Bell
                        className="w-4 h-4 mt-0.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                          Study &amp; Backup Reminders
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                          {notificationStatus === 'granted'
                            ? 'Enabled — allows recall and backup alerts.'
                            : notificationStatus === 'denied'
                              ? 'Blocked in browser settings. Optional for offline study.'
                              : 'Optional alerts when FSRS cards or scheduled backups are due.'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isBusy || notificationStatus === 'granted'}
                      data-testid="setup-grant-notifications-btn"
                      onClick={() => void handleGrantNotifications()}
                      className={`min-h-[44px] px-3.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                        notificationStatus === 'granted'
                          ? 'border border-[#1E4D45]/30 dark:border-[#4DA897]/40 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white bg-[#1E4D45]/[0.06] dark:bg-[#4DA897]/12 eink:bg-white eink-dark:bg-black'
                          : 'border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] disabled:opacity-50'
                      }`}
                    >
                      {notificationStatus === 'granted'
                        ? 'Enabled'
                        : notificationStatus === 'denied'
                          ? 'Blocked'
                          : 'Allow Alerts'}
                    </button>
                  </div>
                )}
              </div>
            </section>

            {/* 2. Textbooks Folder & PDF Library */}
            <section
              aria-labelledby="setup-folders-heading"
              className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-5 space-y-4"
            >
              <div>
                <h2
                  id="setup-folders-heading"
                  className="font-display text-lg font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white"
                >
                  2. Textbooks Folder Access
                </h2>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 eink:text-neutral-800 eink-dark:text-neutral-300 leading-relaxed">
                  {isNativeAndroid()
                    ? 'Grant persistent folder access so Vade can stream PDFs in place, sync ISO highlights back to disk, and auto-relink after backups.'
                    : 'Choose your medical textbooks folder to scan PDFs for import or auto-relink restored volumes.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={isBusy}
                  data-testid="setup-grant-folder-btn"
                  onClick={() => void handleScanTextbookFolder()}
                  className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  <FolderOpen className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    {activeFolderLabel ? 'Change Textbooks Folder' : 'Grant Folder Access'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={isBusy}
                  data-testid="setup-import-individual-btn"
                  onClick={() => void handlePickIndividualPdfs()}
                  className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  <FilePlus2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Import PDF Files</span>
                </button>
              </div>

              {activeFolderLabel && (
                <div className="rounded-xl border border-slate-200/80 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                      Linked folder: {activeFolderLabel}
                    </p>
                    {discoveredCandidates.length > 0 && (
                      <span className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                        {discoveredCandidates.length} PDF
                        {discoveredCandidates.length === 1 ? '' : 's'} scanned
                      </span>
                    )}
                  </div>

                  {unimportedDiscoveredCandidates.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                        <span>
                          Select PDFs to import ({selectedCandidateIds.size}/
                          {unimportedDiscoveredCandidates.length})
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            if (selectedCandidateIds.size === unimportedDiscoveredCandidates.length) {
                              setSelectedCandidateIds(new Set());
                            } else {
                              setSelectedCandidateIds(
                                new Set(unimportedDiscoveredCandidates.map((c) => c.id))
                              );
                            }
                          }}
                          className="font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:underline whitespace-nowrap"
                        >
                          {selectedCandidateIds.size === unimportedDiscoveredCandidates.length
                            ? 'Deselect all'
                            : 'Select all'}
                        </button>
                      </div>

                      <div className="max-h-48 overflow-y-auto overscroll-contain space-y-1.5 pr-1">
                        {unimportedDiscoveredCandidates.map((cand) => {
                          const checked = selectedCandidateIds.has(cand.id);
                          return (
                            <button
                              key={cand.id}
                              type="button"
                              role="checkbox"
                              aria-checked={checked}
                              onClick={() => handleToggleCandidate(cand.id)}
                              className={`w-full min-h-[42px] px-3 py-2 rounded-xl border text-left flex items-center justify-between gap-2.5 text-xs transition-colors ${
                                checked
                                  ? 'border-[#1E4D45]/45 dark:border-[#4DA897]/50 eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white bg-[#1E4D45]/[0.07] dark:bg-[#4DA897]/15 eink:bg-black eink-dark:bg-white text-[#14191F] dark:text-white eink:text-white eink-dark:text-black font-medium'
                                  : 'border-slate-200 dark:border-[#26303B] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white'
                              }`}
                            >
                              <span className="inline-flex items-center gap-2 min-w-0 flex-1">
                                {checked ? (
                                  <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                ) : (
                                  <Square
                                    className="w-3.5 h-3.5 shrink-0 opacity-45"
                                    aria-hidden="true"
                                  />
                                )}
                                <span className="truncate">{cand.fileName}</span>
                              </span>
                              <span className="font-mono-num text-[11px] opacity-75 shrink-0">
                                {formatFileSize(cand.fileSizeBytes)}
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      <button
                        type="button"
                        disabled={isBusy || selectedCandidateIds.size === 0}
                        data-testid="setup-import-selected-folder-btn"
                        onClick={() => void handleImportSelectedFromFolder()}
                        className="w-full min-h-[44px] px-4 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold transition-colors disabled:opacity-45"
                      >
                        Import {selectedCandidateIds.size} Selected PDF
                        {selectedCandidateIds.size === 1 ? '' : 's'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* 3. Restore From Backups */}
            <section
              aria-labelledby="setup-restore-heading"
              className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-5 space-y-4"
            >
              <div>
                <h2
                  id="setup-restore-heading"
                  className="font-display text-lg font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white"
                >
                  3. Restore Existing Backup
                </h2>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 eink:text-neutral-800 eink-dark:text-neutral-300 leading-relaxed">
                  Moving from another device or reinstalling? Restore your highlights, bookmarks, FSRS flashcards, and offline search index archives.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={isBusy}
                  data-testid="setup-restore-backup-btn"
                  onClick={() => void handlePickBackupFile()}
                  className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  <Upload className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Restore Backup (.json)</span>
                </button>

                <button
                  type="button"
                  disabled={isBusy}
                  data-testid="setup-restore-index-btn"
                  onClick={() => void handlePickIndexFile()}
                  className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  <SearchCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Restore Index (.gz)</span>
                </button>
              </div>

              {pendingBackupPayload && (
                <div className="rounded-xl border border-[#1E4D45]/35 dark:border-[#4DA897]/40 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-[#1E4D45]/[0.04] dark:bg-[#4DA897]/10 eink:bg-white eink-dark:bg-black p-4 space-y-3">
                  <div>
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                      Ready to restore: {pendingBackupFileName}
                    </p>
                    <p className="mt-0.5 text-[11px] font-mono-num text-slate-600 dark:text-slate-300 eink:text-neutral-800 eink-dark:text-neutral-300">
                      {pendingBackupPayload.books.length} books ·{' '}
                      {pendingBackupPayload.annotations.length} highlights ·{' '}
                      {pendingBackupPayload.cards.length} flashcards
                      {bundledIndexPages > 0
                        ? ` · ${bundledIndexPages.toLocaleString()} indexed pp.`
                        : ''}
                    </p>
                  </div>

                  {books.length > 0 && (
                    <div className="grid grid-cols-2 gap-1.5">
                      {(
                        [
                          { id: 'merge', label: 'Merge with library' },
                          { id: 'replace', label: 'Replace workspace' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setRestoreMode(opt.id)}
                          className={`min-h-[42px] px-3 rounded-xl text-xs font-medium border transition-colors ${
                            restoreMode === opt.id
                              ? 'border-[#1E4D45] bg-[#1E4D45] text-white dark:border-[#4DA897] dark:bg-[#4DA897] dark:text-[#0B0E11] eink:border-black eink:bg-black eink:text-white eink-dark:border-white eink-dark:bg-white eink-dark:text-black'
                              : 'border-slate-200 dark:border-[#2A333E] bg-white dark:bg-[#14191F] text-slate-700 dark:text-slate-200'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setPendingBackupPayload(null)}
                      className="min-h-[44px] px-3.5 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-300"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      data-testid="setup-confirm-restore-backup-btn"
                      onClick={() => void handleConfirmRestoreBackup()}
                      className="min-h-[44px] px-4 rounded-xl bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold"
                    >
                      Confirm Restore
                    </button>
                  </div>
                </div>
              )}

              {pendingIndexPayload && (
                <div className="rounded-xl border border-[#1E4D45]/35 dark:border-[#4DA897]/40 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-[#1E4D45]/[0.04] dark:bg-[#4DA897]/10 eink:bg-white eink-dark:bg-black p-4 space-y-3">
                  <div>
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                      Search index archive: {pendingIndexFileName}
                    </p>
                    <p className="mt-0.5 text-[11px] font-mono-num text-slate-600 dark:text-slate-300 eink:text-neutral-800 eink-dark:text-neutral-300">
                      {pendingIndexPayload.books.length} archive books · matches{' '}
                      {pendingIndexPlan?.matchedBookCount ?? 0} in current library
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: 'merge', label: 'Fill missing pages' },
                        { id: 'overwrite', label: 'Overwrite index' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setIndexRestoreMode(opt.id)}
                        className={`min-h-[42px] px-3 rounded-xl text-xs font-medium border transition-colors ${
                          indexRestoreMode === opt.id
                            ? 'border-[#1E4D45] bg-[#1E4D45] text-white dark:border-[#4DA897] dark:bg-[#4DA897] dark:text-[#0B0E11] eink:border-black eink:bg-black eink:text-white eink-dark:border-white eink-dark:bg-white eink-dark:text-black'
                            : 'border-slate-200 dark:border-[#2A333E] bg-white dark:bg-[#14191F] text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setPendingIndexPayload(null)}
                      className="min-h-[44px] px-3.5 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-300"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      data-testid="setup-confirm-restore-index-btn"
                      onClick={() => void handleConfirmRestoreIndex()}
                      className="min-h-[44px] px-4 rounded-xl bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold"
                    >
                      Restore Index
                    </button>
                  </div>
                </div>
              )}

              {missingCount > 0 && (
                <div className="rounded-xl border border-amber-400/60 dark:border-amber-600/50 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-amber-50/80 dark:bg-amber-950/30 eink:bg-white eink-dark:bg-black p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <AlertTriangle
                      className="w-4 h-4 mt-0.5 text-amber-700 dark:text-amber-300 eink:text-black eink-dark:text-white shrink-0"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-amber-950 dark:text-amber-100 eink:text-black eink-dark:text-white">
                        {missingCount} restored textbook{missingCount === 1 ? '' : 's'} need local PDF links
                      </p>
                      <p className="mt-0.5 text-[11px] text-amber-900/90 dark:text-amber-200/90 eink:text-neutral-800 eink-dark:text-neutral-300">
                        Scan your textbooks folder to automatically attach local PDFs to your restored highlights.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isBusy}
                    data-testid="setup-relink-restored-btn"
                    onClick={() => void handleAutoRelinkFromSetup()}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-xl bg-amber-600 hover:bg-amber-700 eink:bg-black eink-dark:bg-white text-white eink-dark:text-black text-xs font-semibold shrink-0 whitespace-nowrap disabled:opacity-50"
                  >
                    <FolderSearch className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Auto-Relink PDFs</span>
                  </button>
                </div>
              )}
            </section>
          </div>

          {/* Right Column: Auto-Backup Folder & Finish Summary */}
          <div className="space-y-5 min-w-0 lg:sticky lg:top-6">
            {/* Auto-Backup Folder */}
            <section
              aria-labelledby="setup-autobackup-heading"
              className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-5 space-y-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <FolderSync
                    className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
                    aria-hidden="true"
                  />
                  <h2
                    id="setup-autobackup-heading"
                    className="font-display text-base font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white truncate"
                  >
                    4. Auto-Backup Folder
                  </h2>
                </div>
                <label className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[40px] text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={autoBackupSettings.enabled}
                    onChange={(e) =>
                      onChangeAutoBackupSettings({
                        ...autoBackupSettings,
                        enabled: e.target.checked,
                      })
                    }
                    className="rounded border-slate-300 text-[#1E4D45] focus:ring-[#1E4D45]"
                  />
                  <span>Enabled</span>
                </label>
              </div>

              <p className="text-xs text-slate-600 dark:text-slate-300 eink:text-neutral-800 eink-dark:text-neutral-300 leading-relaxed">
                Choose where Vade saves automatic `.json` backups of your highlights, study logs, and FSRS flashcards.
              </p>

              <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black eink:border eink:border-black eink-dark:border eink-dark:border-white">
                {FREQUENCY_OPTIONS.map((opt) => {
                  const active = autoBackupSettings.frequency === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        onChangeAutoBackupSettings({
                          ...autoBackupSettings,
                          frequency: opt.id,
                        })
                      }
                      className={`min-h-[42px] px-2 rounded-xl text-[11px] font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-slate-900 dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              {autoBackupSettings.folderName && (
                <p className="text-xs text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200 truncate">
                  Destination:{' '}
                  <span className="font-semibold">{autoBackupSettings.folderName}</span>
                </p>
              )}

              <button
                type="button"
                disabled={isBusy}
                data-testid="setup-pick-backup-folder-btn"
                onClick={() => void handleLinkBackupFolder()}
                className="w-full min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] transition-colors disabled:opacity-50"
              >
                {autoBackupSettings.folderName
                  ? 'Change Auto-Backup Folder'
                  : 'Choose Auto-Backup Folder'}
              </button>
            </section>

            {/* Readiness Summary & Finish */}
            <section
              aria-labelledby="setup-summary-heading"
              className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-5 space-y-4"
            >
              <div className="flex items-center gap-2">
                <Database
                  className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
                  aria-hidden="true"
                />
                <h2
                  id="setup-summary-heading"
                  className="font-display text-base font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white"
                >
                  Workspace Readiness
                </h2>
              </div>

              <dl className="divide-y divide-slate-100 dark:divide-[#1E252D] eink:divide-black/30 eink-dark:divide-white/30 text-xs">
                <div className="py-2 flex items-center justify-between gap-2">
                  <dt className="text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                    Textbooks ready
                  </dt>
                  <dd className="font-mono-num font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                    {linkedPdfsCount}/{books.length}
                  </dd>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <dt className="text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                    Highlights &amp; flashcards
                  </dt>
                  <dd className="font-mono-num font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                    {annotations.length} · {cards.length}
                  </dd>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <dt className="text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                    Indexed search pages
                  </dt>
                  <dd className="font-mono-num font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                    {totalIndexedPages.toLocaleString()}
                  </dd>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <dt className="text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                    Offline persistence
                  </dt>
                  <dd className="font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                    {storageInfo.persisted ? 'Granted' : 'Standard'}
                  </dd>
                </div>
              </dl>

              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  disabled={isBusy}
                  data-testid="setup-finish-btn"
                  onClick={() =>
                    onCompleteSetup(books.length > 0 ? 'today' : 'library')
                  }
                  className="w-full inline-flex items-center justify-center gap-2 min-h-[46px] px-5 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-sm font-semibold transition-colors disabled:opacity-50"
                >
                  <BookOpen className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    {books.length > 0
                      ? 'Finish Setup & Enter Workspace'
                      : 'Enter Empty Library'}
                  </span>
                  <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
                </button>

                {books.length === 0 && (
                  <button
                    type="button"
                    disabled={isBusy}
                    data-testid="setup-skip-btn"
                    onClick={() => onCompleteSetup('today')}
                    className="w-full min-h-[42px] px-4 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1A2129] transition-colors"
                  >
                    Skip setup for now
                  </button>
                )}
              </div>
            </section>
          </div>
        </div>
      </main>
    </div>
  );
};
