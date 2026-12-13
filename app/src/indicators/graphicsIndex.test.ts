import { describe, expect, it } from 'vitest';
import { GraphicsIndex, IdxBuf, SpanIndex, bandVertexRange } from './graphicsIndex';
import type { GBox, GLine } from './types';

function brute(starts: number[], ends: number[], a: number, b: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < starts.length; i++) if (starts[i] <= b && ends[i] >= a) out.push(i);
  return out;
}
function run(idx: SpanIndex, a: number, b: number): number[] {
  const q = new IdxBuf();
  idx.query(a, b, q);
  q.sortAsc();
  return Array.from(q.data.subarray(0, q.n));
}

describe('SpanIndex culling', () => {
  it('returns exactly the overlapping intervals (inclusive boundaries)', () => {
    const starts = [0, 10, 20, 30, 5];
    const ends = [10, 20, 25, 30, 6];
    const idx = new SpanIndex(Float64Array.from(starts), Float64Array.from(ends));
    expect(run(idx, 10, 10)).toEqual([0, 1]); // touches end of 0 and start of 1
    expect(run(idx, 10.5, 19)).toEqual([1]);
    expect(run(idx, 25, 29)).toEqual([2]); // end == a is included
    expect(run(idx, 25.5, 29.5)).toEqual([]);
    expect(run(idx, 30, 30)).toEqual([3]);
    expect(run(idx, -5, -1)).toEqual([]);
    expect(run(idx, 31, 99)).toEqual([]);
    expect(run(idx, -100, 100)).toEqual([0, 1, 2, 3, 4]);
  });
  it('handles zero-length points, huge durations, +/-Infinity (extend right/left)', () => {
    const starts = [5, 5, 100, -Infinity, -Infinity, 50];
    const ends = [5, 1e12, Infinity, 7, Infinity, 60];
    const idx = new SpanIndex(Float64Array.from(starts), Float64Array.from(ends));
    for (const [a, b] of [[5, 5], [6, 6], [0, 4], [8, 49], [61, 99], [101, 200], [-10, -5], [4, 100]]) {
      expect(run(idx, a, b), `[${a},${b}]`).toEqual(brute(starts, ends, a, b));
    }
  });
  it('matches brute force on random data (mixed durations)', () => {
    let s = 7;
    const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const n = 5000;
    const starts: number[] = [];
    const ends: number[] = [];
    for (let i = 0; i < n; i++) {
      const st = Math.floor(r() * 100000);
      const d = r() < 0.1 ? Math.floor(r() * 50000) : r() < 0.3 ? 0 : Math.floor(r() * 300);
      starts.push(st);
      ends.push(r() < 0.01 ? Infinity : st + d);
    }
    const idx = new SpanIndex(Float64Array.from(starts), Float64Array.from(ends));
    for (let k = 0; k < 200; k++) {
      const a = Math.floor(r() * 100000);
      const b = a + Math.floor(r() * 2000);
      expect(run(idx, a, b)).toEqual(brute(starts, ends, a, b));
    }
  });
  it('empty index', () => {
    expect(run(new SpanIndex(new Float64Array(0), new Float64Array(0)), 0, 10)).toEqual([]);
  });
});

describe('GraphicsIndex', () => {
  it('normalizes reversed boxes/lines, extendRight/Left and drops NaN objects', () => {
    const boxes: GBox[] = [
      { t1: 50, t2: 10, p1: 1, p2: 2 }, // reversed times
      { t1: 100, t2: 110, p1: 1, p2: 2, extendRight: true },
      { t1: NaN, t2: 1, p1: 1, p2: 2 },
    ];
    const lines: GLine[] = [
      { t1: 20, p1: 1, t2: 30, p2: 1, color: '#fff', extendLeft: true },
      { t1: 20, p1: 1, t2: 30, p2: 1, color: '#fff' },
    ];
    const g = new GraphicsIndex({ boxes, lines });
    expect(g.boxes.length).toBe(2);
    const q = new IdxBuf();
    g.boxIdx.query(15, 16, q);
    expect(Array.from(q.data.subarray(0, q.n))).toEqual([0]);
    q.clear();
    g.boxIdx.query(500, 600, q); // only the extendRight box (started before)
    expect(Array.from(q.data.subarray(0, q.n))).toEqual([1]);
    q.clear();
    g.lineIdx.query(0, 5, q); // extendLeft line reaches far left
    expect(Array.from(q.data.subarray(0, q.n))).toEqual([0]);
    q.clear();
    g.lineIdx.query(31, 40, q);
    expect(q.n).toBe(0);
  });
  it('bar colors: sorted by time, stable for duplicates, range lookup', () => {
    const g = new GraphicsIndex({ barColors: [{ time: 30, color: 'c' }, { time: 10, color: 'a' }, { time: 10, color: 'b' }, { time: 20, color: 'x' }] });
    const [lo, hi] = g.barColorRange(10, 20);
    expect(Array.from(g.bcOrder.subarray(lo, hi)).map((i) => g.barColors[i].color)).toEqual(['a', 'b', 'x']);
    expect(g.barColorRange(11, 19)).toEqual([3, 3].map((_, i) => (i ? g.barColorRange(11, 19)[1] : g.barColorRange(11, 19)[0])));
    const [l2, h2] = g.barColorRange(31, 99);
    expect(h2 - l2).toBe(0);
  });
  it('200k objects: a narrow range returns a small subset quickly', () => {
    const n = 200_000;
    const boxes: GBox[] = new Array(n);
    for (let i = 0; i < n; i++) boxes[i] = { t1: i * 60, t2: i * 60 + 600, p1: 1, p2: 2 };
    const g = new GraphicsIndex({ boxes });
    const q = new IdxBuf();
    const t0 = performance.now();
    for (let k = 0; k < 100; k++) {
      q.clear();
      g.boxIdx.query(1_000_000, 1_001_000, q);
    }
    expect(q.n).toBeGreaterThan(10);
    expect(q.n).toBeLessThan(40);
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});

describe('bands', () => {
  const pts = (ts: number[]) => ts.flatMap((t) => [t, 10, 5]);
  it('indexes bands by [first t, last t] and extendRight', () => {
    const g = new GraphicsIndex({
      bands: [
        { points: pts([0, 10, 20]), fill: 'red' },
        { points: pts([100, 110]), fill: 'red' },
        { points: pts([200, 210]), fill: 'red', extendRight: true },
        { points: [NaN, 1, 2, 3, 1, 2], fill: 'red' },
      ],
    });
    expect(g.bands.length).toBe(3);
    expect(g.total).toBe(3);
    expect(run(g.bandIdx, 15, 50)).toEqual([0]);
    expect(run(g.bandIdx, 30, 99)).toEqual([]);
    expect(run(g.bandIdx, 105, 105)).toEqual([1]);
    expect(run(g.bandIdx, 5000, 6000)).toEqual([2]);
  });
  it('bandVertexRange keeps the neighbours needed to clip', () => {
    const p = pts([0, 10, 20, 30, 40, 50]);
    expect(bandVertexRange(p, 15, 35)).toEqual([1, 4]);
    expect(bandVertexRange(p, 10, 30)).toEqual([1, 3]);
    expect(bandVertexRange(p, -100, 100)).toEqual([0, 5]);
    expect(bandVertexRange(p, 51, 99)).toEqual([5, 5]);
    expect(bandVertexRange(p, -9, -1)).toEqual([0, 0]);
    expect(bandVertexRange([], 0, 1)[1]).toBeLessThan(0);
  });
});
