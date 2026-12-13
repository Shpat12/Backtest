import type { Bars, DatasetInfo } from '../types';
import { detectBase } from './resample';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic synthetic M1 random walk (EURUSD-like), skipping weekends. Starts Monday 2020-01-06 UTC. */
export function generateSampleBars(n: number, seed = 1): Bars {
  const rnd = mulberry32(seed);
  const time = new Float64Array(n);
  const open = new Float64Array(n);
  const high = new Float64Array(n);
  const low = new Float64Array(n);
  const close = new Float64Array(n);
  const volume = new Float64Array(n);
  let t = Date.UTC(2020, 0, 6) / 1000;
  let price = 1.1;
  let vol = 0.00008; // slowly varying volatility
  for (let i = 0; i < n; i++) {
    // skip Saturday and Sunday (day-of-week from epoch: 1970-01-01 = Thursday)
    const dow = (Math.floor(t / 86400) + 4) % 7; // 0 = Sunday
    if (dow === 6) t += 2 * 86400;
    else if (dow === 0) t += 86400;
    vol = Math.min(0.0003, Math.max(0.00003, vol * (1 + (rnd() - 0.5) * 0.02)));
    const o = price;
    let h = o;
    let l = o;
    let c = o;
    for (let k = 0; k < 4; k++) {
      c += (rnd() - 0.5) * 2 * vol + (1.1 - c) * 0.00001;
      if (c > h) h = c;
      if (c < l) l = c;
    }
    time[i] = t;
    open[i] = o;
    high[i] = h;
    low[i] = l;
    close[i] = c;
    volume[i] = Math.floor(20 + rnd() * 200 + (Math.abs(c - o) / vol) * 40);
    price = c;
    t += 60;
  }
  return { count: n, time, open, high, low, close, volume };
}

export function sampleInfo(id: string, bars: Bars, parseMs: number): DatasetInfo {
  const base = detectBase(bars.time, bars.count);
  return {
    id,
    symbol: 'SAMPLE',
    path: `sample-${bars.count}`,
    rows: bars.count,
    firstTime: bars.count ? bars.time[0] : 0,
    lastTime: bars.count ? bars.time[bars.count - 1] : 0,
    ...base,
    format: 'sample',
    hasVolume: true,
    skippedRows: 0,
    parseMs,
  };
}
