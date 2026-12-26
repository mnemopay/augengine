/**
 * LocalSave: a small versioned progress save on the device (localStorage or any string store),
 * for the things a game remembers between launches - missions cleared, tutorials seen, settings.
 *
 * Every access is wrapped: a private window, blocked storage, a full quota or a corrupt / hand-
 * edited / older save never throws; load() returns `sanitize(raw)` (or a fresh save), save()
 * returns false. The game owns the shape: `fresh()` builds an empty save, `sanitize(raw)` turns
 * whatever was stored into a valid one field by field (keep what is well-formed, drop the rest).
 * In a Capacitor shell localStorage lives in the app's WKWebView data store, so it persists
 * between launches and is removed with the app.
 *
 *   const store = new LocalSave({ key: "mygame:save", fresh, sanitize });
 *   const data = store.load();
 *   data.cleared.push("m1");
 *   store.save(data);
 */

/** The subset of the Web Storage API this needs (tests pass a Map-backed fake). */
export interface StringStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** localStorage if this environment has a working one, else null (never throws). */
export function browserStore(): StringStore | null {
  try {
    const ls = (globalThis as { localStorage?: StringStore }).localStorage;
    if (!ls) return null;
    const probe = "__augengine_probe__";
    ls.setItem(probe, "1");
    ls.removeItem(probe);
    return ls;
  } catch {
    return null;
  }
}

/** An in-memory store (tests, or a fallback that remembers for this session only). */
export function memoryStore(): StringStore & { readonly data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v); },
    removeItem: (k) => { data.delete(k); },
  };
}

export interface LocalSaveOptions<T> {
  key: string;
  fresh: () => T;
  /** Raw parsed JSON (anything) -> a valid save. Must not throw; return fresh() for garbage. */
  sanitize: (raw: unknown) => T;
  /** Where to keep it. Default browserStore(); null = nothing is remembered. */
  store?: StringStore | null;
}

export class LocalSave<T> {
  readonly key: string;
  private readonly store: StringStore | null;

  constructor(private readonly opts: LocalSaveOptions<T>) {
    this.key = opts.key;
    this.store = opts.store === undefined ? browserStore() : opts.store;
  }

  /** Is anything actually persisted (false in a locked-down browser)? */
  get persistent(): boolean {
    return !!this.store;
  }

  load(): T {
    let raw: string | null = null;
    try {
      raw = this.store?.getItem(this.key) ?? null;
    } catch {
      raw = null;
    }
    if (raw === null) return this.opts.fresh();
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return this.opts.fresh();
    }
    try {
      return this.opts.sanitize(parsed);
    } catch {
      return this.opts.fresh();
    }
  }

  save(value: T): boolean {
    if (!this.store) return false;
    try {
      this.store.setItem(this.key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  /** Load, change, save in one go. Returns the saved value. */
  update(fn: (value: T) => T | void): T {
    const v = this.load();
    const out = fn(v) ?? v;
    this.save(out);
    return out;
  }

  clear(): void {
    try {
      this.store?.removeItem(this.key);
    } catch {
      /* blocked storage */
    }
  }
}
