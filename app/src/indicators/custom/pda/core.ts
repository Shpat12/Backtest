/**
 * PD arrays + last push fib. Pure functions, no app dependencies except tz.ts.
 * Everything works on 1-minute (or the dataset's base) columnar arrays; `Market.off` is an optional
 * back-adjustment offset per bar (older contracts moved by the roll gap). The app has no contract column, so it
 * runs with off = null (raw prices).
 */
import { nyOffset } from '../tz';

export const TICK = 0.25;
export const FIB = [2.5, 2.75, 3.33, 4.33, 5.25, 5.66, 6.66, 7.0] as const;
export const TFS = ['1m', '3m', '5m', '15m', '1h', '4h', 'D', 'W', 'M'] as const;
export type Tf = (typeof TFS)[number];
export const MINUTES: Record<string, number> = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '1h': 60 };
export const KINDS = ['FVG', 'LV', 'VI', 'OB', 'BRK', 'MB', 'RB', 'ST', 'IT', 'LT'] as const;
export type Kind = (typeof KINDS)[number];
export const SIDES = ['bull', 'bear', 'high', 'low'] as const;
export const SUBS = ['edge', 'ce', 'mt', 'fill', 'body', 'wick', 'high', 'low'] as const;

export interface Market {
  n: number;
  /** bar open, unix seconds UTC */
  ts: Float64Array;
  o: Float64Array;
  h: Float64Array;
  l: Float64Array;
  c: Float64Array;
  /** Back-adjustment offsets (adjusted = raw + off); null = raw prices. */
  off: Float64Array | null;
}

export interface TfBars {
  n: number;
  s: Int32Array;
  e: Int32Array;
  o: Float64Array;
  c: Float64Array;
  h: Float64Array;
  l: Float64Array;
}

/** `max(a, b)` (returns a unless b > a: differs from Math.max for NaN). */
const pymax = (a: number, b: number): number => (b > a ? b : a);

// ---------------------------------------------------------------------------------------------------- bars / calendar

class IntList {
  a = new Int32Array(1024);
  n = 0;
  push(v: number): void {
    if (this.n === this.a.length) {
      const b = new Int32Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = v;
  }
  done(): Int32Array {
    return this.a.slice(0, this.n);
  }
}

function reduce(M: Market, s: Int32Array): TfBars {
  const n = s.length;
  const e = new Int32Array(n);
  const o = new Float64Array(n);
  const c = new Float64Array(n);
  const h = new Float64Array(n);
  const l = new Float64Array(n);
  const Mh = M.h;
  const Ml = M.l;
  for (let k = 0; k < n; k++) {
    const a = s[k];
    const b = k + 1 < n ? s[k + 1] : M.n;
    e[k] = b;
    o[k] = M.o[a];
    c[k] = M.c[b - 1];
    let hh = Mh[a];
    let ll = Ml[a];
    for (let i = a + 1; i < b; i++) {
      const x = Mh[i];
      const y = Ml[i];
      if (x > hh) hh = x;
      if (y < ll) ll = y;
    }
    h[k] = hh;
    l[k] = ll;
  }
  return { n, s, e, o, c, h, l };
}

/** Bars made of groups of consecutive `src` bars; `gs` = index in src of each group's first bar. */
function merge(src: TfBars, gs: number[]): TfBars {
  const n = gs.length;
  const s = new Int32Array(n);
  const e = new Int32Array(n);
  const o = new Float64Array(n);
  const c = new Float64Array(n);
  const h = new Float64Array(n);
  const l = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const a = gs[k];
    const b = k + 1 < n ? gs[k + 1] : src.n;
    s[k] = src.s[a];
    e[k] = src.e[b - 1];
    o[k] = src.o[a];
    c[k] = src.c[b - 1];
    let hh = src.h[a];
    let ll = src.l[a];
    for (let i = a + 1; i < b; i++) {
      if (src.h[i] > hh) hh = src.h[i];
      if (src.l[i] < ll) ll = src.l[i];
    }
    h[k] = hh;
    l[k] = ll;
  }
  return { n, s, e, o, c, h, l };
}

/** days since 1970-01-01 -> year*12+month (month 1..12) */
function monthKey(z0: number): number {
  const z = z0 + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const m = mp < 10 ? mp + 3 : mp - 9;
  const y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  return y * 12 + m;
}

