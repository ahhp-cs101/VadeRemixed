import { useEffect } from 'react';

const MODAL_CONTAINER_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [data-vade-scroll-container="true"]';

let lockCount = 0;
let lastTouchY: number | null = null;
let listenersAttached = false;

function isFormOrInteractiveTouchTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (
    target.closest(
      'input[type="range"], [role="slider"], canvas, [data-allow-touch="true"]'
    )
  ) {
    return true;
  }
  return false;
}

function findVerticalScrollableParent(
  target: Element,
  boundary: Element | null
): HTMLElement | null {
  let node: HTMLElement | null =
    target instanceof HTMLElement ? target : target.parentElement;
  while (node && node !== document.body && node !== document.documentElement) {
    if (boundary && !boundary.contains(node)) break;
    const style = window.getComputedStyle(node);
    const overflowY = style.overflowY;
    if (
      (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
      node.scrollHeight > node.clientHeight + 1
    ) {
      return node;
    }
    if (node === boundary) break;
    node = node.parentElement;
  }
  return null;
}

function findHorizontalScrollableParent(
  target: Element,
  boundary: Element | null
): HTMLElement | null {
  let node: HTMLElement | null =
    target instanceof HTMLElement ? target : target.parentElement;
  while (node && node !== document.body && node !== document.documentElement) {
    if (boundary && !boundary.contains(node)) break;
    const style = window.getComputedStyle(node);
    const overflowX = style.overflowX;
    if (
      (overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'overlay') &&
      node.scrollWidth > node.clientWidth + 1
    ) {
      return node;
    }
    if (node === boundary) break;
    node = node.parentElement;
  }
  return null;
}

function getActiveModalBoundary(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null;
  return target.closest(MODAL_CONTAINER_SELECTOR);
}

function handleTouchStart(e: TouchEvent): void {
  if (lockCount <= 0) return;
  if (e.touches.length === 1) {
    lastTouchY = e.touches[0].clientY;
  } else {
    lastTouchY = null;
  }
}

function handleTouchMove(e: TouchEvent): void {
  if (lockCount <= 0 || !e.cancelable) return;
  if (e.touches.length !== 1) return;

  const target = e.target;
  if (isFormOrInteractiveTouchTarget(target)) return;

  const modal = getActiveModalBoundary(target);
  if (!modal) {
    // Touching backdrop or anything outside the top dialog/window -> block scroll bleed completely
    e.preventDefault();
    return;
  }

  const targetEl = target instanceof Element ? target : null;
  if (!targetEl) {
    e.preventDefault();
    return;
  }

  const scrollParent = findVerticalScrollableParent(targetEl, modal);
  if (!scrollParent) {
    const horizParent = findHorizontalScrollableParent(targetEl, modal);
    if (!horizParent) {
      e.preventDefault();
    }
    return;
  }

  const currentY = e.touches[0].clientY;
  const prevY = lastTouchY ?? currentY;
  const deltaY = currentY - prevY;
  lastTouchY = currentY;

  const atTop = scrollParent.scrollTop <= 0;
  const atBottom =
    scrollParent.scrollTop + scrollParent.clientHeight >= scrollParent.scrollHeight - 1;

  if ((atTop && deltaY > 0) || (atBottom && deltaY < 0)) {
    e.preventDefault();
  }
}

function handleWheel(e: WheelEvent): void {
  if (lockCount <= 0 || !e.cancelable) return;
  const target = e.target;
  const modal = getActiveModalBoundary(target);
  if (!modal) {
    e.preventDefault();
    return;
  }

  const targetEl = target instanceof Element ? target : null;
  if (!targetEl) {
    e.preventDefault();
    return;
  }

  const scrollParent = findVerticalScrollableParent(targetEl, modal);
  if (!scrollParent) {
    const horizParent = findHorizontalScrollableParent(targetEl, modal);
    if (!horizParent) {
      e.preventDefault();
    }
    return;
  }

  const atTop = scrollParent.scrollTop <= 0;
  const atBottom =
    scrollParent.scrollTop + scrollParent.clientHeight >= scrollParent.scrollHeight - 1;

  if ((atTop && e.deltaY < 0) || (atBottom && e.deltaY > 0)) {
    e.preventDefault();
  }
}

function attachGlobalListeners(): void {
  if (listenersAttached || typeof document === 'undefined') return;
  listenersAttached = true;
  document.addEventListener('touchstart', handleTouchStart, { passive: true, capture: true });
  document.addEventListener('touchmove', handleTouchMove, { passive: false, capture: true });
  document.addEventListener('wheel', handleWheel, { passive: false, capture: true });
}

function detachGlobalListeners(): void {
  if (!listenersAttached || typeof document === 'undefined') return;
  listenersAttached = false;
  lastTouchY = null;
  document.removeEventListener('touchstart', handleTouchStart, { capture: true });
  document.removeEventListener('touchmove', handleTouchMove, { capture: true });
  document.removeEventListener('wheel', handleWheel, { capture: true });
}

export function acquireScrollLock(): () => void {
  if (typeof document === 'undefined') {
    return () => {};
  }
  lockCount += 1;
  if (lockCount === 1) {
    document.documentElement.classList.add('vade-scroll-locked');
    document.body?.classList.add('vade-scroll-locked');
    attachGlobalListeners();
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    lockCount = Math.max(0, lockCount - 1);
    if (lockCount === 0) {
      document.documentElement.classList.remove('vade-scroll-locked');
      document.body?.classList.remove('vade-scroll-locked');
      detachGlobalListeners();
    }
  };
}

export function getActiveScrollLockCount(): number {
  return lockCount;
}

/**
 * Locks background viewport & underlying container scroll whenever `active` is true,
 * while preserving normal scrolling inside `[role="dialog"]` / `[role="alertdialog"]`.
 */
export function useScrollLock(active: boolean): void {
  useEffect(() => {
    if (!active) return undefined;
    const release = acquireScrollLock();
    return () => release();
  }, [active]);
}
