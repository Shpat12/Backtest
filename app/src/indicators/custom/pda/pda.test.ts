import { describe, expect, it } from 'vitest';
import { Bars4, KINDS, SIDES, SUBS, TFS, Toucher, fib, pdArrays } from './core';
import { defs } from './index';
import { synthMarket } from './testutil';

describe('pd arrays (synthetic data)', () => {
  const M = synthMarket();

  it('produces well formed rows for the higher time frames', () => {
    const t = pdArrays(M, ['1h', '4h', 'D']);
    expect(t.n).toBeGreaterThan(20);
    for (let i = 0; i < t.n; i++) {
      expect(KINDS[t.kind[i]]).toBeDefined();
      expect(TFS[t.tf[i]]).toBeDefined();
      expect(SIDES[t.side[i]]).toBeDefined();
      expect(SUBS[t.sub[i]]).toBeDefined();
      expect(Number.isFinite(t.price[i])).toBe(true);
      if (!Number.isNaN(t.touched[i])) expect(t.touched[i]).toBeGreaterThanOrEqual(t.formed[i]);
    }
  });

  it('is deterministic', () => {
    const a = pdArrays(M, ['15m', '1h']);
    const b = pdArrays(M, ['15m', '1h']);
    expect(Array.from(a.price)).toEqual(Array.from(b.price));
    expect(Array.from(a.formed)).toEqual(Array.from(b.formed));
  });

  it('fib setups are ordered in time', () => {
    const F = fib(M, new Bars4(M), 15, 0.05);
    for (const f of F) {
      expect(f.confirmTime).toBeGreaterThanOrEqual(f.extremeTime);
      expect(f.extremeTime).toBeGreaterThanOrEqual(f.pushStartTime);
    }
  });

  it('first-touch structure equals a brute-force scan', () => {
    const T = new Toucher(M);
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let q = 0; q < 300; q++) {
      const st = Math.floor(rnd() * M.n);
      const up = rnd() < 0.5;
      const x = (up ? M.h[st] : M.l[st]) + (rnd() - 0.5) * 100;
      let ref = -1;
      for (let i = st; i < M.n; i++) if (up ? M.h[i] >= x : M.l[i] <= x) { ref = i; break; }
      expect(T.first(st, x, up)).toBe(ref);
    }
  });
});

describe('indicator def', () => {
  it('draws boxes/lines/fib into declared groups', async () => {
    const M = synthMarket();
    const n = M.n;
    const bars = { count: n, time: M.ts, open: M.o, high: M.h, low: M.l, close: M.c, volume: new Float64Array(n) };
    const def = defs[0];
    const ctx = { symbol: 'NQ', tf: 'M1', baseTimeframe: 'M1', getBars: async () => bars } as any;
    const inp: any = Object.fromEntries(def.inputs.map((i) => [i.id, i.default]));
    const r: any = await def.compute(bars as any, { ...inp, fibMode: 'both', tf_15m: true }, ctx);
    const ids = new Set(def.graphicsGroups!.map((g) => g.id));
    const g = r.graphics;
    expect(g.boxes.length + g.lines.length).toBeGreaterThan(10);
    for (const o of [...g.boxes, ...g.lines]) expect(ids.has(o.group)).toBe(true);
    expect(g.boxes.every((b: any) => b.extendRight)).toBe(true);
    const r2: any = await def.compute(bars as any, { ...inp, style: 'lines', showTouched: true, maxObjects: 1000 }, ctx);
    expect(r2.graphics.labels.length).toBe(1);
  });
});
