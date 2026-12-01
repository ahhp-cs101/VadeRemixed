/**
 * Resilient clipboard helper that works reliably across desktop browsers,
 * mobile PWAs, and Android Capacitor WebView (where `navigator.clipboard`
 * can reject when focus/permissions are constrained).
 */
export async function copyTextWithFallback(text: string): Promise<boolean> {
  if (!text) return false;

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea copy below
    }
  }

  if (typeof document === 'undefined' || !document.body) {
    return false;
  }

  const activeEl =
    typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.setAttribute('aria-hidden', 'true');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';

  document.body.appendChild(textarea);
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const copied =
      typeof document.execCommand === 'function' ? Boolean(document.execCommand('copy')) : false;
    return copied;
  } catch {
    return false;
  } finally {
    try {
      document.body.removeChild(textarea);
    } catch {
      // Ignore detach race
    }
    if (activeEl && typeof activeEl.focus === 'function') {
      try {
        activeEl.focus({ preventScroll: true });
      } catch {
        // Ignore focus restoration failure
      }
    }
  }
}
