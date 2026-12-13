import {
  AreaSeries,
  BarSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  createChart,
} from 'lightweight-charts';
import type {
  CandlestickData,
  HistogramData,
  IChartApi,
  ISeriesApi,
  MouseEventParams,
  TickMarkType,
  Time,
  UTCTimestamp,
} from 'lightweight-charts';
import type { Bars, ChartPaneHandle, DataBackend, DatasetInfo, Timeframe } from '../types';
import { formatTick, formatTime, onTimeZoneChange } from '../timefmt';
import { withAlpha } from '../ui/dialog';
import { floorIndex, nearestTimeframe } from './tf';
import { TimeMap } from '../drawings/coords';
import { centerWindow, logicalToTimeRange, rangeInWindow, timeRangeToLogical } from './timeRange';
import type { TimeRange } from './timeRange';
import { replayTruncate } from '../replay/hook';
import { getSettings, onSettingsChange } from './settings';
import type { ChartSettings, GridStyle, ScaleMode } from './settings';

const TRANSPARENT = 'rgba(0,0,0,0)';
const LINE_STYLE: Record<GridStyle, LineStyle> = { solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted };
const SCALE_MODE: Record<ScaleMode, PriceScaleMode> = {
  normal: PriceScaleMode.Normal,
  log: PriceScaleMode.Logarithmic,
  percent: PriceScaleMode.Percentage,
  indexed: PriceScaleMode.IndexedTo100,
};

type OverlayKind = 'bars' | 'line' | 'area';
type OHLC = Pick<Bars, 'open' | 'high' | 'low' | 'close'>;

/** Heikin Ashi transform of a (window of) bars. */
export function heikinAshi(b: Bars): OHLC {
  const n = b.count;
  const open = new Float64Array(n);
  const high = new Float64Array(n);
  const low = new Float64Array(n);
  const close = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const c = (b.open[i] + b.high[i] + b.low[i] + b.close[i]) / 4;
    const o = i === 0 ? (b.open[0] + b.close[0]) / 2 : (open[i - 1] + close[i - 1]) / 2;
    close[i] = c;
    open[i] = o;
    high[i] = Math.max(b.high[i], o, c);
    low[i] = Math.min(b.low[i], o, c);
  }
  return { open, high, low, close };
}

/** Max bars handed to Lightweight Charts at once (setData cost is linear in this). */
export const WINDOW = 20_000;

export const THEME = {
  bg: '#131722',
  grid: '#1e222d',
  text: '#d1d4dc',
  up: '#26a69a',
  down: '#ef5350',
  border: '#2a2e39',
  crosshair: '#758696',
  upVol: 'rgba(38,166,154,0.45)',
  downVol: 'rgba(239,83,80,0.45)',
};

/** Persistable view: time of the center bar, offset from that bar in bars (non-zero beyond the data edges), visible bar count. */
export interface PaneView {
  t: number;
  off: number;
  bars: number;
}

export interface ChartPaneOptions {
  id: string;
  parent: HTMLElement;
  backend: DataBackend;
  volumeVisible: boolean;
  /** Pane pointerdown / user selection. */
  onActivate: (pane: ChartPane) => void;
  /** Dataset or timeframe changed by the user (for persistence). */
  onUserChange: (pane: ChartPane) => void;
  onError: (err: unknown) => void;
  /** Visible range changed (scroll / zoom / data change); used to persist the view. */
  onViewChange?: (pane: ChartPane) => void;
  /** Called after setData with the time spent building + setting data (ms). */
  onRender?: (pane: ChartPane, ms: number) => void;
  /** Crosshair moved by the user over this pane: time (unix s) or null on leave. */
  onCrosshair?: (pane: ChartPane, time: number | null) => void;
  /** The user panned / zoomed this pane (mouse drag or wheel): used for "sync all charts". Not called for programmatic changes. */
  onUserRange?: (pane: ChartPane) => void;
  /** Right-click on the chart (client coordinates). */
  onContextMenu?: (pane: ChartPane, x: number, y: number) => void;
}

function decimalsOf(v: number): number {
  for (let d = 0; d <= 8; d++) {
    const x = v * 10 ** d;
    if (Math.abs(x - Math.round(x)) < 1e-6) return d;
  }
  return 8;
}

function detectPrecision(bars: Bars): number {
  const n = bars.count;
  const step = Math.max(1, Math.floor(n / 400));
  let d = 0;
  for (let i = 0; i < n; i += step) d = Math.max(d, decimalsOf(bars.close[i]), decimalsOf(bars.open[i]));
  return Math.min(8, Math.max(d, 2));
}

function fmtVolume(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (a >= 1e4) return (v / 1e3).toFixed(1) + 'K';
  return String(Math.round(v * 100) / 100);
}

export class ChartPane implements ChartPaneHandle {
  readonly id: string;
  readonly container: HTMLElement;
  readonly chart: IChartApi;
  readonly series: ISeriesApi<'Candlestick'>;
  readonly root: HTMLElement;

