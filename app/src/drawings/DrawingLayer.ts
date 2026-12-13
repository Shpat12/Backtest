/**
 * One series primitive per pane. Renders every drawing of the pane's symbol, the in-progress preview and
 * the selection handles in bitmap space. Redraws only through requestUpdate (store / selection / interaction
 * changes); Lightweight Charts invokes the renderer itself on pan / zoom.
 * Drawings live in the main pane only: the primitive is attached to the main series, so it is rendered
 * (and hit-tested, see interaction.ts) only there.
 */
import { drawingVisibleIn } from './model';
import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  SeriesAttachedParameter,
  Time,
} from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type { Bars, ChartPaneHandle, Drawing, DrawingText } from '../types';
import { formatTime, onTimeZoneChange } from '../timefmt';
import { Coords, lowerIndex } from './coords';
import { FIB_SLOTS, fibLabel, fibLevelPrice, sortedEnabled } from './fib';
import type { Controller } from './shared';
import { GANN_SLOTS, gannBodyHit, gannLabel, gannPrice, gannTime, priceLabelPos, sortedEnabledGann, timeLabelPos } from './gann';
import { drawTextAlong, drawTextInBox, fontOf, setDash } from './paint';
import { POS_ENTRY, POS_RIGHT, POS_STOP, POS_TARGET, isPositionType, positionStats } from './position';
import { HIT_BODY, HIT_NONE, HANDLE_RADIUS, boxXRange, distToPolyline, hitTest, lineSegments, withAlpha, type Px, type Viewport } from './tools';
import { getAvwap, type AvwapResult } from './vwap';

const HANDLE_R = 5;

interface AvwapData {
  res: AvwapResult;
  /** window index of allBars()[0] is -ws: allIdx = winIdx + ws */
  ws: number;
  winCount: number;
}

export class DrawingLayer implements ISeriesPrimitive<Time> {
  readonly coords: Coords;
  /** Hit result of the last `hit()` call (avoids allocation). */
  hitDrawing: Drawing | null = null;
  hitHandle = HIT_NONE;

  private params: SeriesAttachedParameter<Time> | null = null;
  private symbol: string | null = null;
  private unsubStore: (() => void) | null = null;
  private unsubSel: (() => void) | null = null;
  private unsubData: (() => void) | null = null;
  private unsubDraft: (() => void) | null = null;
  private unsubUi: (() => void) | null = null;
  private unsubTz: (() => void) | null = null;
  private preview: Drawing | null = null;
  private hoverId: string | null = null;

  private readonly views: IPrimitivePaneView[];
  private readonly renderer: IPrimitivePaneRenderer;
  private priceViews: ISeriesPrimitiveAxisView[] = [];
  private timeViews: ISeriesPrimitiveAxisView[] = [];
  private viewsKey = '';

  // scratch (no per-frame allocation)
  private readonly pts: Px[] = [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ];
  /** Handle positions: up to 4 (long/short: entry, target, stop, right edge). */
  private readonly hp: Px[] = [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ];
  private readonly segs: number[] = [];
  private readonly levelYs = new Float64Array(FIB_SLOTS);
  private readonly levelPrices = new Float64Array(FIB_SLOTS);
  private readonly order = new Int32Array(FIB_SLOTS);
  private readonly gannXs = new Float64Array(GANN_SLOTS);
  private readonly gannYs = new Float64Array(GANN_SLOTS);
  private readonly gannOrdP = new Int32Array(GANN_SLOTS);
  private readonly gannOrdT = new Int32Array(GANN_SLOTS);
  /** Brush stroke in CSS px, flat x,y (scratch, grows). */
  private brushXY: number[] = [];
  private readonly vp: Viewport = { w: 0, h: 0 };

  constructor(
    private readonly pane: ChartPaneHandle,
    private readonly ctrl: Controller,
  ) {
    this.coords = new Coords(pane);
    const self = this;
    this.renderer = {
      draw(target: CanvasRenderingTarget2D) {
        target.useBitmapCoordinateSpace((scope) => {
          self.render(scope.context, scope.horizontalPixelRatio, scope.verticalPixelRatio, scope.mediaSize.width, scope.mediaSize.height);
        });
      },
    };
    this.views = [{ renderer: () => this.renderer, zOrder: () => 'top' }];
  }

  // ---- primitive lifecycle ------------------------------------------------

  attached(p: SeriesAttachedParameter<Time>): void {
    this.params = p;
    this.unsubSel = this.ctrl.selection.subscribe(() => this.requestUpdate());
    this.unsubDraft = this.ctrl.onDraft(() => this.requestUpdate());
    this.unsubUi = this.ctrl.ui.subscribe(() => this.requestUpdate());
    this.unsubTz = onTimeZoneChange(() => this.requestUpdate());
    this.unsubData = this.pane.onDataChanged(() => this.sync());
    this.sync();
  }

  detached(): void {
    this.unsubStore?.();
    this.unsubSel?.();
    this.unsubData?.();
    this.unsubDraft?.();
    this.unsubUi?.();
    this.unsubTz?.();
    this.unsubStore = this.unsubSel = this.unsubData = this.unsubDraft = this.unsubUi = this.unsubTz = null;
    this.params = null;
  }

  /** Re-read bars and symbol (called on symbol / timeframe change). */
  sync(): void {
    this.coords.refresh();
    const sym = this.pane.symbol();
    if (sym !== this.symbol) {
      this.unsubStore?.();
      this.unsubStore = null;
      this.symbol = sym;
      if (sym) this.unsubStore = this.ctrl.store.subscribe(sym, () => this.requestUpdate());
    }
    this.viewsKey = '';
    this.requestUpdate();
  }

  requestUpdate(): void {
    this.params?.requestUpdate();
  }

  setPreview(d: Drawing | null): void {
    this.preview = d;
    this.requestUpdate();
  }

  setHover(id: string | null): void {
    if (id === this.hoverId) return;
    this.hoverId = id;
    this.requestUpdate();
  }

  // ---- visibility ---------------------------------------------------------------

