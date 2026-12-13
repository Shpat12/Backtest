import { describe, expect, it, vi } from 'vitest';
import type { Bars, ChartPaneHandle, DataBackend, DatasetInfo } from '../types';
import { ComputeSlot, getComputed, makeComputeContext, normalizeOutput, requestCompute } from './compute';
import type { ComputeState } from './compute';
import { createInstance, normalizeInstance } from './instance';
import type { ComputeContext, IndicatorDef } from './types';

function bars(n = 5): Bars {
  const f = (v: number) => Float64Array.from({ length: n }, () => v);
  return { count: n, time: Float64Array.from({ length: n }, (_, i) => i * 60), open: f(1), high: f(2), low: f(0), close: f(1), volume: f(1) };
}
const CTX: ComputeContext = { symbol: 'X', tf: 'M1', baseTimeframe: 'M1', getBars: () => Promise.reject(new Error('n/a')) };

function def(compute: IndicatorDef['compute'], extra: Partial<IndicatorDef> = {}): IndicatorDef {
  return { id: 'd', name: 'D', shortName: 'D', group: 'G', overlay: true, inputs: [], plots: [], compute, ...extra };
}
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('normalizeOutput', () => {
  it('accepts a plain plot record and an IndicatorResult', () => {
    const p = { a: new Float64Array(3) };
    expect(normalizeOutput(p)).toEqual({ plots: p, graphics: null });
    const r = normalizeOutput({ kind: 'result', plots: p, graphics: { boxes: [{ t1: 0, t2: 1, p1: 0, p2: 1 }] } });
    expect(r.plots).toBe(p);
    expect(r.graphics?.boxes.length).toBe(1);
    expect(normalizeOutput({ kind: 'result', graphics: {} }).graphics).toBeNull();
  });
  it('a plot literally named "kind" is not mistaken for a result', () => {
    const o = { kind: new Float64Array(2) };
    expect(normalizeOutput(o).plots).toBe(o);
  });
});

describe('result cache', () => {
  it('computes once per (bars, key) and reuses sync + async results', async () => {
    const compute = vi.fn(() => ({ a: new Float64Array(1) }));
    const d = def(compute);
    const b = bars();
    const r1 = getComputed(d, b, {}, 'k', CTX);
    expect(getComputed(d, b, {}, 'k', CTX)).toBe(r1);
    getComputed(d, b, {}, 'k2', CTX);
    getComputed(d, bars(), {}, 'k', CTX);
    expect(compute).toHaveBeenCalledTimes(3);
    const ad = def(async () => ({ kind: 'result' as const, graphics: { markers: [{ time: 1, position: 'above' as const, shape: 'star' as const, color: '#fff' }] } }));
    const p = getComputed(ad, b, {}, 'ak', CTX);
    expect(p).toBeInstanceOf(Promise);
    await p;
    const again = getComputed(ad, b, {}, 'ak', CTX);
    expect(again).not.toBeInstanceOf(Promise); // promise replaced by its value
  });
  it('failed async compute is not cached', async () => {
    let n = 0;
    const d = def(async () => { n++; throw new Error('boom'); });
    const b = bars();
    await expect(getComputed(d, b, {}, 'k', CTX)).rejects.toThrow('boom');
    await expect(getComputed(d, b, {}, 'k', CTX)).rejects.toThrow('boom');
    expect(n).toBe(2);
  });
});

