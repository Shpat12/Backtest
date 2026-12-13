/**
 * Series primitive that renders an indicator's Graphics (boxes, lines, markers, labels, bar colors)
 * in (time, price) space on the main pane. Times are mapped with drawings/coords.ts' TimeMap
 * (interpolated between bars, extrapolated into the future / past), prices with the series' scale.
 *
 * Per frame only objects overlapping the visible time range are visited (GraphicsIndex), nothing is
 * allocated (typed scratch buffers, batched strokes), objects off-screen vertically are skipped.
 *
 * Z-order: boxes and bands (below the series) < bar colors < lines < markers < labels (above the series).
 */
import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, IChartApiBase, SeriesAttachedParameter, SeriesType, Time } from 'lightweight-charts';
import { TimeMap, lowerIndex } from '../drawings/coords';
import type { ChartPaneHandle } from '../types';
import { GraphicsIndex, IdxBuf, bandVertexRange } from './graphicsIndex';
import type { LineStyleName, MarkerShape } from './types';

type Target = Parameters<IPrimitivePaneRenderer['draw']>[0];

export const FONT_FAMILY = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
export const GFX_DEFAULTS = {
  boxTextSize: 11,
  lineTextSize: 10,
  labelSize: 11,
  markerSize: 10,
  markerTextSize: 10,
  text: '#d1d4dc',
};
/** Horizontal margin (px) around the viewport in which objects are still visited (labels / markers overhang). */
const PAD_PX = 300;
/** Max text draws per frame (anti-clutter / perf when zoomed far out). */
const TEXT_BUDGET = 1500;
/** Below this bar spacing (px) texts are skipped entirely. */
const MIN_SPACING_FOR_TEXT = 0.6;
const MARKER_GAP = 4;

export const gfxStats = { draws: 0, lastMs: 0, sumMs: 0, maxMs: 0, lastObjects: 0 };
(globalThis as unknown as Record<string, unknown>).__gfxStats = gfxStats;

const widthCache = new Map<string, number>();
/** Width of `text` at font size 1 (cached; the font family is fixed). */
function unitWidth(ctx: CanvasRenderingContext2D, text: string): number {
  let w = widthCache.get(text);
  if (w === undefined) {
    const saved = ctx.font;
    ctx.font = `100px ${FONT_FAMILY}`;
    w = ctx.measureText(text).width / 100;
    ctx.font = saved;
    if (widthCache.size > 4000) widthCache.clear();
    widthCache.set(text, w);
  }
  return w;
}

