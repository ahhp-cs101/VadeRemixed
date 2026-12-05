import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

export function findFirstFocusable(container: HTMLElement | null): HTMLElement | null {
  if (!container) return null;
  const nodes = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
  for (const el of nodes) {
    if (el.getAttribute('aria-hidden') === 'true') continue;
    return el;
  }
  return null;
}

/**
 * Moves focus into a dialog when opened and restores focus to the trigger element
 * when closed or unmounted (supporting conditionally mounted lazy modals).
 */
export function useDialogFocus(
  open: boolean,
  options?: {
    initialFocusRef?: RefObject<HTMLElement | null>;
    containerRef?: RefObject<HTMLElement | null>;
  }
): void {
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const initialFocusRef = options?.initialFocusRef;
  const containerRef = options?.containerRef;

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;

    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) {
      previousFocusRef.current = active;
    }

    const focusTimer = window.setTimeout(() => {
      const explicitTarget = initialFocusRef?.current;
      const target = explicitTarget ?? findFirstFocusable(containerRef?.current ?? null);
      if (target && target.isConnected) {
        try {
          target.focus({ preventScroll: true });
        } catch {
          target.focus();
        }
      }
    }, 30);

    return () => {
      window.clearTimeout(focusTimer);
      const returnTarget = previousFocusRef.current;
      previousFocusRef.current = null;
      if (returnTarget && returnTarget !== document.body && returnTarget.isConnected) {
        window.setTimeout(() => {
          if (returnTarget.isConnected) {
            try {
              returnTarget.focus({ preventScroll: true });
            } catch {
              returnTarget.focus();
            }
          }
        }, 0);
      }
    };
  }, [open, initialFocusRef, containerRef]);
}
