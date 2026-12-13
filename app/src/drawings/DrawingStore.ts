/** Drawings per symbol, in memory, persisted to localStorage (debounced) under trad.drawings.v1.<SYMBOL>. */
import type { Drawing } from '../types';
import { normalizeDrawing } from './model';
import { onExternalKey } from '../sync';

export const STORAGE_PREFIX = 'trad.drawings.v1.';
/** Pending changes are written at most this long after the first one (also during a long drag, so the other window follows live). */
const SAVE_DELAY_MS = 150;

let counter = 0;
export function newId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {
    /* insecure context */
  }
  return `d${Date.now().toString(36)}-${(++counter).toString(36)}`;
}

export class DrawingStore {
  private data = new Map<string, Drawing[]>();
  private subs = new Map<string, Set<() => void>>();
  private versions = new Map<string, number>();
  private dirty = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Raw stored text of each symbol as last read / written by this store: what makes a storage event an echo. */
  private raw = new Map<string, string | null>();
  private externalCbs = new Set<(symbol: string) => void>();

  constructor(
    private readonly storage: Storage | null = safeStorage(),
    subscribeKeys: (cb: (key: string | null) => void) => unknown = onExternalKey,
  ) {
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => this.flush());
    }
    subscribeKeys((key) => this.onExternalKey(key));
  }

  /** Called after another window changed the drawings of `symbol` and this store reloaded them. */
  onExternalChange(cb: (symbol: string) => void): () => void {
    this.externalCbs.add(cb);
    return () => this.externalCbs.delete(cb);
  }

  private onExternalKey(key: string | null): void {
    if (key === null) {
      for (const symbol of [...this.data.keys()]) this.reload(symbol);
    } else if (key.startsWith(STORAGE_PREFIX)) {
      this.reload(key.slice(STORAGE_PREFIX.length));
    }
  }

  /**
   * Re-read `symbol` from storage after another window wrote it. No-op when the text equals what this store
   * already has (own write / duplicate event: no echo), or when this store has unsaved edits of its own for the
   * symbol (they win and are written next, which in turn updates the other window).
   */
  private reload(symbol: string): void {
    const list = this.data.get(symbol);
    if (!list || !this.storage || this.dirty.has(symbol)) return;
    let raw: string | null = null;
    try {
      raw = this.storage.getItem(STORAGE_PREFIX + symbol);
    } catch {
      return;
    }
    if (raw === (this.raw.get(symbol) ?? null)) return;
    const next = this.parse(raw, symbol);
    this.raw.set(symbol, raw);
    list.splice(0, list.length, ...next);
    this.versions.set(symbol, this.version(symbol) + 1);
    for (const cb of [...(this.subs.get(symbol) ?? [])]) cb();
    for (const cb of [...this.externalCbs]) cb(symbol);
  }

  /** Drawings of a symbol (loaded lazily). The returned array is live: do not mutate it directly. */
  get(symbol: string): Drawing[] {
    let list = this.data.get(symbol);
    if (!list) {
      list = this.load(symbol);
      this.data.set(symbol, list);
    }
    return list;
  }

  version(symbol: string): number {
    return this.versions.get(symbol) ?? 0;
  }

  find(symbol: string, id: string): Drawing | undefined {
    for (const d of this.get(symbol)) if (d.id === id) return d;
    return undefined;
  }

  add(d: Drawing): void {
    this.get(d.symbol).push(d);
    this.changed(d.symbol);
  }

  remove(symbol: string, id: string): boolean {
    const list = this.get(symbol);
    const i = list.findIndex((d) => d.id === id);
    if (i < 0) return false;
    list.splice(i, 1);
    this.changed(symbol);
    return true;
  }

  clear(symbol: string): void {
    const list = this.get(symbol);
    if (list.length === 0) return;
    list.length = 0;
    this.changed(symbol);
  }

  /** Call after mutating a drawing in place (points, style, locked), also during live drags. */
  changed(symbol: string): void {
    this.versions.set(symbol, this.version(symbol) + 1);
    this.dirty.add(symbol);
    this.schedule();
    const s = this.subs.get(symbol);
    if (s) for (const cb of [...s]) cb();
  }

  subscribe(symbol: string, cb: () => void): () => void {
    let s = this.subs.get(symbol);
    if (!s) this.subs.set(symbol, (s = new Set()));
    s.add(cb);
    return () => s!.delete(cb);
  }

  /** Write pending changes now. */
  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    for (const symbol of this.dirty) this.save(symbol);
    this.dirty.clear();
  }

  private schedule(): void {
    if (this.timer !== null) return; // a pending save is never postponed
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, SAVE_DELAY_MS);
  }

  private load(symbol: string): Drawing[] {
    if (!this.storage) return [];
    try {
      const raw = this.storage.getItem(STORAGE_PREFIX + symbol);
      this.raw.set(symbol, raw);
      return this.parse(raw, symbol);
    } catch {
      return [];
    }
  }

  private parse(raw: string | null, symbol: string): Drawing[] {
    if (!raw) return [];
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.filter((d) => normalizeDrawing(d, symbol)) : [];
    } catch {
      return [];
    }
  }

  private save(symbol: string): void {
    if (!this.storage) return;
    try {
      const list = this.data.get(symbol) ?? [];
      if (list.length === 0) {
        this.storage.removeItem(STORAGE_PREFIX + symbol);
        this.raw.set(symbol, null);
      } else {
        const text = JSON.stringify(list);
        this.storage.setItem(STORAGE_PREFIX + symbol, text);
        this.raw.set(symbol, text);
      }
    } catch {
      /* quota / disabled storage: keep working in memory */
    }
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}