/** Caches the bars of every tf of one Market (4h/D are New York 18:00 session based, W/M derived from D). */
export class Bars4 {
  private cache = new Map<string, TfBars>();
  private tdoD: Int32Array | null = null;
  constructor(readonly M: Market) {}

  private calendar(): void {
    const { M } = this;
    const d = new IntList();
    const h4 = new IntList();
    const tdoList = new IntList();
    let winEnd = -1;
    let off1 = 0;
    let uni = true;
    let pTdo = NaN;
    let pK4 = NaN;
    const ts = M.ts;
    for (let i = 0; i < M.n; i++) {
      const t = ts[i];
      if (t >= winEnd) {
        winEnd = t + 43200;
        off1 = nyOffset(t);
        uni = off1 === nyOffset(winEnd - 1);
      }
      const ny = t + (uni ? off1 : nyOffset(t));
      const tdo = Math.floor((ny + 21600) / 86400);
      const m = (Math.floor(ny / 60) % 1440) - 1080;
      const k4 = tdo * 6 + Math.floor((m < 0 ? m + 1440 : m) / 240);
      if (tdo !== pTdo) {
        d.push(i);
        tdoList.push(tdo);
        pTdo = tdo;
      }
      if (k4 !== pK4) {
        h4.push(i);
        pK4 = k4;
      }
    }
    this.cache.set('D', reduce(M, d.done()));
    this.cache.set('4h', reduce(M, h4.done()));
    this.tdoD = tdoList.done();
  }

  get(tf: Tf): TfBars {
    let b = this.cache.get(tf);
    if (b) return b;
    const { M } = this;
    const mn = MINUTES[tf];
    if (mn) {
      const sec = mn * 60;
      const s = new IntList();
      let pk = NaN;
      for (let i = 0; i < M.n; i++) {
        const k = Math.floor(M.ts[i] / sec);
        if (k !== pk) {
          s.push(i);
          pk = k;
        }
      }
      b = reduce(M, s.done());
    } else {
      if (!this.cache.has('D')) this.calendar();
      if (tf === 'W' || tf === 'M') {
        const D = this.cache.get('D')!;
        const tdo = this.tdoD!;
        const gs: number[] = [];
        let pk = NaN;
        for (let i = 0; i < D.n; i++) {
          const k = tf === 'W' ? Math.floor((tdo[i] + 3) / 7) : monthKey(tdo[i]);
          if (k !== pk) {
            gs.push(i);
            pk = k;
          }
        }
        b = merge(D, gs);
      } else b = this.cache.get(tf)!;
    }
    this.cache.set(tf, b);
    return b;
  }

  /** trading day (NY 18:00 session) of the D bars, for the fib's R lookup */
  tdo(): Int32Array {
    this.get('D');
    return this.tdoD!;
  }
}

// ---------------------------------------------------------------------------------------------------- first touch

/** first index >= start where high >= x (up) / low <= x (down); -1 never. 3 levels of 64-blocks make it ~O(300) per query. */
export class Toucher {
  private H: Float64Array[];
  private Lw: Float64Array[];
  constructor(private M: Market) {
    this.H = this.build(M.h, true);
    this.Lw = this.build(M.l, false);
  }
  private build(a: Float64Array, max: boolean): Float64Array[] {
    const out: Float64Array[] = [a];
    let cur: Float64Array = a;
    for (let lv = 0; lv < 3; lv++) {
      const n = (cur.length + 63) >> 6;
      const nx = new Float64Array(n);
      for (let b = 0; b < n; b++) {
        const lo = b << 6;
        const hi = Math.min(cur.length, lo + 64);
        let v = cur[lo];
        if (max) for (let i = lo + 1; i < hi; i++) { if (cur[i] > v) v = cur[i]; }
        else for (let i = lo + 1; i < hi; i++) { if (cur[i] < v) v = cur[i]; }
        nx[b] = v;
      }
      out.push(nx);
      cur = nx;
      if (n <= 1) break;
    }
    return out;
  }
  first(start: number, x: number, up: boolean): number {
    const M = this.M;
    if (start >= M.n || start < 0) return start < 0 ? this.first(0, x, up) : -1;
    const L = up ? this.H : this.Lw;
    const top = L.length - 1;
    let lvl = 0;
    let i = start;
    for (;;) {
      const arr = L[lvl];
      const len = arr.length;
      const lim = lvl === top ? len : Math.min(len, ((i >> 6) + 1) << 6);
      if (up) {
        for (; i < lim; i++) if (arr[i] >= x) return this.descend(L, lvl, i, x, up);
      } else {
        for (; i < lim; i++) if (arr[i] <= x) return this.descend(L, lvl, i, x, up);
      }
      if (lvl === top) return -1;
      i = (lim + 63) >> 6;
      lvl++;
    }
  }
  private descend(L: Float64Array[], lvl: number, i: number, x: number, up: boolean): number {
    while (lvl > 0) {
      const arr = L[lvl - 1];
      let j = i << 6;
      if (up) while (!(arr[j] >= x)) j++;
      else while (!(arr[j] <= x)) j++;
      i = j;
      lvl--;
    }
    return i;
  }
}

