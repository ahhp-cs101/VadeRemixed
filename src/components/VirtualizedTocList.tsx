import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { TopicSection } from '../types/vade';
import { computeTopicProgress } from '../lib/topicEngine';
import { computeVirtualWindow } from '../lib/virtualList';

interface VirtualizedTocListProps {
  topics: TopicSection[];
  visitedPages?: number[];
  activeTopicId?: string;
  onSelectTopic: (topic: TopicSection) => void;
}

const ITEM_HEIGHT = 84;
const OVERSCAN = 4;

export const VirtualizedTocList: React.FC<VirtualizedTocListProps> = ({
  topics,
  visitedPages,
  activeTopicId,
  onSelectTopic,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [filterQuery, setFilterQuery] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [containerHeight, setContainerHeight] = useState(520);

  const filteredTopics = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return topics;
    return topics.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        (t.chapterTitle && t.chapterTitle.toLowerCase().includes(q)) ||
        String(t.startPage).includes(q)
    );
  }, [topics, filterQuery]);

  // Measure actual scrollable viewport height
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientHeight > 0) {
        setContainerHeight(el.clientHeight);
      }
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, []);

  // Auto-scroll to currently active topic on initial open when unfiltered
  useEffect(() => {
    if (!activeTopicId || filterQuery.trim()) return;
    const el = scrollRef.current;
    if (!el) return;
    const idx = filteredTopics.findIndex((t) => t.id === activeTopicId);
    if (idx < 0) return;
    const targetTop = Math.max(0, idx * ITEM_HEIGHT - Math.floor(el.clientHeight / 3));
    el.scrollTop = targetTop;
    setScrollTop(targetTop);
  }, [activeTopicId, filterQuery, filteredTopics]);

  const virtualWindow = useMemo(
    () =>
      computeVirtualWindow({
        totalCount: filteredTopics.length,
        itemHeight: ITEM_HEIGHT,
        containerHeight,
        scrollTop,
        overscan: OVERSCAN,
      }),
    [filteredTopics.length, containerHeight, scrollTop]
  );

  const visibleTopics = useMemo(
    () => filteredTopics.slice(virtualWindow.startIndex, virtualWindow.endIndex),
    [filteredTopics, virtualWindow.startIndex, virtualWindow.endIndex]
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Compact filter input for large 500+ topic reference textbooks */}
      <div className="px-4 py-2.5 border-b border-slate-100 dark:border-[#1E252D] eink:border-black eink-dark:border-white bg-slate-50/70 dark:bg-[#0E1217]/70 eink:bg-white eink-dark:bg-black">
        <div className="relative flex items-center">
          <Search
            className="w-3.5 h-3.5 text-slate-400 eink:text-black eink-dark:text-white absolute left-3 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="text"
            enterKeyHint="search"
            value={filterQuery}
            onChange={(e) => {
              setFilterQuery(e.target.value);
              if (scrollRef.current) {
                scrollRef.current.scrollTop = 0;
              }
              setScrollTop(0);
            }}
            placeholder={`Filter ${topics.length} sections...`}
            aria-label="Filter table of contents"
            className="w-full min-h-[40px] pl-8 pr-8 rounded-xl border border-slate-200/90 dark:border-[#252E38] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 eink:placeholder:text-neutral-600 eink-dark:placeholder:text-neutral-400 focus:outline-hidden focus:ring-2 focus:ring-[#1E4D45]/35"
          />
          {filterQuery && (
            <button
              type="button"
              aria-label="Clear table of contents filter"
              onClick={() => {
                setFilterQuery('');
                if (scrollRef.current) scrollRef.current.scrollTop = 0;
                setScrollTop(0);
              }}
              className="absolute right-2 p-1 text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-600 dark:hover:text-slate-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Virtualized scroll container */}
      <div
        ref={scrollRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        data-testid="virtualized-toc-list"
        data-virtual-rendered-count={visibleTopics.length}
        data-virtual-total-count={filteredTopics.length}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain"
      >
        {filteredTopics.length === 0 ? (
          <div className="px-5 py-10 text-center text-xs text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-neutral-300">
            No sections match &ldquo;{filterQuery}&rdquo;.
          </div>
        ) : (
          <div
            style={{
              height: `${virtualWindow.totalHeight}px`,
              position: 'relative',
              width: '100%',
            }}
          >
            <div
              style={{
                transform: `translateY(${virtualWindow.offsetTop}px)`,
                position: 'absolute',
                top: 0,
                left: 0,
                right: 0,
              }}
            >
              {visibleTopics.map((t) => {
                const progress = computeTopicProgress(t, visitedPages);
                const isActive = activeTopicId === t.id;
                const statusLabel = t.excluded
                  ? 'Quarantined boilerplate'
                  : progress.state === 'completed'
                  ? `Studied${t.confidence ? ` · ${t.confidence}` : ''}`
                  : progress.state === 'in_progress'
                  ? progress.pagesRead >= progress.totalPages
                    ? 'All pages viewed · ready to complete'
                    : `${progress.pagesRead} / ${progress.totalPages} pages viewed`
                  : `Unread · ${progress.totalPages} ${progress.totalPages === 1 ? 'page' : 'pages'}`;

                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onSelectTopic(t)}
                    style={{ height: `${ITEM_HEIGHT}px` }}
                    className={`w-full px-5 py-3 text-left flex flex-col justify-center border-b border-slate-100 dark:border-[#1E252D] eink:border-black/40 eink-dark:border-white/30 transition-colors hover:bg-slate-50 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 ${
                      t.excluded ? 'opacity-50' : ''
                    } ${
                      isActive
                        ? 'bg-[#1E4D45]/[0.06] dark:bg-[#4DA897]/[0.09] eink:bg-neutral-100 eink-dark:bg-neutral-900 font-semibold'
                        : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white truncate leading-snug">
                          {isActive ? '▸ ' : ''}{t.title}
                        </p>
                        <p
                          className={`mt-0.5 text-xs truncate ${
                            t.excluded
                              ? 'text-slate-400 dark:text-slate-500 eink:text-neutral-600 eink-dark:text-neutral-400'
                              : progress.state === 'completed'
                              ? 'text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white'
                              : progress.state === 'in_progress'
                              ? 'text-amber-700 dark:text-amber-400 eink:text-black eink-dark:text-white'
                              : 'text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300'
                          }`}
                        >
                          {statusLabel}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <span className="block font-mono-num text-xs text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white">
                          {t.endPage > t.startPage
                            ? `pp. ${t.startPage}–${t.endPage}`
                            : `p. ${t.startPage}`}
                        </span>
                        {!t.excluded && (
                          <span
                            className={`block font-mono-num text-[11px] font-medium mt-0.5 ${
                              progress.state === 'completed'
                                ? 'text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white'
                                : progress.state === 'in_progress'
                                ? 'text-amber-700 dark:text-amber-400 eink:text-black eink-dark:text-white'
                                : 'text-slate-400 dark:text-slate-500 eink:text-neutral-700 eink-dark:text-neutral-300'
                            }`}
                          >
                            {progress.percent}%
                          </span>
                        )}
                      </div>
                    </div>

                    {!t.excluded && (
                      <div
                        role="progressbar"
                        aria-label={`${t.title} reading progress`}
                        aria-valuenow={progress.percent}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        className="mt-2 h-1.5 w-full rounded-full bg-slate-200/80 dark:bg-[#1E252D] eink:bg-white eink:border eink:border-black eink-dark:bg-black eink-dark:border eink-dark:border-white overflow-hidden"
                      >
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            progress.state === 'completed'
                              ? 'bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white'
                              : 'bg-amber-600/85 dark:bg-amber-400/85 eink:bg-black eink-dark:bg-white'
                          }`}
                          style={{ width: `${progress.percent}%` }}
                        />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
