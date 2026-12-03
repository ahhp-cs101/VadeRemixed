import React from 'react';
import type { ReaderPaperMode, TopicSection } from '../../types/vade';
import { formatTopicPageSpan } from '../../lib/topicBreaks';

interface ReaderTopicDividerProps {
  topic: TopicSection;
  paperMode: ReaderPaperMode;
  variant?: 'vertical' | 'reflow' | 'margin';
  pageNumber?: number;
  maxWidthPx?: number;
}

/**
 * Quiet, non-interactive hairline section divider placed between pages
 * (or in the outer top paper margin in page-flip mode).
 * Zero floating overlays, zero pill boxes, zero distraction while reading.
 */
export const ReaderTopicDivider: React.FC<ReaderTopicDividerProps> = React.memo(
  ({ topic, paperMode, variant = 'vertical', pageNumber, maxWidthPx }) => {
    const isEinkLight = paperMode === 'eink';
    const isEinkDark = paperMode === 'eink-dark';
    const isNight = paperMode === 'night';

    const ruleClass = isEinkDark
      ? 'bg-white/75'
      : isEinkLight
      ? 'bg-black/70'
      : isNight
      ? 'bg-slate-400/20'
      : 'bg-slate-400/30';

    const titleClass = isEinkDark
      ? 'text-white'
      : isEinkLight
      ? 'text-black'
      : isNight
      ? 'text-slate-200/90'
      : 'text-slate-700';

    const metaClass = isEinkDark
      ? 'text-neutral-300'
      : isEinkLight
      ? 'text-neutral-700'
      : isNight
      ? 'text-slate-400/80'
      : 'text-slate-500';

    const pageSpan = formatTopicPageSpan(topic);
    const heightClass = variant === 'vertical' ? 'h-[44px] shrink-0' : 'py-1.5';

    return (
      <div
        role="separator"
        aria-label={`Section: ${topic.title}, ${pageSpan}`}
        data-testid={
          pageNumber !== undefined
            ? `topic-inline-divider-${pageNumber}`
            : 'topic-inline-divider'
        }
        style={maxWidthPx ? { maxWidth: `${maxWidthPx}px` } : undefined}
        className={`pointer-events-none select-none w-full ${
          variant === 'reflow' ? '' : 'max-w-[min(100%,680px)] mx-auto px-2'
        } ${heightClass} flex items-center gap-3`}
      >
        <span aria-hidden="true" className={`h-px flex-1 min-w-[16px] ${ruleClass}`} />
        <div className="min-w-0 max-w-[82%] flex items-baseline gap-1.5 text-[11px] leading-none">
          <span className={`font-semibold truncate ${titleClass}`}>{topic.title}</span>
          <span aria-hidden="true" className={`shrink-0 ${metaClass}`}>
            ·
          </span>
          <span className={`font-mono-num shrink-0 whitespace-nowrap text-[10px] ${metaClass}`}>
            {pageSpan}
          </span>
        </div>
        <span aria-hidden="true" className={`h-px flex-1 min-w-[16px] ${ruleClass}`} />
      </div>
    );
  }
);

ReaderTopicDivider.displayName = 'ReaderTopicDivider';
