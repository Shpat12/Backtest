import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Drawing } from './types';
import { DrawingStore, STORAGE_PREFIX } from './drawings/DrawingStore';
import { UiState } from './drawings/shared';
import { DiskMirror } from './persist';
import { notifyExternalKey } from './sync';
import { SETTINGS_KEY, getSettings, onSettingsChange, setSettings } from './chart/settings';
import { CHARTS_LABEL, MAIN_LABEL, SESSION_KEYS, paneIdFor, windowLabelFromSearch } from './winctx';
import { CHARTS_SESSION_KEY, parseChartsSession, pickPlacement } from './chartsSession';
import type { Box } from './chartsSession';
import { chartsWindowTimeframes, paneTimeframes } from './chart/tf';
import type { DatasetInfo } from './types';

class MemStorage implements Storage {
  m = new Map<string, string>();
  writes = 0;
  get length(): number {
    return this.m.size;
  }
  clear(): void {
    this.m.clear();
  }
  getItem(k: string): string | null {
    return this.m.get(k) ?? null;
  }
  key(i: number): string | null {
    return [...this.m.keys()][i] ?? null;
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
  setItem(k: string, v: string): void {
    this.writes++;
    this.m.set(k, v);
  }
}

const line = (id: string, t2 = 2): Drawing => ({ id, symbol: 'NQ', type: 'trendline', points: [{ time: 1, price: 10 }, { time: t2, price: 20 }], style: { color: '#2962ff', width: 2, dash: 'solid' } }) as Drawing;

/** Two stores on one storage = the two windows. Storage events are simulated with notifyExternalKey on the *other* store only. */
function twoWindows() {
  const st = new MemStorage();
  const bus: { a: ((k: string | null) => void)[]; b: ((k: string | null) => void)[] } = { a: [], b: [] };
  const A = new DrawingStore(st, (cb) => bus.a.push(cb));
  const B = new DrawingStore(st, (cb) => bus.b.push(cb));
  // a write by one window is announced to the other one only (like the `storage` event)
  const origSet = st.setItem.bind(st);
  let writer: 'a' | 'b' = 'a';
  st.setItem = (k, v) => {
    origSet(k, v);
    for (const cb of bus[writer === 'a' ? 'b' : 'a']) cb(k);
  };
  const origRem = st.removeItem.bind(st);
  st.removeItem = (k) => {
    origRem(k);
    for (const cb of bus[writer === 'a' ? 'b' : 'a']) cb(k);
  };
  return { st, A, B, as: (w: 'a' | 'b') => (writer = w) };
}

describe('DrawingStore sync between windows', () => {
  it('a drawing added in A appears in B, moves and deletes follow, without echo', () => {
    const { st, A, B, as } = twoWindows();
    A.get('NQ');
    B.get('NQ');
    let bNotified = 0;
    let bExternal = 0;
    B.subscribe('NQ', () => bNotified++);
    B.onExternalChange(() => bExternal++);

    as('a');
    A.add(line('x'));
    A.flush();
    expect(B.get('NQ').map((d) => d.id)).toEqual(['x']);
    expect(bNotified).toBe(1);
    expect(bExternal).toBe(1);
    expect(B.version('NQ')).toBeGreaterThan(0);

    // B must not write back what it just loaded
    const writes = st.writes;
    B.flush();
    expect(st.writes).toBe(writes);

    // move in B -> A
    as('b');
    B.find('NQ', 'x')!.points[1].time = 99;
    B.changed('NQ');
    B.flush();
    expect(A.find('NQ', 'x')!.points[1].time).toBe(99);

    // duplicate delivery of the same key (storage event + Tauri event) is ignored
    let aNotified = 0;
    A.subscribe('NQ', () => aNotified++);
    notifyKey(A, st);
    expect(aNotified).toBe(0);

    // delete in A -> B
    as('a');
    A.remove('NQ', 'x');
    A.flush();
    expect(B.get('NQ')).toEqual([]);
  });

  it('keeps the live array identity (panes hold it) and ignores symbols that were never loaded', () => {
    const { A, B, as } = twoWindows();
    const live = B.get('NQ');
    as('a');
    A.add(line('y'));
    A.flush();
    expect(B.get('NQ')).toBe(live);
    expect(live.length).toBe(1);
    as('a');
    A.add({ ...line('z'), symbol: 'ES' });
    A.flush(); // B never loaded ES: nothing to reload, loads lazily later
    expect(B.get('ES').length).toBe(1);
  });

  it('unsaved local edits win over an incoming change', () => {
    const { A, B, as } = twoWindows();
    A.get('NQ');
    B.get('NQ');
    as('b');
    B.add(line('local')); // dirty, not flushed
    as('a');
    A.add(line('remote'));
    A.flush();
    expect(B.get('NQ').map((d) => d.id)).toEqual(['local']);
    as('b');
    B.flush();
    expect(A.get('NQ').map((d) => d.id)).toEqual(['local']);
  });

  it('a pending save is not postponed by further changes (live sync during a drag)', async () => {
    const st = new MemStorage();
    const s = new DrawingStore(st, () => undefined);
    s.add(line('d'));
    const t0 = Date.now();
    while (Date.now() - t0 < 260) {
      s.changed('NQ');
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(st.getItem(STORAGE_PREFIX + 'NQ')).not.toBeNull();
  });
});

function notifyKey(store: DrawingStore, st: MemStorage): void {
  // what a second delivery looks like: the same key announced again
  void st;
  (store as unknown as { onExternalKey(k: string | null): void }).onExternalKey(STORAGE_PREFIX + 'NQ');
}

describe('shared ui state / settings reload from other windows', () => {
  let st: MemStorage;
  beforeEach(() => {
    st = new MemStorage();
    (globalThis as { localStorage?: Storage }).localStorage = st;
  });
  afterEach(() => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  it('magnet / hide / lock follow the other window and are not written back', () => {
    const ui = new UiState();
    let n = 0;
    ui.subscribe(() => n++);
    st.m.set('trad.drawings.hidden', '1');
    st.m.set('trad.drawings.magnet', 'strong');
    const w = st.writes;
    notifyExternalKey('trad.drawings.hidden');
    expect(ui.hidden).toBe(true);
    expect(ui.magnet).toBe('strong');
    expect(n).toBe(1);
    notifyExternalKey('trad.drawings.hidden'); // duplicate: no change, no callback
    expect(n).toBe(1);
    expect(st.writes).toBe(w);
  });

  it('chart settings saved by the other window apply live, local setSettings without persist does not touch storage', () => {
    let seen = 0;
    onSettingsChange(() => seen++);
    st.m.set(SETTINGS_KEY, JSON.stringify({ barType: 'hollow', bgColor: '#101010' }));
    notifyExternalKey(SETTINGS_KEY);
    expect(getSettings().barType).toBe('hollow');
    expect(getSettings().bgColor).toBe('#101010');
    expect(seen).toBe(1);
    notifyExternalKey(SETTINGS_KEY);
    expect(seen).toBe(1);
    const w = st.writes;
    setSettings({ barType: 'bars' });
    expect(st.writes).toBe(w);
  });
});

describe('disk mirror: two windows, one state file', () => {
  /** Rust side of state_patch: merge under a lock. */
  function rust() {
    const disk = new Map<string, string>();
    const calls: { set: Record<string, string>; remove: string[] }[] = [];
    const invoke = async (cmd: string, args?: Record<string, unknown>) => {
      expect(cmd).toBe('state_patch');
      const a = args as { set: Record<string, string>; remove: string[] };
      calls.push(a);
      for (const k of a.remove) disk.delete(k);
      for (const [k, v] of Object.entries(a.set)) disk.set(k, v);
    };
    return { disk, calls, invoke: invoke as never };
  }

  it('each window sends only the keys it changed; no key is lost', async () => {
    const { disk, calls, invoke } = rust();
    const ls = new MemStorage();
    ls.m.set('trad.old', 'o');
    const main = new DiskMirror(invoke, ls, 5);
    const charts = new DiskMirror(invoke, ls, 5);
    ls.setItem('trad.drawings.v1.NQ', 'd');
    main.mark('trad.drawings.v1.NQ');
    ls.setItem(CHARTS_SESSION_KEY, 's');
    charts.mark(CHARTS_SESSION_KEY);
    ls.setItem('other.key', 'x');
    charts.mark('other.key'); // not a trad.* key: ignored
    await Promise.all([main.flush(), charts.flush()]);
    expect(Object.fromEntries(disk)).toEqual({ 'trad.drawings.v1.NQ': 'd', [CHARTS_SESSION_KEY]: 's' });
    expect(calls.length).toBe(2);
    expect(Object.keys(calls[0].set)).toEqual(['trad.drawings.v1.NQ']);
    expect(calls.every((c) => !('trad.old' in c.set))).toBe(true);
  });

  it('removed keys become remove entries; a failed save is retried', async () => {
    const { disk, invoke } = rust();
    const ls = new MemStorage();
    ls.m.set('trad.a', '1');
    let fail = true;
    const flaky = (async (cmd: string, args?: Record<string, unknown>) => {
      if (fail) {
        fail = false;
        throw new Error('disk busy');
      }
      return (invoke as unknown as (c: string, a?: Record<string, unknown>) => Promise<void>)(cmd, args);
    }) as never;
    const m = new DiskMirror(flaky, ls, 1000);
    const quiet = console.error;
    console.error = () => undefined;
    m.mark('trad.a');
    await m.flush();
    expect(disk.size).toBe(0); // the first attempt failed, the key stays pending
    console.error = quiet;
    ls.removeItem('trad.a');
    m.mark('trad.b');
    ls.m.set('trad.b', '2');
    await m.flush(); // retries trad.a (now removed from storage -> remove) and sends trad.b
    expect(Object.fromEntries(disk)).toEqual({ 'trad.b': '2' });
  });
});

describe('window identity', () => {
  it('pane ids do not collide between windows', () => {
    expect([1, 2, 3, 4].map((n) => paneIdFor(MAIN_LABEL, n))).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect([1, 2].map((n) => paneIdFor(CHARTS_LABEL, n))).toEqual(['w2p1', 'w2p2']);
    const all = new Set([1, 2, 3, 4].flatMap((n) => [paneIdFor(MAIN_LABEL, n), paneIdFor(CHARTS_LABEL, n)]));
    expect(all.size).toBe(8);
  });
  it('window label from the URL and separate session keys', () => {
    expect(windowLabelFromSearch('?window=charts2')).toBe(CHARTS_LABEL);
    expect(windowLabelFromSearch('?sample=5&window=charts2')).toBe(CHARTS_LABEL);
    expect(windowLabelFromSearch('')).toBe(MAIN_LABEL);
    expect(windowLabelFromSearch('?window=other')).toBe(MAIN_LABEL);
    expect(SESSION_KEYS[MAIN_LABEL]).toBe('trad.session.v1');
    expect(SESSION_KEYS[CHARTS_LABEL]).toBe('trad.session.charts2.v1');
  });
});

describe('charts window session + placement', () => {
  it('parses defensively', () => {
    expect(parseChartsSession(null)).toEqual({ v: 1, open: false, layout: '2', active: 0, panes: [] });
    expect(parseChartsSession('{oops')).toEqual({ v: 1, open: false, layout: '2', active: 0, panes: [] });
    const s = parseChartsSession(
      JSON.stringify({ open: true, layout: '2v', active: 1, panes: [{ path: 'C:\\a.csv', tf: 'H1', view: { t: 1, off: 2, bars: 3 } }, { path: 5, tf: 'zz' }], win: { x: -1920, y: 10, w: 1500.4, h: 900, maximized: true } }),
    );
    expect(s.open).toBe(true);
    expect(s.layout).toBe('2v');
    expect(s.panes[0]).toEqual({ path: 'C:\\a.csv', tf: 'H1', view: { t: 1, off: 2, bars: 3 } });
    expect(s.panes[1]).toEqual({ path: null, tf: 'M15', view: undefined });
    expect(s.win).toEqual({ x: -1920, y: 10, w: 1500, h: 900, maximized: true });
    expect(parseChartsSession(JSON.stringify({ win: { x: 0, y: 0, w: 10, h: 10 } })).win).toBeUndefined();
    expect(parseChartsSession(JSON.stringify({ layout: '4' })).layout).toBe('2');
  });

  const left: Box = { x: -1920, y: 0, w: 1920, h: 1080 };
  const main: Box = { x: 0, y: 0, w: 2560, h: 1440 };
  it('restores on the same monitor, falls back to the primary when it is gone', () => {
    const saved = { x: -1800, y: 100, w: 1200, h: 800, maximized: false };
    expect(pickPlacement(saved, [left, main], main, null)).toEqual({ x: -1800, y: 100, w: 1200, h: 800, maximized: false });
    const gone = pickPlacement({ ...saved, maximized: true }, [main], main, null)!;
    expect(gone).toEqual({ x: 680, y: 320, w: 1200, h: 800, maximized: true });
    // bigger than the monitor: capped; partly off-screen: pulled in
    expect(pickPlacement({ x: -1900, y: 0, w: 3000, h: 2000, maximized: false }, [left, main], main, null)).toMatchObject({ x: -1920, y: 0, w: 1920, h: 1080 });
  });
  it('first open goes to the monitor the main window is not on', () => {
    const p = pickPlacement(undefined, [left, main], main, { x: 1200, y: 700 })!;
    expect(p.x).toBeLessThan(0); // on the left monitor
    expect(p.w).toBe(1728);
    const single = pickPlacement(undefined, [main], main, { x: 1200, y: 700 })!;
    expect(single.x).toBeGreaterThanOrEqual(0);
    expect(pickPlacement(undefined, [], null, null)).toBeNull();
  });
});

describe('charts window timeframes', () => {
  const info = { availableTimeframes: ['M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'], baseTimeframe: 'M1' } as unknown as DatasetInfo;
  it('two panes show M15 + H1 while the main window starts at the base timeframe', () => {
    expect(chartsWindowTimeframes(info, 2)).toEqual(['M15', 'H1']);
    expect(chartsWindowTimeframes(info, 1)).toEqual(['M15']);
    expect(paneTimeframes(info, 2)).toEqual(['M1', 'D1']);
    const coarse = { availableTimeframes: ['H1', 'H4', 'D1'], baseTimeframe: 'H1' } as unknown as DatasetInfo;
    expect(chartsWindowTimeframes(coarse, 2).length).toBe(2);
  });
});