const splitCache = new Map<string, string[]>();
function splitLines(text: string): string[] {
  let l = splitCache.get(text);
  if (!l) {
    l = text.indexOf('\n') < 0 ? [text] : text.split('\n');
    if (splitCache.size > 4000) splitCache.clear();
    splitCache.set(text, l);
  }
  return l;
}
const LINE_H = 1.25;
/** Width (px at font size `size`) of the widest line, and number of lines. */
function textW(ctx: CanvasRenderingContext2D, text: string, size: number): number {
  const ls = splitLines(text);
  let w = 0;
  for (let i = 0; i < ls.length; i++) w = Math.max(w, unitWidth(ctx, ls[i]));
  return w * size;
}
function textH(text: string, size: number): number {
  return splitLines(text).length * size * LINE_H;
}
/** Draw a (multi-line) block in bitmap px. (x,y) is the anchor; `v` says which edge of the block y is. ctx.textAlign must be set. */
function fillBlock(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, sizeB: number, v: 'top' | 'middle' | 'bottom'): void {
  const ls = splitLines(text);
  ctx.textBaseline = 'middle';
  const lh = sizeB * LINE_H;
  const total = ls.length * lh;
  const top = v === 'top' ? y : v === 'middle' ? y - total / 2 : y - total;
  for (let i = 0; i < ls.length; i++) ctx.fillText(ls[i], x, top + lh * (i + 0.5));
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export class GraphicsPrimitive implements ISeriesPrimitive<Time> {
  private g: GraphicsIndex | null = null;
  private visible = true;
  private hiddenGroups: ReadonlySet<string> = new Set();
  private chart: IChartApiBase<Time> | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private readonly views: IPrimitivePaneView[];

  // frame state (reused)
  private readonly map = new TimeMap();
  private mapTimes: ArrayLike<number> | null = null;
  private mapCount = -1;
  private W = 0;
  private H = 0;
  private ax = 0;
  private step = 1;
  private t0 = 0;
  private t1 = 0;
  private textLeft = 0;
  private readonly q = new IdxBuf();
  private seg = new Float64Array(4096);
  private bandXY = new Float64Array(3072);
  private readonly dashCache = new Map<number, number[]>();
  private dashHr = 0;
  private readonly NO_DASH: number[] = [];

  constructor(private readonly pane: ChartPaneHandle) {
    const mk = (fn: (ctx: CanvasRenderingContext2D, hr: number, vr: number) => void, z: 'bottom' | 'normal'): IPrimitivePaneView => ({
      zOrder: () => z,
      renderer: () => ({
        draw: (target: Target) => {
          if (!this.g || !this.visible || !this.chart || !this.series) return;
          const p0 = performance.now();
          target.useBitmapCoordinateSpace((scope) => {
            if (!this.frame(scope.mediaSize.width, scope.mediaSize.height)) return;
            this.textLeft = TEXT_BUDGET;
            fn(scope.context, scope.horizontalPixelRatio, scope.verticalPixelRatio);
          });
          const dt = performance.now() - p0;
          gfxStats.draws++;
          gfxStats.lastMs = dt;
          gfxStats.sumMs += dt;
          if (dt > gfxStats.maxMs) gfxStats.maxMs = dt;
        },
      }),
    });
    this.views = [
      mk((c, hr, vr) => {
        this.drawBands(c, hr, vr);
        this.drawBoxes(c, hr, vr);
      }, 'bottom'),
      mk((c, hr, vr) => {
        this.drawBarColors(c, hr, vr);
        this.drawLines(c, hr, vr);
        this.drawMarkers(c, hr, vr);
        this.drawLabels(c, hr, vr);
      }, 'normal'),
    ];
  }

  attached(p: SeriesAttachedParameter<Time>): void {
    this.chart = p.chart;
    this.series = p.series;
    this.requestUpdate = p.requestUpdate;
  }
  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }
  updateAllViews(): void {}
  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  setGraphics(g: GraphicsIndex | null): void {
    this.g = g;
    this.requestUpdate?.();
  }
  setVisible(v: boolean): void {
    if (this.visible === v) return;
    this.visible = v;
    this.requestUpdate?.();
  }
  setHiddenGroups(s: ReadonlySet<string>): void {
    this.hiddenGroups = s;
    this.requestUpdate?.();
  }
  redraw(): void {
    this.requestUpdate?.();
  }

  // ------------------------------------------------------------------ frame setup

  private frame(w: number, h: number): boolean {
    const bars = this.pane.bars();
    if (!bars || bars.count === 0 || !this.chart) return false;
    if (this.mapTimes !== bars.time || this.mapCount !== bars.count) {
      this.map.set(bars.time, bars.count);
      this.mapTimes = bars.time;
      this.mapCount = bars.count;
    }
    const ts = this.chart.timeScale();
    const a = ts.logicalToCoordinate(0 as never);
    const b = ts.logicalToCoordinate(1 as never);
    if (a === null || b === null) return false;
    const step = (b as number) - (a as number);
    if (!(step > 0)) return false;
    this.ax = a as number;
    this.step = step;
    this.W = w;
    this.H = h;
    this.t0 = this.map.logicalToTime((-PAD_PX - this.ax) / step);
    this.t1 = this.map.logicalToTime((w + PAD_PX - this.ax) / step);
    return true;
  }

  private X(t: number): number {
    return this.ax + this.map.timeToLogical(t) * this.step;
  }
  private Y(p: number): number | null {
    const y = this.series!.priceToCoordinate(p);
    return y === null ? null : (y as number);
  }
  private hidden(group: string | undefined): boolean {
    return group !== undefined && this.hiddenGroups.size > 0 && this.hiddenGroups.has(group);
  }

  private dash(kind: LineStyleName | undefined, wpx: number, hr: number): number[] {
    if (kind !== 'dashed' && kind !== 'dotted') return this.NO_DASH;
    if (hr !== this.dashHr) {
      this.dashCache.clear();
      this.dashHr = hr;
    }
    const key = (kind === 'dashed' ? 1 : 2) * 1000 + wpx;
    let d = this.dashCache.get(key);
    if (!d) {
      d = kind === 'dashed' ? [Math.max(4, wpx * 3) + 2 * hr, Math.max(3, wpx * 2) + hr] : [Math.max(1, wpx), Math.max(2, wpx * 2)];
      this.dashCache.set(key, d);
    }
    return d;
  }

  // ------------------------------------------------------------------ bands (line fills)

  private drawBands(ctx: CanvasRenderingContext2D, hr: number, vr: number): void {
    const g = this.g!;
    gfxStats.lastObjects = 0;
    if (g.bands.length === 0) return;
    const q = this.q;
    q.clear();
    g.bandIdx.query(this.t0, this.t1, q);
    q.sortAsc();
    gfxStats.lastObjects += q.n;
    const { W, H } = this;
    let open = false;
    let lastFill = '';
    for (let k = 0; k < q.n; k++) {
      const b = g.bands[q.data[k]];
      if (this.hidden(b.group)) continue;
      const pts = b.points;
      const [v0, v1] = bandVertexRange(pts, this.t0, this.t1);
      const nv = v1 - v0 + 1;
      if (nv < 1) continue;
      const ext = b.extendRight === true && v1 === Math.floor(pts.length / 3) - 1;
      const cnt = nv + (ext ? 1 : 0);
      if (this.bandXY.length < cnt * 3) this.bandXY = new Float64Array(cnt * 3 + 1024);
      const xy = this.bandXY;
      let ymin = Infinity;
      let ymax = -Infinity;
      let ok = true;
      for (let i = 0; i < nv; i++) {
        const o = (v0 + i) * 3;
        const yt = this.Y(pts[o + 1]);
        const yb = this.Y(pts[o + 2]);
        if (yt === null || yb === null) {
          ok = false;
          break;
        }
        xy[i * 3] = this.X(pts[o]) * hr;
        xy[i * 3 + 1] = clamp(yt * vr, -1e5, 1e5);
        xy[i * 3 + 2] = clamp(yb * vr, -1e5, 1e5);
        if (yt < ymin) ymin = yt;
        if (yb < ymin) ymin = yb;
        if (yt > ymax) ymax = yt;
        if (yb > ymax) ymax = yb;
      }
      if (!ok || ymax < 0 || ymin > H) continue;
      if (ext) {
        const o = (nv - 1) * 3;
        xy[nv * 3] = Math.max(xy[o], W * hr);
        xy[nv * 3 + 1] = xy[o + 1];
        xy[nv * 3 + 2] = xy[o + 2];
      }
      if (xy[(cnt - 1) * 3] < 0 || xy[0] > W * hr) continue;
      const stroke = !!b.border;
      if (open && (stroke || b.fill !== lastFill)) {
        ctx.fill();
        open = false;
      }
      if (!open) {
        ctx.beginPath();
        if (b.fill !== lastFill) ctx.fillStyle = lastFill = b.fill;
        open = true;
      }
      ctx.moveTo(xy[0], xy[1]);
      for (let i = 1; i < cnt; i++) ctx.lineTo(xy[i * 3], xy[i * 3 + 1]);
      for (let i = cnt - 1; i >= 0; i--) ctx.lineTo(xy[i * 3], xy[i * 3 + 2]);
      ctx.closePath();
      if (stroke) {
        ctx.fill();
        open = false;
        ctx.strokeStyle = b.border!;
        ctx.lineWidth = Math.max(1, Math.round((b.borderWidth ?? 1) * hr));
        ctx.stroke();
      }
    }
    if (open) ctx.fill();
  }

  // ------------------------------------------------------------------ boxes

  private drawBoxes(ctx: CanvasRenderingContext2D, hr: number, vr: number): void {
    const g = this.g!;
    if (g.boxes.length === 0) return;
    const q = this.q;
    q.clear();
    g.boxIdx.query(this.t0, this.t1, q);
    q.sortAsc();
    gfxStats.lastObjects += q.n;
    const { W, H } = this;
    const wb = W * hr;
    const hb = H * vr;
    let lastFill = '';
    for (let k = 0; k < q.n; k++) {
      const b = g.boxes[q.data[k]];
      if (this.hidden(b.group)) continue;
      const xa = this.X(b.t1 < b.t2 ? b.t1 : b.t2);
      let xb = b.extendRight ? W : this.X(b.t1 < b.t2 ? b.t2 : b.t1);
      if (xb < xa) xb = xa;
      if (xb < 0 || xa > W) continue;
      const ya = this.Y(b.p1 > b.p2 ? b.p1 : b.p2);
      const yb = this.Y(b.p1 > b.p2 ? b.p2 : b.p1);
      if (ya === null || yb === null || yb < 0 || ya > H) continue;
      if (xb - xa < 0.5 && yb - ya < 0.5) continue;
      const left = Math.round(clamp(xa * hr, -8, wb + 8));
      const right = Math.round(clamp(xb * hr, -8, wb + 8));
      const top = Math.round(clamp(ya * vr, -8, hb + 8));
      const bottom = Math.round(clamp(yb * vr, -8, hb + 8));
      const w = Math.max(1, right - left);
      const h = Math.max(1, bottom - top);
      if (b.fill) {
        if (b.fill !== lastFill) ctx.fillStyle = lastFill = b.fill;
        ctx.fillRect(left, top, w, h);
      }
      if (b.border) {
        const bw = Math.max(1, Math.round((b.borderWidth ?? 1) * hr));
        ctx.strokeStyle = b.border;
        ctx.lineWidth = bw;
        ctx.setLineDash(this.dash(b.borderDash, bw, hr));
        if (w > bw && h > bw) ctx.strokeRect(left + bw / 2, top + bw / 2, w - bw, h - bw);
        else ctx.strokeRect(left, top, w, h);
        ctx.setLineDash(this.NO_DASH);
      }
      if (b.text && this.step >= MIN_SPACING_FOR_TEXT) {
        const size = b.textSize ?? GFX_DEFAULTS.boxTextSize;
        const cx1 = Math.max(xa, 0);
        const cx2 = Math.min(xb, W);
        const avail = cx2 - cx1;
        if (this.textLeft > 0 && avail > 14 && yb - ya >= textH(b.text, size) + 2) {
          const tw = textW(ctx, b.text, size);
          if (tw + 6 <= avail) {
            this.textLeft--;
            ctx.font = `${Math.round(size * vr)}px ${FONT_FAMILY}`;
            ctx.fillStyle = lastFill = b.textColor ?? GFX_DEFAULTS.text;
            const h2 = b.textH ?? 'center';
            const v2 = b.textV ?? 'middle';
            ctx.textAlign = h2;
            const tx = h2 === 'left' ? cx1 + 4 : h2 === 'right' ? cx2 - 4 : (cx1 + cx2) / 2;
            const ty = v2 === 'top' ? Math.max(ya, 0) + 3 : v2 === 'bottom' ? Math.min(yb, H) - 3 : (Math.max(ya, 0) + Math.min(yb, H)) / 2;
            fillBlock(ctx, b.text, tx * hr, ty * vr, size * vr, v2);
          }
        }
      }
    }
  }

  // ------------------------------------------------------------------ bar colors

  private drawBarColors(ctx: CanvasRenderingContext2D, hr: number, vr: number): void {
    const g = this.g!;
    if (g.barColors.length === 0) return;
    const bars = this.pane.bars();
    if (!bars) return;
    const [lo, hi] = g.barColorRange(this.t0, this.t1);
    if (hi <= lo) return;
    const times = bars.time;
    const n = bars.count;
    const spacing = this.map.spacing;
    // candle geometry as Lightweight Charts computes it
    const bs = this.step;
    let barW: number;
    if (bs >= 2.5 && bs <= 4) barW = Math.floor(3 * hr);
    else {
      const coeff = 1 - 0.2 * (Math.atan(Math.max(4, bs) - 4) / (Math.PI * 0.5));
      barW = Math.max(Math.floor(hr), Math.min(Math.floor(bs * coeff * hr), Math.floor(bs * hr)));
    }
    const wickParity = Math.floor(hr);
    if (barW >= 2 && wickParity % 2 !== barW % 2) barW--;
    let wickW = Math.min(Math.floor(hr), Math.floor(bs * hr));
    wickW = Math.max(Math.floor(hr), Math.min(wickW, barW));
    const wickOff = Math.floor(wickW * 0.5);
    const bodyOff = Math.floor(barW * 0.5);
    let last = '';
    for (let k = lo; k < hi; k++) {
      const bc = g.barColors[g.bcOrder[k]];
      if (this.hidden(bc.group)) continue;
      const j = lowerIndex(times, n, bc.time);
      if (j < 0 || bc.time - times[j] >= spacing) continue;
      const xc = Math.round((this.ax + j * this.step) * hr);
      if (xc < -20 || xc > this.W * hr + 20) continue;
      const yo = this.Y(bars.open[j]);
      const yc = this.Y(bars.close[j]);
      const yh = this.Y(bars.high[j]);
      const yl = this.Y(bars.low[j]);
      if (yo === null || yc === null || yh === null || yl === null) continue;
      if (bc.color !== last) ctx.fillStyle = last = bc.color;
      const top = Math.round((yo < yc ? yo : yc) * vr);
      const bottom = Math.round((yo < yc ? yc : yo) * vr);
      const high = Math.round(yh * vr);
      const low = Math.round(yl * vr);
      ctx.fillRect(xc - wickOff, high, wickW, low - high + 1);
      ctx.fillRect(xc - bodyOff, top, barW, bottom - top + 1);
    }
  }

  // ------------------------------------------------------------------ lines

  private drawLines(ctx: CanvasRenderingContext2D, hr: number, vr: number): void {
    const g = this.g!;
    if (g.lines.length === 0) return;
    const q = this.q;
    q.clear();
    g.lineIdx.query(this.t0, this.t1, q);
    q.sortAsc();
    const { W, H } = this;
    if (this.seg.length < q.n * 4) this.seg = new Float64Array(q.n * 4 + 1024);
    const seg = this.seg;
    const XL = -50;
    const XR = W + 50;
    let open = false;
    let lc = '';
    let lw = -1;
    let ld: number[] | null = null;
    let any = false;
    for (let k = 0; k < q.n; k++) {
      const l = g.lines[q.data[k]];
      const o = k * 4;
      seg[o] = NaN;
      if (this.hidden(l.group)) continue;
      let x1 = this.X(l.t1);
      let x2 = this.X(l.t2);
      let y1 = this.Y(l.p1) as number;
      let y2 = this.Y(l.p2) as number;
      if (y1 === null || y2 === null) continue;
      if (x1 > x2) {
        let t = x1; x1 = x2; x2 = t;
        t = y1; y1 = y2; y2 = t;
      }
      const dx = x2 - x1;
      const slope = dx > 1e-9 ? (y2 - y1) / dx : 0;
      if (dx > 1e-9) {
        if (l.extendLeft) { y1 += (XL - x1) * slope; x1 = XL; }
        if (l.extendRight) { y2 += (XR - x2) * slope; x2 = XR; }
        // clip to [XL, XR] so extrapolated far-away coordinates stay numerically sane
        if (x1 < XL) { y1 += (XL - x1) * slope; x1 = XL; }
        if (x2 > XR) { y2 -= (x2 - XR) * slope; x2 = XR; }
      } else {
        if (l.extendLeft) x1 = XL;
        if (l.extendRight) x2 = XR;
      }
      if (x2 < 0 || x1 > W) continue;
      const ymin = y1 < y2 ? y1 : y2;
      const ymax = y1 < y2 ? y2 : y1;
      if (ymax < 0 || ymin > H) continue;
      seg[o] = x1; seg[o + 1] = y1; seg[o + 2] = x2; seg[o + 3] = y2;
      const wpx = Math.max(1, Math.round((l.width ?? 1) * hr));
      const dash = this.dash(l.dash, wpx, hr);
      if (!open || l.color !== lc || wpx !== lw || dash !== ld) {
        if (open) ctx.stroke();
        ctx.beginPath();
        ctx.strokeStyle = lc = l.color;
        ctx.lineWidth = lw = wpx;
        ctx.setLineDash((ld = dash));
        open = true;
      }
      any = true;
      const horiz = Math.abs(y2 - y1) * vr < 0.01;
      const vert = Math.abs(x2 - x1) * hr < 0.01;
      if (horiz) {
        const yy = wpx % 2 ? Math.floor(y1 * vr) + 0.5 : Math.round(y1 * vr);
        ctx.moveTo(Math.round(x1 * hr), yy);
        ctx.lineTo(Math.round(x2 * hr), yy);
      } else if (vert) {
        const xx = wpx % 2 ? Math.floor(x1 * hr) + 0.5 : Math.round(x1 * hr);
        ctx.moveTo(xx, Math.round(y1 * vr));
        ctx.lineTo(xx, Math.round(y2 * vr));
      } else {
        ctx.moveTo(x1 * hr, y1 * vr);
        ctx.lineTo(x2 * hr, y2 * vr);
      }
    }
    if (open) ctx.stroke();
    ctx.setLineDash(this.NO_DASH);
    if (!any || this.step < MIN_SPACING_FOR_TEXT) return;
    // texts
    for (let k = 0; k < q.n && this.textLeft > 0; k++) {
      const o = k * 4;
      if (seg[o] !== seg[o]) continue;
      const l = g.lines[q.data[k]];
      if (!l.text) continue;
      const size = l.textSize ?? GFX_DEFAULTS.lineTextSize;
      const x1 = Math.max(seg[o], 0);
      const x2 = Math.min(seg[o + 2], W);
      const tw = textW(ctx, l.text, size);
      if (x2 - x1 < tw + 8) continue;
      const pos = l.textPos ?? 'center';
      const tx = pos === 'left' ? x1 + 4 : pos === 'right' ? x2 - 4 : (x1 + x2) / 2;
      const dxs = seg[o + 2] - seg[o];
      const ty = dxs > 1e-9 ? seg[o + 1] + ((tx - seg[o]) * (seg[o + 3] - seg[o + 1])) / dxs : seg[o + 1];
      const above = (l.textSide ?? 'above') === 'above';
      this.textLeft--;
      ctx.font = `${Math.round(size * vr)}px ${FONT_FAMILY}`;
      ctx.fillStyle = l.textColor ?? l.color;
      ctx.textAlign = pos === 'left' ? 'left' : pos === 'right' ? 'right' : 'center';
      fillBlock(ctx, l.text, tx * hr, (above ? ty - 2 - (l.width ?? 1) / 2 : ty + 2 + (l.width ?? 1) / 2) * vr, size * vr, above ? 'bottom' : 'top');
    }
  }

  // ------------------------------------------------------------------ markers

  private drawMarkers(ctx: CanvasRenderingContext2D, hr: number, vr: number): void {
    const g = this.g!;
    if (g.markers.length === 0) return;
    const bars = this.pane.bars();
    if (!bars) return;
    const q = this.q;
    q.clear();
    g.markerIdx.query(this.t0, this.t1, q);
    q.sortAsc();
    const { W } = this;
    const times = bars.time;
    const n = bars.count;
    const spacing = this.map.spacing;
    for (let k = 0; k < q.n; k++) {
      const m = g.markers[q.data[k]];
      if (this.hidden(m.group)) continue;
      const x = this.X(m.time);
      if (x < -20 || x > W + 20) continue;
      const s = m.size ?? GFX_DEFAULTS.markerSize;
      let cy: number;
      if (m.position === 'price') {
        const y = this.Y(m.price as number);
        if (y === null) continue;
        cy = y;
      } else {
        const j = lowerIndex(times, n, m.time);
        if (j < 0 || (j === n - 1 && m.time - times[j] >= spacing)) continue;
        const y = this.Y(m.position === 'above' ? bars.high[j] : bars.low[j]);
        if (y === null) continue;
        cy = m.position === 'above' ? y - MARKER_GAP - s / 2 : y + MARKER_GAP + s / 2;
      }
      if (cy < -s - 20 || cy > this.H + s + 20) continue;
      const cxb = x * hr;
      const cyb = cy * vr;
      if (m.shape !== 'none') drawShape(ctx, m.shape, cxb, cyb, s * hr, m.color);
      if (m.text && this.textLeft > 0 && this.step >= MIN_SPACING_FOR_TEXT) {
        const ts = GFX_DEFAULTS.markerTextSize;
        this.textLeft--;
        ctx.font = `${Math.round(ts * vr)}px ${FONT_FAMILY}`;
        ctx.fillStyle = m.textColor ?? m.color;
        ctx.textAlign = 'center';
        const below = m.position === 'below';
        const off = m.shape === 'none' ? 0 : (s / 2 + 2) * vr;
        fillBlock(ctx, m.text, cxb, below ? cyb + off : cyb - off, ts * vr, below ? 'top' : 'bottom');
      }
    }
  }

  // ------------------------------------------------------------------ labels

  private drawLabels(ctx: CanvasRenderingContext2D, hr: number, vr: number): void {
    const g = this.g!;
    if (g.labels.length === 0 || this.step < MIN_SPACING_FOR_TEXT) return;
    const q = this.q;
    q.clear();
    g.labelIdx.query(this.t0, this.t1, q);
    q.sortAsc();
    const { W, H } = this;
    ctx.textBaseline = 'middle';
    for (let k = 0; k < q.n && this.textLeft > 0; k++) {
      const l = g.labels[q.data[k]];
      if (this.hidden(l.group) || !l.text) continue;
      const x = this.X(l.time);
      const y = this.Y(l.price);
      if (y === null || y < -20 || y > H + 20) continue;
      const size = l.size ?? GFX_DEFAULTS.labelSize;
      const tw = textW(ctx, l.text, size);
      const th = textH(l.text, size);
      const align = l.align ?? 'center';
      const left = align === 'left' ? x : align === 'right' ? x - tw : x - tw / 2;
      if (left > W + 4 || left + tw < -4) continue;
      this.textLeft--;
      ctx.font = `${Math.round(size * vr)}px ${FONT_FAMILY}`;
      if (l.bg) {
        ctx.fillStyle = l.bg;
        const padX = 3;
        const padY = 2;
        ctx.fillRect(Math.round((left - padX) * hr), Math.round((y - th / 2 - padY) * vr), Math.round((tw + 2 * padX) * hr), Math.round((th + 2 * padY) * vr));
      }
      ctx.fillStyle = l.color ?? GFX_DEFAULTS.text;
      ctx.textAlign = 'left';
      fillBlock(ctx, l.text, left * hr, y * vr, size * vr, 'middle');
    }
  }
}

