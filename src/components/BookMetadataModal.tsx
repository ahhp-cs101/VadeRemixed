import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, BookMarked, CheckCircle2, Download, X } from 'lucide-react';
import type { EmbeddedPdfMetadata, TextbookMeta } from '../types/vade';
import {
  buildInitialBookDraft,
  cleanTextbookFileName,
  type BookMetadataDraft,
} from '../lib/bookMetadata';
import { useBackHandler } from '../lib/backNavigation';
import { useDialogFocus } from '../lib/focusManagement';
import { useScrollLock } from '../lib/scrollLock';

interface BookMetadataModalProps {
  open: boolean;
  mode: 'import' | 'edit';
  book: TextbookMeta | null;
  embeddedMetadata?: EmbeddedPdfMetadata;
  queuePosition?: { current: number; total: number };
  onClose: () => void;
  onSkipRemaining?: () => void;
  onSave: (bookId: string, draft: BookMetadataDraft) => Promise<void> | void;
  onExportFixedPdf?: (
    bookId: string,
    draft: BookMetadataDraft,
    onProgress: (status: string) => void
  ) => Promise<{ ok: boolean; message: string }>;
}

export const BookMetadataModal: React.FC<BookMetadataModalProps> = ({
  open,
  mode,
  book,
  embeddedMetadata,
  queuePosition,
  onClose,
  onSkipRemaining,
  onSave,
  onExportFixedPdf,
}) => {
  const [draft, setDraft] = useState<BookMetadataDraft>(() =>
    book
      ? buildInitialBookDraft(book, embeddedMetadata)
      : {
          title: '',
          authorsText: '',
          edition: '',
          publisher: '',
          publishYearText: '',
          isbn: '',
          overview: '',
          clinicalScope: '',
          rotationTags: [],
          sources: [],
        }
  );
  const [saving, setSaving] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportFeedback, setExportFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!open || !book) return;
    setDraft(buildInitialBookDraft(book, embeddedMetadata));
    setExportStatus(null);
    setExportFeedback(null);
    setFormError(null);
  }, [open, book?.id, embeddedMetadata]);

  useScrollLock(open && Boolean(book));
  useDialogFocus(open && Boolean(book), { containerRef: dialogRef });

  useBackHandler(
    () => {
      if (open && !saving && !exportStatus) {
        onClose();
        return true;
      }
      return false;
    },
    open,
    { dismissOnEscape: true }
  );

  if (!open || !book) return null;

  const cleanedFilename = embeddedMetadata?.cleanedFileName || cleanTextbookFileName(book.fileName);
  const rawEmbeddedTitle = embeddedMetadata?.title?.trim();
  const hasDistinctEmbeddedTitle =
    Boolean(rawEmbeddedTitle) &&
    rawEmbeddedTitle!.toLowerCase() !== cleanedFilename.toLowerCase();
  const showSourceComparison =
    mode === 'import' &&
    Boolean(embeddedMetadata) &&
    (Boolean(embeddedMetadata?.titleLooksSuspicious) || hasDistinctEmbeddedTitle);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.title.trim()) {
      setFormError('Please enter a textbook title.');
      return;
    }
    if (draft.publishYearText.trim()) {
      const yr = Number(draft.publishYearText.trim());
      if (!Number.isInteger(yr) || yr < 1900 || yr > new Date().getFullYear() + 2) {
        setFormError('Publication year must be a 4-digit year (e.g., 2025).');
        return;
      }
    }

    setFormError(null);
    setSaving(true);
    try {
      await onSave(book.id, draft);
    } finally {
      setSaving(false);
    }
  };

  const handleExportPdf = async () => {
    if (!onExportFixedPdf) return;
    if (!draft.title.trim()) {
      setFormError('Enter a valid title before exporting the fixed PDF.');
      return;
    }
    if (draft.publishYearText.trim()) {
      const yr = Number(draft.publishYearText.trim());
      if (!Number.isInteger(yr) || yr < 1900 || yr > new Date().getFullYear() + 2) {
        setFormError('Publication year must be a 4-digit year (e.g., 2025).');
        return;
      }
    }
    setFormError(null);
    setExportFeedback(null);
    setExportStatus('Preparing PDF…');
    try {
      const result = await onExportFixedPdf(book.id, draft, (msg) => setExportStatus(msg));
      setExportFeedback(result);
    } catch (err) {
      setExportFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Could not export fixed PDF.',
      });
    } finally {
      setExportStatus(null);
    }
  };

  const isMultiQueue = Boolean(queuePosition && queuePosition.total > 1);
  const hasMoreInQueue = Boolean(queuePosition && queuePosition.current < queuePosition.total);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="book-metadata-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving && !exportStatus) onClose();
      }}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4 overscroll-none vade-backdrop-in"
    >
      <form
        ref={dialogRef}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full sm:max-w-xl max-h-[92dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#26303B] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white shadow-2xl overflow-hidden vade-sheet-up sm:vade-modal-in"
      >
        {/* Mobile sheet drag handle */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-0.5">
          <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 eink:bg-black eink-dark:bg-white" />
        </div>

        {/* Header */}
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 dark:border-[#232B35] eink:border-black eink-dark:border-white flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <span className="mt-0.5 w-8 h-8 rounded-xl bg-[#1E4D45]/10 dark:bg-[#4DA897]/15 eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white flex items-center justify-center shrink-0">
              <BookMarked className="w-4 h-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <h2
                  id="book-metadata-modal-title"
                  className="font-display text-lg font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white"
                >
                  {mode === 'import' ? 'Review Textbook Info' : 'Edit Book Info'}
                </h2>
                {isMultiQueue && queuePosition && (
                  <span className="text-xs font-mono-num text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                    Book {queuePosition.current} of {queuePosition.total}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                {book.fileName} · <span className="font-mono-num">{book.totalPages} pp.</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={saving || Boolean(exportStatus)}
            onClick={onClose}
            aria-label="Close textbook metadata modal"
            className="min-w-[44px] min-h-[44px] -mr-2 -mt-1.5 flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable Form Body */}
        <div
          data-vade-scroll-container="true"
          className="flex-1 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4 space-y-4"
        >
          {showSourceComparison && (
            <div
              data-testid="embedded-metadata-notice"
              className="rounded-xl border border-slate-200/90 dark:border-[#242E39] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/80 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black p-3.5 space-y-2.5 overflow-hidden"
            >
              <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white break-words">
                {embeddedMetadata?.titleLooksSuspicious && rawEmbeddedTitle ? (
                  <>
                    The PDF&apos;s embedded title (<span className="font-mono text-[11px] break-all">{rawEmbeddedTitle}</span>) looks autogenerated, so Vade pre-filled the cleaned filename.
                  </>
                ) : (
                  <>
                    Embedded PDF title and filename differ — choose one below or edit freely.
                  </>
                )}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDraft((prev) => ({ ...prev, title: cleanedFilename }))}
                  className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors ${
                    draft.title.trim() === cleanedFilename
                      ? 'border-[#1E4D45] bg-[#1E4D45]/10 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/15 dark:text-[#7CD0BF] eink:border-black eink:bg-black eink:text-white eink-dark:border-white eink-dark:bg-white eink-dark:text-black'
                      : 'border-slate-200 dark:border-[#2B3542] bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-700 dark:text-slate-200 eink:border-black eink:text-black eink-dark:border-white eink-dark:text-white'
                  }`}
                >
                  Use filename
                </button>
                {rawEmbeddedTitle && (
                  <button
                    type="button"
                    onClick={() => setDraft((prev) => ({ ...prev, title: rawEmbeddedTitle }))}
                    className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors ${
                      draft.title.trim() === rawEmbeddedTitle
                        ? 'border-[#1E4D45] bg-[#1E4D45]/10 text-[#1E4D45] dark:border-[#4DA897] dark:bg-[#4DA897]/15 dark:text-[#7CD0BF] eink:border-black eink:bg-black eink:text-white eink-dark:border-white eink-dark:bg-white eink-dark:text-black'
                        : 'border-slate-200 dark:border-[#2B3542] bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-700 dark:text-slate-200 eink:border-black eink:text-black eink-dark:border-white eink-dark:text-white'
                    }`}
                  >
                    Use PDF title
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Editable Metadata Form Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="sm:col-span-2">
              <label
                htmlFor="book-meta-title"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white mb-1"
              >
                Title
              </label>
              <input
                id="book-meta-title"
                data-testid="book-meta-title-input"
                type="text"
                required
                value={draft.title}
                onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))}
                placeholder="e.g., Miller's Anesthesia"
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1E4D45]/40 dark:focus:ring-[#4DA897]/50"
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="book-meta-authors"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white mb-1"
              >
                Authors <span className="font-normal text-slate-400">(comma-separated)</span>
              </label>
              <input
                id="book-meta-authors"
                data-testid="book-meta-authors-input"
                type="text"
                value={draft.authorsText}
                onChange={(e) => setDraft((prev) => ({ ...prev, authorsText: e.target.value }))}
                placeholder="e.g., Michael A. Gropper, Ronald D. Miller"
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1E4D45]/40 dark:focus:ring-[#4DA897]/50"
              />
            </div>

            <div>
              <label
                htmlFor="book-meta-edition"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white mb-1"
              >
                Edition
              </label>
              <input
                id="book-meta-edition"
                data-testid="book-meta-edition-input"
                type="text"
                value={draft.edition}
                onChange={(e) => setDraft((prev) => ({ ...prev, edition: e.target.value }))}
                placeholder="e.g., 10th ed."
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1E4D45]/40 dark:focus:ring-[#4DA897]/50"
              />
            </div>

            <div>
              <label
                htmlFor="book-meta-publisher"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white mb-1"
              >
                Publisher
              </label>
              <input
                id="book-meta-publisher"
                data-testid="book-meta-publisher-input"
                type="text"
                value={draft.publisher}
                onChange={(e) => setDraft((prev) => ({ ...prev, publisher: e.target.value }))}
                placeholder="e.g., Elsevier"
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1E4D45]/40 dark:focus:ring-[#4DA897]/50"
              />
            </div>

            <div>
              <label
                htmlFor="book-meta-year"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white mb-1"
              >
                Publication Year
              </label>
              <input
                id="book-meta-year"
                data-testid="book-meta-year-input"
                type="text"
                inputMode="numeric"
                maxLength={4}
                value={draft.publishYearText}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    publishYearText: e.target.value.replace(/[^0-9]/g, '').slice(0, 4),
                  }))
                }
                placeholder="e.g., 2025"
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm font-mono-num text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1E4D45]/40 dark:focus:ring-[#4DA897]/50"
              />
            </div>

            <div>
              <label
                htmlFor="book-meta-isbn"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white mb-1"
              >
                ISBN
              </label>
              <input
                id="book-meta-isbn"
                data-testid="book-meta-isbn-input"
                type="text"
                value={draft.isbn}
                onChange={(e) => setDraft((prev) => ({ ...prev, isbn: e.target.value }))}
                placeholder="e.g., 9780323935920"
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm font-mono-num text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1E4D45]/40 dark:focus:ring-[#4DA897]/50"
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="book-meta-overview"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white mb-1"
              >
                Note / Scope
              </label>
              <textarea
                id="book-meta-overview"
                data-testid="book-meta-overview-input"
                rows={2}
                value={draft.overview}
                onChange={(e) => setDraft((prev) => ({ ...prev, overview: e.target.value }))}
                placeholder="Concise study note for this volume…"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1E4D45]/40 dark:focus:ring-[#4DA897]/50 resize-y"
              />
            </div>
          </div>

          {onExportFixedPdf && (
            <div className="rounded-xl border border-slate-200/90 dark:border-[#242E39] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                    Export PDF with Fixed Metadata
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                    Writes updated title and author fields into a separate PDF copy.
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="export-fixed-metadata-pdf-btn"
                  disabled={saving || Boolean(exportStatus)}
                  onClick={() => void handleExportPdf()}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#2F3A47] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{exportStatus ?? 'Export Fixed PDF'}</span>
                </button>
              </div>
              {exportFeedback && (
                <p
                  role="status"
                  className={`flex items-start gap-1.5 text-xs ${
                    exportFeedback.ok
                      ? 'text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white'
                      : 'text-rose-600 dark:text-rose-400 eink:text-black eink-dark:text-white'
                  }`}
                >
                  {exportFeedback.ok ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  )}
                  <span>{exportFeedback.message}</span>
                </p>
              )}
            </div>
          )}

          {formError && (
            <p className="text-xs font-medium text-rose-600 dark:text-rose-400 eink:text-black eink-dark:text-white">
              {formError}
            </p>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 sm:px-6 pt-3.5 pb-[calc(0.875rem+max(0px,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] border-t border-slate-200 dark:border-[#232B35] eink:border-black eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black flex flex-wrap items-center justify-between gap-2">
          <div>
            {mode === 'import' && hasMoreInQueue && onSkipRemaining && (
              <button
                type="button"
                disabled={saving || Boolean(exportStatus)}
                onClick={onSkipRemaining}
                className="min-h-[44px] px-3 text-xs font-medium text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:underline"
              >
                Keep defaults for remaining
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving || Boolean(exportStatus)}
              onClick={onClose}
              className="min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
            >
              {mode === 'import' ? 'Skip' : 'Cancel'}
            </button>
            <button
              type="submit"
              data-testid="book-metadata-save-btn"
              disabled={saving || Boolean(exportStatus)}
              className="min-h-[44px] px-5 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save Info'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
