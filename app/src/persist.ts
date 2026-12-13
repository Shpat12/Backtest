/**
 * Disk-backed persistence for everything the app keeps in localStorage under `trad.*`.
 *
 * Tauri: state lives in `<app_data_dir>/state.json` (Rust commands state_load / state_patch). The app has two
 * windows (main + charts) that share one localStorage and each run this module, so writes are PATCHES: a window
 * only sends the keys it changed itself (set / remove) and Rust merges them into state.json under a lock. Neither
 * window can therefore drop the other's keys, whatever the interleaving. The charts window never overwrites
 * localStorage from disk at startup (the main window already did it); it only fills in missing keys.
 * Browser: nothing to do, localStorage already persists.
 */
import { announceKey, installKvBridge } from './sync';
import { isTauri as tauriDetected, MAIN_LABEL, WINDOW_LABEL } from './winctx';

const PREFIX = 'trad.';
const DEBOUNCE_MS = 500;
const FLUSH_TIMEOUT_MS = 4000;

export const isTauri = tauriDetected;

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
type StorageRead = Pick<Storage, 'getItem' | 'key' | 'length'>;

/** Tracks the keys this window changed and sends them to Rust as one merge patch. */
export class DiskMirror {
  private dirty = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight: Promise<void> | null = null;
  private failureLogged = false;

  constructor(
    private readonly invoke: Invoke,
    private readonly storage: StorageRead,
    private readonly debounceMs = DEBOUNCE_MS,
  ) {}

  mark(key: string): void {
    if (!key.startsWith(PREFIX)) return;
    this.dirty.add(key);
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.save();
    }, this.debounceMs);
  }

  /** Every `trad.*` key currently in storage. */
  keys(): string[] {
    const out: string[] = [];
    for (let i = 0; i < this.storage.length; i++) {
      const k = this.storage.key(i);
      if (k && k.startsWith(PREFIX)) out.push(k);
    }
    return out;
  }

  private async saveLoop(): Promise<void> {
    while (this.dirty.size > 0) {
      const keys = [...this.dirty];
      this.dirty.clear();
      const set: Record<string, string> = {};
      const remove: string[] = [];
      for (const k of keys) {
        const v = this.storage.getItem(k);
        if (v === null) remove.push(k);
        else set[k] = v;
      }
      try {
        await this.invoke('state_patch', { set, remove });
        this.failureLogged = false;
      } catch (e) {
        for (const k of keys) this.dirty.add(k); // keep pending: the next change (or flush) retries
        if (!this.failureLogged) {
          this.failureLogged = true;
          console.error('Saving state to disk failed (will retry on the next change):', e);
        }
        return;
      }
    }
  }

  private save(): Promise<void> {
    if (!this.inflight) {
      this.inflight = this.saveLoop().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  /** Send the pending patch now. */
  async flush(): Promise<void> {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.inflight) await this.inflight.catch(() => undefined);
    if (this.dirty.size > 0) await this.save();
  }
}

let mirror: DiskMirror | null = null;
let invokeFn: Invoke | null = null;
const beforeFlush: (() => void)[] = [];
const closeHooks: (() => void | Promise<void>)[] = [];

/** Register a callback that runs right before state is flushed to disk on exit (e.g. write the session). */
export function onBeforeFlush(cb: () => void): void {
  beforeFlush.push(cb);
}

/** Register an async step that runs when this window is asked to close, before the flush (and before the window is destroyed). */
export function onCloseRequest(cb: () => void | Promise<void>): void {
  closeHooks.push(cb);
}

/** Write pending state to disk now (also runs the onBeforeFlush hooks). */
export async function flushState(): Promise<void> {
  if (!mirror) return;
  for (const cb of beforeFlush) {
    try {
      cb();
    } catch (e) {
      console.error(e);
    }
  }
  await mirror.flush();
}

function wrapStorage(m: DiskMirror): void {
  const proto = Storage.prototype;
  const setItem = proto.setItem;
  const removeItem = proto.removeItem;
  const clear = proto.clear;
  const track = (key: string): void => {
    m.mark(key);
    announceKey(key);
  };
  proto.setItem = function (this: Storage, key: string, value: string) {
    const mine = this === localStorage && String(key).startsWith(PREFIX);
    const prev = mine ? this.getItem(key) : null;
    setItem.call(this, key, value);
    if (mine && prev !== String(value)) track(String(key));
  };
  proto.removeItem = function (this: Storage, key: string) {
    const mine = this === localStorage && String(key).startsWith(PREFIX);
    const had = mine && this.getItem(key) !== null;
    removeItem.call(this, key);
    if (had) track(String(key));
  };
  proto.clear = function (this: Storage) {
    const keys = this === localStorage ? m.keys() : [];
    clear.call(this);
    for (const k of keys) track(k);
  };
}

export async function initPersistence(): Promise<void> {
  if (!isTauri()) return;
  try {
    const core = await import('@tauri-apps/api/core');
    invokeFn = core.invoke as Invoke;
    const m = new DiskMirror(invokeFn, localStorage);
    const disk = JSON.parse(await invokeFn<string>('state_load')) as Record<string, unknown>;
    const isMain = WINDOW_LABEL === MAIN_LABEL;
    let diskKeys = 0;
    for (const [k, v] of Object.entries(disk)) {
      if (!k.startsWith(PREFIX) || typeof v !== 'string') continue;
      diskKeys++;
      try {
        // main: disk wins (fresh start). charts window: localStorage is live and already filled by main, only add what is missing
        if (isMain || localStorage.getItem(k) === null) localStorage.setItem(k, v);
      } catch {
        /* quota: ignore */
      }
    }
    wrapStorage(m);
    installKvBridge();
    mirror = m;
    // keys that only exist in localStorage (older version / first run) get written to disk too
    if (m.keys().length !== diskKeys) for (const k of m.keys()) if (!(k in disk)) m.mark(k);
  } catch (e) {
    console.error('Could not load persisted state:', e);
    invokeFn = null;
    mirror = null;
    return;
  }

  const flushNow = () => void flushState();
  window.addEventListener('pagehide', flushNow);
  window.addEventListener('beforeunload', flushNow);
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().onCloseRequested(async () => {
      // let drawings etc. write their pending data to localStorage first (they flush on pagehide)
      window.dispatchEvent(new Event('pagehide'));
      const work = (async () => {
        for (const h of closeHooks) {
          try {
            await h();
          } catch (e) {
            console.error(e);
          }
        }
        await flushState();
      })();
      await Promise.race([work, new Promise<void>((r) => setTimeout(r, FLUSH_TIMEOUT_MS))]);
    });
  } catch (e) {
    console.warn('Could not hook window close:', e);
  }
}
