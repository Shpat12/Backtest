/** Journal statistics (DOM free). Equity / drawdown are in $ over the closed trades ordered by exit time. */
import type { JournalTrade } from './model';

export interface Stats {
  trades: number;
  wins: number;
  losses: number;
  /** 0..1 (wins / trades). */
  winRate: number;
  netUsd: number;
  netPoints: number;
  avgWin: number;
  avgLoss: number;
  /** Gross profit / gross loss; Infinity without losses (null without trades). */
  profitFactor: number | null;
  /** Average $ per trade. */
  expectancy: number;
  avgR: number | null;
  /** Largest peak-to-trough fall of the equity curve (positive number). */
  maxDrawdown: number;
  /** Cumulative $ after each trade (exit time order). */
  equity: number[];
}

export function sortByExit(trades: readonly JournalTrade[]): JournalTrade[] {
  return trades.slice().sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);
}

export function computeStats(trades: readonly JournalTrade[]): Stats {
  const sorted = sortByExit(trades);
  let wins = 0;
  let losses = 0;
  let gp = 0;
  let gl = 0;
  let pts = 0;
  let eq = 0;
  let peak = 0;
  let dd = 0;
  let rSum = 0;
  let rN = 0;
  const equity: number[] = [];
  for (const t of sorted) {
    if (t.pnlUsd > 0) {
      wins++;
      gp += t.pnlUsd;
    } else if (t.pnlUsd < 0) {
      losses++;
      gl += -t.pnlUsd;
    }
    pts += t.pnlPoints;
    eq += t.pnlUsd;
    equity.push(eq);
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
    if (t.r !== null) {
      rSum += t.r;
      rN++;
    }
  }
  const n = sorted.length;
  return {
    trades: n,
    wins,
    losses,
    winRate: n ? wins / n : 0,
    netUsd: eq,
    netPoints: pts,
    avgWin: wins ? gp / wins : 0,
    avgLoss: losses ? -gl / losses : 0,
    profitFactor: n === 0 ? null : gl > 0 ? gp / gl : gp > 0 ? Infinity : 0,
    expectancy: n ? eq / n : 0,
    avgR: rN ? rSum / rN : null,
    maxDrawdown: dd,
    equity,
  };
}

export interface Bucket {
  key: string;
  trades: number;
  pnlUsd: number;
  wins: number;
}

function group(trades: readonly JournalTrade[], keyOf: (t: JournalTrade) => string): Bucket[] {
  const m = new Map<string, Bucket>();
  for (const t of trades) {
    const k = keyOf(t);
    let b = m.get(k);
    if (!b) m.set(k, (b = { key: k, trades: 0, pnlUsd: 0, wins: 0 }));
    b.trades++;
    b.pnlUsd += t.pnlUsd;
    if (t.pnlUsd > 0) b.wins++;
  }
  return [...m.values()];
}

const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Weekday (Mon..Sun) and hour (0..23) of a unix time in `tz`. */
export function localParts(t: number, tz: string): { weekday: number; hour: number } {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(t * 1000));
  const wd = p.find((x) => x.type === 'weekday')?.value ?? 'Mon';
  const hr = Number(p.find((x) => x.type === 'hour')?.value ?? 0);
  const idx = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(wd);
  return { weekday: idx < 0 ? 0 : idx, hour: hr % 24 };
}

export function bySetup(trades: readonly JournalTrade[]): Bucket[] {
  return group(trades, (t) => t.setup.trim() || '(none)').sort((a, b) => b.pnlUsd - a.pnlUsd);
}

/** Entry weekday buckets in Mon..Sun order (only weekdays that have trades). */
export function byWeekday(trades: readonly JournalTrade[], tz = 'UTC'): Bucket[] {
  return group(trades, (t) => WD[localParts(t.entryTime, tz).weekday]).sort((a, b) => WD.indexOf(a.key) - WD.indexOf(b.key));
}

/** Entry hour buckets (00..23). */
export function byHour(trades: readonly JournalTrade[], tz = 'UTC'): Bucket[] {
  return group(trades, (t) => String(localParts(t.entryTime, tz).hour).padStart(2, '0')).sort((a, b) => a.key.localeCompare(b.key));
}

export interface Filter {
  /** Inclusive unix seconds bounds on the exit time. */
  from?: number | null;
  to?: number | null;
  symbol?: string;
  tag?: string;
  setup?: string;
  result?: 'all' | 'win' | 'loss';
}

export function applyFilter(trades: readonly JournalTrade[], f: Filter): JournalTrade[] {
  return trades.filter((t) => {
    if (f.from != null && t.exitTime < f.from) return false;
    if (f.to != null && t.exitTime > f.to) return false;
    if (f.symbol && t.symbol !== f.symbol) return false;
    if (f.tag && !t.tags.includes(f.tag)) return false;
    if (f.setup && t.setup !== f.setup) return false;
    if (f.result === 'win' && !(t.pnlUsd > 0)) return false;
    if (f.result === 'loss' && !(t.pnlUsd < 0)) return false;
    return true;
  });
}
