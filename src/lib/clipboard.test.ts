import test from 'node:test';
import assert from 'node:assert/strict';
import { copyTextWithFallback } from './clipboard';

test('copyTextWithFallback returns false for empty text without touching navigator', async () => {
  assert.equal(await copyTextWithFallback(''), false);
});

test('copyTextWithFallback uses navigator.clipboard.writeText when available and resolves true', async () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let written = '';
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      clipboard: {
        writeText: async (txt: string) => {
          written = txt;
        },
      },
    },
  });

  try {
    const ok = await copyTextWithFallback('Sugammadex 16 mg/kg');
    assert.equal(ok, true);
    assert.equal(written, 'Sugammadex 16 mg/kg');
  } finally {
    if (originalNavigator) {
      Object.defineProperty(globalThis, 'navigator', originalNavigator);
    } else {
      delete (globalThis as Record<string, unknown>).navigator;
    }
  }
});

test('copyTextWithFallback falls back to hidden textarea + execCommand(copy) when navigator.clipboard rejects', async () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');

  let execCommandCalledWith = '';
  let appended = false;
  let removed = false;
  let capturedValue = '';

  const fakeTextarea = {
    value: '',
    style: {} as Record<string, string>,
    setAttribute() {},
    focus() {},
    select() {},
    setSelectionRange() {},
  };

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      clipboard: {
        writeText: async () => {
          throw new Error('Clipboard permission denied in WebView');
        },
      },
    },
  });

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      activeElement: null,
      body: {
        appendChild(el: typeof fakeTextarea) {
          appended = true;
          capturedValue = el.value;
        },
        removeChild() {
          removed = true;
        },
      },
      createElement() {
        return fakeTextarea;
      },
      execCommand(cmd: string) {
        execCommandCalledWith = cmd;
        return true;
      },
    },
  });

  try {
    const ok = await copyTextWithFallback('Dantrolene 2.5 mg/kg IV');
    assert.equal(ok, true);
    assert.equal(appended, true);
    assert.equal(removed, true);
    assert.equal(capturedValue, 'Dantrolene 2.5 mg/kg IV');
    assert.equal(execCommandCalledWith, 'copy');
  } finally {
    if (originalNavigator) {
      Object.defineProperty(globalThis, 'navigator', originalNavigator);
    } else {
      delete (globalThis as Record<string, unknown>).navigator;
    }
    if (originalDocument) {
      Object.defineProperty(globalThis, 'document', originalDocument);
    } else {
      delete (globalThis as Record<string, unknown>).document;
    }
  }
});
