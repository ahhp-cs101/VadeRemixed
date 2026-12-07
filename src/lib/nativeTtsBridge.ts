import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export type NativeSpeechMediaAction = 'play' | 'pause' | 'next' | 'prev' | 'stop';

export interface NativeTtsSpeakOptions {
  utteranceId: string;
  text: string;
  rate: number;
  title?: string;
  subtitle?: string;
}

export interface NativeTtsMediaMetaOptions {
  title: string;
  subtitle: string;
  isPlaying: boolean;
}

interface NativeTtsPluginInterface {
  isAvailable(): Promise<{ available: boolean; enginePackage?: string }>;
  speak(options: NativeTtsSpeakOptions): Promise<{ started: boolean }>;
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

export async function nativeTtsSpeak(
  options: NativeTtsSpeakOptions
): Promise<boolean> {
  if (!isAndroidNativeTtsSupported()) return false;
  try {
    const res = await NativeTtsPlugin.speak(options);
    return Boolean(res?.started);
  } catch {
    return false;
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
