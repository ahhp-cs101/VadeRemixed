import type { AutoBackupFrequency, AutoBackupSettings } from '../types/vade';

export const AUTO_BACKUP_SETTINGS_KEY = 'vade_auto_backup_settings_v1';

const DAY_MS = 86_400_000;

export function getDefaultAutoBackupSettings(): AutoBackupSettings {
  return {
    enabled: false,
    frequency: 'weekly',
  };
}

export function loadAutoBackupSettings(): AutoBackupSettings {
  try {
    const raw =
      typeof localStorage !== 'undefined'
        ? localStorage.getItem(AUTO_BACKUP_SETTINGS_KEY)
        : null;
    if (!raw) return getDefaultAutoBackupSettings();
    const parsed = JSON.parse(raw) as Partial<AutoBackupSettings>;
    const freq: AutoBackupFrequency =
      parsed.frequency === 'session' || parsed.frequency === 'daily' || parsed.frequency === 'weekly'
        ? parsed.frequency
        : 'weekly';
    return {
      enabled: Boolean(parsed.enabled),
      frequency: freq,
      folderUri: typeof parsed.folderUri === 'string' && parsed.folderUri ? parsed.folderUri : undefined,
      folderName: typeof parsed.folderName === 'string' && parsed.folderName ? parsed.folderName : undefined,
      lastAutoBackupAt:
        typeof parsed.lastAutoBackupAt === 'number' && Number.isFinite(parsed.lastAutoBackupAt)
          ? parsed.lastAutoBackupAt
          : undefined,
      lastAutoBackupError:
        typeof parsed.lastAutoBackupError === 'string' && parsed.lastAutoBackupError.trim()
          ? parsed.lastAutoBackupError.trim()
          : undefined,
      lastAutoBackupErrorAt:
        typeof parsed.lastAutoBackupErrorAt === 'number' &&
        Number.isFinite(parsed.lastAutoBackupErrorAt)
          ? parsed.lastAutoBackupErrorAt
          : undefined,
    };
  } catch {
    return getDefaultAutoBackupSettings();
  }
}

export function saveAutoBackupSettings(settings: AutoBackupSettings): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(AUTO_BACKUP_SETTINGS_KEY, JSON.stringify(settings));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function isAutoBackupDue(
  settings: AutoBackupSettings,
  nowMs: number = Date.now(),
  trigger: 'startup' | 'session_complete' = 'startup'
): boolean {
  if (!settings.enabled) return false;
  const last = settings.lastAutoBackupAt ?? 0;
  const elapsed = nowMs - last;

  if (settings.frequency === 'session') {
    if (trigger === 'session_complete') return true;
    return last === 0 || elapsed >= DAY_MS;
  }
  if (settings.frequency === 'daily') {
    return last === 0 || elapsed >= DAY_MS;
  }
  // weekly
  return last === 0 || elapsed >= 7 * DAY_MS;
}

export function buildAutoBackupFileName(nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `vade-autobackup-${y}-${m}-${day}-${hh}${mm}.json`;
}
