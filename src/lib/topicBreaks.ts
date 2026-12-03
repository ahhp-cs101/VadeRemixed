import type { TopicSection } from '../types/vade';
import { findTopicForPage } from './topicEngine';

export const VERTICAL_TOPIC_DIVIDER_HEIGHT_PX = 44;

export interface TopicBreakIndex {
  /** Sorted ascending unique 1-based page numbers where a new topic opens */
  breakPages: number[];
  /** Maps each break page number to the TopicSection opening on that page */
  topicByStartPage: Map<number, TopicSection>;
}

/**
 * Builds a deterministic index of pages where a study topic begins, matching
 * `findTopicForPage` semantics so overlapping/sub-topic boundaries stay 100% consistent
 * with the active topic title shown in the reader.
 */
export function buildTopicBreakIndex(
  topics: TopicSection[],
  totalPages?: number
): TopicBreakIndex {
  const topicByStartPage = new Map<number, TopicSection>();
  if (!topics || topics.length === 0) {
    return { breakPages: [], topicByStartPage };
  }

  const candidatePages = new Set<number>();
  for (const t of topics) {
    if (t.excluded) continue;
    const start = Math.floor(t.startPage);
    if (!Number.isFinite(start) || start < 1) continue;
    if (typeof totalPages === 'number' && start > totalPages) continue;
    candidatePages.add(start);
  }

  if (candidatePages.size === 0) {
    return { breakPages: [], topicByStartPage };
  }

  const sortedCandidates = Array.from(candidatePages).sort((a, b) => a - b);
  const breakPages: number[] = [];

  for (const page of sortedCandidates) {
    const openingTopic = findTopicForPage(topics, page);
    if (!openingTopic) continue;
    const prevTopic = page > 1 ? findTopicForPage(topics, page - 1) : undefined;
    if (prevTopic && prevTopic.id === openingTopic.id) continue;
    breakPages.push(page);
    topicByStartPage.set(page, openingTopic);
  }

  return { breakPages, topicByStartPage };
}

/**
 * Counts how many sorted break pages lie strictly before `pageNumber` (`b < pageNumber`) in O(log T).
 */
