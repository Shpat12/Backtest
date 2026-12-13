/**
 * Chart settings: one typed object shared by every pane. `setSettings` applies live (panes subscribe
 * through `onSettingsChange`); `saveSettings` persists to localStorage. Pure helpers (`mergeSettings`)
 * are unit-tested.
 */
import { onExternalKey } from '../sync';
import { isModSpec } from '../modifiers';

export type BarType = 'candles' | 'hollow' | 'bars' | 'line' | 'area' | 'heikin';
export type ScaleMode = 'normal' | 'log' | 'percent' | 'indexed';
export type GridStyle = 'solid' | 'dashed' | 'dotted';

export interface ChartSettings {
  // Symbol
  barType: BarType;
  bodyOn: boolean;
  bodyUp: string;
  bodyDown: string;
  borderOn: boolean;
  borderUp: string;
  borderDown: string;
  wickOn: boolean;
  wickUp: string;
  wickDown: string;
  colorByPrevClose: boolean;
  /** Line / area color. */
  lineColor: string;
  /** 'auto' = detected from the data, else 0..8 decimals. */
  precision: 'auto' | number;
  // Status line
  showTitle: boolean;
  showOHLC: boolean;
  showChange: boolean;
  showVolume: boolean;
  // Scales
  scaleMode: ScaleMode;
  autoScale: boolean;
  scalePlacement: 'right' | 'left';
  lastPriceLabel: boolean;
  lastPriceLine: boolean;
  // Appearance
  bgType: 'solid' | 'gradient';
  bgColor: string;
  bgColor2: string;
  vGridOn: boolean;
  vGridColor: string;
  vGridStyle: GridStyle;
  hGridOn: boolean;
  hGridColor: string;
  hGridStyle: GridStyle;
  crosshairColor: string;
  crosshairStyle: GridStyle;
  crosshairMode: 'normal' | 'magnet';
  textColor: string;
  fontSize: number;
  scaleLineColor: string;
  /** Empty bars to the right of the last bar. */
  rightMargin: number;
  volume: boolean;
  // Shortcuts (see src/modifiers.ts for the accepted values)
  /** Modifier that makes a pan / zoom drive every other chart. */
  syncKey: string;
  /** Modifier held while drawing / editing a drawing to show it in all charts. */
  drawAllKey: string;
  /** Modifier held while taking a screenshot to capture only the active pane. */
  screenshotKey: string;
  /** Screenshot folder; empty = `<Pictures>/Backtest` (desktop app only). */
  screenshotFolder: string;
}

export const DEFAULT_SETTINGS: Readonly<ChartSettings> = Object.freeze({
  barType: 'candles',
  bodyOn: true,
  bodyUp: '#26a69a',
  bodyDown: '#ef5350',
  borderOn: true,
  borderUp: '#26a69a',
  borderDown: '#ef5350',
  wickOn: true,
  wickUp: '#26a69a',
  wickDown: '#ef5350',
  colorByPrevClose: false,
  lineColor: '#2962ff',
  precision: 'auto',
  showTitle: true,
  showOHLC: true,
  showChange: true,
  showVolume: true,
  scaleMode: 'normal',
  autoScale: true,
  scalePlacement: 'right',
  lastPriceLabel: true,
  lastPriceLine: true,
  bgType: 'solid',
  bgColor: '#131722',
  bgColor2: '#1e222d',
  vGridOn: true,
  vGridColor: '#1e222d',
  vGridStyle: 'solid',
  hGridOn: true,
  hGridColor: '#1e222d',
  hGridStyle: 'solid',
  crosshairColor: '#758696',
  crosshairStyle: 'dashed',
  crosshairMode: 'normal',
  textColor: '#d1d4dc',
  fontSize: 12,
  scaleLineColor: '#2a2e39',
  rightMargin: 5,
  volume: true,
  syncKey: 'capslock',
  drawAllKey: 'alt',
  screenshotKey: 'shift',
  screenshotFolder: '',
} satisfies ChartSettings);

const ENUMS: Partial<Record<keyof ChartSettings, readonly string[]>> = {
  barType: ['candles', 'hollow', 'bars', 'line', 'area', 'heikin'],
  scaleMode: ['normal', 'log', 'percent', 'indexed'],
  scalePlacement: ['right', 'left'],
  bgType: ['solid', 'gradient'],
  vGridStyle: ['solid', 'dashed', 'dotted'],
  hGridStyle: ['solid', 'dashed', 'dotted'],
  crosshairStyle: ['solid', 'dashed', 'dotted'],
  crosshairMode: ['normal', 'magnet'],
};
const RANGES: Partial<Record<keyof ChartSettings, [number, number]>> = { fontSize: [8, 24], rightMargin: [0, 200] };

/** Merge untrusted data over the defaults: unknown keys are dropped, wrongly typed / out-of-range values fall back. */
export function mergeSettings(raw: unknown): ChartSettings {
  const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== 'object') return out as unknown as ChartSettings;
  const src = raw as Record<string, unknown>;
  for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof ChartSettings)[]) {
    const v = src[k];
    const d = DEFAULT_SETTINGS[k];
    if (k === 'precision') {
      if (v === 'auto' || (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 8)) out[k] = v;
      continue;
    }
    if (k === 'syncKey' || k === 'drawAllKey' || k === 'screenshotKey') {
      if (isModSpec(v)) out[k] = v;
      continue;
    }
    if (typeof v !== typeof d) continue;
    if (typeof v === 'number') {
      const r = RANGES[k];
      if (!Number.isFinite(v) || (r && (v < r[0] || v > r[1]))) continue;
    }
    if (typeof v === 'string' && ENUMS[k] && !ENUMS[k]!.includes(v)) continue;
    if (typeof v === 'string' && !ENUMS[k] && v.length === 0) continue;
    out[k] = v;
  }
  return out as unknown as ChartSettings;
}

export const SETTINGS_KEY = 'trad.chartSettings.v1';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadSettings(storage: StorageLike | null = defaultStorage()): ChartSettings {
  try {
    const s = storage?.getItem(SETTINGS_KEY);
    return mergeSettings(s ? JSON.parse(s) : null);
  } catch {
    return mergeSettings(null);
  }
}

export function saveSettings(s: ChartSettings, storage: StorageLike | null = defaultStorage()): void {
  try {
    storage?.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

let current: ChartSettings = loadSettings();
const listeners = new Set<(s: ChartSettings) => void>();

export function getSettings(): ChartSettings {
  return current;
}

/** Apply settings to every pane (live). Pass `persist: true` to also save them. */
export function setSettings(s: Partial<ChartSettings>, opts: { persist?: boolean } = {}): ChartSettings {
  current = mergeSettings({ ...current, ...s });
  if (opts.persist) saveSettings(current);
  for (const cb of [...listeners]) cb(current);
  return current;
}

export function resetSettings(opts: { persist?: boolean } = {}): ChartSettings {
  return setSettings({ ...DEFAULT_SETTINGS }, opts);
}

export function onSettingsChange(cb: (s: ChartSettings) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

// another window saved the settings: adopt them live (never written back, so no echo)
onExternalKey((key) => {
  if (key !== null && key !== SETTINGS_KEY) return;
  const next = loadSettings();
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  for (const cb of [...listeners]) cb(current);
});
