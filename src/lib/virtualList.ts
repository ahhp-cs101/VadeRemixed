export interface VirtualWindowInput {
  totalCount: number;
  itemHeight: number;
  containerHeight: number;
  scrollTop: number;
  overscan?: number;
}

export interface VirtualWindow {
  startIndex: number;
  endIndex: number; // exclusive
  offsetTop: number;
  totalHeight: number;
  visibleCount: number;
}

/**
 * Pure O(1) virtual scrolling range calculation for large textbook TOC outlines (500+ items).
 */
export function computeVirtualWindow(input: VirtualWindowInput): VirtualWindow {
  const totalCount = Math.max(0, Math.floor(input.totalCount));
  const itemHeight = Math.max(1, input.itemHeight);
  const containerHeight = Math.max(itemHeight, input.containerHeight);
  const overscan = Math.max(0, Math.floor(input.overscan ?? 4));
  const totalHeight = totalCount * itemHeight;

  if (totalCount === 0) {
    return {
      startIndex: 0,
      endIndex: 0,
      offsetTop: 0,
      totalHeight: 0,
      visibleCount: 0,
    };
  }

  const clampedScroll = Math.max(0, Math.min(totalHeight, input.scrollTop));
  const rawStart = Math.floor(clampedScroll / itemHeight);
  const itemsInView = Math.ceil(containerHeight / itemHeight);

  const startIndex = Math.max(0, rawStart - overscan);
  const endIndex = Math.min(totalCount, rawStart + itemsInView + overscan + 1);

  return {
    startIndex,
    endIndex,
    offsetTop: startIndex * itemHeight,
    totalHeight,
    visibleCount: Math.max(0, endIndex - startIndex),
  };
}
