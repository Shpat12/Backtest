/**
 * Data-driven indicator definitions. Built-ins use the same
 * format: describe inputs + plots, and return one Float64Array per plot (NaN = no value).
 */
import type { Bars, ChartPaneHandle, Timeframe } from '../types';

export type SourceName = 'open' | 'high' | 'low' | 'close' | 'hl2' | 'hlc3' | 'ohlc4' | 'volume';
export const SOURCES: readonly SourceName[] = ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4', 'volume'];

export type InputValue = number | boolean | string;
export type InputValues = Record<string, InputValue>;

export type InputDef =
  | { id: string; label: string; type: 'int'; default: number; min?: number; max?: number; step?: number; inTitle?: boolean }
  | { id: string; label: string; type: 'number'; default: number; min?: number; max?: number; step?: number; inTitle?: boolean }
  | { id: string; label: string; type: 'bool'; default: boolean }
  | { id: string; label: string; type: 'color'; default: string }
  | { id: string; label: string; type: 'select'; default: string; options: readonly string[] | readonly { value: string; label: string }[]; inTitle?: boolean }
  | { id: string; label: string; type: 'source'; default: SourceName; inTitle?: boolean };

export type LineStyleName = 'solid' | 'dashed' | 'dotted';
export type PlotType = 'line' | 'histogram' | 'area';

export interface PlotDef {
  id: string;
  title: string;
  type: PlotType;
  /** CSS color, may be rgba(). */
  color: string;
  /** Histogram only: color of negative values (defaults to `color`). */
  negColor?: string;
  lineWidth: number;
  lineStyle: LineStyleName;
  /** Default false = hidden initially. */
  visible?: boolean;
}

export interface LevelDef {
  value: number;
  color: string;
  lineStyle?: LineStyleName;
  visible?: boolean;
}

/** Filled region between two line plots (e.g. Bollinger Bands). */
export interface FillDef {
  id: string;
  title: string;
  from: string;
  to: string;
  color: string;
  visible?: boolean;
}

export type ValueFormat = 'price' | 'percent' | 'volume';

export interface IndicatorDef {
  id: string;
  name: string;
  /** Used in the legend title, e.g. "RSI". */
  shortName: string;
  /** Picker group, e.g. "Moving averages", "Oscillators", "Volatility", "Volume" (any string works). */
  group: string;
  /** true: drawn on the price pane; false: own pane below. */
  overlay: boolean;
  /** How values are displayed: price units of the symbol (default for overlays), plain 2-decimal, or compact volume. */
  format?: ValueFormat;
  inputs: InputDef[];
  plots: PlotDef[];
  levels?: LevelDef[];
  fills?: FillDef[];
  /** Input ids shown after the short name in the legend; default: every number/select/source input. */
  titleInputs?: string[];
  /** Toggleable groups of graphics (e.g. "FVG", "OB"); shown in the Style tab. */
  graphicsGroups?: GraphicsGroupDef[];
  /**
   * Compute over ALL bars of the chart timeframe. Return either a plain record of plot arrays
   * (length >= bars.count, NaN = no value) or an IndicatorResult with plots and/or graphics.
   * May be async (other timeframes via ctx.getBars).
   */
  compute(bars: Bars, inputs: InputValues, ctx: ComputeContext): ComputeOutput | Promise<ComputeOutput>;
  /** Legend title computed from the inputs (replaces `shortName` + `titleInputs`), e.g. "SMA 20 D". */
  legendTitle?(inputs: InputValues): string;
  /**
   * External data revision (e.g. imported files): part of the compute cache key, so a changed value
   * recomputes the indicator. Call `refreshIndicator(defId)` (registry.ts) when it changes.
   */
  revision?(): number;
  /** Extra buttons in the legend row (before the eye), e.g. session navigation. */
  legendActions?: LegendAction[];
  /** Upgrade a persisted instance of an older version of this definition (renamed / split inputs, groups). */
  migrate?(raw: Partial<IndicatorInstance>): Partial<IndicatorInstance>;
}

export interface LegendAction {
  id: string;
  title: string;
  /** Button text (plain, e.g. an arrow glyph). */
  text: string;
  run(ctx: { pane: ChartPaneHandle; inputs: InputValues }): void;
}

export type ComputeOutput = Record<string, Float64Array> | IndicatorResult;

export interface IndicatorResult {
  kind: 'result';
  plots?: Record<string, Float64Array>;
  graphics?: Graphics;
  /** Short status text shown after the legend title (e.g. "F: file 118/120"). */
  info?: string;
}

export function isIndicatorResult(o: ComputeOutput): o is IndicatorResult {
  return (o as IndicatorResult).kind === 'result' && !((o as Record<string, unknown>).kind instanceof Float64Array);
}

