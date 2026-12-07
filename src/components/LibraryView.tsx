import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  Database,
  FilePlus2,
  FolderSearch,
  HardDrive,
  Link2,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  ScanText,
  Search,
  SearchCheck,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type { TextbookMeta } from '../types/vade';
import { formatTextbookByline } from '../lib/bookMetadata';
import {
  applyCorePageRange,
  formatFileSize,
  formatQuarantineReason,
  hasTopicReadingActivity,
  markAllTopicsUnreadInBook,
  markTopicUnreadInBook,
} from '../lib/topicEngine';
import { useBackHandler } from '../lib/backNavigation';
import { useDialogFocus } from '../lib/focusManagement';
import { useScrollLock } from '../lib/scrollLock';

interface LibraryViewProps {
  books: TextbookMeta[];
  importingStatus: string | null;
  storageInfo: { persisted: boolean; usageBytes?: number; quotaBytes?: number };
  scanBusyBookId: string | null;
  libraryStatusMessage: string | null;
  missingPdfBookIds: Set<string>;
  savedTextbookFolderName: string | null;
  indexedCountsByBook: Record<string, number>;
  indexingBookId: string | null;
  indexingProgressLabel: string | null;
  onEditBookInfo: (bookId: string) => void;
  onDeepScanStructure: (bookId: string) => void;
  onRelinkPdf: (bookId: string) => void;
  onAutoRelinkMissingPdfs: (mode?: 'saved_or_pick' | 'pick_new') => void;
  onIndexBookOffline: (
    bookId: string,
    options?: { forceReindex?: boolean }
  ) => void;
  onCancelIndexing: () => void;
  onImportFiles: (files: FileList | File[]) => void;
  onNativeImport?: () => void;
  onOpenBook: (bookId: string, pageNumber?: number, topicId?: string) => void;
  onUpdateBook: (updated: TextbookMeta) => void;
  onDeleteBook: (bookId: string) => void;
  onOpenBackup: () => void;
  onOpenSetup?: () => void;
}

const LIBRARY_PAGE_STEP = 24;