// ---------------------------------------------------------------------------------------------------- PD arrays

export interface PdTable {
  n: number;
  kind: Uint8Array;
  tf: Uint8Array;
  side: Uint8Array;
  sub: Uint8Array;
  /** raw chart price (adjusted minus offset when off given) */
  price: Float64Array;
  /** price in the adjusted series (the one the detection works on) */
  adj: Float64Array;
  /** unix seconds */
  formed: Float64Array;
  /** unix seconds, NaN = untouched */
  touched: Float64Array;
}

class Rows {
  cap = 4096;
  n = 0;
  kind = new Uint8Array(this.cap);
  tf = new Uint8Array(this.cap);
  side = new Uint8Array(this.cap);
  sub = new Uint8Array(this.cap);
  px = new Float64Array(this.cap);
  form = new Int32Array(this.cap);
  touch = new Int32Array(this.cap);
  add(kind: number, tf: number, side: number, sub: number, px: number, form: number, touch: number): void {
    if (this.n === this.cap) {
      this.cap *= 2;
      const g = <T extends Uint8Array | Float64Array | Int32Array>(a: T): T => {
        const b = new (a.constructor as new (n: number) => T)(this.cap);
        b.set(a);
        return b;
      };
      this.kind = g(this.kind); this.tf = g(this.tf); this.side = g(this.side); this.sub = g(this.sub);
      this.px = g(this.px); this.form = g(this.form); this.touch = g(this.touch);
    }
    const i = this.n++;
    this.kind[i] = kind; this.tf[i] = tf; this.side[i] = side; this.sub[i] = sub;
    this.px[i] = px; this.form[i] = form; this.touch[i] = touch;
  }
}

const K = { FVG: 0, LV: 1, VI: 2, OB: 3, BRK: 4, MB: 5, RB: 6, ST: 7, IT: 8, LT: 9 };
const S = { bull: 0, bear: 1, high: 2, low: 3 };
const U = { edge: 0, ce: 1, mt: 2, fill: 3, body: 4, wick: 5, high: 6, low: 7 };

/** pivots among pivots (lower neighbours on both sides for highs); returns the pivots and their right neighbours */
function nest(idx: Int32Array | number[], val: (k: number) => number, higher: boolean): [number[], number[]] {
  const a: number[] = [];
  const r: number[] = [];
  for (let k = 1; k < idx.length - 1; k++) {
    const v = val(k);
    const ok = higher ? v > val(k - 1) && v > val(k + 1) : v < val(k - 1) && v < val(k + 1);
    if (ok) {
      a.push(idx[k]);
      r.push(idx[k + 1]);
    }
  }
  return [a, r];
}

/** index of the first element >= v in sorted arr (numpy searchsorted left) */
function lowerBound(arr: ArrayLike<number>, v: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (arr[m] < v) lo = m + 1;
    else hi = m;
  }
  return lo;
}

