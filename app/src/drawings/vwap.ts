/** Anchored VWAP math + cache (pure; no chart dependency). */
import type { Bars, VwapSource } from '../types';

export interface AvwapResult {
  /** Index in the bars array of the first value. vwap[k] belongs to bar start + k. */
  start: number;
  vwap: Float64Array;
  /** Volume-weighted standard deviation, or null if not requested. */
  sd: Float64Array | null;
}

const volCache = new WeakMap<Bars, boolean>();
/** True if any bar has volume > 0 (otherwise weight 1 is used). Cached per bars object. */
export function hasVolume(b: Bars): boolean {
  let v = volCache.get(b);
  if (v === undefined) {
    v = false;
    for (let i = 0; i < b.count; i++) {
      if (b.volume[i] > 0) {
        v = true;
        break;
      }
    }
    volCache.set(b, v);
  }
  return v;
}

export function sourcePrice(b: Bars, i: number, src: VwapSource): number {
  switch (src) {
    case 'close':
      return b.close[i];
    case 'ohlc4':
      return (b.open[i] + b.high[i] + b.low[i] + b.close[i]) / 4;
    default:
      return (b.high[i] + b.low[i] + b.close[i]) / 3;
  }
}

/** Cumulative sum(price*w)/sum(w) from `start` to the last bar; sd = sqrt(sum(w*p^2)/sum(w) - vwap^2). */
export function computeAvwap(b: Bars, start: number, src: VwapSource, withSd: boolean): AvwapResult {
  const s = Math.max(0, Math.min(start, b.count - 1));
  const n = Math.max(0, b.count - s);
  const vwap = new Float64Array(n);
  const sd = withSd ? new Float64Array(n) : null;
  const vol = hasVolume(b);
  let sw = 0;
  let swp = 0;
  let swpp = 0;
  for (let k = 0; k < n; k++) {
    const i = s + k;
    const p = sourcePrice(b, i, src);
    const w = vol ? b.volume[i] : 1;
    sw += w;
    swp += w * p;
    const m = sw > 0 ? swp / sw : p;
    vwap[k] = m;
    if (sd) {
      swpp += w * p * p;
      const v = sw > 0 ? swpp / sw - m * m : 0;
      sd[k] = v > 0 ? Math.sqrt(v) : 0;
    }
  }
  return { start: s, vwap, sd };
}

const MAX_ELEMENTS = 6_000_000;
const cache = new WeakMap<Bars, Map<string, AvwapResult>>();

/** Cached per (bars object, anchor index, source). Bands (sd) are computed on demand. */
export function getAvwap(b: Bars, start: number, src: VwapSource, withSd: boolean): AvwapResult {
  let m = cache.get(b);
  if (!m) cache.set(b, (m = new Map()));
  const s = Math.max(0, Math.min(start, b.count - 1));
  const key = `${s}|${src}`;
  let r = m.get(key);
  if (!r || (withSd && !r.sd)) {
    r = computeAvwap(b, s, src, withSd || !!r?.sd);
    m.delete(key);
    m.set(key, r);
    let total = 0;
    for (const v of m.values()) total += v.vwap.length * (v.sd ? 2 : 1);
    for (const k of m.keys()) {
      if (total <= MAX_ELEMENTS || m.size <= 1) break;
      if (k === key) continue;
      const v = m.get(k)!;
      total -= v.vwap.length * (v.sd ? 2 : 1);
      m.delete(k);
    }
  }
  return r;
}
