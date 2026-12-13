/** Journal data model + trade math (DOM free). */

export type Side = 'long' | 'short';
export type ExitReason = 'manual' | 'sl' | 'tp';

export interface JournalTrade {
  id: string;
  symbol: string;
  side: Side;
  /** Unix seconds (UTC). */
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  qty: number;
  /** Stop / target set at entry (initial risk reference for R). */
  sl: number | null;
  tp: number | null;
  /** $ per point per contract (NQ = 20). */
  pointValue: number;
  pnlPoints: number;
  pnlUsd: number;
  /** pnlPoints / initial risk in points; null without a stop. */
  r: number | null;
  durationSec: number;
  tags: string[];
  setup: string;
  notes: string;
  entryShot: string;
  exitShot: string;
  source: 'replay' | 'manual';
  exitReason: ExitReason;
  /** e.g. "SL and TP hit in the same bar: SL assumed first". */
  note: string;
}

export const dir = (side: Side): 1 | -1 => (side === 'long' ? 1 : -1);

export function pointsOf(side: Side, entry: number, exit: number): number {
  return (exit - entry) * dir(side);
}

export function rMultiple(side: Side, entry: number, exit: number, sl: number | null): number | null {
  if (sl === null || !Number.isFinite(sl)) return null;
  const risk = Math.abs(entry - sl);
  return risk > 0 ? pointsOf(side, entry, exit) / risk : null;
}

let seq = 0;
export function newId(now = Date.now()): string {
  return `t${now.toString(36)}${(seq++ % 1296).toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export interface TradeInput {
  symbol: string;
  side: Side;
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  qty: number;
  sl?: number | null;
  tp?: number | null;
  pointValue: number;
  tags?: string[];
  setup?: string;
  notes?: string;
  entryShot?: string;
  exitShot?: string;
  source?: 'replay' | 'manual';
  exitReason?: ExitReason;
  note?: string;
  id?: string;
}

/** Fill the derived fields (P&L, R, duration). */
export function makeTrade(i: TradeInput): JournalTrade {
  const pnlPoints = pointsOf(i.side, i.entryPrice, i.exitPrice);
  const sl = i.sl ?? null;
  return {
    id: i.id ?? newId(),
    symbol: i.symbol,
    side: i.side,
    entryTime: i.entryTime,
    entryPrice: i.entryPrice,
    exitTime: i.exitTime,
    exitPrice: i.exitPrice,
    qty: i.qty,
    sl,
    tp: i.tp ?? null,
    pointValue: i.pointValue,
    pnlPoints,
    pnlUsd: pnlPoints * i.qty * i.pointValue,
    r: rMultiple(i.side, i.entryPrice, i.exitPrice, sl),
    durationSec: Math.max(0, i.exitTime - i.entryTime),
    tags: i.tags ?? [],
    setup: i.setup ?? '',
    notes: i.notes ?? '',
    entryShot: i.entryShot ?? '',
    exitShot: i.exitShot ?? '',
    source: i.source ?? 'replay',
    exitReason: i.exitReason ?? 'manual',
    note: i.note ?? '',
  };
}

/** Recompute the derived fields after the user edited prices / qty. */
export function recompute(t: JournalTrade): JournalTrade {
  return makeTrade({ ...t });
}

export function normalizeTrade(raw: Partial<JournalTrade>): JournalTrade | null {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const side = raw.side === 'short' ? 'short' : raw.side === 'long' ? 'long' : null;
  const et = num(raw.entryTime);
  const xt = num(raw.exitTime);
  const ep = num(raw.entryPrice);
  const xp = num(raw.exitPrice);
  if (!side || et === null || xt === null || ep === null || xp === null) return null;
  const t = makeTrade({
    id: typeof raw.id === 'string' && raw.id ? raw.id : undefined,
    symbol: typeof raw.symbol === 'string' ? raw.symbol : '',
    side,
    entryTime: et,
    entryPrice: ep,
    exitTime: xt,
    exitPrice: xp,
    qty: num(raw.qty) ?? 1,
    sl: num(raw.sl),
    tp: num(raw.tp),
    pointValue: num(raw.pointValue) ?? 1,
    tags: Array.isArray(raw.tags) ? raw.tags.filter((x): x is string => typeof x === 'string') : [],
    setup: typeof raw.setup === 'string' ? raw.setup : '',
    notes: typeof raw.notes === 'string' ? raw.notes : '',
    entryShot: typeof raw.entryShot === 'string' ? raw.entryShot : '',
    exitShot: typeof raw.exitShot === 'string' ? raw.exitShot : '',
    source: raw.source === 'manual' ? 'manual' : 'replay',
    exitReason: raw.exitReason === 'sl' || raw.exitReason === 'tp' ? raw.exitReason : 'manual',
    note: typeof raw.note === 'string' ? raw.note : '',
  });
  return t;
}
