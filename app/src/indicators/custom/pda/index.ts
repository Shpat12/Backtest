/**
 * PD arrays (FVG, LV, VI, OB, BRK, MB, RB, ST/IT/LT) + last push fib.
 * Prices are the raw chart prices (the app ignores the CSV contract column, so there is no back-adjustment).
 */
import { TIMEFRAME_SECONDS, type Bars, type Timeframe } from '../../../types';
import type { ComputeContext, GBox, GLine, GLabel, Graphics, GraphicsGroupDef, IndicatorDef, IndicatorResult, InputDef, InputValues } from '../../types';
import { Bars4, FIB, KINDS, MINUTES, SIDES, SUBS, TFS, fib, pdArrays, type FibSetup, type Kind, type Market, type PdTable, type Tf } from './core';

export { pdArrays, fib, Bars4, Toucher } from './core';

const DAY = 86400;
const WARMUP_DAYS = 45; // 45 days before the start warm up R and the ATR

const KIND_COL: Record<Kind, string> = {
  FVG: '#2962ff', LV: '#00bcd4', VI: '#9c27b0', OB: '#ff9800', BRK: '#e91e63', MB: '#8bc34a', RB: '#ffeb3b', ST: '#78909c', IT: '#b0bec5', LT: '#ffffff',
};
const KIND_TITLE: Record<Kind, string> = {
  FVG: 'FVG (fair value gap)', LV: 'LV (liquidity void, gap >= 1 ATR)', VI: 'VI (volume imbalance)', OB: 'OB (order block)', BRK: 'BRK (breaker)',
  MB: 'MB (mitigation block)', RB: 'RB (rejection block)', ST: 'ST (short term highs/lows)', IT: 'IT (intermediate term highs/lows)', LT: 'LT (long term highs/lows)',
};
const KIND_DEFAULT: Record<Kind, boolean> = { FVG: true, LV: true, VI: true, OB: true, BRK: true, MB: true, RB: true, ST: false, IT: true, LT: true };
const TF_DEFAULT: Record<string, boolean> = { '1m': false, '3m': false, '5m': false, '15m': false, '1h': true, '4h': true, D: true, W: true, M: true };
const TF_LABEL: Record<string, string> = { '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', D: 'D', W: 'W', M: 'M' };
const TF_SECONDS: Record<string, number> = { '1m': 60, '3m': 180, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, D: 86400, W: 604800, M: 2592000 };
const FIB_COL = '#f7c948';
const FIB_MAIN = '#787b86';
const PUSH_COL = '#f47230';

const inputs: InputDef[] = [
  ...TFS.map((tf): InputDef => ({ id: `tf_${tf}`, label: `PD arrays on ${TF_LABEL[tf]}`, type: 'bool', default: TF_DEFAULT[tf] })),
  ...KINDS.map((k): InputDef => ({ id: `kind_${k}`, label: `Show ${k}`, type: 'bool', default: KIND_DEFAULT[k] })),
  { id: 'showTouched', label: 'Show touched (mitigated) levels', type: 'bool', default: false },
  { id: 'daysLtf', label: 'Lookback days: 1m 3m 5m 15m (0 = all, slow)', type: 'int', default: 30, min: 0, max: 6000 },
  { id: 'days1h', label: 'Lookback days: 1h (0 = all)', type: 'int', default: 365, min: 0, max: 6000 },
  { id: 'daysHtf', label: 'Lookback days: 4h D W M (0 = all)', type: 'int', default: 0, min: 0, max: 6000 },
  { id: 'style', label: 'Draw as', type: 'select', default: 'boxes', options: [{ value: 'boxes', label: 'Boxes' }, { value: 'lines', label: 'Lines' }] },
  { id: 'labels', label: 'Labels ("FVG 1h")', type: 'bool', default: true },
  { id: 'colorBy', label: 'Color by', type: 'select', default: 'kind', options: [{ value: 'kind', label: 'Kind' }, { value: 'side', label: 'Side (bull / bear)' }] },
  { id: 'bullColor', label: 'Bull / low color', type: 'color', default: '#089981' },
  { id: 'bearColor', label: 'Bear / high color', type: 'color', default: '#f23645' },
  ...KINDS.map((k): InputDef => ({ id: `col_${k}`, label: `${k} color`, type: 'color', default: KIND_COL[k] })),
  { id: 'fillAlpha', label: 'Box fill opacity (0..1)', type: 'number', default: 0.12, min: 0, max: 1, step: 0.02 },
  { id: 'fibMode', label: 'Last push fib', type: 'select', default: 'normal', options: [{ value: 'none', label: 'Off' }, { value: 'normal', label: 'Normal (unit L)' }, { value: 'dynamic', label: 'Dynamic (3x / x / :3 / :9)' }, { value: 'both', label: 'Both' }] },
  { id: 'fibTf', label: 'Fib chart minutes (--fib-tf)', type: 'int', default: 15, min: 1, max: 240 },
  { id: 'zz', label: 'Zigzag size x R (--zz)', type: 'number', default: 0.25, min: 0.01, max: 2, step: 0.01 },
  { id: 'fibAll', label: 'All setups (off = only the last)', type: 'bool', default: false },
  { id: 'fibDays', label: 'Fib lookback days (all setups)', type: 'int', default: 45, min: 1, max: 6000 },
  { id: 'fibColor', label: 'Fib level color', type: 'color', default: FIB_COL },
  { id: 'maxObjects', label: 'Max drawn objects', type: 'int', default: 200000, min: 1000, max: 2000000 },
];

