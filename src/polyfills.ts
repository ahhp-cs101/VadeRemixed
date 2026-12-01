/**
 * Safe runtime polyfills for HarmonyOS 3.0, Android System WebView, and E-Ink tablets
 * running Chromium 91–143 so pdfjs-dist v6+ never crashes on startup or page load.
 */

// Object.hasOwn (ES2022 / Chrome 93+)
if (typeof Object.hasOwn !== 'function') {
  (Object as unknown as { hasOwn: (obj: object, prop: PropertyKey) => boolean }).hasOwn =
    function hasOwn(obj: object, prop: PropertyKey): boolean {
      return Object.prototype.hasOwnProperty.call(Object(obj), prop);
    };
}

// globalThis.Iterator (ES2025 Iterator Helpers / Chrome 122+, missing on HarmonyOS 3.0)
if (typeof (globalThis as unknown as { Iterator?: unknown }).Iterator === 'undefined') {
  const iterProto = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));
  const IteratorCtor = function Iterator() {} as unknown as {
    prototype: Record<string, unknown>;
    from?: (obj: unknown) => unknown;
  };
  IteratorCtor.prototype = iterProto || {};
  IteratorCtor.from = function from(obj: unknown) {
    if (
      obj != null &&
      typeof (obj as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function'
    ) {
      return (obj as Iterable<unknown>)[Symbol.iterator]();
    }
    return obj;
  };
  (globalThis as unknown as { Iterator: unknown }).Iterator = IteratorCtor;
}

// Uint8Array.fromBase64 & Uint8Array.prototype.toBase64 (ES2026 / Chrome 140+)
const u8Ctor = Uint8Array as unknown as {
  fromBase64?: (str: string) => Uint8Array;
};
if (typeof u8Ctor.fromBase64 !== 'function' && typeof atob === 'function') {
  u8Ctor.fromBase64 = function fromBase64(str: string): Uint8Array {
    const clean = str.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  };
}

const u8Proto = Uint8Array.prototype as unknown as {
  toBase64?: (this: Uint8Array) => string;
};
if (typeof u8Proto.toBase64 !== 'function' && typeof btoa === 'function') {
  u8Proto.toBase64 = function toBase64(this: Uint8Array): string {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < this.length; i += chunkSize) {
      binary += String.fromCharCode(...this.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  };
}

// Promise.withResolvers (ES2024 / Chrome 119+)
if (typeof Promise.withResolvers !== 'function') {
  (Promise as unknown as {
    withResolvers: <T>() => {
      promise: Promise<T>;
      resolve: (value: T | PromiseLike<T>) => void;
      reject: (reason?: unknown) => void;
    };
  }).withResolvers = function withResolvers<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
}

// Promise.try (ES2025 / Chrome 128+)
if (typeof (Promise as unknown as { try?: unknown }).try !== 'function') {
  (Promise as unknown as {
    try: <T, A extends unknown[]>(
      fn: (...args: A) => T | PromiseLike<T>,
      ...args: A
    ) => Promise<T>;
  }).try = function promiseTry<T, A extends unknown[]>(
    fn: (...args: A) => T | PromiseLike<T>,
    ...args: A
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      try {
        resolve(fn(...args));
      } catch (err) {
        reject(err);
      }
    });
  };
}

// URL.parse (Chrome 126+)
if (typeof URL !== 'undefined' && typeof (URL as unknown as { parse?: unknown }).parse !== 'function') {
  (URL as unknown as { parse: (url: string | URL, base?: string | URL) => URL | null }).parse =
    function urlParse(url: string | URL, base?: string | URL): URL | null {
      try {
        return base !== undefined ? new URL(url, base) : new URL(url);
      } catch {
        return null;
      }
    };
}

// Map.prototype.getOrInsert & getOrInsertComputed (TC39 / Chrome 144+, used by pdfjs-dist v6)
const mapProto = Map.prototype as unknown as {
  getOrInsert?: <K, V>(this: Map<K, V>, key: K, defaultValue: V) => V;
  getOrInsertComputed?: <K, V>(this: Map<K, V>, key: K, callbackFn: (key: K) => V) => V;
};

if (typeof mapProto.getOrInsert !== 'function') {
  mapProto.getOrInsert = function getOrInsert<K, V>(this: Map<K, V>, key: K, defaultValue: V): V {
    if (this.has(key)) return this.get(key) as V;
    this.set(key, defaultValue);
    return defaultValue;
  };
}

if (typeof mapProto.getOrInsertComputed !== 'function') {
  mapProto.getOrInsertComputed = function getOrInsertComputed<K, V>(
    this: Map<K, V>,
    key: K,
    callbackFn: (key: K) => V
  ): V {
    if (this.has(key)) return this.get(key) as V;
    const value = callbackFn(key);
    this.set(key, value);
    return value;
  };
}

// WeakMap.prototype.getOrInsert & getOrInsertComputed
const weakMapProto = WeakMap.prototype as unknown as {
  getOrInsert?: <K extends WeakKey, V>(this: WeakMap<K, V>, key: K, defaultValue: V) => V;
  getOrInsertComputed?: <K extends WeakKey, V>(
    this: WeakMap<K, V>,
    key: K,
    callbackFn: (key: K) => V
  ) => V;
};

if (typeof weakMapProto.getOrInsert !== 'function') {
  weakMapProto.getOrInsert = function getOrInsert<K extends WeakKey, V>(
    this: WeakMap<K, V>,
    key: K,
    defaultValue: V
  ): V {
    if (this.has(key)) return this.get(key) as V;
    this.set(key, defaultValue);
    return defaultValue;
  };
}

if (typeof weakMapProto.getOrInsertComputed !== 'function') {
  weakMapProto.getOrInsertComputed = function getOrInsertComputed<K extends WeakKey, V>(
    this: WeakMap<K, V>,
    key: K,
    callbackFn: (key: K) => V
  ): V {
    if (this.has(key)) return this.get(key) as V;
    const value = callbackFn(key);
    this.set(key, value);
    return value;
  };
}
