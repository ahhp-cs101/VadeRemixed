import React, { useRef, useState } from 'react';
import { AlertTriangle, Trash2, X } from 'lucide-react';
import type { BookDeleteImpact } from '../lib/storageHygiene';
import { useBackHandler } from '../lib/backNavigation';
import { useDialogFocus } from '../lib/focusManagement';
import { useScrollLock } from '../lib/scrollLock';

interface DeleteBookModalProps {
  impact: BookDeleteImpact | null;
  onClose: () => void;
  onConfirm: (bookId: string, options: { deleteLinkedCards: boolean }) => Promise<void> | void;
}

export const DeleteBookModal: React.FC<DeleteBookModalProps> = ({
  impact,
  onClose,
  onConfirm,
}) => {
  const [deleteLinkedCards, setDeleteLinkedCards] = useState(false);
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  const open = Boolean(impact);
  useScrollLock(open);
  useDialogFocus(open, { containerRef: dialogRef });

  useBackHandler(
    () => {
      if (open && !busy) {
        onClose();
        return true;
      }
      return false;
    },
    open,
    { dismissOnEscape: true }
  );

  if (!impact) return null;

  const handleConfirm = async () => {
    setBusy(true);
    try {
      await onConfirm(impact.bookId, { deleteLinkedCards });
      setDeleteLinkedCards(false);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-book-modal-title"
      data-testid="delete-book-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4 overscroll-none vade-backdrop-in"
    >
      <div
        ref={dialogRef}
        className="w-full sm:max-w-md max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#26303B] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white shadow-2xl overflow-hidden pb-safe vade-sheet-up sm:vade-modal-in"
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-[#232B35] eink:border-black eink-dark:border-white flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-start gap-2.5 min-w-0">
            <span className="mt-0.5 w-8 h-8 rounded-xl bg-rose-500/12 text-rose-700 dark:text-rose-400 eink:bg-white eink:border eink:border-black eink:text-black eink-dark:bg-black eink-dark:border eink-dark:border-white eink-dark:text-white flex items-center justify-center shrink-0">
              <AlertTriangle className="w-4 h-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2
                id="delete-book-modal-title"
                className="font-display text-base sm:text-lg font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white"
              >
                Remove Textbook
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                {impact.bookTitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label="Cancel textbook removal"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1E2630] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div
          data-vade-scroll-container="true"
          className="flex-1 overflow-y-auto overscroll-contain p-5 space-y-4"
        >
          {/* Impact Summary */}
          <div className="rounded-xl bg-slate-50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border border-slate-200/80 dark:border-[#1E252D] eink:border eink:border-black eink-dark:border eink-dark:border-white p-3.5 text-xs text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white space-y-1 break-words">
            <p className="font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white">
              Removing this volume clears its local PDF cache, search index, and:
            </p>
            <p className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
              {impact.annotationCount} highlight{impact.annotationCount === 1 ? '' : 's'} ·{' '}
              {impact.bookmarkCount} pinned bookmark{impact.bookmarkCount === 1 ? '' : 's'} ·{' '}
              {impact.linkedCardCount} linked flashcard{impact.linkedCardCount === 1 ? '' : 's'}
              {impact.exclusiveImageBlobIds.length > 0
                ? ` · ${impact.exclusiveImageBlobIds.length} snipped diagram${impact.exclusiveImageBlobIds.length === 1 ? '' : 's'}`
                : ''}
            </p>
          </div>

          {/* Explicit Flashcard & Diagram Choice */}
          {impact.linkedCardCount > 0 ? (
            <div
              role="radiogroup"
              aria-label="Linked flashcards cleanup choice"
              className="space-y-2"
            >
              <button
                type="button"
                role="radio"
                aria-checked={!deleteLinkedCards}
                data-testid="delete-choice-keep-cards"
                onClick={() => setDeleteLinkedCards(false)}
                className={`w-full text-left p-3 rounded-xl border transition-colors break-words ${
                  !deleteLinkedCards
                    ? 'border-[#1E4D45] bg-[#1E4D45]/[0.05] dark:border-[#4DA897] dark:bg-[#4DA897]/10 eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white eink-dark:bg-black'
                    : 'border-slate-200 dark:border-[#2A333E] eink:border-neutral-400 eink-dark:border-neutral-600'
                }`}
              >
                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                  Remove Textbook Only (Keep {impact.linkedCardCount} Flashcard
                  {impact.linkedCardCount === 1 ? '' : 's'})
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                  Preserves your FSRS review schedule and snipped diagram images in Review.
                </p>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={deleteLinkedCards}
                data-testid="delete-choice-delete-cards"
                onClick={() => setDeleteLinkedCards(true)}
                className={`w-full text-left p-3 rounded-xl border transition-colors break-words ${
                  deleteLinkedCards
                    ? 'border-rose-500 bg-rose-50/70 dark:border-rose-400 dark:bg-rose-950/25 eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white eink-dark:bg-black'
                    : 'border-slate-200 dark:border-[#2A333E] eink:border-neutral-400 eink-dark:border-neutral-600'
                }`}
              >
                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                  Delete Textbook &amp; Linked Flashcards
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                  Also deletes {impact.linkedCardCount} flashcard
                  {impact.linkedCardCount === 1 ? '' : 's'}
                  {impact.exclusiveImageBlobIds.length > 0
                    ? ` and reclaims ${impact.exclusiveImageBlobIds.length} unreferenced diagram image${impact.exclusiveImageBlobIds.length === 1 ? '' : 's'}.`
                    : '.'}
                </p>
              </button>
            </div>
          ) : (
            <p className="text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 break-words">
              No flashcards are linked to this textbook. Your original PDF on device storage is never deleted.
            </p>
          )}

          {/* Actions */}
          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="min-h-[40px] px-4 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              data-testid="confirm-delete-book-btn"
              onClick={() => void handleConfirm()}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-rose-600 hover:bg-rose-700 eink:bg-black eink-dark:bg-white text-white eink-dark:text-black text-xs font-semibold transition-colors disabled:opacity-60"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {busy
                  ? 'Removing…'
                  : deleteLinkedCards && impact.linkedCardCount > 0
                  ? 'Delete Book & Cards'
                  : 'Remove Textbook'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