const groups: GraphicsGroupDef[] = [
  ...KINDS.map((k) => ({ id: k, title: KIND_TITLE[k], visible: true })),
  { id: 'fib_normal', title: 'Fib normal (unit L)', visible: true },
  { id: 'fib_dynamic', title: 'Fib dynamic', visible: true },
];

const bool = (i: InputValues, k: string): boolean => i[k] === true;
const num = (i: InputValues, k: string, d: number): number => (typeof i[k] === 'number' && Number.isFinite(i[k] as number) ? (i[k] as number) : d);
const str = (i: InputValues, k: string, d = ''): string => (typeof i[k] === 'string' ? (i[k] as string) : d);

function rgba(hex: string, a: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const v = parseInt(m[1], 16);
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${a})`;
}

const empty = (): IndicatorResult => ({ kind: 'result', graphics: {} });

/** Market over bars[i0..] (zero copy). */
function sliceMarket(b: Bars, i0: number): Market {
  return { n: b.count - i0, ts: b.time.subarray(i0, b.count), o: b.open.subarray(i0, b.count), h: b.high.subarray(i0, b.count), l: b.low.subarray(i0, b.count), c: b.close.subarray(i0, b.count), off: null };
}

/** first bar at or after the UTC midnight `warmup` days + `days` before the last bar */
function startIndex(b: Bars, days: number, warmup: number): number {
  if (days <= 0) return 0;
  const lastT = b.time[b.count - 1];
  const t0 = Math.floor((lastT - (days + warmup) * DAY) / DAY) * DAY;
  let lo = 0;
  let hi = b.count;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (b.time[m] < t0) lo = m + 1;
    else hi = m;
  }
  return lo;
}

export interface PdOptions {
  tfs: Tf[];
  /** lookback days per tf class; 0 = all */
  daysLtf: number;
  days1h: number;
  daysHtf: number;
}

/** PD arrays of the requested tfs over `b` (the dataset's base bars). Each tf group is computed over its own lookback slice. */
export function detectPd(b: Bars, o: PdOptions): PdTable[] {
  const lastT = b.time[b.count - 1];
  const byDays = new Map<number, Tf[]>();
  for (const tf of o.tfs) {
    const d = MINUTES[tf] && tf !== '1h' ? o.daysLtf : tf === '1h' ? o.days1h : o.daysHtf;
    byDays.set(d, [...(byDays.get(d) ?? []), tf]);
  }
  const out: PdTable[] = [];
  for (const [days, tfs] of byDays) {
    const M = sliceMarket(b, startIndex(b, days, WARMUP_DAYS));
    if (M.n < 10) continue;
    out.push(pdArrays(M, tfs, undefined, undefined, days > 0 ? lastT - days * DAY : -Infinity));
  }
  return out;
}

const PAIR_KINDS = new Set<number>([0, 1, 2, 3, 4, 5, 6]); // FVG LV VI OB BRK MB RB have 2 rows, ST IT LT 1

interface Draw {
  kind: Kind;
  tf: Tf;
  side: number;
  formed: number;
  touched: number;
  /** [price, sub name] */
  lv: [number, string][];
}

function* levels(t: PdTable): Generator<Draw> {
  for (let i = 0; i < t.n; i++) {
    const k = t.kind[i];
    const two = PAIR_KINDS.has(k);
    const lv: [number, string][] = [[t.price[i], SUBS[t.sub[i]]]];
    if (two) {
      lv.push([t.price[i + 1], SUBS[t.sub[i + 1]]]);
      i++;
    }
    yield { kind: KINDS[k], tf: TFS[t.tf[i]], side: t.side[i], formed: t.formed[i], touched: t.touched[i], lv };
  }
}

/** Other end of the zone for kinds whose second row is the 50 % level (mirrored around it). */
function zone(d: Draw): [number, number] {
  const [a, b] = [d.lv[0][0], d.lv[1]?.[0] ?? d.lv[0][0]];
  if (d.lv.length < 2) return [a, a];
  if (d.kind === 'FVG' || d.kind === 'LV' || d.kind === 'VI' || d.kind === 'BRK' || d.kind === 'MB') return [a, 2 * b - a];
  return [a, b]; // OB: edge .. 50 % of the body; RB: body .. wick
}

function pdGraphics(tables: PdTable[], inp: InputValues, lastT: number, g: Graphics, maxObjects: number): { total: number; drawn: number } {
  const kinds = new Set(KINDS.filter((k) => bool(inp, `kind_${k}`)));
  const showTouched = bool(inp, 'showTouched');
  const boxes = str(inp, 'style', 'boxes') === 'boxes';
  const labels = bool(inp, 'labels');
  const bySide = str(inp, 'colorBy', 'kind') === 'side';
  const alpha = num(inp, 'fillAlpha', 0.12);
  const bull = str(inp, 'bullColor', '#089981');
  const bear = str(inp, 'bearColor', '#f23645');
  const draws: Draw[] = [];
  for (const t of tables) {
    for (const d of levels(t)) {
      if (!kinds.has(d.kind)) continue;
      if (!showTouched && !Number.isNaN(d.touched)) continue;
      draws.push(d);
    }
  }
  const total = draws.length;
  if (total > maxObjects) {
    draws.sort((a, b) => a.formed - b.formed);
    draws.splice(0, total - maxObjects); // keep the newest
  }
  const gb: GBox[] = (g.boxes = []);
  const gl: GLine[] = (g.lines = []);
  for (const d of draws) {
    const sideIdx = d.side;
    const up = SIDES[sideIdx] === 'bull' || SIDES[sideIdx] === 'low'; // solid = bull / low, dashed = bear / high
    const color = bySide ? (up ? bull : bear) : str(inp, `col_${d.kind}`, KIND_COL[d.kind]);
    const open = Number.isNaN(d.touched);
    const t2 = open ? Math.max(lastT, d.formed + TF_SECONDS[d.tf]) : d.touched;
    const text = labels ? `${d.kind} ${TF_LABEL[d.tf]}` : undefined;
    const dash = up ? 'solid' : 'dashed';
    if (boxes && d.lv.length === 2) {
      const [p1, p2] = zone(d);
      gb.push({
        group: d.kind, t1: d.formed, t2, p1, p2, fill: rgba(color, alpha), border: color, borderWidth: 1, borderDash: dash, extendRight: open,
        text, textColor: color, textSize: 9, textH: 'left', textV: 'top',
      });
    } else {
      d.lv.forEach(([p, sub], i) => {
        const single = d.lv.length === 1;
        gl.push({
          group: d.kind, t1: d.formed, p1: p, t2, p2: p, color, width: 1, dash, extendRight: open,
          text: labels && i === 0 ? (single ? `${d.kind} ${d.side === 2 ? 'H' : 'L'} ${TF_LABEL[d.tf]}` : `${text} ${sub}`) : undefined,
          textColor: color, textSize: 9, textPos: 'left', textSide: 'above',
        });
      });
    }
  }
  return { total, drawn: draws.length };
}

function fibGraphics(setups: FibSetup[], inp: InputValues, g: Graphics): void {
  const mode = str(inp, 'fibMode', 'normal');
  if (mode === 'none' || !setups.length) return;
  const color = str(inp, 'fibColor', FIB_COL);
  const lines = g.lines!;
  const modes: ('normal' | 'dynamic')[] = mode === 'both' ? ['normal', 'dynamic'] : [mode as 'normal' | 'dynamic'];
  setups.forEach((s, si) => {
    const last = si === setups.length - 1;
    const typ = s.type === 'top' ? 1 : -1;
    const tEnd = last ? s.confirmTime : setups[si + 1].confirmTime;
    for (const m of modes) {
      const group = m === 'normal' ? 'fib_normal' : 'fib_dynamic';
      const u = m === 'normal' ? 1 : s.unitValue;
      const vals = m === 'normal' ? s.normal : s.dynamic;
      lines.push({ group, t1: s.pushStartTime, p1: s.pushStart, t2: s.extremeTime, p2: s.extreme, color: PUSH_COL, width: 2 });
      const put = (y: number, lab: string, main: boolean) =>
        lines.push({
          group, t1: s.extremeTime, p1: y, t2: Math.max(tEnd, s.extremeTime + 60), p2: y, color: main ? FIB_MAIN : color, width: 1, dash: main ? 'solid' : 'dashed',
          extendRight: last, text: `${lab}  ${y.toFixed(2)}`, textColor: main ? FIB_MAIN : color, textSize: 10, textPos: 'left', textSide: 'above',
        });
      put(s.extreme, '0', true);
      put(s.extreme - typ * u * s.L, u === 1 ? '1' : `1 (= ${s.unit})`, true);
      FIB.forEach((f, k) => put(vals[k], `${f}`, false));
    }
  });
}

/** last push setups on the base bars; the slice is limited to the lookback (+ warm-up for R). */
export function detectFib(b: Bars, tfMin: number, zz: number, days: number): FibSetup[] {
  const M = sliceMarket(b, startIndex(b, days, WARMUP_DAYS));
  if (M.n < 100) return [];
  const startSec = b.time[b.count - 1] - days * DAY;
  return fib(M, new Bars4(M), tfMin, zz, startSec);
}

export const pda: IndicatorDef = {
  id: 'pda',
  name: 'PD arrays + last push fib',
  shortName: 'PDA',
  titleInputs: ['fibMode'],
  group: 'Custom',
  overlay: true,
  inputs,
  plots: [],
  graphicsGroups: groups,
  async compute(bars: Bars, inp: InputValues, ctx: ComputeContext): Promise<IndicatorResult> {
    if (bars.count === 0) return empty();
    // detection runs on the dataset's base bars (1m for the NQ file): touches are checked at that resolution
    const b = ctx.baseTimeframe && ctx.tf !== ctx.baseTimeframe ? await ctx.getBars(ctx.baseTimeframe) : bars;
    if (b.count < 10) return empty();
    const baseSec = ctx.baseTimeframe ? TIMEFRAME_SECONDS[ctx.baseTimeframe as Timeframe] : 60;
    const tfs = TFS.filter((tf) => bool(inp, `tf_${tf}`) && TF_SECONDS[tf] >= baseSec) as Tf[];
    const lastT = b.time[b.count - 1];
    const g: Graphics = { boxes: [], lines: [], labels: [] };
    const maxObjects = num(inp, 'maxObjects', 200000);
    let info = { total: 0, drawn: 0 };
    if (tfs.length) {
      const tables = detectPd(b, { tfs, daysLtf: num(inp, 'daysLtf', 30), days1h: num(inp, 'days1h', 365), daysHtf: num(inp, 'daysHtf', 0) });
      info = pdGraphics(tables, inp, lastT, g, maxObjects);
    }
    if (str(inp, 'fibMode', 'normal') !== 'none') {
      const days = bool(inp, 'fibAll') ? num(inp, 'fibDays', 45) : WARMUP_DAYS;
      const all = detectFib(b, num(inp, 'fibTf', 15), num(inp, 'zz', 0.25), days);
      fibGraphics(bool(inp, 'fibAll') ? all : all.slice(-1), inp, g);
    }
    if (info.total > info.drawn) {
      const w: GLabel = {
        time: lastT, price: b.close[b.count - 1], bg: '#f23645', color: '#ffffff', size: 11, align: 'right',
        text: `PDA: ${info.total} levels, drawing the newest ${info.drawn} (raise "Max drawn objects" or shorten the lookback)`,
      };
      g.labels!.push(w);
    }
    return { kind: 'result', graphics: g };
  },
};

export const defs: IndicatorDef[] = [pda];
