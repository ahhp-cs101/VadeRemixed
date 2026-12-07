import { useEffect, useRef } from 'react';

export type BackHandler = () => boolean;

interface StackEntry {
  id: number;
  handler: BackHandler;
  dismissOnEscape: boolean;
}

/**
 * Pure LIFO back-navigation stack used to route Android hardware/gesture back events
 * and desktop Escape presses to the topmost active menu, dialog, drawer, or screen.
 */
export class BackNavigationStack {
  private entries: StackEntry[] = [];
  private nextId = 1;

  register(handler: BackHandler, options?: { dismissOnEscape?: boolean }): () => void {
    const id = this.nextId++;
    this.entries.push({
      id,
      handler,
      dismissOnEscape: Boolean(options?.dismissOnEscape),
    });
    return () => {
      this.entries = this.entries.filter((entry) => entry.id !== id);
    };
  }

  /**
   * Invokes registered handlers from most-recently-mounted to oldest until one returns true.
   * Returns true if the back event was consumed, false if the host OS should background the app.
   */
  handleBack(): boolean {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      try {
        if (entry.handler()) {
          return true;
        }
      } catch {
        // Continue down the stack if a handler throws unexpectedly
      }
    }
    return false;
  }

  /**
   * Invokes only Escape-enabled handlers in LIFO order, stopping at the topmost consumer.
   */
  handleEscape(): boolean {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (!entry.dismissOnEscape) continue;
      try {
        if (entry.handler()) {
          return true;
        }
      } catch {
        // Continue down the stack if a handler throws unexpectedly
      }
    }
    return false;
  }

  size(): number {
    return this.entries.length;
  }

  clear(): void {
    this.entries = [];
  }
}

export const appBackStack = new BackNavigationStack();

declare global {
  interface Window {
    __vadeHandleBack?: () => boolean;
  }
}

if (typeof window !== 'undefined') {
  window.__vadeHandleBack = () => appBackStack.handleBack();
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (appBackStack.handleEscape()) {
      e.preventDefault();
    }
  });
}

/**
 * Registers a back-gesture handler while `enabled` is true.
 * Optionally also handles Escape in LIFO stack order when `dismissOnEscape` is true.
 */
export function useBackHandler(
  handler: BackHandler,
  enabled: boolean = true,
  options?: { dismissOnEscape?: boolean }
): void {
  const handlerRef = useRef<BackHandler>(handler);
  handlerRef.current = handler;
  const dismissOnEscape = Boolean(options?.dismissOnEscape);

  useEffect(() => {
    if (!enabled) return;
    return appBackStack.register(() => handlerRef.current(), { dismissOnEscape });
  }, [enabled, dismissOnEscape]);
}
