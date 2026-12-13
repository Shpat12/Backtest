import { describe, expect, it } from 'vitest';
import { defaultFibLevels, defaultFibStyle, fibLabel, fibLevelPrice, sortedEnabled, FIB_SLOTS } from './fib';

describe('fib defaults', () => {
  it('has 24 slots, first 7 enabled with TradingView values', () => {
    const l = defaultFibLevels();
    expect(l.length).toBe(FIB_SLOTS);
    expect(l.filter((x) => x.on).map((x) => x.value)).toEqual([0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]);
    expect(l.slice(7, 12).map((x) => x.value)).toEqual([1.618, 2.618, 3.618, 4.236, 1.272]);
    expect(l[23].value).toBe(4.764);
    expect(defaultFibStyle().levels.every((x) => /^#/.test(x.color))).toBe(true);
  });
});

describe('fibLevelPrice', () => {
  it('level 0 at point 2, level 1 at point 1', () => {
    expect(fibLevelPrice(100, 200, 0)).toBe(200);
    expect(fibLevelPrice(100, 200, 1)).toBe(100);
    expect(fibLevelPrice(100, 200, 0.5)).toBe(150);
    expect(fibLevelPrice(100, 200, 1.618)).toBeCloseTo(38.2, 6);
  });
  it('reverse swaps the anchors', () => {
    expect(fibLevelPrice(100, 200, 0, true)).toBe(100);
    expect(fibLevelPrice(100, 200, 1, true)).toBe(200);
    expect(fibLevelPrice(100, 200, 0.25, true)).toBe(125);
  });
  it('log scale interpolates ln(price)', () => {
    expect(fibLevelPrice(100, 400, 0.5, false, true)).toBeCloseTo(200, 9);
    expect(fibLevelPrice(100, 400, 0, false, true)).toBeCloseTo(400, 9);
    expect(fibLevelPrice(100, 400, 1, false, true)).toBeCloseTo(100, 9);
    expect(fibLevelPrice(100, 400, 0.5, true, true)).toBeCloseTo(200, 9);
    // linear would be 250
    expect(fibLevelPrice(100, 400, 0.5)).toBe(250);
  });
  it('log falls back to linear for non-positive prices', () => {
    expect(fibLevelPrice(-10, 10, 0.5, false, true)).toBe(0);
  });
});

describe('labels and ordering', () => {
  it('formats values, percents and prices', () => {
    expect(fibLabel(0.618, 'values', null)).toBe('0.618');
    expect(fibLabel(0.618, 'percents', null)).toBe('61.8%');
    expect(fibLabel(1, 'values', '1.08500')).toBe('1 (1.08500)');
    expect(fibLabel(0.236, 'percents', '2')).toBe('23.6% (2)');
  });
  it('sortedEnabled orders enabled levels by value', () => {
    const l = defaultFibLevels();
    l[0].value = 0.9; // slot 0 now 0.9
    l[7].on = true; // 1.618
    const out = new Int32Array(FIB_SLOTS);
    const n = sortedEnabled(l, out);
    expect(n).toBe(8);
    const vals = Array.from(out.subarray(0, n)).map((i) => l[i].value);
    expect(vals).toEqual([...vals].sort((a, b) => a - b));
  });
});
