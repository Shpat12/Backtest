import { describe, expect, it } from 'vitest';
import { TimeMap, lowerIndex, typicalSpacing } from './coords';

const times = Float64Array.from([1000, 1900, 2800, 3700, 4600]); // 900s spacing
const tm = new TimeMap(times, 5);

describe('TimeMap', () => {
  it('spacing is the median gap', () => {
    expect(typicalSpacing(times, 5)).toBe(900);
    expect(typicalSpacing(Float64Array.from([0, 60, 120, 180, 4000]), 5)).toBe(60);
  });
  it('exact bars map to integer logicals', () => {
    for (let i = 0; i < 5; i++) expect(tm.timeToLogical(times[i])).toBe(i);
  });
  it('interpolates between bars', () => {
    expect(tm.timeToLogical(1450)).toBeCloseTo(0.5, 9);
    expect(tm.timeToLogical(2800 + 225)).toBeCloseTo(2.25, 9);
  });
  it('interpolates across irregular gaps', () => {
    const t = new TimeMap(Float64Array.from([0, 100, 1000]), 3);
    expect(t.timeToLogical(550)).toBeCloseTo(1.5, 9);
  });
  it('extrapolates with the bar spacing', () => {
    expect(tm.timeToLogical(1000 - 1800)).toBeCloseTo(-2, 9);
    expect(tm.timeToLogical(4600 + 450)).toBeCloseTo(4.5, 9);
  });
  it('logicalToTime inverts timeToLogical (inside and outside)', () => {
    for (const t of [-5000, 400, 1000, 1234.5, 2799, 3333, 4600, 9000]) {
      expect(tm.logicalToTime(tm.timeToLogical(t))).toBeCloseTo(t, 6);
    }
    for (const l of [-3, 0, 0.3, 2.9, 4, 7.5]) {
      expect(tm.timeToLogical(tm.logicalToTime(l))).toBeCloseTo(l, 9);
    }
  });
  it('handles single / empty data', () => {
    const one = new TimeMap(Float64Array.from([500]), 1);
    expect(one.timeToLogical(500)).toBe(0);
    expect(one.timeToLogical(560)).toBeCloseTo(1, 9);
    expect(new TimeMap().timeToLogical(5)).toBe(0);
  });
  it('lowerIndex binary search', () => {
    expect(lowerIndex(times, 5, 999)).toBe(-1);
    expect(lowerIndex(times, 5, 1000)).toBe(0);
    expect(lowerIndex(times, 5, 2799)).toBe(1);
    expect(lowerIndex(times, 5, 99999)).toBe(4);
  });
  it('same time maps consistently across timeframes (M15 vs H4-like bars)', () => {
    const m15 = Float64Array.from({ length: 64 }, (_, i) => i * 900);
    const h4 = Float64Array.from({ length: 4 }, (_, i) => i * 14400);
    const a = new TimeMap(m15, 64);
    const b = new TimeMap(h4, 4);
    const t = 7200 + 450;
    // time recovered from either axis at its own logical index is identical
    expect(a.logicalToTime(a.timeToLogical(t))).toBeCloseTo(t, 6);
    expect(b.logicalToTime(b.timeToLogical(t))).toBeCloseTo(t, 6);
  });
});
