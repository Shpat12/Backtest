import type { Bars } from '../../../types';
import { dayStart, fromNY, parts, toNY } from '../tz';

const DAY = 86400;

export interface Slot {
  label: string;
  /** Seconds after local (NY) midnight. */
  start: number;
  /** Seconds after local midnight of the START day; end <= start means the next day. */
  end: number;
}

export type LinesMode = 'none' | 'eod' | 'touched' | 'hours';

export interface SessionBox {
  /** UTC seconds of window start / scheduled end. */
  t1: number;
  t2: number;
  hi: number;
  lo: number;
  /** Time of the first/last fine bar inside the window. */
  firstBar: number;
  lastBar: number;
  /** Window still running at the last data bar (end is in the future). */
  running: boolean;
  /** Index of the first fine bar at/after the end (count if none). */
  endIdx: number;
}

/** "HH:MM" -> seconds since midnight; null if invalid. */
export function parseHM(s: string): number | null {
  const m = /^\s*(\d{1,2})(?::?(\d{2}))?\s*$/.exec(s);
  if (!m) return null;
  const h = Number(m[1]);
  const mi = m[2] === undefined ? 0 : Number(m[2]);
  if (h > 24 || mi > 59 || (h === 24 && mi > 0)) return null;
  return h * 3600 + mi * 60;
}

/** First index in time[0..n) with time[i] >= t. */
export function lowerBound(time: Float64Array, n: number, t: number): number {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (time[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Boxes of one slot over the NY start days [firstDayLocal, lastDayLocal] (local-midnight seconds).
 * O(log n) per day + the bars inside each window.
 */
export function computeSlotBoxes(bars: Bars, slot: Slot, firstDayLocal: number, lastDayLocal: number, weekdaysOnly: boolean): SessionBox[] {
  const out: SessionBox[] = [];
  if (bars.count === 0 || slot.start === slot.end) return out;
  const n = bars.count;
  const lastT = bars.time[n - 1];
  for (let L = firstDayLocal; L <= lastDayLocal; L += DAY) {
    if (weekdaysOnly) {
      const dow = parts(L).dow;
      if (dow === 0 || dow === 6) continue;
    }
    const t1 = fromNY(L + slot.start);
    const t2 = fromNY(L + slot.end + (slot.end <= slot.start ? DAY : 0));
    if (t1 > lastT) break;
    const i0 = lowerBound(bars.time, n, t1);
    let i = i0;
    let hi = -Infinity;
    let lo = Infinity;
    while (i < n && bars.time[i] < t2) {
      if (bars.high[i] > hi) hi = bars.high[i];
      if (bars.low[i] < lo) lo = bars.low[i];
      i++;
    }
    if (i === i0 || !(hi >= lo)) continue; // no data in the window
    out.push({ t1, t2, hi, lo, firstBar: bars.time[i0], lastBar: bars.time[i - 1], running: i === n && t2 > lastT, endIdx: i });
  }
  return out;
}

/** Next 17:00 NY strictly after t (UTC seconds). */
export function nextNY1700(t: number): number {
  const local = toNY(t);
  let d = dayStart(local) + 17 * 3600;
  if (d <= local) d += DAY;
  return fromNY(d);
}

/**
 * Time at which the horizontal level `price` is first exceeded after index `from` (high line: bar high > price,
 * low line: bar low < price). Returns the bar time, or -1 if never touched.
 */
export function firstTouch(bars: Bars, from: number, price: number, isHigh: boolean): number {
  const n = bars.count;
  const a = isHigh ? bars.high : bars.low;
  if (isHigh) {
    for (let i = from; i < n; i++) if (a[i] > price) return bars.time[i];
  } else {
    for (let i = from; i < n; i++) if (a[i] < price) return bars.time[i];
  }
  return -1;
}
