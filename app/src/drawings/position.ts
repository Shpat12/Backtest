/** Long / short position math and handle editing (pure). */
import type { Drawing, DrawingPoint, PositionParams } from '../types';

export const DEFAULT_POSITION: PositionParams = {
  accountSize: 1000,
  riskUnit: 'percent',
  risk: 1,
  lotSize: 1,
  qtyPrecision: 2,
};

/** Default width in bars. */
export const POSITION_BARS = 30;
/** Default stop / target distance as a fraction of the visible price range (R:R = 2). */
export const POSITION_STOP_FRAC = 0.1;
export const POSITION_TARGET_FRAC = 0.2;

export const isPositionType = (t: string): boolean => t === 'long' || t === 'short';

export interface PositionStats {
  /** Signed distances: positive = in the intended direction. */
  profitDist: number;
  riskDist: number;
  profitPct: number;
  riskPct: number;
  /** NaN when the risk distance is 0. */
  rr: number;
  riskAmount: number;
  qty: number;
  profitAmount: number;
  lossAmount: number;
}

export function riskAmountOf(p: PositionParams): number {
  return p.riskUnit === 'percent' ? (p.accountSize * p.risk) / 100 : p.risk;
}

export function roundTo(v: number, digits: number): number {
  const m = Math.pow(10, Math.max(0, Math.min(8, digits)));
  return Math.round(v * m) / m;
}

export function positionStats(side: 'long' | 'short', entry: number, target: number, stop: number, p: PositionParams): PositionStats {
  const s = side === 'long' ? 1 : -1;
  const profitDist = (target - entry) * s;
  const riskDist = (entry - stop) * s;
  const riskAmount = riskAmountOf(p);
  const absRisk = Math.abs(entry - stop);
  const lot = p.lotSize > 0 ? p.lotSize : 1;
  const qty = absRisk > 0 ? roundTo(riskAmount / (absRisk * lot), p.qtyPrecision) : 0;
  return {
    profitDist,
    riskDist,
    profitPct: entry !== 0 ? (profitDist / entry) * 100 : 0,
    riskPct: entry !== 0 ? (riskDist / entry) * 100 : 0,
    rr: riskDist !== 0 ? profitDist / riskDist : NaN,
    riskAmount,
    qty,
    profitAmount: qty * profitDist * lot,
    lossAmount: qty * riskDist * lot,
  };
}

/** Points [entry, target, stop] for a fresh position. `range` = visible price range, `endTime` = right edge. */
export function defaultPositionPoints(side: 'long' | 'short', time: number, price: number, range: number, endTime: number): DrawingPoint[] {
  const s = side === 'long' ? 1 : -1;
  return [
    { time, price },
    { time: endTime, price: price + s * range * POSITION_TARGET_FRAC },
    { time: endTime, price: price - s * range * POSITION_STOP_FRAC },
  ];
}

/** Handle indices of a position: entry, target, stop, right edge. */
export const POS_ENTRY = 0;
export const POS_TARGET = 1;
export const POS_STOP = 2;
export const POS_RIGHT = 3;

/** Move a position handle to `p`. The entry handle moves the whole box in time (width kept). */
export function movePositionHandle(d: Drawing, handle: number, p: DrawingPoint, minWidth: number): void {
  const [e, t, s] = d.points;
  switch (handle) {
    case POS_ENTRY: {
      const dt = p.time - e.time;
      e.time = p.time;
      e.price = p.price;
      t.time += dt;
      s.time += dt;
      break;
    }
    case POS_TARGET:
      t.price = p.price;
      break;
    case POS_STOP:
      s.price = p.price;
      break;
    case POS_RIGHT: {
      const time = Math.max(p.time, e.time + minWidth);
      t.time = time;
      s.time = time;
      break;
    }
  }
}
