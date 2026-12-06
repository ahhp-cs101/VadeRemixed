export const FIRST_RUN_SETUP_STORAGE_KEY = 'vade_first_run_setup_v1';
export const FIRST_RUN_SETUP_VERSION = '5.5.0';

export type NotificationPermissionStatus =
  | 'granted'
  | 'denied'
  | 'default'
  | 'unsupported';

export interface FirstRunSetupRecord {
  completedAt: number;
  version: string;
}

export interface FirstRunSetupEvalInput {
  existingBooksCount: number;
  existingCardsCount: number;
  existingAnnotationsCount: number;
  setupCompletedFlag: boolean;
}

function resolveStorage(
  customStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  if (customStorage !== undefined) return customStorage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadFirstRunSetupCompleted(
  customStorage?: Pick<Storage, 'getItem'> | null
): boolean {
  const storage = resolveStorage(
    customStorage as Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null | undefined
  );
  if (!storage) return false;
  try {
    const raw = storage.getItem(FIRST_RUN_SETUP_STORAGE_KEY);
    if (!raw) return false;
    if (raw === '1' || raw === 'true') return true;
    const parsed = JSON.parse(raw) as Partial<FirstRunSetupRecord>;
    return typeof parsed.completedAt === 'number' && parsed.completedAt > 0;
  } catch {
    return false;
  }
}

export function saveFirstRunSetupCompleted(
  completed: boolean,
  customStorage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
  nowMs: number = Date.now()
): void {
  const storage = resolveStorage(
    customStorage as Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null | undefined
  );
  if (!storage) return;
  try {
    if (!completed) {
      storage.removeItem(FIRST_RUN_SETUP_STORAGE_KEY);
      return;
    }
    const payload: FirstRunSetupRecord = {
      completedAt: nowMs,
      version: FIRST_RUN_SETUP_VERSION,
    };
    storage.setItem(FIRST_RUN_SETUP_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-browsing restrictions
  }
}

/**
 * Determines whether Vade should show the first-run onboarding/setup screen.
 * Existing users upgrading from earlier versions (with books, cards, or annotations)
 * automatically bypass first-run setup so their active workflow is uninterrupted.
 */
export function shouldShowFirstRunSetup(input: FirstRunSetupEvalInput): boolean {
  if (input.setupCompletedFlag) return false;
  const hasExistingWorkspaceData =
    input.existingBooksCount > 0 ||
    input.existingCardsCount > 0 ||
    input.existingAnnotationsCount > 0;
  return !hasExistingWorkspaceData;
}

export function getNotificationPermissionStatus(): NotificationPermissionStatus {
  try {
    if (
      typeof window !== 'undefined' &&
      'Notification' in window &&
      typeof window.Notification?.permission === 'string'
    ) {
      const perm = window.Notification.permission;
      if (perm === 'granted' || perm === 'denied' || perm === 'default') {
        return perm;
      }
    }
  } catch {
    // Unsupported runtime / sandboxed iframe
  }
  return 'unsupported';
}

export async function requestStudyNotificationPermission(): Promise<NotificationPermissionStatus> {
  try {
    if (
      typeof window === 'undefined' ||
      !('Notification' in window) ||
      typeof window.Notification?.requestPermission !== 'function'
    ) {
      return 'unsupported';
    }
    const result = await window.Notification.requestPermission();
    if (result === 'granted' || result === 'denied' || result === 'default') {
      return result;
    }
  } catch {
    // Permission request rejected or blocked by environment
  }
  return getNotificationPermissionStatus();
}

export function supportsBrowserDirectoryPicker(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof (window as Window & { showDirectoryPicker?: unknown }).showDirectoryPicker ===
        'function'
    );
  } catch {
    return false;
  }
}
