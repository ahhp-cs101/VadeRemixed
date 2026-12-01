import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Database,
  Download,
  FileJson,
  FolderSearch,
  FolderSync,
  HardDrive,
  Link2,
  RefreshCw,
  SearchCheck,
  Share2,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AutoBackupFrequency,
  AutoBackupSettings,
  PdfAnnotation,
  ReadingSessionLog,
  StudyCard,
  TextbookMeta,
} from '../types/vade';
import {
  parseAndValidateVadeBackup,
  readFileAsUtf8Text,
  type RestoreMode,
  streamSerializeVadeBackupToSink,
  type VadeBackupPayload,
} from '../lib/backupRestore';
import type { StorageHealthSummary } from '../lib/storageHygiene';
import type { IntelligenceEngineStatus } from '../lib/invertedSearchEngine';
import { formatFileSize } from '../lib/topicEngine';
import {
  getAllCardImageBlobs,
  getIndexedPagesForBook,
  loadBookFingerprintData,
} from '../lib/vadeStorage';
import {
  matchIndexBackupBooksToLibrary,
  parseIndexBackupInput,
  streamEncodeIndexBackupToSink,
  triggerWebBinaryDownload,
  type IndexRestoreMode,
  type VadeIndexBackupPayload,
} from '../lib/searchIndexBackup';
import { blobToDataUrl } from '../lib/cardImageCodec';
import { useBackHandler } from '../lib/backNavigation';
import {
  isNativeAndroid,
  isUserCancelledSafError,
  openNativeChunkedWriteSession,
  pickBackupBytesViaNativeSaf,
  pickBackupFileViaNativeSaf,
} from '../lib/nativeSafBridge';
import {
  buildLibraryStructuralFingerprint,
  formatCompactFingerprintSummary,
} from '../lib/structuralFingerprint';
import type { ReoptimizeLibrarySummary } from '../lib/bookArchetypeEngine';

export interface RestoreBackupResult {
  missingPdfCount: number;
  autoRelinkedCount: number;
  restoredIndexPagesCount?: number;
}

export interface RestoreIndexBackupResult {
  restoredPages: number;
  matchedBooks: number;
  skippedBooks: number;
}

interface BackupRestoreModalProps {
  open: boolean;
  initialTab?: 'sync' | 'health';
  books: TextbookMeta[];
  annotations: PdfAnnotation[];
  cards: StudyCard[];
  logs: ReadingSessionLog[];
  onClose: () => void;
  onRestoreBackup: (payload: VadeBackupPayload, mode: RestoreMode) => Promise<RestoreBackupResult>;
  onRestoreIndexBackup?: (
    payload: VadeIndexBackupPayload,
    mode: IndexRestoreMode
  ) => Promise<RestoreIndexBackupResult>;
  autoBackupSettings: AutoBackupSettings;
  onChangeAutoBackupSettings: (next: AutoBackupSettings) => void;
  onPickAutoBackupFolder: () => Promise<{ ok: boolean; message: string }>;
  onRunAutoBackupNow: () => Promise<{ ok: boolean; message: string }>;
  storageHealth: StorageHealthSummary | null;
  intelligenceStatus?: IntelligenceEngineStatus | null;
  savedTextbookFolderName: string | null;
  indexingBusy: boolean;
  indexingStatusLabel: string | null;
  onRefreshStorageHealth: (options?: { deep?: boolean }) => Promise<void>;
  onPurgeOrphanedImages: () => Promise<{ purgedCount: number; freedBytes: number }>;
  onIndexAllBooksOffline: () => Promise<void>;
  onIndexSingleBook?: (
    bookId: string,
    options?: { forceReindex?: boolean; upgradeLegacyOnly?: boolean }
  ) => Promise<void>;
  onUpgradeAllLegacyIndexes?: () => Promise<void>;
  onCancelIndexing: () => void;
  onClearSearchIndex: () => Promise<void>;
  onAutoRelinkMissingPdfs: (
    mode?: 'saved_or_pick' | 'pick_new'
  ) => Promise<{ matchedCount: number; unmatchedCount: number; message: string }>;
  onJumpToLibraryForRelink?: () => void;
  onReoptimizeAllBooks?: (
    onProgress?: (done: number, total: number, currentTitle: string) => void
  ) => Promise<ReoptimizeLibrarySummary>;
}

const LAST_BACKUP_KEY = 'vade_last_backup_at';

const FREQUENCY_OPTIONS: { id: AutoBackupFrequency; label: string }[] = [
  { id: 'session', label: 'After sessions' },
  { id: 'daily', label: 'Daily' },
  { id: 'weekly', label: 'Weekly' },
];

function formatTimestamp(ms: number): string {
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return new Date(ms).toISOString();
  }
}

