/** O(n) typed-array building blocks, TradingView (Pine) compatible. NaN = na. */
import type { Bars } from '../types';
import type { InputValues, SourceName } from './types';

export function nan(n: number): Float64Array {
  return new Float64Array(n).fill(NaN);
}

export function source(bars: Bars, name: SourceName | string): Float64Array {
  const n = bars.count;
  switch (name) {
    case 'open': return bars.open;
    case 'high': return bars.high;
    case 'low': return bars.low;
    case 'volume': return bars.volume;
    case 'hl2': case 'hlc3': case 'ohlc4': {
      const o = new Float64Array(n);
      const { open, high, low, close } = bars;
      if (name === 'hl2') for (let i = 0; i < n; i++) o[i] = (high[i] + low[i]) / 2;
      else if (name === 'hlc3') for (let i = 0; i < n; i++) o[i] = (high[i] + low[i] + close[i]) / 3;
      else for (let i = 0; i < n; i++) o[i] = (open[i] + high[i] + low[i] + close[i]) / 4;
      return o;
    }
    default: return bars.close;
  }
}

export function num(inputs: InputValues, id: string): number {
  return Number(inputs[id]);
}

const RESYNC = 2048;

/** Simple moving average; NaN-safe (a window containing NaN yields NaN). */
export function sma(src: ArrayLike<number>, len: number, n = src.length): Float64Array {
  const out = nan(n);
  if (len < 1) return out;
  let sum = 0;
  let bad = 0;
  for (let i = 0; i < n; i++) {
    const v = src[i];
    if (v !== v) bad++; else sum += v;
    if (i >= len) {
      const o = src[i - len];
      if (o !== o) bad--; else sum -= o;
    }
    if (i >= len - 1) {
      if (i % RESYNC === 0 && bad === 0) {
        sum = 0;
        for (let k = i - len + 1; k <= i; k++) sum += src[k];
      }
      out[i] = bad > 0 ? NaN : sum / len;
    }
  }
  return out;
}

/** Index of the first run of `len` consecutive finite values (the end of that run), or -1. */
function seedEnd(src: ArrayLike<number>, len: number, n: number): number {
  let run = 0;
  for (let i = 0; i < n; i++) {
    if (src[i] === src[i]) {
      if (++run >= len) return i;
    } else run = 0;
  }
  return -1;
}

function expAvg(src: ArrayLike<number>, len: number, alpha: number, n: number): Float64Array {
  const out = nan(n);
  const e = seedEnd(src, len, n);
  if (e < 0) return out;
  let s = 0;
  for (let k = e - len + 1; k <= e; k++) s += src[k];
  let prev = s / len;
  out[e] = prev;
  for (let i = e + 1; i < n; i++) {
    const v = src[i];
    prev = v === v ? alpha * v + (1 - alpha) * prev : NaN;
    if (prev !== prev) return out; // gap after seeding: stop (rare; indicators on OHLCV have no NaN)
    out[i] = prev;
  }
  return out;
}

/** EMA seeded with the SMA of the first `len` values (Pine ta.ema). */
export function ema(src: ArrayLike<number>, len: number, n = src.length): Float64Array {
  return expAvg(src, len, 2 / (len + 1), n);
}

/** Wilder's RMA seeded with SMA (Pine ta.rma). */
export function rma(src: ArrayLike<number>, len: number, n = src.length): Float64Array {
  return expAvg(src, len, 1 / len, n);
}

/** Linear weighted MA, newest weight = len (Pine ta.wma). */
export function wma(src: ArrayLike<number>, len: number, n = src.length): Float64Array {
  const out = nan(n);
  if (len < 1) return out;
  const denom = (len * (len + 1)) / 2;
  let sum = 0; // plain sum of window
  let w = 0; // weighted sum
  for (let i = 0; i < n; i++) {
    const v = src[i];
    if (i >= len) {
      // remove oldest then shift weights down by one
      w -= sum;
      sum -= src[i - len];
      w += len * v;
      sum += v;
    } else {
      sum += v;
      w += (i + 1) * v;
    }
    if (i >= len - 1) out[i] = w / denom;
    if (i % RESYNC === 0 && i >= len - 1) {
      sum = 0; w = 0;
      for (let k = 0; k < len; k++) {
        const x = src[i - len + 1 + k];
        sum += x;
        w += (k + 1) * x;
      }
    }
  }
  return out;
}

/** Population standard deviation over a window (Pine ta.stdev, biased). */
export function stdev(src: ArrayLike<number>, len: number, n = src.length): Float64Array {
  const out = nan(n);
  if (len < 1) return out;
  const off = n > 0 ? src[0] : 0; // shift for numeric stability
  let s = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    const v = src[i] - off;
    s += v; s2 += v * v;
    if (i >= len) {
      const o = src[i - len] - off;
      s -= o; s2 -= o * o;
    }
    if (i >= len - 1) {
      if (i % RESYNC === 0) {
        s = 0; s2 = 0;
        for (let k = i - len + 1; k <= i; k++) {
          const x = src[k] - off;
          s += x; s2 += x * x;
        }
      }
      const m = s / len;
      const variance = s2 / len - m * m;
      out[i] = variance > 0 ? Math.sqrt(variance) : 0;
    }
  }
  return out;
}

/** Rolling max (monotonic deque, O(n)). */
export function highest(src: ArrayLike<number>, len: number, n = src.length): Float64Array {
  return rolling(src, len, n, true);
}
export function lowest(src: ArrayLike<number>, len: number, n = src.length): Float64Array {
  return rolling(src, len, n, false);
}
function rolling(src: ArrayLike<number>, len: number, n: number, max: boolean): Float64Array {
  const out = nan(n);
  if (len < 1) return out;
  const dq = new Int32Array(n);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < n; i++) {
    const v = src[i];
    while (tail > head && (max ? src[dq[tail - 1]] <= v : src[dq[tail - 1]] >= v)) tail--;
    dq[tail++] = i;
    if (dq[head] <= i - len) head++;
    if (i >= len - 1) out[i] = src[dq[head]];
  }
  return out;
}

/** True range; first bar = high - low (Pine ta.tr(true)). */
export function trueRange(bars: Bars): Float64Array {
  const n = bars.count;
  const { high, low, close } = bars;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const hl = high[i] - low[i];
    if (i === 0) out[i] = hl;
    else {
      const pc = close[i - 1];
      out[i] = Math.max(hl, Math.abs(high[i] - pc), Math.abs(low[i] - pc));
    }
  }
  return out;
}

export function atr(bars: Bars, len: number): Float64Array {
  return rma(trueRange(bars), len, bars.count);
}
