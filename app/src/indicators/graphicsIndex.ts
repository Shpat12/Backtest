/**
 * Spatial (time) index over indicator graphics, so a frame only visits objects that overlap the
 * visible time range. Pure (no DOM / chart): unit-tested.
 *
 * SpanIndex: items are intervals [start, end] (end may be +Infinity: "extend right"; start may be
 * -Infinity: "extend left"). Items are bucketed by log2(duration) and sorted by start inside a
 * bucket, so a range query is one binary search per bucket (bounded false positives: only items
 * starting within maxDuration of the range start are scanned).
 */
import type { GBand, GBarColor, GBox, GLabel, GLine, GMarker, Graphics } from './types';

/** Reusable output buffer of item indices (grows, never shrinks: no per-frame allocation). */
export class IdxBuf {
  data = new Int32Array(1024);
  n = 0;
  push(i: number): void {
    if (this.n === this.data.length) {
      const d = new Int32Array(this.data.length * 2);
      d.set(this.data);
      this.data = d;
    }
    this.data[this.n++] = i;
  }
  clear(): void {
    this.n = 0;
  }
  /** Sort ascending (original object order = z-order inside a kind). */
  sortAsc(): void {
    if (this.n > 1) this.data.subarray(0, this.n).sort();
  }
}

const NCLASS = 34;

interface Bucket {
  /** Upper bound (exclusive-ish) of the duration of its items. */
  maxDur: number;
  starts: Float64Array;
  items: Int32Array;
}

export class SpanIndex {
  private buckets: Bucket[] = [];
  /** endRight = +Infinity items sorted by start. */
  private infStarts: Float64Array = new Float64Array(0);
  private infItems: Int32Array = new Int32Array(0);
  /** startLeft = -Infinity items (linear). */
  private leftItems: Int32Array = new Int32Array(0);
  readonly size: number;

  constructor(private readonly starts: Float64Array, private readonly ends: Float64Array, size = starts.length) {
    this.size = size;
    const cls = new Int8Array(size);
    const counts = new Int32Array(NCLASS + 2);
    const INF = NCLASS; // right-infinite
    const LEFT = NCLASS + 1; // left-infinite
    for (let i = 0; i < size; i++) {
      const s = starts[i];
      const e = ends[i];
      let c: number;
      if (s === -Infinity) c = LEFT;
      else if (e === Infinity) c = INF;
      else {
        const d = e - s;
        c = d <= 0 ? 0 : Math.min(NCLASS - 1, Math.max(1, Math.floor(Math.log2(d)) + 2));
      }
      cls[i] = c;
      counts[c]++;
    }
    const lists: Int32Array[] = [];
    for (let c = 0; c < NCLASS + 2; c++) lists.push(new Int32Array(counts[c]));
    const fill = new Int32Array(NCLASS + 2);
    for (let i = 0; i < size; i++) lists[cls[i]][fill[cls[i]]++] = i;
    const byStart = (a: number, b: number) => starts[a] - starts[b] || a - b;
    for (let c = 0; c < NCLASS; c++) {
      const items = lists[c];
      if (items.length === 0) continue;
      items.sort(byStart);
      const st = new Float64Array(items.length);
      for (let k = 0; k < items.length; k++) st[k] = starts[items[k]];
      // class c >= 2 holds durations in [2^(c-2), 2^(c-1)); class 1 holds (0,1); class 0 holds 0
      this.buckets.push({ maxDur: c === 0 ? 0 : c === NCLASS - 1 ? Infinity : 2 ** (c - 1), starts: st, items });
    }
    const inf = lists[INF];
    inf.sort(byStart);
    this.infItems = inf;
    this.infStarts = new Float64Array(inf.length);
    for (let k = 0; k < inf.length; k++) this.infStarts[k] = starts[inf[k]];
    this.leftItems = lists[LEFT];
  }

  /** Push the indices of every item whose [start,end] overlaps [a,b] (inclusive). Unordered. */
  query(a: number, b: number, out: IdxBuf): void {
    const { starts, ends } = this;
    for (const bk of this.buckets) {
      const st = bk.starts;
      const hi = upperBound(st, b);
      let lo = lowerBound(st, a - bk.maxDur);
      if (lo > hi) lo = hi;
      const items = bk.items;
      for (let k = lo; k < hi; k++) {
        const it = items[k];
        if (ends[it] >= a) out.push(it);
      }
    }
    const hi = upperBound(this.infStarts, b);
    for (let k = 0; k < hi; k++) out.push(this.infItems[k]);
    for (let k = 0; k < this.leftItems.length; k++) {
      const it = this.leftItems[k];
      if (starts[it] <= b && ends[it] >= a) out.push(it);
    }
  }
}

