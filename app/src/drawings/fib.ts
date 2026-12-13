/** Fib retracement math and defaults (pure). */
import type { FibLevel, FibStyle } from '../types';

export const FIB_SLOTS = 24;

/** TradingView default levels: first 7 enabled, the rest disabled. */
const DEFAULTS: [number, boolean, string][] = [
  [0, true, '#787b86'],
  [0.236, true, '#f23645'],
  [0.382, true, '#ff9800'],
  [0.5, true, '#4caf50'],
  [0.618, true, '#089981'],
  [0.786, true, '#00bcd4'],
  [1, true, '#787b86'],
  [1.618, false, '#2962ff'],
  [2.618, false, '#f23645'],
  [3.618, false, '#9c27b0'],
  [4.236, false, '#e91e63'],
  [1.272, false, '#81c784'],
  [1.414, false, '#f23645'],
  [2, false, '#2962ff'],
  [2.272, false, '#ff9800'],
  [2.414, false, '#4caf50'],
  [3, false, '#00bcd4'],
  [3.272, false, '#9c27b0'],
  [3.414, false, '#e91e63'],
  [4, false, '#f23645'],
  [4.272, false, '#ff9800'],
  [4.414, false, '#4caf50'],
  [4.618, false, '#089981'],
  [4.764, false, '#2962ff'],
];

export function defaultFibLevels(): FibLevel[] {
  return DEFAULTS.map(([value, on, color]) => ({ on, value, color }));
}

export function defaultFibStyle(): FibStyle {
  return {
    levels: defaultFibLevels(),
    lineWidth: 1,
    lineDash: 'solid',
    trendOn: true,
    oneColor: false,
    color: '#787b86',
    background: true,
    bgOpacity: 0.15,
    reverse: false,
    prices: true,
    showLevels: true,
    levelsMode: 'values',
    labelH: 'left',
    labelV: 'top',
    fontSize: 11,
    log: false,
  };
}

/**
 * Price of a fib level. Level 0 sits at point 2 and level 1 at point 1 (TradingView convention);
 * `reverse` swaps the two. With `log`, the interpolation is done on ln(price) (needs positive prices).
 */
export function fibLevelPrice(p1: number, p2: number, level: number, reverse = false, log = false): number {
  const a = reverse ? p2 : p1; // level 1
  const b = reverse ? p1 : p2; // level 0
  if (log && a > 0 && b > 0) return Math.exp(Math.log(b) + (Math.log(a) - Math.log(b)) * level);
  return b + (a - b) * level;
}

/** Label for a level: "0.618" or "61.8%", optionally followed by " (price)". */
export function fibLabel(value: number, mode: 'values' | 'percents', price: string | null): string {
  const t = mode === 'percents' ? `${+(value * 100).toFixed(2)}%` : String(+value.toFixed(3));
  return price === null ? t : `${t} (${price})`;
}

/** Indices of enabled levels sorted by value ascending, written into `out`. Returns the count. */
export function sortedEnabled(levels: readonly FibLevel[], out: Int32Array): number {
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
