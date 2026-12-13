/**
 * Drawing model: factory defaults, user templates ("Save as default"), validation and migration of
 * drawings saved in the old (v1, plain style) format.
 */
import type { Drawing, DrawingStyle, DrawingText, DrawingToolType, ExtendMode, PositionParams } from '../types';
import { TIMEFRAMES } from '../types';
import { defaultFibStyle } from './fib';
import { defaultGannStyle } from './gann';
import { DEFAULT_POSITION } from './position';

export const TOOL_TYPES: readonly DrawingToolType[] = [
  'trendline',
  'ray',
  'extended',
  'hline',
  'vline',
  'rect',
  'fib',
  'gannbox',
  'long',
  'short',
  'avwap',
  'brush',
];

export const TOOL_NAMES: Record<DrawingToolType, string> = {
  trendline: 'Trendline',
  ray: 'Ray',
  extended: 'Extended line',
  hline: 'Horizontal line',
  vline: 'Vertical line',
  rect: 'Rectangle',
  fib: 'Fib retracement',
  gannbox: 'Gann box',
  long: 'Long position',
  short: 'Short position',
  avwap: 'Anchored VWAP',
  brush: 'Brush',
};

export function pointCount(type: DrawingToolType): 1 | 2 | 3 {
  switch (type) {
    case 'hline':
    case 'vline':
    case 'avwap':
      return 1;
    case 'long':
    case 'short':
      return 3;
    default:
      return 2;
  }
}

/** Number of points the user clicks to create the tool (position tools and AVWAP: one click). */
export function clickCount(type: DrawingToolType): 1 | 2 {
  return pointCount(type) === 2 ? 2 : 1;
}

export function defaultExtend(type: DrawingToolType): ExtendMode {
  return type === 'ray' ? 'right' : type === 'extended' ? 'both' : 'none';
}

export function defaultText(): DrawingText {
  return { text: '', color: '#d1d4dc', size: 14, bold: false, italic: false, h: 'center', v: 'top' };
}

export function factoryStyle(type: DrawingToolType): DrawingStyle {
  switch (type) {
    case 'rect':
      return {
        color: '#2962ff',
        width: 2,
        dash: 'solid',
        fill: 'rgba(41,98,255,0.15)',
        fillOn: true,
        extend: 'none',
        middleLine: { on: false, color: '#2962ff', width: 1, dash: 'dashed' },
        text: defaultText(),
      };
    case 'fib':
      return { color: '#787b86', width: 1, dash: 'dashed', extend: 'none', fib: defaultFibStyle() };
    case 'gannbox':
      return { color: '#787b86', width: 1, dash: 'solid', gann: defaultGannStyle() };
    case 'hline':
    case 'vline':
      return { color: '#2962ff', width: 2, dash: 'solid', showLabel: true, text: defaultText() };
    case 'long':
    case 'short':
      return {
        color: '#787b86',
        width: 1,
        dash: 'solid',
        profitColor: '#089981',
        stopColor: '#f23645',
        textColor: '#ffffff',
        showStats: true,
      };
    case 'brush':
      return { color: '#f23645', width: 3, dash: 'solid', opacity: 1 };
    case 'avwap':
      return { color: '#2962ff', width: 2, dash: 'solid', vwap: { source: 'hlc3', bands: false, mults: [1, 2, 3] } };
    default:
      return {
        color: '#2962ff',
        width: 2,
        dash: 'solid',
        extend: defaultExtend(type),
        showLabel: false,
        middlePoint: false,
        text: defaultText(),
      };
  }
}

export function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** Recursively copy missing keys from `defaults` into `target` (objects merge; arrays are kept, padded for fib levels). */
export function fillDefaults(target: Record<string, unknown>, defaults: Record<string, unknown>): void {
  for (const k of Object.keys(defaults)) {
    const dv = defaults[k];
    const tv = target[k];
    if (tv === undefined || tv === null) {
      target[k] = clone(dv);
    } else if (dv && typeof dv === 'object' && !Array.isArray(dv) && typeof tv === 'object' && !Array.isArray(tv)) {
      fillDefaults(tv as Record<string, unknown>, dv as Record<string, unknown>);
    } else if ((k === 'levels' || k === 'priceLevels' || k === 'timeLevels') && Array.isArray(dv) && Array.isArray(tv) && tv.length < dv.length) {
      for (let i = tv.length; i < dv.length; i++) tv.push(clone(dv[i]));
    }
  }
}

// ---- templates ---------------------------------------------------------------------------------

const TPL_PREFIX = 'trad.drawings.tpl.';

interface Template {
  style: DrawingStyle;
  position?: PositionParams;
}

function storage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadTemplate(type: DrawingToolType): Template | null {
  try {
    const raw = storage()?.getItem(TPL_PREFIX + type);
    if (!raw) return null;
    const t = JSON.parse(raw) as Template;
    return t && t.style ? t : null;
  } catch {
    return null;
  }
}