export const LibraryView: React.FC<LibraryViewProps> = ({
  books,
  importingStatus,
  storageInfo,
  scanBusyBookId,
  libraryStatusMessage,
  missingPdfBookIds,
  savedTextbookFolderName,
  indexedCountsByBook,
  indexingBookId,
  indexingProgressLabel,
  onEditBookInfo,
  onDeepScanStructure,
  onRelinkPdf,
  onAutoRelinkMissingPdfs,
  onIndexBookOffline,
  onCancelIndexing,
  onImportFiles,
  onNativeImport,
  onOpenBook,
  onUpdateBook,
  onDeleteBook,
  onOpenBackup,
  onOpenSetup,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const actionSheetRef = useRef<HTMLDivElement>(null);
  const inspectorRef = useRef<HTMLDivElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [visibleBookLimit, setVisibleBookLimit] = useState(LIBRARY_PAGE_STEP);
  const [inspectingBookId, setInspectingBookId] = useState<string | null>(null);
  const [actionSheetBookId, setActionSheetBookId] = useState<string | null>(null);
  const [rangeStart, setRangeStart] = useState(1);
  const [rangeEnd, setRangeEnd] = useState(1);

  useEffect(() => {
    setVisibleBookLimit(LIBRARY_PAGE_STEP);
  }, [deferredSearchQuery]);

  const filteredBooks = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();
    if (!q) return books;
    return books.filter((book) => {
      return (
        book.title.toLowerCase().includes(q) ||
        book.fileName.toLowerCase().includes(q) ||
        (book.bookInfo?.authors?.some((author) => author.toLowerCase().includes(q)) ?? false) ||
        (book.bookInfo?.edition?.toLowerCase().includes(q) ?? false) ||
        (book.rotationTags?.some((tag) => tag.toLowerCase().includes(q)) ?? false)
      );
    });
  }, [books, deferredSearchQuery]);

  const visibleBooks = useMemo(
    () => filteredBooks.slice(0, visibleBookLimit),
    [filteredBooks, visibleBookLimit]
  );

  const inspectingBook = books.find((b) => b.id === inspectingBookId) ?? null;
  const actionSheetBook = books.find((b) => b.id === actionSheetBookId) ?? null;

  useScrollLock(Boolean(inspectingBook || actionSheetBook));
  useDialogFocus(Boolean(actionSheetBook), { containerRef: actionSheetRef });
  useDialogFocus(Boolean(inspectingBook), { containerRef: inspectorRef });

  useBackHandler(
    () => {
      if (actionSheetBookId) {
        setActionSheetBookId(null);
        return true;
      }
      if (inspectingBookId) {
        setInspectingBookId(null);
        return true;
      }
      return false;
    },
    Boolean(inspectingBookId || actionSheetBookId),
    { dismissOnEscape: true }
  );

  const openInspector = (book: TextbookMeta) => {
    setInspectingBookId(book.id);
    setRangeStart(book.coreStartPage);
    setRangeEnd(book.coreEndPage);
  };

  const handleToggleTopicExcluded = (book: TextbookMeta, topicId: string) => {
    const updatedTopics = book.topics.map((t) => {
      if (t.id !== topicId) return t;
      const nextExcluded = !t.excluded;
      return {
        ...t,
        excluded: nextExcluded,
        quarantineReason: nextExcluded ? ('user_excluded' as const) : undefined,
      };
    });
    onUpdateBook({ ...book, topics: updatedTopics });
  };

  const handleApplyCoreRange = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectingBook) return;
    const updated = applyCorePageRange(inspectingBook, rangeStart, rangeEnd);
    onUpdateBook(updated);
  };

  const totalBytes = useMemo(
    () => books.reduce((sum, b) => sum + b.fileSizeBytes, 0),
    [books]
  );

  const topicStatsByBook = useMemo(() => {
    const stats = new Map<
      string,
      { activeCount: number; quarantinedCount: number; completedCount: number; pct: number }
    >();
    for (const book of books) {
      let activeCount = 0;
      let quarantinedCount = 0;
      let completedCount = 0;
      for (const topic of book.topics) {
        if (topic.excluded) {
          quarantinedCount++;
        } else {
          activeCount++;
          if (topic.status === 'completed') completedCount++;
        }
      }
      const pct = activeCount > 0 ? Math.round((completedCount / activeCount) * 100) : 0;
      stats.set(book.id, { activeCount, quarantinedCount, completedCount, pct });
    }
    return stats;
  }, [books]);

  const inspectingTopicBuckets = useMemo(() => {
    if (!inspectingBook) {
      return {
        active: [] as TextbookMeta['topics'],
        excluded: [] as TextbookMeta['topics'],
        hasAnyActivity: false,
      };
    }
    const active: TextbookMeta['topics'] = [];
    const excluded: TextbookMeta['topics'] = [];
    let hasAnyActivity = false;
    for (const topic of inspectingBook.topics) {
      if (topic.excluded) {
        excluded.push(topic);
      } else {
        active.push(topic);
        if (!hasAnyActivity && hasTopicReadingActivity(topic, inspectingBook.visitedPages)) {
          hasAnyActivity = true;
        }
      }
    }
    return { active, excluded, hasAnyActivity };
  }, [inspectingBook]);

  return (
    <div className="vade-landscape-compact mx-auto w-full max-w-6xl px-3.5 sm:px-6 lg:px-8 pt-5 pb-[calc(6.5rem+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] md:pb-12">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200/80 dark:border-[#1E252D] eink:border-b-[1.5px] eink:border-black eink-dark:border-b-[1.5px] eink-dark:border-white">
        <div className="min-w-0">
          <h1 className="font-display vade-fluid-heading font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white">
            Textbook Library
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
            <span className="font-mono-num">
              {books.length} {books.length === 1 ? 'volume' : 'volumes'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-num">{formatFileSize(totalBytes)} offline</span>
            {storageInfo.persisted && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white">
                  <HardDrive className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>Protected</span>
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 max-w-full">
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                onImportFiles(e.target.files);
                e.target.value = '';
              }
            }}
          />
          <button
            type="button"
            onClick={onOpenBackup}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black vade-fluid-btn font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] transition-colors"
          >
            <Database className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
            <span>Backup</span>
          </button>
          <button
            type="button"
            disabled={Boolean(importingStatus)}
            onClick={() => (onNativeImport ? onNativeImport() : fileInputRef.current?.click())}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black vade-fluid-btn font-semibold transition-colors disabled:opacity-50"
          >
            <FilePlus2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Import PDF</span>
          </button>
        </div>
      </div>

      {/* Dropzone & Status */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer.files?.length) {
            onImportFiles(e.dataTransfer.files);
          }
        }}
        className={`mt-4 rounded-2xl border border-dashed px-4 py-3.5 transition-colors ${
          dragOver
            ? 'border-[#1E4D45] bg-[#1E4D45]/5 dark:border-[#4DA897] dark:bg-[#4DA897]/10 eink:border-2 eink:border-black eink:bg-neutral-100 eink-dark:border-2 eink-dark:border-white eink-dark:bg-neutral-900'
            : 'border-slate-300/90 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white/60 dark:bg-[#14191F]/60 eink:bg-white eink-dark:bg-black'
        }`}
      >
        {importingStatus ? (
          <div className="flex items-center gap-2.5 text-xs sm:text-sm text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white font-medium min-w-0">
            <span className="h-4 w-4 rounded-full border-2 border-current border-t-transparent animate-spin shrink-0" />
            <span className="truncate">{importingStatus}</span>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200 min-w-0">
              Drop medical PDFs here (streamed locally offline). Bookmarks and chapters are mapped automatically.
            </p>
            <button
              type="button"
              onClick={() => (onNativeImport ? onNativeImport() : fileInputRef.current?.click())}
              className="min-h-[44px] sm:min-h-[36px] px-2 text-xs font-semibold text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white eink:underline eink-dark:underline hover:underline shrink-0"
            >
              Browse files
            </button>
          </div>
        )}
      </div>

      {missingPdfBookIds.size > 0 && (
        <div
          data-testid="batch-relink-banner"
          className="mt-3 rounded-2xl border border-amber-400/60 dark:border-amber-500/45 eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white bg-amber-50/90 dark:bg-amber-950/30 eink:bg-white eink-dark:bg-black px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 overflow-hidden"
        >
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <FolderSearch
              className="w-4 h-4 mt-0.5 text-amber-700 dark:text-amber-300 eink:text-black eink-dark:text-white shrink-0"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-semibold text-amber-950 dark:text-amber-100 eink:text-black eink-dark:text-white break-words">
                {missingPdfBookIds.size}{' '}
                {missingPdfBookIds.size === 1 ? 'textbook needs' : 'textbooks need'} a local PDF link
              </p>
              <p className="mt-0.5 text-[11px] sm:text-xs text-amber-900/90 dark:text-amber-200/90 eink:text-neutral-800 eink-dark:text-neutral-300 leading-relaxed break-words">
                Select your PDFs folder once to automatically relink all missing books while preserving highlights and flashcards.
                {savedTextbookFolderName ? ` Saved folder: ${savedTextbookFolderName}.` : ''}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={Boolean(importingStatus)}
              data-testid="batch-relink-folder-btn"
              onClick={() => onAutoRelinkMissingPdfs('saved_or_pick')}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-[38px] px-3.5 rounded-xl bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 eink:bg-black eink-dark:bg-white text-white dark:text-black eink:text-white eink-dark:text-black text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <FolderSearch className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>
                {savedTextbookFolderName ? 'Scan Saved Folder' : 'Auto-Relink from Folder'}
              </span>
            </button>
            {savedTextbookFolderName && (
              <button
                type="button"
                disabled={Boolean(importingStatus)}
                data-testid="batch-relink-change-folder-btn"
                onClick={() => onAutoRelinkMissingPdfs('pick_new')}
                className="inline-flex items-center justify-center gap-1 min-h-[44px] sm:min-h-[38px] px-3 rounded-xl border border-amber-500/50 dark:border-amber-400/50 eink:border-black eink-dark:border-white text-xs font-medium text-amber-900 dark:text-amber-200 eink:text-black eink-dark:text-white whitespace-nowrap"
              >
                <span>Choose Folder</span>
              </button>
            )}
          </div>
        </div>
      )}

      {indexingBookId && (
        <div
          role="status"
          data-testid="library-indexing-banner"
          className="mt-3 rounded-xl border border-[#1E4D45]/30 dark:border-[#4DA897]/35 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-[#1E4D45]/[0.07] dark:bg-[#4DA897]/12 eink:bg-white eink-dark:bg-black px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 overflow-hidden"
        >
          <div className="flex items-center gap-2 min-w-0 flex-1 text-xs text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
            <SearchCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span className="truncate font-mono-num">
              {indexingProgressLabel || 'Indexing full text…'}
            </span>
          </div>
          <button
            type="button"
            data-testid="library-cancel-indexing-btn"
            onClick={onCancelIndexing}
            className="inline-flex items-center gap-1 min-h-[40px] px-3 rounded-lg border border-rose-300 dark:border-rose-700 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-semibold text-rose-700 dark:text-rose-300 eink:text-black eink-dark:text-white shrink-0 whitespace-nowrap"
          >
            <Square className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>Stop</span>
          </button>
        </div>
      )}

      {libraryStatusMessage && (
        <div
          role="status"
          data-testid="library-status-banner"
          className="mt-3 rounded-xl border border-[#1E4D45]/25 dark:border-[#4DA897]/30 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-[#1E4D45]/[0.06] dark:bg-[#4DA897]/10 eink:bg-white eink-dark:bg-black px-3.5 py-2 text-xs text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white flex items-center gap-2 overflow-hidden"
        >
          <ScanText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{libraryStatusMessage}</span>
        </div>
      )}

      {/* Library Filter (when >= 4 volumes) */}
      {(books.length >= 4 || searchQuery.trim().length > 0) && (
        <div className="mt-4 flex items-center gap-2">
          <div className="relative flex-1 max-w-md min-w-0">
            <Search
              className="w-4 h-4 text-slate-400 dark:text-slate-500 eink:text-black eink-dark:text-white absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter textbooks by title, author, or filename..."
              aria-label="Filter textbooks"
              className="w-full min-h-[44px] pl-10 pr-3 rounded-xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs sm:text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 eink:placeholder:text-neutral-600 eink-dark:placeholder:text-neutral-400 focus:outline-hidden"
            />
          </div>
          {searchQuery.trim().length > 0 && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] shrink-0"
            >
              Clear
            </button>
          )}
        </div>
      )}

      {/* Book Cards Grid or Empty States */}
      {books.length === 0 ? (
        <div className="mt-6 rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-8 text-center">
          <BookOpen
            className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-600 eink:text-black eink-dark:text-white"
            aria-hidden="true"
          />
          <h2 className="mt-3 font-display text-lg font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white">
            Your textbook library is empty
          </h2>
          <p className="mt-1.5 text-xs sm:text-sm text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 max-w-md mx-auto">
            Import clinical PDFs to browse chapter topics, highlight offline, and generate FSRS flashcards locally on your device.
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              disabled={Boolean(importingStatus)}
              onClick={() => (onNativeImport ? onNativeImport() : fileInputRef.current?.click())}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold transition-colors disabled:opacity-50"
            >
              <FilePlus2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Import PDF Textbooks</span>
            </button>
            {onOpenSetup && (
              <button
                type="button"
                data-testid="library-empty-setup-btn"
                onClick={onOpenSetup}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] transition-colors"
              >
                <span>Folder Setup &amp; Restore</span>
              </button>
            )}
          </div>
        </div>
      ) : filteredBooks.length === 0 ? (
        <div className="mt-6 rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-8 text-center space-y-3">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
            No textbooks match &ldquo;{searchQuery.trim()}&rdquo;
          </p>
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-semibold text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
          >
            Clear search
          </button>
        </div>
      ) : (
      <>
      <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-4">
        {visibleBooks.map((book) => {
          const bookStats = topicStatsByBook.get(book.id) ?? {
            activeCount: 0,
            quarantinedCount: 0,
            completedCount: 0,
            pct: 0,
          };
          const { activeCount, quarantinedCount, completedCount, pct } = bookStats;

          const isMissingPdf = missingPdfBookIds.has(book.id);
          const indexedPages = Math.min(book.totalPages, indexedCountsByBook[book.id] ?? 0);
          const indexedPct =
            book.totalPages > 0 ? Math.round((indexedPages / book.totalPages) * 100) : 0;
          const isIndexingThis = indexingBookId === book.id;
          const byline = formatTextbookByline(book);

          const detectionLabel =
            book.detectionMethod === 'outline'
              ? 'Publisher TOC'
              : book.detectionMethod === 'deep_scan'
                ? 'Deep scan'
                : book.detectionMethod === 'typography'
                  ? 'Typography'
                  : 'Range-based';

          return (
            <article
              key={book.id}
              data-testid={`library-book-card-${book.id}`}
              className="min-w-0 overflow-hidden rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-5 flex flex-col justify-between"
            >
              <div className="min-w-0">
                <div className="flex items-start justify-between gap-2 min-w-0">
                  <div className="min-w-0 flex-1">
                    <h2 className="font-display vade-fluid-card-title font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white break-words">
                      {book.title}
                    </h2>
                    {byline && (
                      <p
                        data-testid={`book-byline-${book.id}`}
                        className="mt-0.5 text-xs text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200 truncate"
                      >
                        {byline}
                      </p>
                    )}
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 truncate">
                      {book.fileName} ·{' '}
                      <span className="font-mono-num">{formatFileSize(book.fileSizeBytes)}</span> ·{' '}
                      <span className="font-mono-num">{book.totalPages}</span> pp.
                    </p>
                  </div>

                  <button
                    type="button"
                    data-testid={`book-actions-btn-${book.id}`}
                    onClick={() => setActionSheetBookId(book.id)}
                    aria-label={`Manage ${book.title}`}
                    title="Manage textbook, indexing & metadata"
                    className={`min-h-[44px] min-w-[44px] -mr-1.5 -mt-1 flex items-center justify-center rounded-xl transition-colors shrink-0 ${
                      isMissingPdf
                        ? 'text-amber-700 dark:text-amber-300 eink:text-black eink-dark:text-white bg-amber-50 dark:bg-amber-950/35 eink:border eink:border-black eink-dark:border eink-dark:border-white'
                        : 'text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-[#1E4D45] dark:hover:text-[#66BFAF] hover:bg-slate-100 dark:hover:bg-[#1E252D]'
                    }`}
                  >
                    <MoreHorizontal className="w-5 h-5" aria-hidden="true" />
                  </button>
                </div>

                {isMissingPdf && (
                  <div
                    data-testid={`missing-pdf-notice-${book.id}`}
                    className="mt-3 pt-3 border-t border-amber-400/50 dark:border-amber-500/40 eink:border-black eink-dark:border-white flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      <AlertTriangle className="w-4 h-4 mt-0.5 text-amber-700 dark:text-amber-400 eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                      <p className="text-xs text-amber-900 dark:text-amber-200 eink:text-black eink-dark:text-white leading-snug">
                        Local PDF missing or moved. Highlights, bookmarks &amp; progress are preserved.
                      </p>
                    </div>
                    <button
                      type="button"
                      data-testid={`relink-pdf-btn-${book.id}`}
                      onClick={() => onRelinkPdf(book.id)}
                      className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-xl bg-amber-600 hover:bg-amber-700 eink:bg-black eink-dark:bg-white text-white eink-dark:text-black text-xs font-semibold shrink-0"
                    >
                      <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Relink PDF</span>
                    </button>
                  </div>
                )}

                {/* Progress + Clean Unboxed Metadata */}
                <div className="mt-4">
                  <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                    <span className="min-w-0 truncate">
                      <span className="font-mono-num font-medium text-slate-800 dark:text-slate-200 eink:text-black eink-dark:text-white">
                        {completedCount}/{activeCount}
                      </span>{' '}
                      topics ·{' '}
                      <span className="font-mono-num">{quarantinedCount}</span> hidden
                    </span>
                    <span className="font-mono-num font-medium text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white shrink-0">
                      {pct}%
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-100 dark:bg-[#1E252D] eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>

                {/* Unboxed Metadata Line */}
                <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                  <span className="inline-flex items-center gap-1 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white">
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{detectionLabel}</span>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-num">
                    pp. {book.coreStartPage}–{book.coreEndPage}
                  </span>
                  {book.unsavedAnnotationCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-amber-700 dark:text-amber-400 eink:text-black eink-dark:text-white font-medium">
                        {book.unsavedAnnotationCount} unsaved
                      </span>
                    </>
                  )}
                  {(indexedPages > 0 || isIndexingThis) && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white">
                        {isIndexingThis ? 'Indexing…' : `${indexedPct}% searchable`}
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* Footer Actions */}
              <div className="mt-4 pt-3.5 border-t border-slate-100 dark:border-[#1E252D] eink:border-neutral-300 eink-dark:border-neutral-700 grid grid-cols-[minmax(0,1.55fr)_minmax(0,0.95fr)] gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    if (isMissingPdf) {
                      onRelinkPdf(book.id);
                      return;
                    }
                    const targetPage = book.lastViewedPage ?? book.coreStartPage;
                    const matchedTopic = book.topics.find(
                      (t) => !t.excluded && targetPage >= t.startPage && targetPage <= t.endPage
                    );
                    onOpenBook(book.id, targetPage, matchedTopic?.id);
                  }}
                  className="min-w-0 inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 sm:px-3.5 py-2 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black vade-fluid-btn font-semibold transition-colors"
                >
                  {isMissingPdf ? (
                    <>
                      <Link2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">Relink PDF</span>
                    </>
                  ) : (
                    <>
                      <BookOpen className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span className="truncate tabular-nums">
                        {book.lastViewedPage ? `Continue · p.${book.lastViewedPage}` : 'Open PDF'}
                      </span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => openInspector(book)}
                  className="min-w-0 inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 sm:px-3.5 py-2 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white vade-fluid-btn font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] transition-colors"
                >
                  <SlidersHorizontal className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">Outline</span>
                </button>
              </div>
            </article>
          );
        })}
      </div>

      {filteredBooks.length > visibleBookLimit && (
        <div className="mt-5 flex justify-center">
          <button
            type="button"
            onClick={() => setVisibleBookLimit((lim) => lim + LIBRARY_PAGE_STEP)}
            className="min-h-[44px] px-5 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B] transition-colors font-mono-num"
          >
            Show more textbooks ({filteredBooks.length - visibleBookLimit} remaining)
          </button>
        </div>
      )}
      </>
      )}

      {/* Book Actions Sheet */}
      {actionSheetBook && (() => {
        const isScanBusy = scanBusyBookId === actionSheetBook.id;
        const isMissingPdf = missingPdfBookIds.has(actionSheetBook.id);
        const indexedPages = Math.min(
          actionSheetBook.totalPages,
          indexedCountsByBook[actionSheetBook.id] ?? 0
        );
        const indexedPct =
          actionSheetBook.totalPages > 0
            ? Math.round((indexedPages / actionSheetBook.totalPages) * 100)
            : 0;
        const isIndexingThis = indexingBookId === actionSheetBook.id;

        const closeSheet = () => setActionSheetBookId(null);

        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="book-actions-sheet-title"
            data-testid="book-actions-sheet"
            onClick={closeSheet}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs overscroll-none p-0 sm:p-4 vade-backdrop-in"
          >
            <div
              ref={actionSheetRef}
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-md max-h-[88dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#232B35] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white shadow-2xl overflow-hidden pb-safe vade-sheet-up sm:vade-modal-in"
            >
              <div className="sm:hidden flex justify-center pt-2.5 pb-1" aria-hidden="true">
                <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600 eink:bg-black eink-dark:bg-white" />
              </div>

              <div className="px-5 py-3.5 border-b border-slate-200/80 dark:border-[#232B35] eink:border-black eink-dark:border-white flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2
                    id="book-actions-sheet-title"
                    className="font-display text-base font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white truncate"
                  >
                    {actionSheetBook.title}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 font-mono-num truncate">
                    {actionSheetBook.totalPages} pp. · {formatFileSize(actionSheetBook.fileSizeBytes)}
                    {indexedPages > 0 ? ` · ${indexedPct}% searchable` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={closeSheet}
                  aria-label="Close book actions"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-3 overflow-y-auto overscroll-contain space-y-1">
                <button
                  type="button"
                  data-testid={`sheet-edit-book-info-${actionSheetBook.id}`}
                  onClick={() => {
                    const id = actionSheetBook.id;
                    closeSheet();
                    onEditBookInfo(id);
                  }}
                  className="w-full min-h-[48px] px-3.5 rounded-xl flex items-center gap-3 text-left text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F]"
                >
                  <Pencil className="w-4 h-4 text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                  <span className="truncate">Edit Book Info &amp; Export Fixed PDF</span>
                </button>

                {!isMissingPdf && (
                  <>
                    <button
                      type="button"
                      disabled={Boolean(indexingBookId) && !isIndexingThis}
                      data-testid={`sheet-index-offline-${actionSheetBook.id}`}
                      onClick={() => {
                        const id = actionSheetBook.id;
                        closeSheet();
                        if (isIndexingThis) {
                          onCancelIndexing();
                        } else {
                          onIndexBookOffline(id, {
                            forceReindex: indexedPct >= 100,
                          });
                        }
                      }}
                      className="w-full min-h-[48px] px-3.5 rounded-xl flex items-center justify-between gap-3 text-left text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] disabled:opacity-50"
                    >
                      <span className="inline-flex items-center gap-3 min-w-0">
                        <SearchCheck className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                        <span className="truncate">
                          {isIndexingThis
                            ? 'Stop Indexing'
                            : indexedPct >= 100
                              ? 'Rebuild Search Index'
                              : indexedPages > 0
                                ? 'Resume Search Indexing'
                                : 'Index Full Text Offline'}
                        </span>
                      </span>
                      <span className="font-mono-num text-xs text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-300 shrink-0">
                        {indexedPct}%
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={isScanBusy}
                      data-testid={`sheet-deep-scan-${actionSheetBook.id}`}
                      onClick={() => {
                        const id = actionSheetBook.id;
                        closeSheet();
                        onDeepScanStructure(id);
                      }}
                      className="w-full min-h-[48px] px-3.5 rounded-xl flex items-center gap-3 text-left text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] disabled:opacity-50"
                    >
                      <ScanText className="w-4 h-4 text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                      <span className="truncate">Deep Scan Structure (Offline TOC)</span>
                    </button>
                  </>
                )}

                <button
                  type="button"
                  data-testid={`sheet-relink-pdf-${actionSheetBook.id}`}
                  onClick={() => {
                    const id = actionSheetBook.id;
                    closeSheet();
                    onRelinkPdf(id);
                  }}
                  className="w-full min-h-[48px] px-3.5 rounded-xl flex items-center gap-3 text-left text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F]"
                >
                  <Link2 className="w-4 h-4 text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                  <span className="truncate">Relink Local PDF File</span>
                </button>

                <div className="my-1.5 border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white" />

                <button
                  type="button"
                  data-testid={`sheet-delete-book-${actionSheetBook.id}`}
                  onClick={() => {
                    const id = actionSheetBook.id;
                    closeSheet();
                    onDeleteBook(id);
                  }}
                  className="w-full min-h-[48px] px-3.5 rounded-xl flex items-center gap-3 text-left text-sm font-medium text-rose-700 dark:text-rose-400 eink:text-black eink-dark:text-white hover:bg-rose-50 dark:hover:bg-rose-950/35"
                >
                  <Trash2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">Remove Textbook from Library</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Outline & Core Reading Range Inspector Modal */}
      {inspectingBook && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="inspector-title"
          onClick={() => setInspectingBookId(null)}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs overscroll-none p-0 sm:p-4 vade-backdrop-in"
        >
          <div
            ref={inspectorRef}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-2xl max-h-[88dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#232B35] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white shadow-2xl overflow-hidden pb-safe vade-sheet-up sm:vade-modal-in"
          >
            <div className="sm:hidden flex justify-center pt-2.5 pb-0.5" aria-hidden="true">
              <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600 eink:bg-black eink-dark:bg-white" />
            </div>

            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-[#232B35] eink:border-black eink-dark:border-white flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2
                  id="inspector-title"
                  className="font-display text-base sm:text-lg font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white truncate"
                >
                  {inspectingBook.title}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                  Topics, offline structure scan &amp; core page range
                </p>
              </div>
              <button
                type="button"
                aria-label="Close topic inspector"
                onClick={() => setInspectingBookId(null)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-6 overflow-y-auto overscroll-contain space-y-5">
              {/* Deep Scan Bar */}
              <div className="rounded-xl bg-[#1E4D45]/[0.05] dark:bg-[#4DA897]/10 eink:bg-white eink-dark:bg-black border border-[#1E4D45]/25 dark:border-[#4DA897]/30 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-3.5 flex flex-wrap items-center justify-between gap-2.5">
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
                    Offline Deep Scan Structure
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-300 eink:text-neutral-800 eink-dark:text-neutral-300">
                    Parses printed Table of Contents and chapter headings for PDFs without bookmarks.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={scanBusyBookId === inspectingBook.id}
                  data-testid="deep-scan-structure-btn"
                  onClick={() => onDeepScanStructure(inspectingBook.id)}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold transition-colors disabled:opacity-50 shrink-0 whitespace-nowrap"
                >
                  <ScanText
                    className={`w-3.5 h-3.5 ${scanBusyBookId === inspectingBook.id ? 'animate-pulse' : ''}`}
                    aria-hidden="true"
                  />
                  <span>
                    {scanBusyBookId === inspectingBook.id ? 'Scanning…' : 'Deep Scan Structure'}
                  </span>
                </button>
              </div>

              {/* Core Page Range Override */}
              <form
                onSubmit={handleApplyCoreRange}
                className="rounded-xl bg-slate-50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border border-slate-200/80 dark:border-[#1E252D] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-4"
              >
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                  Core Reading Range (1–{inspectingBook.totalPages})
                </p>
                <div className="mt-3 flex flex-wrap items-end gap-2.5">
                  <div>
                    <label
                      htmlFor="core-start-page"
                      className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300"
                    >
                      First Page
                    </label>
                    <input
                      id="core-start-page"
                      type="number"
                      min={1}
                      max={inspectingBook.totalPages}
                      value={rangeStart}
                      onChange={(e) => setRangeStart(Number(e.target.value))}
                      className="mt-1 w-24 min-h-[40px] px-2.5 rounded-lg border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black font-mono-num text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="core-end-page"
                      className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300"
                    >
                      Last Page
                    </label>
                    <input
                      id="core-end-page"
                      type="number"
                      min={rangeStart}
                      max={inspectingBook.totalPages}
                      value={rangeEnd}
                      onChange={(e) => setRangeEnd(Number(e.target.value))}
                      className="mt-1 w-24 min-h-[40px] px-2.5 rounded-lg border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black font-mono-num text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white"
                    />
                  </div>
                  <button
                    type="submit"
                    className="min-h-[40px] px-4 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold transition-colors"
                  >
                    Apply
                  </button>
                </div>
              </form>

              {/* Active Topics */}
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                    Active Topics ({inspectingTopicBuckets.active.length})
                  </h3>
                  {inspectingTopicBuckets.hasAnyActivity && (
                    <button
                      type="button"
                      data-testid="inspector-mark-all-unread-btn"
                      onClick={() => onUpdateBook(markAllTopicsUnreadInBook(inspectingBook))}
                      className="inline-flex items-center gap-1 min-h-[40px] px-2.5 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border eink:border-black eink-dark:border eink-dark:border-white text-[11px] font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1E252D]"
                    >
                      <RotateCcw className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span>Mark all unread</span>
                    </button>
                  )}
                </div>
                <div className="mt-2 divide-y divide-slate-100 dark:divide-[#1E252D] eink:divide-black eink-dark:divide-white border border-slate-200/80 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white rounded-2xl overflow-hidden">
                  {inspectingTopicBuckets.active.map((topic) => {
                      const hasActivity = hasTopicReadingActivity(topic, inspectingBook.visitedPages);
                      const isDone = (topic.status as string) === 'completed';
                      return (
                        <div key={topic.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2 min-w-0">
                          <button
                            type="button"
                            onClick={() => {
                              setInspectingBookId(null);
                              onOpenBook(inspectingBook.id, topic.startPage, topic.id);
                            }}
                            className="min-w-0 flex-1 text-left group"
                          >
                            <p className="text-xs sm:text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white group-hover:text-[#1E4D45] dark:group-hover:text-[#66BFAF] truncate">
                              {topic.title}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 font-mono-num">
                              pp. {topic.startPage}–{topic.endPage} ({topic.pageCount}p)
                              {isDone
                                ? ` · Done${topic.confidence ? ` (${topic.confidence})` : ''}`
                                : hasActivity
                                ? ' · In progress'
                                : ''}
                            </p>
                          </button>
                          <div className="flex items-center gap-1 shrink-0">
                            {hasActivity && (
                              <button
                                type="button"
                                data-testid={`inspector-unread-${topic.id}`}
                                onClick={() => onUpdateBook(markTopicUnreadInBook(inspectingBook, topic.id))}
                                className="inline-flex items-center gap-1 min-h-[44px] sm:min-h-[36px] px-2.5 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border eink:border-black eink-dark:border eink-dark:border-white text-[11px] font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1E252D]"
                              >
                                <RotateCcw className="w-3 h-3 shrink-0" aria-hidden="true" />
                                <span>Unread</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleToggleTopicExcluded(inspectingBook, topic.id)}
                              className="min-h-[44px] sm:min-h-[36px] px-2.5 rounded-xl text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1E252D]"
                            >
                              Hide
                            </button>
                          </div>
                        </div>
                      );
                    })}
                </div>
              </div>

              {/* Excluded Topics */}
              <div>
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white">
                  Hidden ({inspectingTopicBuckets.excluded.length})
                </h3>
                <div className="mt-2 divide-y divide-slate-100 dark:divide-[#1E252D] eink:divide-black eink-dark:divide-white border border-slate-200/70 dark:border-[#1E252D] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white rounded-xl overflow-hidden">
                  {inspectingTopicBuckets.excluded.map((topic) => (
                      <div
                        key={topic.id}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-slate-50/50 dark:bg-[#0E1217]/50 eink:bg-white eink-dark:bg-black"
                      >
                        <div className="min-w-0">
                          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 line-through truncate">
                            {topic.title}
                          </p>
                          <p className="text-[11px] text-slate-400 dark:text-slate-500 eink:text-neutral-600 eink-dark:text-neutral-400 truncate">
                            <span className="font-mono-num">
                              pp. {topic.startPage}–{topic.endPage}
                            </span>{' '}
                            · {formatQuarantineReason(topic.quarantineReason)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleToggleTopicExcluded(inspectingBook, topic.id)}
                          className="inline-flex items-center gap-1 min-h-[44px] sm:min-h-[40px] px-2.5 rounded-lg text-xs font-medium text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1E252D] shrink-0"
                        >
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Include</span>
                        </button>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
