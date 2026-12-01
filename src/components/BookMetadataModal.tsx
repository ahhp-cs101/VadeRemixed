import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookMarked,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  Plus,
  Search,
  Tag,
  X,
} from 'lucide-react';
import type { BookArchetype, EmbeddedPdfMetadata, TextbookMeta } from '../types/vade';
import {
  buildInitialBookDraft,
  cleanTextbookFileName,
  formatAuthorsInput,
  searchOnlineBookCandidates,
  type BookMetadataDraft,
  type OnlineBookCandidate,
} from '../lib/bookMetadata';
import {
  BOOK_ARCHETYPE_CATALOG,
  BOOK_ARCHETYPE_IDS,
  resolveBookArchetype,
} from '../lib/bookArchetypeEngine';
import {
  normalizeRotationTag,
  ROTATION_TAG_GROUPS,
  type RotationTagCategoryId,
} from '../lib/rotationFocus';
import { useBackHandler } from '../lib/backNavigation';

interface BookMetadataModalProps {
  open: boolean;
  mode: 'import' | 'edit';
  book: TextbookMeta | null;
  embeddedMetadata?: EmbeddedPdfMetadata;
  queuePosition?: { current: number; total: number };
  isOnline: boolean;
  onClose: () => void;
  onSkipRemaining?: () => void;
  onSave: (bookId: string, draft: BookMetadataDraft) => Promise<void> | void;
  onReoptimizeTopics?: (
    bookId: string,
    targetArchetype: BookArchetype
  ) => Promise<{
    tier: 'pdf_outline' | 'printed_toc' | 'in_memory';
    activeTopicsCount: number;
    quarantinedCount: number;
    mergedCount: number;
  } | null>;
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
  isOnline,
  onClose,
  onSkipRemaining,
  onSave,
  onReoptimizeTopics,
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
          archetype: 'disease_textbook',
        }
  );
  const [lookupBusy, setLookupBusy] = useState(false);
  const [candidates, setCandidates] = useState<OnlineBookCandidate[]>([]);
  const [lookupMessage, setLookupMessage] = useState<string | null>(null);
  const [showTagPicker, setShowTagPicker] = useState(false);
  const [activeTagCategory, setActiveTagCategory] = useState<RotationTagCategoryId>('subspecialties');
  const [customTagDraft, setCustomTagDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [reoptimizing, setReoptimizing] = useState(false);
  const [reoptimizeFeedback, setReoptimizeFeedback] = useState<string | null>(null);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportFeedback, setExportFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const lookupAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open || !book) return;
    setDraft(buildInitialBookDraft(book, embeddedMetadata));
    setCandidates([]);
    setLookupMessage(null);
    setShowTagPicker(false);
    setCustomTagDraft('');
    setReoptimizing(false);
    setReoptimizeFeedback(null);
    setExportStatus(null);
    setExportFeedback(null);
    setFormError(null);
    return () => {
      lookupAbortRef.current?.abort();
    };
  }, [open, book?.id, embeddedMetadata]);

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

  const handleLookupOnline = async () => {
    if (!isOnline) {
      setLookupMessage('You are offline — edit fields manually below.');
      return;
    }
    if (!draft.isbn.trim() && draft.title.trim().length < 2) {
      setLookupMessage('Enter a textbook title or ISBN first, then tap Look Up.');
      return;
    }
    lookupAbortRef.current?.abort();
    const controller = new AbortController();
    lookupAbortRef.current = controller;

    setLookupBusy(true);
    setLookupMessage(null);
    setCandidates([]);
    try {
      const results = await searchOnlineBookCandidates(
        {
          title: draft.title,
          author: draft.authorsText,
          isbn: draft.isbn,
          isOnline,
        },
        controller.signal
      );
      if (controller.signal.aborted) return;
      if (results.length === 0) {
        setLookupMessage(
          'No exact match found on Open Library or Crossref. Try searching with a shorter title or ISBN-13.'
        );
      } else {
        setCandidates(results);
      }
    } catch {
      if (!controller.signal.aborted) {
        setLookupMessage('Lookup request timed out. You can still edit fields manually.');
      }
    } finally {
      if (!controller.signal.aborted) {
        setLookupBusy(false);
      }
    }
  };

  const handleApplyCandidate = (candidate: OnlineBookCandidate) => {
    setDraft((prev) => {
      const mergedTags = [...prev.rotationTags];
      for (const tag of candidate.suggestedRotationTags) {
        if (!mergedTags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
          mergedTags.push(tag);
        }
      }
      const nextSources = candidate.sourceUrl
        ? [{ title: candidate.source, uri: candidate.sourceUrl }]
        : prev.sources;

      return {
        ...prev,
        title: candidate.title || prev.title,
        authorsText:
          candidate.authors.length > 0 ? formatAuthorsInput(candidate.authors) : prev.authorsText,
        edition: candidate.edition || prev.edition,
        publisher: candidate.publisher || prev.publisher,
        publishYearText: candidate.publishYear ? String(candidate.publishYear) : prev.publishYearText,
        isbn: candidate.isbn || prev.isbn,
        overview: candidate.overview || prev.overview,
        clinicalScope:
          candidate.suggestedRotationTags[0] ||
          candidate.subjects[0] ||
          prev.clinicalScope,
        rotationTags: mergedTags,
        sources: nextSources,
      };
    });
    setCandidates([]);
    setLookupMessage(`Applied details from ${candidate.source} — review or tweak before saving.`);
    setFormError(null);
  };

  const handleToggleTag = (rawTag: string) => {
    const clean = normalizeRotationTag(rawTag);
    if (!clean) return;
    setDraft((prev) => {
      const exists = prev.rotationTags.some((t) => t.toLowerCase() === clean.toLowerCase());
      return {
        ...prev,
        rotationTags: exists
          ? prev.rotationTags.filter((t) => t.toLowerCase() !== clean.toLowerCase())
          : [...prev.rotationTags, clean],
      };
    });
  };

  const handleAddCustomTag = () => {
    const clean = normalizeRotationTag(customTagDraft);
    if (!clean) return;
    setDraft((prev) => {
      if (prev.rotationTags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
        return prev;
      }
      return { ...prev, rotationTags: [...prev.rotationTags, clean] };
    });
    setCustomTagDraft('');
  };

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
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full sm:max-w-2xl max-h-[92vh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#26303B] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white shadow-2xl overflow-hidden"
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
            className="min-w-[44px] min-h-[44px] -mr-2 -mt-1.5 flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 transition-colors shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable Form Body */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-4 space-y-4">
          {/* Suspicious / Distinct Embedded PDF Title Comparison */}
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
                    Embedded PDF title and filename differ — switch between them in one tap or edit freely below.
                  </>
                )}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDraft((prev) => ({ ...prev, title: cleanedFilename }))}
                  className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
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
                    className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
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

          {/* 1-Tap Online Lookup Bar */}
          <div className="rounded-xl border border-slate-200/90 dark:border-[#242E39] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                  Online Bibliographic Lookup
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                  {isOnline
                    ? 'Fetch verified title, authors, edition & publisher from Open Library or Crossref'
                    : 'Offline right now — edit all fields manually below'}
                </p>
              </div>
              <button
                type="button"
                data-testid="book-metadata-lookup-btn"
                disabled={lookupBusy || !isOnline}
                onClick={() => void handleLookupOnline()}
                className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3.5 py-2 rounded-xl border border-[#1E4D45]/35 dark:border-[#4DA897]/40 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-[#1E4D45]/10 dark:hover:bg-[#4DA897]/15 eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                {lookupBusy ? (
                  <>
                    <span className="h-3.5 w-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
                    <span>Searching…</span>
                  </>
                ) : (
                  <>
                    <Search className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Look Up Online</span>
                  </>
                )}
              </button>
            </div>

            {lookupMessage && (
              <p
                role="status"
                className="text-xs text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white"
              >
                {lookupMessage}
              </p>
            )}

            {candidates.length > 0 && (
              <div className="space-y-2 pt-1">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300">
                  Select a matching edition to pre-fill the form:
                </p>
                <div className="space-y-2">
                  {candidates.map((cand) => {
                    const metaBits = [
                      cand.authors.slice(0, 2).join(', ') || null,
                      cand.edition || null,
                      cand.publisher || null,
                      cand.publishYear ? String(cand.publishYear) : null,
                      cand.isbn ? `ISBN ${cand.isbn}` : null,
                    ].filter(Boolean);
                    return (
                      <div
                        key={cand.id}
                        className="rounded-xl border border-slate-200 dark:border-[#27313D] eink:border-black eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black p-3 flex items-start justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-0.5 flex-1">
                          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white break-words">
                            {cand.title}
                          </p>
                          {metaBits.length > 0 && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-800 eink-dark:text-neutral-300 font-mono-num break-words">
                              {metaBits.join(' · ')}
                            </p>
                          )}
                          <div className="flex items-center gap-2 text-[10px] text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-400">
                            <span>{cand.source}</span>
                            {cand.sourceUrl && /^https?:\/\//i.test(cand.sourceUrl) && (
                              <a
                                href={cand.sourceUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 hover:underline"
                              >
                                <span>View record</span>
                                <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
                              </a>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleApplyCandidate(cand)}
                          className="min-h-[40px] px-3 py-1.5 rounded-lg bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                        >
                          Apply
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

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
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 eink:placeholder:text-neutral-600 eink-dark:placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-[#1E4D45]/40 dark:focus:ring-[#4DA897]/50"
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="book-meta-authors"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white mb-1"
              >
                Authors <span className="font-normal text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-400">(comma-separated)</span>
              </label>
              <input
                id="book-meta-authors"
                data-testid="book-meta-authors-input"
                type="text"
                value={draft.authorsText}
                onChange={(e) => setDraft((prev) => ({ ...prev, authorsText: e.target.value }))}
                placeholder="e.g., Michael A. Gropper, Ronald D. Miller"
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 eink:placeholder:text-neutral-600 eink-dark:placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-[#1E4D45]/40 dark:focus:ring-[#4DA897]/50"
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
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 eink:placeholder:text-neutral-600 eink-dark:placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-[#1E4D45]/40 dark:focus:ring-[#4DA897]/50"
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
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 eink:placeholder:text-neutral-600 eink-dark:placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-[#1E4D45]/40 dark:focus:ring-[#4DA897]/50"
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
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm font-mono-num text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 eink:placeholder:text-neutral-600 eink-dark:placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-[#1E4D45]/40 dark:focus:ring-[#4DA897]/50"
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
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm font-mono-num text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 eink:placeholder:text-neutral-600 eink-dark:placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-[#1E4D45]/40 dark:focus:ring-[#4DA897]/50"
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="book-meta-overview"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white mb-1"
              >
                Clinical Summary
              </label>
              <textarea
                id="book-meta-overview"
                data-testid="book-meta-overview-input"
                rows={2}
                value={draft.overview}
                onChange={(e) => setDraft((prev) => ({ ...prev, overview: e.target.value }))}
                placeholder="Concise scope or study note for this volume…"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 eink:placeholder:text-neutral-600 eink-dark:placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-[#1E4D45]/40 dark:focus:ring-[#4DA897]/50 resize-y"
              />
            </div>
          </div>

          {/* Rotation / Specialty Tags */}
          <div className="space-y-2 pt-2 border-t border-slate-200/80 dark:border-[#222B35] eink:border-black eink-dark:border-white">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300 eink:text-black eink-dark:text-white">
                Rotation &amp; Specialty Tags
              </span>
              <button
                type="button"
                onClick={() => setShowTagPicker((v) => !v)}
                className="inline-flex items-center gap-1 min-h-[38px] px-3 py-1 rounded-lg border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-50 dark:hover:bg-[#1B222B] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
              >
                <Tag className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{showTagPicker ? 'Hide presets' : 'Browse tags'}</span>
              </button>
            </div>

            {draft.rotationTags.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {draft.rotationTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => handleToggleTag(tag)}
                    aria-label={`Remove ${tag} tag`}
                    className="inline-flex items-center gap-1.5 min-h-[36px] px-2.5 py-1 rounded-lg border border-[#1E4D45]/30 dark:border-[#4DA897]/35 eink:border-black eink-dark:border-white bg-[#1E4D45]/[0.07] dark:bg-[#4DA897]/15 eink:bg-white eink-dark:bg-black text-xs font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:opacity-80"
                  >
                    <span>{tag}</span>
                    <X className="w-3 h-3 shrink-0" aria-hidden="true" />
                  </button>
                ))}
              </div>
            )}

            {showTagPicker && (
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black border border-slate-200/80 dark:border-[#1E252D] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white space-y-2.5">
                <div
                  role="tablist"
                  aria-label="Anesthesia rotation categories"
                  className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-slate-200/60 dark:bg-[#161C23] eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white"
                >
                  {ROTATION_TAG_GROUPS.map((group) => {
                    const isSelectedTab = activeTagCategory === group.id;
                    return (
                      <button
                        key={group.id}
                        type="button"
                        role="tab"
                        aria-selected={isSelectedTab}
                        onClick={() => setActiveTagCategory(group.id)}
                        className={`min-h-[36px] px-2 py-1 rounded-md text-[11px] font-medium transition-colors truncate ${
                          isSelectedTab
                            ? 'bg-white dark:bg-[#232C37] eink:bg-black eink-dark:bg-white text-slate-900 dark:text-white eink:text-white eink-dark:text-black shadow-xs'
                            : 'text-slate-600 dark:text-slate-400 eink:text-black eink-dark:text-white'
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
                    const selected = draft.rotationTags.some(
                      (t) => t.toLowerCase() === preset.toLowerCase()
                    );
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => handleToggleTag(preset)}
                        className={`min-h-[36px] px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors inline-flex items-center gap-1 ${
                          selected
                            ? 'border-[#1E4D45] bg-[#1E4D45] text-white dark:border-[#4DA897] dark:bg-[#4DA897] dark:text-[#0B0E11] eink:border-black eink:bg-black eink:text-white eink-dark:border-white eink-dark:bg-white eink-dark:text-black'
                            : 'border-slate-200 dark:border-[#2A333E] bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-700 dark:text-slate-300 eink:border-black eink:text-black eink-dark:border-white eink-dark:text-white'
                        }`}
                      >
                        {selected && <Check className="w-3 h-3 shrink-0" aria-hidden="true" />}
                        <span>{preset}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <input
                    type="text"
                    value={customTagDraft}
                    onChange={(e) => setCustomTagDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddCustomTag();
                      }
                    }}
                    placeholder="Add custom tag (e.g., Oral Boards)…"
                    className="flex-1 min-w-0 min-h-[40px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-[#2A3440] eink:border-black eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={handleAddCustomTag}
                    className="inline-flex items-center gap-1 min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-[#2A3440] eink:border-black eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Add</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Book Format & Study Archetype (Auto-Detected with Manual Override + 2-Tier Re-Optimization) */}
          {(() => {
            const selectedArchetype = draft.archetype ?? resolveBookArchetype(book);
            const selectedPolicy = BOOK_ARCHETYPE_CATALOG[selectedArchetype];
            const profile = book.structuralProfile;
            const isManualOverride =
              profile?.source === 'manual' ||
              (profile && selectedArchetype !== profile.archetype);
            const signalSummary =
              profile?.signals && profile.signals.length > 0
                ? profile.signals.join(' · ')
                : selectedPolicy.description;

            const handleReoptimizeClick = async () => {
              if (!onReoptimizeTopics || reoptimizing) return;
              setReoptimizing(true);
              setReoptimizeFeedback(null);
              try {
                const res = await onReoptimizeTopics(book.id, selectedArchetype);
                if (res) {
                  const tierLabel =
                    res.tier === 'pdf_outline'
                      ? 'Re-built from PDF outline'
                      : res.tier === 'printed_toc'
                        ? 'Re-built from printed TOC'
                        : 'Optimized in memory (PDF unlinked or bookmark-less)';
                  const extras = [
                    `${res.activeTopicsCount} active topics`,
                    res.mergedCount > 0 ? `${res.mergedCount} merged` : null,
                    res.quarantinedCount > 0 ? `${res.quarantinedCount} filtered` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  setReoptimizeFeedback(`${tierLabel} — ${extras}. Reading progress preserved.`);
                }
              } catch {
                setReoptimizeFeedback('Could not re-optimize topics right now. Try again after saving.');
              } finally {
                setReoptimizing(false);
              }
            };

            return (
              <div
                data-testid="book-archetype-section"
                className="rounded-xl border border-slate-200/90 dark:border-[#242E39] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black p-3.5 space-y-2.5"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <label
                    htmlFor="book-archetype-select"
                    className="text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white"
                  >
                    Book Format &amp; Study Archetype
                  </label>
                  <span className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                    {isManualOverride ? 'Manual override' : 'Auto-detected'}
                    {profile?.medianWordsPerPage ? ` · ~${profile.medianWordsPerPage} wpp` : ''}
                  </span>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <select
                    id="book-archetype-select"
                    data-testid="book-archetype-select"
                    value={selectedArchetype}
                    onChange={(e) => {
                      setDraft((prev) => ({
                        ...prev,
                        archetype: e.target.value as BookArchetype,
                      }));
                      setReoptimizeFeedback(null);
                    }}
                    className="flex-1 min-w-0 min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2A3440] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs sm:text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white"
                  >
                    {BOOK_ARCHETYPE_IDS.map((id) => (
                      <option key={id} value={id}>
                        {BOOK_ARCHETYPE_CATALOG[id].label}
                      </option>
                    ))}
                  </select>

                  {mode === 'edit' && onReoptimizeTopics && (
                    <button
                      type="button"
                      data-testid="reoptimize-topics-btn"
                      disabled={saving || reoptimizing || Boolean(exportStatus)}
                      onClick={() => void handleReoptimizeClick()}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl border border-[#1E4D45]/35 dark:border-[#4DA897]/40 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white hover:bg-[#1E4D45]/[0.06] dark:hover:bg-[#4DA897]/15 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      {reoptimizing ? 'Optimizing…' : 'Re-optimize Topics'}
                    </button>
                  )}
                </div>

                <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-300 eink:text-neutral-800 eink-dark:text-neutral-200">
                  {selectedPolicy.description}
                  {' · '}
                  <span className="text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                    {signalSummary}
                  </span>
                </p>

                {reoptimizeFeedback && (
                  <p
                    role="status"
                    data-testid="reoptimize-topics-feedback"
                    className="text-[11px] font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white pt-1 border-t border-slate-200/70 dark:border-[#1E2630] eink:border-black/40 eink-dark:border-white/40"
                  >
                    {reoptimizeFeedback}
                  </p>
                )}
              </div>
            );
          })()}

          {/* Optional Export PDF with Fixed Metadata (Edit mode or any saved textbook) */}
          {onExportFixedPdf && (
            <div className="rounded-xl border border-slate-200/90 dark:border-[#242E39] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white">
                    Export PDF with Fixed Metadata
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                    Writes corrected title, author, subject &amp; tags into a portable PDF copy (keeps original untouched).
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="export-fixed-metadata-pdf-btn"
                  disabled={saving || Boolean(exportStatus)}
                  onClick={() => void handleExportPdf()}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#2F3A47] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  {exportStatus ? (
                    <>
                      <span className="h-3.5 w-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
                      <span>{exportStatus}</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Export Fixed PDF</span>
                    </>
                  )}
                </button>
              </div>

              {exportFeedback && (
                <div
                  role={exportFeedback.ok ? 'status' : 'alert'}
                  className={`flex items-start gap-2 rounded-lg px-3 py-2 text-xs border ${
                    exportFeedback.ok
                      ? 'bg-[#1E4D45]/10 dark:bg-[#4DA897]/15 eink:bg-white eink-dark:bg-black border-[#1E4D45]/25 dark:border-[#4DA897]/30 eink:border-black eink-dark:border-white text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white'
                      : 'bg-rose-50 dark:bg-rose-950/35 eink:bg-white eink-dark:bg-black border-rose-200 dark:border-rose-900/60 eink:border-black eink-dark:border-white text-rose-700 dark:text-rose-300 eink:text-black eink-dark:text-white'
                  }`}
                >
                  {exportFeedback.ok ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  )}
                  <span>{exportFeedback.message}</span>
                </div>
              )}
            </div>
          )}

          {formError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl bg-rose-50 dark:bg-rose-950/35 eink:bg-white eink-dark:bg-black border border-rose-200 dark:border-rose-900/60 eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300 eink:text-black eink-dark:text-white"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{formError}</span>
            </div>
          )}
        </div>

        {/* Sticky Footer CTA Bar (Thumb Zone) */}
        <div className="px-5 sm:px-6 py-3.5 border-t border-slate-200 dark:border-[#232B35] eink:border-black eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black flex flex-wrap items-center justify-between gap-2 pb-safe">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving || Boolean(exportStatus)}
              onClick={onClose}
              className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] transition-colors whitespace-nowrap"
            >
              {mode === 'import' ? 'Keep Defaults' : 'Cancel'}
            </button>
            {mode === 'import' && hasMoreInQueue && onSkipRemaining && (
              <button
                type="button"
                disabled={saving}
                onClick={onSkipRemaining}
                className="min-h-[44px] px-3 py-2 rounded-xl text-xs font-medium text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-neutral-300 hover:bg-slate-100 dark:hover:bg-[#1D252F] transition-colors whitespace-nowrap"
              >
                Skip All
              </button>
            )}
          </div>

          <button
            type="submit"
            data-testid="book-metadata-save-btn"
            disabled={saving || Boolean(exportStatus)}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-5 py-2.5 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs sm:text-sm font-semibold transition-colors disabled:opacity-60 whitespace-nowrap"
          >
            {saving
              ? 'Saving…'
              : mode === 'import'
              ? hasMoreInQueue
                ? 'Save & Next'
                : 'Save to Library'
              : 'Save Changes'}
          </button>
        </div>
      </form>
    </div>
  );
};
