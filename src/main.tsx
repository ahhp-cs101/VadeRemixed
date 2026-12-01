import './polyfills';
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class VadeErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error ?? 'Unexpected startup error'),
    };
  }

  componentDidCatch(error: unknown) {
    console.error('[Vade] Uncaught UI error:', error);
  }

  handleClearCachesAndReload = async () => {
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch {
      // Ignore cache cleanup errors
    }
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-[#F7F8FA] dark:bg-[#0B0E11] eink:bg-white eink-dark:bg-black text-[#14191F] dark:text-[#E8EDF2] eink:text-black eink-dark:text-white">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-[#232B35] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black p-6 space-y-4">
            <h1 className="font-display text-xl font-semibold">Vade hit a startup snag</h1>
            <p className="text-sm text-slate-600 dark:text-slate-300 eink:text-neutral-900 eink-dark:text-neutral-200 leading-relaxed">
              Your offline textbooks, highlights, and flashcards remain safely stored in local storage.
            </p>
            {this.state.message && (
              <pre className="text-xs font-mono-num bg-slate-100 dark:bg-[#0B0E11] eink:bg-white eink-dark:bg-black eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white rounded-xl p-3 overflow-x-auto text-rose-700 dark:text-rose-300 eink:text-black eink-dark:text-white whitespace-pre-wrap break-words">
                {this.state.message}
              </pre>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="flex-1 min-h-[44px] px-4 py-2 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink:hover:bg-neutral-800 eink-dark:bg-white eink-dark:hover:bg-neutral-200 text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-sm font-semibold transition-colors"
              >
                Reload Vade
              </button>
              <button
                type="button"
                onClick={() => void this.handleClearCachesAndReload()}
                className="flex-1 min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white text-sm font-medium transition-colors"
              >
                Reset Web Cache
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const rootEl = document.getElementById('root');
if (rootEl) {
  (window as unknown as { __vadeBooted?: boolean }).__vadeBooted = true;
  createRoot(rootEl).render(
    <VadeErrorBoundary>
      <App />
    </VadeErrorBoundary>
  );
}

// Register PWA Service Worker only in production web builds (never in Vite dev mode or native Capacitor APKs)
if (
  import.meta.env.PROD &&
  typeof window !== 'undefined' &&
  'serviceWorker' in navigator
) {
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  const isNativeCap = Boolean(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
  if (!isNativeCap && (window.location.protocol === 'https:' || window.location.hostname === 'localhost')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    });
  }
}
