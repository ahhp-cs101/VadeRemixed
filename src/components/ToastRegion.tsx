import React from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import type { ToastItem, ToastTone } from '../lib/toastQueue';

interface ToastRegionProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
  hasBottomNav?: boolean;
  hasAutoIndexBar?: boolean;
}

function getToneClasses(tone: ToastTone): string {
  switch (tone) {
    case 'success':
      return 'border-[#1E4D45]/35 dark:border-[#4DA897]/45 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white/95 dark:bg-[#14191F]/95 eink:bg-white eink-dark:bg-black text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white';
    case 'warning':
      return 'border-amber-400/70 dark:border-amber-600/60 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white/95 dark:bg-[#14191F]/95 eink:bg-white eink-dark:bg-black text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white';
    case 'error':
      return 'border-rose-400/75 dark:border-rose-700/80 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white/95 dark:bg-[#14191F]/95 eink:bg-white eink-dark:bg-black text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white';
    default:
      return 'border-slate-200/90 dark:border-[#28323D] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white/95 dark:bg-[#14191F]/95 eink:bg-white eink-dark:bg-black text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white';
  }
}

function renderToneIcon(tone: ToastTone) {
  switch (tone) {
    case 'success':
      return (
        <CheckCircle2
          className="w-4 h-4 shrink-0 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
          aria-hidden="true"
        />
      );
    case 'warning':
      return (
        <AlertTriangle
          className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400 eink:text-black eink-dark:text-white"
          aria-hidden="true"
        />
      );
    case 'error':
      return (
        <AlertCircle
          className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400 eink:text-black eink-dark:text-white"
          aria-hidden="true"
        />
      );
    default:
      return (
        <Info
          className="w-4 h-4 shrink-0 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
          aria-hidden="true"
        />
      );
  }
}

export const ToastRegion: React.FC<ToastRegionProps> = ({
  toasts,
  onDismiss,
  hasBottomNav = true,
  hasAutoIndexBar = false,
}) => {
  if (toasts.length === 0) return null;

  const positionClass = hasAutoIndexBar
    ? hasBottomNav
      ? 'bottom-[calc(132px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] md:bottom-[78px]'
      : 'bottom-[calc(72px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] md:bottom-[78px]'
    : hasBottomNav
    ? 'bottom-[calc(68px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))] md:bottom-6'
    : 'bottom-[max(1.25rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px))]';

  return (
    <div
      aria-label="Notifications"
      className={`pointer-events-none fixed inset-x-0 z-50 flex flex-col items-center gap-2 px-3 sm:px-6 ${positionClass}`}
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role={toast.tone === 'error' ? 'alert' : 'status'}
          aria-live={toast.tone === 'error' ? 'assertive' : 'polite'}
          className={`pointer-events-auto w-full max-w-md rounded-2xl border backdrop-blur-md shadow-lg px-3.5 py-2 flex items-center gap-2.5 vade-popover-in ${getToneClasses(
            toast.tone
          )}`}
        >
          {renderToneIcon(toast.tone)}
          <span className="flex-1 min-w-0 text-xs font-medium leading-snug break-words">
            {toast.message}
          </span>
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              onClick={() => {
                toast.onAction?.();
                onDismiss(toast.id);
              }}
              className="min-h-[44px] sm:min-h-[36px] px-2.5 rounded-xl text-xs font-semibold text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white hover:bg-[#1E4D45]/10 dark:hover:bg-[#4DA897]/15 shrink-0 whitespace-nowrap"
            >
              {toast.actionLabel}
            </button>
          )}
          <button
            type="button"
            onClick={() => onDismiss(toast.id)}
            aria-label="Dismiss notification"
            className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-100 eink:text-black eink-dark:text-white shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
};