export const BackupRestoreModal: React.FC<BackupRestoreModalProps> = ({
  open,
  initialTab = 'sync',
  books,
  annotations,
  cards,
  logs,
  onClose,
  onRestoreBackup,
  onRestoreIndexBackup,
  autoBackupSettings,
  onChangeAutoBackupSettings,
  onPickAutoBackupFolder,
  onRunAutoBackupNow,
  storageHealth,
  intelligenceStatus,
  savedTextbookFolderName,
  indexingBusy,
  indexingStatusLabel,
  onRefreshStorageHealth,
  onPurgeOrphanedImages,
  onIndexAllBooksOffline,
  onIndexSingleBook,
  onUpgradeAllLegacyIndexes,
  onCancelIndexing,
  onClearSearchIndex,
  onAutoRelinkMissingPdfs,
  onJumpToLibraryForRelink,
  onReoptimizeAllBooks,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const indexFileInputRef = useRef<HTMLInputElement>(null);
  const pendingPreviewRef = useRef<HTMLDivElement>(null);
  const pendingIndexPreviewRef = useRef<HTMLDivElement>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const [modalTab, setModalTab] = useState<'sync' | 'health'>(initialTab);
  const [lastBackupAt, setLastBackupAt] = useState<number | null>(() => {
    try {
      const raw = localStorage.getItem(LAST_BACKUP_KEY);
      const parsed = raw ? Number(raw) : NaN;
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    } catch {
      return null;
    }
  });
  const [includeSearchIndexInBackup, setIncludeSearchIndexInBackup] = useState<boolean>(false);
  const [pendingPayload, setPendingPayload] = useState<VadeBackupPayload | null>(null);
  const [pendingFileName, setPendingFileName] = useState<string>('');
  const [restoreMode, setRestoreMode] = useState<RestoreMode>('merge');
  const [pendingIndexPayload, setPendingIndexPayload] = useState<VadeIndexBackupPayload | null>(
    null
  );
  const [pendingIndexFileName, setPendingIndexFileName] = useState<string>('');
  const [indexRestoreMode, setIndexRestoreMode] = useState<IndexRestoreMode>('merge');
  const [busy, setBusy] = useState(false);
  const [exportProgressLabel, setExportProgressLabel] = useState<string | null>(null);
  const [fingerprintBusy, setFingerprintBusy] = useState(false);
  const [fingerprintProgress, setFingerprintProgress] = useState<string | null>(null);
  const [fingerprintStats, setFingerprintStats] = useState<{
    bookCount: number;
    byteSize: number;
    missingPagesTotal: number;
    copiedSummary?: boolean;
  } | null>(null);
  const [reoptimizeAllBusy, setReoptimizeAllBusy] = useState(false);
  const [reoptimizeAllProgress, setReoptimizeAllProgress] = useState<string | null>(null);
  const [reoptimizeAllSummary, setReoptimizeAllSummary] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useBackHandler(
    () => {
      if (open) {
        if (busy) return true;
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
      setPendingPayload(null);
      setPendingFileName('');
      setPendingIndexPayload(null);
      setPendingIndexFileName('');
      setErrorMsg(null);
      setSuccessMsg(null);
      setExportProgressLabel(null);
      setFingerprintProgress(null);
      setRestoreMode('merge');
      setIndexRestoreMode('merge');
      setModalTab('sync');
    } else {
      setModalTab(initialTab);
    }
  }, [open, initialTab]);

  // Run full IndexedDB deep scan (index byte sizes, legacy version counts, diagram blob sizes)
  // strictly when the Storage Health tab is open.
  useEffect(() => {
    if (open && modalTab === 'health') {
      void onRefreshStorageHealth({ deep: true });
    }
  }, [open, modalTab, onRefreshStorageHealth]);

  useEffect(() => {
    if (pendingIndexPayload) {
      pendingIndexPreviewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [pendingIndexPayload]);

  useEffect(() => {
    if (pendingPayload) {
      pendingPreviewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [pendingPayload]);

  useEffect(() => {
    if (errorMsg || successMsg) {
      feedbackRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [errorMsg, successMsg]);

  if (!open) return null;

  const latestBackupMs = Math.max(
    lastBackupAt ?? 0,
    autoBackupSettings.lastAutoBackupAt ?? 0
  ) || null;

  const handleExportBackup = async () => {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setExportProgressLabel('Preparing workspace backup…');
    try {
      const now = Date.now();
      const imageBlobs = await getAllCardImageBlobs();
      const dateStamp = new Date(now).toISOString().slice(0, 10);
      const fileName = `vade-backup-${dateStamp}.json`;
      const baseSnapshot = {
        books,
        annotations,
        cards,
        logs,
      };

      const streamOptions = {
        nowMs: now,
        streamCardImages: {
          blobs: imageBlobs,
          encodeBlob: blobToDataUrl,
          onImageProgress: (done: number, total: number) => {
            setExportProgressLabel(`Packing diagram images (${done}/${total})…`);
          },
        },
        ...(includeSearchIndexInBackup
          ? {
              loadBookPages: getIndexedPagesForBook,
              onIndexProgress: (done: number, total: number, pages: number) => {
                setExportProgressLabel(
                  `Packing backup (${done}/${total} books · ${pages.toLocaleString()} pp)…`
                );
              },
            }
          : {}),
      };

      let savedName = fileName;
      let exportedIndexPages = 0;

      // Always stream via chunked native sessions on Android (and chunked Blob download on Web)
      // so diagram cardImages and optional search indexes never cross JS-to-native bridge limits.
      if (isNativeAndroid()) {
        const session = await openNativeChunkedWriteSession();
        try {
          const stats = await streamSerializeVadeBackupToSink(
            baseSnapshot,
            (chunk) => session.write(chunk),
            streamOptions
          );
          exportedIndexPages = stats.exportedIndexPages;
          setExportProgressLabel('Choose save location…');
          const result = await session.commitAsDocument(fileName, 'application/json');
          savedName = result.fileName || fileName;
        } catch (err) {
          await session.abort();
          throw err;
        }
      } else {
        const chunks: Uint8Array[] = [];
        const stats = await streamSerializeVadeBackupToSink(
          baseSnapshot,
          (chunk) => {
            chunks.push(chunk);
          },
          streamOptions
        );
        exportedIndexPages = stats.exportedIndexPages;
        triggerWebBinaryDownload(fileName, chunks, 'application/json;charset=utf-8');
      }

      setLastBackupAt(now);
      try {
        localStorage.setItem(LAST_BACKUP_KEY, String(now));
      } catch {
        // Ignore storage quota errors
      }
      const indexedSuffix =
        exportedIndexPages > 0
          ? ` plus ${exportedIndexPages.toLocaleString()} indexed search pages`
          : '';
      setSuccessMsg(
        `Exported ${savedName} with all study progress, annotations, diagrams, and flashcards${indexedSuffix}.`
      );
    } catch (err) {
      if (!isUserCancelledSafError(err)) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to create backup file.');
      }
    } finally {
      setExportProgressLabel(null);
      setBusy(false);
    }
  };

  const handleExportStructuralFingerprintJson = async () => {
    if (books.length === 0) return;
    setFingerprintBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setFingerprintProgress(`Sampling 0/${books.length} books…`);
    try {
      const now = Date.now();
      const payload = await buildLibraryStructuralFingerprint(
        books,
        loadBookFingerprintData,
        (done, total, title) => {
          setFingerprintProgress(
            done < total ? `Sampling ${done + 1}/${total}: ${title}` : 'Serializing fingerprint…'
          );
        },
        now
      );

      const jsonText = JSON.stringify(payload, null, 2);
      const encoded = new TextEncoder().encode(jsonText);
      const dateStamp = new Date(now).toISOString().slice(0, 10);
      const fileName = `vade-structural-fingerprint-${dateStamp}.json`;
      let savedName = fileName;

      if (isNativeAndroid()) {
        const session = await openNativeChunkedWriteSession();
        try {
          await session.write(encoded);
          setFingerprintProgress('Choose save location…');
          const result = await session.commitAsDocument(fileName, 'application/json');
          savedName = result.fileName || fileName;
        } catch (err) {
          await session.abort();
          throw err;
        }
      } else {
        triggerWebBinaryDownload(fileName, [encoded], 'application/json;charset=utf-8');
      }

      const missingPagesTotal = payload.books.reduce(
        (sum, b) => sum + b.indexTelemetry.missingOrFailedPagesCount,
        0
      );
      setFingerprintStats({
        bookCount: payload.bookCount,
        byteSize: encoded.byteLength,
        missingPagesTotal,
        copiedSummary: false,
      });
      setSuccessMsg(
        `Exported ${savedName} (${formatFileSize(encoded.byteLength)}) covering ${payload.bookCount} ${payload.bookCount === 1 ? 'textbook' : 'textbooks'}.`
      );
    } catch (err) {
      if (!isUserCancelledSafError(err)) {
        setErrorMsg(
          err instanceof Error ? err.message : 'Failed to export structural fingerprint.'
        );
      }
    } finally {
      setFingerprintProgress(null);
      setFingerprintBusy(false);
    }
  };

  const handleCopyFingerprintSummary = async () => {
    if (books.length === 0) return;
    setFingerprintBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setFingerprintProgress(`Building summary for ${books.length} books…`);
    try {
      const now = Date.now();
      const payload = await buildLibraryStructuralFingerprint(
        books,
        loadBookFingerprintData,
        (done, total, title) => {
          setFingerprintProgress(
            done < total ? `Scanning ${done + 1}/${total}: ${title}` : 'Formatting summary…'
          );
        },
        now
      );
      const summary = formatCompactFingerprintSummary(payload);
      const encodedSize = new TextEncoder().encode(summary).byteLength;

      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(summary);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = summary;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }

      const missingPagesTotal = payload.books.reduce(
        (sum, b) => sum + b.indexTelemetry.missingOrFailedPagesCount,
        0
      );
      setFingerprintStats({
        bookCount: payload.bookCount,
        byteSize: encodedSize,
        missingPagesTotal,
        copiedSummary: true,
      });
      setSuccessMsg(
        `Copied compact structural summary (${formatFileSize(encodedSize)}) for ${payload.bookCount} ${payload.bookCount === 1 ? 'book' : 'books'} to clipboard.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed to copy structural summary to clipboard.'
      );
    } finally {
      setFingerprintProgress(null);
      setFingerprintBusy(false);
    }
  };

  const handleExportIndexBackup = async () => {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setExportProgressLabel('Preparing search index backup…');
    try {
      const now = Date.now();
      const dateStamp = new Date(now).toISOString().slice(0, 10);

      if (isNativeAndroid()) {
        // Stream book-by-book through gzip directly into 512 KB native disk staging chunks:
        // keeps JS heap < 10 MB, shrinks ~40 MB text to ~10 MB, and never crosses WebView bridge limits.
        const session = await openNativeChunkedWriteSession();
        try {
          const stats = await streamEncodeIndexBackupToSink(
            books,
            getIndexedPagesForBook,
            (chunk) => session.write(chunk),
            {
              nowMs: now,
              preferGzip: true,
              onProgress: (info) => {
                setExportProgressLabel(
                  `Packing index (${info.booksProcessed}/${info.totalBooks} books · ${info.exportedPages.toLocaleString()} pp)…`
                );
              },
            }
          );
          if (stats.exportedPages === 0) {
            await session.abort();
            setErrorMsg(
              'No indexed pages available to export yet. Run offline indexing in Storage Health first.'
            );
            return;
          }
          const fileName = `vade-search-index-${dateStamp}${stats.extension}`;
          setExportProgressLabel('Choose save location…');
          const result = await session.commitAsDocument(
            fileName,
            stats.compressed ? 'application/gzip' : 'application/json'
          );
          setSuccessMsg(
            `Exported ${result.fileName || fileName} (${stats.exportedPages.toLocaleString()} pages across ${stats.exportedBooks} ${stats.exportedBooks === 1 ? 'book' : 'books'}, ${formatFileSize(stats.bytesWritten)}${stats.compressed ? ' gzip' : ''}). Restore after reinstalling to skip re-indexing.`
          );
        } catch (err) {
          await session.abort();
          throw err;
        }
      } else {
        const chunks: Uint8Array[] = [];
        const stats = await streamEncodeIndexBackupToSink(
          books,
          getIndexedPagesForBook,
          (chunk) => {
            chunks.push(chunk);
          },
          {
            nowMs: now,
            preferGzip: true,
            onProgress: (info) => {
              setExportProgressLabel(
                `Packing index (${info.booksProcessed}/${info.totalBooks} books · ${info.exportedPages.toLocaleString()} pp)…`
              );
            },
          }
        );
        if (stats.exportedPages === 0) {
          setErrorMsg(
            'No indexed pages available to export yet. Run offline indexing in Storage Health first.'
          );
          return;
        }
        const fileName = `vade-search-index-${dateStamp}${stats.extension}`;
        triggerWebBinaryDownload(fileName, chunks, stats.mimeType);
        setSuccessMsg(
          `Exported ${fileName} (${stats.exportedPages.toLocaleString()} pages across ${stats.exportedBooks} ${stats.exportedBooks === 1 ? 'book' : 'books'}, ${formatFileSize(stats.bytesWritten)}${stats.compressed ? ' gzip' : ''}).`
        );
      }
    } catch (err) {
      if (!isUserCancelledSafError(err)) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to export search index archive.');
      }
    } finally {
      setExportProgressLabel(null);
      setBusy(false);
    }
  };

  const handleIndexFileChosen = async (file: File) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const buf = await file.arrayBuffer();
      const parsed = await parseIndexBackupInput(buf);
      setPendingIndexPayload(parsed);
      setPendingIndexFileName(file.name);
    } catch (err) {
      setPendingIndexPayload(null);
      setPendingIndexFileName('');
      setErrorMsg(err instanceof Error ? err.message : 'Could not read search index backup.');
    }
  };

  const handleChooseIndexBackupFile = async () => {
    if (!isNativeAndroid()) {
      indexFileInputRef.current?.click();
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setExportProgressLabel('Reading search index backup…');
    try {
      const picked = await pickBackupBytesViaNativeSaf((pct) => {
        setExportProgressLabel(`Reading search index backup (${pct}%)…`);
      });
      setExportProgressLabel('Decompressing search index…');
      const parsed = await parseIndexBackupInput(picked.bytes);
      setPendingIndexPayload(parsed);
      setPendingIndexFileName(picked.fileName || 'vade-search-index.gz');
    } catch (err) {
      if (!isUserCancelledSafError(err)) {
        setPendingIndexPayload(null);
        setPendingIndexFileName('');
        setErrorMsg(err instanceof Error ? err.message : 'Could not read search index backup.');
      }
    } finally {
      setExportProgressLabel(null);
      setBusy(false);
    }
  };

  const handleConfirmIndexRestore = async () => {
    if (!pendingIndexPayload || !onRestoreIndexBackup) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await onRestoreIndexBackup(pendingIndexPayload, indexRestoreMode);
      await onRefreshStorageHealth();
      setSuccessMsg(
        res.restoredPages > 0
          ? `Restored ${res.restoredPages} indexed pages across ${res.matchedBooks} ${res.matchedBooks === 1 ? 'textbook' : 'textbooks'}${res.skippedBooks > 0 ? ` (${res.skippedBooks} unmatched ${res.skippedBooks === 1 ? 'book' : 'books'} skipped)` : ''}.`
          : 'No new indexed pages were added (all matched pages were already indexed or no matching books are imported yet).'
      );
      setPendingIndexPayload(null);
      setPendingIndexFileName('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not restore search index.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportSyncPackage = async () => {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setExportProgressLabel('Preparing cross-device sync package…');
    try {
      const now = Date.now();
      const imageBlobs = await getAllCardImageBlobs();
      const dateStamp = new Date(now).toISOString().slice(0, 10);
      const fileName = `vade-sync-package-${dateStamp}.json`;
      const baseSnapshot = {
        books,
        annotations,
        cards,
        logs,
      };
      const streamOptions = {
        nowMs: now,
        stripDeviceSafFields: true,
        streamCardImages: {
          blobs: imageBlobs,
          encodeBlob: blobToDataUrl,
          onImageProgress: (done: number, total: number) => {
            setExportProgressLabel(`Packing diagram images (${done}/${total})…`);
          },
        },
      };

      let savedName = fileName;
      if (isNativeAndroid()) {
        const session = await openNativeChunkedWriteSession();
        try {
          await streamSerializeVadeBackupToSink(
            baseSnapshot,
            (chunk) => session.write(chunk),
            streamOptions
          );
          setExportProgressLabel('Choose save location…');
          const result = await session.commitAsDocument(fileName, 'application/json');
          savedName = result.fileName || fileName;
        } catch (err) {
          await session.abort();
          throw err;
        }
      } else {
        const chunks: Uint8Array[] = [];
        await streamSerializeVadeBackupToSink(
          baseSnapshot,
          (chunk) => {
            chunks.push(chunk);
          },
          streamOptions
        );
        triggerWebBinaryDownload(fileName, chunks, 'application/json;charset=utf-8');
      }

      setSuccessMsg(
        `Exported portable sync package ${savedName}. Import via Smart Merge on another device and use Relink PDF to reconnect local textbooks.`
      );
    } catch (err) {
      if (!isUserCancelledSafError(err)) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to create cross-device sync package.');
      }
    } finally {
      setExportProgressLabel(null);
      setBusy(false);
    }
  };

  const handlePurgeOrphans = async () => {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await onPurgeOrphanedImages();
      await onRefreshStorageHealth({ deep: true });
      setSuccessMsg(
        res.purgedCount > 0
          ? `Removed ${res.purgedCount} orphaned diagram image${res.purgedCount === 1 ? '' : 's'} (${formatFileSize(res.freedBytes)} reclaimed).`
          : 'No orphaned diagram images needed cleanup.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not clean orphaned images.');
    } finally {
      setBusy(false);
    }
  };

  const handleClearIndex = async () => {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await onClearSearchIndex();
      await onRefreshStorageHealth({ deep: true });
      setSuccessMsg('Cleared cached offline search index. Textbooks and annotations remain untouched.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not clear search index.');
    } finally {
      setBusy(false);
    }
  };

  const handlePickFolder = async () => {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await onPickAutoBackupFolder();
      if (res.ok) {
        setSuccessMsg(res.message);
      } else {
        setErrorMsg(res.message);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not select backup folder.');
    } finally {
      setBusy(false);
    }
  };

  const handleSyncNow = async () => {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await onRunAutoBackupNow();
      if (res.ok) {
        const now = Date.now();
        setLastBackupAt(now);
        setSuccessMsg(res.message);
      } else {
        setErrorMsg(res.message);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Backup sync failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRawBackupText = (rawText: string, fileName: string) => {
    const validated = parseAndValidateVadeBackup(rawText);
    setPendingPayload(validated);
    setPendingFileName(fileName);
  };

  const handleFileChosen = async (file: File) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const rawText = await readFileAsUtf8Text(file);
      handleRawBackupText(rawText, file.name);
    } catch (err) {
      setPendingPayload(null);
      setPendingFileName('');
      setErrorMsg(err instanceof Error ? err.message : 'Could not read backup file.');
    }
  };

  const handleChooseBackupFile = async () => {
    if (!isNativeAndroid()) {
      fileInputRef.current?.click();
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const picked = await pickBackupFileViaNativeSaf();
      handleRawBackupText(picked.content, picked.fileName || 'backup.json');
    } catch (err) {
      if (!isUserCancelledSafError(err)) {
        setPendingPayload(null);
        setPendingFileName('');
        setErrorMsg(err instanceof Error ? err.message : 'Could not read backup file.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAutoRelinkClick = async (mode: 'saved_or_pick' | 'pick_new' = 'saved_or_pick') => {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await onAutoRelinkMissingPdfs(mode);
      if (res.matchedCount > 0) {
        setSuccessMsg(res.message);
      } else if (res.message) {
        setErrorMsg(res.message);
      }
      await onRefreshStorageHealth();
    } catch (err) {
      if (!isUserCancelledSafError(err)) {
        setErrorMsg(err instanceof Error ? err.message : 'Auto-relink failed.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingPayload) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const result = await onRestoreBackup(pendingPayload, restoreMode);
      const baseMsg =
        restoreMode === 'merge'
          ? `Merged ${pendingPayload.books.length} textbook records, ${pendingPayload.annotations.length} highlights, and ${pendingPayload.cards.length} flashcards.`
          : `Restored complete workspace from ${pendingFileName}.`;
      const relinkSuffix =
        result.autoRelinkedCount > 0
          ? ` Automatically relinked ${result.autoRelinkedCount} local PDF${result.autoRelinkedCount === 1 ? '' : 's'} from your saved folder.`
          : result.missingPdfCount > 0
          ? ` ${result.missingPdfCount} textbook${result.missingPdfCount === 1 ? ' needs' : 's need'} local PDF links — use Auto-Relink from Folder below to reconnect them all at once.`
          : '';
      const indexedSuffix =
        (result.restoredIndexPagesCount ?? 0) > 0
          ? ` Restored ${result.restoredIndexPagesCount} indexed search pages.`
          : '';
      setSuccessMsg(`${baseMsg}${indexedSuffix}${relinkSuffix}`);
      setPendingPayload(null);
      setPendingFileName('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not restore backup.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="backup-restore-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4"
    >
      <div className="w-full sm:max-w-lg max-h-[90vh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#26303B] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white shadow-2xl overflow-hidden pb-safe">
        {/* Mobile sheet drag handle */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-0.5" aria-hidden="true">
          <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600 eink:bg-black eink-dark:bg-white" />
        </div>

        {/* Header */}
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 dark:border-[#232B35] eink:border-black eink-dark:border-white flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <span className="mt-0.5 w-8 h-8 rounded-xl bg-[#1E4D45]/10 dark:bg-[#4DA897]/15 eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white flex items-center justify-center shrink-0">
              <Database className="w-4 h-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2
                id="backup-restore-title"
                className="font-display text-lg font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white"
              >
                Backup, Sync &amp; Storage Health
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                Offline backups, cross-device study sync, and local storage hygiene
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label="Close backup and restore dialog"
            onClick={() => {
              if (!busy) onClose();
            }}
            className="min-h-[44px] min-w-[44px] -mr-2 -mt-1.5 flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 transition-colors shrink-0 disabled:opacity-40 disabled:pointer-events-none"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Tabs: Backup & Sync | Storage Health */}
        <div className="px-5 sm:px-6 py-2.5 border-b border-slate-200/80 dark:border-[#1E252D] eink:border-black eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217]/80 eink:bg-white eink-dark:bg-black">
          <div
            role="tablist"
            aria-label="Backup and storage sections"
            className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-200/70 dark:bg-[#161C23] eink:bg-white eink:border-[1.5px] eink:border-black eink-dark:bg-black eink-dark:border-[1.5px] eink-dark:border-white"
          >
            <button
              type="button"
              role="tab"
              aria-selected={modalTab === 'sync'}
              data-testid="backup-tab-sync"
              onClick={() => setModalTab('sync')}
              className={`min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 rounded-lg text-xs font-semibold transition-colors ${
                modalTab === 'sync'
                  ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-slate-900 dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white'
              }`}
            >
              <Database className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Backup &amp; Sync</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={modalTab === 'health'}
              data-testid="backup-tab-health"
              onClick={() => {
                setModalTab('health');
              }}
              className={`min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 rounded-lg text-xs font-semibold transition-colors ${
                modalTab === 'health'
                  ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-slate-900 dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white'
              }`}
            >
              <Activity className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Storage Health</span>
              {((storageHealth?.missingPdfBookIds.length ?? 0) > 0 ||
                (storageHealth?.orphanedCardImageIds.length ?? 0) > 0) && (
                <span
                  aria-label="Attention recommended"
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    modalTab === 'health'
                      ? 'bg-amber-500 eink:bg-white eink-dark:bg-black'
                      : 'bg-amber-500 eink:bg-black eink-dark:bg-white'
                  }`}
                />
              )}
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 sm:p-6 overflow-y-auto space-y-5">
          {modalTab === 'sync' ? (
            <>
          {/* Current Local Snapshot Summary */}
          <div className="rounded-xl bg-slate-50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border border-slate-200/80 dark:border-[#1E252D] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                Local Offline Data
              </p>
              <span className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                {latestBackupMs ? `Last: ${formatTimestamp(latestBackupMs)}` : 'Not backed up yet'}
              </span>
            </div>
            <div className="mt-3 grid grid-cols-2 min-[380px]:grid-cols-4 gap-2 text-center">
              {[
                { label: 'Books', value: books.length },
                { label: 'Marks', value: annotations.length },
                { label: 'Cards', value: cards.length },
                { label: 'Logs', value: logs.length },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="min-w-0 rounded-lg bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/70 dark:border-[#232B35] eink:border-black eink-dark:border-white py-2 px-1"
                >
                  <p className="font-mono-num text-base font-semibold text-[#14191F] dark:text-white eink:text-black eink-dark:text-white truncate">
                    {stat.value}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                    {stat.label}
                  </p>
                </div>
              ))}
            </div>
            <p className="mt-3 text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 leading-relaxed">
              Backups include textbook progress, rotation tags, topic exclusions, highlights, notes, snipped diagram cards, and FSRS review schedules. Large PDF files remain safely on your device storage.
            </p>
          </div>

          {/* Automatic Local Backup & Android SAF Folder Sync */}
          <div
            data-testid="auto-backup-section"
            className="rounded-xl border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#11161C] eink:bg-white eink-dark:bg-black p-4 space-y-3"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <FolderSync className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                    Automatic Local Folder Sync
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                    Auto-write timestamped .json backups (Syncthing / Drive friendly)
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoBackupSettings.enabled}
                aria-label="Enable automatic local backups"
                onClick={() =>
                  onChangeAutoBackupSettings({
                    ...autoBackupSettings,
                    enabled: !autoBackupSettings.enabled,
                  })
                }
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
                  autoBackupSettings.enabled
                    ? 'bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white border-transparent'
                    : 'bg-slate-200 dark:bg-[#232C37] eink:bg-white eink-dark:bg-black border-slate-300 dark:border-[#2F3A47] eink:border-black eink-dark:border-white'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 rounded-full transition-transform ${
                    autoBackupSettings.enabled
                      ? 'translate-x-5 bg-white dark:bg-[#0B0E11] eink:bg-white eink-dark:bg-black'
                      : 'translate-x-1 bg-white dark:bg-slate-300 eink:bg-black eink-dark:bg-white'
                  }`}
                />
              </button>
            </div>

            <div
              role="radiogroup"
              aria-label="Automatic backup frequency"
              className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-[#0B0E11] eink:bg-white eink:border-[1.5px] eink:border-black eink-dark:bg-black eink-dark:border-[1.5px] eink-dark:border-white"
            >
              {FREQUENCY_OPTIONS.map((opt) => {
                const active = autoBackupSettings.frequency === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() =>
                      onChangeAutoBackupSettings({
                        ...autoBackupSettings,
                        frequency: opt.id,
                      })
                    }
                    className={`min-h-[38px] px-2 rounded-lg text-[11px] font-medium transition-colors ${
                      active
                        ? 'bg-white dark:bg-[#1E2630] eink:bg-black eink-dark:bg-white text-slate-900 dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 truncate">
                Folder:{' '}
                <span className="font-mono-num font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                  {autoBackupSettings.folderName ?? 'Not linked (manual download fallback)'}
                </span>
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handlePickFolder()}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
                >
                  <span>{autoBackupSettings.folderName ? 'Change Folder' : 'Choose Folder'}</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSyncNow()}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl bg-slate-900 dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-white eink:text-white eink-dark:text-black text-xs font-semibold hover:opacity-90"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Sync Now</span>
                </button>
              </div>
            </div>

            {autoBackupSettings.lastAutoBackupError && (
              <div
                data-testid="auto-backup-error-banner"
                role="alert"
                className="flex items-start gap-2 rounded-xl bg-amber-50 dark:bg-amber-950/35 eink:bg-white eink-dark:bg-black border border-amber-300/80 dark:border-amber-700/60 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white px-3 py-2 text-[11px] text-amber-950 dark:text-amber-200 eink:text-black eink-dark:text-white"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400 eink:text-black eink-dark:text-white" aria-hidden="true" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="font-semibold">
                    Last automatic backup failed
                    {autoBackupSettings.lastAutoBackupErrorAt
                      ? ` (${formatTimestamp(autoBackupSettings.lastAutoBackupErrorAt)})`
                      : ''}
                  </p>
                  <p className="break-words opacity-90">
                    {autoBackupSettings.lastAutoBackupError}
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Export Full Backup, Portable Search Index Backup & Cross-Device Sync */}
          <div className="space-y-3">
            <div className="space-y-2">
              <label className="flex items-start gap-2.5 px-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  data-testid="include-search-index-checkbox"
                  checked={includeSearchIndexInBackup}
                  onChange={(e) => setIncludeSearchIndexInBackup(e.target.checked)}
                  disabled={(storageHealth?.totalIndexedPages ?? 0) === 0}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 dark:border-[#2F3A47] eink:border-black eink-dark:border-white accent-[#1E4D45] dark:accent-[#4DA897] eink:accent-black eink-dark:accent-white"
                />
                <span className="text-xs text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white leading-snug">
                  Include offline search index in Full Backup
                  {(storageHealth?.totalIndexedPages ?? 0) > 0 ? (
                    <span className="font-mono-num text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                      {' '}
                      ({storageHealth!.totalIndexedPages} pp
                      {(storageHealth?.totalIndexBytes ?? 0) > 0
                        ? ` · ~${formatFileSize(storageHealth!.totalIndexBytes)}`
                        : ''}
                      )
                    </span>
                  ) : (
                    <span className="text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-400"> (none indexed yet)</span>
                  )}
                </span>
              </label>

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleExportBackup()}
                className="w-full inline-flex items-center justify-center gap-2 min-h-[46px] px-4 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink:hover:bg-neutral-800 eink-dark:bg-white eink-dark:hover:bg-neutral-200 text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-sm font-semibold transition-colors disabled:opacity-60"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                <span>Export Full Backup (.json)</span>
              </button>
            </div>

            {/* Dedicated Portable Search Index Backup & Restore */}
            <div
              data-testid="index-backup-card"
              className="rounded-xl border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#11161C] eink:bg-white eink-dark:bg-black p-4 space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <SearchCheck
                    className="w-4 h-4 mt-0.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                      Portable Search Index Backup
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 leading-relaxed">
                      Save your full-text search index separately so reinstalling Vade or moving devices never requires re-indexing your textbooks.
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono-num text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200">
                <span>{storageHealth?.totalIndexedPages ?? 0} pages indexed</span>
                <span aria-hidden="true">·</span>
                <span>
                  {(() => {
                    const indexedBookCount = Object.values(
                      storageHealth?.indexStatsByBook ?? {}
                    ).filter((s) => s.total > 0).length;
                    return `${indexedBookCount} ${indexedBookCount === 1 ? 'book' : 'books'}`;
                  })()}
                </span>
                {(storageHealth?.totalIndexBytes ?? 0) > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{formatFileSize(storageHealth!.totalIndexBytes)} raw</span>
                  </>
                )}
              </div>

              {exportProgressLabel && (
                <p
                  role="status"
                  aria-live="polite"
                  className="text-[11px] font-mono-num text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white"
                >
                  {exportProgressLabel}
                </p>
              )}

              <input
                ref={indexFileInputRef}
                type="file"
                accept=".gz,.json,application/gzip,application/json,*/*"
                className="hidden"
                data-testid="index-backup-file-input"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    void handleIndexFileChosen(file);
                    e.target.value = '';
                  }
                }}
              />

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={busy || (storageHealth?.totalIndexedPages ?? 0) === 0}
                  data-testid="export-index-backup-btn"
                  onClick={() => void handleExportIndexBackup()}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3 rounded-xl border border-[#1E4D45]/35 dark:border-[#4DA897]/40 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-[#1E4D45]/[0.06] dark:hover:bg-[#4DA897]/10 eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-50 eink:disabled:border-dashed eink-dark:disabled:border-dashed"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Export Index</span>
                </button>
                <button
                  type="button"
                  disabled={busy || !onRestoreIndexBackup}
                  data-testid="restore-index-backup-btn"
                  onClick={() => void handleChooseIndexBackupFile()}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Restore Index</span>
                </button>
              </div>

              {pendingIndexPayload && (
                <div
                  ref={pendingIndexPreviewRef}
                  data-testid="pending-index-restore-preview"
                  className="rounded-xl border border-[#1E4D45]/30 dark:border-[#4DA897]/35 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-[#1E4D45]/[0.04] dark:bg-[#4DA897]/[0.07] eink:bg-white eink-dark:bg-black p-3.5 space-y-2.5"
                >
                  {(() => {
                    const plan = matchIndexBackupBooksToLibrary(pendingIndexPayload.books, books);
                    return (
                      <>
                        <div>
                          <p className="text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white truncate">
                            Index archive ready: {pendingIndexFileName}
                          </p>
                          <p className="mt-0.5 text-[11px] font-mono-num text-slate-600 dark:text-slate-300 eink:text-neutral-800 eink-dark:text-neutral-300">
                            {plan.totalArchivePages} pages · {pendingIndexPayload.books.length}{' '}
                            {pendingIndexPayload.books.length === 1 ? 'book' : 'books'} ({plan.matchedBookCount} matched)
                          </p>
                        </div>

                        {/* Smart cross-reinstall book mapping preview */}
                        <ul className="space-y-1 max-h-36 overflow-y-auto text-[11px]">
                          {plan.matches.map((m) => (
                            <li
                              key={m.archiveBook.bookId}
                              className="flex items-center justify-between gap-2 py-0.5 border-b border-slate-200/50 dark:border-[#1E252D] eink:border-black/30 eink-dark:border-white/30 last:border-b-0"
                            >
                              <span className="truncate text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                                {m.targetBook ? m.targetBook.title : m.archiveBook.title}
                              </span>
                              <span
                                className={`font-mono-num shrink-0 ${
                                  m.targetBook
                                    ? 'text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white'
                                    : 'text-amber-700 dark:text-amber-400 eink:text-neutral-700 eink-dark:text-neutral-400'
                                }`}
                              >
                                {m.targetBook
                                  ? `${m.archiveBook.pages.length} pp · ${m.confidenceLabel}`
                                  : m.confidenceLabel}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </>
                    );
                  })()}

                  <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Index restore mode">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={indexRestoreMode === 'merge'}
                      onClick={() => setIndexRestoreMode('merge')}
                      className={`min-h-[38px] p-2 rounded-lg border text-left text-[11px] ${
                        indexRestoreMode === 'merge'
                          ? 'border-[#1E4D45] dark:border-[#4DA897] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black font-semibold text-slate-900 dark:text-white eink:text-black eink-dark:text-white'
                          : 'border-slate-200 dark:border-[#2A333E] eink:border-neutral-400 eink-dark:border-neutral-600 text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300'
                      }`}
                    >
                      Merge Missing
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={indexRestoreMode === 'overwrite'}
                      onClick={() => setIndexRestoreMode('overwrite')}
                      className={`min-h-[38px] p-2 rounded-lg border text-left text-[11px] ${
                        indexRestoreMode === 'overwrite'
                          ? 'border-[#1E4D45] dark:border-[#4DA897] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black font-semibold text-slate-900 dark:text-white eink:text-black eink-dark:text-white'
                          : 'border-slate-200 dark:border-[#2A333E] eink:border-neutral-400 eink-dark:border-neutral-600 text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300'
                      }`}
                    >
                      Overwrite Existing
                    </button>
                  </div>

                  {(() => {
                    const restorePlan = matchIndexBackupBooksToLibrary(
                      pendingIndexPayload.books,
                      books
                    );
                    const noMatches = restorePlan.matchedBookCount === 0;
                    return (
                      <>
                        {noMatches && (
                          <p className="text-[11px] text-amber-700 dark:text-amber-400 eink:text-black eink-dark:text-white">
                            Import matching PDFs into your Library first so Vade can attach these indexed pages.
                          </p>
                        )}
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setPendingIndexPayload(null);
                              setPendingIndexFileName('');
                            }}
                            className="min-h-[40px] px-3 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={busy || noMatches}
                            data-testid="confirm-restore-index-btn"
                            onClick={() => void handleConfirmIndexRestore()}
                            className="min-h-[40px] px-3.5 rounded-lg bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold disabled:opacity-50"
                          >
                            {busy ? 'Restoring…' : 'Restore Search Index'}
                          </button>
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}
            </div>

            <div
              data-testid="cross-device-sync-section"
              className="rounded-xl border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/80 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black p-3.5 space-y-2.5"
            >
              <div className="flex items-start gap-2">
                <Share2 className="w-4 h-4 mt-0.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                    Portable Cross-Device Sync Package
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 leading-relaxed">
                    Lightweight sync for highlights, pinned protocols, reading progress, and FSRS flashcards (excludes search index to stay fast). Reconnect PDFs with 1-tap Relink.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={busy}
                data-testid="export-sync-package-btn"
                onClick={() => void handleExportSyncPackage()}
                className="w-full inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3.5 rounded-xl border border-[#1E4D45]/35 dark:border-[#4DA897]/40 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-[#1E4D45]/[0.06] dark:hover:bg-[#4DA897]/10 eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 transition-colors disabled:opacity-60"
              >
                <Share2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Export Sync Package (.json)</span>
              </button>
            </div>
          </div>

          {/* Restore Section */}
          <div className="pt-4 border-t border-slate-200/80 dark:border-[#1E252D] eink:border-black eink-dark:border-white space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                Restore from Backup File
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json,text/plain,*/*"
                className="hidden"
                data-testid="backup-restore-file-input"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    void handleFileChosen(file);
                    e.target.value = '';
                  }
                }}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleChooseBackupFile()}
                className="inline-flex items-center gap-1.5 min-h-[42px] px-3.5 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 transition-colors"
              >
                <Upload className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Choose .json</span>
              </button>
            </div>

            {pendingPayload && (
              <div
                ref={pendingPreviewRef}
                className="rounded-xl border border-[#1E4D45]/30 dark:border-[#4DA897]/35 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-[#1E4D45]/[0.04] dark:bg-[#4DA897]/[0.07] eink:bg-white eink-dark:bg-black p-4 space-y-3"
              >
                <div>
                  <p className="text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white truncate">
                    Ready to restore: {pendingFileName}
                  </p>
                  <p className="mt-0.5 text-[11px] font-mono-num text-slate-600 dark:text-slate-300 eink:text-neutral-800 eink-dark:text-neutral-300">
                    Exported {formatTimestamp(pendingPayload.exportedAt)} · {pendingPayload.books.length} books · {pendingPayload.annotations.length} highlights · {pendingPayload.cards.length} cards · {pendingPayload.logs.length} logs
                    {pendingPayload.searchIndex && pendingPayload.searchIndex.length > 0
                      ? ` · ${pendingPayload.searchIndex.reduce((s, b) => s + b.pages.length, 0)} indexed pages`
                      : ''}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Restore mode">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={restoreMode === 'merge'}
                    onClick={() => setRestoreMode('merge')}
                    className={`p-2.5 rounded-xl border text-left transition-colors ${
                      restoreMode === 'merge'
                        ? 'border-[#1E4D45] bg-white dark:bg-[#14191F] dark:border-[#4DA897] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white eink:bg-white eink-dark:bg-black'
                        : 'border-slate-200 dark:border-[#2A333E] eink:border-neutral-400 eink-dark:border-neutral-600 opacity-75'
                    }`}
                  >
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                      Smart Merge
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                      Keeps existing data &amp; unions progress
                    </p>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={restoreMode === 'replace'}
                    onClick={() => setRestoreMode('replace')}
                    className={`p-2.5 rounded-xl border text-left transition-colors ${
                      restoreMode === 'replace'
                        ? 'border-rose-500 bg-white dark:bg-[#14191F] dark:border-rose-400 eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white eink:bg-white eink-dark:bg-black'
                        : 'border-slate-200 dark:border-[#2A333E] eink:border-neutral-400 eink-dark:border-neutral-600 opacity-75'
                    }`}
                  >
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                      Replace All
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                      Overwrites study metadata &amp; cards
                    </p>
                  </button>
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setPendingPayload(null);
                      setPendingFileName('');
                    }}
                    className="min-h-[42px] px-3 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleConfirmRestore()}
                    className={`min-h-[42px] px-4 rounded-xl text-xs font-semibold transition-colors disabled:opacity-60 ${
                      restoreMode === 'replace'
                        ? 'bg-rose-600 hover:bg-rose-700 eink:bg-black eink-dark:bg-white text-white eink:text-white eink-dark:text-black'
                        : 'bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black'
                    }`}
                  >
                    {busy
                      ? 'Restoring...'
                      : restoreMode === 'merge'
                      ? 'Merge Backup Now'
                      : 'Replace Workspace'}
                  </button>
                </div>
              </div>
            )}

            {/* 1-Tap Post-Restore Automated PDF Folder Relink */}
            {(storageHealth?.missingPdfBookIds.length ?? 0) > 0 && (
              <div
                data-testid="post-restore-auto-relink-card"
                className="rounded-xl border border-amber-400/60 dark:border-amber-500/45 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-amber-50/85 dark:bg-amber-950/30 eink:bg-white eink-dark:bg-black p-3.5 space-y-2.5 overflow-hidden"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <FolderSearch
                    className="w-4 h-4 mt-0.5 text-amber-700 dark:text-amber-300 eink:text-black eink-dark:text-white shrink-0"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-amber-950 dark:text-amber-100 eink:text-black eink-dark:text-white break-words">
                      Auto-Relink {storageHealth!.missingPdfBookIds.length} Missing Textbook
                      {storageHealth!.missingPdfBookIds.length === 1 ? '' : 's'}
                    </p>
                    <p className="mt-0.5 text-[11px] text-amber-900/90 dark:text-amber-200/90 eink:text-neutral-800 eink-dark:text-neutral-300 leading-relaxed break-words">
                      Point Vade to your PDF textbooks folder once to reconnect every restored textbook automatically instead of relinking one by one.
                      {savedTextbookFolderName ? ` Saved folder: ${savedTextbookFolderName}.` : ''}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    data-testid="modal-auto-relink-btn"
                    onClick={() => void handleAutoRelinkClick('saved_or_pick')}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 rounded-xl bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 eink:bg-black eink-dark:bg-white text-white dark:text-black eink:text-white eink-dark:text-black text-xs font-semibold disabled:opacity-50"
                  >
                    <FolderSearch className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      {savedTextbookFolderName ? 'Scan Saved Folder Now' : 'Auto-Relink from Folder'}
                    </span>
                  </button>
                  {savedTextbookFolderName && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleAutoRelinkClick('pick_new')}
                      className="inline-flex items-center justify-center gap-1 min-h-[40px] px-3 rounded-xl border border-amber-500/50 dark:border-amber-400/50 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-medium text-amber-900 dark:text-amber-200 eink:text-black eink-dark:text-white disabled:opacity-50"
                    >
                      <span>Pick Different Folder</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
            </>
          ) : (
            <div data-testid="storage-health-panel" className="space-y-4">
              {/* Quota & Persistence */}
              <div className="rounded-xl bg-slate-50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border border-slate-200/80 dark:border-[#1E252D] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <HardDrive className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                      Browser / Device Storage Quota
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void onRefreshStorageHealth({ deep: true })}
                    className="inline-flex items-center gap-1 min-h-[36px] px-2.5 rounded-lg text-[11px] font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-200/60 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 shrink-0"
                  >
                    <RefreshCw className="w-3 h-3" aria-hidden="true" />
                    <span>Refresh</span>
                  </button>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1 text-xs font-mono-num text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                  <span>
                    {typeof storageHealth?.usageBytes === 'number'
                      ? formatFileSize(storageHealth.usageBytes)
                      : 'Calculating…'}
                    {typeof storageHealth?.quotaBytes === 'number'
                      ? ` / ${formatFileSize(storageHealth.quotaBytes)}`
                      : ''}
                  </span>
                  <span>
                    {typeof storageHealth?.usagePercent === 'number'
                      ? `${storageHealth.usagePercent}% used`
                      : ''}
                    {storageHealth?.persisted ? ' · Protected' : ' · Standard'}
                  </span>
                </div>
                <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-[#1E252D] eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white transition-all"
                    style={{ width: `${Math.min(100, Math.max(2, storageHealth?.usagePercent ?? 2))}%` }}
                  />
                </div>
                <p className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                  {(() => {
                    const bookCount = storageHealth?.totalBooks ?? books.length;
                    const blobCount = storageHealth?.totalPdfBlobs ?? 0;
                    const imgCount = storageHealth?.totalCardImageBlobs ?? 0;
                    return `${bookCount} ${bookCount === 1 ? 'book' : 'books'} · ${blobCount} cached PDF ${blobCount === 1 ? 'blob' : 'blobs'} · ${imgCount} diagram ${imgCount === 1 ? 'image' : 'images'}`;
                  })()}
                </p>
              </div>

              {/* Offline Full-Book Search Index Engine v2 Coverage */}
              <div className="rounded-xl border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#11161C] eink:bg-white eink-dark:bg-black p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <SearchCheck className="w-4 h-4 mt-0.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                        Offline Search &amp; Clinical Intelligence Engine
                      </p>
                      <p className="mt-0.5 text-[11px] font-mono-num text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                        {storageHealth?.totalIndexedPages ?? 0} / {storageHealth?.totalLibraryPages ?? 0} pages indexed ({storageHealth?.indexedPercent ?? 0}%)
                        {(storageHealth?.totalIndexBytes ?? 0) > 0
                          ? ` · ${formatFileSize(storageHealth!.totalIndexBytes)}`
                          : ''}
                      </p>
                      {intelligenceStatus && (
                        <p
                          data-testid="v4-bm25-engine-status"
                          className="mt-0.5 text-[11px] font-mono-num text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white"
                        >
                          {intelligenceStatus.backfilling
                            ? `Syncing ${
                                intelligenceStatus.backend === 'native-sqlite-fts5'
                                  ? `Native SQLite ${(intelligenceStatus.ftsModule ?? 'fts5').toUpperCase()}`
                                  : 'off-thread BM25'
                              } & clinical facts (${intelligenceStatus.backfillProcessedPages}/${intelligenceStatus.backfillTotalPages} pp)…`
                            : `${intelligenceStatus.tokenizedPages} indexed pages · ${intelligenceStatus.uniqueTerms.toLocaleString()} terms · ${intelligenceStatus.extractedFacts.toLocaleString()} clinical facts · ${
                                intelligenceStatus.backend === 'native-sqlite-fts5'
                                  ? `Native SQLite ${(intelligenceStatus.ftsModule ?? 'fts5').toUpperCase()}`
                                  : intelligenceStatus.backend === 'worker-idb-bm25'
                                    ? 'Off-thread Worker'
                                    : 'Local BM25'
                              }`}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
                {indexingBusy && indexingStatusLabel && (
                  <p className="text-[11px] font-mono-num text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white break-words">
                    {indexingStatusLabel}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy || indexingBusy || books.length === 0}
                    data-testid="index-all-offline-btn"
                    onClick={() => void onIndexAllBooksOffline()}
                    className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold disabled:opacity-50 eink:disabled:opacity-100 eink:disabled:bg-white eink:disabled:text-neutral-700 eink:disabled:border-[1.5px] eink:disabled:border-dashed eink:disabled:border-black eink-dark:disabled:opacity-100 eink-dark:disabled:bg-black eink-dark:disabled:text-neutral-300 eink-dark:disabled:border-[1.5px] eink-dark:disabled:border-dashed eink-dark:disabled:border-white"
                  >
                    <SearchCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{indexingBusy ? 'Indexing…' : 'Index All Offline'}</span>
                  </button>
                  {(storageHealth?.legacyIndexedBooksCount ?? 0) > 0 &&
                    onUpgradeAllLegacyIndexes && (
                      <button
                        type="button"
                        disabled={busy || indexingBusy}
                        data-testid="upgrade-legacy-index-btn"
                        onClick={() => void onUpgradeAllLegacyIndexes()}
                        className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl border border-[#1E4D45]/35 dark:border-[#4DA897]/40 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white disabled:opacity-50 eink:disabled:border-dashed eink-dark:disabled:border-dashed"
                      >
                        <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Upgrade Legacy to v2</span>
                      </button>
                    )}
                  {indexingBusy && (
                    <button
                      type="button"
                      data-testid="cancel-indexing-btn"
                      onClick={onCancelIndexing}
                      className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl border border-rose-300 dark:border-rose-700 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-semibold text-rose-700 dark:text-rose-300 eink:text-black eink-dark:text-white hover:bg-rose-50 dark:hover:bg-rose-950/40 eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
                    >
                      <Square className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span>Stop</span>
                    </button>
                  )}
                  {(storageHealth?.totalIndexedPages ?? 0) > 0 && (
                    <button
                      type="button"
                      disabled={busy || indexingBusy}
                      data-testid="clear-search-index-btn"
                      onClick={() => void handleClearIndex()}
                      className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-50 eink:disabled:border-dashed eink-dark:disabled:border-dashed"
                    >
                      <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Clear Index</span>
                    </button>
                  )}
                </div>

                {/* Per-book index coverage & v2 quality rows */}
                {books.length > 0 && (
                  <div
                    data-testid="per-book-index-list"
                    className="pt-2 border-t border-slate-100 dark:border-[#1E252D] eink:border-black/40 eink-dark:border-white/40 divide-y divide-slate-100 dark:divide-[#1D242C] eink:divide-black/25 eink-dark:divide-white/25"
                  >
                    {books.map((book) => {
                      const stats = storageHealth?.indexStatsByBook?.[book.id];
                      const indexed = Math.min(book.totalPages, stats?.total ?? 0);
                      const v2Count = stats?.v2 ?? 0;
                      const legacyCount = stats?.legacy ?? 0;
                      const isMissing = storageHealth?.missingPdfBookIds.includes(book.id) ?? false;
                      const isCompleteV2 = indexed >= book.totalPages && legacyCount === 0 && book.totalPages > 0;
                      const hasLegacy = legacyCount > 0;

                      return (
                        <div
                          key={book.id}
                          className="py-2 flex items-center justify-between gap-2 min-w-0"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                              {book.title}
                            </p>
                            <p className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                              {indexed}/{book.totalPages} pp
                              {' · '}
                              {isCompleteV2
                                ? 'Clean v2'
                                : hasLegacy
                                ? `${v2Count} v2 · ${legacyCount} legacy`
                                : indexed > 0
                                ? 'Partial v2'
                                : 'Not indexed'}
                            </p>
                          </div>
                          {onIndexSingleBook && !isMissing && (
                            <button
                              type="button"
                              disabled={busy || indexingBusy}
                              data-testid={`health-index-book-${book.id}`}
                              onClick={() =>
                                void onIndexSingleBook(book.id, {
                                  upgradeLegacyOnly: hasLegacy && indexed >= book.totalPages,
                                  forceReindex: isCompleteV2,
                                })
                              }
                              className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-[#2A333E] eink:border-black eink-dark:border-white text-[11px] font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:border-[#1E4D45] dark:hover:border-[#4DA897] disabled:opacity-45 shrink-0 whitespace-nowrap"
                            >
                              {isCompleteV2
                                ? 'Reindex'
                                : hasLegacy
                                ? 'Upgrade v2'
                                : indexed > 0
                                ? 'Resume'
                                : 'Index'}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 1-Tap Bulk Library Topic Re-Optimization */}
              {onReoptimizeAllBooks && (
                <div
                  data-testid="reoptimize-library-topics-card"
                  className="rounded-xl border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#11161C] eink:bg-white eink-dark:bg-black p-4 space-y-3"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <RefreshCw
                      className={`w-4 h-4 mt-0.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0 ${
                        reoptimizeAllBusy ? 'animate-spin' : ''
                      }`}
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                        Library Topic Structure
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 leading-relaxed">
                        Re-applies outline descent, Case Q&amp;A breadcrumbs, printed-TOC wrapping, UTF-16LE title cleanup, and updated boilerplate quarantine across all books while keeping 100% of reading progress, highlights, and flashcards.
                      </p>
                    </div>
                  </div>

                  {reoptimizeAllProgress && (
                    <p
                      data-testid="reoptimize-all-progress"
                      className="text-[11px] font-mono-num text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white break-words"
                    >
                      {reoptimizeAllProgress}
                    </p>
                  )}

                  {reoptimizeAllSummary && !reoptimizeAllBusy && (
                    <p
                      data-testid="reoptimize-all-summary"
                      className="text-[11px] font-mono-num text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white break-words"
                    >
                      {reoptimizeAllSummary}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={
                        busy || indexingBusy || fingerprintBusy || reoptimizeAllBusy || books.length === 0
                      }
                      data-testid="reoptimize-all-library-topics-btn"
                      onClick={() => {
                        if (!onReoptimizeAllBooks || reoptimizeAllBusy || books.length === 0) return;
                        setReoptimizeAllBusy(true);
                        setErrorMsg(null);
                        setReoptimizeAllSummary(null);
                        setReoptimizeAllProgress(`Re-optimizing 1/${books.length}…`);
                        void onReoptimizeAllBooks((done, total, title) => {
                          setReoptimizeAllProgress(
                            done < total
                              ? `Re-optimizing ${done + 1}/${total}: ${title}`
                              : 'Saving updated topics…'
                          );
                        })
                          .then((res) => {
                            setReoptimizeAllSummary(res.summaryText);
                          })
                          .catch((err) => {
                            setErrorMsg(
                              err instanceof Error
                                ? err.message
                                : 'Could not re-optimize library topics.'
                            );
                          })
                          .finally(() => {
                            setReoptimizeAllProgress(null);
                            setReoptimizeAllBusy(false);
                          });
                      }}
                      className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-50 eink:disabled:border-dashed eink-dark:disabled:border-dashed"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 shrink-0 ${reoptimizeAllBusy ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>
                        {reoptimizeAllBusy ? 'Re-optimizing…' : 'Re-optimize All Library Topics'}
                      </span>
                    </button>
                  </div>
                </div>
              )}

              {/* Library Structural Fingerprint Exporter (Clean v2 streaming telemetry) */}
              <div
                data-testid="structural-fingerprint-card"
                className="rounded-xl border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#11161C] eink:bg-white eink-dark:bg-black p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <FileJson
                      className="w-4 h-4 mt-0.5 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                        Library Structural Fingerprint
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 leading-relaxed">
                        Exports lightweight archetype telemetry, topic-span percentiles, missing-page diagnostics, and 6 stratified Clean v2 page samples per book — without sharing PDFs or personal notes.
                      </p>
                    </div>
                  </div>
                </div>

                {fingerprintProgress && (
                  <p className="text-[11px] font-mono-num text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white break-words">
                    {fingerprintProgress}
                  </p>
                )}

                {fingerprintStats && !fingerprintBusy && (
                  <p
                    data-testid="fingerprint-export-stats"
                    className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300"
                  >
                    {fingerprintStats.copiedSummary ? 'Last summary copied' : 'Last JSON export'}
                    {' · '}
                    {fingerprintStats.bookCount} {fingerprintStats.bookCount === 1 ? 'book' : 'books'}
                    {' · '}
                    {formatFileSize(fingerprintStats.byteSize)}
                    {fingerprintStats.missingPagesTotal > 0
                      ? ` · ${fingerprintStats.missingPagesTotal.toLocaleString()} missing/unindexed pp flagged`
                      : ' · 0 missing pages'}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy || indexingBusy || fingerprintBusy || reoptimizeAllBusy || books.length === 0}
                    data-testid="export-structural-fingerprint-btn"
                    onClick={() => void handleExportStructuralFingerprintJson()}
                    className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold disabled:opacity-50 eink:disabled:opacity-100 eink:disabled:bg-white eink:disabled:text-neutral-700 eink:disabled:border-[1.5px] eink:disabled:border-dashed eink:disabled:border-black eink-dark:disabled:opacity-100 eink-dark:disabled:bg-black eink-dark:disabled:text-neutral-300 eink-dark:disabled:border-[1.5px] eink-dark:disabled:border-dashed eink-dark:disabled:border-white"
                  >
                    <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{fingerprintBusy ? 'Sampling…' : 'Export Fingerprint JSON'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={busy || indexingBusy || fingerprintBusy || reoptimizeAllBusy || books.length === 0}
                    data-testid="copy-structural-fingerprint-summary-btn"
                    onClick={() => void handleCopyFingerprintSummary()}
                    className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-50 eink:disabled:border-dashed eink-dark:disabled:border-dashed"
                  >
                    <Copy className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Copy Compact Summary</span>
                  </button>
                </div>
              </div>

              {/* Unsynced PDF Annotations */}
              <div className="rounded-xl border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#11161C] eink:bg-white eink-dark:bg-black p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                    Unsynced PDF Annotations
                  </p>
                  <span className="font-mono-num text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                    {storageHealth?.totalUnsavedAnnotations ?? 0}
                  </span>
                </div>
                {storageHealth && storageHealth.unsavedByBook.length > 0 ? (
                  <ul className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                    {storageHealth.unsavedByBook.slice(0, 5).map((item) => (
                      <li key={item.bookId} className="flex items-center justify-between gap-2">
                        <span className="truncate">{item.bookTitle}</span>
                        <span className="font-mono-num text-amber-700 dark:text-amber-400 eink:text-black eink-dark:text-white shrink-0">
                          {item.count} unsaved
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                    No pending highlights waiting to be written back to PDF files.
                  </p>
                )}
              </div>

              {/* Missing Local PDFs */}
              <div className="rounded-xl border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#11161C] eink:bg-white eink-dark:bg-black p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {(storageHealth?.missingPdfBookIds.length ?? 0) > 0 ? (
                      <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 eink:text-black eink-dark:text-white" aria-hidden="true" />
                    ) : (
                      <Link2 className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white" aria-hidden="true" />
                    )}
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                      Local PDF Link Integrity
                    </p>
                  </div>
                  <span className="font-mono-num text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                    {storageHealth?.missingPdfBookIds.length ?? 0} missing
                  </span>
                </div>
                {(storageHealth?.missingPdfBookIds.length ?? 0) > 0 ? (
                  <div className="space-y-2.5">
                    <p className="text-[11px] text-amber-800 dark:text-amber-300 eink:text-black eink-dark:text-white break-words">
                      {storageHealth!.missingPdfBookIds.length} textbook
                      {storageHealth!.missingPdfBookIds.length === 1 ? ' is' : 's are'} missing a local PDF file (e.g., restored from another device or moved). Auto-relink your folder in one tap or relink individually in Library without losing highlights.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        data-testid="health-auto-relink-btn"
                        onClick={() => void handleAutoRelinkClick('saved_or_pick')}
                        className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 eink:bg-black eink-dark:bg-white text-white dark:text-black eink:text-white eink-dark:text-black text-xs font-semibold disabled:opacity-50"
                      >
                        <FolderSearch className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Auto-Relink Folder</span>
                      </button>
                      {onJumpToLibraryForRelink && (
                        <button
                          type="button"
                          onClick={() => {
                            onJumpToLibraryForRelink();
                            onClose();
                          }}
                          className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl border border-amber-500/40 bg-amber-50 dark:bg-amber-950/30 eink:bg-white eink:border-[1.5px] eink:border-black eink-dark:bg-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-semibold text-amber-800 dark:text-amber-300 eink:text-black eink-dark:text-white"
                        >
                          <Link2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>Open Library</span>
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                    {(() => {
                      const total = storageHealth?.totalBooks ?? books.length;
                      return total === 1
                        ? 'Your 1 textbook has an accessible local PDF file.'
                        : `All ${total} textbooks have accessible local PDF files.`;
                    })()}
                  </p>
                )}
              </div>

              {/* Orphaned Diagram Images */}
              <div className="rounded-xl border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#11161C] eink:bg-white eink-dark:bg-black p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                    Orphaned Diagram Images
                  </p>
                  <span className="font-mono-num text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                    {storageHealth?.orphanedCardImageIds.length ?? 0}
                  </span>
                </div>
                {(storageHealth?.orphanedCardImageIds.length ?? 0) > 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white">
                      {storageHealth!.orphanedCardImageIds.length} unreferenced diagram blob
                      {storageHealth!.orphanedCardImageIds.length === 1 ? '' : 's'} ({formatFileSize(storageHealth!.orphanedCardImageBytes)}) can be safely reclaimed.
                    </p>
                    <button
                      type="button"
                      disabled={busy}
                      data-testid="purge-orphans-btn"
                      onClick={() => void handlePurgeOrphans()}
                      className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl bg-rose-600 hover:bg-rose-700 eink:bg-black eink-dark:bg-white text-white eink:text-white eink-dark:text-black text-xs font-semibold disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Clean Up Orphans</span>
                    </button>
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                    No orphaned diagram images found. Storage is clean.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Inline feedback alerts */}
          {(errorMsg || successMsg) && (
            <div ref={feedbackRef} className="space-y-2">
              {errorMsg && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl bg-rose-50 dark:bg-rose-950/35 eink:bg-white eink-dark:bg-black border border-rose-200 dark:border-rose-900/60 eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300 eink:text-black eink-dark:text-white"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {successMsg && (
                <div
                  role="status"
                  className="flex items-start gap-2 rounded-xl bg-[#1E4D45]/10 dark:bg-[#4DA897]/15 eink:bg-white eink-dark:bg-black border border-[#1E4D45]/25 dark:border-[#4DA897]/30 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white px-3.5 py-2.5 text-xs text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{successMsg}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
