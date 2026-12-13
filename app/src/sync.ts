/**
 * Cross-window sync. Both windows share one localStorage (same origin) and one Rust process.
 *
 *  - Key changes: another window's `localStorage` write reaches us as a `storage` event; in the Tauri app persist.ts
 *    additionally announces the key name with a Tauri event (belt and braces: the value is always read back from the
 *    shared localStorage, so a late event can never overwrite newer data). Listeners therefore must be idempotent:
 *    they compare the stored value with what they already hold and ignore it when equal (this also stops echo loops).
 *  - App events (`datasets-changed`, `crosshair`, ...): Tauri events in the app, a
 *    BroadcastChannel in browser dev mode. A window never receives its own events (payload.from).
 */
import { isTauri } from './winctx';

export const WINDOW_ID = `w${Math.random().toString(36).slice(2, 10)}`;

// ---------------------------------------------------------------------------------------- key changes
export type KeyListener = (key: string | null) => void;
const keyListeners = new Set<KeyListener>();

/** `key` is the changed localStorage key, null when it is unknown / everything changed (clear). */
export function onExternalKey(cb: KeyListener): () => void {
  keyListeners.add(cb);
  return () => keyListeners.delete(cb);
}

export function notifyExternalKey(key: string | null): void {
  for (const cb of [...keyListeners]) {
    try {
      cb(key);
    } catch (e) {
      console.error(e);
    }
  }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (e) => {
    if (e.storageArea && e.storageArea !== localStorage) return;
    notifyExternalKey(e.key);
  });
}

// ---------------------------------------------------------------------------------------- app events
type Handler = (data: unknown) => void;
const handlers = new Map<string, Set<Handler>>();
const tauriListening = new Set<string>();
let channel: BroadcastChannel | null = null;

function deliver(name: string, payload: unknown): void {
  const p = payload as { from?: string; data?: unknown } | null;
  if (p && typeof p === 'object' && p.from === WINDOW_ID) return;
  const data = p && typeof p === 'object' && 'data' in p ? p.data : payload;
  for (const h of [...(handlers.get(name) ?? [])]) {
    try {
      h(data);
    } catch (e) {
      console.error(e);
    }
  }
}

function bc(): BroadcastChannel | null {
  if (channel) return channel;
  if (typeof BroadcastChannel === 'undefined') return null;
  channel = new BroadcastChannel('trad-app');
  channel.onmessage = (ev: MessageEvent<{ name: string; payload: unknown }>) => deliver(ev.data.name, ev.data.payload);
  (channel as unknown as { unref?: () => void }).unref?.();
  return channel;
}

/** Listen to an event emitted by another window (or by Rust). Returns unsubscribe. */
export function onAppEvent<T = unknown>(name: string, cb: (data: T) => void): () => void {
  let set = handlers.get(name);
  if (!set) handlers.set(name, (set = new Set()));
  set.add(cb as Handler);
  if (isTauri()) {
    if (!tauriListening.has(name)) {
      tauriListening.add(name);
      void import('@tauri-apps/api/event')
        .then(({ listen }) => listen(name, (ev) => deliver(name, ev.payload)))
        .catch((e) => console.warn(`listen(${name}) failed:`, e));
    }
  } else {
    bc();
  }
  return () => set!.delete(cb as Handler);
}

/** Send an event to the other windows (not to this one). */
export function emitAppEvent(name: string, data?: unknown): void {
  const payload = { from: WINDOW_ID, data };
  if (isTauri()) {
    void import('@tauri-apps/api/event').then(({ emit }) => emit(name, payload)).catch((e) => console.warn(`emit(${name}) failed:`, e));
  } else {
    bc()?.postMessage({ name, payload });
  }
}

/** Tauri: tell the other windows which localStorage key changed (see the header comment). */
export function announceKey(key: string): void {
  emitAppEvent('kv', key);
}

let kvInstalled = false;
/** Tauri: turn the other windows' key announcements into `onExternalKey` notifications. */
export function installKvBridge(): void {
  if (kvInstalled || !isTauri()) return;
  kvInstalled = true;
  onAppEvent<string>('kv', (key) => notifyExternalKey(typeof key === 'string' ? key : null));
}