export function atrOf(h: Float64Array, l: Float64Array): Float64Array {
  // pd.Series(h - l).rolling(20, min_periods=5).mean().shift(1).bfill()
  const n = h.length;
  const atr = new Float64Array(n).fill(NaN);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    // window ending at i-1
    if (i >= 1) {
      sum += h[i - 1] - l[i - 1];
      if (i - 1 - 20 >= 0) sum -= h[i - 21] - l[i - 21];
      const cnt = Math.min(i, 20);
      if (cnt >= 5) atr[i] = sum / cnt;
    }
  }
  let first = -1;
  for (let i = 0; i < n; i++) if (!Number.isNaN(atr[i])) { first = i; break; }
  if (first > 0) for (let i = 0; i < first; i++) atr[i] = atr[first];
  return atr;
}

export function pdArrays(M: Market, tfs: readonly Tf[], B?: Bars4, T?: Toucher, startSec = -Infinity): PdTable {
  B = B ?? new Bars4(M);
  T = T ?? new Toucher(M);
  const rows = new Rows();
  const first = (st: number, x: number, up: boolean) => T!.first(st, x, up);
  const add = (kind: number, tfc: number, side: number, sub: number, px: number, form: number, touch: number) => {
    if (form < M.n) rows.add(kind, tfc, side, sub, px, form, touch);
  };

  for (const tf of tfs) {
    const tfc = TFS.indexOf(tf);
    const bars = B.get(tf);
    const { s, e, o, h, l, c, n } = bars;
    const atr = atrOf(h, l);
    const jl: number[] = [];
    for (let j = 1; j < n - 1; j++) jl.push(j);
    const sth: number[] = [];
    const stl: number[] = [];
    for (let j = 1; j < n - 1; j++) {
      if (h[j] > h[j - 1] && h[j] > h[j + 1]) sth.push(j);
      if (l[j] < l[j - 1] && l[j] < l[j + 1]) stl.push(j);
    }
    // FVG / LV
    for (const bull of [true, false]) {
      for (const k of jl) {
        if (bull ? !(h[k - 1] < l[k + 1]) : !(l[k - 1] > h[k + 1])) continue;
        const lo = bull ? h[k - 1] : h[k + 1];
        const hi = bull ? l[k + 1] : l[k - 1];
        if (hi - lo < pymax(TICK, 0.05 * atr[k])) continue;
        const kind = hi - lo >= atr[k] ? K.LV : K.FVG;
        const form = e[k + 1];
        const edge = bull ? hi : lo;
        const tch = first(form, edge, !bull);
        const sd = bull ? S.bull : S.bear;
        add(kind, tfc, sd, U.edge, edge, form, tch);
        add(kind, tfc, sd, U.ce, (lo + hi) / 2, form, tch);
      }
    }
    // VI
    for (let k = 1; k < n; k++) {
      const g = o[k] - c[k - 1];
      if (Math.abs(g) < pymax(2 * TICK, 0.05 * atr[k])) continue;
      const form = s[k] + 1;
      const tch = first(form, c[k - 1], g < 0);
      const sd = g > 0 ? S.bull : S.bear;
      add(K.VI, tfc, sd, U.fill, c[k - 1], form, tch);
      add(K.VI, tfc, sd, U.ce, (c[k - 1] + o[k]) / 2, form, tch);
    }
    // ST / IT / LT
    const [ith, ithR] = nest(sth, (k) => h[sth[k]], true);
    const [itl, itlR] = nest(stl, (k) => l[stl[k]], false);
    const [lth] = nest(ith, (k) => h[ith[k]], true);
    const [ltl] = nest(itl, (k) => l[itl[k]], false);
    const rightOf = (idx: number[], src: number[], srcr: number[]): number[] =>
      idx.map((x) => srcr[Math.min(lowerBound(src, x) + 1, srcr.length - 1)] + 1);
    const groups: [number, number[], number[], boolean][] = [
      [K.ST, sth, sth.map((x) => x + 1), true],
      [K.ST, stl, stl.map((x) => x + 1), false],
      [K.IT, ith, ithR.map((x) => x + 1), true],
      [K.IT, itl, itlR.map((x) => x + 1), false],
      [K.LT, lth, rightOf(lth, ith, ithR), true],
      [K.LT, ltl, rightOf(ltl, itl, itlR), false],
    ];
    for (const [kind, idx, right, hi] of groups) {
      for (let q = 0; q < idx.length; q++) {
        const k = idx[q];
        const r = right[q];
        if (r >= n) continue;
        const px = hi ? h[k] : l[k];
        let bad = false;
        if (hi) {
          for (let i = k + 1; i <= r; i++) if (h[i] > px) { bad = true; break; }
        } else {
          for (let i = k + 1; i <= r; i++) if (l[i] < px) { bad = true; break; }
        }
        if (bad) continue;
        const sd = hi ? S.high : S.low;
        add(kind, tfc, sd, hi ? U.high : U.low, px, e[r], first(e[r], px, hi));
      }
    }
    // OB
    for (const [piv, bull] of [[stl, true], [sth, false]] as [number[], boolean][]) {
      for (const k of piv) {
        let q = -1;
        let best = -1;
        for (const x of [k - 2, k - 1, k]) {
          if (x < 0) continue;
          if (bull ? !(c[x] < o[x]) : !(c[x] > o[x])) continue;
          const sz = Math.abs(o[x] - c[x]);
          if (sz > best) { best = sz; q = x; }
        }
        if (q < 0) continue;
        let v = -1;
        const lim = Math.min(n, q + 11);
        for (let r = k + 1; r < lim; r++) {
          if (bull ? h[r] > h[q] : l[r] < l[q]) { v = r; break; }
        }
        if (v < 0) continue;
        const edge = bull ? h[q] : l[q];
        const form = e[v];
        const tch = first(form, edge, !bull);
        const sd = bull ? S.bull : S.bear;
        add(K.OB, tfc, sd, U.edge, edge, form, tch);
        add(K.OB, tfc, sd, U.mt, (o[q] + c[q]) / 2, form, tch);
      }
    }
    // BRK / MB
    const seqK: number[] = [];
    const seqT: number[] = [];
    {
      let a = 0;
      let b = 0;
      // sorted by (k, type) with type -1 (low) before 1 (high)
      while (a < sth.length || b < stl.length) {
        if (b < stl.length && (a >= sth.length || stl[b] <= sth[a])) { seqK.push(stl[b++]); seqT.push(-1); }
        else { seqK.push(sth[a++]); seqT.push(1); }
      }
    }
    for (let i3 = 2; i3 < seqK.length; i3++) {
      const k3 = seqK[i3];
      const t3 = seqT[i3];
      let ky = -1;
      for (let x = i3 - 1; x >= Math.max(0, i3 - 6); x--) if (seqT[x] !== t3) { ky = seqK[x]; break; }
      if (ky < 0) continue;
      let k1 = -1;
      for (let x = i3 - 1; x >= Math.max(0, i3 - 8); x--) if (seqT[x] === t3 && seqK[x] < ky) { k1 = seqK[x]; break; }
      if (k1 < 0) continue;
      const bull = t3 === -1;
      const kind = bull ? (l[k3] < l[k1] ? K.BRK : K.MB) : h[k3] > h[k1] ? K.BRK : K.MB;
      const lvl = bull ? h[ky] : l[ky];
      const stop = bull ? l[k3] : h[k3];
      let r = k3 + 2;
      const end = Math.min(n, k3 + 60);
      while (r < end) {
        if (bull ? l[r] < stop : h[r] > stop) { r = end; break; }
        if (bull ? c[r] > lvl : c[r] < lvl) break;
        r++;
      }
      if (r >= end) continue;
      const form = e[r];
      const tch = first(form, lvl, !bull);
      const sd = bull ? S.bull : S.bear;
      add(kind, tfc, sd, U.edge, lvl, form, tch);
      add(kind, tfc, sd, U.ce, (h[ky] + l[ky]) / 2, form, tch);
    }
    // RB
    for (const [piv, bull] of [[stl, true], [sth, false]] as [number[], boolean][]) {
      for (const k of piv) {
        if (k + 1 >= n || h[k] <= l[k]) continue;
        const wick = bull ? Math.min(o[k], c[k]) - l[k] : h[k] - Math.max(o[k], c[k]);
        if (wick < 0.4 * (h[k] - l[k])) continue;
        let body: number;
        if (bull) {
          let m = Infinity;
          for (let q = k - 1; q <= k + 1; q++) m = Math.min(m, Math.min(o[q], c[q]));
          body = Math.max(m, l[k]);
        } else {
          let m = -Infinity;
          for (let q = k - 1; q <= k + 1; q++) m = Math.max(m, Math.max(o[q], c[q]));
          body = Math.min(m, h[k]);
        }
        const form = e[k + 1];
        const tch = first(form, body, !bull);
        const sd = bull ? S.bull : S.bear;
        add(K.RB, tfc, sd, U.body, body, form, tch);
        add(K.RB, tfc, sd, U.wick, bull ? l[k] : h[k], form, tch);
      }
    }
  }
  // sort by formed (stable in append order), filter formed >= startSec
  const nR = rows.n;
  const keys = new Float64Array(nR);
  const SH = 67108864; // 2^26 rows max
  for (let i = 0; i < nR; i++) keys[i] = rows.form[i] * SH + i;
  keys.sort();
  const out: PdTable = {
    n: 0, kind: new Uint8Array(nR), tf: new Uint8Array(nR), side: new Uint8Array(nR), sub: new Uint8Array(nR),
    price: new Float64Array(nR), adj: new Float64Array(nR), formed: new Float64Array(nR), touched: new Float64Array(nR),
  };
  let m = 0;
  for (let q = 0; q < nR; q++) {
    const i = keys[q] % SH;
    const form = rows.form[i];
    const ft = M.ts[form];
    if (ft < startSec) continue;
    out.kind[m] = rows.kind[i]; out.tf[m] = rows.tf[i]; out.side[m] = rows.side[i]; out.sub[m] = rows.sub[i];
    out.adj[m] = rows.px[i];
    out.price[m] = M.off ? rows.px[i] - M.off[form] : rows.px[i];
    out.formed[m] = ft;
    out.touched[m] = rows.touch[i] >= 0 ? M.ts[rows.touch[i]] : NaN;
    m++;
  }
  out.n = m;
  return out;
}

