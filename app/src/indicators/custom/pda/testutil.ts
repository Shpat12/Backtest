import type { Market } from './core';

/** Deterministic synthetic 1-minute market (random walk, 24h, 5-day weeks skipped not modelled) starting 2026-09-08 UTC. */
export function synthMarket(days = 40): Market {
  const n = days * 1440;
  const ts = new Float64Array(n);
  const o = new Float64Array(n);
  const h = new Float64Array(n);
  const l = new Float64Array(n);
  const c = new Float64Array(n);
  const t0 = Date.UTC(2026, 8, 8) / 1000;
  let seed = 4242;
  const rnd = (): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  let px = 20000;
  for (let i = 0; i < n; i++) {
    ts[i] = t0 + i * 60;
    o[i] = px;
    px = Math.round((px + (rnd() - 0.5) * 12 + 8 * Math.sin(i / 3000)) * 4) / 4;
    c[i] = px;
    h[i] = Math.max(o[i], c[i]) + Math.round(rnd() * 6 * 4) / 4;
    l[i] = Math.min(o[i], c[i]) - Math.round(rnd() * 6 * 4) / 4;
  }
  return { n, ts, o, h, l, c, off: null };
}
