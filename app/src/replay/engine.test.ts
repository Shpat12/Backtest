import { describe, expect, it } from 'vitest';
import { resample } from '../data/resample';
import type { Bars } from '../types';
import { ReplayEngine, aggregate } from './engine';
import { getActiveReplay, replayTruncate, setActiveReplay } from './hook';
import { makeComputeContext } from '../indicators/compute';

/** n M1 bars from 2026-10-05 00:00 UTC with a deterministic wiggle. */
function m1(n: number): Bars {
  const t0 = Date.UTC(2026, 9, 5) / 1000;
  const b: Bars = { count: n, time: new Float64Array(n), open: new Float64Array(n), high: new Float64Array(n), low: new Float64Array(n), close: new Float64Array(n), volume: new Float64Array(n) };
  let p = 100;
  for (let i = 0; i < n; i++) {
    const o = p;
    const c = o + Math.sin(i * 0.7) * 2 + (i % 5 === 0 ? 1 : -0.5);
    b.time[i] = t0 + i * 60;
    b.open[i] = o;
    b.close[i] = c;
    b.high[i] = Math.max(o, c) + 1 + (i % 7) * 0.1;
    b.low[i] = Math.min(o, c) - 1 - (i % 3) * 0.1;
    b.volume[i] = 10 + (i % 4);
    p = c;
  }
  return b;
}
const snapshot = (b: Bars) => [b.time, b.open, b.high, b.low, b.close, b.volume].map((a) => Array.from(a));

describe('ReplayEngine', () => {
  const base = m1(600); // 10 hours
  const m15 = resample(base, 60, 'M1', 'M15');
  const h1 = resample(base, 60, 'M1', 'H1');

  it('base timeframe: exactly the bars up to the replay index', () => {
    const e = new ReplayEngine('X', base, 60, 100);
    const v = e.viewFor(base);
    expect(v.count).toBe(101);
    expect(v.time[100]).toBe(base.time[100]);
    expect(e.viewFor(base)).toBe(v); // cached per step
    e.setIndex(101);
    expect(e.viewFor(base)).not.toBe(v);
  });

  it('higher timeframe: last candle is partial and nothing after the cutoff leaks in', () => {
    const idx = 100; // 01:40 -> inside the 01:30 M15 bar and the 01:00 H1 bar
    const e = new ReplayEngine('X', base, 60, idx);
    for (const [src, secs] of [[m15, 900], [h1, 3600]] as const) {
      const before = snapshot(src);
      const v = e.viewFor(src);
      const bucket = Math.floor(base.time[idx] / secs) * secs;
      expect(v.count).toBe(src.time.indexOf(bucket) + 1);
      expect(v.time[v.count - 1]).toBe(bucket);
      const first = base.time.indexOf(bucket);
      const agg = aggregate(base, first, idx);
      const k = v.count - 1;
      expect([v.open[k], v.high[k], v.low[k], v.close[k], v.volume[k]]).toEqual([base.open[first], agg.high, agg.low, base.close[idx], agg.volume]);
      // the real (complete) bar has seen later data, the view must not
      expect(src.close[k]).not.toBe(v.close[k]);
      // completed bars before it are untouched, backend arrays are never written
      for (let i = 0; i < k; i++) expect(v.close[i]).toBe(src.close[i]);
      expect(snapshot(src)).toEqual(before);
      // max high of everything visible never exceeds the base data up to idx
      let maxBase = -Infinity;
      for (let i = 0; i <= idx; i++) maxBase = Math.max(maxBase, base.high[i]);
      let maxView = -Infinity;
      for (let i = 0; i < v.count; i++) maxView = Math.max(maxView, v.high[i]);
      expect(maxView).toBe(maxBase);
    }
  });

  it('stepping forward and back re-patches the newest slot and restores completed bars', () => {
    const e = new ReplayEngine('X', base, 60, 100);
    e.viewFor(m15);
    for (let i = 101; i <= 140; i++) {
      e.setIndex(i);
      const v = e.viewFor(m15);
      const k = v.count - 1;
      const first = base.time.indexOf(v.time[k]);
      const agg = aggregate(base, first, i);
      expect(v.high[k]).toBe(agg.high);
      expect(v.close[k]).toBe(base.close[i]);
      if (k > 0) expect(v.close[k - 1]).toBe(m15.close[k - 1]);
    }
    e.setIndex(103);
    const v = e.viewFor(m15);
    const k = v.count - 1;
    expect(v.close[k]).toBe(base.close[103]);
    // the bar that was partial before is complete again once it is behind the cutoff
    e.setIndex(200);
    const w = e.viewFor(m15);
    for (let i = 0; i < w.count - 1; i++) expect(w.close[i]).toBe(m15.close[i]);
  });

  it('a complete bucket equals the resampled bar', () => {
    const e = new ReplayEngine('X', base, 60, 119); // 01:59, last minute of the 01:00 hour
    const v = e.viewFor(h1);
    const k = v.count - 1;
    expect([v.open[k], v.high[k], v.low[k], v.close[k], v.volume[k]]).toEqual([h1.open[k], h1.high[k], h1.low[k], h1.close[k], h1.volume[k]]);
  });

  it('step targets: base step, unit step completes the bucket, back goes to the previous bucket end', () => {
    const e = new ReplayEngine('X', base, 60, 100);
    expect(e.stepTarget(60, 1)).toBe(101);
    expect(e.stepTarget(60, -1)).toBe(99);
    expect(base.time[e.stepTarget(900, 1)]).toBe(Date.UTC(2026, 9, 5, 1, 44) / 1000); // end of the 01:30 bucket
    expect(base.time[e.stepTarget(900, 1, 2)]).toBe(Date.UTC(2026, 9, 5, 1, 59) / 1000);
    expect(base.time[e.stepTarget(900, -1)]).toBe(Date.UTC(2026, 9, 5, 1, 29) / 1000);
    e.setIndex(0);
    expect(e.stepTarget(60, -1)).toBe(0);
    e.setIndex(599);
    expect(e.stepTarget(900, 1)).toBe(599);
  });

  it('indicators see truncated data through replayTruncate and the compute context', async () => {
    const e = new ReplayEngine('X', base, 60, 150);
    expect(replayTruncate('X', h1)).toBe(h1);
    setActiveReplay(e);
    try {
      expect(getActiveReplay()).toBe(e);
      expect(replayTruncate('Y', h1)).toBe(h1);
      const cut = replayTruncate('X', h1);
      expect(cut.count).toBeLessThan(h1.count);
      expect(replayTruncate('X', h1)).toBe(cut); // same object for the same step
      const info = { id: 'd', symbol: 'X', baseTfSeconds: 60, baseTimeframe: 'M1' };
      const backend = { listDatasets: () => [info], getBars: async (_: string, tf: string) => (tf === 'H1' ? h1 : tf === 'M15' ? m15 : base) };
      const pane = { symbol: () => 'X', datasetId: () => 'd', timeframe: () => 'M15' };
      const ctx = makeComputeContext(pane as never, backend as never);
      const hb = await ctx.getBars('H1');
      expect(hb.count).toBe(cut.count);
      expect(hb.time[hb.count - 1]).toBe(Math.floor(base.time[150] / 3600) * 3600);
      const mb = await ctx.getBars('M1');
      expect(mb.count).toBe(151);
      expect(Math.max(...mb.high)).toBe(Math.max(...base.high.subarray(0, 151)));
    } finally {
      setActiveReplay(null);
    }
  });
});
