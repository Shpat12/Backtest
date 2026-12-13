/**
 * Coordinate helpers. Anchors are (time unix-seconds, price). A time is mapped to a FRACTIONAL
 * logical index of the pane's bars (interpolating between neighbours, extrapolating before the first /
 * after the last bar with the typical bar spacing), then to pixels via the chart's time scale.
 * The pure part (TimeMap) has no chart dependency and is unit-tested.
 */
import type { Bars, ChartPaneHandle } from '../types';

/** Typical bar spacing in seconds: median of up to ~257 sampled gaps (robust to weekend gaps). */
export function typicalSpacing(times: ArrayLike<number>, count: number): number {
  if (count < 2) return 60;
  const n = count - 1;
  const samples = Math.min(n, 257);
  const gaps: number[] = new Array(samples);
  for (let k = 0; k < samples; k++) {
    // evenly spread over the series, always including the last gap
    const i = samples === 1 ? n - 1 : Math.floor((k * (n - 1)) / (samples - 1));
    gaps[k] = times[i + 1] - times[i];
  }
  gaps.sort((a, b) => a - b);
  const m = gaps[samples >> 1];
  return m > 0 ? m : 60;
}

/** Largest index i in [0,count-1] with times[i] <= t, or -1 if t < times[0]. */
export function lowerIndex(times: ArrayLike<number>, count: number, t: number): number {
  let lo = 0;
  let hi = count - 1;
  if (hi < 0 || t < times[0]) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export class TimeMap {
  times: ArrayLike<number> = EMPTY;
  count = 0;
  spacing = 60;

  constructor(times?: ArrayLike<number>, count?: number) {
    if (times) this.set(times, count ?? times.length);
  }

  set(times: ArrayLike<number>, count: number): void {
    this.times = times;
    this.count = count;
    this.spacing = typicalSpacing(times, count);
  }

  get empty(): boolean {
    return this.count === 0;
  }

  /** time -> fractional logical index (0 = first bar). */
  timeToLogical(t: number): number {
    const { times, count } = this;
    if (count === 0) return 0;
    const first = times[0];
    if (t <= first) return (t - first) / this.spacing;
    const lastIdx = count - 1;
    const last = times[lastIdx];
    if (t >= last) return lastIdx + (t - last) / this.spacing;
    const i = lowerIndex(times, count, t);
    const t0 = times[i];
    const t1 = times[i + 1];
    return i + (t - t0) / (t1 - t0);
  }

  /** fractional logical index -> time. Inverse of timeToLogical. */
  logicalToTime(l: number): number {
    const { times, count } = this;
    if (count === 0) return 0;
    if (l <= 0) return times[0] + l * this.spacing;
    const lastIdx = count - 1;
    if (l >= lastIdx) return times[lastIdx] + (l - lastIdx) * this.spacing;
    const i = Math.floor(l);
    return times[i] + (l - i) * (times[i + 1] - times[i]);
  }
}

const EMPTY: ArrayLike<number> = new Float64Array(0);

/** Chart-bound coordinate converter for one pane. Call `setBars` whenever the pane's data changes. */
export class Coords {
  readonly map = new TimeMap();
  private bars: Bars | null = null;

  constructor(private readonly pane: ChartPaneHandle) {
    this.refresh();
  }

  /** Re-read the pane's bars (cheap: median spacing over <=257 samples). */
  refresh(): void {
    const b = this.pane.bars();
    this.bars = b;
    if (b && b.count > 0) this.map.set(b.time, b.count);
    else this.map.set(EMPTY, 0);
  }

  get ready(): boolean {
    return this.map.count > 0;
  }

  getBars(): Bars | null {
    return this.bars;
  }

  /**
   * NOTE: Lightweight Charts' `logicalToCoordinate` returns 0 for non-integer indices and
   * `coordinateToLogical` returns ceil()'d integers, so the fractional mapping is built from two
   * integer samples (the time scale is linear in the logical index).
   */
  axis(): boolean {
    const ts = this.pane.chart.timeScale();
    const a = ts.logicalToCoordinate(0 as never);
    const b = ts.logicalToCoordinate(1 as never);
    if (a === null || b === null) return false;
    this.ax = a as number;
    this.step = (b as number) - (a as number);
    return this.step !== 0;
  }
  ax = 0;
  step = 1;

  /** fractional logical index -> x in CSS pixels, or null. */
  logicalToX(l: number): number | null {
    return this.axis() ? this.ax + l * this.step : null;
  }

  /** time -> x in CSS pixels (chart coordinates), or null if the chart can't convert yet. */
  timeToX(t: number): number | null {
    if (this.map.count === 0 || !this.axis()) return null;
    return this.ax + this.map.timeToLogical(t) * this.step;
  }

  /** x in CSS pixels -> time (unix seconds, fractional), or null. */
  xToTime(x: number): number | null {
    const l = this.xToLogical(x);
    return l === null || this.map.count === 0 ? null : this.map.logicalToTime(l);
  }

  /** x in CSS pixels -> fractional logical index. */
  xToLogical(x: number): number | null {
    return this.axis() ? (x - this.ax) / this.step : null;
  }

  priceToY(p: number): number | null {
    const y = this.pane.series.priceToCoordinate(p);
    return y === null ? null : (y as number);
  }

  yToPrice(y: number): number | null {
    const p = this.pane.series.coordinateToPrice(y);
    return p === null ? null : (p as number);
  }
}
