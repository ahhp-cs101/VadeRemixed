import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActiveTab,
  AutoBackupSettings,
  EmbeddedPdfMetadata,
  JobAlertItem,
  PdfAnnotation,
  ReadingSessionLog,
  StudyCard,
  TextbookMeta,
} from '../types/vade';
import {
  applyBookDraftToMeta,
  buildInitialBookDraft,
  chooseBestInitialTitle,
  type BookMetadataDraft,
} from '../lib/bookMetadata';
import { mergeDeepScannedTopics } from '../lib/topicEngine';
import {
  clearAllPageTextIndexes,
  deleteBookWithOptions,
  deletePageTextIndexForBook,
  deletePdfBlob,
  getAllCardImageBlobs,
  getIndexedPageNumbersByBook,
  getPdfBlob,
  getStorageHealthDiagnostics,
  requestPersistentStorage,
  restoreWorkspaceSnapshot,
  saveBookMeta,
  savePageTextEntries,
  savePageTextEntriesChunked,
  savePdfBlob,
} from '../lib/vadeStorage';
import { computeBookDeleteImpact } from '../lib/storageHygiene';
import { sharedPageTextLruCache } from '../lib/searchIndexEngine';
import {
  buildRestoredIndexEntries,
  matchIndexBackupBooksToLibrary,
  type IndexRestoreMode,
  type VadeIndexBackupPayload,
} from '../lib/searchIndexBackup';
import { blobToDataUrl, dataUrlToBlob } from '../lib/cardImageCodec';
import {
  mergeVadeBackup,
  streamSerializeVadeBackupToSink,
  type RestoreMode,
  type VadeBackupPayload,
} from '../lib/backupRestore';
import {
  loadSpeechPreferences,
  saveSpeechPreferences,
} from '../lib/speechPreferences';
import {
  buildAutoBackupFileName,
  isAutoBackupDue,
  saveAutoBackupSettings,
} from '../lib/autoBackupScheduler';
import {
  loadSavedTextbookFolder,
  matchMissingBooksToDiscoveredPdfs,
  saveSavedTextbookFolder,
  type RelinkCandidateFile,
  type SavedTextbookFolder,
} from '../lib/batchRelink';
import { intelligenceEngine } from '../lib/intelligenceClient';
import {
  checkNativeSafUriAccessible,
  consumePendingExternalPdfFromNative,
  consumePendingLaunchTabFromNative,
  deleteNativeImportedPdfFile,
  isNativeAndroid,
  isUserCancelledSafError,
  openNativeChunkedWriteSession,
  pickBackupFolderViaNativeSaf,
  pickPdfsViaNativeSaf,
  pickPdfViaNativeSaf,
  pickTextbookFolderAndScanViaNativeSaf,
  readFullPdfBytesFromNativeSaf,
  savePdfBytesAsNewDocumentViaNativeSaf,
  scanSavedTextbookFolderViaNativeSaf,
  writeBackupFileToNativeSafFolder,
  type SafPickedPdf,
} from '../lib/nativeSafBridge';
import type {
  RestoreBackupResult,
  RestoreIndexBackupResult,
} from '../components/BackupRestoreModal';
import type { ReaderSessionState, StorageQuotaInfo } from './useStudyWorkspace';

export interface BrowserFileHandle {
  kind: 'file';
  name: string;
  getFile: () => Promise<File>;
}

