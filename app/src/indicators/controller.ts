import { AreaSeries, HistogramSeries, LineSeries, LineStyle } from 'lightweight-charts';
import type { IPriceLine, ISeriesApi, MouseEventParams, SeriesType } from 'lightweight-charts';
import type { Bars, ChartPaneHandle, DataBackend } from '../types';
import { withAlpha } from '../ui/dialog';
import { ComputeSlot, makeComputeContext, requestCompute } from './compute';
import type { Computed, ComputeState } from './compute';
import { FillPrimitive } from './fillPrimitive';
import { GraphicsPrimitive } from './graphicsPrimitive';
import { createInstance, inputsKey, legendTitle, normalizeInputs, normalizeInstance } from './instance';
import type { InstanceTemplate } from './instance';
import { getIndicator, onIndicatorRefresh, onRegistryChanged } from './registry';
import { formatValue, valueAtTime, windowPoints } from './slice';
import type { IndicatorDef, IndicatorInstance, LineStyleName, PlotDef } from './types';
import { loadInstances, saveInstances } from './storage';

const LS: Record<LineStyleName, LineStyle> = { solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted };

const ICONS = {
  eye: '<svg viewBox="0 0 18 18" width="16" height="16"><path d="M1.5 9S4.5 3.8 9 3.8 16.5 9 16.5 9 13.5 14.2 9 14.2 1.5 9 1.5 9z" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="9" cy="9" r="2.4" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  eyeOff: '<svg viewBox="0 0 18 18" width="16" height="16"><path d="M1.5 9S4.5 3.8 9 3.8 16.5 9 16.5 9 13.5 14.2 9 14.2 1.5 9 1.5 9z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M3 15L15 3" stroke="currentColor" stroke-width="1.3"/></svg>',
  gear: '<svg viewBox="0 0 18 18" width="16" height="16"><circle cx="9" cy="9" r="2.4" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M9 1.8l1.2 2 2.3-.5.6 2.3 2.2 1-1 2.2 1 2.2-2.2 1-.6 2.3-2.3-.5L9 16.2l-1.2-2-2.3.5-.6-2.3-2.2-1 1-2.2-1-2.2 2.2-1 .6-2.3 2.3.5z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
  x: '<svg viewBox="0 0 18 18" width="16" height="16"><path d="M4.5 4.5l9 9M13.5 4.5l-9 9" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round"/></svg>',
};

/** Last data sync cost (ms), for benchmarks. */
export const syncStats = { lastMs: 0, maxMs: 0, shifts: 0, recomputes: 0 };

/** Graphics-only indicators (no plots) live on the price pane. */
const isOverlay = (def: IndicatorDef): boolean => def.overlay || def.plots.length === 0;

interface Runtime {
  inst: IndicatorInstance;
  def: IndicatorDef;
  series: Map<string, ISeriesApi<SeriesType>>;
  fills: Map<string, { prim: FillPrimitive; on: ISeriesApi<SeriesType> }>;
  levelLines: { series: ISeriesApi<SeriesType>; line: IPriceLine }[];
  result: Computed | null;
  resultBars: Bars | null;
  resultKey: string;
  slot: ComputeSlot;
  pending: boolean;
  error: string | null;
  errBars: Bars | null;
  errKey: string;
  gfx: GraphicsPrimitive | null;
  gfxApplied: Computed | null;
  statusEl: HTMLElement | null;
  row: HTMLElement | null;
  valueEls: Map<string, HTMLElement>;
  nameEl: HTMLElement | null;
  eyeBtn: HTMLElement | null;
  lastPrecision: number;
  lastTf: string;
}

export interface ControllerHost {
  backend: DataBackend;
  isHidden(): boolean;
  template(defId: string): Partial<InstanceTemplate> | null;
  openSettings(ctrl: PaneController, uid: string): void;
}

