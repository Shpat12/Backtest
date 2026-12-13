/**
 * Bar replay core (DOM free). The replay time is the open time of the last revealed BASE bar (the dataset's finest
 * timeframe). Every other timeframe is shown as the bars that start at or before that time, where the newest one is
 * PARTIAL: built from the base bars of its bucket up to the replay time. Nothing after the cutoff is ever visible.
 *
 * Views are zero-copy `subarray`s of the backend arrays for the base timeframe. Higher timeframes need a modified
 * last bar, so the engine keeps a private copy of that timeframe's arrays (made once) and patches only the newest
 * slot per step; the backend arrays are never written. Views are cached per cutoff so every consumer (chart pane,
 * indicator compute context) of one step gets the very same object (indicator caches key on it).
 */
import type { Bars } from '../types';
import { TIMEFRAME_SECONDS } from '../types';
import type { Timeframe } from '../types';
import { floorIndex } from '../chart/tf';

export function cloneBars(b: Bars): Bars {
  return { count: b.count, time: b.time.slice(), open: b.open.slice(), high: b.high.slice(), low: b.low.slice(), close: b.close.slice(), volume: b.volume.slice() };
}

export function viewBars(b: Bars, count: number): Bars {
  return {
    count,
    time: b.time.subarray(0, count),
    open: b.open.subarray(0, count),
    high: b.high.subarray(0, count),
    low: b.low.subarray(0, count),
    close: b.close.subarray(0, count),
    volume: b.volume.subarray(0, count),
  };
}

/** First index with time >= t. */
export function lowerBound(time: Float64Array, count: number, t: number): number {
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (time[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export interface PartialBar {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** OHLCV of the base bars [from, to] (inclusive). */
export function aggregate(base: Bars, from: number, to: number): PartialBar {
  let high = -Infinity;
  let low = Infinity;
  let volume = 0;
  for (let i = from; i <= to; i++) {
    if (base.high[i] > high) high = base.high[i];
    if (base.low[i] < low) low = base.low[i];
    volume += base.volume[i];
  }
  return { open: base.open[from], high, low, close: base.close[to], volume };
}

interface Owned {
  copy: Bars;
  /** Slot of `copy` currently holding a partial bar, or -1. */
  patched: number;
}

export class ReplayEngine {
  private owned = new WeakMap<Bars, Owned>();
  private views = new WeakMap<Bars, { idx: number; view: Bars }>();
  private idx_: number;

  constructor(
    readonly symbol: string,
    readonly base: Bars,
    readonly baseSeconds: number,
    index: number,
  ) {
    this.idx_ = Math.min(Math.max(0, index), Math.max(0, base.count - 1));
  }

  get index(): number {
    return this.idx_;
  }
  get lastIndex(): number {
    return this.base.count - 1;
  }
  /** Replay time: open time of the last revealed base bar. */
  get time(): number {
    return this.base.time[this.idx_];
  }
  get close(): number {
    return this.base.close[this.idx_];
  }

  setIndex(i: number): void {
    this.idx_ = Math.min(Math.max(0, Math.floor(i)), this.base.count - 1);
  }

  /** Last base bar at or before unix time `t` (clamped to the data). */
  indexAt(t: number): number {
    return Math.max(0, floorIndex(this.base.time, this.base.count, t));
  }

  /** Base index reached by stepping `dir` units of `unitSec` from the current position (always moves by at least one bar when possible). */
  stepTarget(unitSec: number, dir: 1 | -1, count = 1): number {
    let i = this.idx_;
    for (let n = 0; n < count; n++) i = this.stepOnce(i, unitSec, dir);
    return i;
  }

  private stepOnce(i: number, unitSec: number, dir: 1 | -1): number {
    const b = this.base;
    const last = b.count - 1;
    if (unitSec <= this.baseSeconds) return Math.min(last, Math.max(0, i + dir));
    const t = b.time[i];
    if (dir > 0) {
      // finish the bucket after the current time (epoch aligned buckets; weekly / monthly just move by the span)
      const end = unitSec <= 86400 ? (Math.floor((t + this.baseSeconds) / unitSec) + 1) * unitSec : t + unitSec;
      return Math.min(last, Math.max(i + 1, this.indexAt(end - this.baseSeconds)));
    }
    const start = unitSec <= 86400 ? Math.floor(t / unitSec) * unitSec : t - unitSec;
    return Math.max(0, Math.min(i - 1, this.indexAt(start - this.baseSeconds)));
  }

  /** The bars of `src` (backend bars of any timeframe >= base) visible at the current replay time. */
  viewFor(src: Bars): Bars {
    const cached = this.views.get(src);
    if (cached && cached.idx === this.idx_) return cached.view;
    const view = src === this.base ? viewBars(src, this.idx_ + 1) : this.higher(src);
    this.views.set(src, { idx: this.idx_, view });
    return view;
  }

  private higher(src: Bars): Bars {
    const tr = this.time;
    const k = floorIndex(src.time, src.count, tr);
    let o = this.owned.get(src);
    if (!o) this.owned.set(src, (o = { copy: cloneBars(src), patched: -1 }));
    const c = o.copy;
    if (o.patched >= 0 && o.patched !== k) {
      const p = o.patched; // that bar is complete now (or in the future): back to the real values
      c.open[p] = src.open[p];
      c.high[p] = src.high[p];
      c.low[p] = src.low[p];
      c.close[p] = src.close[p];
      c.volume[p] = src.volume[p];
      o.patched = -1;
    }
    if (k >= 0) {
      const b0 = lowerBound(this.base.time, this.base.count, src.time[k]);
      const a = aggregate(this.base, Math.min(b0, this.idx_), this.idx_);
      c.open[k] = src.open[k];
      c.high[k] = a.high;
      c.low[k] = a.low;
      c.close[k] = a.close;
      c.volume[k] = a.volume;
      o.patched = k;
    }
    return viewBars(c, k + 1);
  }
}

/** Seconds of a step unit: 'chart' = the given pane timeframe. */
export function unitSeconds(unit: Timeframe | 'chart', paneTf: Timeframe): number {
  return TIMEFRAME_SECONDS[unit === 'chart' ? paneTf : unit];
}
