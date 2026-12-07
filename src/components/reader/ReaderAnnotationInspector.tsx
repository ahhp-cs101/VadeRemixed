import React, { useEffect, useRef, useState } from 'react';
import { Check, MessageSquarePlus, StickyNote, Trash2, X } from 'lucide-react';
import type { HighlightColor, PdfAnnotation } from '../../types/vade';
import { HIGHLIGHT_STYLES } from './highlightPalette';

interface ReaderAnnotationInspectorProps {
  annotation: PdfAnnotation | null;
  resolvedText: string;
  autoEditNote?: boolean;
  chromeVisible?: boolean;
  wordPacerEnabled?: boolean;
  onClose: () => void;
  onUpdateAnnotation: (updated: PdfAnnotation) => void;
  onDeleteAnnotation: (id: string) => void;
  onCreateFlashcard: (text: string, pageNumber: number) => void;
}

export const ReaderAnnotationInspector: React.FC<ReaderAnnotationInspectorProps> = React.memo(
  ({
    annotation,
    resolvedText,
    autoEditNote = false,
    chromeVisible = true,
    wordPacerEnabled = false,
    onClose,
    onUpdateAnnotation,
    onDeleteAnnotation,
    onCreateFlashcard,
  }) => {
    const [noteDraft, setNoteDraft] = useState('');
    const [editingNote, setEditingNote] = useState(false);
    const noteInputRef = useRef<HTMLTextAreaElement>(null);

    useEffect(() => {
      if (!annotation) return;
      setNoteDraft(annotation.noteText ?? '');
      setEditingNote(Boolean(autoEditNote && annotation.source === 'vade'));
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [annotation?.id, autoEditNote]);

    useEffect(() => {
      if (!annotation) return;
      setNoteDraft(annotation.noteText ?? '');
    }, [annotation?.noteText]);

    useEffect(() => {
      if (editingNote) {
        const timer = window.setTimeout(() => noteInputRef.current?.focus(), 30);
        return () => window.clearTimeout(timer);
      }
    }, [editingNote]);

    if (!annotation) return null;

    const kindLabel =
      annotation.kind === 'underline'
        ? 'underline'
        : annotation.kind === 'ink'
        ? 'pen drawing'
        : annotation.kind === 'note'
        ? 'clinical note'
        : 'highlight';

    const canEdit = annotation.source === 'vade';

    const handleRecolor = (nextColor: HighlightColor) => {
      if (!canEdit || nextColor === annotation.color) return;
      onUpdateAnnotation({
        ...annotation,
        color: nextColor,
        updatedAt: Date.now(),
        syncedToPdf: false,
      });
    };

    const handleSaveNote = (e: React.FormEvent) => {
      e.preventDefault();
      if (!canEdit) return;
      const trimmed = noteDraft.trim();
      onUpdateAnnotation({
        ...annotation,
        noteText: trimmed.length > 0 ? trimmed : undefined,
        updatedAt: Date.now(),
        syncedToPdf: false,
      });
      setEditingNote(false);
    };

    const bottomPositionClass = wordPacerEnabled
      ? chromeVisible
        ? 'bottom-[calc(132px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
        : 'bottom-[calc(78px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
      : chromeVisible
      ? 'bottom-[calc(68px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
      : 'bottom-[calc(16px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]';

    return (
      <div
        data-testid="highlight-inspector"
        data-annotation-color={annotation.color}
        onClick={(e) => e.stopPropagation()}
        className={`fixed ${bottomPositionClass} left-4 right-4 sm:left-1/2 sm:-translate-x-1/2 sm:w-full sm:max-w-md z-50 rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white p-4 shadow-xl eink:shadow-none eink-dark:shadow-none space-y-3 vade-popover-in`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-white/75">
              {annotation.source === 'imported_pdf'
                ? `Embedded PDF ${kindLabel}`
                : annotation.syncedToPdf
                ? `Saved inside PDF · ${kindLabel}`
                : `Local ${kindLabel} · p. ${annotation.pageNumber}`}
            </p>
            <p className="mt-1 text-sm text-slate-800 dark:text-slate-200 eink:text-black eink-dark:text-white line-clamp-3">
              {annotation.kind === 'ink'
                ? `Freehand pen annotation on page ${annotation.pageNumber}`
                : resolvedText || `Annotated passage on page ${annotation.pageNumber}`}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close annotation detail"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] sm:min-h-[38px] sm:min-w-[38px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white eink:text-black eink-dark:text-white eink-dark:hover:bg-white/15 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 1-Tap Recolor Palette */}
        {canEdit && (
          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white">
              Color
            </span>
            <div className="flex items-center gap-2">
              {(Object.keys(HIGHLIGHT_STYLES) as HighlightColor[]).map((col) => {
                const selected = annotation.color === col;
                return (
                  <button
                    key={col}
                    type="button"
                    data-testid={`inspector-color-${col}`}
                    aria-label={`Change color to ${HIGHLIGHT_STYLES[col].label}`}
                    aria-pressed={selected}
                    onClick={() => handleRecolor(col)}
                    className={`w-7 h-7 rounded-full ${HIGHLIGHT_STYLES[col].swatch} transition-transform ${
                      selected
                        ? 'ring-2 ring-offset-2 ring-slate-900 dark:ring-white dark:ring-offset-[#14191F] eink:ring-black eink-dark:ring-white eink-dark:ring-offset-black scale-110'
                        : 'opacity-75 hover:opacity-100'
                    }`}
                  />
                );
              })}
            </div>
          </div>
        )}

        {/* Inline Clinical Note Display / Editor */}
        {editingNote && canEdit ? (
          <form onSubmit={handleSaveNote} className="space-y-2">
            <textarea
              ref={noteInputRef}
              rows={2}
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              placeholder="Add clinical pearl, dosing caveat, or exam note..."
              aria-label="Clinical note for highlight"
              data-testid="inspector-note-input"
              className="w-full rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black px-3 py-2 text-xs text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 eink-dark:placeholder:text-white/50 focus:outline-hidden focus:ring-2 focus:ring-[#1E4D45]/35 eink-dark:focus:ring-white/40"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setNoteDraft(annotation.noteText ?? '');
                  setEditingNote(false);
                }}
                className="min-h-[40px] sm:min-h-[38px] px-3 rounded-lg text-xs text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white/80 hover:bg-slate-100 dark:hover:bg-[#1D252F] eink-dark:hover:bg-white/15 whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                type="submit"
                data-testid="inspector-note-save"
                className="inline-flex items-center gap-1 min-h-[40px] sm:min-h-[38px] px-3 rounded-lg bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold whitespace-nowrap"
              >
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Save Note</span>
              </button>
            </div>
          </form>
        ) : annotation.noteText ? (
          <div
            data-testid="inspector-saved-note"
            className="rounded-xl bg-slate-50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border border-slate-200/80 dark:border-[#232B35] eink:border-black eink-dark:border-white px-3 py-2 text-xs text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
          >
            <span className="font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
              Note:{' '}
            </span>
            {annotation.noteText}
          </div>
        ) : null}

        {/* Action Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white/40">
          <div className="flex items-center gap-1.5">
            {canEdit && !editingNote && (
              <button
                type="button"
                data-testid="inspector-edit-note-btn"
                onClick={() => setEditingNote(true)}
                className="inline-flex items-center gap-1 min-h-[44px] sm:min-h-[40px] px-2.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink-dark:hover:bg-white/15 whitespace-nowrap"
              >
                <StickyNote className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{annotation.noteText ? 'Edit Note' : 'Add Note'}</span>
              </button>
            )}
            {annotation.kind !== 'ink' && (
              <button
                type="button"
                onClick={() => {
                  onCreateFlashcard(
                    annotation.noteText
                      ? `${resolvedText}\n\nNote: ${annotation.noteText}`
                      : resolvedText,
                    annotation.pageNumber
                  );
                  onClose();
                }}
                className="inline-flex items-center gap-1 min-h-[44px] sm:min-h-[40px] px-2.5 rounded-lg text-xs font-semibold text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink-dark:hover:bg-white/15 whitespace-nowrap"
              >
                <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Make Flashcard</span>
              </button>
            )}
          </div>
          {canEdit && (
            <button
              type="button"
              onClick={() => {
                onDeleteAnnotation(annotation.id);
                onClose();
              }}
              className="inline-flex items-center gap-1 min-h-[44px] sm:min-h-[40px] px-2.5 rounded-lg text-xs font-medium text-rose-600 dark:text-rose-400 eink:text-black eink-dark:text-white hover:bg-rose-50 dark:hover:bg-rose-950/30 eink-dark:hover:bg-white/15 whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Remove</span>
            </button>
          )}
        </div>
      </div>
    );
  }
);

ReaderAnnotationInspector.displayName = 'ReaderAnnotationInspector';
