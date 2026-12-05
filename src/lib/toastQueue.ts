export type ToastTone = 'info' | 'success' | 'warning' | 'error';

export interface ToastItem {
  id: string;
  tone: ToastTone;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  durationMs: number;
  createdAt: number;
}

export interface EnqueueToastOptions {
  tone?: ToastTone;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
  id?: string;
}

export const MAX_VISIBLE_TOASTS = 3;

export function getDefaultToastDurationMs(tone: ToastTone): number {
  switch (tone) {
    case 'error':
      return 6000;
    case 'warning':
      return 5000;
    case 'success':
      return 3400;
    default:
      return 3600;
  }
}

export function enqueueToastItem(
  current: ToastItem[],
  options: EnqueueToastOptions,
  nowMs: number = Date.now()
): ToastItem[] {
  const trimmed = options.message.trim();
  if (!trimmed) return current;

  const tone: ToastTone = options.tone ?? 'info';
  const id = options.id ?? `toast_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;
  const nextItem: ToastItem = {
    id,
    tone,
    message: trimmed,
    actionLabel: options.actionLabel,
    onAction: options.onAction,
    durationMs: options.durationMs ?? getDefaultToastDurationMs(tone),
    createdAt: nowMs,
  };

  // Deduplicate identical active messages cleanly (refreshing timestamp & action)
  const deduped = current.filter(
    (item) => !(item.message === trimmed && item.tone === tone)
  );
  const combined = [...deduped, nextItem];
  if (combined.length > MAX_VISIBLE_TOASTS) {
    return combined.slice(combined.length - MAX_VISIBLE_TOASTS);
  }
  return combined;
}

export function dismissToastItem(current: ToastItem[], toastId: string): ToastItem[] {
  return current.filter((item) => item.id !== toastId);
}
