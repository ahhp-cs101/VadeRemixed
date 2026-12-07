import React from 'react';
import { ChevronLeft, ChevronRight, Search, X } from 'lucide-react';

interface ReaderSearchBarProps {
  inputRef: React.RefObject<HTMLInputElement | null>;
  query: string;
  scanning: boolean;
  matchCount: number;
  activeMatchIdx: number;
  onChangeQuery: (next: string) => void;
  onStepMatch: (delta: -1 | 1) => void;
  onClose: () => void;
  isBottomRow?: boolean;
}

export const ReaderSearchBar: React.FC<ReaderSearchBarProps> = React.memo(
  ({
    inputRef,
    query,
    scanning,
    matchCount,
    activeMatchIdx,
    onChangeQuery,
    onStepMatch,
    onClose,
    isBottomRow = true,
  }) => {
    return (
      <div
        data-testid="in-doc-search-bar"
        className={`px-3 sm:px-4 py-2 ${isBottomRow ? 'rounded-b-2xl' : ''} bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border-t border-slate-200 dark:border-[#1E252D] eink:border-t-[1.5px] eink:border-black eink-dark:border-t-[1.5px] eink-dark:border-white flex items-center gap-2`}
      >
        <Search
          className="w-4 h-4 text-slate-400 dark:text-slate-500 eink:text-black eink-dark:text-white shrink-0"
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(e) => onChangeQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onStepMatch(e.shiftKey ? -1 : 1);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
          placeholder="Find term inside this textbook..."
          aria-label="Find term inside this textbook"
          className="flex-1 min-w-[96px] min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-slate-50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black text-xs sm:text-sm text-slate-900 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 eink:placeholder:text-neutral-600 eink-dark:placeholder:text-neutral-400 focus:outline-hidden focus:ring-2 focus:ring-[#1E4D45]/35 dark:focus:ring-[#4DA897]/35 eink:focus:ring-black eink-dark:focus:ring-white"
        />
        <span
          data-testid="in-doc-search-count"
          className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white whitespace-nowrap max-w-[82px] truncate shrink-0"
        >
          {scanning
            ? 'Searching...'
            : matchCount > 0
            ? `${activeMatchIdx + 1}/${matchCount}`
            : query.trim().length >= 2
            ? '0 matches'
            : ''}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={matchCount === 0}
            onClick={() => onStepMatch(-1)}
            aria-label="Previous search match"
            className="min-h-[40px] min-w-[40px] sm:min-h-[44px] sm:min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-35"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={matchCount === 0}
            onClick={() => onStepMatch(1)}
            aria-label="Next search match"
            className="min-h-[40px] min-w-[40px] sm:min-h-[44px] sm:min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 disabled:opacity-35"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close in-document search"
            className="min-h-[40px] min-w-[40px] sm:min-h-[44px] sm:min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }
);

ReaderSearchBar.displayName = 'ReaderSearchBar';