// ---------------------------------------------------------------------------------------------------- last push fib

export const unitOf = (LR: number): [number, string] => (LR < 0.05 ? [3.0, '3x'] : LR < 0.15 ? [1.0, 'x'] : LR < 0.45 ? [1 / 3, '/3'] : [1 / 9, '/9']);

export interface FibSetup {
  type: 'top' | 'bottom';
  pushStartTime: number;
  extremeTime: number;
  confirmTime: number;
  pushStart: number;
  extreme: number;
  L: number;
  R: number;
  LR: number;
  unit: string;
  unitValue: number;
  /** n2.5 ... n7 */
  normal: number[];
  /** d2.5 ... d7 */
  dynamic: number[];
}

function median20(a: Float64Array, end: number): number {
  const w = Array.from(a.subarray(end - 20, end)).sort((x, y) => x - y);
  return (w[9] + w[10]) / 2;
}

export function fib(M: Market, B: Bars4, tfMin = 15, zz = 0.25, startSec = -Infinity): FibSetup[] {
  const D = B.get('D');
  const nD = D.n;
  const Rday = new Float64Array(nD).fill(NaN);
  const rng = new Float64Array(nD);
  for (let i = 0; i < nD; i++) rng[i] = D.h[i] - D.l[i];
  for (let i = 20; i < nD; i++) Rday[i] = median20(rng, i); // median of the 20 days before day i
  const F = tfMin === 1 || tfMin === 3 || tfMin === 5 || tfMin === 15 || tfMin === 60 ? B.get((tfMin === 60 ? '1h' : `${tfMin}m`) as Tf) : buildMinutes(M, tfMin);
  const { s, e, h, l, n } = F;
  const Rb = new Float64Array(n);
  {
    let di = 0;
    for (let j = 0; j < n; j++) {
      while (di + 1 < nD && D.s[di + 1] <= s[j]) di++;
      Rb[j] = Rday[di];
    }
  }
  // zigzag zz x R
  const piv: [number, number][] = [];
  let d = 0;
  let hi = h[0];
  let hj = 0;
  let lo = l[0];
  let lj = 0;
  for (let j = 1; j < n; j++) {
    const thr = zz * Rb[j];
    if (!(thr > 0)) continue;
    if (d >= 0 && h[j] > hi) { hi = h[j]; hj = j; }
    if (d <= 0 && l[j] < lo) { lo = l[j]; lj = j; }
    if (d >= 0 && hi - l[j] >= thr) { piv.push([hj, 1]); d = -1; lo = l[j]; lj = j; }
    else if (d <= 0 && h[j] - lo >= thr) { piv.push([lj, -1]); d = 1; hi = h[j]; hj = j; }
  }
  const fh: number[] = [];
  const fl: number[] = [];
  for (let j = 1; j < n - 1; j++) {
    if (h[j] > h[j - 1] && h[j] >= h[j + 1]) fh.push(j);
    if (l[j] < l[j - 1] && l[j] <= l[j + 1]) fl.push(j);
  }
  const rows: FibSetup[] = [];
  const Mh = M.h;
  const Ml = M.l;
  for (let q = 1; q < piv.length; q++) {
    const [j, typ] = piv[q];
    const jprev = piv[q - 1][0];
    const R = Rb[j];
    if (!(R > 0)) continue;
    const sw = typ === 1 ? fl : fh;
    // last swing with jprev <= sw < j
    const p = lowerBound(sw, j) - 1;
    const jo = p >= 0 && sw[p] >= jprev ? sw[p] : jprev;
    let ip: number;
    let P: number;
    let O: number;
    let io: number;
    if (typ === 1) {
      ip = argExt(Mh, s[j], e[j], true); P = Mh[ip]; O = l[jo]; io = argExt(Ml, s[jo], e[jo], false);
    } else {
      ip = argExt(Ml, s[j], e[j], false); P = Ml[ip]; O = h[jo]; io = argExt(Mh, s[jo], e[jo], true);
    }
    if (io >= ip) continue;
    // a clean push: nothing beyond the extreme or beyond the start between them
    if (typ === 1) {
      let bad = false;
      for (let i = io; i < ip; i++) if (Mh[i] > P) { bad = true; break; }
      if (!bad) for (let i = io + 1; i <= ip; i++) if (Ml[i] < O) { bad = true; break; }
      if (bad) continue;
    } else {
      let bad = false;
      for (let i = io; i < ip; i++) if (Ml[i] < P) { bad = true; break; }
      if (!bad) for (let i = io + 1; i <= ip; i++) if (Mh[i] > O) { bad = true; break; }
      if (bad) continue;
    }
    const L = Math.abs(P - O);
    if (L < pymax(1.0, 0.02 * R)) continue;
    // confirmation: price zz x R away from the extreme before it goes beyond it
    const wEnd = Math.min(M.n, ip + 1 + 20 * 1380);
    let ic = -1;
    for (let i = ip + 1; i < wEnd; i++) {
      if (typ === 1 ? P - Ml[i] >= zz * R : Mh[i] - P >= zz * R) { ic = i; break; }
      if (typ === 1 ? Mh[i] > P : Ml[i] < P) break;
    }
    if (ic < 0) continue;
    const [u, ulab] = unitOf(L / R);
    const off = M.off ? M.off[ip] : 0;
    const cft = M.ts[ic];
    if (cft < startSec) continue;
    const normal: number[] = [];
    const dynamic: number[] = [];
    for (const f of FIB) normal.push(P - off - typ * f * L);
    for (const f of FIB) dynamic.push(P - off - typ * f * u * L);
    rows.push({
      type: typ === 1 ? 'top' : 'bottom', pushStartTime: M.ts[io], extremeTime: M.ts[ip], confirmTime: cft,
      pushStart: O - off, extreme: P - off, L, R, LR: L / R, unit: ulab, unitValue: u, normal, dynamic,
    });
  }
  return rows;
}

function argExt(a: Float64Array, from: number, to: number, max: boolean): number {
  let bi = from;
  let bv = a[from];
  for (let i = from + 1; i < to; i++) {
    if (max ? a[i] > bv : a[i] < bv) { bv = a[i]; bi = i; }
  }
  return bi;
}

/** bars of an arbitrary minute size (key = ts // (m * 60)) */
function buildMinutes(M: Market, minutes: number): TfBars {
  const sec = minutes * 60;
  const s = new IntList();
  let pk = NaN;
  for (let i = 0; i < M.n; i++) {
    const k = Math.floor(M.ts[i] / sec);
    if (k !== pk) { s.push(i); pk = k; }
  }
  return reduce(M, s.done());
}
