import { describe, expect, it } from 'vitest';
import type { Bars } from '../types';
import type { ComputeContext } from './types';
import { adx, bollinger, donchian, macd, obv, rsi, stochastic, vwap, vwma, BUILTINS } from './builtins';
import { atr, ema, highest, lowest, rma, sma, source, stdev, trueRange, wma } from './math';
import { createInstance, legendTitle, normalizeInputs, normalizeInstance } from './instance';
import { formatValue, valueAtTime, windowPoints } from './slice';
import { getIndicator, listIndicators, registerIndicator, unregisterIndicator } from './registry';

function mk(o: { time?: number[]; open?: number[]; high: number[]; low: number[]; close: number[]; volume?: number[] }): Bars {
  const n = o.close.length;
  return {
    count: n,
    time: Float64Array.from(o.time ?? o.close.map((_, i) => 1_000_000 + i * 60)),
    open: Float64Array.from(o.open ?? o.close),
    high: Float64Array.from(o.high),
    low: Float64Array.from(o.low),
    close: Float64Array.from(o.close),
    volume: Float64Array.from(o.volume ?? o.close.map(() => 1)),
  };
}
const CTX: ComputeContext = { symbol: 'T', tf: 'M1', baseTimeframe: 'M1', getBars: () => Promise.reject(new Error('n/a')) };
const flat = (c: number[]) => mk({ high: c, low: c, close: c });
const arr = (a: Float64Array) => Array.from(a);
function close(a: ArrayLike<number>, b: (number | null)[], eps = 1e-9) {
  expect(a.length).toBeGreaterThanOrEqual(b.length);
  b.forEach((e, i) => {
    if (e === null) expect(a[i]).toBeNaN();
    else expect(a[i]).toBeCloseTo(e, -Math.log10(eps));
  });
}

describe('moving averages', () => {
  it('sma', () => close(sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]));
  it('sma len 1 = source', () => close(sma([5, 6, 7], 1), [5, 6, 7]));
  it('sma is NaN-safe: a NaN poisons only the windows containing it', () => {
    close(sma([1, NaN, 3, 4, 5, 6], 2), [null, null, null, 3.5, 4.5, 5.5]);
  });
  it('ema seeds with sma(len) (Pine)', () => close(ema([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]));
  it('ema generic', () => {
    // alpha = 2/(3+1) = .5; seed 2 at idx 2
    close(ema([1, 2, 3, 5, 5], 3), [null, null, 2, 3.5, 4.25]);
  });
  it('ema skips a leading NaN prefix (indicator on indicator)', () => {
    close(ema([NaN, NaN, 1, 2, 3, 5], 3), [null, null, null, null, 2, 3.5]);
  });
  it('rma alpha 1/len seeded with sma', () => {
    // len 2: seed (1+3)/2=2, then 2 + (5-2)/2 = 3.5
    close(rma([1, 3, 5], 2), [null, 2, 3.5]);
  });
  it('wma', () => {
    // (1*1+2*2+3*3)/6, (2*1+3*2+4*3)/6
    close(wma([1, 2, 3, 4], 3), [null, null, 14 / 6, 20 / 6]);
  });
  it('wma long series matches brute force', () => {
    const x = Array.from({ length: 5000 }, (_, i) => Math.sin(i / 7) * 10 + 50);
    const out = wma(x, 10);
    for (const i of [9, 100, 2047, 2048, 4999]) {
      let w = 0;
      for (let k = 0; k < 10; k++) w += (k + 1) * x[i - 9 + k];
      expect(out[i]).toBeCloseTo(w / 55, 9);
    }
  });
  it('vwma', () => close(vwma([10, 20, 30], [1, 1, 2], 2, 3), [null, 15, (20 + 60) / 3]));
});

describe('rolling stats', () => {
  it('stdev is population (biased)', () => close(stdev([1, 2, 3], 3), [null, null, Math.sqrt(2 / 3)]));
  it('stdev of constant is 0 and never NaN', () => close(stdev([5, 5, 5, 5], 2), [null, 0, 0, 0]));
  it('highest / lowest', () => {
    close(highest([1, 3, 2, 5, 4, 1], 3), [null, null, 3, 5, 5, 5]);
    close(lowest([4, 3, 2, 5, 4, 1], 3), [null, null, 2, 2, 2, 1]);
  });
  it('rolling matches brute force on random data', () => {
    let s = 1;
    const r = () => ((s = (s * 16807) % 2147483647) / 2147483647) * 100;
    const x = Array.from({ length: 3000 }, r);
    const hi = highest(x, 17);
    const lo = lowest(x, 17);
    for (let i = 16; i < 3000; i += 37) {
      const w = x.slice(i - 16, i + 1);
      expect(hi[i]).toBe(Math.max(...w));
      expect(lo[i]).toBe(Math.min(...w));
    }
  });
  it('numerically stable over 1M bars of large prices', () => {
    const n = 1_000_000;
    const x = new Float64Array(n);
    for (let i = 0; i < n; i++) x[i] = 60000 + Math.sin(i / 50) * 100;
    const m = sma(x, 20);
    let s = 0;
    for (let k = 0; k < 20; k++) s += x[n - 1 - k];
    expect(m[n - 1]).toBeCloseTo(s / 20, 6);
  });
});

