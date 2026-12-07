import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  BookmarkPlus,
  Pill,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import type { BookBookmark, BookBookmarkCategory } from '../../types/vade';
import { BOOKMARK_CATEGORY_META, findBookmarkForPage } from '../../lib/readerBookmarks';
import { useBackHandler } from '../../lib/backNavigation';
import { useDialogFocus } from '../../lib/focusManagement';
import { useScrollLock } from '../../lib/scrollLock';

interface ReaderBookmarksDrawerProps {
  open: boolean;
  bookTitle: string;
  currentPage: number;
  currentTopicTitle?: string;
  bookmarks: BookBookmark[];
  onClose: () => void;
  onSaveBookmark: (input: {
    pageNumber: number;
    label: string;
    category: BookBookmarkCategory;
  }) => void;
  onDeleteBookmark: (bookmarkId: string) => void;
  onJumpToPage: (pageNumber: number) => void;
}

const CATEGORY_ORDER: BookBookmarkCategory[] = ['dosing', 'crisis', 'table', 'general'];

export const ReaderBookmarksDrawer: React.FC<ReaderBookmarksDrawerProps> = React.memo(
  ({
    open,
    bookTitle,
    currentPage,
    currentTopicTitle,
    bookmarks,
    onClose,
    onSaveBookmark,
    onDeleteBookmark,
    onJumpToPage,
  }) => {
    const existingOnPage = findBookmarkForPage(bookmarks, currentPage);
    const [labelDraft, setLabelDraft] = useState('');
    const [categoryDraft, setCategoryDraft] = useState<BookBookmarkCategory>('dosing');
    const [filterCategory, setFilterCategory] = useState<'all' | BookBookmarkCategory>('all');
    const drawerRef = useRef<HTMLDivElement>(null);

    useScrollLock(open);
    useDialogFocus(open, { containerRef: drawerRef });
    useBackHandler(
      () => {
        if (open) {
          onClose();
          return true;
        }
        return false;
      },
      open,
      { dismissOnEscape: true }
    );

    useEffect(() => {
      if (!open) return;
      if (existingOnPage) {
        setLabelDraft(existingOnPage.label);
        setCategoryDraft(existingOnPage.category);
      } else {
        setLabelDraft(currentTopicTitle ? `${currentTopicTitle} (p. ${currentPage})` : '');
        setCategoryDraft('dosing');
      }
    }, [open, currentPage, existingOnPage?.id, existingOnPage?.label, existingOnPage?.category, currentTopicTitle]);

    if (!open) return null;

    const filtered =
      filterCategory === 'all'
        ? bookmarks
        : bookmarks.filter((b) => b.category === filterCategory);

    const renderCategoryIcon = (cat: BookBookmarkCategory) => {
      switch (cat) {
        case 'dosing':
          return <Pill className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
        case 'crisis':
          return <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
        case 'table':
          return <Table2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
        default:
          return <Bookmark className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
      }
    };

    const handleSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      onSaveBookmark({
        pageNumber: currentPage,
        label: labelDraft.trim() || `Page ${currentPage}`,
        category: categoryDraft,
      });
    };

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Quick Bookmarks and Pinned Protocols"
        data-testid="reader-bookmarks-drawer"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
        className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-xs overscroll-none vade-backdrop-in"
      >
        <div
          ref={drawerRef}
          className="w-full max-w-sm h-full rounded-l-2xl overflow-hidden bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border-l border-slate-200 dark:border-[#232B35] eink:border-l-[1.5px] eink:border-black eink-dark:border-l-[1.5px] eink-dark:border-white flex flex-col vade-drawer-right"
        >
          {/* Header */}
          <div className="pt-safe border-b border-slate-200 dark:border-[#232B35] eink:border-black eink-dark:border-white">
            <div className="px-5 py-4 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="font-display text-base font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white truncate">
                  Pinned Protocols &amp; Bookmarks
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                  {bookTitle} · 1-tap recall for dosing tables &amp; crisis pages
                </p>
              </div>
              <button
                type="button"
                aria-label="Close pinned bookmarks"
                onClick={onClose}
                className="min-h-[44px] min-w-[44px] shrink-0 flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1E2630] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Pin Current Page Form */}
          <form
            onSubmit={handleSubmit}
            className="p-4 border-b border-slate-200/80 dark:border-[#1E252D] eink:border-black eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217]/80 eink:bg-white eink-dark:bg-black space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                {existingOnPage ? `Update Pin on p. ${currentPage}` : `Pin Current Page (p. ${currentPage})`}
              </span>
              {existingOnPage && (
                <span className="text-[11px] font-medium text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white">
                  Pinned
                </span>
              )}
            </div>

            <div className="grid grid-cols-4 gap-1" role="radiogroup" aria-label="Bookmark category">
              {CATEGORY_ORDER.map((cat) => {
                const selected = categoryDraft === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setCategoryDraft(cat)}
                    className={`min-h-[40px] px-1.5 rounded-xl text-[11px] font-medium border flex items-center justify-center gap-1 transition-colors ${
                      selected
                        ? 'bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black border-transparent'
                        : 'bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white'
                    }`}
                  >
                    {renderCategoryIcon(cat)}
                    <span className="truncate">{BOOKMARK_CATEGORY_META[cat].shortLabel}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={labelDraft}
                onChange={(e) => setLabelDraft(e.target.value)}
                placeholder={BOOKMARK_CATEGORY_META[categoryDraft].placeholder}
                aria-label="Bookmark label"
                data-testid="bookmark-label-input"
                className="flex-1 min-w-0 min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 eink:placeholder:text-neutral-600 eink-dark:placeholder:text-neutral-400 focus:outline-hidden focus:ring-2 focus:ring-[#1E4D45]/35 dark:focus:ring-[#4DA897]/35 eink:focus:ring-black eink-dark:focus:ring-white"
              />
              <button
                type="submit"
                data-testid="pin-current-page-submit"
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink:hover:bg-neutral-800 eink-dark:bg-white eink-dark:hover:bg-neutral-200 text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold transition-colors shrink-0"
              >
                <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{existingOnPage ? 'Update' : 'Pin'}</span>
              </button>
            </div>
          </form>

          {/* Filter Row */}
          {bookmarks.length > 0 && (
            <div className="px-4 py-2 border-b border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white flex items-center gap-1 overflow-x-auto">
              <button
                type="button"
                onClick={() => setFilterCategory('all')}
                className={`min-h-[40px] px-2.5 rounded-xl text-[11px] font-medium whitespace-nowrap transition-colors ${
                  filterCategory === 'all'
                    ? 'bg-slate-900 dark:bg-slate-100 eink:bg-black eink-dark:bg-white text-white dark:text-slate-900 eink:text-white eink-dark:text-black'
                    : 'text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900'
                }`}
              >
                All ({bookmarks.length})
              </button>
              {CATEGORY_ORDER.map((cat) => {
                const count = bookmarks.filter((b) => b.category === cat).length;
                if (count === 0) return null;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setFilterCategory(cat)}
                    className={`min-h-[40px] px-2.5 rounded-xl text-[11px] font-medium whitespace-nowrap transition-colors ${
                      filterCategory === cat
                        ? 'bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black'
                        : 'text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900'
                    }`}
                  >
                    {BOOKMARK_CATEGORY_META[cat].shortLabel} ({count})
                  </button>
                );
              })}
            </div>
          )}

          {/* Pinned Bookmarks List */}
          <div
            data-vade-scroll-container="true"
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain divide-y divide-slate-100 dark:divide-[#1E252D] eink:divide-black eink-dark:divide-white pb-safe"
          >
            {filtered.length === 0 ? (
              <div className="px-6 py-10 text-center space-y-1.5">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white">
                  No pinned pages yet
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 leading-relaxed">
                  Pin dosing tables, crisis checklists, or airway algorithms above for instant 1-tap recall on shift.
                </p>
              </div>
            ) : (
              filtered.map((bm) => {
                const isCurrent = bm.pageNumber === currentPage;
                return (
                  <div
                    key={bm.id}
                    data-testid={`bookmark-item-${bm.pageNumber}`}
                    className={`px-4 py-3 flex items-center justify-between gap-2 ${
                      isCurrent
                        ? 'bg-[#1E4D45]/[0.06] dark:bg-[#4DA897]/12 eink:bg-neutral-100 eink-dark:bg-neutral-900'
                        : ''
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onJumpToPage(bm.pageNumber);
                        onClose();
                      }}
                      className="min-w-0 flex-1 text-left flex items-start gap-2.5 group"
                    >
                      <span
                        className={`mt-0.5 w-7 h-7 rounded-xl flex items-center justify-center shrink-0 ${
                          bm.category === 'crisis'
                            ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 eink:bg-white eink:border eink:border-black eink:text-black eink-dark:bg-black eink-dark:border eink-dark:border-white eink-dark:text-white'
                            : 'bg-[#1E4D45]/10 dark:bg-[#4DA897]/15 text-[#1E4D45] dark:text-[#7CD0BF] eink:bg-white eink:border eink:border-black eink:text-black eink-dark:bg-black eink-dark:border eink-dark:border-white eink-dark:text-white'
                        }`}
                      >
                        {renderCategoryIcon(bm.category)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs sm:text-sm font-medium text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white truncate group-hover:text-[#1E4D45] dark:group-hover:text-[#7CD0BF] eink:group-hover:underline eink-dark:group-hover:underline">
                          {bm.label}
                        </p>
                        <p className="mt-0.5 text-[11px] font-mono-num text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300">
                          {BOOKMARK_CATEGORY_META[bm.category].shortLabel} · p. {bm.pageNumber}
                        </p>
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove bookmark ${bm.label}`}
                      onClick={() => onDeleteBookmark(bm.id)}
                      className="min-h-[44px] min-w-[44px] sm:min-h-[40px] sm:min-w-[40px] flex items-center justify-center rounded-xl text-slate-400 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    );
  }
);

ReaderBookmarksDrawer.displayName = 'ReaderBookmarksDrawer';