/** First index with arr[i] >= v. */
export function lowerBound(arr: Float64Array, v: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (arr[m] < v) lo = m + 1;
    else hi = m;
  }
  return lo;
}
/** First index with arr[i] > v. */
export function upperBound(arr: Float64Array, v: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (arr[m] <= v) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/**
 * Vertex window of a band (stride 3: t, top, bottom) needed to draw it over the time range [a,b]: the vertices inside
 * plus one neighbour on each side (so the edges are clipped correctly). Returns [first, last] vertex numbers
 * (inclusive); last < first when the band has no vertices.
 */
export function bandVertexRange(points: ArrayLike<number>, a: number, b: number): [number, number] {
  const n = Math.floor(points.length / 3);
  if (n === 0) return [0, -1];
  // first vertex with t > a, last vertex with t < b
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (points[m * 3] <= a) lo = m + 1;
    else hi = m;
  }
  const first = Math.max(0, lo - 1);
  lo = 0;
  hi = n;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (points[m * 3] < b) lo = m + 1;
    else hi = m;
  }
  const last = Math.min(n - 1, lo);
  return [first, Math.max(first, last)];
}

function num(v: unknown): number {
  return typeof v === 'number' ? v : NaN;
}

/** Normalized, indexed graphics of one indicator result (immutable after construction). */
export class GraphicsIndex {
  readonly boxes: GBox[];
  readonly bands: GBand[];
  readonly lines: GLine[];
  readonly markers: GMarker[];
  readonly labels: GLabel[];
  readonly barColors: GBarColor[];
  readonly boxIdx: SpanIndex;
  readonly bandIdx: SpanIndex;
  readonly lineIdx: SpanIndex;
  readonly markerIdx: SpanIndex;
  readonly labelIdx: SpanIndex;
  /** barColors sorted by time (stable): times + order. */
  readonly bcTimes: Float64Array;
  readonly bcOrder: Int32Array;
  readonly total: number;

  constructor(g: Graphics) {
    // drop malformed (NaN time) objects so culling never sees NaN
    this.boxes = (g.boxes ?? []).filter((b) => b && Number.isFinite(num(b.t1)) && Number.isFinite(num(b.t2)));
    this.bands = (g.bands ?? []).filter((b) => b && b.points && b.points.length >= 3 && Number.isFinite(num(b.points[0])) && Number.isFinite(num(b.points[b.points.length - 3 - (b.points.length % 3)])));
    this.lines = (g.lines ?? []).filter((l) => l && Number.isFinite(num(l.t1)) && Number.isFinite(num(l.t2)));
    this.markers = (g.markers ?? []).filter((m) => m && Number.isFinite(num(m.time)));
    this.labels = (g.labels ?? []).filter((l) => l && Number.isFinite(num(l.time)));
    this.barColors = (g.barColors ?? []).filter((c) => c && Number.isFinite(num(c.time)));

    const nb = this.boxes.length;
    let s = new Float64Array(nb);
    let e = new Float64Array(nb);
    for (let i = 0; i < nb; i++) {
      const b = this.boxes[i];
      s[i] = Math.min(b.t1, b.t2);
      e[i] = b.extendRight ? Infinity : Math.max(b.t1, b.t2);
    }
    this.boxIdx = new SpanIndex(s, e);

    const nbd = this.bands.length;
    s = new Float64Array(nbd);
    e = new Float64Array(nbd);
    for (let i = 0; i < nbd; i++) {
      const b = this.bands[i];
      const nv = Math.floor(b.points.length / 3);
      s[i] = b.points[0];
      e[i] = b.extendRight ? Infinity : b.points[(nv - 1) * 3];
    }
    this.bandIdx = new SpanIndex(s, e);

    const nl = this.lines.length;
    s = new Float64Array(nl);
    e = new Float64Array(nl);
    for (let i = 0; i < nl; i++) {
      const l = this.lines[i];
      s[i] = l.extendLeft ? -Infinity : Math.min(l.t1, l.t2);
      e[i] = l.extendRight ? Infinity : Math.max(l.t1, l.t2);
    }
    this.lineIdx = new SpanIndex(s, e);

    const nm = this.markers.length;
    s = new Float64Array(nm);
    for (let i = 0; i < nm; i++) s[i] = this.markers[i].time;
    this.markerIdx = new SpanIndex(s, s);

    const nt = this.labels.length;
    s = new Float64Array(nt);
    for (let i = 0; i < nt; i++) s[i] = this.labels[i].time;
    this.labelIdx = new SpanIndex(s, s);

    const nc = this.barColors.length;
    const bt = new Float64Array(nc);
    for (let i = 0; i < nc; i++) bt[i] = this.barColors[i].time;
    const ord = new Int32Array(nc);
    for (let i = 0; i < nc; i++) ord[i] = i;
    ord.sort((a, b) => bt[a] - bt[b] || a - b);
    this.bcOrder = ord;
    this.bcTimes = new Float64Array(nc);
    for (let k = 0; k < nc; k++) this.bcTimes[k] = bt[ord[k]];
    this.total = nb + nbd + nl + nm + nt + nc;
  }

  /** Range [lo,hi) positions in bcOrder of bar colors with time in [a,b]. */
  barColorRange(a: number, b: number): [number, number] {
    return [lowerBound(this.bcTimes, a), upperBound(this.bcTimes, b)];
  }
}
