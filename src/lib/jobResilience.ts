import type { JobAlertItem } from '../types/vade';

export class JobTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(message: string, timeoutMs: number) {
    super(message);
    this.name = 'JobTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Races an async operation against a deterministic timeout and always clears
 * the timer handle on settle so stalled Android SAF / PDF.js worker calls can
 * never hang background jobs indefinitely.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  // Prevent late rejections on the losing promise after timeout from triggering unhandledrejection
  promise.catch(() => {});

  let timerId: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timerId = setTimeout(() => {
      reject(new JobTimeoutError(timeoutMessage, timeoutMs));
    }, Math.max(100, timeoutMs));
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
  }
}

export interface BookIndexingFailure {
  bookId: string;
  bookTitle: string;
  reason: string;
  skippedPages: number[];
  /** Optional deduplicated diagnostic causes captured from failed pages */
  pageErrorSamples?: string[];
}

/**
 * Summarizes a multi-book or single-book offline indexing run into a structured
 * JobAlertItem whenever any book/page timed out, was missing its PDF, or failed.
 * Returns null if the entire job succeeded cleanly without issues.
 */
export function buildIndexingJobAlert(params: {
  totalBooksAttempted: number;
  totalPagesIndexed: number;
  failures: BookIndexingFailure[];
  abortedByUser?: boolean;
  onRetry?: () => void;
}): JobAlertItem | null {
  const { totalBooksAttempted, totalPagesIndexed, failures, abortedByUser, onRetry } = params;
  if (failures.length === 0) return null;

  const details: string[] = [];
  for (const f of failures) {
    const causeSuffix =
      f.pageErrorSamples && f.pageErrorSamples.length > 0
        ? ` — ${f.pageErrorSamples.slice(0, 2).join('; ')}`
        : '';
    if (f.skippedPages.length > 0) {
      const sample = f.skippedPages.slice(0, 6).join(', ');
      const suffix = f.skippedPages.length > 6 ? ` (+${f.skippedPages.length - 6} more)` : '';
      details.push(`${f.bookTitle}: ${f.reason} (skipped p. ${sample}${suffix}${causeSuffix})`);
    } else {
      details.push(`${f.bookTitle}: ${f.reason}${causeSuffix}`);
    }
  }

  const allFailed = totalPagesIndexed === 0 && failures.length >= totalBooksAttempted;
  const title = abortedByUser
    ? 'Offline Indexing Stopped with Issues'
    : allFailed
    ? 'Offline Library Indexing Failed'
    : 'Offline Indexing Finished with Warnings';

  const summary = allFailed
    ? 'Vade could not index your textbooks because one or more PDF files could not be opened or timed out.'
    : `Indexed ${totalPagesIndexed.toLocaleString()} pages, but ${failures.length} ${
        failures.length === 1 ? 'textbook' : 'textbooks'
      } had pages that stalled or could not be read and were safely skipped.`;

  return {
    id: `idx-alert-${Date.now()}`,
    title,
    severity: allFailed ? 'error' : 'warning',
    summary,
    details,
    retryLabel: 'Retry Indexing',
    onRetry,
  };
}
