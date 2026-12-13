/** Visible time range <-> logical range of a pane, for syncing the zoom of charts on different timeframes. */
import { TimeMap } from '../drawings/coords';

export interface TimeRange {
  from: number;
  to: number;
}

/** Global logical range [gFrom, gTo] of bars `map` -> the same span in unix seconds. */
export function logicalToTimeRange(map: TimeMap, gFrom: number, gTo: number): TimeRange | null {
  if (map.empty || !(gTo > gFrom)) return null;
  return { from: map.logicalToTime(gFrom), to: map.logicalToTime(gTo) };
}

/** Time range -> global logical range in the bars of `map` (null when empty / degenerate). */
export function timeRangeToLogical(map: TimeMap, r: TimeRange): { from: number; to: number } | null {
  if (map.empty || !(r.to > r.from) || !Number.isFinite(r.from) || !Number.isFinite(r.to)) return null;
  const from = map.timeToLogical(r.from);
  const to = map.timeToLogical(r.to);
  return to > from ? { from, to } : null;
}

/** Window start so that the logical range is centered in a window of `size` bars (clamped to [0, count - size]). */
export function centerWindow(gFrom: number, gTo: number, size: number, count: number): number {
  return Math.round(Math.min(Math.max(0, (gFrom + gTo) / 2 - size / 2), Math.max(0, count - size)));
}

/** Is [gFrom, gTo] inside the window [ws, we) (a window edge that is the data edge never needs shifting)? */
export function rangeInWindow(gFrom: number, gTo: number, ws: number, we: number, count: number): boolean {
  return (ws === 0 || gFrom >= ws) && (we >= count || gTo <= we);
}
