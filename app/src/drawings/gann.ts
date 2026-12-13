/** Gann box math and defaults (pure). */
import type { GannLevel, GannStyle } from '../types';

export const GANN_SLOTS = 7;

/** TradingView defaults: 0, .25, .382, .5, .618, .75, 1 all enabled. */
const DEFAULTS: [number, string][] = [
  [0, '#787b86'],
  [0.25, '#f23645'],
  [0.382, '#ff9800'],
  [0.5, '#4caf50'],
  [0.618, '#089981'],
  [0.75, '#00bcd4'],
  [1, '#787b86'],
];

export function defaultGannLevels(): GannLevel[] {
  return DEFAULTS.map(([value, color]) => ({ on: true, value, color }));
}

export function defaultGannStyle(): GannStyle {
  return {
    priceLevels: defaultGannLevels(),
    timeLevels: defaultGannLevels(),
    priceLeft: false,
    priceRight: true,
    priceBg: true,
    priceBgOpacity: 0.1,
    timeTop: false,
    timeBottom: true,
    timeBg: true,
    timeBgOpacity: 0.1,
    angles: false,
    reverse: false,
    oneColor: false,
    color: '#787b86',
    lineWidth: 1,
    lineDash: 'solid',
  };
}

/** Price of a price level: level 0 at point 1, level 1 at point 2; `reverse` measures from point 2. */
export function gannPrice(p1: number, p2: number, level: number, reverse = false): number {
  return reverse ? p2 + (p1 - p2) * level : p1 + (p2 - p1) * level;
}

/** Time of a time level (unix seconds, fractional): level 0 at time 1, level 1 at time 2; `reverse` from time 2. */
export function gannTime(t1: number, t2: number, level: number, reverse = false): number {
  return reverse ? t2 + (t1 - t2) * level : t1 + (t2 - t1) * level;
}

/** Label of a level: "0.382". */
export function gannLabel(value: number): string {
  return String(+value.toFixed(3));
}

/** Indices of enabled levels sorted by value ascending, written into `out`. Returns the count. */
export function sortedEnabledGann(levels: readonly GannLevel[], out: Int32Array): number {
  let n = 0;
  for (let i = 0; i < levels.length; i++) {
    if (!levels[i].on) continue;
    let j = n++;
    while (j > 0 && levels[out[j - 1]].value > levels[i].value) {
      out[j] = out[j - 1];
      j--;
    }
    out[j] = i;
  }
  return n;
}

/**
 * Where the level labels go. Price labels: `left` of the box (right-aligned) unless there is no room
 * (then just inside it), `right` of the box. Returns the x anchor and the text alignment.
 */
export function priceLabelPos(side: 'left' | 'right', x0: number, x1: number, textW: number, gap: number, viewW: number): { x: number; align: 'left' | 'right' } {
  if (side === 'left') {
    return x0 - gap - textW > 0 ? { x: x0 - gap, align: 'right' } : { x: x0 + gap, align: 'left' };
  }
  return x1 + gap + textW < viewW ? { x: x1 + gap, align: 'left' } : { x: x1 - gap, align: 'right' };
}

/** Time labels: `top` above the box edge (text baseline bottom), `bottom` below it (baseline top). */
export function timeLabelPos(side: 'top' | 'bottom', y0: number, y1: number, gap: number): { y: number; baseline: 'bottom' | 'top' } {
  return side === 'top' ? { y: Math.min(y0, y1) - gap, baseline: 'bottom' } : { y: Math.max(y0, y1) + gap, baseline: 'top' };
}

/**
 * Hit-test the body of a box: inside the bounding box of the two corners and of every level line
 * (`xs` / `ys` = pixel positions of enabled time / price levels, NaN entries ignored), within `tol`.
 */
export function gannBodyHit(ax: number, ay: number, bx: number, by: number, xs: ArrayLike<number>, ys: ArrayLike<number>, x: number, y: number, tol: number): boolean {
  let x0 = Math.min(ax, bx);
  let x1 = Math.max(ax, bx);
  let y0 = Math.min(ay, by);
  let y1 = Math.max(ay, by);
  // level lines only span the box, so extra range comes from vertical lines (xs) and horizontal lines (ys)
  for (let i = 0; i < xs.length; i++) {
    const v = xs[i];
    if (v === v) {
      if (v < x0) x0 = v;
      if (v > x1) x1 = v;
    }
  }
  for (let i = 0; i < ys.length; i++) {
    const v = ys[i];
    if (v === v) {
      if (v < y0) y0 = v;
      if (v > y1) y1 = v;
    }
  }
  return x >= x0 - tol && x <= x1 + tol && y >= y0 - tol && y <= y1 + tol;
}