export function hasTemplate(type: DrawingToolType): boolean {
  return loadTemplate(type) !== null;
}

export function saveTemplate(d: Drawing): void {
  const style = clone(d.style);
  if (style.text) style.text.text = '';
  const t: Template = { style };
  if (d.position) t.position = clone(d.position);
  try {
    storage()?.setItem(TPL_PREFIX + d.type, JSON.stringify(t));
  } catch {
    /* ignore */
  }
}

export function resetTemplate(type: DrawingToolType): void {
  try {
    storage()?.removeItem(TPL_PREFIX + type);
  } catch {
    /* ignore */
  }
}

/** Style for a new drawing of this type: the saved default if any, else factory. */
export function defaultStyle(type: DrawingToolType): DrawingStyle {
  const base = factoryStyle(type);
  const t = loadTemplate(type);
  if (!t) return base;
  const s = clone(t.style);
  fillDefaults(s as unknown as Record<string, unknown>, base as unknown as Record<string, unknown>);
  return s;
}

export function defaultPosition(type: DrawingToolType): PositionParams | undefined {
  if (type !== 'long' && type !== 'short') return undefined;
  const t = loadTemplate(type);
  return { ...DEFAULT_POSITION, ...(t?.position ?? {}) };
}

/** Apply the default (template or factory) of the drawing's type onto it, keeping text content, points and visibility. */
export function applyDefault(d: Drawing, factory: boolean): void {
  const text = d.style.text?.text;
  d.style = factory ? factoryStyle(d.type) : defaultStyle(d.type);
  if (text !== undefined && d.style.text) d.style.text.text = text;
  if (d.type === 'long' || d.type === 'short') d.position = factory ? { ...DEFAULT_POSITION } : defaultPosition(d.type);
}

// ---- validation / migration ------------------------------------------------------------------------

const TYPE_SET = new Set<string>(TOOL_TYPES);
const TF_SET = new Set<string>(TIMEFRAMES);

/**
 * Validate a stored drawing and fill in everything missing (old drawings only have color/width/dash/fill).
 * Returns false if it is unusable. Mutates `x`.
 */
export function normalizeDrawing(x: Drawing, symbol: string): boolean {
  if (!x || typeof x.id !== 'string' || !TYPE_SET.has(x.type) || !Array.isArray(x.points) || !x.style || typeof x.style !== 'object') return false;
  if (x.points.length < pointCount(x.type)) return false;
  for (const p of x.points) if (!Number.isFinite(p?.time) || !Number.isFinite(p?.price)) return false;
  x.symbol = symbol;
  if (x.v !== 2) {
    // legacy: fib trend line was always dashed
    if (x.type === 'fib' && !x.style.fib) x.style.dash = 'dashed';
    // legacy rect: the fill color/alpha is kept, the background was always on
    if (x.type === 'rect' && !x.style.fill) x.style.fillOn = false;
  }
  fillDefaults(x.style as unknown as Record<string, unknown>, factoryStyle(x.type) as unknown as Record<string, unknown>);
  if (!x.style.color) x.style.color = factoryStyle(x.type).color;
  if (x.type === 'long' || x.type === 'short') {
    x.position = { ...DEFAULT_POSITION, ...(x.position ?? {}) };
  } else {
    delete x.position;
  }
  if (x.hiddenTfs) x.hiddenTfs = Array.isArray(x.hiddenTfs) ? x.hiddenTfs.filter((t) => TF_SET.has(t)) : undefined;
  if (x.hiddenTfs && x.hiddenTfs.length === 0) delete x.hiddenTfs;
  // ownership: no (valid) owner = legacy / global drawing
  if (typeof x.owner !== 'string' || x.owner.length === 0) delete x.owner;
  if (x.allCharts !== true || !x.owner) delete x.allCharts;
  x.v = 2;
  return true;
}

/** Does the drawing show in pane `paneId`? Legacy drawings (no owner) and "all charts" drawings show everywhere. */
export function drawingVisibleIn(d: Pick<Drawing, 'owner' | 'allCharts'>, paneId: string): boolean {
  return !d.owner || d.allCharts === true || d.owner === paneId;
}

/** Shown in every chart? (legacy drawings without an owner count as global) */
export function isGlobalDrawing(d: Pick<Drawing, 'owner' | 'allCharts'>): boolean {
  return !d.owner || d.allCharts === true;
}

/** Make the drawing global / pane-local. Local needs an owner: legacy drawings become owned by `paneId`. */
export function setDrawingGlobal(d: Drawing, global: boolean, paneId: string): void {
  if (global) {
    if (d.owner) d.allCharts = true;
    return;
  }
  if (!d.owner) d.owner = paneId;
  delete d.allCharts;
}
