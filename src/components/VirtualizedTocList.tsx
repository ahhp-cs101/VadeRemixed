import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Circle, RotateCcw, Search, X } from 'lucide-react';
import type { TopicSection } from '../types/vade';
import { computeTopicProgress, hasTopicReadingActivity } from '../lib/topicEngine';
import { computeVirtualWindow } from '../lib/virtualList';

interface VirtualizedTocListProps {
  topics: TopicSection[];
  visitedPages?: number[];
  activeTopicId?: string;
  onSelectTopic: (topic: TopicSection) => void;
  onToggleTopicComplete?: (topic: TopicSection) => void;
  onMarkTopicUnread?: (topic: TopicSection) => void;
}

const ITEM_HEIGHT = 72;
const OVERSCAN = 4;

export const VirtualizedTocList: React.FC<VirtualizedTocListProps> = ({
  topics,
  visitedPages,
  activeTopicId,
  onSelectTopic,
  onToggleTopicComplete,
  onMarkTopicUnread,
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
            className="w-full min-h-[44px] pl-8 pr-10 rounded-xl border border-slate-200/90 dark:border-[#252E38] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-xs text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white placeholder:text-slate-400 eink:placeholder:text-neutral-600 eink-dark:placeholder:text-neutral-400 focus:outline-hidden focus:ring-2 focus:ring-[#1E4D45]/35"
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
              className="absolute right-1.5 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 eink:text-black eink-dark:text-white hover:text-slate-600 dark:hover:text-slate-200"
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
                const isCompleted = progress.state === 'completed';
                const hasActivity = hasTopicReadingActivity(t, visitedPages);
                const isInProgress = !isCompleted && hasActivity;
                const isActive = activeTopicId === t.id;
                const pageRangeLabel =
                  t.endPage > t.startPage ? `pp. ${t.startPage}–${t.endPage}` : `p. ${t.startPage}`;
                const statusLabel = t.excluded
                  ? 'Quarantined boilerplate'
                  : isCompleted
                  ? `Completed${t.confidence ? ` · ${t.confidence}` : ''}`
                  : isInProgress
                  ? `In progress · ${progress.totalPages} ${progress.totalPages === 1 ? 'page' : 'pages'}`
                  : `${progress.totalPages} ${progress.totalPages === 1 ? 'page' : 'pages'}`;

                return (
                  <div
                    key={t.id}
                    style={{ height: `${ITEM_HEIGHT}px` }}
                    className={`w-full px-3 sm:px-4 flex items-center gap-2 border-b border-slate-100 dark:border-[#1E252D] eink:border-black/40 eink-dark:border-white/30 transition-colors hover:bg-slate-50 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 ${
                      t.excluded ? 'opacity-50' : ''
                    } ${
                      isActive
                        ? 'bg-[#1E4D45]/[0.06] dark:bg-[#4DA897]/[0.09] eink:bg-neutral-100 eink-dark:bg-neutral-900 font-semibold'
                        : ''
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectTopic(t)}
                      className="min-w-0 flex-1 h-full py-2.5 pl-1.5 text-left flex flex-col justify-center"
                    >
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <p className="text-sm font-medium text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white truncate leading-snug">
                          {isActive ? '▸ ' : ''}{t.title}
                        </p>
                        <span className="shrink-0 font-mono-num text-[11px] text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white">
                          {pageRangeLabel}
                        </span>
                      </div>
                      <p
                        className={`mt-0.5 text-xs truncate ${
                          t.excluded
                            ? 'text-slate-400 dark:text-slate-500 eink:text-neutral-600 eink-dark:text-neutral-400'
                            : isCompleted
                            ? 'text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white font-medium'
                            : isInProgress
                            ? 'text-amber-700 dark:text-amber-400 eink:text-black eink-dark:text-white font-medium'
                            : 'text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300'
                        }`}
                      >
                        {statusLabel}
                      </p>
                    </button>

                    {!t.excluded && (isInProgress || isCompleted) && onMarkTopicUnread && (
                      <button
                        type="button"
                        data-testid={`toc-unread-btn-${t.id}`}
                        aria-label={`Mark ${t.title} unread`}
                        title="Mark unread"
                        onClick={(e) => {
                          e.stopPropagation();
                          onMarkTopicUnread(t);
                        }}
                        className="min-h-[40px] px-2 shrink-0 flex items-center gap-1 rounded-xl border border-slate-200 dark:border-[#26303B] eink:border eink:border-black eink-dark:border eink-dark:border-white text-[11px] font-medium text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1E2630]"
                      >
                        <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Unread</span>
                      </button>
                    )}

                    {!t.excluded && onToggleTopicComplete && (
                      <button
                        type="button"
                        data-testid={`toc-complete-toggle-${t.id}`}
                        aria-label={
                          isCompleted
                            ? `Mark ${t.title} unread`
                            : `Mark ${t.title} complete`
                        }
                        aria-pressed={isCompleted}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleTopicComplete(t);
                        }}
                        className={`min-h-[44px] min-w-[44px] shrink-0 flex items-center justify-center rounded-xl transition-colors ${
                          isCompleted
                            ? 'text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white bg-[#1E4D45]/10 dark:bg-[#4DA897]/15'
                            : 'text-slate-300 dark:text-slate-600 eink:text-neutral-500 eink-dark:text-neutral-500 hover:text-[#1E4D45] dark:hover:text-[#66BFAF] hover:bg-slate-100 dark:hover:bg-[#1E2630]'
                        }`}
                      >
                        {isCompleted ? (
                          <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
                        ) : (
                          <Circle className="w-5 h-5" aria-hidden="true" />
                        )}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
