import { describe, expect, it } from 'vitest';
import type { Bars } from '../types';
import { detectBase, resample } from './resample';

const utc = (y: number, mo: number, d: number, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi) / 1000;

function make(times: number[], f = (i: number) => i + 1): Bars {
  const n = times.length;
  const b: Bars = { count: n, time: Float64Array.from(times), open: new Float64Array(n), high: new Float64Array(n), low: new Float64Array(n), close: new Float64Array(n), volume: new Float64Array(n) };
  for (let i = 0; i < n; i++) {
    const v = f(i);
    b.open[i] = v;
    b.high[i] = v + 0.5;
    b.low[i] = v - 0.5;
    b.close[i] = v + 0.25;
    b.volume[i] = 10;
  }
  return b;
}

describe('resample', () => {
  it('M1 -> H1 with correct OHLCV', () => {
    const times: number[] = [];
    for (let i = 0; i < 150; i++) times.push(utc(2024, 1, 2, 10, 0) + i * 60);
    const b = make(times);
    const r = resample(b, 60, 'M1', 'H1');
    expect(r.count).toBe(3); // 10:00 (60 bars), 11:00 (60), 12:00 (30)
    expect(Array.from(r.time)).toEqual([utc(2024, 1, 2, 10), utc(2024, 1, 2, 11), utc(2024, 1, 2, 12)]);
    expect(r.open[0]).toBe(1);
    expect(r.close[0]).toBe(60.25);
    expect(r.high[0]).toBe(60.5);
    expect(r.low[0]).toBe(0.5);
    expect(r.volume[0]).toBe(600);
    expect(r.volume[2]).toBe(300);
    expect(r.open[1]).toBe(61);
  });

  it('returns the same bars for the base timeframe and throws below it', () => {
    const b = make([0, 3600, 7200]);
    expect(resample(b, 3600, 'H1', 'H1')).toBe(b);
    expect(() => resample(b, 3600, 'H1', 'M30')).toThrow();
  });

  it('W1 buckets start on Monday 00:00 UTC', () => {
    // 2024-01-03 is a Wednesday; week starts Mon 2024-01-01. 2024-01-07 Sunday still in that week. 2024-01-08 Monday.
    const b = make([utc(2024, 1, 3), utc(2024, 1, 7, 23, 0), utc(2024, 1, 8), utc(2024, 1, 14)]);
    const r = resample(b, 86400, 'D1', 'W1');
    expect(Array.from(r.time)).toEqual([utc(2024, 1, 1), utc(2024, 1, 8)]);
    expect(r.close[0]).toBe(2.25);
    expect(r.volume[1]).toBe(20);
  });

  it('MN buckets follow calendar month boundaries (incl. leap February)', () => {
    const b = make([utc(2024, 1, 31, 23), utc(2024, 2, 1), utc(2024, 2, 29, 12), utc(2024, 3, 1), utc(2024, 12, 31), utc(2025, 1, 1)]);
    const r = resample(b, 3600, 'H1', 'MN');
    expect(Array.from(r.time)).toEqual([utc(2024, 1, 1), utc(2024, 2, 1), utc(2024, 3, 1), utc(2024, 12, 1), utc(2025, 1, 1)]);
    expect(r.volume[1]).toBe(20);
  });

  it('D1 and H4 floor in UTC', () => {
    const b = make([utc(2024, 1, 2, 1), utc(2024, 1, 2, 5), utc(2024, 1, 2, 23), utc(2024, 1, 3, 0)]);
    expect(Array.from(resample(b, 3600, 'H1', 'D1').time)).toEqual([utc(2024, 1, 2), utc(2024, 1, 3)]);
    expect(Array.from(resample(b, 3600, 'H1', 'H4').time)).toEqual([utc(2024, 1, 2, 0), utc(2024, 1, 2, 4), utc(2024, 1, 2, 20), utc(2024, 1, 3, 0)]);
  });

  it('detectBase: mode of gaps, ties go to the smaller gap', () => {
    const t = Float64Array.from([0, 60, 120, 180, 300, 420]); // gaps 60,60,60,120,120 -> 60
    expect(detectBase(t, t.length).baseTfSeconds).toBe(60);
    const t2 = Float64Array.from([0, 60, 180, 240, 360]); // 60,120,60,120 -> tie -> 60
    expect(detectBase(t2, t2.length).baseTfSeconds).toBe(60);
  });
});
