import React from 'react';
import { AlertTriangle, ArrowLeft, RotateCcw } from 'lucide-react';

interface ScopedErrorBoundaryProps {
  children: React.ReactNode;
  scopeLabel: string;
  resetKey?: string | number;
  fallbackTitle?: string;
  fallbackDescription?: string;
  fullScreen?: boolean;
  exitLabel?: string;
  onExit?: () => void;
  onRetry?: () => void;
}

interface ScopedErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ScopedErrorBoundary extends React.Component<
  ScopedErrorBoundaryProps,
  ScopedErrorBoundaryState
> {
  state: ScopedErrorBoundaryState = { hasError: false, errorMessage: '' };

  static getDerivedStateFromError(error: unknown): ScopedErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : String(error ?? 'Unexpected error'),
    };
  }

  componentDidCatch(error: unknown) {
    console.error(`[Vade:${this.props.scopeLabel}] Scoped boundary caught error:`, error);
  }

  componentDidUpdate(prevProps: ScopedErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '' });
    this.props.onRetry?.();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const {
      scopeLabel,
      fallbackTitle,
      fallbackDescription,
      fullScreen = false,
      exitLabel = 'Back to Library',
      onExit,
    } = this.props;

    const card = (
      <div
        role="alert"
        className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-[#26303B] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black p-6 space-y-4 shadow-sm"
      >
        <div className="flex items-start gap-3">
          <AlertTriangle
            className="w-5 h-5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400 eink:text-black eink-dark:text-white"
            aria-hidden="true"
          />
          <div className="min-w-0">
            <h2 className="font-display text-lg font-medium text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white">
              {fallbackTitle ?? `${scopeLabel} paused unexpectedly`}
            </h2>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 eink:text-neutral-800 eink-dark:text-neutral-200 leading-relaxed">
              {fallbackDescription ??
                'Your textbooks, highlights, reading progress, and flashcards remain safely saved offline.'}
            </p>
          </div>
        </div>

        {this.state.errorMessage && (
          <pre className="rounded-xl border border-slate-200/80 dark:border-[#232B35] eink:border eink:border-black eink-dark:border eink-dark:border-white bg-slate-50 dark:bg-[#0E1217] eink:bg-white eink-dark:bg-black p-3 text-[11px] font-mono-num text-rose-700 dark:text-rose-300 eink:text-black eink-dark:text-white whitespace-pre-wrap break-words max-h-28 overflow-y-auto">
            {this.state.errorMessage}
          </pre>
        )}

        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={this.handleRetry}
            className="flex-1 min-h-[44px] px-4 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Try Again</span>
          </button>

          {onExit && (
            <button
              type="button"
              onClick={onExit}
              className="flex-1 min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#10151B] eink:bg-white eink-dark:bg-black text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{exitLabel}</span>
            </button>
          )}
        </div>
      </div>
    );

    if (fullScreen) {
      return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-5 bg-[#F7F8FA] dark:bg-[#0B0E11] eink:bg-white eink-dark:bg-black">
          {card}
        </div>
      );
    }

    return (
      <div className="mx-auto max-w-4xl px-4 py-12 flex items-center justify-center">
        {card}
      </div>
    );
  }
}