export function countTopicBreaksBefore(breakPages: number[], pageNumber: number): number {
  let lo = 0;
  let hi = breakPages.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (breakPages[mid] < pageNumber) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Counts how many sorted break pages are `<= pageNumber` in O(log T).
 */
export function countTopicBreaksAtOrBefore(breakPages: number[], pageNumber: number): number {
  let lo = 0;
  let hi = breakPages.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (breakPages[mid] <= pageNumber) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Returns the exact Y offset (relative to the start of the page track) for `pageNumber` (1-based),
 * including all inline topic dividers preceding `pageNumber`.
 */
export function getVerticalPageTopOffset(
  pageNumber: number,
  baseSlotHeight: number,
  breakPages: number[],
  dividerHeight: number = VERTICAL_TOPIC_DIVIDER_HEIGHT_PX
): number {
  const safePage = Math.max(1, Math.floor(pageNumber));
  const safeSlot = Math.max(1, baseSlotHeight);
  const safeDivider = Math.max(0, dividerHeight);
  const breaksBefore =
    safeDivider > 0 && breakPages.length > 0
      ? countTopicBreaksBefore(breakPages, safePage)
      : 0;
  return (safePage - 1) * safeSlot + breaksBefore * safeDivider;
}

/**
 * Resolves the 1-based page number occupying `contentY` inside the virtualized vertical track
 * in O(log P * log T), remaining drift-free across 10,000+ pages.
 */
export function getVerticalPageAtContentY(
  contentY: number,
  totalPages: number,
  baseSlotHeight: number,
  breakPages: number[],
  dividerHeight: number = VERTICAL_TOPIC_DIVIDER_HEIGHT_PX
): number {
  const safeTotal = Math.max(1, Math.floor(totalPages));
  const safeSlot = Math.max(1, baseSlotHeight);
  const safeDivider = Math.max(0, dividerHeight);
  const y = Math.max(0, contentY);

  if (safeDivider === 0 || breakPages.length === 0) {
    return Math.max(1, Math.min(safeTotal, Math.floor(y / safeSlot) + 1));
  }

  let lo = 1;
  let hi = safeTotal;
  let ans = 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const top = getVerticalPageTopOffset(mid, safeSlot, breakPages, safeDivider);
    if (top <= y) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Zoom scroll conservation aware of fixed-height inline topic dividers in the virtual scroll track.
 */
export function computeVerticalZoomScrollTargetWithBreaks(params: {
  scrollTop: number;
  focalX: number;
  focalY: number;
  paddingTop: number;
  paddingLeft: number;
  viewportClientWidth: number;
  oldSlotHeight: number;
  newSlotHeight: number;
  oldTileWidth: number;
  newTileWidth: number;
  tileLeftInViewport: number;
  totalPages: number;
  breakPages: number[];
  topicByStartPage: Map<number, TopicSection>;
  dividerHeight?: number;
}): { scrollLeft: number; scrollTop: number; anchoredPage: number } {
  const {
    scrollTop,
    focalX,
    focalY,
    paddingTop,
    paddingLeft,
    viewportClientWidth,
    oldSlotHeight,
    newSlotHeight,
    oldTileWidth,
    newTileWidth,
    tileLeftInViewport,
    totalPages,
    breakPages,
    topicByStartPage,
    dividerHeight = VERTICAL_TOPIC_DIVIDER_HEIGHT_PX,
  } = params;

  const safeTotal = Math.max(1, Math.floor(totalPages));
  const safeOldSlot = Math.max(1, oldSlotHeight);
  const safeNewSlot = Math.max(1, newSlotHeight);
  const safeDivider = breakPages.length > 0 ? Math.max(0, dividerHeight) : 0;

  const contentFocalY = Math.max(0, scrollTop + focalY - paddingTop);
  const anchoredPage = getVerticalPageAtContentY(
    contentFocalY,
    safeTotal,
    safeOldSlot,
    breakPages,
    safeDivider
  );
  const pageTopOld = getVerticalPageTopOffset(
    anchoredPage,
    safeOldSlot,
    breakPages,
    safeDivider
  );
  const pageTopNew = getVerticalPageTopOffset(
    anchoredPage,
    safeNewSlot,
    breakPages,
    safeDivider
  );
  const ownDivider = safeDivider > 0 && topicByStartPage.has(anchoredPage) ? safeDivider : 0;
  const tileStartOld = pageTopOld + ownDivider;
  const tileStartNew = pageTopNew + ownDivider;

  let nextContentFocalY: number;
  if (contentFocalY < tileStartOld) {
    // Focal point sits directly inside the unscaled inline topic divider
    nextContentFocalY = pageTopNew + (contentFocalY - pageTopOld);
  } else {
    const intraRatio = Math.max(
      0,
      Math.min(0.9999, (contentFocalY - tileStartOld) / safeOldSlot)
    );
    nextContentFocalY = tileStartNew + intraRatio * safeNewSlot;
  }

  const totalTrackHeight =
    safeTotal * safeNewSlot +
    (safeDivider > 0 ? countTopicBreaksAtOrBefore(breakPages, safeTotal) * safeDivider : 0);
  const maxScrollTop = Math.max(0, totalTrackHeight + paddingTop);
  const nextScrollTop = Math.max(
    0,
    Math.min(maxScrollTop, Math.round(paddingTop + nextContentFocalY - focalY))
  );

  // Preserve exact horizontal reading column under focalX
  const safeOldTileW = Math.max(1, oldTileWidth);
  const focalXRatio = Math.max(
    0,
    Math.min(1, (focalX - tileLeftInViewport) / safeOldTileW)
  );
  const innerTrackW = Math.max(1, viewportClientWidth - paddingLeft * 2);
  let nextScrollLeft = 0;
  if (newTileWidth > innerTrackW) {
    const contentFocalX = paddingLeft + focalXRatio * newTileWidth;
    const maxScrollLeft = Math.max(0, paddingLeft * 2 + newTileWidth - viewportClientWidth);
    nextScrollLeft = Math.max(
      0,
      Math.min(maxScrollLeft, Math.round(contentFocalX - focalX))
    );
  }

  return {
    scrollLeft: nextScrollLeft,
    scrollTop: nextScrollTop,
    anchoredPage,
  };
}

export function formatTopicPageSpan(topic: TopicSection): string {
  return topic.endPage > topic.startPage
    ? `pp. ${topic.startPage}–${topic.endPage}`
    : `p. ${topic.startPage}`;
}
