/** Paper trading on replayed base bars (DOM free). One position at a time. */
import type { Bars } from '../types';
import type { ExitReason, Side } from '../journal/model';
import { dir } from '../journal/model';

export interface Position {
  side: Side;
  qty: number;
  entry: number;
  entryTime: number;
  /** Base bar index the position was opened at (bars after it are checked for SL / TP). */
  entryIdx: number;
  sl: number | null;
  tp: number | null;
  /** First stop set (R reference), kept when the stop is dragged later. */
  initialSl: number | null;
  entryShot: string;
}

export interface Fill {
  reason: Exclude<ExitReason, 'manual'>;
  price: number;
  time: number;
  /** Base bar index of the fill. */
  idx: number;
  note: string;
}

export const SL_FIRST_NOTE = 'SL and TP were both hit inside one bar: SL assumed first';

/**
 * Check one bar against a position. A gap through a level fills at the bar's open (worse for a stop, better for a
 * target). If both levels lie inside the bar's range the stop is assumed to have been hit first.
 */
export function checkBar(p: Pick<Position, 'side' | 'sl' | 'tp'>, bar: { time: number; open: number; high: number; low: number }, idx: number): Fill | null {
  const long = p.side === 'long';
  const slHit = p.sl !== null && (long ? bar.low <= p.sl : bar.high >= p.sl);
  const tpHit = p.tp !== null && (long ? bar.high >= p.tp : bar.low <= p.tp);
  if (!slHit && !tpHit) return null;
  if (slHit) {
    const sl = p.sl as number;
    const gap = long ? bar.open <= sl : bar.open >= sl;
    return { reason: 'sl', price: gap ? bar.open : sl, time: bar.time, idx, note: tpHit ? SL_FIRST_NOTE : '' };
  }
  const tp = p.tp as number;
  const gap = long ? bar.open >= tp : bar.open <= tp;
  return { reason: 'tp', price: gap ? bar.open : tp, time: bar.time, idx, note: '' };
}

/** First fill among base bars (from, to] in order (the entry bar itself is never checked). */
export function scanFills(p: Pick<Position, 'side' | 'sl' | 'tp'>, base: Bars, from: number, to: number): Fill | null {
  if (p.sl === null && p.tp === null) return null;
  for (let i = from + 1; i <= to && i < base.count; i++) {
    const f = checkBar(p, { time: base.time[i], open: base.open[i], high: base.high[i], low: base.low[i] }, i);
    if (f) return f;
  }
  return null;
}

export function openPnlPoints(p: Pick<Position, 'side' | 'entry'>, price: number): number {
  return (price - p.entry) * dir(p.side);
}

export const usd = (points: number, qty: number, pointValue: number): number => points * qty * pointValue;
