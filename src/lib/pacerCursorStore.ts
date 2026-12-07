import { useCallback, useSyncExternalStore } from 'react';

export interface PacerCursorSnapshot {
  activePage: number;
  wordIndex: number | null;
  focusNonce: number;
}

export interface PacerCursorStore {
  getSnapshot: () => PacerCursorSnapshot;
  subscribe: (listener: () => void) => () => void;
  setCursor: (activePage: number, wordIndex: number | null, bumpFocus?: boolean) => void;
  setWordIndex: (wordIndex: number | null, bumpFocus?: boolean) => void;
  bumpFocus: () => void;
}

/**
 * Lightweight pub/sub store for the active Word Glow pacer cursor.
 * Keeping high-frequency WPM ticks out of top-level React component state avoids
 * re-rendering the entire reader shell and sibling pages 4-10x per second.
 */
export function createPacerCursorStore(initialPage = 1): PacerCursorStore {
  let snapshot: PacerCursorSnapshot = {
    activePage: initialPage,
    wordIndex: null,
    focusNonce: 0,
  };
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setCursor: (activePage, wordIndex, bumpFocus = false) => {
      const nextFocusNonce = bumpFocus ? snapshot.focusNonce + 1 : snapshot.focusNonce;
      if (
        snapshot.activePage === activePage &&
        snapshot.wordIndex === wordIndex &&
        snapshot.focusNonce === nextFocusNonce
      ) {
        return;
      }
      snapshot = {
        activePage,
        wordIndex,
        focusNonce: nextFocusNonce,
      };
      emit();
    },
    setWordIndex: (wordIndex, bumpFocus = false) => {
      const nextFocusNonce = bumpFocus ? snapshot.focusNonce + 1 : snapshot.focusNonce;
      if (snapshot.wordIndex === wordIndex && snapshot.focusNonce === nextFocusNonce) {
        return;
      }
      snapshot = {
        activePage: snapshot.activePage,
        wordIndex,
        focusNonce: nextFocusNonce,
      };
      emit();
    },
    bumpFocus: () => {
      snapshot = {
        ...snapshot,
        focusNonce: snapshot.focusNonce + 1,
      };
      emit();
    },
  };
}

/**
 * Subscribes a single page overlay to the active Word Glow index on `pageNumber`.
 * Non-active pages always snapshot `null`, so React skips re-rendering them during ticks.
 */
export function usePacerPageWordIndex(
  store: PacerCursorStore | undefined,
  pageNumber: number | undefined,
  enabled: boolean,
  fallbackWordIndex: number | null = null
): number | null {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!store || !enabled || pageNumber === undefined) {
        return () => {};
      }
      return store.subscribe(onStoreChange);
    },
    [store, enabled, pageNumber]
  );

  const getSnapshot = useCallback((): number | null => {
    if (!enabled) return null;
    if (!store || pageNumber === undefined) return fallbackWordIndex;
    const snap = store.getSnapshot();
    return snap.activePage === pageNumber ? snap.wordIndex : null;
  }, [enabled, store, pageNumber, fallbackWordIndex]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
