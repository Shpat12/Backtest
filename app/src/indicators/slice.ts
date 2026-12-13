/** Pure helpers that turn full-data indicator output into the chart's sliding window. */
import { floorIndex } from '../chart/tf';

export interface PointOpts {
  /** Histogram: color of values >= 0 / < 0. */
  histogram?: { pos: string; neg: string };
}

export type Point = { time: number; value?: number; color?: string };

/**
 * Points for window bars [0, n) given the FULL-data `values` (index = ws + i) and the window's `times`.
 * NaN becomes whitespace `{ time }` so the series keeps the window's time axis.
 */
export function windowPoints(times: ArrayLike<number>, values: ArrayLike<number>, ws: number, n: number, opts: PointOpts = {}): Point[] {
  const out = new Array<Point>(n);
  const h = opts.histogram;
  for (let i = 0; i < n; i++) {
    const v = values[ws + i];
    if (v !== v || v === undefined) out[i] = { time: times[i] };
    else if (h) out[i] = { time: times[i], value: v, color: v >= 0 ? h.pos : h.neg };
    else out[i] = { time: times[i], value: v };
  }
  return out;
}

/** Index in the FULL data of the bar at or before `time` (the window's `times` is a view into the full times). */
export function fullIndexAt(fullTimes: ArrayLike<number>, count: number, time: number): number {
  return floorIndex(fullTimes as Float64Array, count, time);
}

/** Value of a plot at the bar at `time` (NaN if none). */
export function valueAtTime(fullTimes: ArrayLike<number>, count: number, values: ArrayLike<number>, time: number | null): number {
  if (count === 0) return NaN;
  const i = time === null ? count - 1 : fullIndexAt(fullTimes, count, time);
  return i < 0 ? NaN : values[i];
}

export function formatValue(v: number, format: 'price' | 'percent' | 'volume', pricePrecision: number): string {
  if (v !== v) return '∅';
  if (format === 'volume') {
    const a = Math.abs(v);
    if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (a >= 1e4) return (v / 1e3).toFixed(2) + 'K';
    return v.toFixed(2);
  }
  return v.toFixed(format === 'percent' ? 2 : pricePrecision);
}
