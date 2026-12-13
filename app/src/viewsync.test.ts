import { describe, expect, it } from 'vitest';
import { TimeMap } from './drawings/coords';
import { centerWindow, logicalToTimeRange, rangeInWindow, timeRangeToLogical } from './chart/timeRange';
import { isModActive, isModSpec } from './modifiers';
import type { ModState } from './modifiers';
import { DEFAULT_SETTINGS, mergeSettings } from './chart/settings';
import { drawingVisibleIn, isGlobalDrawing, normalizeDrawing, setDrawingGlobal } from './drawings/model';
import { loadToolbarsVisible, saveToolbarsVisible } from './ui/toolbars';
import type { Drawing } from './types';

const st = (o: Partial<ModState> = {}): ModState => ({ alt: false, ctrl: false, shift: false, meta: false, caps: false, keys: new Set(), ...o });

describe('sync range math', () => {
  const m15 = new TimeMap(Float64Array.from({ length: 100 }, (_, i) => 1000 + i * 900), 100);
  const h1 = new TimeMap(Float64Array.from({ length: 25 }, (_, i) => 1000 + i * 3600), 25);
  it('same timeframe round-trips exactly', () => {
    const r = logicalToTimeRange(m15, 10.5, 40.25)!;
    expect(timeRangeToLogical(m15, r)).toEqual({ from: 10.5, to: 40.25 });
  });
  it('another timeframe shows the same time window', () => {
    const r = logicalToTimeRange(m15, 8, 40)!; // 1000+7200 .. 1000+36000
    const g = timeRangeToLogical(h1, r)!;
    expect(g.from).toBeCloseTo(2);
    expect(g.to).toBeCloseTo(10);
  });
  it('extrapolates beyond the data and rejects degenerate ranges', () => {
    const r = logicalToTimeRange(m15, -10, 110)!;
    expect(r.from).toBe(1000 - 9000);
    expect(timeRangeToLogical(m15, r)!.to).toBeCloseTo(110);
    expect(timeRangeToLogical(m15, { from: 5, to: 5 })).toBeNull();
    expect(logicalToTimeRange(new TimeMap(), 0, 10)).toBeNull();
  });
  it('re-centers the sliding window only when the range leaves it', () => {
    expect(rangeInWindow(300, 400, 200, 700, 5000)).toBe(true);
    expect(rangeInWindow(100, 400, 200, 700, 5000)).toBe(false);
    expect(rangeInWindow(-20, 50, 0, 500, 5000)).toBe(true);
    expect(rangeInWindow(4900, 5020, 4500, 5000, 5000)).toBe(true);
    expect(centerWindow(9000, 9100, 1000, 20000)).toBe(8550);
    expect(centerWindow(10, 20, 1000, 20000)).toBe(0);
    expect(centerWindow(19990, 20100, 1000, 20000)).toBe(19000);
  });
});

describe('modifiers', () => {
  it('evaluates specs against the live state', () => {
    expect(isModActive('capslock', st({ caps: true }))).toBe(true);
    expect(isModActive('capslock', st())).toBe(false);
    expect(isModActive('alt', st({ alt: true }))).toBe(true);
    expect(isModActive('key:g', st({ keys: new Set(['g']) }))).toBe(true);
    expect(isModActive('key:g', st())).toBe(false);
    expect(isModActive('always', st())).toBe(true);
    expect(isModActive('off', st({ alt: true, caps: true }))).toBe(false);
  });
  it('validates specs', () => {
    expect(['capslock', 'always', 'off', 'key:a', 'key:7'].every(isModSpec)).toBe(true);
    expect(['', 'key:', 'key:ab', 'Alt', 5].some(isModSpec)).toBe(false);
  });
});

describe('shortcut settings', () => {
  it('has defaults and drops invalid values', () => {
    expect(DEFAULT_SETTINGS.syncKey).toBe('capslock');
    expect(DEFAULT_SETTINGS.drawAllKey).toBe('alt');
    const s = mergeSettings({ syncKey: 'key:g', drawAllKey: 'bogus' });
    expect(s.syncKey).toBe('key:g');
    expect(s.drawAllKey).toBe('alt');
    expect(mergeSettings({ syncKey: 'always' }).syncKey).toBe('always');
  });
});

describe('drawing ownership', () => {
  const mk = (extra: Partial<Drawing> = {}): Drawing =>
    ({ id: 'a', symbol: 'X', type: 'hline', points: [{ time: 1, price: 2 }], style: { color: '#fff', width: 1, dash: 'solid' }, ...extra }) as Drawing;
  it('owned drawings show only in their pane; all-charts and legacy show everywhere', () => {
    expect(drawingVisibleIn({ owner: 'p1' }, 'p1')).toBe(true);
    expect(drawingVisibleIn({ owner: 'p1' }, 'p2')).toBe(false);
    expect(drawingVisibleIn({ owner: 'p1' }, 'w2p1')).toBe(false);
    expect(drawingVisibleIn({ owner: 'p1', allCharts: true }, 'w2p1')).toBe(true);
    expect(drawingVisibleIn({}, 'p3')).toBe(true);
  });
  it('migration: saved drawings without an owner stay global; bad owner data is cleaned', () => {
    const legacy = mk();
    expect(normalizeDrawing(legacy, 'X')).toBe(true);
    expect(legacy.owner).toBeUndefined();
    expect(isGlobalDrawing(legacy)).toBe(true);
    const odd = mk({ owner: '' as string, allCharts: true });
    normalizeDrawing(odd, 'X');
    expect(odd.owner).toBeUndefined();
    expect(odd.allCharts).toBeUndefined();
    const own = mk({ owner: 'p2', allCharts: true });
    normalizeDrawing(own, 'X');
    expect(own.owner).toBe('p2');
    expect(own.allCharts).toBe(true);
  });
  it('toggling: a legacy drawing turned local gets the pane as owner', () => {
    const d = mk();
    setDrawingGlobal(d, false, 'p2');
    expect(d.owner).toBe('p2');
    expect(drawingVisibleIn(d, 'p1')).toBe(false);
    setDrawingGlobal(d, true, 'p2');
    expect(isGlobalDrawing(d)).toBe(true);
    expect(drawingVisibleIn(d, 'p1')).toBe(true);
  });
});

describe('toolbars visibility', () => {
  it('is per window and defaults to visible', () => {
    const m = new Map<string, string>();
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(loadToolbarsVisible('charts2', s)).toBe(true);
    saveToolbarsVisible('charts2', false, s);
    expect(loadToolbarsVisible('charts2', s)).toBe(false);
    expect(loadToolbarsVisible('main', s)).toBe(true);
  });
});