export interface BrowserDirectoryHandle {
  kind?: 'directory';
  name: string;
  values?: () => AsyncIterable<BrowserFileHandle | BrowserDirectoryHandle>;
  getFileHandle: (
    name: string,
    options?: { create?: boolean }
  ) => Promise<{
    createWritable: () => Promise<{
      write: (data: string | Uint8Array | Blob) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
}

declare global {
  interface Window {
    __vadeLaunchTab?: (tab: string) => void;
    __vadeIncomingPdf?: () => void;
    showDirectoryPicker?: (options?: {
      mode?: 'read' | 'readwrite';
    }) => Promise<BrowserDirectoryHandle>;
  }
}

async function collectPdfsFromBrowserDirectory(
  dirHandle: BrowserDirectoryHandle,
  maxDepth = 4
): Promise<RelinkCandidateFile[]> {
  const results: RelinkCandidateFile[] = [];
  const walk = async (handle: BrowserDirectoryHandle, depth: number, prefix: string) => {
    if (depth > maxDepth || typeof handle.values !== 'function') return;
    for await (const entry of handle.values()) {
      if (entry.kind === 'directory') {
        await walk(entry, depth + 1, `${prefix}${entry.name}/`);
      } else if (entry.kind === 'file' && entry.name.toLowerCase().endsWith('.pdf')) {
        try {
          const file = await entry.getFile();
          results.push({
            id: `${prefix}${entry.name}_${file.size}`,
            fileName: file.name,
            fileSizeBytes: file.size,
            file,
          });
        } catch {
          // Skip unreadable file entry cleanly
        }
      }
    }
  };
  await walk(dirHandle, 0, '');
  return results;
}

export interface UseRelinkAndRestoreOptions {
  loading: boolean;
  books: TextbookMeta[];
  setBooks: React.Dispatch<React.SetStateAction<TextbookMeta[]>>;
  booksRef: React.MutableRefObject<TextbookMeta[]>;
  allAnnotations: PdfAnnotation[];
  setAllAnnotations: React.Dispatch<React.SetStateAction<PdfAnnotation[]>>;
  allAnnotationsRef: React.MutableRefObject<PdfAnnotation[]>;
  cards: StudyCard[];
  setCards: React.Dispatch<React.SetStateAction<StudyCard[]>>;
  cardsRef: React.MutableRefObject<StudyCard[]>;
  logs: ReadingSessionLog[];
  setLogs: React.Dispatch<React.SetStateAction<ReadingSessionLog[]>>;
  logsRef: React.MutableRefObject<ReadingSessionLog[]>;
  readerState: ReaderSessionState | null;
  setReaderState: React.Dispatch<React.SetStateAction<ReaderSessionState | null>>;
  setReaderAnnotations: React.Dispatch<React.SetStateAction<PdfAnnotation[]>>;
  setActiveTab: React.Dispatch<React.SetStateAction<ActiveTab>>;
  setStorageInfo: React.Dispatch<React.SetStateAction<StorageQuotaInfo>>;
  missingPdfBookIds: Set<string>;
  autoBackupSettings: AutoBackupSettings;
  autoBackupSettingsRef: React.MutableRefObject<AutoBackupSettings>;
  setAutoBackupSettings: React.Dispatch<React.SetStateAction<AutoBackupSettings>>;
  getBookPdfSource: (
    book: TextbookMeta
  ) => Promise<Blob | { safUri: string; fileSizeBytes: number } | null>;
  refreshStorageDiagnostics: () => Promise<void>;
  persistBookMetadataDraft: (
    bookId: string,
    draft: BookMetadataDraft
  ) => Promise<TextbookMeta | null>;
  resetIndexedPagesSnapshot: (clearLoaded?: boolean) => void;
  enqueueAutoIndexBooks?: (bookIds: string[]) => void;
  setLibraryStatusMessage: (msg: string | null) => void;
  setJobAlert: (alert: JobAlertItem | null) => void;
}

export function useRelinkAndRestore({
  loading,
  books,
  setBooks,
  booksRef,
  allAnnotations,
  setAllAnnotations,
  allAnnotationsRef,
  cards,
  setCards,
  cardsRef,
  logs,
  setLogs,
  logsRef,
  readerState,
  setReaderState,
  setReaderAnnotations,
  setActiveTab,
  setStorageInfo,
  missingPdfBookIds,
  autoBackupSettings,
  autoBackupSettingsRef,
  setAutoBackupSettings,
  getBookPdfSource,
  refreshStorageDiagnostics,
  persistBookMetadataDraft,
  resetIndexedPagesSnapshot,
  enqueueAutoIndexBooks,
  setLibraryStatusMessage,
  setJobAlert,
}: UseRelinkAndRestoreOptions) {
  const [importingStatus, setImportingStatus] = useState<string | null>(null);
  const [scanBusyBookId, setScanBusyBookId] = useState<string | null>(null);
  const [relinkNonce, setRelinkNonce] = useState(0);
  const [savedTextbookFolder, setSavedTextbookFolder] = useState<SavedTextbookFolder | null>(() =>
    loadSavedTextbookFolder()
  );
  const [metadataReviewQueue, setMetadataReviewQueue] = useState<
    Array<{
      bookId: string;
      embeddedMetadata?: EmbeddedPdfMetadata;
      autoOpenAfterSave?: boolean;
      queueTotal: number;
      queueIndex: number;
    }>
  >([]);
  const [editingBookInfoId, setEditingBookInfoId] = useState<string | null>(null);
  const [deletingBookId, setDeletingBookId] = useState<string | null>(null);

  const quickFileInputRef = useRef<HTMLInputElement>(null);
  const relinkFileInputRef = useRef<HTMLInputElement>(null);
  const batchRelinkFolderInputRef = useRef<HTMLInputElement>(null);
  const batchRelinkResolveRef = useRef<((files: File[]) => void) | null>(null);
  const relinkTargetBookIdRef = useRef<string | null>(null);
  const webTextbookDirHandleRef = useRef<BrowserDirectoryHandle | null>(null);
  const webBackupDirHandleRef = useRef<BrowserDirectoryHandle | null>(null);
  const startupAutoBackupAttemptedRef = useRef(false);

  const handleDeepScanStructure = useCallback(
    async (bookId: string) => {
      const book = booksRef.current.find((b) => b.id === bookId);
      if (!book) return;
      setScanBusyBookId(bookId);
      setLibraryStatusMessage(`Deep-scanning "${book.title}" offline…`);
      try {
        const source = await getBookPdfSource(book);
        if (!source) {
          setJobAlert({
            id: `deep-scan-missing-${Date.now()}`,
            title: 'Deep Scan Halted — PDF Missing',
            severity: 'error',
            summary: `Could not run Deep Scan Structure because the local PDF for "${book.title}" is missing or moved.`,
            details: [
              `Book: ${book.title}`,
              `Expected file: ${book.fileName}`,
              'Use Auto-Relink Folder or Relink PDF in Library first.',
            ],
          });
          return;
        }

        const { deepScanPdfStructure } = await import('../lib/pdfReaderEngine');
        const scanned = await deepScanPdfStructure(book.id, source, book.totalPages, (msg) =>
          setLibraryStatusMessage(`${book.title}: ${msg}`)
        );

        if (scanned.sections.length === 0) {
          setJobAlert({
            id: `deep-scan-empty-${Date.now()}`,
            title: 'Deep Scan Found No Headings',
            severity: 'warning',
            summary: `No printed Table of Contents or distinct chapter headings could be detected in "${book.title}".`,
            details: [
              'Try adjusting the Core Reading Range in the Topics inspector, or use a text-based (OCR) PDF.',
            ],
          });
          return;
        }

        setBooks((prev) =>
          prev.map((b) => {
            if (b.id !== bookId) return b;
            const updated = mergeDeepScannedTopics(b, scanned.sections);
            void saveBookMeta(updated);
            return updated;
          })
        );
        const activeCount = scanned.sections.filter((s) => !s.excluded).length;
        const sourceNote = scanned.usedPrintedToc
          ? ' from printed TOC'
          : ' from typography headings';
        setLibraryStatusMessage(`Deep scan mapped ${activeCount} sections offline${sourceNote}.`);
        window.setTimeout(() => setLibraryStatusMessage(null), 4000);
      } catch (err) {
        setJobAlert({
          id: `deep-scan-err-${Date.now()}`,
          title: 'Deep Scan Failed',
          severity: 'error',
          summary: `Deep Scan Structure could not finish parsing "${book.title}".`,
          details: [err instanceof Error ? err.message : 'Unexpected PDF parsing error'],
          retryLabel: 'Retry Scan',
          onRetry: () => void handleDeepScanStructure(bookId),
        });
      } finally {
        setScanBusyBookId(null);
      }
    },
    [booksRef, getBookPdfSource, setBooks, setJobAlert, setLibraryStatusMessage]
  );

  const handleImportFiles = useCallback(
    async (
      fileList: FileList | File[],
      options?: { suppressMetadataReview?: boolean }
    ): Promise<number> => {
      const files = Array.from(fileList).filter(
        (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
      );
      if (files.length === 0) return 0;

      const importedQueue: Array<{
        bookId: string;
        embeddedMetadata?: EmbeddedPdfMetadata;
        autoOpenAfterSave?: boolean;
        queueTotal: number;
        queueIndex: number;
      }> = [];

      for (const file of files) {
        const bookId = `book_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        try {
          setImportingStatus(`Storing ${file.name} offline...`);
          await savePdfBlob(bookId, file);

          const { analyzePdfStructure } = await import('../lib/pdfReaderEngine');
          const analyzed = await analyzePdfStructure(
            bookId,
            file,
            (msg) => setImportingStatus(`${file.name}: ${msg}`),
            file.name
          );

          const { title: initialTitle } = chooseBestInitialTitle(
            analyzed.metadataTitle,
            file.name
          );

          const baseBook: TextbookMeta = {
            id: bookId,
            title: initialTitle,
            fileName: file.name,
            fileSizeBytes: file.size,
            totalPages: analyzed.totalPages,
            addedAt: Date.now(),
            detectionMethod: analyzed.detectionMethod,
            coreStartPage: analyzed.coreStartPage,
            coreEndPage: analyzed.coreEndPage,
            topics: analyzed.topics,
            unsavedAnnotationCount: 0,
          };

          const initialDraft = buildInitialBookDraft(baseBook, analyzed.embeddedMetadata);
          const hasExtractedBibliographic = Boolean(
            initialDraft.authorsText ||
              initialDraft.isbn ||
              initialDraft.publishYearText ||
              initialDraft.edition
          );
          const newBook: TextbookMeta = hasExtractedBibliographic
            ? {
                ...applyBookDraftToMeta(baseBook, initialDraft),
                bookInfo: {
                  ...applyBookDraftToMeta(baseBook, initialDraft).bookInfo!,
                  userEdited: false,
                },
              }
            : baseBook;

          await saveBookMeta(newBook);
          if (analyzed.sampledIndexEntries.length > 0) {
            await savePageTextEntries(analyzed.sampledIndexEntries).catch(() => {});
            void intelligenceEngine
              .indexPagesBatch(newBook.id, newBook.title, analyzed.sampledIndexEntries)
              .catch(() => {});
          }
          setBooks((prev) => [newBook, ...prev]);
          importedQueue.push({
            bookId,
            embeddedMetadata: analyzed.embeddedMetadata,
            queueTotal: files.length,
            queueIndex: importedQueue.length + 1,
          });
          const updatedStorage = await requestPersistentStorage();
          setStorageInfo(updatedStorage);
        } catch (err) {
          void deletePdfBlob(bookId).catch(() => {});
          console.error('Failed to import PDF:', err);
          setJobAlert({
            id: `import-err-${Date.now()}`,
            title: 'PDF Import Failed',
            severity: 'error',
            summary: `Vade could not import "${file.name}". The file may be encrypted, corrupted, or exceed browser storage limits.`,
            details: [err instanceof Error ? err.message : 'Unable to parse PDF file'],
          });
        }
      }

      setImportingStatus(null);
      if (importedQueue.length > 0) {
        if (!options?.suppressMetadataReview) {
          const normalized = importedQueue.map((item, idx) => ({
            ...item,
            queueTotal: importedQueue.length,
            queueIndex: idx + 1,
          }));
          setMetadataReviewQueue((prev) => [...prev, ...normalized]);
        }
        enqueueAutoIndexBooks?.(importedQueue.map((item) => item.bookId));
      }
      return importedQueue.length;
    },
    [enqueueAutoIndexBooks, setBooks, setJobAlert, setStorageInfo]
  );

  const importNativeSafPickedPdf = useCallback(
    async (
      picked: SafPickedPdf,
      autoOpen: boolean,
      queueMeta?: { queueIndex: number; queueTotal: number },
      options?: { suppressMetadataReview?: boolean; suppressTabSwitch?: boolean }
    ): Promise<TextbookMeta | null> => {
      const existing = booksRef.current.find((b) => b.nativeSafUri === picked.uri);
      if (existing) {
        if (autoOpen) {
          const targetPage = existing.lastViewedPage ?? existing.coreStartPage;
          setReaderState({ bookId: existing.id, pageNumber: targetPage });
        } else if (!options?.suppressTabSwitch) {
          setActiveTab('library');
        }
        return existing;
      }

      const bookId = `book_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

      const { analyzePdfStructure } = await import('../lib/pdfReaderEngine');
      const analyzed = await analyzePdfStructure(
        bookId,
        { safUri: picked.uri, fileSizeBytes: picked.fileSizeBytes },
        (msg) => setImportingStatus(`${picked.fileName}: ${msg}`),
        picked.fileName
      );

      const { title: initialTitle } = chooseBestInitialTitle(
        analyzed.metadataTitle,
        picked.fileName
      );

      const baseBook: TextbookMeta = {
        id: bookId,
        title: initialTitle,
        fileName: picked.fileName,
        fileSizeBytes: picked.fileSizeBytes,
        totalPages: analyzed.totalPages,
        addedAt: Date.now(),
        detectionMethod: analyzed.detectionMethod,
        coreStartPage: analyzed.coreStartPage,
        coreEndPage: analyzed.coreEndPage,
        topics: analyzed.topics,
        unsavedAnnotationCount: 0,
        nativeSafUri: picked.uri,
        nativeSafWritable: picked.writable,
      };

      const initialDraft = buildInitialBookDraft(baseBook, analyzed.embeddedMetadata);
      const hasExtractedBibliographic = Boolean(
        initialDraft.authorsText ||
          initialDraft.isbn ||
          initialDraft.publishYearText ||
          initialDraft.edition
      );
      const newBook: TextbookMeta = hasExtractedBibliographic
        ? {
            ...applyBookDraftToMeta(baseBook, initialDraft),
            bookInfo: {
              ...applyBookDraftToMeta(baseBook, initialDraft).bookInfo!,
              userEdited: false,
            },
          }
        : baseBook;

      await saveBookMeta(newBook);
      if (analyzed.sampledIndexEntries.length > 0) {
        await savePageTextEntries(analyzed.sampledIndexEntries).catch(() => {});
        void intelligenceEngine
          .indexPagesBatch(newBook.id, newBook.title, analyzed.sampledIndexEntries)
          .catch(() => {});
      }
      setBooks((prev) => [newBook, ...prev]);
      enqueueAutoIndexBooks?.([newBook.id]);

      if (!options?.suppressTabSwitch) {
        setActiveTab('library');
      }
      if (!options?.suppressMetadataReview) {
        setMetadataReviewQueue((prev) => [
          ...prev,
          {
            bookId: newBook.id,
            embeddedMetadata: analyzed.embeddedMetadata,
            autoOpenAfterSave: autoOpen,
            queueTotal: queueMeta?.queueTotal ?? 1,
            queueIndex: queueMeta?.queueIndex ?? 1,
          },
        ]);
      }
      return newBook;
    },
    [booksRef, enqueueAutoIndexBooks, setActiveTab, setBooks, setReaderState]
  );

  const handleNativeSafPick = useCallback(
    async (options?: {
      suppressMetadataReview?: boolean;
      suppressTabSwitch?: boolean;
    }): Promise<number> => {
      let importedCount = 0;
      try {
        setImportingStatus('Opening Android document picker...');
        const pickedList = await pickPdfsViaNativeSaf();
        const total = pickedList.length;
        for (let i = 0; i < total; i++) {
          const item = pickedList[i];
          setImportingStatus(
            total > 1
              ? `Importing ${i + 1}/${total}: ${item.fileName}...`
              : `Importing ${item.fileName}...`
          );
          const imported = await importNativeSafPickedPdf(
            item,
            false,
            { queueIndex: i + 1, queueTotal: total },
            options
          );
          if (imported) importedCount += 1;
        }
        void refreshStorageDiagnostics();
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (!isUserCancelledSafError(err) && !/cancel/i.test(msg)) {
          setJobAlert({
            id: `saf-import-err-${Date.now()}`,
            title: 'Android PDF Import Halted',
            severity: 'error',
            summary:
              'Could not open one or more selected PDF files via Android Storage Access Framework.',
            details: [msg || 'Permission denied or unreadable PDF'],
          });
        }
      } finally {
        setImportingStatus(null);
      }
      return importedCount;
    },
    [importNativeSafPickedPdf, refreshStorageDiagnostics, setJobAlert]
  );

  // Android Open-With / Share PDF Intent + Home-Screen Widget deep-link hooks
  useEffect(() => {
    if (loading) return;

    const applyLaunchTab = (rawTab: string | null | undefined) => {
      if (rawTab === 'explore' || rawTab === 'today') {
        setReaderState(null);
        setActiveTab('today');
      } else if (rawTab === 'library' || rawTab === 'notebook' || rawTab === 'review') {
        setReaderState(null);
        setActiveTab(rawTab);
      }
    };

    const checkIncomingExternalPdf = async () => {
      const pending = await consumePendingExternalPdfFromNative();
      if (!pending) return;
      try {
        setImportingStatus(`Opening ${pending.fileName}...`);
        await importNativeSafPickedPdf(pending, true);
      } catch (err) {
        console.error('Failed to import external PDF intent:', err);
        setImportingStatus(`Could not open ${pending.fileName}.`);
        await new Promise((r) => setTimeout(r, 1800));
      } finally {
        setImportingStatus(null);
      }
    };

    window.__vadeLaunchTab = (tab: string) => applyLaunchTab(tab);
    window.__vadeIncomingPdf = () => {
      void checkIncomingExternalPdf();
    };

    void consumePendingLaunchTabFromNative().then(applyLaunchTab);
    void checkIncomingExternalPdf();

    return () => {
      delete window.__vadeLaunchTab;
      delete window.__vadeIncomingPdf;
    };
  }, [loading, importNativeSafPickedPdf, setActiveTab, setReaderState]);

  const handleDeleteBook = useCallback((bookId: string) => {
    setDeletingBookId(bookId);
  }, []);

  const handleConfirmDeleteBook = useCallback(
    async (bookId: string, options: { deleteLinkedCards: boolean }) => {
      const targetBook = booksRef.current.find((b) => b.id === bookId);
      await deleteBookWithOptions(bookId, options);
      if (targetBook?.nativeSafUri?.startsWith('file://')) {
        void deleteNativeImportedPdfFile(targetBook.nativeSafUri);
      }
      await intelligenceEngine.removeBook(bookId).catch(() => {});
      sharedPageTextLruCache.deleteBook(bookId);
      setBooks((prev) => prev.filter((b) => b.id !== bookId));
      setAllAnnotations((prev) => prev.filter((a) => a.bookId !== bookId));
      if (options.deleteLinkedCards) {
        setCards((prev) => prev.filter((c) => c.bookId !== bookId));
      }
      setReaderState((prev) => (prev?.bookId === bookId ? null : prev));
      setDeletingBookId(null);
      await refreshStorageDiagnostics();
      setLibraryStatusMessage(
        options.deleteLinkedCards
          ? 'Removed textbook, linked flashcards, and unreferenced diagram images.'
          : 'Removed textbook while keeping linked flashcards in Review.'
      );
      window.setTimeout(() => setLibraryStatusMessage(null), 3500);
    },
    [
      booksRef,
      refreshStorageDiagnostics,
      setAllAnnotations,
      setBooks,
      setCards,
      setLibraryStatusMessage,
      setReaderState,
    ]
  );

  const handleRelinkFileSelected = useCallback(
    async (file: File) => {
      const bookId = relinkTargetBookIdRef.current;
      relinkTargetBookIdRef.current = null;
      if (!bookId) return;
      const target = booksRef.current.find((b) => b.id === bookId);
      if (!target) return;
      try {
        setImportingStatus(`Relinking ${file.name}…`);
        await savePdfBlob(bookId, file);
        await deletePageTextIndexForBook(bookId);
        await intelligenceEngine.removeBook(bookId).catch(() => {});
        sharedPageTextLruCache.deleteBook(bookId);
        if (target.nativeSafUri?.startsWith('file://')) {
          void deleteNativeImportedPdfFile(target.nativeSafUri);
        }
        const updated: TextbookMeta = {
          ...target,
          fileName: file.name,
          fileSizeBytes: file.size,
          nativeSafUri: undefined,
          nativeSafWritable: undefined,
        };
        await saveBookMeta(updated);
        setBooks((prev) => prev.map((b) => (b.id === bookId ? updated : b)));
        setRelinkNonce((n) => n + 1);
        await refreshStorageDiagnostics();
        setLibraryStatusMessage(`Relinked "${updated.title}" to ${file.name}.`);
        window.setTimeout(() => setLibraryStatusMessage(null), 3500);
      } catch (err) {
        setLibraryStatusMessage(
          err instanceof Error ? `Relink failed: ${err.message}` : 'Could not relink PDF file.'
        );
        window.setTimeout(() => setLibraryStatusMessage(null), 3500);
      } finally {
        setImportingStatus(null);
      }
    },
    [booksRef, refreshStorageDiagnostics, setBooks, setLibraryStatusMessage]
  );

  const handleRelinkBookPdf = useCallback(
    async (bookId: string) => {
      const target = booksRef.current.find((b) => b.id === bookId);
      if (!target) return;
      if (isNativeAndroid()) {
        try {
          setImportingStatus(`Choose local PDF to relink "${target.title}"…`);
          const picked = await pickPdfViaNativeSaf();
          await deletePageTextIndexForBook(bookId);
          await intelligenceEngine.removeBook(bookId).catch(() => {});
          sharedPageTextLruCache.deleteBook(bookId);
          if (target.nativeSafUri?.startsWith('file://') && target.nativeSafUri !== picked.uri) {
            void deleteNativeImportedPdfFile(target.nativeSafUri);
          }
          const updated: TextbookMeta = {
            ...target,
            fileName: picked.fileName,
            fileSizeBytes: picked.fileSizeBytes,
            nativeSafUri: picked.uri,
            nativeSafWritable: picked.writable,
          };
          await saveBookMeta(updated);
          setBooks((prev) => prev.map((b) => (b.id === bookId ? updated : b)));
          setRelinkNonce((n) => n + 1);
          await refreshStorageDiagnostics();
          setLibraryStatusMessage(`Relinked "${updated.title}" to ${picked.fileName}.`);
          window.setTimeout(() => setLibraryStatusMessage(null), 3500);
        } catch (err) {
          if (!isUserCancelledSafError(err)) {
            setLibraryStatusMessage(
              err instanceof Error ? `Relink failed: ${err.message}` : 'Could not relink PDF file.'
            );
            window.setTimeout(() => setLibraryStatusMessage(null), 3500);
          }
        } finally {
          setImportingStatus(null);
        }
        return;
      }

      relinkTargetBookIdRef.current = bookId;
      relinkFileInputRef.current?.click();
    },
    [booksRef, refreshStorageDiagnostics, setBooks, setLibraryStatusMessage]
  );

  const runBatchRelinkWithCandidates = useCallback(
    async (
      candidates: RelinkCandidateFile[],
      options?: {
        booksOverride?: TextbookMeta[];
        missingIdsOverride?: Set<string>;
        silentIfEmpty?: boolean;
      }
    ): Promise<{
      matchedCount: number;
      unmatchedCount: number;
      matchedBookIds: string[];
      message: string;
    }> => {
      const targetBooks = options?.booksOverride ?? booksRef.current;
      const missingSet = options?.missingIdsOverride ?? missingPdfBookIds;
      const missingBooks = targetBooks.filter((b) => missingSet.has(b.id));

      if (missingBooks.length === 0) {
        return {
          matchedCount: 0,
          unmatchedCount: 0,
          matchedBookIds: [],
          message: 'All textbooks already have valid local PDF links.',
        };
      }

      const plan = matchMissingBooksToDiscoveredPdfs(missingBooks, candidates);
      if (plan.matches.length === 0) {
        const msg = `Scanned ${candidates.length} PDF${candidates.length === 1 ? '' : 's'}, but none matched your ${missingBooks.length} missing textbook${missingBooks.length === 1 ? '' : 's'}.`;
        if (!options?.silentIfEmpty) {
          setJobAlert({
            id: `relink-none-${Date.now()}`,
            title: 'No Matching PDFs Found in Folder',
            severity: 'warning',
            summary: msg,
            details: missingBooks
              .slice(0, 8)
              .map((b) => `Expected: ${b.fileName} ("${b.title}")`),
          });
        }
        return {
          matchedCount: 0,
          unmatchedCount: missingBooks.length,
          matchedBookIds: [],
          message: msg,
        };
      }

      const updatedById = new Map<string, TextbookMeta>();
      for (const match of plan.matches) {
        const existing = targetBooks.find((b) => b.id === match.bookId);
        if (!existing) continue;
        setImportingStatus(`Auto-relinking "${existing.title}"…`);
        if (match.candidate.file) {
          await savePdfBlob(existing.id, match.candidate.file);
        }
        await deletePageTextIndexForBook(existing.id);
        await intelligenceEngine.removeBook(existing.id).catch(() => {});
        sharedPageTextLruCache.deleteBook(existing.id);
        if (
          existing.nativeSafUri?.startsWith('file://') &&
          existing.nativeSafUri !== match.candidate.uri
        ) {
          void deleteNativeImportedPdfFile(existing.nativeSafUri);
        }
        const updated: TextbookMeta = {
          ...existing,
          fileName: match.candidate.fileName,
          fileSizeBytes: match.candidate.fileSizeBytes,
          nativeSafUri: match.candidate.uri ?? undefined,
          nativeSafWritable: match.candidate.writable ?? undefined,
        };
        await saveBookMeta(updated);
        updatedById.set(existing.id, updated);
      }

      if (updatedById.size > 0) {
        setBooks((prev) => prev.map((b) => updatedById.get(b.id) ?? b));
        setRelinkNonce((n) => n + 1);
      }
      setImportingStatus(null);
      await refreshStorageDiagnostics();

      const matchedBookIds = Array.from(updatedById.keys());
      const matchedCount = matchedBookIds.length;
      const unmatchedCount = plan.unmatchedBooks.length;
      const message =
        unmatchedCount === 0
          ? `Automatically relinked all ${matchedCount} textbook${matchedCount === 1 ? '' : 's'} with highlights & progress intact.`
          : `Auto-relinked ${matchedCount} textbook${matchedCount === 1 ? '' : 's'}. ${unmatchedCount} still need manual relink.`;

      setLibraryStatusMessage(message);
      window.setTimeout(() => setLibraryStatusMessage(null), 4500);

      if (unmatchedCount > 0 && !options?.silentIfEmpty) {
        setJobAlert({
          id: `relink-partial-${Date.now()}`,
          title: 'Auto-Relink Finished with Unmatched Books',
          severity: 'warning',
          summary: message,
          details: plan.unmatchedBooks.map(
            (b) => `Not found in selected folder: ${b.fileName} ("${b.title}")`
          ),
        });
      }

      return { matchedCount, unmatchedCount, matchedBookIds, message };
    },
    [
      booksRef,
      missingPdfBookIds,
      refreshStorageDiagnostics,
      setBooks,
      setJobAlert,
      setLibraryStatusMessage,
    ]
  );

  const handleAutoRelinkMissingPdfs = useCallback(
    async (
      mode: 'saved_or_pick' | 'pick_new' = 'saved_or_pick'
    ): Promise<{ matchedCount: number; unmatchedCount: number; message: string }> => {
      try {
        if (isNativeAndroid()) {
          let scanned: { treeUri: string; folderName: string; files: SafPickedPdf[] } | null = null;
          if (
            mode === 'saved_or_pick' &&
            savedTextbookFolder?.treeUri &&
            !savedTextbookFolder.treeUri.startsWith('web-session://')
          ) {
            try {
              setImportingStatus(`Scanning saved folder "${savedTextbookFolder.folderName}"…`);
              scanned = await scanSavedTextbookFolderViaNativeSaf(savedTextbookFolder.treeUri);
            } catch {
              scanned = null;
            }
          }
          if (!scanned) {
            setImportingStatus('Choose your medical textbooks folder…');
            scanned = await pickTextbookFolderAndScanViaNativeSaf();
            const nextFolder: SavedTextbookFolder = {
              treeUri: scanned.treeUri,
              folderName: scanned.folderName,
              savedAt: Date.now(),
            };
            setSavedTextbookFolder(nextFolder);
            saveSavedTextbookFolder(nextFolder);
          }

          const candidates: RelinkCandidateFile[] = scanned.files.map((f) => ({
            id: f.uri,
            fileName: f.fileName,
            fileSizeBytes: f.fileSizeBytes,
            uri: f.uri,
            writable: f.writable,
          }));
          return await runBatchRelinkWithCandidates(candidates);
        }

        if (typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function') {
          let dirHandle =
            mode === 'saved_or_pick' ? webTextbookDirHandleRef.current : null;
          if (!dirHandle) {
            setImportingStatus('Select your PDF textbooks folder…');
            dirHandle = await window.showDirectoryPicker({ mode: 'read' });
            webTextbookDirHandleRef.current = dirHandle;
            const nextFolder: SavedTextbookFolder = {
              treeUri: `web-session://${dirHandle.name}`,
              folderName: dirHandle.name,
              savedAt: Date.now(),
            };
            setSavedTextbookFolder(nextFolder);
            saveSavedTextbookFolder(nextFolder);
          }
          setImportingStatus(`Scanning "${dirHandle.name}" for PDFs…`);
          const candidates = await collectPdfsFromBrowserDirectory(dirHandle);
          return await runBatchRelinkWithCandidates(candidates);
        }

        const pickedFiles = await new Promise<File[]>((resolve) => {
          batchRelinkResolveRef.current = resolve;
          const input = batchRelinkFolderInputRef.current;
          if (!input) {
            batchRelinkResolveRef.current = null;
            resolve([]);
            return;
          }
          const handleCancel = () => {
            window.setTimeout(() => {
              if (batchRelinkResolveRef.current === resolve) {
                batchRelinkResolveRef.current = null;
                resolve([]);
              }
            }, 350);
          };
          window.addEventListener('focus', handleCancel, { once: true });
          input.click();
        });

        if (pickedFiles.length === 0) {
          return { matchedCount: 0, unmatchedCount: missingPdfBookIds.size, message: '' };
        }
        const candidates: RelinkCandidateFile[] = pickedFiles
          .filter((f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'))
          .map((f, idx) => ({
            id: `${f.name}_${f.size}_${idx}`,
            fileName: f.name,
            fileSizeBytes: f.size,
            file: f,
          }));
        return await runBatchRelinkWithCandidates(candidates);
      } catch (err) {
        if (isUserCancelledSafError(err)) {
          return { matchedCount: 0, unmatchedCount: missingPdfBookIds.size, message: '' };
        }
        const errMsg = err instanceof Error ? err.message : 'Folder scan failed.';
        setJobAlert({
          id: `batch-relink-err-${Date.now()}`,
          title: 'Auto-Relink Folder Failed',
          severity: 'error',
          summary: 'Vade could not scan your selected folder to relink missing textbooks.',
          details: [errMsg],
          retryLabel: 'Try Again',
          onRetry: () => void handleAutoRelinkMissingPdfs('pick_new'),
        });
        return { matchedCount: 0, unmatchedCount: missingPdfBookIds.size, message: errMsg };
      } finally {
        setImportingStatus(null);
      }
    },
    [missingPdfBookIds.size, runBatchRelinkWithCandidates, savedTextbookFolder, setJobAlert]
  );

  const handleGrantAndScanTextbookFolder = useCallback(async (): Promise<{
    cancelled?: boolean;
    folderName: string;
    candidates: RelinkCandidateFile[];
    autoRelinkedCount: number;
    message: string;
  }> => {
    try {
      let folderName = '';
      let candidates: RelinkCandidateFile[] = [];

      if (isNativeAndroid()) {
        setImportingStatus('Grant access to your textbooks folder…');
        const scanned = await pickTextbookFolderAndScanViaNativeSaf();
        folderName = scanned.folderName;
        const nextFolder: SavedTextbookFolder = {
          treeUri: scanned.treeUri,
          folderName: scanned.folderName,
          savedAt: Date.now(),
        };
        setSavedTextbookFolder(nextFolder);
        saveSavedTextbookFolder(nextFolder);
        candidates = scanned.files.map((f) => ({
          id: f.uri,
          fileName: f.fileName,
          fileSizeBytes: f.fileSizeBytes,
          uri: f.uri,
          writable: f.writable,
        }));
      } else if (typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function') {
        setImportingStatus('Select your PDF textbooks folder…');
        const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
        webTextbookDirHandleRef.current = dirHandle;
        folderName = dirHandle.name;
        const nextFolder: SavedTextbookFolder = {
          treeUri: `web-session://${dirHandle.name}`,
          folderName: dirHandle.name,
          savedAt: Date.now(),
        };
        setSavedTextbookFolder(nextFolder);
        saveSavedTextbookFolder(nextFolder);
        setImportingStatus(`Scanning "${dirHandle.name}" for PDFs…`);
        candidates = await collectPdfsFromBrowserDirectory(dirHandle);
      } else {
        const pickedFiles = await new Promise<File[]>((resolve) => {
          batchRelinkResolveRef.current = resolve;
          const input = batchRelinkFolderInputRef.current;
          if (!input) {
            batchRelinkResolveRef.current = null;
            resolve([]);
            return;
          }
          const handleCancel = () => {
            window.setTimeout(() => {
              if (batchRelinkResolveRef.current === resolve) {
                batchRelinkResolveRef.current = null;
                resolve([]);
              }
            }, 350);
          };
          window.addEventListener('focus', handleCancel, { once: true });
          input.click();
        });

        if (pickedFiles.length === 0) {
          return {
            cancelled: true,
            folderName: savedTextbookFolder?.folderName ?? '',
            candidates: [],
            autoRelinkedCount: 0,
            message: '',
          };
        }
        folderName = 'Selected PDFs';
        candidates = pickedFiles
          .filter((f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'))
          .map((f, idx) => ({
            id: `${f.name}_${f.size}_${idx}`,
            fileName: f.name,
            fileSizeBytes: f.size,
            file: f,
          }));
      }

      let autoRelinkedCount = 0;
      if (booksRef.current.length > 0 && missingPdfBookIds.size > 0 && candidates.length > 0) {
        const relinkRes = await runBatchRelinkWithCandidates(candidates, {
          silentIfEmpty: true,
        });
        autoRelinkedCount = relinkRes.matchedCount;
      }

      const msg =
        autoRelinkedCount > 0
          ? `Linked "${folderName}" (${candidates.length} PDF${candidates.length === 1 ? '' : 's'}) and auto-relinked ${autoRelinkedCount} restored textbook${autoRelinkedCount === 1 ? '' : 's'}.`
          : `Linked "${folderName}" — found ${candidates.length} PDF${candidates.length === 1 ? '' : 's'}.`;

      return {
        folderName,
        candidates,
        autoRelinkedCount,
        message: msg,
      };
    } catch (err) {
      if (isUserCancelledSafError(err)) {
        return {
          cancelled: true,
          folderName: savedTextbookFolder?.folderName ?? '',
          candidates: [],
          autoRelinkedCount: 0,
          message: '',
        };
      }
      const errMsg = err instanceof Error ? err.message : 'Could not access folder.';
      return {
        folderName: savedTextbookFolder?.folderName ?? '',
        candidates: [],
        autoRelinkedCount: 0,
        message: errMsg,
      };
    } finally {
      setImportingStatus(null);
    }
  }, [
    booksRef,
    missingPdfBookIds.size,
    runBatchRelinkWithCandidates,
    savedTextbookFolder,
  ]);

  const handleImportFolderCandidates = useCallback(
    async (candidates: RelinkCandidateFile[]): Promise<{ importedCount: number }> => {
      if (candidates.length === 0) return { importedCount: 0 };

      const existingKeys = new Set(
        booksRef.current.map((b) => `${b.fileName.toLowerCase()}::${b.fileSizeBytes}`)
      );
      const existingUris = new Set(
        booksRef.current.map((b) => b.nativeSafUri).filter((u): u is string => Boolean(u))
      );

      const toImport = candidates.filter((c) => {
        if (c.uri && existingUris.has(c.uri)) return false;
        if (existingKeys.has(`${c.fileName.toLowerCase()}::${c.fileSizeBytes}`)) return false;
        return true;
      });

      if (toImport.length === 0) return { importedCount: 0 };

      let importedCount = 0;
      const webFiles = toImport.map((c) => c.file).filter((f): f is File => Boolean(f));
      if (webFiles.length > 0) {
        importedCount += await handleImportFiles(webFiles, { suppressMetadataReview: true });
      }

      const safItems = toImport.filter((c) => Boolean(c.uri));
      for (let i = 0; i < safItems.length; i++) {
        const item = safItems[i];
        if (!item.uri) continue;
        setImportingStatus(
          safItems.length > 1
            ? `Importing ${i + 1}/${safItems.length}: ${item.fileName}...`
            : `Importing ${item.fileName}...`
        );
        try {
          const imported = await importNativeSafPickedPdf(
            {
              uri: item.uri,
              fileName: item.fileName,
              fileSizeBytes: item.fileSizeBytes,
              writable: Boolean(item.writable),
            },
            false,
            { queueIndex: i + 1, queueTotal: safItems.length },
            { suppressMetadataReview: true, suppressTabSwitch: true }
          );
          if (imported) importedCount += 1;
        } catch (err) {
          console.error('Failed to import SAF folder PDF:', item.fileName, err);
        }
      }

      setImportingStatus(null);
      if (importedCount > 0) {
        void refreshStorageDiagnostics();
      }
      return { importedCount };
    },
    [
      booksRef,
      handleImportFiles,
      importNativeSafPickedPdf,
      refreshStorageDiagnostics,
    ]
  );

  const handlePickAutoBackupFolder = useCallback(async (): Promise<{
    ok: boolean;
    message: string;
  }> => {
    const curSettings = autoBackupSettingsRef.current;
    if (isNativeAndroid()) {
      try {
        const picked = await pickBackupFolderViaNativeSaf();
        const next: AutoBackupSettings = {
          ...curSettings,
          enabled: true,
          folderUri: picked.uri,
          folderName: picked.folderName,
          lastAutoBackupError: undefined,
          lastAutoBackupErrorAt: undefined,
        };
        autoBackupSettingsRef.current = next;
        setAutoBackupSettings(next);
        saveAutoBackupSettings(next);
        return {
          ok: true,
          message: `Backup folder linked: ${picked.folderName}`,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Folder selection cancelled.';
        return { ok: false, message: msg };
      }
    }

    if (typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function') {
      try {
        const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
        webBackupDirHandleRef.current = dirHandle;
        const next: AutoBackupSettings = {
          ...curSettings,
          enabled: true,
          folderName: dirHandle.name,
          lastAutoBackupError: undefined,
          lastAutoBackupErrorAt: undefined,
        };
        autoBackupSettingsRef.current = next;
        setAutoBackupSettings(next);
        saveAutoBackupSettings(next);
        return {
          ok: true,
          message: `Local folder linked for this session: ${dirHandle.name}`,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Folder selection cancelled.';
        return { ok: false, message: msg };
      }
    }

    const next: AutoBackupSettings = {
      ...curSettings,
      enabled: true,
      folderName: 'Device Downloads (.json)',
      lastAutoBackupError: undefined,
      lastAutoBackupErrorAt: undefined,
    };
    autoBackupSettingsRef.current = next;
    setAutoBackupSettings(next);
    saveAutoBackupSettings(next);
    return {
      ok: true,
      message:
        'Scheduled backup reminders enabled. On Android APK, pick a SAF folder like Documents/VadeBackups for silent auto-writes.',
    };
  }, [autoBackupSettingsRef, setAutoBackupSettings]);

  const handleRunAutoBackupNow = useCallback(async (): Promise<{
    ok: boolean;
    message: string;
    cancelled?: boolean;
  }> => {
    const now = Date.now();
    const curSettings = autoBackupSettingsRef.current;
    try {
      const imageBlobMap = await getAllCardImageBlobs();
      const hasCardImages = Object.keys(imageBlobMap).length > 0;
      const fileName = buildAutoBackupFileName(now);

      const speechPrefs = loadSpeechPreferences();
      const snapshotCore = {
        books: booksRef.current,
        annotations: allAnnotationsRef.current,
        cards: cardsRef.current,
        logs: logsRef.current,
        speechCustomRules: speechPrefs.customPronunciations,
      };
      const streamOptions = {
        nowMs: now,
        ...(hasCardImages
          ? {
              streamCardImages: {
                blobs: imageBlobMap,
                encodeBlob: blobToDataUrl,
              },
            }
          : {}),
      };

      let destinationLabel = fileName;

      if (isNativeAndroid() && curSettings.folderUri) {
        const session = await openNativeChunkedWriteSession();
        let fallbackChunks: Uint8Array[] | null = null;
        try {
          await streamSerializeVadeBackupToSink(
            snapshotCore,
            async (chunk) => {
              await session.write(chunk);
            },
            streamOptions
          );
          try {
            await session.commitToBackupFolder(curSettings.folderUri, fileName, {
              mimeType: 'application/json',
              maxRetainedFiles: 10,
              prunePrefix: 'vade-autobackup-',
            });
          } catch (commitErr) {
            const commitMsg = commitErr instanceof Error ? commitErr.message : '';
            if (/not implemented|unimplemented/i.test(commitMsg)) {
              await session.abort();
              fallbackChunks = [];
              await streamSerializeVadeBackupToSink(
                snapshotCore,
                (chunk) => {
                  fallbackChunks!.push(chunk);
                },
                streamOptions
              );
              const totalLen = fallbackChunks.reduce((acc, c) => acc + c.byteLength, 0);
              const mergedBytes = new Uint8Array(totalLen);
              let off = 0;
              for (const part of fallbackChunks) {
                mergedBytes.set(part, off);
                off += part.byteLength;
              }
              await writeBackupFileToNativeSafFolder(
                curSettings.folderUri,
                fileName,
                new TextDecoder('utf-8').decode(mergedBytes)
              );
            } else {
              throw commitErr;
            }
          }
        } catch (err) {
          await session.abort();
          throw err;
        }
        destinationLabel = `${curSettings.folderName ?? 'SAF Folder'}/${fileName}`;
      } else if (isNativeAndroid()) {
        const session = await openNativeChunkedWriteSession();
        try {
          await streamSerializeVadeBackupToSink(
            snapshotCore,
            async (chunk) => {
              await session.write(chunk);
            },
            streamOptions
          );
          const saved = await session.commitAsDocument(fileName, 'application/json');
          destinationLabel = saved.fileName || fileName;
        } catch (err) {
          await session.abort();
          throw err;
        }
      } else if (webBackupDirHandleRef.current) {
        const fileHandle = await webBackupDirHandleRef.current.getFileHandle(fileName, {
          create: true,
        });
        const writable = await fileHandle.createWritable();
        try {
          await streamSerializeVadeBackupToSink(
            snapshotCore,
            async (chunk) => {
              await writable.write(chunk);
            },
            streamOptions
          );
        } finally {
          await writable.close();
        }
        destinationLabel = `${webBackupDirHandleRef.current.name}/${fileName}`;
      } else {
        const parts: BlobPart[] = [];
        await streamSerializeVadeBackupToSink(
          snapshotCore,
          (chunk) => {
            const copy = new Uint8Array(chunk.byteLength);
            copy.set(chunk);
            parts.push(copy.buffer);
          },
          streamOptions
        );
        const blob = new Blob(parts, { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        a.rel = 'noopener';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
      }

      const next: AutoBackupSettings = {
        ...autoBackupSettingsRef.current,
        lastAutoBackupAt: now,
        lastAutoBackupError: undefined,
        lastAutoBackupErrorAt: undefined,
      };
      autoBackupSettingsRef.current = next;
      setAutoBackupSettings(next);
      saveAutoBackupSettings(next);
      try {
        localStorage.setItem('vade_last_backup_at', String(now));
      } catch {
        // Ignore private browsing quota errors
      }

      return { ok: true, message: `Saved ${destinationLabel}` };
    } catch (err) {
      if (isUserCancelledSafError(err)) {
        return { ok: false, message: 'Backup save cancelled.', cancelled: true };
      }
      const msg = err instanceof Error ? err.message : 'Auto-backup failed.';
      const failedState: AutoBackupSettings = {
        ...autoBackupSettingsRef.current,
        lastAutoBackupError: msg,
        lastAutoBackupErrorAt: now,
      };
      autoBackupSettingsRef.current = failedState;
      setAutoBackupSettings(failedState);
      saveAutoBackupSettings(failedState);
      return { ok: false, message: msg };
    }
  }, [
    allAnnotationsRef,
    autoBackupSettingsRef,
    booksRef,
    cardsRef,
    logsRef,
    setAutoBackupSettings,
  ]);

  const maybeRunSessionCompleteAutoBackup = useCallback(
    (now: number) => {
      const curSettings = autoBackupSettingsRef.current;
      if (
        isAutoBackupDue(curSettings, now, 'session_complete') &&
        ((isNativeAndroid() && Boolean(curSettings.folderUri)) ||
          Boolean(webBackupDirHandleRef.current))
      ) {
        void handleRunAutoBackupNow().then((res) => {
          if (!res.ok && !res.cancelled) {
            setLibraryStatusMessage(`Auto-backup failed: ${res.message}`);
            setJobAlert({
              id: `autobackup_fail_${Date.now()}`,
              title: 'Scheduled auto-backup failed',
              severity: 'warning',
              summary: res.message,
              details: [
                'Your study progress is still safely saved in local offline storage, but the scheduled backup folder write did not complete.',
                'Open Backup & Sync to re-link the backup folder or tap Retry Backup now.',
              ],
              retryLabel: 'Retry Backup',
              onRetry: () => {
                void handleRunAutoBackupNow();
              },
            });
          }
        });
      }
    },
    [autoBackupSettingsRef, handleRunAutoBackupNow, setJobAlert, setLibraryStatusMessage]
  );

  // Run scheduled daily/weekly auto-backup automatically on Android startup when a SAF folder is linked
  useEffect(() => {
    if (loading || startupAutoBackupAttemptedRef.current) return;
    startupAutoBackupAttemptedRef.current = true;
    const curSettings = autoBackupSettingsRef.current;
    if (
      isNativeAndroid() &&
      Boolean(curSettings.folderUri) &&
      booksRef.current.length > 0 &&
      isAutoBackupDue(curSettings, Date.now(), 'startup')
    ) {
      void handleRunAutoBackupNow().then((res) => {
        if (!res.ok && !res.cancelled) {
          setJobAlert({
            id: `autobackup_startup_fail_${Date.now()}`,
            title: 'Scheduled auto-backup failed',
            severity: 'warning',
            summary: res.message,
            details: [
              'Your study progress is safely saved locally, but the scheduled backup folder write could not complete.',
              'Open Backup & Restore to choose your backup folder again or retry.',
            ],
            retryLabel: 'Retry Backup',
            onRetry: () => {
              void handleRunAutoBackupNow();
            },
          });
        }
      });
    }
  }, [loading, autoBackupSettingsRef, booksRef, handleRunAutoBackupNow, setJobAlert]);

  const handleRestoreIndexBackup = useCallback(
    async (
      payload: VadeIndexBackupPayload,
      mode: IndexRestoreMode
    ): Promise<RestoreIndexBackupResult> => {
      const existingNumsByBook = await getIndexedPageNumbersByBook();

      const plan = matchIndexBackupBooksToLibrary(payload.books, booksRef.current);
      const { entriesToSave, bookIdsToClearFirst, booksUpdated, pagesAdded } =
        buildRestoredIndexEntries(plan, existingNumsByBook, mode);

      for (const clearBookId of bookIdsToClearFirst) {
        await deletePageTextIndexForBook(clearBookId);
        await intelligenceEngine.removeBook(clearBookId).catch(() => {});
      }

      if (entriesToSave.length > 0) {
        await savePageTextEntriesChunked(entriesToSave, 200);
        sharedPageTextLruCache.clear();
      }

      resetIndexedPagesSnapshot(mode === 'overwrite' || pagesAdded > 0);
      await refreshStorageDiagnostics();
      if (pagesAdded > 0 || bookIdsToClearFirst.length > 0) {
        void intelligenceEngine
          .syncBackfill(booksRef.current.map((b) => ({ id: b.id, title: b.title })))
          .catch(() => {});
      }
      return {
        restoredPages: pagesAdded,
        matchedBooks: booksUpdated > 0 ? booksUpdated : plan.matchedBookCount,
        skippedBooks: plan.unmatchedBookCount,
      };
    },
    [booksRef, refreshStorageDiagnostics, resetIndexedPagesSnapshot]
  );

  const handleRestoreBackup = useCallback(
    async (payload: VadeBackupPayload, mode: RestoreMode): Promise<RestoreBackupResult> => {
      const curSpeechPrefs = loadSpeechPreferences();
      const merged = mergeVadeBackup(
        {
          books: booksRef.current,
          annotations: allAnnotationsRef.current,
          cards: cardsRef.current,
          logs: logsRef.current,
          speechCustomRules: curSpeechPrefs.customPronunciations,
        },
        payload,
        mode
      );

      if (merged.speechCustomRules !== undefined || mode === 'replace') {
        saveSpeechPreferences({
          ...curSpeechPrefs,
          customPronunciations: merged.speechCustomRules ?? [],
        });
      }

      // Strip Android-only SAF fields when restoring onto Web so missing PDF detection works accurately
      let resolvedBooks: TextbookMeta[] = isNativeAndroid()
        ? merged.books
        : merged.books.map(({ nativeSafUri: _uri, nativeSafWritable: _w, ...portable }) => portable);

      const cardImageBlobs: Record<string, Blob> = {};
      if (merged.cardImages) {
        for (const [id, dataUrl] of Object.entries(merged.cardImages)) {
          try {
            cardImageBlobs[id] = dataUrlToBlob(dataUrl);
          } catch {
            // Skip malformed image entry safely
          }
        }
      }
      await restoreWorkspaceSnapshot({
        ...merged,
        books: resolvedBooks,
        cardImageBlobs: Object.keys(cardImageBlobs).length > 0 ? cardImageBlobs : undefined,
        replaceCardImages: mode === 'replace',
      });

      booksRef.current = resolvedBooks;
      allAnnotationsRef.current = merged.annotations;
      cardsRef.current = merged.cards;
      logsRef.current = merged.logs;
      setBooks(resolvedBooks);
      setAllAnnotations(merged.annotations);
      setCards(merged.cards);
      setLogs(merged.logs);

      if (readerState) {
        const activeBookExists = resolvedBooks.some((b) => b.id === readerState.bookId);
        if (activeBookExists) {
          setReaderAnnotations(
            merged.annotations.filter((a) => a.bookId === readerState.bookId)
          );
        } else {
          setReaderState(null);
          setReaderAnnotations([]);
        }
      }

      const accessibleSafUris = new Set<string>();
      if (isNativeAndroid()) {
        await Promise.all(
          resolvedBooks
            .filter((b) => Boolean(b.nativeSafUri))
            .map(async (b) => {
              if (!b.nativeSafUri) return;
              const ok = await checkNativeSafUriAccessible(b.nativeSafUri);
              if (ok) accessibleSafUris.add(b.nativeSafUri);
            })
        );
      }

      // Clear inaccessible Android SAF URIs that came from another device or expired install
      const deadSafBooks = resolvedBooks.filter(
        (b) => Boolean(b.nativeSafUri) && !accessibleSafUris.has(b.nativeSafUri!)
      );
      if (deadSafBooks.length > 0) {
        const deadSet = new Set(deadSafBooks.map((b) => b.id));
        resolvedBooks = resolvedBooks.map((b) => {
          if (!deadSet.has(b.id)) return b;
          const { nativeSafUri: _uri, nativeSafWritable: _w, ...cleaned } = b;
          void saveBookMeta(cleaned);
          return cleaned;
        });
        booksRef.current = resolvedBooks;
        setBooks(resolvedBooks);
      }

      const diag = await getStorageHealthDiagnostics(accessibleSafUris);
      let missingIds = new Set(diag.missingPdfBookIds);
      let autoRelinkedCount = 0;

      if (missingIds.size > 0 && isNativeAndroid() && savedTextbookFolder?.treeUri) {
        try {
          const scanned = await scanSavedTextbookFolderViaNativeSaf(savedTextbookFolder.treeUri);
          const candidates: RelinkCandidateFile[] = scanned.files.map((f) => ({
            id: f.uri,
            fileName: f.fileName,
            fileSizeBytes: f.fileSizeBytes,
            uri: f.uri,
            writable: f.writable,
          }));
          const res = await runBatchRelinkWithCandidates(candidates, {
            booksOverride: resolvedBooks,
            missingIdsOverride: missingIds,
            silentIfEmpty: true,
          });
          autoRelinkedCount = res.matchedCount;
          const matchedSet = new Set(res.matchedBookIds);
          missingIds = new Set(Array.from(missingIds).filter((id) => !matchedSet.has(id)));
        } catch {
          // Saved folder inaccessible; user can tap Auto-Relink Folder in modal/Library
        }
      }

      if (mode === 'replace') {
        await clearAllPageTextIndexes().catch(() => {});
        await intelligenceEngine.clearAll().catch(() => {});
        sharedPageTextLruCache.clear();
        resetIndexedPagesSnapshot(true);
      }

      let restoredIndexPagesCount = 0;
      if (payload.searchIndex && payload.searchIndex.length > 0) {
        try {
          const existingNumsByBook = await getIndexedPageNumbersByBook();
          const plan = matchIndexBackupBooksToLibrary(payload.searchIndex, booksRef.current);
          const restored = buildRestoredIndexEntries(
            plan,
            existingNumsByBook,
            mode === 'replace' ? 'overwrite' : 'merge'
          );
          for (const clearBookId of restored.bookIdsToClearFirst) {
            await deletePageTextIndexForBook(clearBookId);
            await intelligenceEngine.removeBook(clearBookId).catch(() => {});
          }
          if (restored.entriesToSave.length > 0) {
            await savePageTextEntriesChunked(restored.entriesToSave, 200);
            sharedPageTextLruCache.clear();
            resetIndexedPagesSnapshot(true);
            restoredIndexPagesCount = restored.pagesAdded;
          }
        } catch {
          // Non-fatal: workspace metadata already restored cleanly
        }
      }

      await refreshStorageDiagnostics();
      if (restoredIndexPagesCount > 0 || mode === 'replace') {
        void intelligenceEngine
          .syncBackfill(booksRef.current.map((b) => ({ id: b.id, title: b.title })))
          .catch(() => {});
      }
      return {
        missingPdfCount: missingIds.size,
        autoRelinkedCount,
        restoredIndexPagesCount,
      };
    },
    [
      allAnnotationsRef,
      booksRef,
      cardsRef,
      logsRef,
      readerState,
      refreshStorageDiagnostics,
      resetIndexedPagesSnapshot,
      runBatchRelinkWithCandidates,
      savedTextbookFolder,
      setAllAnnotations,
      setBooks,
      setCards,
      setLogs,
      setReaderAnnotations,
      setReaderState,
    ]
  );

  const activeReviewItem = metadataReviewQueue[0] ?? null;
  const activeMetadataModalMode: 'import' | 'edit' = activeReviewItem ? 'import' : 'edit';
  const activeMetadataModalBookId = activeReviewItem?.bookId ?? editingBookInfoId;
  const activeMetadataModalBook = useMemo(
    () =>
      activeMetadataModalBookId
        ? books.find((b) => b.id === activeMetadataModalBookId) ?? null
        : null,
    [books, activeMetadataModalBookId]
  );

  const handleCloseMetadataModal = useCallback(() => {
    if (activeReviewItem) {
      const shouldOpen = activeReviewItem.autoOpenAfterSave;
      const targetBook = booksRef.current.find((b) => b.id === activeReviewItem.bookId);
      setMetadataReviewQueue((prev) => prev.slice(1));
      if (shouldOpen && targetBook) {
        setReaderState({ bookId: targetBook.id, pageNumber: targetBook.coreStartPage });
      }
      return;
    }
    setEditingBookInfoId(null);
  }, [activeReviewItem, booksRef, setReaderState]);

  const handleSaveBookMetadata = useCallback(
    async (bookId: string, draft: BookMetadataDraft) => {
      const updated = await persistBookMetadataDraft(bookId, draft);
      if (updated) {
        setLibraryStatusMessage(`Saved book info for "${updated.title}".`);
        window.setTimeout(() => setLibraryStatusMessage(null), 3200);
      }
      if (activeReviewItem && activeReviewItem.bookId === bookId) {
        const shouldOpen = activeReviewItem.autoOpenAfterSave;
        setMetadataReviewQueue((prev) => prev.slice(1));
        if (shouldOpen && updated) {
          setReaderState({ bookId: updated.id, pageNumber: updated.coreStartPage });
        }
      } else {
        setEditingBookInfoId(null);
      }
    },
    [activeReviewItem, persistBookMetadataDraft, setLibraryStatusMessage, setReaderState]
  );

  const handleExportFixedMetadataPdf = useCallback(
    async (
      bookId: string,
      draft: BookMetadataDraft,
      onProgress: (status: string) => void
    ): Promise<{ ok: boolean; message: string }> => {
      const updated = await persistBookMetadataDraft(bookId, draft);
      if (!updated) {
        return { ok: false, message: 'Textbook record not found.' };
      }

      onProgress('Reading PDF…');
      let rawBytes: Uint8Array | null = null;
      if (updated.nativeSafUri && isNativeAndroid()) {
        rawBytes = await readFullPdfBytesFromNativeSaf(
          updated.nativeSafUri,
          updated.fileSizeBytes,
          (pct) => onProgress(`Reading PDF (${pct}%)…`)
        );
      } else {
        const blob = await getPdfBlob(updated.id);
        if (blob) {
          rawBytes = new Uint8Array(await blob.arrayBuffer());
        }
      }

      if (!rawBytes || rawBytes.byteLength === 0) {
        return {
          ok: false,
          message: 'Original PDF file is unavailable locally on this device.',
        };
      }

      onProgress('Embedding metadata…');
      const {
        buildFixedMetadataPdfFileName,
        embedMetadataIntoPdf,
        triggerWebPdfDownload,
      } = await import('../lib/pdfAnnotationWriter');
      const fixedBytes = await embedMetadataIntoPdf(rawBytes, {
        title: updated.title,
        authors: updated.bookInfo?.authors,
        edition: updated.bookInfo?.edition,
        publisher: updated.bookInfo?.publisher,
        publishYear: updated.bookInfo?.publishYear,
        isbn: updated.bookInfo?.isbn,
        overview: updated.bookInfo?.overview,
        rotationTags: updated.rotationTags,
      });

      const outFileName = buildFixedMetadataPdfFileName(updated.title, updated.fileName);

      if (isNativeAndroid()) {
        try {
          const saved = await savePdfBytesAsNewDocumentViaNativeSaf(
            outFileName,
            fixedBytes,
            (pct) => onProgress(`Saving (${pct}%)…`)
          );
          return {
            ok: true,
            message: `Saved "${saved.fileName || outFileName}" with corrected embedded PDF metadata.`,
          };
        } catch (err) {
          if (isUserCancelledSafError(err)) {
            return { ok: false, message: 'PDF export cancelled.' };
          }
          return {
            ok: false,
            message: err instanceof Error ? err.message : 'Failed to save fixed PDF on device.',
          };
        }
      }

      triggerWebPdfDownload(outFileName, fixedBytes);
      return {
        ok: true,
        message: `Downloaded "${outFileName}" with corrected embedded PDF metadata.`,
      };
    },
    [persistBookMetadataDraft]
  );

  const deletingBookImpact = useMemo(() => {
    if (!deletingBookId) return null;
    const book = books.find((b) => b.id === deletingBookId);
    if (!book) return null;
    return computeBookDeleteImpact(book, allAnnotations, cards);
  }, [deletingBookId, books, allAnnotations, cards]);

  return {
    importingStatus,
    scanBusyBookId,
    relinkNonce,
    savedTextbookFolder,
    metadataReviewQueue,
    setMetadataReviewQueue,
    editingBookInfoId,
    setEditingBookInfoId,
    deletingBookId,
    setDeletingBookId,
    deletingBookImpact,
    activeReviewItem,
    activeMetadataModalMode,
    activeMetadataModalBook,
    quickFileInputRef,
    relinkFileInputRef,
    batchRelinkFolderInputRef,
    batchRelinkResolveRef,
    handleImportFiles,
    handleNativeSafPick,
    handleDeepScanStructure,
    handleDeleteBook,
    handleConfirmDeleteBook,
    handleRelinkFileSelected,
    handleRelinkBookPdf,
    runBatchRelinkWithCandidates,
    handleAutoRelinkMissingPdfs,
    handleGrantAndScanTextbookFolder,
    handleImportFolderCandidates,
    handlePickAutoBackupFolder,
    handleRunAutoBackupNow,
    maybeRunSessionCompleteAutoBackup,
    handleRestoreBackup,
    handleRestoreIndexBackup,
    handleCloseMetadataModal,
    handleSaveBookMetadata,
    handleExportFixedMetadataPdf,
  };
}