describe('true range / ATR', () => {
  const b = mk({ high: [10, 12, 11, 15], low: [8, 9, 9, 10], close: [9, 11, 10, 14] });
  it('tr: first bar = high-low, then max of the three', () => {
    close(trueRange(b), [2, 3, 2, 5]);
  });
  it('atr = rma(tr)', () => close(atr(b, 2), [null, 2.5, 2.25, 3.625]));
});

describe('bollinger', () => {
  it('constant series collapses the bands', () => {
    const r = bollinger([2, 2, 2, 2], 3, 2, 4);
    close(r.upper, [null, null, 2, 2]);
    close(r.lower, [null, null, 2, 2]);
  });
  it('basis +/- mult*stdev', () => {
    const r = bollinger([1, 2, 3], 3, 2, 3);
    const sd = Math.sqrt(2 / 3);
    close(r.basis, [null, null, 2]);
    close(r.upper, [null, null, 2 + 2 * sd]);
    close(r.lower, [null, null, 2 - 2 * sd]);
  });
});

describe('donchian', () => {
  it('channel and basis', () => {
    const b = mk({ high: [5, 7, 6, 4], low: [3, 4, 2, 1], close: [4, 5, 3, 2] });
    const r = donchian(b, 3);
    close(r.upper, [null, null, 7, 7]);
    close(r.lower, [null, null, 2, 1]);
    close(r.basis, [null, null, 4.5, 4]);
  });
});

describe('RSI (Wilder)', () => {
  // classic textbook series (StockCharts RSI example), 14 periods
  const closes = [44.3389, 44.0902, 44.1497, 43.6124, 44.3278, 44.8264, 45.0955, 45.4245, 45.8433, 46.0826, 45.8931, 46.0328, 45.6140, 46.2820, 46.2820, 46.0028, 46.0328, 46.4116, 46.2222, 45.6439, 46.2122, 46.2521, 45.7137, 46.4515, 45.7835, 45.3548, 44.0288, 44.1783, 44.2181, 44.5672, 43.4205, 42.6628, 43.1314];
  const r = rsi(closes, 14, closes.length);
  it('is undefined for the first 14 bars', () => {
    for (let i = 0; i < 14; i++) expect(r[i]).toBeNaN();
  });
  it('matches published values', () => {
    expect(r[14]).toBeCloseTo(70.53, 1);
    expect(r[15]).toBeCloseTo(66.32, 1);
    expect(r[16]).toBeCloseTo(66.55, 1);
    expect(r[17]).toBeCloseTo(69.41, 1);
    expect(r[18]).toBeCloseTo(66.36, 1);
    expect(r[19]).toBeCloseTo(57.97, 1);
  });
  it('all-up = 100, all-down = 0', () => {
    expect(rsi([1, 2, 3, 4, 5], 3, 5)[4]).toBe(100);
    expect(rsi([5, 4, 3, 2, 1], 3, 5)[4]).toBe(0);
  });
});

describe('MACD', () => {
  const closes = Array.from({ length: 80 }, (_, i) => 100 + Math.sin(i / 5) * 5 + i * 0.1);
  const r = macd(closes, 12, 26, 9, closes.length);
  const e12 = ema(closes, 12);
  const e26 = ema(closes, 26);
  it('macd = ema12 - ema26', () => {
    for (let i = 0; i < 25; i++) expect(r.macd[i]).toBeNaN();
    for (let i = 25; i < 80; i++) expect(r.macd[i]).toBeCloseTo(e12[i] - e26[i], 12);
  });
  it('signal = ema9(macd), first at 25+8', () => {
    expect(r.signal[32]).toBeNaN();
    const seed = r.macd.slice(25, 34).reduce((a, b) => a + b, 0) / 9;
    expect(r.signal[33]).toBeCloseTo(seed, 12);
    expect(r.signal[34]).toBeCloseTo(0.2 * r.macd[34] + 0.8 * seed, 12);
  });
  it('hist = macd - signal', () => {
    for (let i = 33; i < 80; i++) expect(r.hist[i]).toBeCloseTo(r.macd[i] - r.signal[i], 12);
    expect(r.hist[32]).toBeNaN();
  });
});

