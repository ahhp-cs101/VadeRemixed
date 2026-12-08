import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  Download,
  Highlighter,
  Layers,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  StickyNote,
  Trash2,
} from 'lucide-react';
import type { HighlightColor, PdfAnnotation, TextbookMeta } from '../types/vade';
import {
  exportNotebookToMarkdown,
  filterAndGroupNotebookEntries,
  HIGHLIGHT_SEMANTIC_META,
  type NotebookEntry,
  type NotebookGroupBy,
  type NotebookKindFilter,
} from '../lib/clinicalNotebook';
import {
  isNativeAndroid,
  saveTextFileWithAndroidSafFallback,
} from '../lib/nativeSafBridge';
import { copyTextWithFallback } from '../lib/clipboard';
import { MarkdownContent } from './MarkdownContent';
import { MarkdownEditorField } from './MarkdownEditorField';

import type { EnqueueToastOptions } from '../lib/toastQueue';

interface NotebookViewProps {
  books: TextbookMeta[];
  annotations: PdfAnnotation[];
  onOpenLocation: (bookId: string, pageNumber: number, topicId?: string) => void;
  onCreateCardFromEntry: (entry: NotebookEntry) => void;
  onOpenSmartClozeFromEntry?: (entry: NotebookEntry) => void;
  onAddAnnotation?: (annotation: PdfAnnotation) => void;
  onUpdateAnnotation?: (annotation: PdfAnnotation) => void;
  onDeleteAnnotation: (annotationId: string) => void;
  onNotify?: (toast: EnqueueToastOptions) => void;
}

const COLOR_ORDER: HighlightColor[] = ['rose', 'amber', 'sage', 'slate', 'violet', 'peach'];
const NOTEBOOK_PAGE_STEP = 40;

