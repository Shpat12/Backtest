/**
 * Fast US time-zone arithmetic for indicators (no Intl per bar).
 * New York = UTC-5 / UTC-4 (DST), Chicago = UTC-6 / UTC-5 (DST).
 * DST rules: 2007+ second Sunday of March 02:00 local -> first Sunday of November 02:00 local;
 * 1987-2006 first Sunday of April -> last Sunday of October.
 *
 * "Local seconds" = UTC seconds + offset: read them with UTC getters (e.g. new Date(local*1000).getUTCHours()),
 * or use the helpers below.
 */

const DAY = 86400;

/** Day of month (1..31) of the n-th (1-based) Sunday of month0 in year; n = -1 = last Sunday. */
function sunday(year: number, month0: number, n: number): number {
  if (n > 0) {
    const dow = new Date(Date.UTC(year, month0, 1)).getUTCDay();
    return 1 + ((7 - dow) % 7) + (n - 1) * 7;
  }
  const last = new Date(Date.UTC(year, month0 + 1, 0));
  return last.getUTCDate() - last.getUTCDay();
}

const cache = new Map<number, [number, number]>();

/** [dstStartUtc, dstEndUtc] for a US zone with standard offset `stdH` hours (e.g. -5). */
function transitions(year: number, stdH: number): [number, number] {
  const key = year * 100 + stdH;
  let t = cache.get(key);
  if (!t) {
    const [sm, sn, em, en] = year >= 2007 ? [2, 2, 10, 1] : [3, 1, 9, -1];
    // 02:00 local standard time at start; 02:00 local daylight time at end
    const start = Date.UTC(year, sm, sunday(year, sm, sn), 2) / 1000 - stdH * 3600;
    const end = Date.UTC(year, em, sunday(year, em, en), 2) / 1000 - (stdH + 1) * 3600;
    t = [start, end];
    cache.set(key, t);
  }
  return t;
}

/** UTC offset in seconds of a US zone with standard offset stdH at instant utcSec. */
export function usOffset(utcSec: number, stdH: number): number {
  const year = new Date(utcSec * 1000).getUTCFullYear();
  const [s, e] = transitions(year, stdH);
  return (utcSec >= s && utcSec < e ? stdH + 1 : stdH) * 3600;
}

export const nyOffset = (utcSec: number): number => usOffset(utcSec, -5);
export const chicagoOffset = (utcSec: number): number => usOffset(utcSec, -6);

/** UTC seconds -> New York local seconds. */
export const toNY = (utcSec: number): number => utcSec + nyOffset(utcSec);

/**
 * New York local seconds -> UTC seconds. For the repeated hour in November the first (DST) instant is
 * returned; for the skipped hour in March the result is shifted forward like wall clocks.
 */
export function fromNY(localSec: number): number {
  const guess = localSec + 5 * 3600; // assume standard time
  const off = nyOffset(guess - 3600);
  const utc = localSec - off;
  return nyOffset(utc) === off ? utc : localSec - nyOffset(utc);
}

/** Local seconds -> parts (all from UTC getters). */
export function parts(localSec: number): { y: number; m: number; d: number; dow: number; hh: number; mm: number; ss: number } {
  const dt = new Date(localSec * 1000);
  return {
    y: dt.getUTCFullYear(),
    m: dt.getUTCMonth() + 1,
    d: dt.getUTCDate(),
    dow: dt.getUTCDay(),
    hh: dt.getUTCHours(),
    mm: dt.getUTCMinutes(),
    ss: dt.getUTCSeconds(),
  };
}

/** Seconds since local midnight. */
export const secOfDay = (localSec: number): number => ((localSec % DAY) + DAY) % DAY;
/** Local midnight (in local seconds) of the day containing localSec. */
export const dayStart = (localSec: number): number => localSec - secOfDay(localSec);