describe('stochastic', () => {
  const b = mk({ high: [10, 12, 14, 13, 15], low: [8, 9, 10, 9, 11], close: [9, 11, 13, 10, 15] });
  it('%K raw, smoothing 1', () => {
    const r = stochastic(b, 3, 1, 2);
    // i=2: hh 14 ll 8 -> (13-8)/6 ; i=3: hh14 ll9 -> (10-9)/5 ; i=4: hh15 ll9 -> (15-9)/6
    close(r.k, [null, null, (100 * 5) / 6, 20, 100]);
    close(r.d, [null, null, null, ((100 * 5) / 6 + 20) / 2, 60]);
  });
  it('smoothing', () => {
    const r = stochastic(b, 3, 2, 1);
    close(r.k, [null, null, null, ((100 * 5) / 6 + 20) / 2, 60]);
  });
});

describe('ADX / DMI', () => {
  it('perfect uptrend: +DI high, -DI 0, ADX 100', () => {
    const n = 60;
    const b = mk({ high: Array.from({ length: n }, (_, i) => i + 1), low: Array.from({ length: n }, (_, i) => i), close: Array.from({ length: n }, (_, i) => i + 0.5) });
    const r = adx(b, 14, 14);
    // first bar's TR is high-low (1, not 1.5) and is part of the Wilder seed: 66.67 within 0.1
    expect(r.plus[n - 1]).toBeCloseTo(66.67, 0);
    expect(r.minus[n - 1]).toBeCloseTo(0, 9);
    expect(r.adx[n - 1]).toBeCloseTo(100, 6);
    expect(r.adx[20]).toBeNaN(); // needs diLen + adxLen - 1 bars
  });
});

describe('OBV / VWAP', () => {
  it('obv', () => {
    const b = mk({ high: [1, 2, 3, 4, 5], low: [1, 2, 3, 4, 5], close: [10, 11, 11, 10, 12], volume: [5, 7, 3, 4, 9] });
    close(obv(b), [0, 7, 7, 3, 12]);
  });
  it('vwap resets each UTC day', () => {
    const day = 86400;
    const b = mk({
      time: [0, 60, day, day + 60],
      high: [10, 20, 30, 50],
      low: [10, 20, 30, 50],
      close: [10, 20, 30, 50],
      volume: [1, 3, 2, 2],
    });
    const r = vwap(b, source(b, 'close'), 1);
    close(r.vwap, [10, (10 + 60) / 4, 30, 40]);
    // second day bands: mean 40, var = (2*900+2*2500)/4 - 1600 = 100
    expect(r.upper[3]).toBeCloseTo(50, 9);
    expect(r.lower[3]).toBeCloseTo(30, 9);
  });
  it('vwap without volume falls back to equal weights', () => {
    const b = mk({ high: [1, 3], low: [1, 3], close: [1, 3], volume: [0, 0] });
    close(vwap(b, b.close, 1).vwap, [1, 2]);
  });
});

describe('sources', () => {
  const b = mk({ open: [1], high: [4], low: [2], close: [3] });
  it('hl2 hlc3 ohlc4', () => {
    expect(source(b, 'hl2')[0]).toBe(3);
    expect(source(b, 'hlc3')[0]).toBe(3);
    expect(source(b, 'ohlc4')[0]).toBe(2.5);
    expect(source(b, 'close')).toBe(b.close);
  });
});