  private opts: ChartPaneOptions;
  private volume: ISeriesApi<'Histogram'>;
  /**
   * Legend container (`.pane-legend`): a flex column overlaid on the chart's top-left corner.
   * Its first child `.lg-main` is owned by the pane (symbol / OHLC status line); other modules
   * (indicators) may append their own rows after it and must not touch `.lg-main`.
   */
  readonly legendEl: HTMLElement;
  private lgMain: HTMLElement;
  private settings: ChartSettings = getSettings();
  private overlay: ISeriesApi<'Bar'> | ISeriesApi<'Line'> | ISeriesApi<'Area'> | null = null;
  private overlayKind: OverlayKind | null = null;
  /** The volume series currently holds data (it must be empty while hidden, see syncVolumeData). */
  private volumeHasData = false;
  private scaleId: 'right' | 'left' = 'right';
  private detectedPrec = 2;
  private candleSig = '';
  private volSig = '';
  private effColors = { bodyUp: '', bodyDown: '', borderUp: '', borderDown: '', wickUp: '', wickDown: '' };
  private offs: (() => void)[] = [];
  private volUp = THEME.upVol;
  private volDown = THEME.downVol;
  private hintEl: HTMLElement;
  private symbolSel: HTMLSelectElement;
  private tfBox: HTMLElement;
  private active = false;
  private volumeVisible: boolean;

  private info: DatasetInfo | null = null;
  private tf: Timeframe = 'M1';
  /** Full bars from the backend; the series only holds the window [ws, we) of them. */
  private full: Bars | null = null;
  /** The backend's bars (`full` is the same object, or a bar replay's cut of it). */
  private src: Bars | null = null;
  private notifyAt = 0;
  private notifyCost = 0;
  private notifyTimer = 0;
  private ws = 0;
  private we = 0;
  /** Zero-copy view of the window; what bars() returns. */
  private currentBars: Bars | null = null;
  private shifting = false;
  private shiftedThisFrame = false;
  private recheck = false;
  // left-button drag tracking: LWC computes drag offsets from the drag start, so a mid-drag index shift must restart the drag
  private mouseDown = false;
  private downTarget: Element | null = null;
  private lastMouse = { x: 0, y: 0 };
  private restartingDrag = false;
  private lastWheel = 0;
  private timeMap: { full: Bars; map: TimeMap } | null = null;
  private listeners = new Set<() => void>();
  private token = 0;
  private legendRaf = 0;
  private legendTime: number | null = null;
  private pointerInside = false;
  private externalTime: number | null = null;
  lastRenderMs = 0;
  lastShiftMs = 0;
  shiftCount = 0;
  /** Last setData breakdown (ms), for benchmarks. */
  breakdown: Record<string, number> = { convertMs: 0, candlesMs: 0, volumeMs: 0 };