export const NotebookView: React.FC<NotebookViewProps> = ({
  books,
  annotations,
  onOpenLocation,
  onCreateCardFromEntry,
  onOpenSmartClozeFromEntry,
  onAddAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onNotify,
}) => {
  const [selectedBookId, setSelectedBookId] = useState<string>('all');
  const [selectedColor, setSelectedColor] = useState<HighlightColor | 'all'>('all');
  const [selectedKind, setSelectedKind] = useState<NotebookKindFilter>('all');
  const [groupBy, setGroupBy] = useState<NotebookGroupBy>('book');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [visibleEntryLimit, setVisibleEntryLimit] = useState(NOTEBOOK_PAGE_STEP);
  const [showMobileFilters, setShowMobileFilters] = useState(false);
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [cardCreatedId, setCardCreatedId] = useState<string | null>(null);
  const [showAddNoteForm, setShowAddNoteForm] = useState(false);
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [newNoteBody, setNewNoteBody] = useState('');
  const [newNoteBookId, setNewNoteBookId] = useState<string>(() => books[0]?.id ?? 'manual');
  const [newNotePage, setNewNotePage] = useState<string>('1');
  const [newNoteColor, setNewNoteColor] = useState<HighlightColor>('amber');
  const [newNoteError, setNewNoteError] = useState('');
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [editingNoteDraft, setEditingNoteDraft] = useState('');
  const copiedTimerRef = useRef<number | null>(null);
  const cardCreatedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      if (cardCreatedTimerRef.current !== null) window.clearTimeout(cardCreatedTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setVisibleEntryLimit(NOTEBOOK_PAGE_STEP);
  }, [selectedBookId, selectedColor, selectedKind, groupBy, deferredSearchQuery]);

  const activeFilterCount =
    (selectedBookId !== 'all' ? 1 : 0) +
    (selectedColor !== 'all' ? 1 : 0) +
    (selectedKind !== 'all' ? 1 : 0) +
    (groupBy !== 'book' ? 1 : 0);

  const { entries, groups } = useMemo(
    () =>
      filterAndGroupNotebookEntries({
        annotations,
        books,
        bookId: selectedBookId,
        color: selectedColor,
        kind: selectedKind,
        query: deferredSearchQuery,
        groupBy,
      }),
    [annotations, books, selectedBookId, selectedColor, selectedKind, deferredSearchQuery, groupBy]
  );

  const visibleGroups = useMemo(() => {
    if (entries.length <= visibleEntryLimit) return groups;
    const sliced: typeof groups = [];
    let remaining = visibleEntryLimit;
    for (const group of groups) {
      if (remaining <= 0) break;
      if (group.entries.length <= remaining) {
        sliced.push(group);
        remaining -= group.entries.length;
      } else {
        sliced.push({
          ...group,
          entries: group.entries.slice(0, remaining),
        });
        remaining = 0;
      }
    }
    return sliced;
  }, [groups, entries.length, visibleEntryLimit]);

  const filterSummary = useMemo(() => {
    const parts: string[] = [];
    if (selectedBookId !== 'all') {
      const b = books.find((x) => x.id === selectedBookId);
      if (b) parts.push(b.title);
    }
    if (selectedColor !== 'all') {
      parts.push(HIGHLIGHT_SEMANTIC_META[selectedColor].label);
    }
    if (selectedKind !== 'all') {
      parts.push(selectedKind);
    }
    if (searchQuery.trim()) {
      parts.push(`"${searchQuery.trim()}"`);
    }
    return parts.length > 0 ? parts.join(' · ') : 'All textbooks & highlights';
  }, [books, selectedBookId, selectedColor, selectedKind, searchQuery]);

  const handleExportMarkdown = async () => {
    const markdown = exportNotebookToMarkdown(groups, { filterSummary });
    const dateStamp = new Date().toISOString().slice(0, 10);
    const fileName = `vade-clinical-notebook-${dateStamp}.md`;

    if (!isNativeAndroid()) {
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
      const file = new File([blob], fileName, { type: 'text/markdown' });
      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.canShare === 'function' &&
        navigator.canShare({ files: [file] })
      ) {
        try {
          await navigator.share({
            files: [file],
            title: 'Vade Clinical Pearls Notebook',
            text: `${entries.length} clinical highlights & notes exported for Obsidian / Markdown`,
          });
          return;
        } catch {
          // Fallback to direct download below
        }
      }
    }

    await saveTextFileWithAndroidSafFallback(fileName, markdown, 'text/markdown');
    onNotify?.({
      tone: 'success',
      message: `Exported ${entries.length} notebook ${entries.length === 1 ? 'entry' : 'entries'} to Markdown.`,
    });
  };

  const handleCopyMarkdown = async () => {
    const markdown = exportNotebookToMarkdown(groups, { filterSummary });
    const copied = await copyTextWithFallback(markdown);
    if (copied) {
      setCopiedNotice(true);
      onNotify?.({
        tone: 'success',
        message: 'Copied clinical notebook Markdown to clipboard.',
      });
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopiedNotice(false), 2200);
    } else {
      // Fallback: trigger file download if clipboard is unavailable
      void handleExportMarkdown();
    }
  };

  useEffect(() => {
    if (newNoteBookId !== 'manual' && !books.some((b) => b.id === newNoteBookId)) {
      setNewNoteBookId(books[0]?.id ?? 'manual');
    }
  }, [books, newNoteBookId]);

  const handleSaveNewNote = (e: React.FormEvent) => {
    e.preventDefault();
    if (!onAddAnnotation) return;
    const trimmedBody = newNoteBody.trim();
    if (trimmedBody.length < 2) {
      setNewNoteError('Enter a clinical note, Markdown list, or table.');
      return;
    }
    const targetBook = books.find((b) => b.id === newNoteBookId);
    const parsedPage = Math.max(
      1,
      Math.min(targetBook?.totalPages ?? 9999, Number.parseInt(newNotePage, 10) || 1)
    );
    const now = Date.now();
    onAddAnnotation({
      id: `ann_${now}_${Math.random().toString(36).slice(2, 6)}`,
      bookId: targetBook ? targetBook.id : 'manual',
      pageNumber: targetBook ? parsedPage : 1,
      kind: 'note',
      color: newNoteColor,
      rects: [],
      selectedText: newNoteTitle.trim() || undefined,
      noteText: trimmedBody,
      createdAt: now,
      updatedAt: now,
      syncedToPdf: false,
      source: 'vade',
    });
    setNewNoteTitle('');
    setNewNoteBody('');
    setNewNoteError('');
    setShowAddNoteForm(false);
    onNotify?.({
      tone: 'success',
      message: 'Markdown clinical note saved to Notebook.',
    });
  };

  return (
    <div
      data-testid="notebook-view"
      className="mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8 pt-6 pb-[calc(6.5rem+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] md:pb-12"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-200/80 dark:border-[#1E252D] eink:border-b-[1.5px] eink:border-black eink-dark:border-b-[1.5px] eink-dark:border-white">
        <div className="min-w-0 flex-1">
          <h1 className="font-display vade-fluid-heading font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white break-words">
            Clinical Notebook
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
            <span className="font-mono-num">{entries.length}</span>{' '}
            {entries.length === 1 ? 'passage' : 'passages'} ·{' '}
            <span className="font-mono-num">{books.length}</span>{' '}
            {books.length === 1 ? 'volume' : 'volumes'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 max-w-full">
          {onAddAnnotation && (
            <button
              type="button"
              data-testid="notebook-new-note-btn"
              onClick={() => {
                setShowAddNoteForm((v) => !v);
                setNewNoteError('');
              }}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white eink:bg-white eink-dark:bg-black vade-fluid-btn font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
            >
              <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>New Note</span>
            </button>
          )}

          <button
            type="button"
            disabled={entries.length === 0}
            onClick={() => void handleCopyMarkdown()}
            data-testid="notebook-copy-md-btn"
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white eink-dark:bg-black vade-fluid-btn font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-45"
          >
            {copiedNotice ? (
              <Check className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0" aria-hidden="true" />
            ) : (
              <Copy className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span>{copiedNotice ? 'Copied' : 'Copy .md'}</span>
          </button>

          <button
            type="button"
            disabled={entries.length === 0}
            onClick={() => void handleExportMarkdown()}
            data-testid="notebook-export-md-btn"
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink:hover:bg-neutral-800 eink-dark:bg-white eink-dark:hover:bg-neutral-200 text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black vade-fluid-btn font-semibold disabled:opacity-45"
          >
            <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Export .md</span>
          </button>
        </div>
      </div>

      {showAddNoteForm && onAddAnnotation && (
        <form
          onSubmit={handleSaveNewNote}
          data-testid="notebook-new-note-form"
          className="mt-5 rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
              Add Clinical Markdown Note
            </h2>
            <button
              type="button"
              onClick={() => setShowAddNoteForm(false)}
              className="min-h-[40px] px-2.5 text-xs font-medium text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:underline"
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-6">
              <label
                htmlFor="notebook-note-title"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white"
              >
                Title or Summary (optional)
              </label>
              <input
                id="notebook-note-title"
                type="text"
                value={newNoteTitle}
                onChange={(e) => setNewNoteTitle(e.target.value)}
                placeholder="e.g. Vasopressor Dosing Comparison"
                className="mt-1.5 w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400"
              />
            </div>

            <div className="sm:col-span-4">
              <label
                htmlFor="notebook-note-book"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white"
              >
                Volume
              </label>
              <select
                id="notebook-note-book"
                value={newNoteBookId}
                onChange={(e) => setNewNoteBookId(e.target.value)}
                className="mt-1.5 w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white"
              >
                <option value="manual">Personal Clinical Notes</option>
                {books.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="notebook-note-page"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white"
              >
                Page
              </label>
              <input
                id="notebook-note-page"
                type="number"
                min={1}
                disabled={newNoteBookId === 'manual'}
                value={newNoteBookId === 'manual' ? '1' : newNotePage}
                onChange={(e) => setNewNotePage(e.target.value)}
                className="mt-1.5 w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm font-mono-num text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white disabled:opacity-50"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {COLOR_ORDER.map((colorKey) => {
              const meta = HIGHLIGHT_SEMANTIC_META[colorKey];
              const active = newNoteColor === colorKey;
              return (
                <button
                  key={colorKey}
                  type="button"
                  onClick={() => setNewNoteColor(colorKey)}
                  className={`inline-flex items-center gap-1.5 min-h-[36px] px-2.5 rounded-xl text-xs font-medium border transition-colors ${
                    active
                      ? 'bg-[#14191F] border-[#14191F] text-white dark:bg-[#F1F5F9] dark:border-[#F1F5F9] dark:text-[#0B0E11] eink:bg-black eink:border-black eink:text-white eink-dark:bg-white eink-dark:border-white eink-dark:text-black'
                      : 'bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white'
                  }`}
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/20"
                    style={{ backgroundColor: meta.swatchHex }}
                    aria-hidden="true"
                  />
                  <span>{meta.shortLabel}</span>
                </button>
              );
            })}
          </div>

          <MarkdownEditorField
            id="notebook-note-body"
            label="Clinical Note (Markdown & Tables)"
            rows={5}
            value={newNoteBody}
            onChange={(val) => {
              setNewNoteBody(val);
              setNewNoteError('');
            }}
            dataTestId="notebook-new-note-body"
            placeholder="Write **key pearls**, bullet lists, or tap Table to insert a comparison table..."
            previewVariant="note"
          />

          {newNoteError && (
            <p className="text-xs font-medium text-rose-600 dark:text-rose-400 eink:text-black eink-dark:text-white">
              {newNoteError}
            </p>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              data-testid="notebook-save-new-note-btn"
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink:hover:bg-neutral-800 eink-dark:bg-white eink-dark:hover:bg-neutral-200 text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-sm font-semibold transition-colors"
            >
              Save Note
            </button>
          </div>
        </form>
      )}

      {/* Filter & Grouping Controls (Search + Mobile Collapsible Filter Disclosure) */}
      <div className="mt-5 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          {/* Search Input + Mobile Filters Toggle */}
          <div className="md:col-span-5 flex items-center gap-2 min-w-0">
            <div className="relative flex-1 flex items-center min-w-0">
              <Search
                className="w-4 h-4 text-slate-400 eink:text-black eink-dark:text-white absolute left-3.5 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter highlights, drugs, notes..."
                aria-label="Filter clinical notebook"
                className="w-full min-h-[44px] pl-10 pr-3 rounded-xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs sm:text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 eink:placeholder:text-neutral-600 eink-dark:placeholder:text-neutral-400"
              />
            </div>

            <button
              type="button"
              data-testid="notebook-filters-toggle"
              aria-expanded={showMobileFilters}
              onClick={() => setShowMobileFilters((v) => !v)}
              className={`md:hidden inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-xl border text-xs font-medium shrink-0 transition-colors ${
                showMobileFilters || activeFilterCount > 0
                  ? 'border-[#1E4D45]/45 dark:border-[#4DA897]/50 eink:border-black eink-dark:border-white bg-[#1E4D45]/10 dark:bg-[#4DA897]/15 eink:bg-black eink-dark:bg-white text-[#1E4D45] dark:text-[#7CD0BF] eink:text-white eink-dark:text-black'
                  : 'border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white'
              }`}
            >
              <SlidersHorizontal className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
            </button>
          </div>

          {/* Book Filter (always visible md+, collapsible on mobile) */}
          <div className={`${showMobileFilters ? 'block' : 'hidden'} md:block md:col-span-4 min-w-0`}>
            <select
              aria-label="Filter by textbook"
              value={selectedBookId}
              onChange={(e) => setSelectedBookId(e.target.value)}
              className="w-full min-h-[44px] px-3 rounded-xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs sm:text-sm text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white truncate"
            >
              <option value="all">All Textbooks ({books.length})</option>
              {books.map((book) => (
                <option key={book.id} value={book.id}>
                  {book.title}
                </option>
              ))}
            </select>
          </div>

          {/* Group By Switcher (always visible md+, collapsible on mobile) */}
          <div
            role="group"
            aria-label="Group notebook entries by"
            className={`${showMobileFilters ? 'grid' : 'hidden'} md:grid md:col-span-3 grid-cols-3 p-0.5 rounded-xl bg-slate-100 dark:bg-[#12171D] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white`}
          >
            {(
              [
                { id: 'book', label: 'Book' },
                { id: 'chapter', label: 'Chapter' },
                { id: 'color', label: 'Color' },
              ] as const
            ).map((opt) => {
              const active = groupBy === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setGroupBy(opt.id)}
                  className={`min-h-[40px] rounded-[10px] text-xs font-medium transition-colors truncate px-1 ${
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

        {/* Semantic Color Filter Row + Kind Filter (always visible md+, collapsible on mobile) */}
        <div
          data-testid="notebook-filters-panel"
          className={`${showMobileFilters ? 'flex' : 'hidden'} md:flex flex-wrap items-center justify-between gap-2`}
        >
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by highlight color">
            <button
              type="button"
              onClick={() => setSelectedColor('all')}
              className={`min-h-[40px] px-3 rounded-xl text-xs font-medium border transition-colors ${
                selectedColor === 'all'
                  ? 'bg-[#1E4D45] border-[#1E4D45] text-white dark:bg-[#4DA897] dark:border-[#4DA897] dark:text-[#0B0E11] eink:bg-black eink:border-black eink:text-white eink-dark:bg-white eink-dark:border-white eink-dark:text-black'
                  : 'bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white'
              }`}
            >
              All Colors
            </button>
            {COLOR_ORDER.map((colorKey) => {
              const meta = HIGHLIGHT_SEMANTIC_META[colorKey];
              const active = selectedColor === colorKey;
              return (
                <button
                  key={colorKey}
                  type="button"
                  onClick={() => setSelectedColor(active ? 'all' : colorKey)}
                  className={`inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl text-xs font-medium border transition-colors ${
                    active
                      ? 'bg-[#14191F] border-[#14191F] text-white dark:bg-[#F1F5F9] dark:border-[#F1F5F9] dark:text-[#0B0E11] eink:bg-black eink:border-black eink:text-white eink-dark:bg-white eink-dark:border-white eink-dark:text-black'
                      : 'bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white'
                  }`}
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/20 eink:border-black eink-dark:border-white"
                    style={{ backgroundColor: meta.swatchHex }}
                    aria-hidden="true"
                  />
                  <span>{meta.shortLabel}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1 text-xs">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'highlight', label: 'Highlights' },
                { id: 'underline', label: 'Underlines' },
                { id: 'note', label: 'Notes' },
              ] as const
            ).map((k) => (
              <button
                key={k.id}
                type="button"
                onClick={() => setSelectedKind(k.id)}
                className={`min-h-[40px] px-3 rounded-xl font-medium transition-colors ${
                  selectedKind === k.id
                    ? 'bg-slate-200/80 dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-slate-900 dark:text-white eink:text-white eink-dark:text-black'
                    : 'text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-800'
                }`}
              >
                {k.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Notebook Entries */}
      {groups.length === 0 ? (
        <div className="mt-8 rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-8 text-center">
          <Highlighter
            className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-600 eink:text-black eink-dark:text-white"
            aria-hidden="true"
          />
          {annotations.length > 0 && (selectedBookId !== 'all' || selectedColor !== 'all' || selectedKind !== 'all' || searchQuery.trim().length > 0) ? (
            <>
              <h2 className="mt-3 font-display text-lg font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white">
                No matching highlights or notes
              </h2>
              <p className="mt-1.5 text-xs sm:text-sm text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 max-w-md mx-auto">
                Your notebook has {annotations.length} saved item{annotations.length === 1 ? '' : 's'}, but none match the active filters.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSelectedBookId('all');
                  setSelectedColor('all');
                  setSelectedKind('all');
                  setSearchQuery('');
                }}
                className="mt-4 inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold transition-colors"
              >
                Clear all filters
              </button>
            </>
          ) : (
            <>
              <h2 className="mt-3 font-display text-lg font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white">
                No highlights captured here yet
              </h2>
              <p className="mt-1.5 text-xs sm:text-sm text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 max-w-md mx-auto">
                Highlight or underline passages while reading any textbook. Color-code Red Flags (Rose), Core Concepts (Amber), or Pharmacology (Violet) and export cleanly to Obsidian or Markdown anytime.
              </p>
            </>
          )}
        </div>
      ) : (
        <div className="mt-6 space-y-6">
          {visibleGroups.map((group) => (
            <section key={group.id} className="space-y-3">
              <div className="flex items-baseline justify-between gap-2 pb-1.5 border-b border-slate-200/80 dark:border-[#1E252D] eink:border-black eink-dark:border-white">
                <div className="min-w-0">
                  <h2 className="font-display text-lg font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white truncate">
                    {group.title}
                  </h2>
                  {group.subtitle && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                      {group.subtitle}
                    </p>
                  )}
                </div>
                <span className="font-mono-num text-xs text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white shrink-0">
                  {group.entries.length} {group.entries.length === 1 ? 'entry' : 'entries'}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {group.entries.map((entry) => {
                  const created = cardCreatedId === entry.annotation.id;
                  return (
                    <article
                      key={entry.annotation.id}
                      className="rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200/90 dark:border-[#232B35] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-4 sm:p-5 flex flex-col justify-between gap-3 min-w-0 overflow-hidden"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 min-w-0">
                          <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white truncate min-w-0">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/20 eink:border-black eink-dark:border-white"
                              style={{ backgroundColor: entry.colorMeta.swatchHex }}
                              aria-hidden="true"
                            />
                            <span className="truncate">{entry.colorMeta.shortLabel}</span>
                          </span>
                          <span className="font-mono-num shrink-0">
                            p. {entry.pageNumber} · {entry.annotation.kind}
                          </span>
                        </div>

                        <p className="mt-1.5 text-xs font-medium text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white truncate">
                          {entry.chapterTitle}
                        </p>

                        {entry.excerpt ? (
                          <blockquote className="mt-2.5 text-sm leading-relaxed text-slate-800 dark:text-slate-200 eink:text-black eink-dark:text-white break-words">
                            {entry.annotation.kind === 'note' ? entry.excerpt : `“${entry.excerpt}”`}
                          </blockquote>
                        ) : entry.noteText ? null : (
                          <p className="mt-2.5 text-xs italic text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                            Highlighted passage on page {entry.pageNumber}
                          </p>
                        )}

                        {editingEntryId === entry.annotation.id && onUpdateAnnotation ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              const trimmed = editingNoteDraft.trim();
                              onUpdateAnnotation({
                                ...entry.annotation,
                                noteText: trimmed.length > 0 ? trimmed : undefined,
                                updatedAt: Date.now(),
                                syncedToPdf: false,
                              });
                              setEditingEntryId(null);
                              onNotify?.({
                                tone: 'success',
                                message: 'Note updated.',
                              });
                            }}
                            className="mt-3 pt-2.5 border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white space-y-2"
                          >
                            <MarkdownEditorField
                              compact
                              rows={4}
                              value={editingNoteDraft}
                              onChange={setEditingNoteDraft}
                              ariaLabel="Edit clinical note"
                              dataTestId={`notebook-edit-note-input-${entry.annotation.id}`}
                              placeholder="Write Markdown notes or insert a table..."
                              previewVariant="note"
                            />
                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingEntryId(null)}
                                className="min-h-[38px] px-3 rounded-xl text-xs font-medium text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:underline"
                              >
                                Cancel
                              </button>
                              <button
                                type="submit"
                                data-testid={`notebook-save-note-btn-${entry.annotation.id}`}
                                className="inline-flex items-center gap-1 min-h-[38px] px-3 rounded-xl bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold"
                              >
                                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Save</span>
                              </button>
                            </div>
                          </form>
                        ) : (
                          entry.noteText && (
                            <div
                              data-testid={`notebook-note-markdown-${entry.annotation.id}`}
                              className={
                                entry.excerpt
                                  ? 'mt-3 pt-2.5 border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white space-y-1.5'
                                  : 'mt-2.5 space-y-1.5'
                              }
                            >
                              {entry.excerpt && (
                                <p className="text-[11px] font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
                                  Note
                                </p>
                              )}
                              <MarkdownContent text={entry.noteText} variant="note" />
                            </div>
                          )
                        )}
                      </div>

                      <div className="pt-2.5 border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white flex flex-wrap items-center justify-between gap-2 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          {entry.bookId !== 'manual' && (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenLocation(entry.bookId, entry.pageNumber, entry.topicId)
                              }
                              className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B] min-w-0"
                            >
                              <BookOpen className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span className="font-mono-num truncate">p.{entry.pageNumber}</span>
                            </button>
                          )}

                          {onUpdateAnnotation &&
                            entry.annotation.source === 'vade' &&
                            editingEntryId !== entry.annotation.id && (
                              <button
                                type="button"
                                data-testid={`notebook-edit-note-btn-${entry.annotation.id}`}
                                onClick={() => {
                                  setEditingEntryId(entry.annotation.id);
                                  setEditingNoteDraft(entry.noteText);
                                }}
                                className="inline-flex items-center gap-1 min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-black eink-dark:border-white text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B] whitespace-nowrap"
                              >
                                <StickyNote className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                <span>{entry.noteText ? 'Edit Note' : '+ Note'}</span>
                              </button>
                            )}

                          {onOpenSmartClozeFromEntry && (entry.excerpt || entry.noteText) && (
                            <button
                              type="button"
                              data-testid={`notebook-smart-cloze-${entry.annotation.id}`}
                              onClick={() => onOpenSmartClozeFromEntry(entry)}
                              className="inline-flex items-center gap-1 min-h-[44px] px-3 rounded-xl border border-[#1E4D45]/30 dark:border-[#4DA897]/35 eink:border eink:border-black eink-dark:border eink-dark:border-white text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-[#1E4D45]/[0.06] dark:hover:bg-[#4DA897]/15 whitespace-nowrap"
                            >
                              <span>Cloze</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              onCreateCardFromEntry(entry);
                              setCardCreatedId(entry.annotation.id);
                              onNotify?.({
                                tone: 'success',
                                message: `Added flashcard from ${entry.bookTitle} (p. ${entry.pageNumber}).`,
                              });
                              if (cardCreatedTimerRef.current !== null) {
                                window.clearTimeout(cardCreatedTimerRef.current);
                              }
                              cardCreatedTimerRef.current = window.setTimeout(
                                () => setCardCreatedId(null),
                                1800
                              );
                            }}
                            className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-xl text-xs font-semibold text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1B222B]"
                          >
                            {created ? (
                              <>
                                <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                <span>Added</span>
                              </>
                            ) : (
                              <>
                                <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                <span>+ Card</span>
                              </>
                            )}
                          </button>
                        </div>

                        {entry.annotation.source === 'vade' && (
                          <button
                            type="button"
                            aria-label="Delete highlight from notebook"
                            onClick={() => onDeleteAnnotation(entry.annotation.id)}
                            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 eink:text-black eink-dark:text-white hover:text-rose-600 dark:hover:text-rose-400 shrink-0"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          ))}

          {entries.length > visibleEntryLimit && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={() => setVisibleEntryLimit((lim) => lim + NOTEBOOK_PAGE_STEP)}
                className="min-h-[44px] px-5 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B] transition-colors font-mono-num"
              >
                Show more entries ({entries.length - visibleEntryLimit} remaining)
              </button>
            </div>
          )}
        </div>
      )}

      {/* Quiet Obsidian / Markdown tip */}
      <div className="mt-8 rounded-xl bg-slate-50 dark:bg-[#12171D] eink:bg-white eink-dark:bg-black border border-slate-200/80 dark:border-[#1E252D] eink:border-black eink-dark:border-white px-4 py-3 flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-neutral-200">
        <Sparkles className="w-4 h-4 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0 mt-0.5" aria-hidden="true" />
        <p className="leading-relaxed">
          <span className="font-semibold text-slate-800 dark:text-slate-200 eink:text-black eink-dark:text-white">
            Obsidian &amp; Logseq Tip:
          </span>{' '}
          Exports include YAML frontmatter and semantic tags (<code className="font-mono-num">#red-flag</code>,{' '}
          <code className="font-mono-num">#core-concept</code>, <code className="font-mono-num">#pharmacology</code>) so your clinical pearls automatically link inside your vault.
        </p>
      </div>
    </div>
  );
};
