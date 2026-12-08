import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export type NativeSpeechMediaAction = 'play' | 'pause' | 'next' | 'prev' | 'stop';

export interface NativeTtsEngineInfo {
  packageName: string;
  label: string;
  isDefault: boolean;
}

export interface NativeTtsVoiceInfo {
  id: string;
  name: string;
  lang: string;
  isOffline: boolean;
  isDefault: boolean;
}

export interface NativeTtsCapabilities {
  available: boolean;
  enginePackage?: string;
  defaultEnginePackage?: string;
  missingDataReason?: string;
  engines: NativeTtsEngineInfo[];
  voices: NativeTtsVoiceInfo[];
}

export interface NativeTtsSpeakOptions {
  utteranceId: string;
  text: string;
  rate: number;
  pitch?: number;
  voiceId?: string | null;
  enginePackage?: string | null;
  title?: string;
  subtitle?: string;
}

export interface NativeTtsSpeakResult {
  started: boolean;
  missingDataReason?: string;
}

export interface NativeTtsMediaMetaOptions {
  title: string;
  subtitle: string;
  isPlaying: boolean;
}

interface NativeTtsPluginInterface {
  isAvailable(): Promise<NativeTtsCapabilities>;
  getCapabilities(): Promise<NativeTtsCapabilities>;
  setEngine(options: { enginePackage: string | null }): Promise<NativeTtsCapabilities>;
  openTtsSettings(): Promise<{ opened: boolean }>;
  installTtsData(): Promise<{ opened: boolean }>;
  speak(options: NativeTtsSpeakOptions): Promise<NativeTtsSpeakResult>;
  stop(): Promise<void>;
  startMediaSession(options: NativeTtsMediaMetaOptions): Promise<void>;
  updateMediaSession(options: NativeTtsMediaMetaOptions): Promise<void>;
  stopMediaSession(): Promise<void>;
  addListener(
    eventName: 'ttsProgress',
    listenerFunc: (event: { utteranceId: string; startChar: number; endChar: number }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'ttsDone',
    listenerFunc: (event: { utteranceId: string; completed: boolean; error?: string }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'mediaAction',
    listenerFunc: (event: { action: NativeSpeechMediaAction }) => void
  ): Promise<PluginListenerHandle>;
}

const NativeTtsPlugin = registerPlugin<NativeTtsPluginInterface>('NativeTts');

export function isAndroidNativeTtsSupported(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

function normalizeCapabilities(raw: Partial<NativeTtsCapabilities> | null | undefined): NativeTtsCapabilities {
  return {
    available: Boolean(raw?.available),
    enginePackage: raw?.enginePackage,
    defaultEnginePackage: raw?.defaultEnginePackage,
    missingDataReason: raw?.missingDataReason,
    engines: Array.isArray(raw?.engines) ? raw.engines : [],
    voices: Array.isArray(raw?.voices) ? raw.voices : [],
  };
}

export async function nativeTtsIsAvailable(): Promise<boolean> {
  if (!isAndroidNativeTtsSupported()) return false;
  try {
    const res = await NativeTtsPlugin.isAvailable();
    return Boolean(res?.available);
  } catch {
    return false;
  }
}

export async function nativeTtsGetCapabilities(): Promise<NativeTtsCapabilities | null> {
  if (!isAndroidNativeTtsSupported()) return null;
  try {
    const res = await NativeTtsPlugin.getCapabilities();
    return normalizeCapabilities(res);
  } catch {
    return {
      available: false,
      missingDataReason: 'Could not query Android Text-to-Speech services on this device.',
      engines: [],
      voices: [],
    };
  }
}

export async function nativeTtsSetEngine(
  enginePackage: string | null
): Promise<NativeTtsCapabilities | null> {
  if (!isAndroidNativeTtsSupported()) return null;
  try {
    const res = await NativeTtsPlugin.setEngine({ enginePackage });
    return normalizeCapabilities(res);
  } catch {
    return {
      available: false,
      missingDataReason: 'Failed to switch Android Text-to-Speech engine.',
      engines: [],
      voices: [],
    };
  }
}

export async function nativeTtsOpenSettings(): Promise<boolean> {
  if (!isAndroidNativeTtsSupported()) return false;
  try {
    const res = await NativeTtsPlugin.openTtsSettings();
    return Boolean(res?.opened);
  } catch {
    return false;
  }
}

export async function nativeTtsInstallData(): Promise<boolean> {
  if (!isAndroidNativeTtsSupported()) return false;
  try {
    const res = await NativeTtsPlugin.installTtsData();
    return Boolean(res?.opened);
  } catch {
    return false;
  }
}

export async function nativeTtsSpeak(
  options: NativeTtsSpeakOptions
): Promise<NativeTtsSpeakResult> {
  if (!isAndroidNativeTtsSupported()) return { started: false };
  try {
    const res = await NativeTtsPlugin.speak(options);
    return {
      started: Boolean(res?.started),
      missingDataReason: res?.missingDataReason,
    };
  } catch {
    return {
      started: false,
      missingDataReason: 'Android Text-to-Speech failed to start playback.',
    };
  }
}

export async function nativeTtsStop(): Promise<void> {
  if (!isAndroidNativeTtsSupported()) return;
  try {
    await NativeTtsPlugin.stop();
  } catch {
    // Ignore cleanup errors
  }
}

export async function nativeStartOrUpdateMediaSession(
  options: NativeTtsMediaMetaOptions
): Promise<void> {
  if (!isAndroidNativeTtsSupported()) return;
  try {
    await NativeTtsPlugin.updateMediaSession(options);
  } catch {
    // Ignore when service is tearing down
  }
}

export async function nativeStartMediaSession(
  options: NativeTtsMediaMetaOptions
): Promise<void> {
  if (!isAndroidNativeTtsSupported()) return;
  try {
    await NativeTtsPlugin.startMediaSession(options);
  } catch {
    // Ignore when OEM blocks background start
  }
}

export async function nativeStopMediaSession(): Promise<void> {
  if (!isAndroidNativeTtsSupported()) return;
  try {
    await NativeTtsPlugin.stopMediaSession();
  } catch {
    // Ignore
  }
}

export async function subscribeNativeTtsEvents(handlers: {
  onProgress?: (event: { utteranceId: string; startChar: number; endChar: number }) => void;
  onDone?: (event: { utteranceId: string; completed: boolean; error?: string }) => void;
  onMediaAction?: (event: { action: NativeSpeechMediaAction }) => void;
}): Promise<() => void> {
  if (!isAndroidNativeTtsSupported()) return () => {};
  const listeners: PluginListenerHandle[] = [];
  try {
    if (handlers.onProgress) {
      listeners.push(await NativeTtsPlugin.addListener('ttsProgress', handlers.onProgress));
    }
    if (handlers.onDone) {
      listeners.push(await NativeTtsPlugin.addListener('ttsDone', handlers.onDone));
    }
    if (handlers.onMediaAction) {
      listeners.push(await NativeTtsPlugin.addListener('mediaAction', handlers.onMediaAction));
    }
  } catch {
    // Ignore on unsupported runtime
  }
  return () => {
    for (const h of listeners) {
      try {
        void h.remove();
      } catch {
        // Ignore
      }
    }
  };
}