  constructor(opts: ChartPaneOptions) {
    this.opts = opts;
    this.id = opts.id;
    this.volumeVisible = opts.volumeVisible;

    const root = document.createElement('div');
    root.className = 'pane';
    root.dataset.paneId = this.id;
    root.innerHTML = `
      <div class="pane-header">
        <select class="pane-symbol" title="Dataset"></select>
        <div class="pane-tfs"></div>
      </div>
      <div class="pane-chart"></div>`;
    opts.parent.appendChild(root);
    this.root = root;
    this.symbolSel = root.querySelector('.pane-symbol')!;
    this.tfBox = root.querySelector('.pane-tfs')!;
    this.container = root.querySelector('.pane-chart')!;

    this.legendEl = document.createElement('div');
    this.legendEl.className = 'pane-legend';
    this.lgMain = document.createElement('div');
    this.lgMain.className = 'lg-main';
    this.legendEl.appendChild(this.lgMain);
    this.hintEl = document.createElement('div');
    this.hintEl.className = 'pane-hint';
    this.hintEl.textContent = 'Open a CSV (Ctrl+O) or drop files here';

    this.chart = createChart(this.container, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: THEME.bg }, textColor: THEME.text, fontSize: 12, attributionLogo: true },
      grid: { vertLines: { color: THEME.grid }, horzLines: { color: THEME.grid } },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: THEME.crosshair, style: LineStyle.Dashed, labelBackgroundColor: '#2a2e39' },
        horzLine: { color: THEME.crosshair, style: LineStyle.Dashed, labelBackgroundColor: '#2a2e39' },
      },
      rightPriceScale: { borderColor: THEME.border },
      timeScale: { borderColor: THEME.border, timeVisible: true, secondsVisible: false, rightOffset: 5, barSpacing: 8 },
    });
    this.series = this.chart.addSeries(CandlestickSeries, {
      upColor: THEME.up,
      downColor: THEME.down,
      borderUpColor: THEME.up,
      borderDownColor: THEME.down,
      wickUpColor: THEME.up,
      wickDownColor: THEME.down,
      priceLineVisible: true,
    });
    this.volume = this.chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
      lastValueVisible: false,
      priceLineVisible: false,
      visible: this.volumeVisible,
    });
    this.volume.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    this.applySettings(this.settings);
    this.offs.push(onSettingsChange((s) => this.applySettings(s)), onTimeZoneChange(() => this.applyTimeZone()));

    this.container.appendChild(this.legendEl);
    this.container.appendChild(this.hintEl);

    // activation (capture so drawing tools cannot swallow it)
    root.addEventListener('pointerdown', () => opts.onActivate(this), true);
    root.addEventListener('contextmenu', (e) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      opts.onContextMenu?.(this, e.clientX, e.clientY);
    });
    root.addEventListener('pointerenter', () => (this.pointerInside = true));
    root.addEventListener('pointerleave', () => {
      this.pointerInside = false;
      opts.onCrosshair?.(this, null);
    });

    this.chart.subscribeCrosshairMove((p) => this.onCrosshairMove(p));
    this.container.addEventListener(
      'mousedown',
      (e) => {
        if (e.button !== 0 || this.restartingDrag) return;
        this.mouseDown = true;
        this.downTarget = e.target as Element;
        this.lastMouse = { x: e.clientX, y: e.clientY };
      },
      true,
    );
    window.addEventListener('mousemove', (e) => {
      if (this.mouseDown) this.lastMouse = { x: e.clientX, y: e.clientY };
    }, true);
    window.addEventListener(
      'mouseup',
      (e) => {
        if (e.button !== 0 || this.restartingDrag) return;
        this.mouseDown = false;
        requestAnimationFrame(() => this.checkWindow());
      },
      true,
    );
    this.container.addEventListener('wheel', () => (this.lastWheel = performance.now()), { capture: true, passive: true });
    this.chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
      this.scheduleCheck();
      this.opts.onViewChange?.(this);
      if (this.mouseDown || performance.now() - this.lastWheel < 250) this.opts.onUserRange?.(this);
    });
    this.symbolSel.addEventListener('change', () => this.onSymbolSelected());
    this.symbolSel.addEventListener('mousedown', () => this.refreshDatasets());
    this.refreshDatasets();
    this.renderTfButtons();
    this.updateLegend(null);
  }

  // ------------------------------------------------------------------ handle API

  symbol(): string | null {
    return this.info?.symbol ?? null;
  }
  timeframe(): Timeframe {
    return this.tf;
  }
  bars(): Bars | null {
    return this.currentBars;
  }
  isActive(): boolean {
    return this.active;
  }
  allBars(): Bars | null {
    return this.full;
  }
  windowStart(): number {
    return this.full ? this.ws : 0;
  }
  onDataChanged(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  // ------------------------------------------------------------------ extra API

  dataset(): DatasetInfo | null {
    return this.info;
  }
  datasetId(): string | null {
    return this.info?.id ?? null;
  }

  setActive(a: boolean): void {
    this.active = a;
    this.root.classList.toggle('active', a);
  }

  setVolumeVisible(v: boolean): void {
    this.volumeVisible = v;
    this.volume.applyOptions({ visible: v });
    this.syncVolumeData(); // pushes when visible, empties when hidden
    this.applyMargins();
  }

  private makeView(full: Bars, ws: number, we: number): Bars {
    return {
      count: we - ws,
      time: full.time.subarray(ws, we),
      open: full.open.subarray(ws, we),
      high: full.high.subarray(ws, we),
      low: full.low.subarray(ws, we),
      close: full.close.subarray(ws, we),
      volume: full.volume.subarray(ws, we),
    };
  }

  /** Push the current window (candles, overlay series and volume when visible) to the chart. */
  private pushWindow(): void {
    const bars = this.currentBars!;
    const st = this.settings;
    const n = bars.count;
    const t0 = performance.now();
    const kind = st.barType;
    const ohlc: OHLC = kind === 'heikin' ? heikinAshi(bars) : bars;
    const { open, high, low, close } = ohlc;
    const { time } = bars;
    const perPoint = (kind === 'candles' || kind === 'hollow' || kind === 'heikin') && st.colorByPrevClose;
    const c = this.effColors;
    const candles = new Array<CandlestickData<UTCTimestamp>>(n);
    for (let i = 0; i < n; i++) {
      const d: CandlestickData<UTCTimestamp> = { time: time[i] as UTCTimestamp, open: open[i], high: high[i], low: low[i], close: close[i] };
      if (perPoint) {
        const up = close[i] >= (i > 0 ? close[i - 1] : open[i]);
        d.color = up ? c.bodyUp : c.bodyDown;
        d.borderColor = up ? c.borderUp : c.borderDown;
        d.wickColor = up ? c.wickUp : c.wickDown;
      }
      candles[i] = d;
    }
    const t1 = performance.now();
    this.series.setData(candles);
    if (n > 0) {
      const up = close[n - 1] >= (st.colorByPrevClose && n > 1 ? close[n - 2] : open[n - 1]);
      this.series.applyOptions({ priceLineColor: kind === 'candles' || kind === 'hollow' || kind === 'heikin' ? (up ? st.bodyUp : st.bodyDown) : '' });
    }
    this.pushOverlay(bars);
    const t2 = performance.now();
    this.syncVolumeData();
    this.breakdown = { convertMs: t1 - t0, candlesMs: t2 - t1, volumeMs: performance.now() - t2 };
  }

  /** Data of the Bars / Line / Area series that is drawn on top of the (then transparent) candlestick series. */
  private pushOverlay(bars: Bars): void {
    const ov = this.overlay;
    if (!ov) return;
    const n = bars.count;
    const { time, open, high, low, close } = bars;
    const st = this.settings;
    if (this.overlayKind === 'bars') {
      const data = new Array<{ time: UTCTimestamp; open: number; high: number; low: number; close: number; color?: string }>(n);
      for (let i = 0; i < n; i++) {
        const d: (typeof data)[number] = { time: time[i] as UTCTimestamp, open: open[i], high: high[i], low: low[i], close: close[i] };
        if (st.colorByPrevClose) d.color = close[i] >= (i > 0 ? close[i - 1] : open[i]) ? st.bodyUp : st.bodyDown;
        data[i] = d;
      }
      (ov as ISeriesApi<'Bar'>).setData(data);
    } else {
      const data = new Array<{ time: UTCTimestamp; value: number }>(n);
      for (let i = 0; i < n; i++) data[i] = { time: time[i] as UTCTimestamp, value: close[i] };
      (ov as ISeriesApi<'Line'>).setData(data);
    }
  }

  private ensureOverlay(): void {
    const k = this.settings.barType;
    const want: OverlayKind | null = k === 'bars' || k === 'line' || k === 'area' ? k : null;
    if (want === this.overlayKind) return;
    if (this.overlay) this.chart.removeSeries(this.overlay);
    this.overlay = null;
    this.overlayKind = want;
    if (want === 'bars') this.overlay = this.chart.addSeries(BarSeries, { priceScaleId: this.scaleId });
    else if (want === 'line') this.overlay = this.chart.addSeries(LineSeries, { priceScaleId: this.scaleId, lineWidth: 2 });
    else if (want === 'area') this.overlay = this.chart.addSeries(AreaSeries, { priceScaleId: this.scaleId, lineWidth: 2 });
  }

  /** Apply chart settings (live). Called for every setSettings; new panes start from the current settings. */
  applySettings(s: ChartSettings): void {
    const prev = this.settings;
    this.settings = s;
    const kind = s.barType;
    const candleLike = kind === 'candles' || kind === 'hollow' || kind === 'heikin';
    const hollow = kind === 'hollow';
    const t = (on: boolean, c: string) => (on ? c : TRANSPARENT);
    const c = (this.effColors = {
      bodyUp: t(s.bodyOn && !hollow, s.bodyUp),
      bodyDown: t(s.bodyOn, s.bodyDown),
      borderUp: t(s.borderOn, s.borderUp),
      borderDown: t(s.borderOn, s.borderDown),
      wickUp: t(s.wickOn, s.wickUp),
      wickDown: t(s.wickOn, s.wickDown),
    });
    this.ensureOverlay();
    this.scaleId = s.scalePlacement;
    const other = this.scaleId === 'right' ? 'left' : 'right';
    const gradient = s.bgType === 'gradient';
    const grid = (on: boolean, color: string, style: GridStyle) => ({ visible: on, color, style: LINE_STYLE[style] });
    const cross = (style: GridStyle) => ({ color: s.crosshairColor, style: LINE_STYLE[style], labelBackgroundColor: '#2a2e39' });
    this.chart.applyOptions({
      layout: {
        background: gradient ? { type: ColorType.VerticalGradient, topColor: s.bgColor, bottomColor: s.bgColor2 } : { type: ColorType.Solid, color: s.bgColor },
        textColor: s.textColor,
        fontSize: s.fontSize,
        attributionLogo: true,
      },
      grid: { vertLines: grid(s.vGridOn, s.vGridColor, s.vGridStyle), horzLines: grid(s.hGridOn, s.hGridColor, s.hGridStyle) },
      crosshair: { mode: s.crosshairMode === 'magnet' ? CrosshairMode.Magnet : CrosshairMode.Normal, vertLine: cross(s.crosshairStyle), horzLine: cross(s.crosshairStyle) },
      timeScale: { borderColor: s.scaleLineColor, timeVisible: true, secondsVisible: false, ...(prev.rightMargin !== s.rightMargin || !this.full ? { rightOffset: s.rightMargin } : {}) },
    });
    this.chart.priceScale(other).applyOptions({ visible: false, borderColor: s.scaleLineColor });
    this.chart.priceScale(this.scaleId).applyOptions({
      visible: true,
      borderColor: s.scaleLineColor,
      mode: SCALE_MODE[s.scaleMode],
      autoScale: s.autoScale,
    });
    const prec = s.precision === 'auto' ? this.detectedPrec : s.precision;
    const priceFormat = { type: 'price' as const, precision: prec, minMove: 10 ** -prec };
    this.series.applyOptions({
      priceScaleId: this.scaleId,
      upColor: candleLike ? c.bodyUp : TRANSPARENT,
      downColor: candleLike ? c.bodyDown : TRANSPARENT,
      borderUpColor: candleLike ? c.borderUp : TRANSPARENT,
      borderDownColor: candleLike ? c.borderDown : TRANSPARENT,
      wickUpColor: candleLike ? c.wickUp : TRANSPARENT,
      wickDownColor: candleLike ? c.wickDown : TRANSPARENT,
      lastValueVisible: candleLike && s.lastPriceLabel,
      priceLineVisible: candleLike && s.lastPriceLine,
      priceFormat,
    });
    if (this.overlay) {
      const common = { priceScaleId: this.scaleId, lastValueVisible: s.lastPriceLabel, priceLineVisible: s.lastPriceLine, priceFormat };
      if (this.overlayKind === 'bars') (this.overlay as ISeriesApi<'Bar'>).applyOptions({ ...common, upColor: s.bodyUp, downColor: s.bodyDown });
      else if (this.overlayKind === 'line') (this.overlay as ISeriesApi<'Line'>).applyOptions({ ...common, color: s.lineColor });
      else (this.overlay as ISeriesApi<'Area'>).applyOptions({ ...common, lineColor: s.lineColor, topColor: withAlpha(s.lineColor, 0.4), bottomColor: withAlpha(s.lineColor, 0.02) });
    }
    this.volume.applyOptions({ visible: s.volume });
    this.volumeVisible = s.volume;
    this.volUp = withAlpha(s.bodyUp, 0.45);
    this.volDown = withAlpha(s.bodyDown, 0.45);
    this.applyMargins();
    this.applyTimeZone();

    const cSig = JSON.stringify([kind, s.colorByPrevClose, s.bodyUp, s.bodyDown, perPointColors(s, c)]);
    const vSig = JSON.stringify([s.volume, s.bodyUp, s.bodyDown]);
    const candlesChanged = cSig !== this.candleSig;
    const volChanged = vSig !== this.volSig;
    this.candleSig = cSig;
    this.volSig = vSig;
    if (this.currentBars) {
      this.shifting = true;
      try {
        if (candlesChanged) this.pushWindow();
        else if (volChanged) this.syncVolumeData();
      } finally {
        this.shifting = false;
      }
    }
    this.updateLegend(this.legendTime);
  }

  /** (Re)install time zone aware label formatters; bar times stay UTC. */
  private applyTimeZone(): void {
    this.chart.applyOptions({
      localization: { timeFormatter: (t: Time) => (typeof t === 'number' ? formatTime(t, 'datetime') : String(t)) },
      timeScale: { tickMarkFormatter: (t: Time, type: TickMarkType) => (typeof t === 'number' ? formatTick(t, type) : null) },
    });
  }

  /** Current view in a form that survives a restart (null while no data / not laid out yet). */
  getView(): PaneView | null {
    const full = this.full;
    if (!full || full.count === 0) return null;
    const r = this.chart.timeScale().getVisibleLogicalRange();
    if (!r) return null;
    const c = this.ws + (r.from + r.to) / 2;
    const idx = Math.min(full.count - 1, Math.max(0, Math.round(c)));
    return { t: full.time[idx], off: Math.round((c - idx) * 100) / 100, bars: Math.round((r.to - r.from) * 100) / 100 };
  }

  private map(): TimeMap | null {
    const full = this.full;
    if (!full || full.count === 0) return null;
    if (this.timeMap?.full !== full) this.timeMap = { full, map: new TimeMap(full.time, full.count) };
    return this.timeMap.map;
  }

  /** Visible time span (unix seconds; extrapolated beyond the data edges), null while empty / not laid out. */
  getTimeRange(): TimeRange | null {
    const map = this.map();
    const r = this.chart.timeScale().getVisibleLogicalRange();
    if (!map || !r) return null;
    return logicalToTimeRange(map, this.ws + r.from, this.ws + r.to);
  }

  /** Show the given time span (the sliding data window is re-centered when the span is outside it). */
  setTimeRange(range: TimeRange): void {
    const full = this.full;
    const map = this.map();
    if (!full || !map) return;
    const g = timeRangeToLogical(map, range);
    if (!g) return;
    if (this.we - this.ws < full.count && !rangeInWindow(g.from, g.to, this.ws, this.we, full.count)) {
      const size = this.we - this.ws;
      this.ws = centerWindow(g.from, g.to, size, full.count);
      this.we = this.ws + size;
      this.currentBars = this.makeView(full, this.ws, this.we);
      this.shifting = true;
      this.pushWindow();
      this.shifting = false;
      for (const cb of [...this.listeners]) cb();
    }
    this.chart.timeScale().setVisibleLogicalRange({ from: g.from - this.ws, to: g.to - this.ws });
    this.shiftedThisFrame = true;
    requestAnimationFrame(() => {
      this.shiftedThisFrame = false;
      this.recheck = false;
      this.checkWindow();
    });
  }

  /** Reset the view: auto-scale prices and show the most recent bars. */
  resetView(): void {
    const full = this.full;
    if (!full || full.count === 0) return;
    const n = full.count;
    const gFrom = Math.max(-5, n - 150);
    const gTo = n - 1 + this.settings.rightMargin;
    this.chart.priceScale(this.scaleId).applyOptions({ autoScale: true });
    if (n > 1.5 * WINDOW && this.we !== n) {
      this.ws = n - WINDOW;
      this.we = n;
      this.currentBars = this.makeView(full, this.ws, this.we);
      this.shifting = true;
      this.pushWindow();
      this.shifting = false;
      for (const cb of [...this.listeners]) cb();
    }
    this.chart.timeScale().setVisibleLogicalRange({ from: gFrom - this.ws, to: gTo - this.ws });
    this.shiftedThisFrame = true;
    requestAnimationFrame(() => {
      this.shiftedThisFrame = false;
      this.recheck = false;
      this.checkWindow();
    });
  }

  /** Re-arm LWC's drag after the logical indices were shifted under it (end the drag, start a new one at the pointer). */
  private restartDrag(): void {
    const { x, y } = this.lastMouse;
    const init = { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: x, clientY: y, view: window };
    this.restartingDrag = true;
    try {
      document.documentElement.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
      this.downTarget!.dispatchEvent(new MouseEvent('mousedown', init));
    } finally {
      this.restartingDrag = false;
    }
  }

  private checkQueued = false;
  /** LWC ignores range changes made from inside its own range-change callback, so run the check in a microtask (same task, before paint). */
  private scheduleCheck(): void {
    if (this.checkQueued) return;
    this.checkQueued = true;
    queueMicrotask(() => {
      this.checkQueued = false;
      this.checkWindow();
    });
  }

  private applyPrecision(): void {
    const p = this.settings.precision === 'auto' ? this.detectedPrec : this.settings.precision;
    const priceFormat = { type: 'price' as const, precision: p, minMove: 10 ** -p };
    this.series.applyOptions({ priceFormat });
    this.overlay?.applyOptions({ priceFormat });
  }

  /** Re-center the data window when the view comes close to a window edge that is not the data edge. */
  private checkWindow(): void {
    const full = this.full;
    if (this.shifting || !full || this.we - this.ws >= full.count) return;
    if (this.shiftedThisFrame) {
      this.recheck = true;
      return;
    }
    const r = this.chart.timeScale().getVisibleLogicalRange();
    if (!r) return;
    const size = this.we - this.ws;
    const edge = Math.min(Math.max(2000, 3 * (r.to - r.from)), Math.floor((size - (r.to - r.from)) * 0.4));
    const nearLeft = this.ws > 0 && r.from < edge;
    const nearRight = this.we < full.count && r.to > size - edge;
    if (!nearLeft && !nearRight) return;
    if (this.mouseDown) {
      // do not shift under an active drag unless the view is about to run out of data
      const hard = Math.max(500, r.to - r.from);
      const urgent = (this.ws > 0 && r.from < hard) || (this.we < full.count && r.to > size - hard);
      if (!urgent) return;
    }
    const newWs = Math.round(Math.min(Math.max(0, this.ws + (r.from + r.to) / 2 - size / 2), full.count - size));
    if (newWs === this.ws) return;
    const delta = this.ws - newWs;
    this.shifting = true;
    this.shiftedThisFrame = true;
    const t0 = performance.now();
    this.ws = newWs;
    this.we = newWs + size;
    this.currentBars = this.makeView(full, this.ws, this.we);
    this.pushWindow();
    this.chart.timeScale().setVisibleLogicalRange({ from: r.from + delta, to: r.to + delta });
    this.shifting = false;
    if (this.mouseDown && this.downTarget) this.restartDrag();
    this.lastShiftMs = performance.now() - t0;
    this.shiftCount++;
    for (const cb of [...this.listeners]) cb();
    requestAnimationFrame(() => {
      this.shiftedThisFrame = false;
      if (this.recheck) {
        this.recheck = false;
        this.checkWindow();
      }
    });
  }

  /** Volume data is only pushed to the chart while visible (setData of 1M bars costs ~1 s). */
  private syncVolumeData(): void {
    const bars = this.currentBars;
    if (!this.volumeVisible || !bars || !this.info) {
      // A hidden series still adds its times to the chart's time scale: stale data from another
      // timeframe or window would shift every logical index (drawings, indicator graphics) and
      // squeeze the candles. Keep it empty while hidden.
      if (this.volumeHasData) {
        this.volume.setData([]);
        this.volumeHasData = false;
      }
      return;
    }
    const n = bars.count;
    let vols: HistogramData<UTCTimestamp>[] = [];
    if (this.info.hasVolume) {
      vols = new Array<HistogramData<UTCTimestamp>>(n);
      const { time, open, close, volume } = bars;
      for (let i = 0; i < n; i++) vols[i] = { time: time[i] as UTCTimestamp, value: volume[i], color: close[i] >= open[i] ? this.volUp : this.volDown };
    }
    this.volume.setData(vols);
    this.volumeHasData = vols.length > 0;
  }

  private applyMargins(): void {
    this.chart.priceScale(this.scaleId).applyOptions({ scaleMargins: { top: 0.08, bottom: this.volumeVisible ? 0.22 : 0.08 } });
  }

  /** Rebuild the dataset dropdown from the backend. */
  refreshDatasets(): void {
    const list = this.opts.backend.listDatasets();
    const cur = this.info?.id ?? '';
    const html = list.length === 0 ? '<option value="">(no data)</option>' : list.map((d) => `<option value="${d.id}">${escapeHtml(d.symbol)}${d.baseTimeframe ? ' · ' + d.baseTimeframe : ''}</option>`).join('');
    if (this.symbolSel.dataset.sig !== html) {
      this.symbolSel.innerHTML = html;
      this.symbolSel.dataset.sig = html;
    }
    this.symbolSel.value = cur;
    this.symbolSel.disabled = list.length === 0;
  }

  private renderTfButtons(): void {
    this.tfBox.textContent = '';
    if (!this.info) return;
    for (const tf of this.info.availableTimeframes) {
      const b = document.createElement('button');
      b.className = 'tf-btn' + (tf === this.tf ? ' on' : '');
      b.textContent = tf;
      b.dataset.tf = tf;
      b.addEventListener('click', () => {
        this.show(this.info!, tf).then(() => this.opts.onUserChange(this), this.opts.onError);
      });
      this.tfBox.appendChild(b);
    }
  }

  private onSymbolSelected(): void {
    const info = this.opts.backend.listDatasets().find((d) => d.id === this.symbolSel.value);
    if (!info) return;
    const tf = nearestTimeframe(info.availableTimeframes, this.tf);
    this.show(info, tf).then(() => this.opts.onUserChange(this), this.opts.onError);
  }

  /** Show a dataset at a timeframe (nearest available if `tf` is not). Keeps the centered time + visible bar count when only the TF changes. */
  async show(info: DatasetInfo, tf: Timeframe, view?: PaneView): Promise<void> {
    tf = nearestTimeframe(info.availableTimeframes, tf);
    const tStart = performance.now();
    const token = ++this.token;
    const srcBars = await this.opts.backend.getBars(info.id, tf);
    if (token !== this.token) return; // superseded
    const bars = replayTruncate(info.symbol, srcBars);

    // remember the view of the old data (global indices)
    const tGot = performance.now();
    const oldFull = this.full;
    let centerTime: number | null = null;
    let width = 150;
    const sameSymbol = this.info?.symbol === info.symbol;
    if (oldFull && oldFull.count > 0 && sameSymbol) {
      const r = this.chart.timeScale().getVisibleLogicalRange();
      if (r) {
        const c = Math.min(oldFull.count - 1, Math.max(0, this.ws + Math.round((r.from + r.to) / 2)));
        centerTime = oldFull.time[c];
        width = r.to - r.from < 10 ? 150 : r.to - r.from;
      }
    }

    const n = bars.count;
    const { time } = bars;
    // global visible range [gFrom, gTo] to restore
    let gFrom: number;
    let gTo: number;
    if (view && n > 0 && view.bars >= 2) {
      // exact restore of a saved view
      const idx = Math.max(0, floorIndex(time, n, view.t));
      gFrom = idx + view.off - view.bars / 2;
      gTo = idx + view.off + view.bars / 2;
    } else if (centerTime !== null && n > 0) {
      let idx = floorIndex(time, n, centerTime);
      if (idx < 0) idx = 0;
      gFrom = idx - width / 2;
      gTo = idx + width / 2;
    } else {
      gFrom = Math.max(-5, n - 150);
      gTo = n - 1 + 5;
    }
    const center = Math.round((gFrom + gTo) / 2);
    const windowed = n > 1.5 * WINDOW;
    this.ws = windowed ? Math.min(Math.max(0, center - WINDOW / 2), n - WINDOW) : 0;
    this.we = windowed ? this.ws + WINDOW : n;

    const t0 = performance.now();
    this.full = bars;
    this.src = srcBars;
    this.currentBars = this.makeView(bars, this.ws, this.we);
    this.info = info;
    this.detectedPrec = detectPrecision(bars);
    this.applyPrecision();
    this.shifting = true;
    this.pushWindow();
    this.shifting = false;
    const ms = performance.now() - t0;

    this.tf = tf;
    this.lastRenderMs = ms;
    this.hintEl.style.display = 'none';
    if (n > 0) this.chart.timeScale().setVisibleLogicalRange({ from: gFrom - this.ws, to: gTo - this.ws });
    // LWC reports a stale range until its next frame; hold window checks until then
    this.shiftedThisFrame = true;
    requestAnimationFrame(() => {
      this.shiftedThisFrame = false;
      this.recheck = false;
      this.checkWindow();
    });

    this.refreshDatasets();
    this.renderTfButtons();
    this.legendTime = null;
    this.updateLegend(null);
    this.opts.onRender?.(this, ms);
    for (const cb of [...this.listeners]) cb();
    this.breakdown.getBarsMs = tGot - tStart;
  }

  /** Remove data and show the empty hint. */
  clear(): void {
    this.token++;
    this.info = null;
    this.currentBars = null;
    this.full = null;
    this.src = null;
    this.ws = this.we = 0;
    this.series.setData([]);
    this.volume.setData([]);
    this.volumeHasData = false;
    this.hintEl.style.display = '';
    this.renderTfButtons();
    this.refreshDatasets();
    this.updateLegend(null);
    for (const cb of [...this.listeners]) cb();
  }

  // ------------------------------------------------------------------ bar replay

  /**
   * Bar replay: re-derive the shown bars from the backend bars (cut at the replay time while a replay of this symbol runs,
   * whole again after it). A forward step at the live edge only `update()`s the newest bars (cheap); anything else rebuilds
   * the window. `throttle`: heavy indicator listeners (> 20 ms) are notified at most every ~3x their own cost (candles always move).
   */
  refreshReplay(o: { throttle?: boolean; recenter?: boolean } = {}): void {
    const src = this.src;
    const info = this.info;
    const old = this.full;
    if (!src || !info || !old) return;
    const eff = replayTruncate(info.symbol, src);
    if (eff === old && !o.recenter) return;
    const oldN = old.count;
    const n = eff.count;
    const growth = n - oldN;
    const windowed = n > 1.5 * WINDOW;
    this.full = eff;
    if (!o.recenter && growth >= 0 && growth < 400 && oldN > 0 && this.settings.barType !== 'heikin' && this.we === oldN && (!windowed || this.we - this.ws + growth <= WINDOW + 4000)) {
      this.replayAppend(oldN, n);
    } else if (!o.recenter && growth >= 0 && oldN > 0 && this.we < oldN) {
      this.currentBars = this.makeView(eff, this.ws, this.we); // the change is beyond the window
    } else {
      const r = this.chart.timeScale().getVisibleLogicalRange();
      const g = r ? { from: r.from + this.ws, to: r.to + this.ws } : null;
      if (!windowed) {
        this.ws = 0;
        this.we = n;
      } else if (o.recenter || !g) {
        this.ws = n - WINDOW;
        this.we = n;
      } else {
        this.ws = Math.round(Math.min(Math.max(0, (g.from + g.to) / 2 - WINDOW / 2), n - WINDOW));
        this.we = this.ws + WINDOW;
      }
      this.currentBars = this.makeView(eff, this.ws, this.we);
      this.shifting = true;
      this.pushWindow();
      if (!o.recenter && g && n > 0) this.chart.timeScale().setVisibleLogicalRange({ from: g.from - this.ws, to: g.to - this.ws });
      this.shifting = false;
      this.shiftedThisFrame = true;
      requestAnimationFrame(() => {
        this.shiftedThisFrame = false;
        this.recheck = false;
        this.checkWindow();
      });
      if (o.recenter) this.resetView();
    }
    this.updateLegend(this.legendTime);
    this.fireDataChanged(!!o.throttle);
  }

  /** Fast path of refreshReplay: bars oldN-1 .. n-1 changed or are new at the right end of the window. */
  private replayAppend(oldN: number, n: number): void {
    const full = this.full!;
    this.we = n;
    const bars = (this.currentBars = this.makeView(full, this.ws, n));
    const st = this.settings;
    const kind = st.barType;
    const perPoint = (kind === 'candles' || kind === 'hollow') && st.colorByPrevClose;
    const c = this.effColors;
    const { time, open, high, low, close, volume } = bars;
    const vol = this.volumeHasData && !!this.info?.hasVolume;
    for (let i = Math.max(0, oldN - 1 - this.ws); i < bars.count; i++) {
      const t = time[i] as UTCTimestamp;
      const prev = i > 0 ? close[i - 1] : open[i];
      const up = close[i] >= prev;
      const d: CandlestickData<UTCTimestamp> = { time: t, open: open[i], high: high[i], low: low[i], close: close[i] };
      if (perPoint) {
        d.color = up ? c.bodyUp : c.bodyDown;
        d.borderColor = up ? c.borderUp : c.borderDown;
        d.wickColor = up ? c.wickUp : c.wickDown;
      }
      this.series.update(d);
      if (this.overlay) {
        if (this.overlayKind === 'bars') (this.overlay as ISeriesApi<'Bar'>).update({ time: t, open: open[i], high: high[i], low: low[i], close: close[i], ...(st.colorByPrevClose ? { color: up ? st.bodyUp : st.bodyDown } : {}) });
        else (this.overlay as ISeriesApi<'Line'>).update({ time: t, value: close[i] });
      }
      if (vol) this.volume.update({ time: t, value: volume[i], color: close[i] >= open[i] ? this.volUp : this.volDown });
    }
    const m = bars.count;
    if (m > 0 && (kind === 'candles' || kind === 'hollow')) {
      const up = close[m - 1] >= (st.colorByPrevClose && m > 1 ? close[m - 2] : open[m - 1]);
      this.series.applyOptions({ priceLineColor: up ? st.bodyUp : st.bodyDown });
    }
  }

  private fireDataChanged(throttle: boolean): void {
    const now = performance.now();
    // cheap listeners (indicators) always run in step; heavy ones (> 20 ms) run at most every ~3x their cost, the last change always lands
    const gap = throttle && this.notifyCost > 20 ? Math.min(400, this.notifyCost * 3) : 0;
    if (gap > 0 && now - this.notifyAt < gap) {
      if (!this.notifyTimer) {
        this.notifyTimer = window.setTimeout(() => {
          this.notifyTimer = 0;
          this.fireDataChanged(false);
        }, gap - (now - this.notifyAt));
      }
      return;
    }
    if (this.notifyTimer) {
      clearTimeout(this.notifyTimer);
      this.notifyTimer = 0;
    }
    for (const cb of [...this.listeners]) cb();
    this.notifyCost = performance.now() - now;
    this.notifyAt = performance.now();
  }

  /** Deliver a throttled data-changed notification now (the replay was paused). */
  flushReplay(): void {
    if (this.notifyTimer) this.fireDataChanged(false);
  }

  // ------------------------------------------------------------------ crosshair / legend

  private onCrosshairMove(p: MouseEventParams): void {
    const t = p.time === undefined ? null : (p.time as number);
    this.legendTime = t;
    if (!this.legendRaf) {
      this.legendRaf = requestAnimationFrame(() => {
        this.legendRaf = 0;
        this.updateLegend(this.legendTime);
      });
    }
    if (this.pointerInside && this.opts.onCrosshair) this.opts.onCrosshair(this, t);
  }

  /** Show a crosshair at the bar containing `time` (sync from another pane). null clears. */
  setExternalCrosshair(time: number | null): void {
    const bars = this.currentBars;
    if (time === null || !bars || bars.count === 0) {
      if (this.externalTime !== null) this.chart.clearCrosshairPosition();
      this.externalTime = null;
      return;
    }
    const i = floorIndex(bars.time, bars.count, time);
    const beyond = i === bars.count - 1 && this.full !== null && this.we < this.full.count && time >= this.full.time[this.we];
    if (i < 0 || beyond) {
      if (this.externalTime !== null) this.chart.clearCrosshairPosition();
      this.externalTime = null;
      return;
    }
    const bt = bars.time[i];
    if (this.externalTime === bt) return;
    this.externalTime = bt;
    this.chart.setCrosshairPosition(bars.close[i], bt as UTCTimestamp, this.series);
  }

  private updateLegend(time: number | null): void {
    const bars = this.full;
    const info = this.info;
    if (!bars || !info || bars.count === 0) {
      this.lgMain.innerHTML = '';
      return;
    }
    let i = bars.count - 1;
    if (time !== null) {
      const j = floorIndex(bars.time, bars.count, time);
      if (j >= 0) i = j;
    }
    const o = bars.open[i];
    const c = bars.close[i];
    const prev = i > 0 ? bars.close[i - 1] : o;
    const chg = c - prev;
    const pct = prev !== 0 ? (chg / Math.abs(prev)) * 100 : 0;
    const prec = this.series.options().priceFormat as { precision?: number };
    const dp = prec.precision ?? 2;
    const cls = c >= o ? 'up' : 'dn';
    const f = (v: number) => v.toFixed(dp);
    const st = this.settings;
    let html = '';
    if (st.showTitle) html += `<span class="lg-title">${escapeHtml(info.symbol)} · ${this.tf}</span>`;
    if (st.showOHLC) html += `<span class="lg-vals ${cls}"><b>O</b>${f(o)} <b>H</b>${f(bars.high[i])} <b>L</b>${f(bars.low[i])} <b>C</b>${f(c)}</span>`;
    if (st.showChange) html += `<span class="lg-vals lg-chg ${cls}">${chg >= 0 ? '+' : ''}${f(chg)} (${chg >= 0 ? '+' : ''}${pct.toFixed(2)}%)</span>`;
    if (st.showVolume && info.hasVolume) html += `<span class="lg-vals ${cls}"><b>V</b>${fmtVolume(bars.volume[i])}</span>`;
    this.lgMain.innerHTML = html;
  }

  destroy(): void {
    this.token++;
    if (this.notifyTimer) clearTimeout(this.notifyTimer);
    if (this.legendRaf) cancelAnimationFrame(this.legendRaf);
    this.listeners.clear();
    for (const off of this.offs) off();
    this.offs = [];
    this.chart.remove();
    this.root.remove();
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

function perPointColors(s: ChartSettings, c: Record<string, string>): string {
  return s.colorByPrevClose || s.barType === 'hollow' || s.barType === 'heikin' ? Object.values(c).join('|') : '';
}