describe('requestCompute: async + stale handling', () => {
  it('reports pending then delivers the late result', async () => {
    const dfr = deferred<{ a: Float64Array }>();
    const d = def(() => dfr.promise);
    const slot = new ComputeSlot();
    const got: ComputeState[] = [];
    const st = requestCompute(slot, d, bars(), {}, 'k', CTX, () => false, (s) => got.push(s));
    expect(st.state).toBe('pending');
    // asking again for the same thing does not start a second computation
    expect(requestCompute(slot, d, slot.pendingBars!, {}, 'k', CTX, () => false, (s) => got.push(s)).state).toBe('pending');
    dfr.resolve({ a: new Float64Array(2) });
    await flush();
    expect(got.length).toBe(1);
    expect(got[0].state).toBe('ready');
  });
  it('drops the result of a request superseded by new inputs', async () => {
    const d1 = deferred<{ a: Float64Array }>();
    const d2 = deferred<{ a: Float64Array }>();
    const q = [d1, d2];
    const d = def(() => q.shift()!.promise);
    const slot = new ComputeSlot();
    const b = bars();
    const got: string[] = [];
    requestCompute(slot, d, b, { x: 1 }, 'k1', CTX, () => false, (s) => got.push('old:' + s.state));
    requestCompute(slot, d, b, { x: 2 }, 'k2', CTX, () => false, (s) => got.push('new:' + s.state));
    d2.resolve({ a: new Float64Array(1) });
    d1.resolve({ a: new Float64Array(1) }); // late, stale
    await flush();
    expect(got).toEqual(['new:ready']);
  });
  it('drops results when the pane moved on (symbol / timeframe changed => isStale)', async () => {
    const dfr = deferred<{ a: Float64Array }>();
    const d = def(() => dfr.promise);
    let stale = false;
    const got: string[] = [];
    requestCompute(new ComputeSlot(), d, bars(), {}, 'k', CTX, () => stale, (s) => got.push(s.state));
    stale = true;
    dfr.resolve({ a: new Float64Array(1) });
    await flush();
    expect(got).toEqual([]);
    // ...but a stale rejection is dropped too
    const rej = deferred<{ a: Float64Array }>();
    requestCompute(new ComputeSlot(), def(() => rej.promise), bars(), {}, 'k', CTX, () => true, (s) => got.push(s.state));
    rej.reject(new Error('x'));
    await flush();
    expect(got).toEqual([]);
  });
  it('cancel() invalidates the in-flight request', async () => {
    const dfr = deferred<{ a: Float64Array }>();
    const slot = new ComputeSlot();
    const got: string[] = [];
    requestCompute(slot, def(() => dfr.promise), bars(), {}, 'k', CTX, () => false, (s) => got.push(s.state));
    slot.cancel();
    dfr.resolve({ a: new Float64Array(1) });
    await flush();
    expect(got).toEqual([]);
  });
  it('surfaces sync throws and async rejections as errors', async () => {
    const slot = new ComputeSlot();
    const s1 = requestCompute(slot, def(() => { throw new Error('sync boom'); }), bars(), {}, 'k', CTX, () => false, () => {});
    expect(s1).toEqual({ state: 'error', error: 'sync boom' });
    const got: ComputeState[] = [];
    const s2 = requestCompute(slot, def(async () => { throw new Error('async boom'); }), bars(), {}, 'k', CTX, () => false, (s) => got.push(s));
    expect(s2.state).toBe('pending');
    await flush();
    expect(got).toEqual([{ state: 'error', error: 'async boom' }]);
  });
  it('returns sync results immediately', () => {
    const st = requestCompute(new ComputeSlot(), def(() => ({ a: new Float64Array(1) })), bars(), {}, 'k', CTX, () => false, () => {});
    expect(st.state).toBe('ready');
  });
});

describe('compute context', () => {
  const info = { id: 'ds', symbol: 'NQ', baseTfSeconds: 300, baseTimeframe: 'M5' } as DatasetInfo;
  const getBars = vi.fn(async () => bars());
  const backend = { listDatasets: () => [info], getBars } as unknown as DataBackend;
  const pane = (id: string | null) => ({ datasetId: () => id, symbol: () => 'NQ', timeframe: () => 'H1' }) as unknown as ChartPaneHandle;
  it('exposes symbol / tf / base timeframe and forwards getBars', async () => {
    const ctx = makeComputeContext(pane('ds'), backend);
    expect(ctx).toMatchObject({ symbol: 'NQ', tf: 'H1', baseTimeframe: 'M5' });
    await ctx.getBars('D1');
    expect(getBars).toHaveBeenCalledWith('ds', 'D1');
  });
  it('rejects clearly for a timeframe below the base and when no dataset is loaded', async () => {
    const ctx = makeComputeContext(pane('ds'), backend);
    await expect(ctx.getBars('M1')).rejects.toThrow(/below the data's base timeframe M5/);
    await expect(ctx.getBars('M3')).rejects.toThrow(/below/);
    await expect(makeComputeContext(pane(null), backend).getBars('D1')).rejects.toThrow(/no dataset/);
  });
});

describe('instance groups', () => {
  const d = def(() => ({}), { graphicsGroups: [{ id: 'fvg', title: 'FVG' }, { id: 'ob', title: 'OB', visible: false }] });
  it('persists known boolean group overrides only', () => {
    const i = normalizeInstance({ defId: 'd', groups: { fvg: false, nope: true, ob: 'x' as never } }, d);
    expect(i.groups).toEqual({ fvg: false });
    expect(createInstance(d).groups).toBeUndefined();
  });
});