describe('definitions', () => {
  it('every built-in computes finite-or-NaN arrays of bars.count for all its plots', () => {
    const n = 300;
    const c = Array.from({ length: n }, (_, i) => 100 + Math.sin(i / 9) * 8 + i * 0.05);
    const b = mk({ high: c.map((x) => x + 1), low: c.map((x) => x - 1), close: c, volume: c.map((_, i) => 100 + (i % 7)) });
    expect(BUILTINS.length).toBeGreaterThanOrEqual(10);
    for (const d of BUILTINS) {
      const inst = createInstance(d);
      const res = d.compute(b, inst.inputs, CTX) as Record<string, Float64Array>;
      for (const p of d.plots) {
        expect(res[p.id], `${d.id}.${p.id}`).toBeInstanceOf(Float64Array);
        expect(res[p.id].length).toBeGreaterThanOrEqual(n);
        let finite = 0;
        for (let i = 0; i < n; i++) {
          const v = res[p.id][i];
          expect(v === Infinity || v === -Infinity).toBe(false);
          if (v === v) finite++;
        }
        expect(finite, `${d.id}.${p.id} has values`).toBeGreaterThan(n / 2);
      }
      for (const f of d.fills ?? []) {
        expect(d.plots.some((p) => p.id === f.from)).toBe(true);
        expect(d.plots.some((p) => p.id === f.to)).toBe(true);
      }
    }
  });
  it('runtime registration incl. async compute', async () => {
    registerIndicator({
      id: 'py_test', name: 'Py test', shortName: 'PY', group: 'Scripts', overlay: false,
      inputs: [], plots: [{ id: 'a', title: 'a', type: 'line', color: '#fff', lineWidth: 1, lineStyle: 'solid' }],
      compute: async (b) => ({ a: new Float64Array(b.count).fill(1) }),
    });
    const d = getIndicator('py_test')!;
    expect(listIndicators().includes(d)).toBe(true);
    const r = (await d.compute(flat([1, 2]), {}, CTX)) as Record<string, Float64Array>;
    expect(arr(r.a).slice(0, 2)).toEqual([1, 1]);
    unregisterIndicator('py_test');
    expect(getIndicator('py_test')).toBeUndefined();
  });
  it('input normalization clamps and rounds', () => {
    const d = getIndicator('sma')!;
    expect(normalizeInputs(d, { length: 0, source: 'close' }).length).toBe(1);
    expect(normalizeInputs(d, { length: 12.6, source: 'close' }).length).toBe(13);
    expect(normalizeInputs(d, { length: 'x' as unknown as number }).length).toBe(9);
  });
  it('legend title lists inputs in schema order', () => {
    expect(legendTitle(getIndicator('rsi')!, createInstance(getIndicator('rsi')!))).toBe('RSI 14 close');
    expect(legendTitle(getIndicator('macd')!, createInstance(getIndicator('macd')!))).toBe('MACD 12 26 close 9');
  });
  it('normalizeInstance tolerates stale persisted data', () => {
    const d = getIndicator('bb')!;
    const i = normalizeInstance({ uid: 'x', defId: 'bb', inputs: { length: 30, bogus: 1 }, plots: { upper: { color: '#000' } as never } }, d);
    expect(i.inputs.length).toBe(30);
    expect(i.inputs.bogus).toBeUndefined();
    expect(i.plots.upper.color).toBe('#000');
    expect(i.plots.upper.lineWidth).toBe(1);
    expect(i.fills.fill.visible).toBe(true);
  });
});

describe('window slicing', () => {
  const full = Float64Array.from({ length: 100 }, (_, i) => (i < 5 ? NaN : i * 2));
  const times = Float64Array.from({ length: 100 }, (_, i) => 1000 + i * 60);
  it('maps window index i to full index ws+i with window times', () => {
    const ws = 40;
    const n = 20;
    const pts = windowPoints(times.subarray(ws, ws + n), full, ws, n);
    expect(pts.length).toBe(n);
    expect(pts[0]).toEqual({ time: times[40], value: 80 });
    expect(pts[19]).toEqual({ time: times[59], value: 118 });
  });
  it('NaN becomes whitespace {time}', () => {
    const pts = windowPoints(times.subarray(0, 10), full, 0, 10);
    expect(pts[0]).toEqual({ time: 1000 });
    expect(pts[4]).toEqual({ time: 1000 + 4 * 60 });
    expect('value' in pts[4]).toBe(false);
    expect(pts[5].value).toBe(10);
  });
  it('shifting the window re-slices the same full values (no recompute)', () => {
    const a = windowPoints(times.subarray(10, 40), full, 10, 30);
    const b = windowPoints(times.subarray(20, 50), full, 20, 30);
    // overlap [20, 40) agrees
    for (let t = 20; t < 40; t++) expect(a[t - 10]).toEqual(b[t - 20]);
  });
  it('histogram colors by sign', () => {
    const v = Float64Array.from([1, -1, NaN, 0]);
    const pts = windowPoints(times, v, 0, 4, { histogram: { pos: 'g', neg: 'r' } });
    expect(pts.map((p) => p.color)).toEqual(['g', 'r', undefined, 'g']);
  });
  it('valueAtTime finds the bar at/before the time; null = last bar', () => {
    expect(valueAtTime(times, 100, full, times[50] + 10)).toBe(100);
    expect(valueAtTime(times, 100, full, null)).toBe(198);
    expect(valueAtTime(times, 100, full, 5)).toBeNaN();
    expect(valueAtTime(times, 100, full, times[2])).toBeNaN();
  });
  it('formatValue', () => {
    expect(formatValue(56.2134, 'percent', 5)).toBe('56.21');
    expect(formatValue(1.23456789, 'price', 5)).toBe('1.23457');
    expect(formatValue(1_234_567, 'volume', 2)).toBe('1.23M');
    expect(formatValue(NaN, 'price', 2)).toBe('∅');
  });
});
