import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, Info, RefreshCw, X, XCircle } from 'lucide-react';
import type { JobAlertItem } from '../types/vade';
import { useBackHandler } from '../lib/backNavigation';
import { useDialogFocus } from '../lib/focusManagement';
import { useScrollLock } from '../lib/scrollLock';
import { copyTextWithFallback } from '../lib/clipboard';

interface JobAlertModalProps {
  alert: JobAlertItem | null;
  onDismiss: () => void;
  onRetry?: () => void;
}

/**
 * Accessible pop-up dialog shown whenever a background task or job
 * (indexing, batch relink, backup/restore, deep scan, PDF save) halts,
 * encounters partial failures, or cannot finish.
 */
export const JobAlertModal: React.FC<JobAlertModalProps> = ({
  alert,
  onDismiss,
  onRetry,
}) => {
  const [copied, setCopied] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  useScrollLock(Boolean(alert));
  useDialogFocus(Boolean(alert), { containerRef: dialogRef });

  useBackHandler(
    () => {
      if (alert) {
        onDismiss();
        return true;
      }
      return false;
    },
    Boolean(alert),
    { dismissOnEscape: true }
  );

  if (!alert) return null;

  const effectiveRetry = onRetry ?? alert.onRetry;

  const isError = alert.severity === 'error';
  const isWarning = alert.severity === 'warning';

  const handleCopyDetails = async () => {
    const payload = [
      `${alert.title}`,
      `${alert.summary}`,
      ...(alert.details ?? []),
    ].join('\n');
    const copiedOk = await copyTextWithFallback(payload);
    if (copiedOk) {
      setCopied(true);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="vade-job-alert-title"
      aria-describedby="vade-job-alert-summary"
      data-testid="job-alert-modal"
      data-severity={alert.severity}
      className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/55 backdrop-blur-[2px] eink:bg-black/35 eink-dark:bg-black/80 overscroll-none vade-backdrop-in"
      onClick={onDismiss}
    >
      <div
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md max-h-[85dvh] flex flex-col overflow-hidden rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#2A333E] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white shadow-2xl vade-modal-in"
      >
        <div className="flex items-start justify-between gap-3 px-5 pt-5 pb-3 border-b border-slate-100 dark:border-[#232B35] eink:border-black/25 eink-dark:border-white/30">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className={`shrink-0 mt-0.5 flex h-9 w-9 items-center justify-center rounded-xl border ${
                isError
                  ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-900/60 eink:bg-white eink:text-black eink:border-black eink-dark:bg-black eink-dark:text-white eink-dark:border-white'
                  : isWarning
                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-900/60 eink:bg-white eink:text-black eink:border-black eink-dark:bg-black eink-dark:text-white eink-dark:border-white'
                  : 'bg-[#1E4D45]/10 dark:bg-[#4DA897]/15 text-[#1E4D45] dark:text-[#66BFAF] border-[#1E4D45]/20 dark:border-[#4DA897]/30 eink:bg-white eink:text-black eink:border-black eink-dark:bg-black eink-dark:text-white eink-dark:border-white'
              }`}
            >
              {isError ? (
                <XCircle className="w-5 h-5" />
              ) : isWarning ? (
                <AlertTriangle className="w-5 h-5" />
              ) : (
                <Info className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-[#98A6B5] eink:text-black/75 eink-dark:text-white/80">
                {isError ? 'Task Halted' : isWarning ? 'Task Completed With Warnings' : 'Task Update'}
              </div>
              <h2
                id="vade-job-alert-title"
                className="text-base font-semibold text-slate-900 dark:text-[#E8EDF2] eink:text-black eink-dark:text-white leading-snug break-words"
              >
                {alert.title}
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={onDismiss}
            aria-label="Close alert"
            className="shrink-0 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:text-[#98A6B5] dark:hover:bg-[#1E252D] eink:text-black eink:hover:bg-black/10 eink-dark:text-white eink-dark:hover:bg-white/15"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div
          data-vade-scroll-container="true"
          className="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-3 min-w-0"
        >
          <p
            id="vade-job-alert-summary"
            className="text-sm leading-relaxed text-slate-700 dark:text-[#C5D0DC] eink:text-black eink-dark:text-white break-words"
          >
            {alert.summary}
          </p>

          {alert.details && alert.details.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-[#232B35] eink:border-black eink-dark:border-white bg-slate-50 dark:bg-[#0E1318] eink:bg-white eink-dark:bg-black p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-[#8E9CAC] eink:text-black eink-dark:text-white">
                  Diagnostics ({alert.details.length})
                </span>
                <button
                  type="button"
                  onClick={handleCopyDetails}
                  className="inline-flex items-center gap-1 min-h-[36px] rounded-xl px-3 py-1.5 text-[11px] font-medium text-slate-600 dark:text-[#98A6B5] hover:bg-slate-200/70 dark:hover:bg-[#1E252D] eink:text-black eink:border eink:border-black eink-dark:text-white eink-dark:border eink-dark:border-white"
                >
                  {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <ul
                data-vade-scroll-container="true"
                className="space-y-1.5 text-xs font-mono text-slate-700 dark:text-[#B9C5D3] eink:text-black eink-dark:text-white max-h-48 overflow-y-auto overscroll-contain pr-1"
              >
                {alert.details.map((line, idx) => (
                  <li key={idx} className="leading-relaxed break-words">
                    • {line}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-100 dark:border-[#232B35] eink:border-black/25 eink-dark:border-white/30 bg-slate-50/70 dark:bg-[#0E1318] eink:bg-white eink-dark:bg-black">
          {effectiveRetry && alert.retryLabel && (
            <button
              type="button"
              data-testid="job-alert-retry-btn"
              onClick={() => {
                onDismiss();
                effectiveRetry();
              }}
              className="inline-flex items-center gap-1.5 min-h-[44px] rounded-xl px-3.5 py-2 text-xs font-semibold border border-slate-300 dark:border-[#2F3946] bg-white dark:bg-[#182028] text-slate-800 dark:text-[#E8EDF2] hover:bg-slate-100 dark:hover:bg-[#232D38] eink:bg-white eink:text-black eink:border-black eink-dark:bg-black eink-dark:text-white eink-dark:border-white"
            >
              <RefreshCw className="w-3.5 h-3.5 shrink-0" />
              <span>{alert.retryLabel}</span>
            </button>
          )}
          <button
            type="button"
            data-testid="job-alert-dismiss-btn"
            onClick={onDismiss}
            className="inline-flex items-center justify-center min-h-[44px] rounded-xl px-4 py-2 text-xs font-semibold bg-[#1E4D45] text-white hover:bg-[#173D36] dark:bg-[#4DA897] dark:text-[#0B0E11] dark:hover:bg-[#66BFAF] eink:bg-black eink:text-white eink-dark:bg-white eink-dark:text-black"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
};
