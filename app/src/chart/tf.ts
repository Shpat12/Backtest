import { TIMEFRAMES } from '../types';
import type { DatasetInfo, Timeframe } from '../types';

/** The available timeframe closest to `wanted` (by order in TIMEFRAMES). */
export function nearestTimeframe(avail: readonly Timeframe[], wanted: Timeframe): Timeframe {
  if (avail.length === 0) return wanted;
  if (avail.includes(wanted)) return wanted;
  const wi = TIMEFRAMES.indexOf(wanted);
  let best = avail[0];
  let bd = Infinity;
  for (const tf of avail) {
    const d = Math.abs(TIMEFRAMES.indexOf(tf) - wi);
    if (d < bd) {
      bd = d;
      best = tf;
    }
  }
  return best;
}

/** Default timeframe of a dataset: its base timeframe, else the smallest available. */
export function defaultTimeframe(info: DatasetInfo): Timeframe {
  return info.baseTimeframe ?? info.availableTimeframes[0] ?? 'M1';
}

/**
 * Timeframes for `n` panes of one dataset: distinct, ascending, starting at the base TF.
 * 4 panes prefer H1, H4, D1, W1 (nearest available).
 */
export function paneTimeframes(info: DatasetInfo, n: number): Timeframe[] {
  const avail = info.availableTimeframes;
  const base = defaultTimeframe(info);
  const wanted: Timeframe[] = n >= 4 ? ['H1', 'H4', 'D1', 'W1'] : n === 3 ? [base, 'H1', 'D1'] : n === 2 ? [base, 'D1'] : [base];
  const out: Timeframe[] = [];
  for (const w of wanted) {
    const tf = nearestTimeframe(avail, w);
    if (!out.includes(tf)) out.push(tf);
  }
  // fill up with unused available timeframes, ascending
  for (const tf of avail) if (out.length < n && !out.includes(tf)) out.push(tf);
  out.sort((a, b) => TIMEFRAMES.indexOf(a) - TIMEFRAMES.indexOf(b));
  while (out.length < n) out.push(out[out.length - 1] ?? base);
  return out.slice(0, n);
}

/**
 * Timeframes for the second (charts) window: it complements the main window, so it starts at the mid timeframes
 * (M15 + H1 for two panes) instead of the base timeframe.
 */
export function chartsWindowTimeframes(info: DatasetInfo, n: number): Timeframe[] {
  const wanted: Timeframe[] = n >= 4 ? ['M5', 'M15', 'H1', 'H4'] : n === 3 ? ['M5', 'M15', 'H1'] : n === 2 ? ['M15', 'H1'] : ['M15'];
  const out: Timeframe[] = [];
  for (const w of wanted) {
    const tf = nearestTimeframe(info.availableTimeframes, w);
    if (!out.includes(tf)) out.push(tf);
  }
  for (const tf of info.availableTimeframes) if (out.length < n && !out.includes(tf)) out.push(tf);
  out.sort((a, b) => TIMEFRAMES.indexOf(a) - TIMEFRAMES.indexOf(b));
  while (out.length < n) out.push(out[out.length - 1] ?? defaultTimeframe(info));
  return out.slice(0, n);
}

/** Index of the last element with time <= t, or -1. */
export function floorIndex(time: Float64Array, count: number, t: number): number {
  let lo = 0;
  let hi = count - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (time[mid] <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}
