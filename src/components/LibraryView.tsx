import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Database,
  ExternalLink,
  FilePlus2,
  FolderSearch,
  HardDrive,
  Library,
  Link2,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  ScanText,
  SearchCheck,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { TextbookMeta } from '../types/vade';
import { formatTextbookByline } from '../lib/bookMetadata';
import {
  applyCorePageRange,
  formatFileSize,
  formatQuarantineReason,
} from '../lib/topicEngine';
import {
  normalizeRotationTag,
  ROTATION_TAG_GROUPS,
  type RotationTagCategoryId,
} from '../lib/rotationFocus';
import { useBackHandler } from '../lib/backNavigation';

interface LibraryViewProps {
  books: TextbookMeta[];
  activeBookId: string | null;
  onSelectActiveBook: (bookId: string) => void;
  importingStatus: string | null;
  storageInfo: { persisted: boolean; usageBytes?: number; quotaBytes?: number };
  isOnline: boolean;
  scanBusyBookId: string | null;
  libraryStatusMessage: string | null;
  missingPdfBookIds: Set<string>;
  savedTextbookFolderName: string | null;
  indexedCountsByBook: Record<string, number>;
  indexStatsByBook?: Record<string, { total: number; v2: number; legacy: number; bytes: number }>;
  indexingBookId: string | null;
  indexingProgressLabel: string | null;
  onFetchBookInfo: (bookId: string) => void;
  onEditBookInfo: (bookId: string) => void;
  onDeepScanStructure: (bookId: string) => void;
  onRelinkPdf: (bookId: string) => void;
  onAutoRelinkMissingPdfs: (mode?: 'saved_or_pick' | 'pick_new') => void;
  onIndexBookOffline: (
    bookId: string,
    options?: { forceReindex?: boolean; upgradeLegacyOnly?: boolean }
  ) => void;
  onCancelIndexing: () => void;
  onImportFiles: (files: FileList | File[]) => void;
  onNativeImport?: () => void;
  onOpenBook: (bookId: string, pageNumber?: number, topicId?: string) => void;
  onUpdateBook: (updated: TextbookMeta) => void;
  onDeleteBook: (bookId: string) => void;
  onOpenBackup: () => void;
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  books,
  activeBookId,
  onSelectActiveBook,
  importingStatus,
  storageInfo,
  isOnline,
  scanBusyBookId,
  libraryStatusMessage,
  missingPdfBookIds,
  savedTextbookFolderName,
  indexedCountsByBook,
  indexStatsByBook,
  indexingBookId,
  indexingProgressLabel,
  onFetchBookInfo,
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
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [inspectingBookId, setInspectingBookId] = useState<string | null>(null);
  const [actionSheetBookId, setActionSheetBookId] = useState<string | null>(null);
  const [sheetTagEditorOpen, setSheetTagEditorOpen] = useState(false);
  const [rangeStart, setRangeStart] = useState(1);
  const [rangeEnd, setRangeEnd] = useState(1);
  const [customTagDraft, setCustomTagDraft] = useState('');
  const [tagEditorTopicId, setTagEditorTopicId] = useState<string | null>(null);
  const [activeTagCategory, setActiveTagCategory] = useState<RotationTagCategoryId>('subspecialties');

  const inspectingBook = books.find((b) => b.id === inspectingBookId) ?? null;
  const actionSheetBook = books.find((b) => b.id === actionSheetBookId) ?? null;

