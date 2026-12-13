import { describe, expect, it } from 'vitest';
import type { Bars } from '../types';
import { computeAvwap, getAvwap, hasVolume, sourcePrice } from './vwap';

function mk(rows: [number, number, number, number, number][]): Bars {
  const n = rows.length;
  const b: Bars = {
    count: n,
    time: new Float64Array(n),
    open: new Float64Array(n),
    high: new Float64Array(n),
    low: new Float64Array(n),
    close: new Float64Array(n),
    volume: new Float64Array(n),
  };
  rows.forEach(([o, h, l, c, v], i) => {
    b.time[i] = i * 60;
    b.open[i] = o;
    b.high[i] = h;
    b.low[i] = l;
    b.close[i] = c;
    b.volume[i] = v;
  });
  return b;
}

// typical prices: 10, 20, 30
const bars = mk([
  [10, 12, 8, 10, 1],
  [20, 22, 18, 20, 2],
  [30, 32, 28, 30, 3],
]);

describe('avwap', () => {
  it('cumulative volume-weighted mean from the anchor', () => {
    const r = computeAvwap(bars, 0, 'hlc3', false);
    expect(r.start).toBe(0);
    expect(Array.from(r.vwap)).toEqual([10, (10 + 40) / 3, (10 + 40 + 90) / 6]);
    const r1 = computeAvwap(bars, 1, 'hlc3', false);
    expect(r1.start).toBe(1);
    expect(Array.from(r1.vwap)).toEqual([20, (40 + 90) / 5]);
  });
  it('uses weight 1 when there is no volume', () => {
    const nv = mk([[1, 1, 1, 10, 0], [1, 1, 1, 20, 0], [1, 1, 1, 30, 0]]);
    expect(hasVolume(nv)).toBe(false);
    expect(Array.from(computeAvwap(nv, 0, 'close', false).vwap)).toEqual([10, 15, 20]);
  });
  it('sources', () => {
    expect(sourcePrice(bars, 0, 'close')).toBe(10);
    expect(sourcePrice(bars, 0, 'ohlc4')).toBe((10 + 12 + 8 + 10) / 4);
    expect(sourcePrice(bars, 0, 'hlc3')).toBe(10);
  });
  it('standard deviation is volume weighted', () => {
    const r = computeAvwap(bars, 0, 'hlc3', true);
    expect(r.sd![0]).toBe(0);
    // prices 10 (w1), 20 (w2): mean 50/3, var = (100 + 800)/3 - (50/3)^2
    const mean = 50 / 3;
    expect(r.sd![1]).toBeCloseTo(Math.sqrt(900 / 3 - mean * mean), 9);
  });
  it('clamps the anchor', () => {
    expect(computeAvwap(bars, -5, 'close', false).start).toBe(0);
    expect(computeAvwap(bars, 99, 'close', false).start).toBe(2);
  });
  it('caches per bars object / anchor / source and upgrades to bands', () => {
    const a = getAvwap(bars, 1, 'hlc3', false);
    expect(getAvwap(bars, 1, 'hlc3', false)).toBe(a);
    expect(getAvwap(bars, 1, 'close', false)).not.toBe(a);
    const withSd = getAvwap(bars, 1, 'hlc3', true);
    expect(withSd.sd).not.toBeNull();
    expect(getAvwap(bars, 1, 'hlc3', false)).toBe(withSd); // keeps the richer entry
    const other = mk([[1, 1, 1, 1, 1], [1, 1, 1, 1, 1]]);
    expect(getAvwap(other, 1, 'hlc3', false)).not.toBe(withSd);
  });
});