export interface ComputeContext {
  symbol: string;
  /** Timeframe of `bars` (the chart's). */
  tf: Timeframe;
  /** The dataset's base timeframe (e.g. M1), null if non-standard. */
  baseTimeframe: Timeframe | null;
  /** The same dataset in another timeframe (must be >= the base timeframe). Cached by the backend. */
  getBars(tf: Timeframe): Promise<Bars>;
}

// ---------------------------------------------------------------------------
// Graphics: free-form chart objects in (time, price) coordinates.
// Times are unix seconds UTC and may fall between bars or in the future (projections).
// ---------------------------------------------------------------------------

export interface GraphicsGroupDef {
  id: string;
  title: string;
  /** Default true. */
  visible?: boolean;
}

interface GBase {
  /** GraphicsGroupDef id; items without a group are always shown (unless the indicator is hidden). */
  group?: string;
}

export type MarkerShape = 'star' | 'circle' | 'square' | 'diamond' | 'triangleUp' | 'triangleDown' | 'arrowUp' | 'arrowDown' | 'cross' | 'none';

export interface GMarker extends GBase {
  time: number;
  /** above/below the bar at `time` (uses its high/low), or at `price`. */
  position: 'above' | 'below' | 'price';
  price?: number;
  shape: MarkerShape;
  color: string;
  /** Size in px (default 10). */
  size?: number;
  text?: string;
  textColor?: string;
}

export interface GBox extends GBase {
  t1: number;
  t2: number;
  p1: number;
  p2: number;
  fill?: string;
  border?: string;
  borderWidth?: number;
  borderDash?: LineStyleName;
  /** Extend the right edge to the chart's right border. */
  extendRight?: boolean;
  text?: string;
  textColor?: string;
  textSize?: number;
  textH?: 'left' | 'center' | 'right';
  textV?: 'top' | 'middle' | 'bottom';
}

export interface GLine extends GBase {
  t1: number;
  p1: number;
  t2: number;
  p2: number;
  color: string;
  width?: number;
  dash?: LineStyleName;
  extendRight?: boolean;
  extendLeft?: boolean;
  text?: string;
  textColor?: string;
  textSize?: number;
  /** Where the text sits along the line. */
  textPos?: 'left' | 'center' | 'right';
  /** Text above (default) or below the line. */
  textSide?: 'above' | 'below';
}

/**
 * A filled area between two moving price curves (Pine `fill(plot1, plot2)`): one polygon whose top edge
 * runs left to right through (t, pTop) and whose bottom edge runs back through (t, pBot). Drawn below the
 * candles (z-order of boxes). Vertex times must be ascending.
 */
export interface GBand extends GBase {
  /** Flat vertices: t0, pTop0, pBot0, t1, pTop1, pBot1, ... (unix seconds UTC ascending; top/bottom price per vertex). */
  points: Float64Array | number[];
  /** CSS color of the fill (usually rgba). */
  fill: string;
  /** Optional outline color (the whole polygon). */
  border?: string;
  borderWidth?: number;
  /** Extend the last vertex flat to the chart's right border. */
  extendRight?: boolean;
}

export interface GLabel extends GBase {
  time: number;
  price: number;
  text: string;
  color?: string;
  bg?: string;
  size?: number;
  align?: 'left' | 'center' | 'right';
}

export interface GBarColor extends GBase {
  /** Bar open time (in the chart timeframe). */
  time: number;
  color: string;
}

export interface Graphics {
  barColors?: GBarColor[];
  markers?: GMarker[];
  boxes?: GBox[];
  bands?: GBand[];
  lines?: GLine[];
  labels?: GLabel[];
}

// ---------------------------------------------------------------------------
// Instances (persisted)
// ---------------------------------------------------------------------------

export interface PlotStyle {
  visible: boolean;
  color: string;
  negColor?: string;
  lineWidth: number;
  lineStyle: LineStyleName;
}
export interface LevelStyle {
  visible: boolean;
  value: number;
  color: string;
  lineStyle: LineStyleName;
}
export interface FillStyle {
  visible: boolean;
  color: string;
}

export interface IndicatorInstance {
  uid: string;
  defId: string;
  inputs: InputValues;
  plots: Record<string, PlotStyle>;
  levels: LevelStyle[];
  fills: Record<string, FillStyle>;
  /** Timeframes on which this indicator is NOT shown. */
  tfHidden: Timeframe[];
  /** Eye button: hidden by the user. */
  hidden: boolean;
  /** Visibility of graphics groups (GraphicsGroupDef ids); missing = the group's default. */
  groups?: Record<string, boolean>;
}