  useBackHandler(
    () => {
      if (actionSheetBookId) {
        setActionSheetBookId(null);
        setSheetTagEditorOpen(false);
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
    setTagEditorTopicId(null);
  };

  const handleToggleBookTag = (book: TextbookMeta, rawTag: string) => {
    const clean = normalizeRotationTag(rawTag);
    if (!clean) return;
    const current = book.rotationTags ?? [];
    const exists = current.some((t) => t.toLowerCase() === clean.toLowerCase());
    const nextTags = exists
      ? current.filter((t) => t.toLowerCase() !== clean.toLowerCase())
      : [...current, clean];
    onUpdateBook({
      ...book,
      rotationTags: nextTags.length > 0 ? nextTags : undefined,
    });
  };

  const handleToggleTopicTag = (book: TextbookMeta, topicId: string, rawTag: string) => {
    const clean = normalizeRotationTag(rawTag);
    if (!clean) return;
    const updatedTopics = book.topics.map((t) => {
      if (t.id !== topicId) return t;
      const current = t.rotationTags ?? [];
      const exists = current.some((x) => x.toLowerCase() === clean.toLowerCase());
      const nextTags = exists
        ? current.filter((x) => x.toLowerCase() !== clean.toLowerCase())
        : [...current, clean];
      return {
        ...t,
        rotationTags: nextTags.length > 0 ? nextTags : undefined,
      };
    });
    onUpdateBook({ ...book, topics: updatedTopics });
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

  const totalBytes = books.reduce((sum, b) => sum + b.fileSizeBytes, 0);

  return (
    <div className="vade-landscape-compact mx-auto w-full max-w-6xl px-3.5 sm:px-6 lg:px-8 pt-5 pb-24 md:pb-12">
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
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black vade-fluid-btn font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 transition-colors"
          >
            <Database className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
            <span>Backup</span>
          </button>
          <button
            type="button"
            disabled={Boolean(importingStatus)}
            onClick={() => (onNativeImport ? onNativeImport() : fileInputRef.current?.click())}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink:hover:bg-neutral-800 eink-dark:bg-white eink-dark:hover:bg-neutral-200 text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black vade-fluid-btn font-semibold transition-colors disabled:opacity-50 eink:disabled:opacity-100 eink:disabled:bg-white eink:disabled:text-neutral-700 eink:disabled:border-[1.5px] eink:disabled:border-dashed eink:disabled:border-black eink-dark:disabled:opacity-100 eink-dark:disabled:bg-black eink-dark:disabled:text-neutral-300 eink-dark:disabled:border-[1.5px] eink-dark:disabled:border-dashed eink-dark:disabled:border-white"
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
              Drop medical PDFs here (up to 500 MB streamed locally). TOC parsed automatically, or run Deep Scan Structure offline.
            </p>
            <button
              type="button"
              onClick={() => (onNativeImport ? onNativeImport() : fileInputRef.current?.click())}
              className="min-h-[36px] text-xs font-semibold text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white eink:underline eink-dark:underline hover:underline shrink-0"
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
                Select your PDFs folder once to automatically match &amp; relink all missing books by filename, size, and title—preserving all highlights and FSRS cards.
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
              className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3.5 rounded-xl bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 eink:bg-black eink-dark:bg-white text-white dark:text-black eink:text-white eink-dark:text-black text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap"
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
                className="inline-flex items-center justify-center gap-1 min-h-[38px] px-3 rounded-xl border border-amber-500/50 dark:border-amber-400/50 eink:border-black eink-dark:border-white text-xs font-medium text-amber-900 dark:text-amber-200 eink:text-black eink-dark:text-white whitespace-nowrap"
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
              {indexingProgressLabel || 'Indexing offline search text…'}
            </span>
          </div>
          <button
            type="button"
            data-testid="library-cancel-indexing-btn"
            onClick={onCancelIndexing}
            className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-lg border border-rose-300 dark:border-rose-700 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-semibold text-rose-700 dark:text-rose-300 eink:text-black eink-dark:text-white hover:bg-rose-50 dark:hover:bg-rose-950/40 eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 shrink-0 whitespace-nowrap"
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

      {/* Calm 3-Tier Book Cards Grid — Progressive Disclosure via Manage Sheet */}
      <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-4">
        {books.map((book) => {
          const activeTopics = book.topics.filter((t) => !t.excluded);
          const quarantinedTopics = book.topics.filter((t) => t.excluded);
          const completedCount = activeTopics.filter((t) => t.status === 'completed').length;
          const pct =
            activeTopics.length > 0
              ? Math.round((completedCount / activeTopics.length) * 100)
              : 0;

          const isSelectedOnToday = activeBookId === book.id;
          const isMissingPdf = missingPdfBookIds.has(book.id);
          const indexedPages = Math.min(book.totalPages, indexedCountsByBook[book.id] ?? 0);
          const bookIdxStats = indexStatsByBook?.[book.id];
          const legacyIndexedPages = bookIdxStats?.legacy ?? 0;
          const indexedPct =
            book.totalPages > 0 ? Math.round((indexedPages / book.totalPages) * 100) : 0;
          const isIndexingThis = indexingBookId === book.id;
          const cachedInfo = book.bookInfo ?? book.aiProfile;
          const byline = formatTextbookByline(book);

          const detectionLabel =
            book.detectionMethod === 'outline'
              ? 'Publisher TOC'
              : book.detectionMethod === 'deep_scan'
              ? 'Deep scan'
              : book.detectionMethod === 'ai_detected'
              ? 'Structured sections'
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
                {/* Tier 1: Calm Header with Single 44×44px Manage Trigger */}
                <div className="flex items-start justify-between gap-2 min-w-0">
                  <div className="min-w-0 flex-1">
                    {isSelectedOnToday && (
                      <p className="mb-1 inline-flex items-center gap-1 text-[11px] font-semibold text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white">
                        <Compass className="w-3 h-3 shrink-0" aria-hidden="true" />
                        <span>Active on Today</span>
                      </p>
                    )}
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
                    onClick={() => {
                      setActionSheetBookId(book.id);
                      setSheetTagEditorOpen(false);
                      setCustomTagDraft('');
                    }}
                    aria-label={`Manage ${book.title}`}
                    title="Manage textbook, tags, indexing & metadata"
                    className={`min-h-[44px] min-w-[44px] -mr-1.5 -mt-1 flex items-center justify-center rounded-xl transition-colors shrink-0 ${
                      isMissingPdf
                        ? 'text-amber-700 dark:text-amber-300 eink:text-black eink-dark:text-white bg-amber-50 dark:bg-amber-950/35 eink:border eink:border-black eink-dark:border eink-dark:border-white'
                        : 'text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-[#1E4D45] dark:hover:text-[#66BFAF] hover:bg-slate-100 dark:hover:bg-[#1E252D] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900'
                    }`}
                  >
                    <MoreHorizontal className="w-5 h-5" aria-hidden="true" />
                  </button>
                </div>

                {/* Missing Local PDF Warning & 1-Tap Relink */}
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

                {/* Tier 2: Progress + Clean Unboxed Metadata */}
                <div className="mt-4">
                  <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                    <span className="min-w-0 truncate">
                      <span className="font-mono-num font-medium text-slate-800 dark:text-slate-200 eink:text-black eink-dark:text-white">
                        {completedCount}/{activeTopics.length}
                      </span>{' '}
                      sections ·{' '}
                      <span className="font-mono-num">{quarantinedTopics.length}</span> excluded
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

                {/* Unboxed Metadata Line (Zero static pill boxes) */}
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
                        {isIndexingThis
                          ? 'Indexing…'
                          : `${indexedPct}% indexed${
                              legacyIndexedPages > 0 ? ' (legacy)' : indexedPct === 100 ? ' · v2' : ''
                            }`}
                      </span>
                    </>
                  )}
                </div>

                {/* Quiet Unboxed Rotation Tags (dot-separated text, no pill clutter) */}
                {(book.rotationTags?.length ?? 0) > 0 && (
                  <p className="mt-2 flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200 truncate">
                    <Tag className="w-3 h-3 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                    <span className="truncate">{book.rotationTags!.join(' · ')}</span>
                  </p>
                )}

                {/* Single-Elevation Hairline-Divided Cached Book Info (zero nested boxes) */}
                {cachedInfo && (
                  <div
                    data-testid={`book-info-${book.id}`}
                    className="mt-3 pt-3 border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white space-y-1"
                  >
                    <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white truncate max-w-full">
                      <Library className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span className="truncate">
                        {cachedInfo.editionContext || cachedInfo.clinicalScope}
                      </span>
                    </p>
                    <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-neutral-200 line-clamp-2">
                      {cachedInfo.overview}
                    </p>
                    {cachedInfo.sources.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-300">
                        {cachedInfo.sources
                          .filter((src) => /^https?:\/\//i.test(src.uri))
                          .slice(0, 2)
                          .map((src) => (
                            <a
                              key={src.uri}
                              href={src.uri}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-0.5 hover:underline truncate max-w-[160px]"
                            >
                              <span className="truncate">{src.title}</span>
                              <ExternalLink className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                            </a>
                          ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Tier 3: Clean 2-Button Footer (>= 44px touch targets) */}
              <div className="mt-4 pt-3.5 border-t border-slate-100 dark:border-[#1E252D] eink:border-neutral-300 eink-dark:border-neutral-700 grid grid-cols-[minmax(0,1.55fr)_minmax(0,0.95fr)] gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    if (isMissingPdf) {
                      onRelinkPdf(book.id);
                      return;
                    }
                    const targetPage = book.lastViewedPage ?? book.coreStartPage;
                    const matchedTopic = activeTopics.find(
                      (t) => targetPage >= t.startPage && targetPage <= t.endPage
                    );
                    onOpenBook(book.id, targetPage, matchedTopic?.id);
                  }}
                  className="min-w-0 inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 sm:px-3.5 py-2 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink:hover:bg-neutral-800 eink-dark:bg-white eink-dark:hover:bg-neutral-200 text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black vade-fluid-btn font-semibold transition-colors"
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
                  className="min-w-0 inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 sm:px-3.5 py-2 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white vade-fluid-btn font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 transition-colors"
                >
                  <SlidersHorizontal className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">Outline</span>
                </button>
              </div>
            </article>
          );
        })}
      </div>

      {/* Book Actions Progressive Disclosure Sheet */}
      {actionSheetBook && (() => {
        const isSelectedOnToday = activeBookId === actionSheetBook.id;
        const isScanBusy = scanBusyBookId === actionSheetBook.id;
        const isMissingPdf = missingPdfBookIds.has(actionSheetBook.id);
        const indexedPages = Math.min(
          actionSheetBook.totalPages,
          indexedCountsByBook[actionSheetBook.id] ?? 0
        );
        const bookIdxStats = indexStatsByBook?.[actionSheetBook.id];
        const legacyIndexedPages = bookIdxStats?.legacy ?? 0;
        const indexedPct =
          actionSheetBook.totalPages > 0
            ? Math.round((indexedPages / actionSheetBook.totalPages) * 100)
            : 0;
        const isIndexingThis = indexingBookId === actionSheetBook.id;
        const cachedInfo = actionSheetBook.bookInfo ?? actionSheetBook.aiProfile;

        const closeSheet = () => {
          setActionSheetBookId(null);
          setSheetTagEditorOpen(false);
          setCustomTagDraft('');
        };

        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="book-actions-sheet-title"
            data-testid="book-actions-sheet"
            onClick={closeSheet}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs p-0 sm:p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-md max-h-[88dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#232B35] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white shadow-2xl overflow-hidden pb-safe"
            >
              {/* Mobile sheet handle */}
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
                    {indexedPages > 0 ? ` · ${indexedPct}% indexed` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={closeSheet}
                  aria-label="Close book actions"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-3 overflow-y-auto space-y-1">
                <button
                  type="button"
                  data-testid={`sheet-set-active-${actionSheetBook.id}`}
                  onClick={() => {
                    onSelectActiveBook(actionSheetBook.id);
                    closeSheet();
                  }}
                  className="w-full min-h-[48px] px-3.5 rounded-xl flex items-center justify-between gap-3 text-left text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
                >
                  <span className="inline-flex items-center gap-3 min-w-0">
                    <Compass className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      {isSelectedOnToday ? "Active on Today's Desk" : "Set Active on Today's Desk"}
                    </span>
                  </span>
                  {isSelectedOnToday && (
                    <Check className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                  )}
                </button>

                {/* Inline Expandable Rotation Tags Editor */}
                <div>
                  <button
                    type="button"
                    data-testid={`sheet-manage-tags-${actionSheetBook.id}`}
                    aria-expanded={sheetTagEditorOpen}
                    onClick={() => setSheetTagEditorOpen((v) => !v)}
                    className="w-full min-h-[48px] px-3.5 rounded-xl flex items-center justify-between gap-3 text-left text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
                  >
                    <span className="inline-flex items-center gap-3 min-w-0">
                      <Tag className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                      <span className="truncate">
                        Manage Rotation Tags
                        {(actionSheetBook.rotationTags?.length ?? 0) > 0
                          ? ` (${actionSheetBook.rotationTags!.length})`
                          : ''}
                      </span>
                    </span>
                    {sheetTagEditorOpen ? (
                      <ChevronUp className="w-4 h-4 text-slate-400 eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-400 eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                    )}
                  </button>

                  {sheetTagEditorOpen && (
                    <div className="mx-2 my-1.5 p-3 rounded-xl bg-slate-50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border border-slate-200/80 dark:border-[#1E252D] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white space-y-2.5">
                      <div
                        role="tablist"
                        aria-label="Anesthesia rotation categories"
                        className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-slate-200/60 dark:bg-[#161C23] eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white"
                      >
                        {ROTATION_TAG_GROUPS.map((group) => {
                          const isSelectedTab = activeTagCategory === group.id;
                          const activeInGroup = group.tags.filter((preset) =>
                            (actionSheetBook.rotationTags ?? []).some(
                              (t) => t.toLowerCase() === preset.toLowerCase()
                            )
                          ).length;
                          return (
                            <button
                              key={group.id}
                              type="button"
                              role="tab"
                              aria-selected={isSelectedTab}
                              onClick={() => setActiveTagCategory(group.id)}
                              className={`min-w-0 min-h-[36px] px-1.5 py-1 rounded-md text-xs font-medium transition-colors truncate ${
                                isSelectedTab
                                  ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-slate-900 dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                                  : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white'
                              }`}
                            >
                              {group.shortLabel}
                              {activeInGroup > 0 ? ` (${activeInGroup})` : ''}
                            </button>
                          );
                        })}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {(
                          ROTATION_TAG_GROUPS.find((g) => g.id === activeTagCategory) ??
                          ROTATION_TAG_GROUPS[0]
                        ).tags.map((preset) => {
                          const selected = (actionSheetBook.rotationTags ?? []).some(
                            (t) => t.toLowerCase() === preset.toLowerCase()
                          );
                          return (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => handleToggleBookTag(actionSheetBook, preset)}
                              className={`min-h-[36px] px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                                selected
                                  ? 'bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black border-transparent'
                                  : 'bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white border-slate-200 dark:border-[#2A333E] eink:border-black eink-dark:border-white'
                              }`}
                            >
                              {preset}
                            </button>
                          );
                        })}
                      </div>
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (customTagDraft.trim()) {
                            handleToggleBookTag(actionSheetBook, customTagDraft);
                            setCustomTagDraft('');
                          }
                        }}
                        className="flex items-center gap-1.5 min-w-0"
                      >
                        <input
                          type="text"
                          value={customTagDraft}
                          onChange={(e) => setCustomTagDraft(e.target.value)}
                          placeholder="Custom tag..."
                          aria-label={`Custom rotation tag for ${actionSheetBook.title}`}
                          className="flex-1 min-w-0 min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-[#2A333E] eink:border-black eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white"
                        />
                        <button
                          type="submit"
                          className="inline-flex items-center gap-1 min-h-[40px] px-3 rounded-lg bg-slate-900 dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-white eink-dark:text-black text-xs font-medium shrink-0"
                        >
                          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Add</span>
                        </button>
                      </form>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  data-testid={`sheet-edit-book-info-${actionSheetBook.id}`}
                  onClick={() => {
                    const id = actionSheetBook.id;
                    closeSheet();
                    onEditBookInfo(id);
                  }}
                  className="w-full min-h-[48px] px-3.5 rounded-xl flex items-center gap-3 text-left text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
                >
                  <Pencil className="w-4 h-4 text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                  <span className="truncate">Edit Book Info &amp; Export Fixed PDF</span>
                </button>

                <button
                  type="button"
                  disabled={isScanBusy}
                  data-testid={`sheet-book-info-${actionSheetBook.id}`}
                  onClick={() => {
                    const id = actionSheetBook.id;
                    closeSheet();
                    onFetchBookInfo(id);
                  }}
                  className="w-full min-h-[48px] px-3.5 rounded-xl flex items-center gap-3 text-left text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-50"
                >
                  {cachedInfo ? (
                    <RefreshCw className={`w-4 h-4 text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white shrink-0 ${isScanBusy ? 'animate-spin' : ''}`} aria-hidden="true" />
                  ) : (
                    <Library className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                  )}
                  <span className="truncate">
                    {cachedInfo
                      ? isOnline
                        ? 'Refresh Book Info (Open Library)'
                        : 'Refresh Local Summary'
                      : 'Fetch Book Info'}
                  </span>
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
                            upgradeLegacyOnly: indexedPct >= 100 && legacyIndexedPages > 0,
                            forceReindex: indexedPct >= 100 && legacyIndexedPages === 0,
                          });
                        }
                      }}
                      className="w-full min-h-[48px] px-3.5 rounded-xl flex items-center justify-between gap-3 text-left text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-50"
                    >
                      <span className="inline-flex items-center gap-3 min-w-0">
                        <SearchCheck className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
                        <span className="truncate">
                          {isIndexingThis
                            ? 'Stop Indexing'
                            : indexedPct >= 100 && legacyIndexedPages > 0
                            ? 'Upgrade Offline Index to v2'
                            : indexedPct >= 100
                            ? 'Rebuild Offline Index v2'
                            : indexedPages > 0
                            ? 'Resume Offline Indexing'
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
                      className="w-full min-h-[48px] px-3.5 rounded-xl flex items-center gap-3 text-left text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-50"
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
                  className="w-full min-h-[48px] px-3.5 rounded-xl flex items-center gap-3 text-left text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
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
                  className="w-full min-h-[48px] px-3.5 rounded-xl flex items-center gap-3 text-left text-sm font-medium text-rose-700 dark:text-rose-400 eink:text-black eink-dark:text-white hover:bg-rose-50 dark:hover:bg-rose-950/35 eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
                >
                  <Trash2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">Remove Textbook from Library</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Structure & Quarantine Inspector Modal */}
      {inspectingBook && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="inspector-title"
          onClick={() => setInspectingBookId(null)}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-2xl max-h-[88vh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#232B35] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white shadow-2xl overflow-hidden pb-safe"
          >
            {/* Mobile sheet handle */}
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
                  Topics, offline structure scan &amp; page range
                </p>
              </div>
              <button
                type="button"
                aria-label="Close topic inspector"
                onClick={() => setInspectingBookId(null)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-6 overflow-y-auto space-y-5">
              {/* 100% Offline Deep Scan Structure Bar */}
              <div className="rounded-xl bg-[#1E4D45]/[0.05] dark:bg-[#4DA897]/10 eink:bg-white eink-dark:bg-black border border-[#1E4D45]/25 dark:border-[#4DA897]/30 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-3.5 flex flex-wrap items-center justify-between gap-2.5">
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
                    Offline Deep Scan Structure
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-300 eink:text-neutral-800 eink-dark:text-neutral-300">
                    Parses printed Table of Contents with page-offset calibration and typography headings — 100% offline.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={scanBusyBookId === inspectingBook.id}
                  data-testid="deep-scan-structure-btn"
                  onClick={() => onDeepScanStructure(inspectingBook.id)}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink:hover:bg-neutral-800 eink-dark:bg-white eink-dark:hover:bg-neutral-200 text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold transition-colors disabled:opacity-50 eink:disabled:opacity-100 eink:disabled:bg-white eink:disabled:text-neutral-700 eink:disabled:border-[1.5px] eink:disabled:border-dashed eink:disabled:border-black eink-dark:disabled:opacity-100 eink-dark:disabled:bg-black eink-dark:disabled:text-neutral-300 eink-dark:disabled:border-[1.5px] eink-dark:disabled:border-dashed eink-dark:disabled:border-white shrink-0 whitespace-nowrap"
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
                    className="min-h-[40px] px-4 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink:hover:bg-neutral-800 eink-dark:bg-white eink-dark:hover:bg-neutral-200 text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold transition-colors"
                  >
                    Apply
                  </button>
                </div>
              </form>

              {/* Active Clinical Topics */}
              <div>
                <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                  Active Sections ({inspectingBook.topics.filter((t) => !t.excluded).length})
                </h3>
                <div className="mt-2 divide-y divide-slate-100 dark:divide-[#1E252D] eink:divide-black eink-dark:divide-white border border-slate-200/80 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white rounded-xl overflow-hidden">
                  {inspectingBook.topics
                    .filter((t) => !t.excluded)
                    .map((topic) => (
                      <div key={topic.id} className="px-3.5 py-2.5 space-y-2">
                        <div className="flex items-center justify-between gap-2 min-w-0">
                          <button
                            type="button"
                            onClick={() => {
                              setInspectingBookId(null);
                              onOpenBook(inspectingBook.id, topic.startPage, topic.id);
                            }}
                            className="min-w-0 flex-1 text-left group"
                          >
                            <p className="text-xs sm:text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white group-hover:text-[#1E4D45] dark:group-hover:text-[#66BFAF] eink:group-hover:underline eink-dark:group-hover:underline truncate">
                              {topic.title}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 font-mono-num">
                              pp. {topic.startPage}–{topic.endPage} ({topic.pageCount}p)
                              {topic.status === 'completed' ? ` · ${topic.confidence}` : ''}
                            </p>
                          </button>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setTagEditorTopicId((cur) => (cur === topic.id ? null : topic.id))
                              }
                              className="min-h-[36px] px-2.5 rounded-lg text-[11px] font-medium text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1E252D] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
                            >
                              Tags{topic.rotationTags?.length ? ` (${topic.rotationTags.length})` : ''}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleTopicExcluded(inspectingBook, topic.id)}
                              className="min-h-[36px] px-2.5 rounded-lg text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1E252D] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
                            >
                              Hide
                            </button>
                          </div>
                        </div>
                        {tagEditorTopicId === topic.id && (
                          <div className="pt-1.5 space-y-2">
                            <div className="flex flex-wrap items-center gap-1">
                              {ROTATION_TAG_GROUPS.map((group) => {
                                const isSelectedTab = activeTagCategory === group.id;
                                return (
                                  <button
                                    key={group.id}
                                    type="button"
                                    onClick={() => setActiveTagCategory(group.id)}
                                    className={`min-h-[30px] px-2.5 py-0.5 rounded-md text-[10px] font-semibold uppercase tracking-wide border ${
                                      isSelectedTab
                                        ? 'bg-slate-800 dark:bg-slate-200 eink:bg-black eink-dark:bg-white text-white dark:text-slate-900 eink:text-white eink-dark:text-black border-transparent'
                                        : 'bg-slate-50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white border-slate-200 dark:border-[#2A333E] eink:border-black eink-dark:border-white'
                                    }`}
                                  >
                                    {group.shortLabel}
                                  </button>
                                );
                              })}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {(
                                ROTATION_TAG_GROUPS.find((g) => g.id === activeTagCategory) ??
                                ROTATION_TAG_GROUPS[0]
                              ).tags.map((preset) => {
                                const selected = (topic.rotationTags ?? []).some(
                                  (x) => x.toLowerCase() === preset.toLowerCase()
                                );
                                return (
                                  <button
                                    key={preset}
                                    type="button"
                                    onClick={() =>
                                      handleToggleTopicTag(inspectingBook, topic.id, preset)
                                    }
                                    className={`min-h-[32px] px-2.5 py-0.5 rounded-md text-[11px] font-medium border ${
                                      selected
                                        ? 'bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black border-transparent'
                                        : 'bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white border-slate-200 dark:border-[#2A333E] eink:border-black eink-dark:border-white'
                                    }`}
                                  >
                                    {preset}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                </div>
              </div>

              {/* Quarantined Boilerplate */}
              <div>
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white">
                  Excluded ({inspectingBook.topics.filter((t) => t.excluded).length})
                </h3>
                <div className="mt-2 divide-y divide-slate-100 dark:divide-[#1E252D] eink:divide-black eink-dark:divide-white border border-slate-200/70 dark:border-[#1E252D] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white rounded-xl overflow-hidden">
                  {inspectingBook.topics
                    .filter((t) => t.excluded)
                    .map((topic) => (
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
                          className="inline-flex items-center gap-1 min-h-[36px] px-2.5 rounded-lg text-xs font-medium text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1E252D] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 shrink-0"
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
