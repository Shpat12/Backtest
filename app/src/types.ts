/**
 * Shared contracts between the data layer, the chart/UI layer and the drawings layer.
 * Changing anything here affects every module: keep it stable.
 */
import type { IChartApi, ISeriesApi } from 'lightweight-charts';

// ---------------------------------------------------------------------------
// Timeframes
// ---------------------------------------------------------------------------

export type Timeframe = 'M1' | 'M3' | 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1' | 'W1' | 'MN';

export const TIMEFRAMES: readonly Timeframe[] = ['M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN'];

/** Nominal length in seconds. MN is a calendar month in resampling; 30 days here is only for ordering/spacing. */
export const TIMEFRAME_SECONDS: Readonly<Record<Timeframe, number>> = {
  M1: 60,
  M3: 180,
  M5: 300,
  M15: 900,
  M30: 1800,
  H1: 3600,
  H4: 14400,
  D1: 86400,
  W1: 604800,
  MN: 2592000,
};

// ---------------------------------------------------------------------------
// Bars (columnar, typed arrays: never arrays of objects in the data layer)
// ---------------------------------------------------------------------------

/**
 * Columnar OHLCV data, sorted by time ascending, unique times.
 * `time` is unix seconds UTC (the bucket start for resampled bars).
 * All arrays have length >= count; only the first `count` entries are valid.
 *
 * Binary wire format (Rust -> TS and Worker -> main thread), little-endian:
 *   u32 count, u32 reserved (0), then f64[count] x 6 columns:
 *   time, open, high, low, close, volume.   Total bytes = 8 + 48 * count.
 */
export interface Bars {
  count: number;
  time: Float64Array;
  open: Float64Array;
  high: Float64Array;
  low: Float64Array;
  close: Float64Array;
  volume: Float64Array;
}

// ---------------------------------------------------------------------------
// Datasets / backend
// ---------------------------------------------------------------------------

/** Metadata for one loaded CSV. Rust serializes this with serde `rename_all = "camelCase"`. */
export interface DatasetInfo {
  id: string;
  /** Derived from the file name, e.g. "EURUSD_M1.csv" -> "EURUSD". */
  symbol: string;
  /** Full path (Tauri) or file name (browser). */
  path: string;
  rows: number;
  firstTime: number;
  lastTime: number;
  /** Most common gap between consecutive bars, in seconds. */
  baseTfSeconds: number;
  /** Standard timeframe equal to baseTfSeconds, or null if the file's interval is non-standard. */
  baseTimeframe: Timeframe | null;
  /** Timeframes that can be shown: every standard TF >= baseTfSeconds. */
  availableTimeframes: Timeframe[];
  /** Detected format, e.g. "header", "mt4", "mt5", "unix". */
  format: string;
  hasVolume: boolean;
  /** Rows that could not be parsed and were skipped. */
  skippedRows: number;
  /** Time spent parsing, ms. */
  parseMs: number;
}

