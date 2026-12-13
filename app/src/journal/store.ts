/**
 * Journal persistence. Tauri: `<app data dir>/journal.json` (Rust journal_load / journal_save, atomic + backup).
 * Browser: IndexedDB (never localStorage). Every mutation re-reads, changes and writes under one queue, and tells the
 * other window (`journal-changed`), so the two windows never overwrite each other's trades.
 */
import { isTauri } from '../winctx';
import { emitAppEvent, onAppEvent } from '../sync';
import { normalizeTrade } from './model';
import type { JournalTrade } from './model';
import { csvToTrades, mergeTrades, tradesToCsv } from './csv';

const DB = 'trad-journal';
const STORE = 'kv';
const KEY = 'journal';

function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error ?? new Error('IndexedDB unavailable'));
  });
}

async function readRaw(): Promise<string> {
  if (isTauri()) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<string>('journal_load');
  }
  const db = await idb();
  try {
    return await new Promise<string>((res, rej) => {
      const q = db.transaction(STORE, 'readonly').objectStore(STORE).get(KEY);
      q.onsuccess = () => res(typeof q.result === 'string' ? q.result : '{"v":1,"trades":[]}');
      q.onerror = () => rej(q.error);
    });
  } finally {
    db.close();
  }
}

async function writeRaw(json: string): Promise<void> {
  if (isTauri()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('journal_save', { json });
    return;
  }
  const db = await idb();
  try {
    await new Promise<void>((res, rej) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(json, KEY);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error);
    });
  } finally {
    db.close();
  }
}

export function parseJournal(text: string): JournalTrade[] {
  try {
    const o = JSON.parse(text) as { trades?: unknown };
    if (!Array.isArray(o.trades)) return [];
    return o.trades.map((t) => normalizeTrade(t as Partial<JournalTrade>)).filter((t): t is JournalTrade => t !== null);
  } catch {
    return [];
  }
}

const listeners = new Set<() => void>();
export function onJournalChanged(cb: () => void): () => void {
  listeners.add(cb);
  const off = onAppEvent('journal-changed', cb);
  return () => {
    listeners.delete(cb);
    off();
  };
}

let queue: Promise<unknown> = Promise.resolve();
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(fn, fn);
  queue = p.catch(() => undefined);
  return p;
}

export function loadJournal(): Promise<JournalTrade[]> {
  return enqueue(async () => parseJournal(await readRaw()));
}

/** Read, change, write. `fn` returns the new list. */
export function mutateJournal(fn: (trades: JournalTrade[]) => JournalTrade[]): Promise<JournalTrade[]> {
  return enqueue(async () => {
    const next = fn(parseJournal(await readRaw()));
    await writeRaw(JSON.stringify({ v: 1, trades: next }));
    for (const cb of [...listeners]) cb();
    emitAppEvent('journal-changed');
    return next;
  });
}

export const addTrade = (t: JournalTrade) => mutateJournal((l) => [...l.filter((x) => x.id !== t.id), t]);
export const updateTrade = (t: JournalTrade) => mutateJournal((l) => l.map((x) => (x.id === t.id ? t : x)));
export const deleteTrades = (ids: readonly string[]) => mutateJournal((l) => l.filter((x) => !ids.includes(x.id)));

/** Save the journal as CSV (Tauri: save dialog; browser: download). Returns the target or null if cancelled. */
export async function exportCsv(trades: readonly JournalTrade[]): Promise<string | null> {
  const text = tradesToCsv(trades);
  if (isTauri()) {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const path = await save({ defaultPath: 'backtest-journal.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (!path) return null;
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('journal_export_file', { path, text });
    return path;
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'backtest-journal.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return 'backtest-journal.csv';
}

/** Pick a CSV and merge it into the journal. Returns null if cancelled. */
export async function importCsv(): Promise<{ added: number; skipped: number } | null> {
  let text: string | null = null;
  if (isTauri()) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const path = await open({ multiple: false, filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (!path || Array.isArray(path)) return null;
    const { invoke } = await import('@tauri-apps/api/core');
    text = await invoke<string>('journal_import_file', { path });
  } else {
    text = await new Promise<string | null>((res) => {
      const i = document.createElement('input');
      i.type = 'file';
      i.accept = '.csv,text/csv';
      i.onchange = () => (i.files?.[0] ? void i.files[0].text().then(res, () => res(null)) : res(null));
      i.addEventListener('cancel', () => res(null));
      i.click();
    });
  }
  if (text === null) return null;
  const { trades, skipped } = csvToTrades(text);
  let added = 0;
  await mutateJournal((l) => {
    const m = mergeTrades(l, trades);
    added = m.added;
    return m.merged;
  });
  return { added, skipped };
}