/** Everything the indicator system does for one chart pane. */
export class PaneController {
  private rts: Runtime[] = [];
  /** Persisted entries whose definition is not (yet) registered. */
  private orphans: Partial<IndicatorInstance>[] = [];
  private unsubs: (() => void)[] = [];
  private overlayBox: HTMLElement | null = null;
  private legendEl: HTMLElement | null;
  private crossTime: number | null = null;
  private raf = 0;
  private layoutRaf = 0;
  private ro: ResizeObserver | null = null;
  private destroyed = false;
  private rows = new Set<HTMLElement>();

  constructor(readonly pane: ChartPaneHandle, private host: ControllerHost) {
    this.legendEl = (pane as unknown as { legendEl?: HTMLElement }).legendEl ?? pane.container.querySelector<HTMLElement>('.pane-legend');
    const saved = loadInstances(pane.id);
    for (const raw of saved) {
      const def = raw.defId ? getIndicator(raw.defId) : undefined;
      if (def) this.rts.push(this.makeRuntime(normalizeInstance(raw, def), def));
      else this.orphans.push(raw);
    }
    this.unsubs.push(pane.onDataChanged(() => this.sync()));
    pane.chart.subscribeCrosshairMove(this.onCrosshair);
    this.unsubs.push(() => pane.chart.unsubscribeCrosshairMove(this.onCrosshair));
    this.unsubs.push(onRegistryChanged(() => this.adoptOrphans()));
    this.unsubs.push(onIndicatorRefresh((id) => {
      for (const rt of this.rts) if (rt.def.id === id) this.refresh(rt);
    }));
    const onPtr = () => this.scheduleLayout();
    pane.container.addEventListener('pointermove', onPtr, true);
    pane.container.addEventListener('pointerup', onPtr, true);
    this.unsubs.push(() => {
      pane.container.removeEventListener('pointermove', onPtr, true);
      pane.container.removeEventListener('pointerup', onPtr, true);
    });
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this.scheduleLayout());
      this.ro.observe(pane.container);
      if (this.legendEl) this.ro.observe(this.legendEl);
    }
    for (const rt of this.rts) this.build(rt);
    this.sync();
  }

  // ------------------------------------------------------------------ public API

  instances(): IndicatorInstance[] {
    return this.rts.map((r) => r.inst);
  }
  find(uid: string): { inst: IndicatorInstance; def: IndicatorDef } | null {
    const r = this.rts.find((x) => x.inst.uid === uid);
    return r ? { inst: r.inst, def: r.def } : null;
  }

  add(defId: string): IndicatorInstance | null {
    const def = getIndicator(defId);
    if (!def) return null;
    const inst = createInstance(def, this.host.template(defId));
    const rt = this.makeRuntime(inst, def);
    this.rts.push(rt);
    this.build(rt);
    this.sync();
    this.persist();
    return inst;
  }

  remove(uid: string): void {
    const i = this.rts.findIndex((r) => r.inst.uid === uid);
    if (i < 0) return;
    const rt = this.rts[i];
    this.teardown(rt);
    rt.row?.remove();
    this.rts.splice(i, 1);
    this.persist();
    this.scheduleLayout();
  }

  /** Replace an instance's settings (live preview / revert). `recompute` when inputs changed. */
  update(uid: string, next: IndicatorInstance, opts: { persist?: boolean } = {}): void {
    const rt = this.rts.find((r) => r.inst.uid === uid);
    if (!rt) return;
    rt.inst = { ...next, inputs: normalizeInputs(rt.def, next.inputs) };
    this.refresh(rt);
    if (opts.persist !== false) this.persist();
  }

  toggleHidden(uid: string): void {
    const rt = this.rts.find((r) => r.inst.uid === uid);
    if (!rt) return;
    rt.inst.hidden = !rt.inst.hidden;
    this.refresh(rt);
    this.persist();
  }

  refreshVisibility(): void {
    for (const rt of this.rts) this.applyVisibility(rt);
    this.scheduleLayout();
  }

  /** Remove everything this controller created (persisted state is kept). */
  destroy(): void {
    this.destroyed = true;
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.ro?.disconnect();
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this.layoutRaf) cancelAnimationFrame(this.layoutRaf);
    for (const rt of this.rts) {
      rt.slot.cancel();
      this.teardown(rt);
      rt.row?.remove();
    }
    this.overlayBox?.remove();
    this.rts = [];
  }

  // ------------------------------------------------------------------ runtime

  private makeRuntime(inst: IndicatorInstance, def: IndicatorDef): Runtime {
    return {
      inst, def, series: new Map(), fills: new Map(), levelLines: [], result: null, resultBars: null, resultKey: '', slot: new ComputeSlot(), pending: false,
      error: null, errBars: null, errKey: '', gfx: null, gfxApplied: null, statusEl: null, row: null, valueEls: new Map(), nameEl: null, eyeBtn: null, lastPrecision: -1, lastTf: '',
    };
  }

  private adoptOrphans(): void {
    if (this.destroyed || this.orphans.length === 0) return;
    const keep: Partial<IndicatorInstance>[] = [];
    let changed = false;
    for (const raw of this.orphans) {
      const def = raw.defId ? getIndicator(raw.defId) : undefined;
      if (def) {
        const rt = this.makeRuntime(normalizeInstance(raw, def), def);
        this.rts.push(rt);
        this.build(rt);
        changed = true;
      } else keep.push(raw);
    }
    this.orphans = keep;
    // a re-registered definition (changed plots / inputs) must rebuild existing instances too
    for (const rt of [...this.rts]) {
      const def = getIndicator(rt.def.id);
      if (def && def !== rt.def) {
        this.teardown(rt);
        rt.def = def;
        rt.inst = normalizeInstance(rt.inst, def);
        rt.slot.cancel();
        rt.result = null;
        rt.resultBars = null;
        rt.error = null;
        rt.pending = false;
        rt.row?.remove();
        rt.row = null;
        this.build(rt);
        changed = true;
      }
    }
    if (changed) this.sync();
  }

  private pricePrecision(): number {
    const pf = this.pane.series.options().priceFormat as { precision?: number };
    return pf.precision ?? 2;
  }

  private priceFormatFor(def: IndicatorDef): Parameters<ISeriesApi<'Line'>['applyOptions']>[0]['priceFormat'] {
    const fmt = def.format ?? (def.overlay ? 'price' : 'percent');
    if (fmt === 'volume') return { type: 'volume' };
    const p = fmt === 'percent' ? 2 : this.pricePrecision();
    return { type: 'price', precision: p, minMove: 10 ** -p };
  }

  private seriesOptions(rt: Runtime, p: PlotDef): Record<string, unknown> {
    const st = rt.inst.plots[p.id];
    const common = { priceScaleId: 'right', priceFormat: this.priceFormatFor(rt.def), priceLineVisible: false, lastValueVisible: p.type !== 'histogram', title: '' };
    if (p.type === 'histogram') return { ...common, color: st.color, base: 0 };
    if (p.type === 'area') return { ...common, lineColor: st.color, topColor: withAlpha(st.color, 0.35), bottomColor: withAlpha(st.color, 0), lineWidth: st.lineWidth, lineStyle: LS[st.lineStyle], crosshairMarkerVisible: false };
    return { ...common, color: st.color, lineWidth: st.lineWidth, lineStyle: LS[st.lineStyle], crosshairMarkerVisible: false };
  }

  /** Create the LWC series (and pane) of an instance. */
  private build(rt: Runtime): void {
    const chart = this.pane.chart;
    let paneIdx = isOverlay(rt.def) ? 0 : chart.panes().length;
    let created = false;
    for (const p of rt.def.plots) {
      const kind = p.type === 'histogram' ? HistogramSeries : p.type === 'area' ? AreaSeries : LineSeries;
      const s = chart.addSeries(kind as never, this.seriesOptions(rt, p) as never, paneIdx) as ISeriesApi<SeriesType>;
      if (!isOverlay(rt.def) && !created) {
        created = true;
        const pn = s.getPane();
        paneIdx = pn.paneIndex();
        const total = this.pane.container.clientHeight || 400;
        pn.setHeight(Math.max(80, Math.round(total * 0.25)));
      }
      rt.series.set(p.id, s);
    }
    for (const f of rt.def.fills ?? []) {
      const on = rt.series.get(f.from);
      if (!on) continue;
      const prim = new FillPrimitive(rt.inst.fills[f.id].color);
      on.attachPrimitive(prim);
      rt.fills.set(f.id, { prim, on });
    }
    this.ensureRow(rt);
  }

  private teardown(rt: Runtime): void {
    const chart = this.pane.chart;
    for (const { prim, on } of rt.fills.values()) {
      try { on.detachPrimitive(prim); } catch { /* chart gone */ }
    }
    rt.fills.clear();
    if (rt.gfx) {
      try { this.pane.series.detachPrimitive(rt.gfx); } catch { /* chart gone */ }
      rt.gfx = null;
      rt.gfxApplied = null;
    }
    rt.levelLines = [];
    for (const s of rt.series.values()) {
      try { chart.removeSeries(s); } catch { /* already removed with the chart */ }
    }
    rt.series.clear();
  }

  // ------------------------------------------------------------------ data

  private applyState(rt: Runtime, st: ComputeState, bars: Bars, key: string): void {
    rt.pending = st.state === 'pending';
    if (st.state === 'ready') {
      rt.result = st.value;
      rt.resultBars = bars;
      rt.resultKey = key;
      rt.error = null;
    } else {
      rt.result = null;
      rt.resultBars = null;
      rt.resultKey = '';
      if (st.state === 'error') {
        rt.error = st.error;
        rt.errBars = bars;
        rt.errKey = key;
        console.error(`indicator ${rt.def.id}:`, st.error);
      } else rt.error = null;
    }
  }

  /** Make rt.result match the pane's current bars + the instance's inputs (sync, or pending with a late callback). */
  private ensureResult(rt: Runtime): void {
    const bars = this.pane.allBars();
    if (!bars) {
      rt.slot.cancel();
      rt.result = null;
      rt.resultBars = null;
      rt.resultKey = '';
      rt.pending = false;
      rt.error = null;
      return;
    }
    const key = inputsKey(rt.def, rt.inst.inputs);
    if (rt.result && rt.resultBars === bars && rt.resultKey === key) return;
    if (rt.error && rt.errBars === bars && rt.errKey === key) return;
    const st = requestCompute(
      rt.slot,
      rt.def,
      bars,
      rt.inst.inputs,
      key,
      makeComputeContext(this.pane, this.host.backend),
      () => this.destroyed || this.pane.allBars() !== bars,
      (late) => {
        this.applyState(rt, late, bars, key);
        this.refresh(rt, false);
      },
    );
    this.applyState(rt, st, bars, key);
  }

  /** Data changed or the window shifted: recompute if the bars object changed, re-slice otherwise. */
  private sync(): void {
    if (this.destroyed) return;
    const t0 = performance.now();
    const all = this.pane.allBars();
    const prec = this.pricePrecision();
    const tf = this.pane.timeframe();
    for (const rt of this.rts) {
      // window shift only: same bars object, inputs and display state -> just re-slice
      if (rt.result && all && rt.resultBars === all && rt.resultKey === inputsKey(rt.def, rt.inst.inputs) && rt.lastPrecision === prec && rt.lastTf === tf) this.reslice(rt);
      else {
        syncStats.recomputes++;
        this.refresh(rt);
      }
    }
    this.updateValues();
    this.scheduleLayout();
    syncStats.lastMs = performance.now() - t0;
    syncStats.maxMs = Math.max(syncStats.maxMs, syncStats.lastMs);
    syncStats.shifts++;
  }

  private reslice(rt: Runtime): void {
    const bars = this.pane.bars();
    const res = rt.result?.plots;
    if (!bars || !res) return;
    const ws = this.pane.windowStart();
    for (const p of rt.def.plots) {
      const vals = res[p.id];
      if (!vals) continue;
      const st = rt.inst.plots[p.id];
      rt.series.get(p.id)!.setData(
        windowPoints(bars.time, vals, ws, bars.count, p.type === 'histogram' ? { histogram: { pos: st.color, neg: st.negColor ?? st.color } } : {}) as never,
      );
    }
    for (const f of rt.def.fills ?? []) {
      const u = res[f.from];
      const l = res[f.to];
      if (!u || !l) continue;
      rt.fills.get(f.id)?.prim.setData(u.subarray(ws, ws + bars.count), l.subarray(ws, ws + bars.count), bars.count);
    }
  }

  private refresh(rt: Runtime, ensure = true): void {
    if (this.destroyed) return;
    if (ensure) this.ensureResult(rt);
    const bars = this.pane.bars();
    const ws = this.pane.windowStart();
    const prec = this.pricePrecision();
    const res = rt.result && bars && rt.resultBars === this.pane.allBars() ? rt.result.plots : null;
    const fmtChanged = prec !== rt.lastPrecision;
    rt.lastPrecision = prec;
    rt.lastTf = this.pane.timeframe();
    for (const p of rt.def.plots) {
      const s = rt.series.get(p.id)!;
      const opts = this.seriesOptions(rt, p);
      if (!fmtChanged) delete opts.priceFormat;
      s.applyOptions({ ...opts, visible: this.plotVisible(rt, p.id) } as never);
      const vals = res?.[p.id];
      if (!bars || !vals) s.setData([]);
      else {
        const st = rt.inst.plots[p.id];
        s.setData(
          windowPoints(bars.time, vals, ws, bars.count, p.type === 'histogram' ? { histogram: { pos: st.color, neg: st.negColor ?? st.color } } : {}) as never,
        );
      }
    }
    for (const f of rt.def.fills ?? []) {
      const e = rt.fills.get(f.id);
      if (!e) continue;
      const u = res?.[f.from];
      const l = res?.[f.to];
      e.prim.setColor(rt.inst.fills[f.id].color);
      e.prim.setData(bars && u && l ? u.subarray(ws, ws + bars.count) : null, bars && u && l ? l.subarray(ws, ws + bars.count) : null, bars?.count ?? 0);
    }
    this.applyGraphics(rt);
    this.applyLevels(rt);
    this.applyVisibility(rt);
    this.updateRow(rt);
  }

  /** Groups the user switched off (instance override, else the definition's default). */
  private hiddenGroups(rt: Runtime): Set<string> {
    const out = new Set<string>();
    for (const g of rt.def.graphicsGroups ?? []) {
      if (!(rt.inst.groups?.[g.id] ?? g.visible !== false)) out.add(g.id);
    }
    return out;
  }

  private applyGraphics(rt: Runtime): void {
    const gx = rt.result && rt.resultBars === this.pane.allBars() ? rt.result : null;
    if (!rt.gfx) {
      if (!gx?.graphics) return;
      rt.gfx = new GraphicsPrimitive(this.pane);
      this.pane.series.attachPrimitive(rt.gfx);
    }
    if (rt.gfxApplied !== gx) {
      rt.gfxApplied = gx;
      rt.gfx.setGraphics(gx?.graphics ?? null);
    }
    rt.gfx.setHiddenGroups(this.hiddenGroups(rt));
    rt.gfx.setVisible(this.instVisible(rt));
  }

  private instVisible(rt: Runtime): boolean {
    return !this.host.isHidden() && !rt.inst.hidden && !rt.inst.tfHidden.includes(this.pane.timeframe());
  }
  private plotVisible(rt: Runtime, id: string): boolean {
    return this.instVisible(rt) && rt.inst.plots[id].visible;
  }

  private applyVisibility(rt: Runtime): void {
    if (this.destroyed) return;
    const vis = this.instVisible(rt);
    rt.gfx?.setVisible(vis);
    for (const p of rt.def.plots) rt.series.get(p.id)?.applyOptions({ visible: this.plotVisible(rt, p.id) } as never);
    for (const f of rt.def.fills ?? []) {
      const e = rt.fills.get(f.id);
      if (e) e.prim.setColor(vis && rt.inst.fills[f.id].visible ? rt.inst.fills[f.id].color : 'rgba(0,0,0,0)');
    }
    if (!isOverlay(rt.def)) {
      const first = rt.series.values().next().value;
      try { first?.getPane().setVisible(vis); } catch { /* ignore */ }
    }
    if (rt.row) rt.row.style.display = this.host.isHidden() || rt.inst.tfHidden.includes(this.pane.timeframe()) ? 'none' : '';
    rt.row?.classList.toggle('off', rt.inst.hidden);
    if (rt.eyeBtn) rt.eyeBtn.innerHTML = rt.inst.hidden ? ICONS.eyeOff : ICONS.eye;
    this.applyLevels(rt, vis);
  }

  private applyLevels(rt: Runtime, vis = this.instVisible(rt)): void {
    for (const l of rt.levelLines) {
      try { l.series.removePriceLine(l.line); } catch { /* ignore */ }
    }
    rt.levelLines = [];
    if (!vis) return;
    const host = rt.def.plots.find((p) => rt.inst.plots[p.id].visible && p.type !== 'histogram') ?? rt.def.plots.find((p) => rt.inst.plots[p.id].visible);
    const s = host ? rt.series.get(host.id) : undefined;
    if (!s) return;
    for (const l of rt.inst.levels) {
      if (!l.visible) continue;
      rt.levelLines.push({ series: s, line: s.createPriceLine({ price: l.value, color: l.color, lineWidth: 1, lineStyle: LS[l.lineStyle], axisLabelVisible: false, title: '' }) });
    }
  }

  // ------------------------------------------------------------------ legend

  private ensureOverlayBox(): HTMLElement {
    if (!this.overlayBox) {
      const b = document.createElement('div');
      b.className = 'ind-box';
      if (this.legendEl) {
        b.classList.add('in-legend');
        this.legendEl.appendChild(b);
      } else this.pane.container.appendChild(b);
      this.overlayBox = b;
    }
    return this.overlayBox;
  }

  private ensureRow(rt: Runtime): void {
    if (rt.row) return;
    const row = document.createElement('div');
    row.className = 'ind-row';
    row.dataset.uid = rt.inst.uid;
    const name = document.createElement('span');
    name.className = 'ind-name';
    const status = document.createElement('span');
    status.className = 'ind-status';
    const vals = document.createElement('span');
    vals.className = 'ind-vals';
    const btns = document.createElement('span');
    btns.className = 'ind-btns';
    const mk = (cls: string, title: string, icon: string, fn: () => void) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ind-btn ' + cls;
      b.title = title;
      b.innerHTML = icon;
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
      btns.appendChild(b);
      return b;
    };
    for (const a of rt.def.legendActions ?? []) {
      const b = mk('nav ' + a.id, a.title, a.text, () => a.run({ pane: this.pane, inputs: rt.inst.inputs }));
      b.style.fontSize = '12px';
    }
    rt.eyeBtn = mk('eye', 'Hide', ICONS.eye, () => this.toggleHidden(rt.inst.uid));
    mk('gear', 'Settings', ICONS.gear, () => this.host.openSettings(this, rt.inst.uid));
    mk('rm', 'Remove', ICONS.x, () => this.remove(rt.inst.uid));
    row.append(name, status, vals, btns);
    rt.statusEl = status;
    for (const ev of ['pointerdown', 'mousedown', 'dblclick', 'wheel'] as const) row.addEventListener(ev, (e) => e.stopPropagation());
    row.addEventListener('dblclick', () => this.host.openSettings(this, rt.inst.uid));
    rt.row = row;
    rt.nameEl = name;
    rt.valueEls = new Map();
    for (const p of rt.def.plots) {
      const v = document.createElement('span');
      v.className = 'ind-val';
      vals.appendChild(v);
      rt.valueEls.set(p.id, v);
    }
    if (isOverlay(rt.def)) this.ensureOverlayBox().appendChild(row);
    else {
      row.classList.add('sep');
      this.pane.container.appendChild(row);
      this.rows.add(row);
    }
    this.updateRow(rt);
  }

  private updateRow(rt: Runtime): void {
    if (!rt.nameEl) return;
    const info = rt.result?.info && !rt.error ? rt.result.info : '';
    rt.nameEl.textContent = legendTitle(rt.def, rt.inst) + (info ? `  ${info}` : '');
    rt.nameEl.title = rt.error ? `${rt.def.name}: ${rt.error}` : rt.def.name;
    rt.row?.classList.toggle('err', !!rt.error);
    if (rt.statusEl) {
      rt.statusEl.textContent = rt.error ? '⚠ error' : rt.pending ? '…' : '';
      rt.statusEl.title = rt.error ?? (rt.pending ? 'Computing…' : '');
      rt.statusEl.className = 'ind-status' + (rt.error ? ' err' : rt.pending ? ' pending' : '');
    }
    for (const p of rt.def.plots) {
      const el = rt.valueEls.get(p.id);
      if (el) el.style.display = rt.inst.plots[p.id].visible && !rt.error && !rt.pending ? '' : 'none';
    }
    this.updateRowValues(rt);
  }

  private updateRowValues(rt: Runtime): void {
    const bars = this.pane.allBars();
    const fmt = rt.def.format ?? (isOverlay(rt.def) ? 'price' : 'percent');
    const prec = this.pricePrecision();
    for (const p of rt.def.plots) {
      const el = rt.valueEls.get(p.id);
      if (!el || el.style.display === 'none') continue;
      const vals = rt.result?.plots[p.id];
      const v = bars && vals && rt.resultBars === bars ? valueAtTime(bars.time, bars.count, vals, this.crossTime) : NaN;
      const text = formatValue(v, fmt, prec);
      if (el.textContent !== text) el.textContent = text;
      const st = rt.inst.plots[p.id];
      el.style.color = p.type === 'histogram' && v < 0 ? (st.negColor ?? st.color) : st.color;
    }
  }

  private updateValues(): void {
    for (const rt of this.rts) this.updateRowValues(rt);
  }

  private onCrosshair = (p: MouseEventParams): void => {
    this.crossTime = p.time === undefined ? null : (p.time as number);
    if (!this.raf) {
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.updateValues();
        this.layout();
      });
    }
  };

  private scheduleLayout(): void {
    if (this.layoutRaf || this.destroyed) return;
    this.layoutRaf = requestAnimationFrame(() => {
      this.layoutRaf = 0;
      this.layout();
    });
  }

  /** Position the legend rows: overlays under the main legend, separate-pane rows at the top-left of their pane. */
  private layout(): void {
    if (this.destroyed) return;
    const cr = this.pane.container.getBoundingClientRect();
    for (const rt of this.rts) {
      if (isOverlay(rt.def) || !rt.row) continue;
      const first = rt.series.values().next().value;
      let el: HTMLElement | null = null;
      try { el = first?.getPane().getHTMLElement() ?? null; } catch { /* ignore */ }
      if (!el) continue;
      const r = el.getBoundingClientRect();
      rt.row.style.top = `${Math.round(r.top - cr.top + 4)}px`;
    }
  }

  private persist(): void {
    saveInstances(this.pane.id, [...this.rts.map((r) => r.inst), ...(this.orphans as IndicatorInstance[])]);
  }
}