function drawShape(ctx: CanvasRenderingContext2D, shape: MarkerShape, cx: number, cy: number, s: number, color: string): void {
  const r = s / 2;
  if (shape === 'cross') {
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, s * 0.18);
    const d = s * 0.4;
    ctx.beginPath();
    ctx.moveTo(cx - d, cy - d);
    ctx.lineTo(cx + d, cy + d);
    ctx.moveTo(cx + d, cy - d);
    ctx.lineTo(cx - d, cy + d);
    ctx.stroke();
    return;
  }
  ctx.fillStyle = color;
  ctx.beginPath();
  switch (shape) {
    case 'circle':
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      break;
    case 'square':
      ctx.rect(cx - s * 0.4, cy - s * 0.4, s * 0.8, s * 0.8);
      break;
    case 'diamond':
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx + r, cy);
      ctx.lineTo(cx, cy + r);
      ctx.lineTo(cx - r, cy);
      ctx.closePath();
      break;
    case 'triangleUp':
      ctx.moveTo(cx, cy - s * 0.45);
      ctx.lineTo(cx + r, cy + s * 0.45);
      ctx.lineTo(cx - r, cy + s * 0.45);
      ctx.closePath();
      break;
    case 'triangleDown':
      ctx.moveTo(cx, cy + s * 0.45);
      ctx.lineTo(cx + r, cy - s * 0.45);
      ctx.lineTo(cx - r, cy - s * 0.45);
      ctx.closePath();
      break;
    case 'arrowUp':
    case 'arrowDown': {
      const dir = shape === 'arrowUp' ? -1 : 1;
      const tip = cy + dir * r;
      const base = cy - dir * r;
      const headBase = tip - dir * s * 0.55;
      const sw = s * 0.18;
      ctx.moveTo(cx, tip);
      ctx.lineTo(cx + r, headBase);
      ctx.lineTo(cx + sw, headBase);
      ctx.lineTo(cx + sw, base);
      ctx.lineTo(cx - sw, base);
      ctx.lineTo(cx - sw, headBase);
      ctx.lineTo(cx - r, headBase);
      ctx.closePath();
      break;
    }
    case 'star': {
      const ro = s * 0.55;
      const ri = ro * 0.4;
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const rr = i % 2 === 0 ? ro : ri;
        const px = cx + Math.cos(a) * rr;
        const py = cy + Math.sin(a) * rr;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
    default:
      return;
  }
  ctx.fill();
}
