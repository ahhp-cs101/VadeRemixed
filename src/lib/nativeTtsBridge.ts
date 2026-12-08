import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export type NativeSpeechMediaAction = 'play' | 'pause' | 'next' | 'prev' | 'stop';

export interface NativeTtsEngineInfo {
  name: string;
  label: string;
  isDefault: boolean;
}

export interface NativeTtsVoiceInfo {
  id: string;
  name: string;
  locale: string;
  languageLabel: string;
  requiresNetwork: boolean;
  quality: number;
}

export interface NativeTtsCapabilities {
  available: boolean;
  needsTtsSetup: boolean;
  errorReason?: string;
  enginePackage?: string;
  defaultEnginePackage?: string;
  activeVoiceId?: string;
  activeLocale?: string;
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
  needsTtsSetup: boolean;
  errorReason?: string;
}

export interface NativeTtsMediaMetaOptions {
  title: string;
  subtitle: string;
  isPlaying: boolean;
}

interface NativeTtsPluginInterface {
  isAvailable(): Promise<{
    available: boolean;
    needsTtsSetup?: boolean;
    errorReason?: string;
    enginePackage?: string;
  }>;
  getCapabilities(): Promise<NativeTtsCapabilities>;
  setEngine(options: { enginePackage: string }): Promise<NativeTtsCapabilities>;
  openTtsSettings(): Promise<{ opened: boolean }>;
  speak(options: {
    utteranceId: string;
    text: string;
    rate: number;
    pitch?: number;
    voiceId?: string;
    enginePackage?: string;
    title?: string;
    subtitle?: string;
  }): Promise<{ started: boolean; needsTtsSetup?: boolean; errorReason?: string }>;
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
    return {
      available: Boolean(res?.available),
      needsTtsSetup: Boolean(res?.needsTtsSetup),
      errorReason: res?.errorReason,
      enginePackage: res?.enginePackage,
      defaultEnginePackage: res?.defaultEnginePackage,
      activeVoiceId: res?.activeVoiceId,
      activeLocale: res?.activeLocale,
      engines: Array.isArray(res?.engines) ? res.engines : [],
      voices: Array.isArray(res?.voices) ? res.voices : [],
    };
  } catch {
    return null;
  }
}

export async function nativeTtsSetEngine(
  enginePackage: string | null
): Promise<NativeTtsCapabilities | null> {
  if (!isAndroidNativeTtsSupported()) return null;
  try {
    const res = await NativeTtsPlugin.setEngine({
      enginePackage: enginePackage ?? '',
    });
    return {
      available: Boolean(res?.available),
      needsTtsSetup: Boolean(res?.needsTtsSetup),
      errorReason: res?.errorReason,
      enginePackage: res?.enginePackage,
      defaultEnginePackage: res?.defaultEnginePackage,
      activeVoiceId: res?.activeVoiceId,
      activeLocale: res?.activeLocale,
      engines: Array.isArray(res?.engines) ? res.engines : [],
      voices: Array.isArray(res?.voices) ? res.voices : [],
    };
  } catch {
    return null;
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

export async function nativeTtsSpeak(
  options: NativeTtsSpeakOptions
): Promise<NativeTtsSpeakResult> {
  if (!isAndroidNativeTtsSupported()) {
    return { started: false, needsTtsSetup: false, errorReason: 'not_android' };
  }
  try {
    const payload: {
      utteranceId: string;
      text: string;
      rate: number;
      pitch?: number;
      voiceId?: string;
      enginePackage?: string;
      title?: string;
      subtitle?: string;
    } = {
      utteranceId: options.utteranceId,
      text: options.text,
      rate: options.rate,
      pitch: options.pitch,
      title: options.title,
      subtitle: options.subtitle,
    };
    if (options.voiceId) {
      payload.voiceId = options.voiceId;
    }
    if (options.enginePackage !== undefined) {
      payload.enginePackage = options.enginePackage ?? '';
    }
    const res = await NativeTtsPlugin.speak(payload);
    return {
      started: Boolean(res?.started),
      needsTtsSetup: Boolean(res?.needsTtsSetup),
      errorReason: res?.errorReason,
    };
  } catch {
    return { started: false, needsTtsSetup: true, errorReason: 'bridge_error' };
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
