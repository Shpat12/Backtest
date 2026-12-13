/**
 * Per-tool geometry in pixel (CSS) space: segments to draw, hit-testing, line clipping, snapping.
 * Pure functions, no chart dependency.
 */
import type { DrawingToolType, ExtendMode } from '../types';

export interface Px {
  x: number;
  y: number;
}
export interface Viewport {
  w: number;
  h: number;
}

export const HIT_NONE = -1;
export const HIT_BODY = -2;
/** Handle hit radius and line hit tolerance, CSS px. */
export const HANDLE_RADIUS = 7;
export const LINE_TOLERANCE = 6;

export { fibLevelPrice } from './fib';

/** Parametric extension limits of a line given its extend mode (t=0 at point 1, t=1 at point 2). */
export function extendLimits(type: DrawingToolType, extend?: ExtendMode): [number, number] {
  const e = extend ?? (type === 'ray' ? 'right' : type === 'extended' ? 'both' : 'none');
  return [e === 'left' || e === 'both' ? -Infinity : 0, e === 'right' || e === 'both' ? Infinity : 1];
}

/** Convert #rgb / #rrggbb to rgba() with the given alpha; other strings are returned unchanged. */
export function withAlpha(color: string, alpha: number): string {
  let h = color.trim();
  if (h[0] !== '#') return color;
  h = h.slice(1);
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  if (h.length !== 6) return color;
  const n = parseInt(h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

/**
 * Clip the parametric line P(t) = (x1,y1) + t*(x2-x1, y2-y1), t in [tMin,tMax] (may be +-Infinity),
 * to the rectangle [0,w]x[0,h] (Liang-Barsky). Appends x1,y1,x2,y2 to `out` and returns true when
 * a visible part exists.
 */
export function clipLine(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  tMin: number,
  tMax: number,
  w: number,
  h: number,
  out: number[],
): boolean {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return false;
  let t0 = tMin;
  let t1 = tMax;
  // left, right, top, bottom
  for (let k = 0; k < 4; k++) {
    let p: number;
    let q: number;
    if (k === 0) {
      p = -dx;
      q = x1;
    } else if (k === 1) {
      p = dx;
      q = w - x1;
    } else if (k === 2) {
      p = -dy;
      q = y1;
    } else {
      p = dy;
      q = h - y1;
    }
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  if (t0 > t1) return false;
  out.push(x1 + t0 * dx, y1 + t0 * dy, x1 + t1 * dx, y1 + t1 * dy);
  return true;
}

/** Distance from (px,py) to the parametric line with t clamped to [tMin,tMax]. */
export function distToParamLine(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  tMin: number,
  tMax: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  if (t < tMin) t = tMin;
  else if (t > tMax) t = tMax;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** Distance from (px,py) to the polyline through the flat [x0,y0,x1,y1,...] array (Infinity when empty). */
export function distToPolyline(px: number, py: number, xy: ArrayLike<number>): number {
  const n = xy.length >> 1;
  if (n === 0) return Infinity;
  if (n === 1) return Math.hypot(px - xy[0], py - xy[1]);
  let best = Infinity;
  for (let i = 0; i < n - 1; i++) {
    const d = distToParamLine(px, py, xy[2 * i], xy[2 * i + 1], xy[2 * i + 2], xy[2 * i + 3], 0, 1);
    if (d < best) best = d;
  }
  return best;
}

/** Ramer-Douglas-Peucker: indices (ascending, incl. both ends) of the points of `pts` kept at tolerance `eps` px. */
export function simplifyPath(pts: readonly Px[], eps: number): number[] {
  const n = pts.length;
  if (n <= 2) return pts.map((_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let md = -1;
    let mi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = distToSegment(pts[i].x, pts[i].y, pts[a].x, pts[a].y, pts[b].x, pts[b].y);
      if (d > md) {
        md = d;
        mi = i;
      }
    }
    if (md > eps && mi > 0) {
      keep[mi] = 1;
      stack.push([a, mi], [mi, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

export function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  return distToParamLine(px, py, x1, y1, x2, y2, 0, 1);
}

/**
 * Line-like segments to draw (flat x1,y1,x2,y2 appended to `out`) for trendline/ray/extended/hline/vline.
 * Returns the number of segments appended. `b` is ignored for 1-point tools.
 */
export function lineSegments(type: DrawingToolType, a: Px, b: Px | null, vp: Viewport, out: number[], extend?: ExtendMode): number {
  const before = out.length;
  switch (type) {
    case 'trendline':
    case 'ray':
    case 'extended': {
      if (!b) break;
      const [t0, t1] = extendLimits(type, extend);
      if (t0 === 0 && t1 === 1) out.push(a.x, a.y, b.x, b.y);
      else clipLine(a.x, a.y, b.x, b.y, t0, t1, vp.w, vp.h, out);
      break;
    }
    case 'hline':
      out.push(0, a.y, vp.w, a.y);
      break;
    case 'vline':
      out.push(a.x, 0, a.x, vp.h);
      break;
    default:
      break;
  }
  return (out.length - before) >> 2;
}

/** Horizontal extent [x0,x1] of a box-like drawing (rect / fib levels) given its extend mode. */
export function boxXRange(a: Px, b: Px, vp: Viewport, extend: ExtendMode = 'none'): [number, number] {
  const lo = Math.min(a.x, b.x);
  const hi = Math.max(a.x, b.x);
  return [extend === 'left' || extend === 'both' ? Math.min(0, lo) : lo, extend === 'right' || extend === 'both' ? Math.max(vp.w, hi) : hi];
}
export const fibXRange = boxXRange;

/**
 * Hit-test one drawing at (x,y). `pts` are the handle positions in pixels: the anchors (1 or 2) for most
 * tools; for long/short [entry, target, stop, right edge]; `n` limits how many entries of `pts` are valid.
 * `levelYs` (fib only) are the pixel y of every enabled fib level (NaN = disabled).
 * Returns the handle index (>= 0), HIT_BODY or HIT_NONE.
 */
export function hitTest(
  type: DrawingToolType,
  pts: readonly Px[],
  vp: Viewport,
  x: number,
  y: number,
  tol = LINE_TOLERANCE,
  levelYs?: ArrayLike<number>,
  handlesVisible = true,
  n: number = pts.length,
  extend?: ExtendMode,
): number {
  const a = pts[0];
  const b = n > 1 ? pts[1] : null;
  if (handlesVisible) {
    for (let i = 0; i < n; i++) {
      const dx = x - pts[i].x;
      const dy = y - pts[i].y;
      if (dx * dx + dy * dy <= HANDLE_RADIUS * HANDLE_RADIUS) return i;
    }
  }
  switch (type) {
    case 'trendline':
    case 'ray':
    case 'extended': {
      if (!b) return HIT_NONE;
      const [t0, t1] = extendLimits(type, extend);
      return distToParamLine(x, y, a.x, a.y, b.x, b.y, t0, t1) <= tol ? HIT_BODY : HIT_NONE;
    }
    case 'hline':
      return Math.abs(y - a.y) <= tol ? HIT_BODY : HIT_NONE;
    case 'vline':
      return Math.abs(x - a.x) <= tol ? HIT_BODY : HIT_NONE;
    case 'rect':
    case 'gannbox': {
      if (!b) return HIT_NONE;
      const [xa, xb] = boxXRange(a, b, vp, extend);
      const y0 = Math.min(a.y, b.y) - tol;
      const y1 = Math.max(a.y, b.y) + tol;
      return x >= xa - tol && x <= xb + tol && y >= y0 && y <= y1 ? HIT_BODY : HIT_NONE;
    }
    case 'fib': {
      if (!b) return HIT_NONE;
      if (distToSegment(x, y, a.x, a.y, b.x, b.y) <= tol) return HIT_BODY;
      if (levelYs) {
        const [xa, xb] = boxXRange(a, b, vp, extend);
        if (x >= xa - tol && x <= xb + tol) {
          for (let i = 0; i < levelYs.length; i++) if (Math.abs(y - levelYs[i]) <= tol) return HIT_BODY;
        }
      }
      return HIT_NONE;
    }
    case 'long':
    case 'short': {
      if (n < 4) return HIT_NONE;
      const e = pts[0];
      const t = pts[1];
      const st = pts[2];
      const r = pts[3];
      const xa = Math.min(e.x, r.x) - tol;
      const xb = Math.max(e.x, r.x) + tol;
      const ya = Math.min(t.y, st.y, e.y) - tol;
      const yb = Math.max(t.y, st.y, e.y) + tol;
      return x >= xa && x <= xb && y >= ya && y <= yb ? HIT_BODY : HIT_NONE;
    }
    case 'brush':
      return HIT_NONE; // needs every point: done by the layer (distToPolyline)
    case 'avwap':
      return HIT_NONE; // line hit-testing needs the series: done by the layer
  }
  return HIT_NONE;
}

/**
 * Shift-snap: move (x,y) so the segment from the anchor (ax,ay) is horizontal, vertical or 45 degrees,
 * whichever is closest. Writes into `out` and returns it.
 */
export function snapAngle(ax: number, ay: number, x: number, y: number, out: Px): Px {
  const dx = x - ax;
  const dy = y - ay;
  const adx = Math.abs(dx);
  const ady = Math.abs(dy);
  const T = 0.41421356; // tan(22.5deg)
  if (ady <= adx * T) {
    out.x = x;
    out.y = ay;
  } else if (adx <= ady * T) {
    out.x = ax;
    out.y = y;
  } else {
    const m = (adx + ady) / 2;
    out.x = ax + Math.sign(dx) * m;
    out.y = ay + Math.sign(dy) * m;
  }
  return out;
}

/** Magnet: index of the entry of `ys` (pixel y of O/H/L/C) nearest to y within maxDist px, else -1. */
export function nearestOhlcY(ys: ArrayLike<number>, y: number, maxDist: number): number {
  let best = -1;
  let bd = maxDist + 1e-9;
  for (let i = 0; i < ys.length; i++) {
    const d = Math.abs(ys[i] - y);
    if (d <= bd) {
      bd = d;
      best = i;
    }
  }
  return best;
}

export type MagnetMode = 'off' | 'weak' | 'strong';
export const WEAK_MAGNET_PX = 20;

/** Ctrl / Meta temporarily turns the magnet on (strong) when it is off and off when it is on. */
export function effectiveMagnet(mode: MagnetMode, modifier: boolean): MagnetMode {
  if (!modifier) return mode;
  return mode === 'off' ? 'strong' : 'off';
}

/**
 * Index (0=O,1=H,2=L,3=C) of the bar value to snap to for a cursor at pixel y, or -1 for no snap.
 * weak: nearest within WEAK_MAGNET_PX; strong: always the nearest.
 */
export function magnetPick(mode: MagnetMode, ys: ArrayLike<number>, y: number): number {
  if (mode === 'off') return -1;
  return nearestOhlcY(ys, y, mode === 'weak' ? WEAK_MAGNET_PX : Infinity);
}