  /** The drawing as rendered: the settings-dialog draft replaces the stored drawing while editing. */
  private live(d: Drawing): Drawing {
    const dr = this.ctrl.draft;
    return dr && dr.id === d.id ? dr : d;
  }

  /** Not hidden on the current timeframe. */
  /** Drawing is visible here: it belongs to this pane (or is global) and is not hidden on the pane's timeframe. */
  shownOnTf(d: Drawing): boolean {
    if (!drawingVisibleIn(d, this.pane.id)) return false;
    const h = d.hiddenTfs;
    return !h || h.length === 0 || h.indexOf(this.pane.timeframe()) < 0;
  }

  // ---- primitive views ------------------------------------------------------------

  updateAllViews(): void {
    const sym = this.symbol;
    const ctrl = this.ctrl;
    const sel = ctrl.selection.id;
    const key = sym ? `${sym}#${ctrl.store.version(sym)}#${ctrl.draftVersion}#${sel ?? ''}#${ctrl.ui.hidden ? 1 : 0}#${this.pane.timeframe()}` : '';
    if (key === this.viewsKey) return;
    this.viewsKey = key;
    const pv: ISeriesPrimitiveAxisView[] = [];
    const tv: ISeriesPrimitiveAxisView[] = [];
    if (sym && !ctrl.ui.hidden) {
      for (const d0 of ctrl.store.get(sym)) {
        if (!this.shownOnTf(d0)) continue;
        const d = this.live(d0);
        const st = d.style;
        switch (d.type) {
          case 'hline':
            if (st.showLabel) pv.push(this.priceView(d0, 0, () => this.live(d0).style.color));
            break;
          case 'vline':
            if (st.showLabel) tv.push(this.timeView(d0, 0, () => this.live(d0).style.color));
            break;
          case 'trendline':
          case 'ray':
          case 'extended':
            if (st.showLabel) {
              pv.push(this.priceView(d0, 0, () => this.live(d0).style.color));
              pv.push(this.priceView(d0, 1, () => this.live(d0).style.color));
            }
            break;
          case 'long':
          case 'short':
            if (d0.id === sel) {
              pv.push(this.priceView(d0, 0, () => this.live(d0).style.color));
              pv.push(this.priceView(d0, 1, () => this.live(d0).style.profitColor ?? '#089981'));
              pv.push(this.priceView(d0, 2, () => this.live(d0).style.stopColor ?? '#f23645'));
              tv.push(this.timeView(d0, 0, () => this.live(d0).style.color));
            }
            break;
          default:
            break;
        }
      }
    }
    this.priceViews = pv;
    this.timeViews = tv;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }
  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.priceViews;
  }
  timeAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.timeViews;
  }

  private priceView(d0: Drawing, idx: number, color: () => string): ISeriesPrimitiveAxisView {
    const series = this.pane.series;
    const price = (): number => this.live(d0).points[idx]?.price ?? NaN;
    return {
      coordinate: () => (series.priceToCoordinate(price()) as number | null) ?? -1e5,
      text: () => series.priceFormatter().format(price()),
      textColor: () => '#ffffff',
      backColor: color,
      visible: () => {
        const y = series.priceToCoordinate(price()) as number | null;
        return y !== null && y >= 0 && y <= this.pane.chart.paneSize(0).height;
      },
    };
  }

  private timeView(d0: Drawing, idx: number, color: () => string): ISeriesPrimitiveAxisView {
    const coords = this.coords;
    const time = (): number => this.live(d0).points[idx]?.time ?? 0;
    return {
      coordinate: () => coords.timeToX(time()) ?? -1e5,
      text: () => formatTime(time()),
      textColor: () => '#ffffff',
      backColor: color,
      visible: () => {
        const x = coords.timeToX(time());
        return x !== null && x >= 0 && x <= this.pane.chart.paneSize(0).width;
      },
    };
  }

  // ---- geometry shared with interaction ------------------------------------------

  viewport(): Viewport {
    const s = this.pane.chart.paneSize(0);
    this.vp.w = s.width;
    this.vp.h = s.height;
    return this.vp;
  }

  /** Fill `out` with the anchors of `d` in CSS pixels. False if the chart can't convert yet. */
  toPx(d: Drawing, out: Px[]): boolean {
    for (let i = 0; i < d.points.length && i < out.length; i++) {
      const x = this.coords.timeToX(d.points[i].time);
      const y = this.coords.priceToY(d.points[i].price);
      if (x === null || y === null) return false;
      out[i].x = x;
      out[i].y = y;
    }
    return true;
  }

  // ---- anchored VWAP ---------------------------------------------------------------

  private avwapData(d: Drawing): AvwapData | null {
    const win = this.pane.bars();
    const all: Bars | null = this.pane.allBars() ?? win;
    if (!all || all.count === 0 || !win) return null;
    const ws = all === win ? 0 : this.pane.windowStart();
    let idx = lowerIndex(all.time, all.count, d.points[0].time);
    if (idx < 0) idx = 0;
    const v = d.style.vwap!;
    const res = getAvwap(all, idx, v.source, v.bands);
    return { res, ws, winCount: win.count };
  }

  /** Anchor handle position of an AVWAP (on the line at the anchor bar). */
  private avwapAnchor(d: Drawing, out: Px): boolean {
    const x = this.coords.timeToX(d.points[0].time);
    if (x === null) return false;
    const data = this.avwapData(d);
    const p = data ? data.res.vwap[0] : d.points[0].price;
    const y = this.coords.priceToY(p);
    if (y === null) return false;
    out.x = x;
    out.y = y;
    return true;
  }

  private avwapHit(d: Drawing, x: number, y: number, tol: number): boolean {
    const data = this.avwapData(d);
    if (!data) return false;
    const l = this.coords.xToLogical(x);
    if (l === null) return false;
    const i = Math.round(l);
    const k = i + data.ws - data.res.start;
    if (i < 0 || i >= data.winCount || k < 0 || k >= data.res.vwap.length) return false;
    const m = data.res.vwap[k];
    const v = d.style.vwap!;
    const y0 = this.coords.priceToY(m);
    if (y0 !== null && Math.abs(y - y0) <= tol) return true;
    if (v.bands && data.res.sd) {
      const sd = data.res.sd[k];
      for (let b = 0; b < 3; b++) {
        const mult = v.mults[b];
        if (!(mult > 0)) continue;
        for (let s = -1; s <= 1; s += 2) {
          const yy = this.coords.priceToY(m + s * mult * sd);
          if (yy !== null && Math.abs(y - yy) <= tol) return true;
        }
      }
    }
    return false;
  }

  // ---- fib -----------------------------------------------------------------------

  private computeLevels(d: Drawing): void {
    const f = d.style.fib!;
    const p1 = d.points[0].price;
    const p2 = d.points[1].price;
    for (let i = 0; i < FIB_SLOTS; i++) {
      const lv = f.levels[i];
      if (!lv || !lv.on) {
        this.levelYs[i] = NaN;
        this.levelPrices[i] = NaN;
        continue;
      }
      const p = fibLevelPrice(p1, p2, lv.value, f.reverse, f.log);
      this.levelPrices[i] = p;
      this.levelYs[i] = this.coords.priceToY(p) ?? NaN;
    }
  }

  /** Pixel x / y of every enabled time / price level into gannXs / gannYs (NaN = disabled or not convertible). */
  private computeGann(d: Drawing): void {
    const g = d.style.gann!;
    const p = d.points;
    for (let i = 0; i < GANN_SLOTS; i++) {
      const tl = g.timeLevels[i];
      this.gannXs[i] = tl && tl.on ? (this.coords.timeToX(gannTime(p[0].time, p[1].time, tl.value, g.reverse)) ?? NaN) : NaN;
      const pl = g.priceLevels[i];
      this.gannYs[i] = pl && pl.on ? (this.coords.priceToY(gannPrice(p[0].price, p[1].price, pl.value, g.reverse)) ?? NaN) : NaN;
    }
  }

  /** Handle pixel positions of `d` into `out`; returns how many (or -1 if not convertible yet). */
  handlePx(d: Drawing, out: Px[]): number {
    if (d.type === 'brush') return 0; // no handles: the whole stroke is the body
    if (d.type === 'avwap') return this.avwapAnchor(d, out[0]) ? 1 : -1;
    if (!this.toPx(d, this.pts)) return -1;
    if (isPositionType(d.type)) {
      const e = this.pts[0];
      const t = this.pts[1];
      const s = this.pts[2];
      out[POS_ENTRY].x = e.x;
      out[POS_ENTRY].y = e.y;
      const xm = (e.x + t.x) / 2;
      out[POS_TARGET].x = xm;
      out[POS_TARGET].y = t.y;
      out[POS_STOP].x = xm;
      out[POS_STOP].y = s.y;
      out[POS_RIGHT].x = t.x;
      out[POS_RIGHT].y = e.y;
      return 4;
    }
    if (d.type === 'gannbox') {
      // corners: 0 = point 1, 1 = point 2, 2 = (time 1, price 2), 3 = (time 2, price 1)
      const a = this.pts[0];
      const b = this.pts[1];
      out[0].x = a.x;
      out[0].y = a.y;
      out[1].x = b.x;
      out[1].y = b.y;
      out[2].x = a.x;
      out[2].y = b.y;
      out[3].x = b.x;
      out[3].y = a.y;
      return 4;
    }
    const n = d.points.length;
    for (let i = 0; i < n && i < 2; i++) {
      out[i].x = this.pts[i].x;
      out[i].y = this.pts[i].y;
    }
    return Math.min(n, 2);
  }

  /** Top-most drawing under (x,y) (CSS px). Sets hitDrawing / hitHandle. */
  hit(x: number, y: number, tol?: number): boolean {
    this.hitDrawing = null;
    this.hitHandle = HIT_NONE;
    const sym = this.symbol;
    if (!sym || !this.coords.ready || this.ctrl.ui.hidden || this.ctrl.ui.locked) return false;
    const vp = this.viewport();
    const list = this.ctrl.store.get(sym);
    const selId = this.ctrl.selection.id;
    const hp = this.hp;
    const tolerance = tol ?? 6;
    // selected drawing first (its handles win over other drawings' bodies)
    for (let pass = 0; pass < 2; pass++) {
      for (let i = list.length - 1; i >= 0; i--) {
        const d = list[i];
        if ((pass === 0) !== (d.id === selId)) continue;
        if (!this.shownOnTf(d)) continue;
        const n = this.handlePx(d, hp);
        if (n < 0) continue;
        if (d.type === 'fib') this.computeLevels(d);
        else if (d.type === 'gannbox') this.computeGann(d);
        const handles = d.id === selId && !d.locked;
        let h: number;
        if (d.type === 'brush') {
          const n2 = this.brushPx(d);
          h = n2 > 1 && distToPolyline(x, y, this.brushXY) <= tolerance + d.style.width / 2 ? HIT_BODY : HIT_NONE;
        } else if (d.type === 'avwap') {
          h = HIT_NONE;
          if (handles) {
            const dx = x - hp[0].x;
            const dy = y - hp[0].y;
            if (dx * dx + dy * dy <= HANDLE_RADIUS * HANDLE_RADIUS) h = 0;
          }
          if (h === HIT_NONE && this.avwapHit(d, x, y, tolerance)) h = HIT_BODY;
        } else {
          h = hitTest(d.type, hp, vp, x, y, tolerance, this.levelYs, handles, n, d.style.extend);
          if (h === HIT_NONE && d.type === 'gannbox' && gannBodyHit(hp[0].x, hp[0].y, hp[1].x, hp[1].y, this.gannXs, this.gannYs, x, y, tolerance)) h = HIT_BODY;
        }
        if (h !== HIT_NONE) {
          this.hitDrawing = d;
          this.hitHandle = h;
          return true;
        }
      }
    }
    return false;
  }

  // ---- rendering ----------------------------------------------------------------

  private render(ctx: CanvasRenderingContext2D, hpr: number, vpr: number, w: number, h: number): void {
    const sym = this.symbol;
    if (!sym || !this.coords.ready || this.ctrl.ui.hidden) return;
    this.vp.w = w;
    this.vp.h = h;
    this.linear = null;
    const list = this.ctrl.store.get(sym);
    const selId = this.ctrl.selection.id;
    let selected: Drawing | null = null;
    ctx.save();
    for (let i = 0; i < list.length; i++) {
      const d0 = list[i];
      if (!this.shownOnTf(d0)) continue;
      const d = this.live(d0);
      if (d0.id === selId) selected = d;
      this.drawOne(ctx, d, hpr, vpr, w, h, false);
    }
    if (this.preview) this.drawOne(ctx, this.preview, hpr, vpr, w, h, true);
    if (selected) this.drawHandles(ctx, selected, hpr, vpr);
    else if (this.hoverId) {
      const d = list.find((x) => x.id === this.hoverId);
      if (d && this.shownOnTf(d)) this.drawHandles(ctx, d, hpr, vpr);
    }
    ctx.restore();
  }

  private drawOne(ctx: CanvasRenderingContext2D, d: Drawing, hpr: number, vpr: number, w: number, h: number, isPreview: boolean): void {
    const st = d.style;
    const lw = Math.max(1, Math.round(st.width * hpr));
    ctx.lineWidth = lw;
    ctx.strokeStyle = st.color;
    ctx.lineCap = 'butt';
    setDash(ctx, st.dash, lw, hpr);
    const off = (lw % 2) / 2;
    ctx.globalAlpha = isPreview ? 0.85 : 1;

    if (d.type === 'brush') {
      this.drawBrush(ctx, d, hpr, vpr, isPreview);
      return;
    }
    if (d.type === 'avwap') {
      this.drawAvwap(ctx, d, hpr, vpr, w, h);
      return;
    }
    const pts = this.pts;
    if (!this.toPx(d, pts)) return;
    const a = pts[0];
    const b = d.points.length > 1 ? pts[1] : null;

    if (d.type === 'rect' && b) {
      this.drawRect(ctx, d, a, b, hpr, vpr, w, h, lw, off);
      return;
    }
    if (d.type === 'fib' && b) {
      this.drawFib(ctx, d, a, b, hpr, vpr, w, h, lw);
      return;
    }
    if (d.type === 'gannbox' && b) {
      this.drawGann(ctx, d, a, b, hpr, vpr, w, h);
      return;
    }
    if (isPositionType(d.type)) {
      this.drawPosition(ctx, d, hpr, vpr, w, h, lw, off);
      return;
    }

    const segs = this.segs;
    segs.length = 0;
    const n = lineSegments(d.type, a, b, this.vp, segs, st.extend);
    if (n === 0) return;
    if (d.type === 'trendline' && (Math.max(a.x, b!.x) < 0 || Math.min(a.x, b!.x) > w || Math.max(a.y, b!.y) < 0 || Math.min(a.y, b!.y) > h)) return;
    ctx.beginPath();
    for (let i = 0; i < segs.length; i += 4) strokeSeg(ctx, segs[i], segs[i + 1], segs[i + 2], segs[i + 3], hpr, vpr, off);
    ctx.stroke();
    ctx.setLineDash([]);
    if (st.middlePoint && b) {
      ctx.fillStyle = st.color;
      ctx.beginPath();
      ctx.arc(((a.x + b.x) / 2) * hpr, ((a.y + b.y) / 2) * vpr, 3.5 * hpr, 0, Math.PI * 2);
      ctx.fill();
    }
    const tx = st.text;
    if (tx && tx.text) this.drawLineText(ctx, d, tx, segs, hpr, vpr, w, h);
  }

  private drawLineText(ctx: CanvasRenderingContext2D, d: Drawing, tx: DrawingText, segs: number[], hpr: number, vpr: number, w: number, h: number): void {
    if (segs.length < 4) return;
    let x1 = segs[0];
    let y1 = segs[1];
    let x2 = segs[2];
    let y2 = segs[3];
    if (d.type === 'vline') {
      x1 = x2 = segs[0];
      y1 = h;
      y2 = 0;
    } else if (x1 > x2) {
      const tx0 = x1;
      const ty0 = y1;
      x1 = x2;
      y1 = y2;
      x2 = tx0;
      y2 = ty0;
    }
    // keep the anchor inside the viewport for long (trend) lines
    if (d.type !== 'vline' && d.type !== 'hline') {
      if (x1 < 0 && x2 > x1) {
        const t = (0 - x1) / (x2 - x1);
        y1 += (y2 - y1) * t;
        x1 = 0;
      }
      if (x2 > w && x2 > x1) {
        const t = (w - x1) / (x2 - x1);
        y2 = y1 + (y2 - y1) * t;
        x2 = w;
      }
    }
    drawTextAlong(ctx, tx, x1, y1, x2, y2, hpr, vpr);
  }

  private drawRect(ctx: CanvasRenderingContext2D, d: Drawing, a: Px, b: Px, hpr: number, vpr: number, w: number, h: number, lw: number, off: number): void {
    const st = d.style;
    const [x0, x1] = boxXRange(a, b, this.vp, st.extend);
    const y0 = Math.min(a.y, b.y);
    const y1 = Math.max(a.y, b.y);
    if (x1 < 0 || x0 > w || y1 < 0 || y0 > h) return;
    const bx0 = Math.round(x0 * hpr) + off;
    const bx1 = Math.round(x1 * hpr) + off;
    const by0 = Math.round(y0 * vpr) + off;
    const by1 = Math.round(y1 * vpr) + off;
    if (st.fillOn !== false && st.fill) {
      ctx.fillStyle = st.fill;
      ctx.fillRect(bx0, by0, bx1 - bx0, by1 - by0);
    }
    const ml = st.middleLine;
    if (ml && ml.on) {
      const mlw = Math.max(1, Math.round(ml.width * hpr));
      ctx.lineWidth = mlw;
      ctx.strokeStyle = ml.color;
      setDash(ctx, ml.dash, mlw, hpr);
      const my = Math.round(((y0 + y1) / 2) * vpr) + (mlw % 2) / 2;
      ctx.beginPath();
      ctx.moveTo(bx0, my);
      ctx.lineTo(bx1, my);
      ctx.stroke();
      ctx.lineWidth = lw;
      ctx.strokeStyle = st.color;
      setDash(ctx, st.dash, lw, hpr);
    }
    ctx.strokeRect(bx0, by0, bx1 - bx0, by1 - by0);
    ctx.setLineDash([]);
    const tx = st.text;
    if (tx && tx.text) drawTextInBox(ctx, tx, Math.max(x0, 0), Math.max(y0, 0), Math.min(x1, w), Math.min(y1, h), hpr, vpr);
  }

  private drawFib(ctx: CanvasRenderingContext2D, d: Drawing, a: Px, b: Px, hpr: number, vpr: number, w: number, h: number, lw: number): void {
    const f = d.style.fib!;
    this.computeLevels(d);
    const ys = this.levelYs;
    const ord = this.order;
    const n = sortedEnabled(f.levels, ord);
    let minY = Math.min(a.y, b.y);
    let maxY = Math.max(a.y, b.y);
    for (let k = 0; k < n; k++) {
      const y = ys[ord[k]];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const [xa, xb] = boxXRange(a, b, this.vp, d.style.extend);
    if (xb < 0 || xa > w || maxY < 0 || minY > h) return;
    const px0 = Math.round(xa * hpr);
    const px1 = Math.round(xb * hpr);
    // background zones between consecutive levels (sorted by value)
    if (f.background && n > 1) {
      ctx.globalAlpha = Math.max(0, Math.min(1, f.bgOpacity));
      for (let k = 1; k < n; k++) {
        const i0 = ord[k - 1];
        const i1 = ord[k];
        const y0 = ys[i0];
        const y1 = ys[i1];
        if (!(y0 === y0 && y1 === y1)) continue;
        ctx.fillStyle = f.oneColor ? f.color : f.levels[i1].color;
        const r0 = Math.round(y0 * vpr);
        const r1 = Math.round(y1 * vpr);
        ctx.fillRect(px0, Math.min(r0, r1), px1 - px0, Math.abs(r1 - r0));
      }
      ctx.globalAlpha = 1;
    }
    // level lines
    const flw = Math.max(1, Math.round(f.lineWidth * hpr));
    ctx.lineWidth = flw;
    setDash(ctx, f.lineDash, flw, hpr);
    const off = (flw % 2) / 2;
    for (let k = 0; k < n; k++) {
      const i = ord[k];
      if (!(ys[i] === ys[i])) continue;
      ctx.strokeStyle = f.oneColor ? f.color : f.levels[i].color;
      ctx.beginPath();
      const y = Math.round(ys[i] * vpr) + off;
      ctx.moveTo(px0, y);
      ctx.lineTo(px1, y);
      ctx.stroke();
    }
    // trend line
    if (f.trendOn) {
      ctx.strokeStyle = d.style.color;
      ctx.lineWidth = lw;
      setDash(ctx, d.style.dash, lw, hpr);
      ctx.beginPath();
      ctx.moveTo(a.x * hpr, a.y * vpr);
      ctx.lineTo(b.x * hpr, b.y * vpr);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    // labels
    if (!f.showLevels) return;
    const fs = Math.round(f.fontSize * vpr);
    ctx.font = fontOf(fs, false, false);
    const fmt = this.pane.series.priceFormatter();
    const gap = 4 * hpr;
    for (let k = 0; k < n; k++) {
      const i = ord[k];
      const y = ys[i];
      if (!(y >= -20 && y <= h + 20)) continue;
      const text = fibLabel(f.levels[i].value, f.levelsMode, f.prices ? fmt.format(this.levelPrices[i]) : null);
      const tw = ctx.measureText(text).width;
      let tx: number;
      if (f.labelH === 'left') {
        if (px0 - gap - tw > 0) {
          tx = px0 - gap;
          ctx.textAlign = 'right';
        } else {
          tx = px0 + gap;
          ctx.textAlign = 'left';
        }
      } else if (f.labelH === 'right') {
        if (px1 + gap + tw < w * hpr) {
          tx = px1 + gap;
          ctx.textAlign = 'left';
        } else {
          tx = px1 - gap;
          ctx.textAlign = 'right';
        }
      } else {
        tx = (px0 + px1) / 2;
        ctx.textAlign = 'center';
      }
      const yy = Math.round(y * vpr);
      let ty: number;
      if (f.labelV === 'top') {
        ty = yy - 2 * vpr;
        ctx.textBaseline = 'bottom';
      } else if (f.labelV === 'bottom') {
        ty = yy + 2 * vpr;
        ctx.textBaseline = 'top';
      } else {
        ty = yy;
        ctx.textBaseline = 'middle';
      }
      ctx.fillStyle = f.oneColor ? f.color : f.levels[i].color;
      ctx.fillText(text, tx, ty);
    }
  }

  private drawGann(ctx: CanvasRenderingContext2D, d: Drawing, a: Px, b: Px, hpr: number, vpr: number, w: number, h: number): void {
    const g = d.style.gann!;
    this.computeGann(d);
    const xs = this.gannXs;
    const ys = this.gannYs;
    const x0 = Math.min(a.x, b.x);
    const x1 = Math.max(a.x, b.x);
    const y0 = Math.min(a.y, b.y);
    const y1 = Math.max(a.y, b.y);
    let minX = x0;
    let maxX = x1;
    let minY = y0;
    let maxY = y1;
    for (let i = 0; i < GANN_SLOTS; i++) {
      if (xs[i] === xs[i]) {
        if (xs[i] < minX) minX = xs[i];
        if (xs[i] > maxX) maxX = xs[i];
      }
      if (ys[i] === ys[i]) {
        if (ys[i] < minY) minY = ys[i];
        if (ys[i] > maxY) maxY = ys[i];
      }
    }
    if (maxX < 0 || minX > w || maxY < 0 || minY > h) return;
    const px0 = Math.round(x0 * hpr);
    const px1 = Math.round(x1 * hpr);
    const py0 = Math.round(y0 * vpr);
    const py1 = Math.round(y1 * vpr);
    const ordP = this.gannOrdP;
    const ordT = this.gannOrdT;
    const nP = sortedEnabledGann(g.priceLevels, ordP);
    const nT = sortedEnabledGann(g.timeLevels, ordT);
    const colP = (i: number): string => (g.oneColor ? g.color : g.priceLevels[i].color);
    const colT = (i: number): string => (g.oneColor ? g.color : g.timeLevels[i].color);
    // background bands between consecutive levels (sorted by value), upper level's color
    if (g.priceBg && nP > 1) {
      ctx.globalAlpha = Math.max(0, Math.min(1, g.priceBgOpacity));
      for (let k = 1; k < nP; k++) {
        const ya = ys[ordP[k - 1]];
        const yb = ys[ordP[k]];
        if (!(ya === ya && yb === yb)) continue;
        const r0 = Math.round(ya * vpr);
        const r1 = Math.round(yb * vpr);
        ctx.fillStyle = colP(ordP[k]);
        ctx.fillRect(px0, Math.min(r0, r1), px1 - px0, Math.abs(r1 - r0));
      }
    }
    if (g.timeBg && nT > 1) {
      ctx.globalAlpha = Math.max(0, Math.min(1, g.timeBgOpacity));
      for (let k = 1; k < nT; k++) {
        const xa = xs[ordT[k - 1]];
        const xb = xs[ordT[k]];
        if (!(xa === xa && xb === xb)) continue;
        const r0 = Math.round(xa * hpr);
        const r1 = Math.round(xb * hpr);
        ctx.fillStyle = colT(ordT[k]);
        ctx.fillRect(Math.min(r0, r1), py0, Math.abs(r1 - r0), py1 - py0);
      }
    }
    ctx.globalAlpha = d === this.preview ? 0.85 : 1;
    // level lines
    const lw = Math.max(1, Math.round(g.lineWidth * hpr));
    ctx.lineWidth = lw;
    setDash(ctx, g.lineDash, lw, hpr);
    const off = (lw % 2) / 2;
    for (let k = 0; k < nP; k++) {
      const i = ordP[k];
      if (!(ys[i] === ys[i])) continue;
      const y = Math.round(ys[i] * vpr) + off;
      ctx.strokeStyle = colP(i);
      ctx.beginPath();
      ctx.moveTo(px0, y);
      ctx.lineTo(px1, y);
      ctx.stroke();
    }
    for (let k = 0; k < nT; k++) {
      const i = ordT[k];
      if (!(xs[i] === xs[i])) continue;
      const x = Math.round(xs[i] * hpr) + off;
      ctx.strokeStyle = colT(i);
      ctx.beginPath();
      ctx.moveTo(x, py0);
      ctx.lineTo(x, py1);
      ctx.stroke();
    }
    // angles: both diagonals + fan from the first corner through every level on the opposite edges
    if (g.angles) {
      const ax = a.x * hpr;
      const ay = a.y * vpr;
      for (let k = 0; k < nP; k++) {
        const i = ordP[k];
        if (!(ys[i] === ys[i])) continue;
        ctx.strokeStyle = colP(i);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(b.x * hpr, ys[i] * vpr);
        ctx.stroke();
      }
      for (let k = 0; k < nT; k++) {
        const i = ordT[k];
        if (!(xs[i] === xs[i])) continue;
        ctx.strokeStyle = colT(i);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(xs[i] * hpr, b.y * vpr);
        ctx.stroke();
      }
      ctx.strokeStyle = g.oneColor ? g.color : d.style.color;
      ctx.lineWidth = Math.max(1, Math.round(d.style.width * hpr));
      setDash(ctx, d.style.dash, ctx.lineWidth, hpr);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(b.x * hpr, b.y * vpr);
      ctx.moveTo(a.x * hpr, b.y * vpr);
      ctx.lineTo(b.x * hpr, a.y * vpr);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    // labels
    if (!(g.priceLeft || g.priceRight || g.timeTop || g.timeBottom)) return;
    const fs = Math.round(11 * vpr);
    ctx.font = fontOf(fs, false, false);
    const gap = 4 * hpr;
    const bw = w * hpr;
    if (g.priceLeft || g.priceRight) {
      ctx.textBaseline = 'middle';
      for (let k = 0; k < nP; k++) {
        const i = ordP[k];
        const y = ys[i];
        if (!(y >= -20 && y <= h + 20)) continue;
        const text = gannLabel(g.priceLevels[i].value);
        const tw = ctx.measureText(text).width;
        ctx.fillStyle = colP(i);
        for (let s = 0; s < 2; s++) {
          if (!(s === 0 ? g.priceLeft : g.priceRight)) continue;
          const pos = priceLabelPos(s === 0 ? 'left' : 'right', px0, px1, tw, gap, bw);
          ctx.textAlign = pos.align;
          ctx.fillText(text, pos.x, Math.round(y * vpr));
        }
      }
    }
    if (g.timeTop || g.timeBottom) {
      ctx.textAlign = 'center';
      for (let k = 0; k < nT; k++) {
        const i = ordT[k];
        const x = xs[i];
        if (!(x >= -40 && x <= w + 40)) continue;
        const text = gannLabel(g.timeLevels[i].value);
        ctx.fillStyle = colT(i);
        for (let s = 0; s < 2; s++) {
          if (!(s === 0 ? g.timeTop : g.timeBottom)) continue;
          const pos = timeLabelPos(s === 0 ? 'top' : 'bottom', py0, py1, 3 * vpr);
          ctx.textBaseline = pos.baseline;
          ctx.fillText(text, Math.round(x * hpr), pos.y);
        }
      }
    }
  }

  private drawPosition(ctx: CanvasRenderingContext2D, d: Drawing, hpr: number, vpr: number, w: number, h: number, lw: number, off: number): void {
    const st = d.style;
    const p = this.pts;
    const ex = p[0].x;
    const ey = p[0].y;
    const tx = p[1].x;
    const ty = p[1].y;
    const sy = p[2].y;
    const xa = Math.min(ex, tx);
    const xb = Math.max(ex, tx);
    const yTop = Math.min(ty, sy, ey);
    const yBot = Math.max(ty, sy, ey);
    if (xb < 0 || xa > w || yBot < 0 || yTop > h) return;
    const profit = st.profitColor ?? '#089981';
    const stop = st.stopColor ?? '#f23645';
    const px0 = Math.round(xa * hpr);
    const px1 = Math.round(xb * hpr);
    const pey = Math.round(ey * vpr);
    const pty = Math.round(ty * vpr);
    const psy = Math.round(sy * vpr);
    ctx.globalAlpha = 0.25;
    ctx.fillStyle = profit;
    ctx.fillRect(px0, Math.min(pey, pty), px1 - px0, Math.abs(pty - pey));
    ctx.fillStyle = stop;
    ctx.fillRect(px0, Math.min(pey, psy), px1 - px0, Math.abs(psy - pey));
    ctx.globalAlpha = 1;
    // target / stop edges
    ctx.setLineDash([]);
    ctx.lineWidth = Math.max(1, Math.round(hpr));
    ctx.strokeStyle = profit;
    ctx.beginPath();
    ctx.moveTo(px0, pty + 0.5);
    ctx.lineTo(px1, pty + 0.5);
    ctx.stroke();
    ctx.strokeStyle = stop;
    ctx.beginPath();
    ctx.moveTo(px0, psy + 0.5);
    ctx.lineTo(px1, psy + 0.5);
    ctx.stroke();
    // entry line
    ctx.lineWidth = lw;
    ctx.strokeStyle = st.color;
    setDash(ctx, st.dash, lw, hpr);
    ctx.beginPath();
    ctx.moveTo(px0, pey + off);
    ctx.lineTo(px1, pey + off);
    ctx.stroke();
    ctx.setLineDash([]);
    if (st.showStats === false || !d.position) return;

    const side = d.type === 'long' ? 'long' : 'short';
    const entry = d.points[0].price;
    const target = d.points[1].price;
    const stopP = d.points[2].price;
    const stats = positionStats(side, entry, target, stopP, d.position);
    const series = this.pane.series;
    const fmt = series.priceFormatter();
    const pf = series.options().priceFormat as { minMove?: number };
    const minMove = pf.minMove && pf.minMove > 0 ? pf.minMove : 0.01;
    const sign = (v: number): string => (v < 0 ? '-' : '');
    const amount = (v: number): string => (Math.abs(v) >= 1000 ? v.toFixed(0) : v.toFixed(2));
    const tText = `Target: ${fmt.format(target)} (${(Math.abs(target - entry) / minMove).toFixed(1)}) ${sign(stats.profitPct)}${Math.abs(stats.profitPct).toFixed(2)}%, Amount: ${amount(stats.profitAmount)}`;
    const sText = `Stop: ${fmt.format(stopP)} (${(Math.abs(entry - stopP) / minMove).toFixed(1)}) ${Math.abs(stats.riskPct).toFixed(2)}%, Amount: ${amount(Math.abs(stats.lossAmount))}`;
    const cText = `Risk/Reward Ratio: ${Number.isFinite(stats.rr) ? stats.rr.toFixed(2) : '-'}`;
    const qText = `Qty: ${stats.qty}`;
    const fs = Math.round(12 * vpr);
    ctx.font = fontOf(fs, false, false);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const cx = ((xa + xb) / 2) * hpr;
    const textColor = st.textColor ?? '#ffffff';
    const targetUp = ty < ey;
    this.labelBox(ctx, [tText], cx, targetUp ? pty - 3 * vpr : pty + 3 * vpr, targetUp, profit, textColor, hpr, vpr, w);
    const stopUp = sy < ey;
    this.labelBox(ctx, [sText], cx, stopUp ? psy - 3 * vpr : psy + 3 * vpr, stopUp, stop, textColor, hpr, vpr, w);
    // center box sits on the stop side of the entry line
    this.labelBox(ctx, [cText, qText], cx, stopUp ? pey - 3 * vpr : pey + 3 * vpr, stopUp, '#434651', '#ffffff', hpr, vpr, w);
  }

  /** Filled label box centered at cx; `above` = box ends at refY (grows upwards), else starts at refY. */
  private labelBox(ctx: CanvasRenderingContext2D, lines: string[], cx: number, refY: number, above: boolean, fill: string, color: string, hpr: number, vpr: number, w: number): void {
    const fs = Math.round(12 * vpr);
    const padX = 6 * hpr;
    const padY = 4 * vpr;
    const lh = fs * 1.3;
    let tw = 0;
    for (let i = 0; i < lines.length; i++) tw = Math.max(tw, ctx.measureText(lines[i]).width);
    const bw = tw + padX * 2;
    const bh = lines.length * lh + padY * 2 - (lh - fs);
    let bx = cx - bw / 2;
    bx = Math.max(2 * hpr, Math.min(w * hpr - bw - 2 * hpr, bx));
    const by = above ? refY - bh : refY;
    ctx.fillStyle = fill;
    ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = color;
    for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], bx + padX, by + padY + fs / 2 + i * lh);
  }

  // ---- AVWAP rendering ----------------------------------------------------------

  private linear: boolean | null = null;

  private drawAvwap(ctx: CanvasRenderingContext2D, d: Drawing, hpr: number, vpr: number, w: number, h: number): void {
    void w;
    void h;
    const data = this.avwapData(d);
    if (!data) return;
    const range = this.pane.chart.timeScale().getVisibleLogicalRange();
    if (!range || !this.coords.axis()) return;
    const { res, ws, winCount } = data;
    const iMin = Math.max(Math.floor(range.from) - 1, res.start - ws, 0);
    const iMax = Math.min(Math.ceil(range.to) + 1, winCount - 1, res.start + res.vwap.length - 1 - ws);
    if (iMin > iMax) return;
    if (this.linear === null) {
      const mode = this.pane.series.priceScale().options().mode as number;
      this.linear = mode === 0;
    }
    const v = d.style.vwap!;
    const k0 = iMin + ws - res.start;
    const pa = res.vwap[k0];
    const delta = Math.abs(pa) * 0.05 + 1e-9;
    const ya = this.coords.priceToY(pa);
    const yb = this.coords.priceToY(pa + delta);
    const lin = this.linear && ya !== null && yb !== null;
    const ky = lin ? (yb! - ya!) / delta : 0;
    const stride = Math.max(1, Math.floor(1.5 / Math.abs(this.coords.step)));
    const lw = Math.max(1, Math.round(d.style.width * hpr));
    setDash(ctx, d.style.dash, lw, hpr);
    if (v.bands && res.sd) {
      const blw = Math.max(1, Math.round(hpr));
      ctx.lineWidth = blw;
      ctx.strokeStyle = withAlpha(d.style.color, 0.65);
      ctx.setLineDash([]);
      for (let b = 0; b < 3; b++) {
        const m = v.mults[b];
        if (!(m > 0)) continue;
        this.strokeAvwap(ctx, res, ws, iMin, iMax, stride, m, lin, pa, ya ?? 0, ky, hpr, vpr);
        this.strokeAvwap(ctx, res, ws, iMin, iMax, stride, -m, lin, pa, ya ?? 0, ky, hpr, vpr);
      }
    }
    ctx.lineWidth = lw;
    ctx.strokeStyle = d.style.color;
    setDash(ctx, d.style.dash, lw, hpr);
    this.strokeAvwap(ctx, res, ws, iMin, iMax, stride, 0, lin, pa, ya ?? 0, ky, hpr, vpr);
    ctx.setLineDash([]);
  }

  /** Stroke vwap + mult*sd for window indices iMin..iMax (mult 0 = the VWAP line itself). */
  private strokeAvwap(
    ctx: CanvasRenderingContext2D,
    res: AvwapResult,
    ws: number,
    iMin: number,
    iMax: number,
    stride: number,
    mult: number,
    lin: boolean,
    p0: number,
    y0: number,
    ky: number,
    hpr: number,
    vpr: number,
  ): void {
    const { ax, step } = this.coords;
    const vwap = res.vwap;
    const sd = res.sd;
    const base = ws - res.start;
    ctx.beginPath();
    let first = true;
    let i = iMin;
    for (;;) {
      const k = i + base;
      let p = vwap[k];
      if (mult !== 0 && sd) p += mult * sd[k];
      const y = lin ? y0 + (p - p0) * ky : this.coords.priceToY(p);
      if (y !== null) {
        const x = (ax + i * step) * hpr;
        if (first) {
          ctx.moveTo(x, y * vpr);
          first = false;
        } else ctx.lineTo(x, y * vpr);
      }
      if (i >= iMax) break;
      i = Math.min(iMax, i + stride);
    }
    ctx.stroke();
  }

  /** Fill brushXY with the stroke in CSS px (points the chart can't convert are skipped); returns the point count. */
  private brushPx(d: Drawing): number {
    const xy = this.brushXY;
    xy.length = 0;
    for (const p of d.points) {
      const x = this.coords.timeToX(p.time);
      const y = this.coords.priceToY(p.price);
      if (x !== null && y !== null) xy.push(x, y);
    }
    return xy.length >> 1;
  }

  private drawBrush(ctx: CanvasRenderingContext2D, d: Drawing, hpr: number, vpr: number, isPreview: boolean, halo = false): void {
    const n = this.brushPx(d);
    if (n === 0) return;
    const xy = this.brushXY;
    const wpx = Math.max(1, d.style.width * hpr);
    ctx.setLineDash([]);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = halo ? wpx + 4 * hpr : wpx;
    ctx.strokeStyle = halo ? '#2962ff' : d.style.color;
    ctx.globalAlpha = halo ? 0.35 : Math.min(1, Math.max(0.05, d.style.opacity ?? 1)) * (isPreview ? 0.85 : 1);
    ctx.beginPath();
    ctx.moveTo(xy[0] * hpr, xy[1] * vpr);
    if (n === 1) ctx.lineTo(xy[0] * hpr + 0.01, xy[1] * vpr);
    else if (n === 2) ctx.lineTo(xy[2] * hpr, xy[3] * vpr);
    else {
      // smooth: quadratic curves through the segment midpoints, the points are the control points
      for (let i = 1; i < n - 1; i++) {
        const mx = (xy[2 * i] + xy[2 * i + 2]) / 2;
        const my = (xy[2 * i + 1] + xy[2 * i + 3]) / 2;
        ctx.quadraticCurveTo(xy[2 * i] * hpr, xy[2 * i + 1] * vpr, mx * hpr, my * vpr);
      }
      ctx.lineTo(xy[2 * n - 2] * hpr, xy[2 * n - 1] * vpr);
    }
    ctx.stroke();
    ctx.lineCap = 'butt';
    ctx.globalAlpha = 1;
  }

  private drawHandles(ctx: CanvasRenderingContext2D, d: Drawing, hpr: number, vpr: number): void {
    if (d.type === 'brush') {
      this.drawBrush(ctx, d, hpr, vpr, false, true);
      return;
    }
    const n = this.handlePx(d, this.hp);
    if (n <= 0) return;
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    ctx.lineWidth = Math.max(1, Math.round(2 * hpr));
    ctx.strokeStyle = d.locked ? '#787b86' : '#2962ff';
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < n; i++) {
      ctx.beginPath();
      ctx.arc(this.hp[i].x * hpr, this.hp[i].y * vpr, HANDLE_R * hpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
}

function strokeSeg(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, hpr: number, vpr: number, off: number): void {
  if (x1 === x2) {
    const x = Math.round(x1 * hpr) + off;
    ctx.moveTo(x, y1 * vpr);
    ctx.lineTo(x, y2 * vpr);
  } else if (y1 === y2) {
    const y = Math.round(y1 * vpr) + off;
    ctx.moveTo(x1 * hpr, y);
    ctx.lineTo(x2 * hpr, y);
  } else {
    ctx.moveTo(x1 * hpr, y1 * vpr);
    ctx.lineTo(x2 * hpr, y2 * vpr);
  }
}

