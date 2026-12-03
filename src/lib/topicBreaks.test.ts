import test from 'node:test';
import assert from 'node:assert/strict';
import type { TopicSection } from '../types/vade';
import {
  buildTopicBreakIndex,
  computeVerticalZoomScrollTargetWithBreaks,
  countTopicBreaksAtOrBefore,
  countTopicBreaksBefore,
  formatTopicPageSpan,
  getVerticalPageAtContentY,
  getVerticalPageTopOffset,
  VERTICAL_TOPIC_DIVIDER_HEIGHT_PX,
} from './topicBreaks';

function makeTopic(overrides: Partial<TopicSection> & { id: string; startPage: number; endPage: number }): TopicSection {
  return {
    bookId: 'book_1',
    title: overrides.title ?? `Topic ${overrides.id}`,
    pageCount: overrides.endPage - overrides.startPage + 1,
    depth: 1,
    status: 'unread',
    readCount: 0,
    excluded: false,
    ...overrides,
  };
}

test('buildTopicBreakIndex maps true topic-opening pages and skips excluded topics', () => {
  const topics: TopicSection[] = [
    makeTopic({ id: 't1', title: 'Airway Anatomy', startPage: 1, endPage: 4 }),
    makeTopic({ id: 't2', title: 'Excluded Appendix', startPage: 5, endPage: 8, excluded: true }),
    makeTopic({ id: 't3', title: 'RSI Pharmacology', startPage: 9, endPage: 14 }),
    makeTopic({ id: 't4', title: 'Single-Page Table', startPage: 15, endPage: 15 }),
  ];

  const index = buildTopicBreakIndex(topics, 20);
  assert.deepEqual(index.breakPages, [1, 9, 15]);
  assert.equal(index.topicByStartPage.get(1)?.id, 't1');
  assert.equal(index.topicByStartPage.get(5), undefined);
  assert.equal(index.topicByStartPage.get(9)?.id, 't3');
  assert.equal(index.topicByStartPage.get(15)?.id, 't4');
  assert.equal(formatTopicPageSpan(topics[2]), 'pp. 9–14');
  assert.equal(formatTopicPageSpan(topics[3]), 'p. 15');
});

test('getVerticalPageTopOffset and getVerticalPageAtContentY stay exact and drift-free across 12,000 pages', () => {
  const topics: TopicSection[] = [];
  for (let i = 0; i < 600; i++) {
    const startPage = i * 20 + 1;
    topics.push(
      makeTopic({
        id: `ch_${i}`,
        title: `Chapter ${i + 1}`,
        startPage,
        endPage: startPage + 19,
      })
    );
  }
  const totalPages = 12_000;
  const slotHeight = 620;
  const index = buildTopicBreakIndex(topics, totalPages);

  assert.equal(index.breakPages.length, 600);
  assert.equal(countTopicBreaksBefore(index.breakPages, 1), 0);
  assert.equal(countTopicBreaksAtOrBefore(index.breakPages, 1), 1);
  assert.equal(countTopicBreaksBefore(index.breakPages, 21), 1);
  assert.equal(countTopicBreaksAtOrBefore(index.breakPages, 21), 2);

  // Page 1 starts at Y=0 even with an opening divider at p. 1
  assert.equal(getVerticalPageTopOffset(1, slotHeight, index.breakPages), 0);
  // Page 21 starts after 20 base slots + 1 divider (from p. 1)
  assert.equal(
    getVerticalPageTopOffset(21, slotHeight, index.breakPages),
    20 * slotHeight + VERTICAL_TOPIC_DIVIDER_HEIGHT_PX
  );

  // Check round-trip across boundary pages, mid-book, and final page 12,000
  const probePages = [1, 2, 20, 21, 22, 401, 5000, 11_981, 12_000];
  for (const p of probePages) {
    const topY = getVerticalPageTopOffset(p, slotHeight, index.breakPages);
    assert.equal(getVerticalPageAtContentY(topY, totalPages, slotHeight, index.breakPages), p);
    assert.equal(getVerticalPageAtContentY(topY + 120, totalPages, slotHeight, index.breakPages), p);
    assert.equal(
      getVerticalPageAtContentY(topY + slotHeight - 1, totalPages, slotHeight, index.breakPages),
      p
    );
  }
});

test('computeVerticalZoomScrollTargetWithBreaks anchors page and coordinates accurately across zoom in and out', () => {
  const topics = [
    makeTopic({ id: 't1', startPage: 1, endPage: 100 }),
    makeTopic({ id: 't2', startPage: 101, endPage: 250 }),
    makeTopic({ id: 't3', startPage: 251, endPage: 500 }),
  ];
  const index = buildTopicBreakIndex(topics, 500);
  const oldSlotHeight = 540;
  const newSlotHeight = 1350; // 2.5x zoom
  const paddingTop = 8;
  const paddingLeft = 12;

  // Place focal spot inside page 251 (which has a 44px inline topic divider above its tile)
  const p251Top = getVerticalPageTopOffset(251, oldSlotHeight, index.breakPages);
  const focalY = 300;
  const scrollTopAt251 = paddingTop + p251Top + VERTICAL_TOPIC_DIVIDER_HEIGHT_PX + 180 - focalY;

  const zoomedIn = computeVerticalZoomScrollTargetWithBreaks({
    scrollTop: scrollTopAt251,
    focalX: 260,
    focalY,
    paddingTop,
    paddingLeft,
    viewportClientWidth: 390,
    oldSlotHeight,
    newSlotHeight,
    oldTileWidth: 366,
    newTileWidth: 960,
    tileLeftInViewport: 12,
    totalPages: 500,
    breakPages: index.breakPages,
    topicByStartPage: index.topicByStartPage,
  });

  assert.equal(zoomedIn.anchoredPage, 251);
  const visiblePageAfterZoomIn = getVerticalPageAtContentY(
    zoomedIn.scrollTop + focalY - paddingTop,
    500,
    newSlotHeight,
    index.breakPages
  );
  assert.equal(visiblePageAfterZoomIn, 251);

  const zoomedOut = computeVerticalZoomScrollTargetWithBreaks({
    scrollTop: zoomedIn.scrollTop,
    focalX: 260,
    focalY,
    paddingTop,
    paddingLeft,
    viewportClientWidth: 390,
    oldSlotHeight: newSlotHeight,
    newSlotHeight: oldSlotHeight,
    oldTileWidth: 960,
    newTileWidth: 366,
    tileLeftInViewport: paddingLeft - zoomedIn.scrollLeft,
    totalPages: 500,
    breakPages: index.breakPages,
    topicByStartPage: index.topicByStartPage,
  });

  assert.equal(zoomedOut.anchoredPage, 251);
  assert.equal(zoomedOut.scrollLeft, 0);
  assert.ok(Math.abs(zoomedOut.scrollTop - scrollTopAt251) <= 2);
});
