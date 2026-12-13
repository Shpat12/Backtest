import { TIMEFRAMES, TIMEFRAME_SECONDS } from '../types';
import type { Bars, Timeframe } from '../types';

const DAY = 86400;
const MN_NOMINAL = 28 * DAY;

/** days since 1970-01-01 -> [year, month 1..12] */
function civilFromDays(z: number): [number, number] {
  z += 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  let y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const m = mp < 10 ? mp + 3 : mp - 9;
  if (m <= 2) y++;
  return [y, m];
}

/** days since epoch of y-m-d (m 1..12) */
export function daysFromCivil(y: number, m: number, d: number): number {
  y -= m <= 2 ? 1 : 0;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** Start of the calendar month (unix seconds) containing t, and the start of the next month. */
function monthRange(t: number): [number, number] {
  const [y, m] = civilFromDays(Math.floor(t / DAY));
  const lo = daysFromCivil(y, m, 1) * DAY;
  const hi = (m === 12 ? daysFromCivil(y + 1, 1, 1) : daysFromCivil(y, m + 1, 1)) * DAY;
  return [lo, hi];
}

const MONDAY_OFFSET = 4 * DAY; // 1970-01-05 is a Monday

/** Computes the bucket [lo, hi) for t; writes into `out`. */
function bucketRange(t: number, tf: Timeframe, out: [number, number]): void {
  if (tf === 'MN') {
    const r = monthRange(t);
    out[0] = r[0];
    out[1] = r[1];
  } else if (tf === 'W1') {
    out[0] = Math.floor((t - MONDAY_OFFSET) / 604800) * 604800 + MONDAY_OFFSET;
    out[1] = out[0] + 604800;
  } else {
    const s = TIMEFRAME_SECONDS[tf];
    out[0] = Math.floor(t / s) * s;
    out[1] = out[0] + s;
  }
}

/** Effective seconds of a timeframe for ordering against the base interval (MN = 28 days). */
export function tfOrderSeconds(tf: Timeframe): number {
  return tf === 'MN' ? MN_NOMINAL : TIMEFRAME_SECONDS[tf];
}

/** Most common positive gap between consecutive times (ties -> smaller). 0 if none. */
export function modeGap(time: Float64Array, count: number): number {
  const m = new Map<number, number>();
  let runGap = -1;
  let runCount = 0;
  const flush = () => {
    if (runCount > 0) m.set(runGap, (m.get(runGap) ?? 0) + runCount);
  };
  for (let i = 1; i < count; i++) {
    const g = time[i] - time[i - 1];
    if (g <= 0) continue;
    if (g === runGap) runCount++;
    else {
      flush();
      runGap = g;
      runCount = 1;
    }
  }
  flush();
  let best = 0;
  let bestC = 0;
  for (const [g, c] of m) {
    if (c > bestC || (c === bestC && g < best)) {
      best = g;
      bestC = c;
    }
  }
  return best;
}

export interface BaseInfo {
  baseTfSeconds: number;
  baseTimeframe: Timeframe | null;
  availableTimeframes: Timeframe[];
}

export function detectBase(time: Float64Array, count: number): BaseInfo {
  let baseTfSeconds = modeGap(time, count);
  if (baseTfSeconds <= 0) baseTfSeconds = 60;
  let baseTimeframe: Timeframe | null = null;
  if (baseTfSeconds >= 28 * DAY && baseTfSeconds <= 31 * DAY) baseTimeframe = 'MN';
  else baseTimeframe = TIMEFRAMES.find((tf) => tf !== 'MN' && TIMEFRAME_SECONDS[tf] === baseTfSeconds) ?? null;
  const eff = baseTimeframe ? tfOrderSeconds(baseTimeframe) : baseTfSeconds;
  const availableTimeframes = TIMEFRAMES.filter((tf) => tfOrderSeconds(tf) >= eff);
  return { baseTfSeconds, baseTimeframe, availableTimeframes };
}

/**
 * Resample bars into a timeframe (UTC buckets). If `tf` equals the base timeframe the input is returned as is.
 * Throws if tf is smaller than the base interval.
 */
export function resample(base: Bars, baseTfSeconds: number, baseTimeframe: Timeframe | null, tf: Timeframe): Bars {
  if (tf === baseTimeframe) return base;
  if (tfOrderSeconds(tf) < (baseTimeframe ? tfOrderSeconds(baseTimeframe) : baseTfSeconds)) {
    throw new Error(`Cannot resample to ${tf}: smaller than the base interval (${baseTfSeconds}s)`);
  }
  const n = base.count;
  const range: [number, number] = [0, 0];
  const t = base.time;
  // pass 1: count buckets
  let buckets = 0;
  let lo = 1;
  let hi = 0;
  for (let i = 0; i < n; i++) {
    const x = t[i];
    if (x >= hi || x < lo) {
      bucketRange(x, tf, range);
      lo = range[0];
      hi = range[1];
      buckets++;
    }
  }
  const out: Bars = {
    count: buckets,
    time: new Float64Array(buckets),
    open: new Float64Array(buckets),
    high: new Float64Array(buckets),
    low: new Float64Array(buckets),
    close: new Float64Array(buckets),
    volume: new Float64Array(buckets),
  };
  const { open, high, low, close, volume } = base;
  let k = -1;
  lo = 1;
  hi = 0;
  for (let i = 0; i < n; i++) {
    const x = t[i];
    if (x >= hi || x < lo) {
      bucketRange(x, tf, range);
      lo = range[0];
      hi = range[1];
      k++;
      out.time[k] = lo;
      out.open[k] = open[i];
      out.high[k] = high[i];
      out.low[k] = low[i];
      out.close[k] = close[i];
      out.volume[k] = volume[i];
    } else {
      if (high[i] > out.high[k]) out.high[k] = high[i];
      if (low[i] < out.low[k]) out.low[k] = low[i];
      out.close[k] = close[i];
      out.volume[k] += volume[i];
    }
  }
  return out;
}