export interface DataBackend {
  readonly kind: 'tauri' | 'browser';
  /** Show an "open file" dialog (multi-select) and load the chosen CSVs. [] if cancelled. */
  openFiles(): Promise<DatasetInfo[]>;
  /**
   * Install OS drag & drop of CSV files onto the window.
   * Tauri: webview drag-drop event (gives paths). Browser: HTML5 drop (gives File objects).
   */
  installDropHandler(onLoaded: (datasets: DatasetInfo[]) => void, onError: (err: unknown) => void): void;
  /** Bars of a dataset in a timeframe. Cached: calling twice returns the same object quickly. */
  getBars(datasetId: string, tf: Timeframe): Promise<Bars>;
  listDatasets(): DatasetInfo[];
  closeDataset(datasetId: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// Chart panes (implemented by app/src/chart, consumed by app/src/drawings)
// ---------------------------------------------------------------------------

export interface ChartPaneHandle {
  readonly id: string;
  /** Element that contains the chart canvases; drawings attach pointer listeners here. */
  readonly container: HTMLElement;
  readonly chart: IChartApi;
  /** The candlestick series; drawings attach their primitive to it. */
  readonly series: ISeriesApi<'Candlestick'>;
  /** Symbol currently shown, or null while the pane is empty. */
  symbol(): string | null;
  /** Backend dataset id currently shown, or null while empty. */
  datasetId(): string | null;
  timeframe(): Timeframe;
  /**
   * Bars currently set on the series, or null while empty. For large datasets this is a
   * sliding WINDOW of the data (zero-copy subarray views): logical index i of the chart
   * equals index i of these arrays.
   */
  bars(): Bars | null;
  /** All bars of the current dataset+timeframe (not windowed), or null while empty. */
  allBars(): Bars | null;
  /** Index in allBars() of bars()[0]. allBars index = windowStart() + window index. */
  windowStart(): number;
  /** Called after the pane's data changed (new symbol or timeframe). Returns unsubscribe. */
  onDataChanged(cb: () => void): () => void;
  /** True for the pane the user last interacted with (keyboard shortcuts go there). */
  isActive(): boolean;
}

// ---------------------------------------------------------------------------
// Drawings (implemented by app/src/drawings)
// ---------------------------------------------------------------------------

export type DrawingToolType =
  | 'trendline'
  | 'ray'
  | 'extended'
  | 'hline'
  | 'vline'
  | 'rect'
  | 'fib'
  | 'gannbox'
  | 'long'
  | 'short'
  | 'avwap'
  | 'brush';

/** A drawing anchor: time is unix seconds UTC and may fall between bars or outside the data. */
export interface DrawingPoint {
  time: number;
  price: number;
}

export type LineDash = 'solid' | 'dashed' | 'dotted';
export type ExtendMode = 'none' | 'left' | 'right' | 'both';
export type HAlign = 'left' | 'center' | 'right';
export type VAlign = 'top' | 'middle' | 'bottom';

/** Optional text attached to a drawing (Text tab of the settings dialog). */
export interface DrawingText {
  text: string;
  color: string;
  size: number;
  bold: boolean;
  italic: boolean;
  h: HAlign;
  v: VAlign;
}

export interface DrawingLine {
  on: boolean;
  color: string;
  width: number;
  dash: LineDash;
}

export interface FibLevel {
  on: boolean;
  value: number;
  color: string;
}

export interface FibStyle {
  /** Always 24 slots. */
  levels: FibLevel[];
  /** Level lines (the trend line uses DrawingStyle.color/width/dash). */
  lineWidth: number;
  lineDash: LineDash;
  trendOn: boolean;
  /** "Use one color": when on, `color` overrides every level color. */
  oneColor: boolean;
  color: string;
  background: boolean;
  /** 0..1 */
  bgOpacity: number;
  reverse: boolean;
  /** Show the price in the labels. */
  prices: boolean;
  showLevels: boolean;
  levelsMode: 'values' | 'percents';
  labelH: HAlign;
  labelV: VAlign;
  fontSize: number;
  log: boolean;
}

/** One price / time level slot of a Gann box. */
export interface GannLevel {
  on: boolean;
  value: number;
  color: string;
}

export interface GannStyle {
  /** Always 7 slots. */
  priceLevels: GannLevel[];
  timeLevels: GannLevel[];
  priceLeft: boolean;
  priceRight: boolean;
  priceBg: boolean;
  /** 0..1 */
  priceBgOpacity: number;
  timeTop: boolean;
  timeBottom: boolean;
  timeBg: boolean;
  timeBgOpacity: number;
  /** Diagonals + fan lines from the first corner. */
  angles: boolean;
  reverse: boolean;
  /** "Use one color": `color` overrides every level color. */
  oneColor: boolean;
  color: string;
  lineWidth: number;
  lineDash: LineDash;
}

export type VwapSource = 'hlc3' | 'close' | 'ohlc4';

export interface VwapStyle {
  source: VwapSource;
  bands: boolean;
  /** Std-dev multipliers of the three bands (0 = band not drawn). */
  mults: [number, number, number];
}

export interface DrawingStyle {
  /** Line color (trend line of a fib, border of a rect, entry line of a position, AVWAP line). */
  color: string;
  width: number;
  dash: LineDash;
  /** Rect background (rgba string). */
  fill?: string;
  fillOn?: boolean;
  extend?: ExtendMode;
  /** trend/ray/extended: price labels on the axis; hline: price label; vline: time label. */
  showLabel?: boolean;
  /** trend/ray/extended: draw a handle dot at the middle of the line. */
  middlePoint?: boolean;
  /** rect middle line. */
  middleLine?: DrawingLine;
  text?: DrawingText;
  fib?: FibStyle;
  gann?: GannStyle;
  /** long / short */
  profitColor?: string;
  stopColor?: string;
  textColor?: string;
  showStats?: boolean;
  /** avwap */
  vwap?: VwapStyle;
  /** brush: stroke opacity 0..1 (default 1). */
  opacity?: number;
}

/** Long / short position parameters. */
export interface PositionParams {
  accountSize: number;
  riskUnit: 'percent' | 'amount';
  risk: number;
  lotSize: number;
  qtyPrecision: number;
}

export interface Drawing {
  id: string;
  symbol: string;
  type: DrawingToolType;
  /**
   * hline / vline / avwap: 1 point; trendline / ray / extended / rect / fib / gannbox: 2 points (opposite corners for rect / gannbox);
   * brush: N >= 2 points of the freehand stroke (simplified);
   * long / short: 3 points [entry, target, stop] (target and stop share the right-edge time).
   */
  points: DrawingPoint[];
  style: DrawingStyle;
  locked?: boolean;
  /** Timeframes this drawing is hidden on (absent = visible everywhere). */
  hiddenTfs?: Timeframe[];
  /** long / short only. */
  position?: PositionParams;
  /** Id of the pane (p1.., w2p1..) the drawing belongs to. Absent = legacy drawing: shown in every pane of the symbol. */
  owner?: string;
  /** Shown in every chart of the symbol, not only in `owner`. */
  allCharts?: boolean;
  /** Format version: 2 = rich styles. Absent = legacy, filled with defaults on load. */
  v?: number;
}

export interface DrawingSystem {
  /** Start rendering + interaction for a pane. Returns a detach function. */
  attach(pane: ChartPaneHandle): () => void;
  /** null = cursor mode (select / move drawings, pan the chart). */
  setTool(tool: DrawingToolType | null): void;
  activeTool(): DrawingToolType | null;
  /** Remove every drawing of a symbol. */
  clearSymbol(symbol: string): void;
  /** Hide / show all drawings (they are kept). */
  setHidden(hidden: boolean): void;
  isHidden(): boolean;
  /** Lock all drawings: they render but can't be selected, moved or deleted with the mouse. */
  setLocked(locked: boolean): void;
  isLocked(): boolean;
}

/** Signature of the drawings module entry point (app/src/drawings/index.ts). */
export type CreateDrawingSystem = (opts: {
  toolbarEl: HTMLElement;
  /** Used by the toolbar's hide menu ("hide indicators", "hide all"). */
  indicators?: Pick<IndicatorSystem, 'setHidden' | 'isHidden'>;
}) => DrawingSystem;

// ---------------------------------------------------------------------------
// Indicators (implemented by app/src/indicators)
// ---------------------------------------------------------------------------

export interface IndicatorSystem {
  /** Start showing this pane's indicators. Returns a detach function. */
  attach(pane: ChartPaneHandle): () => void;
  /** Open the "add indicator" dialog for the given pane. */
  openDialog(pane: ChartPaneHandle): void;
  setHidden(hidden: boolean): void;
  isHidden(): boolean;
}

/** Signature of the indicators module entry point (app/src/indicators/index.ts). */
export type CreateIndicatorSystem = (opts: { backend: DataBackend }) => IndicatorSystem;
