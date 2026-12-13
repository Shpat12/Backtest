import type { Bars } from '../types';
import { atr, ema, highest, lowest, nan, num, rma, sma, source, stdev, trueRange, wma } from './math';
import type { IndicatorDef, InputDef, PlotDef } from './types';

const len = (def = 20, id = 'length'): InputDef => ({ id, label: 'Length', type: 'int', default: def, min: 1, max: 5000 });
const src = (def: 'close' | 'hlc3' | 'hl2' = 'close'): InputDef => ({ id: 'source', label: 'Source', type: 'source', default: def });
const line = (id: string, title: string, color: string, extra: Partial<PlotDef> = {}): PlotDef => ({
  id, title, type: 'line', color, lineWidth: 2, lineStyle: 'solid', ...extra,
});

export const BLUE = '#2962ff';
export const ORANGE = '#ff9800';
export const GREEN = '#089981';
export const RED = '#f23645';
export const PURPLE = '#9c27b0';
export const TEAL = '#26a69a';

function maDef(id: string, name: string, shortName: string, color: string, fn: (s: Float64Array, l: number, n: number) => Float64Array): IndicatorDef {
  return {
    id, name, shortName, group: 'Moving averages', overlay: true,
    inputs: [len(id === 'sma' ? 9 : 20), src()],
    plots: [line('ma', shortName, color)],
    compute: (b, i) => ({ ma: fn(source(b, String(i.source)), num(i, 'length'), b.count) }),
  };
}

export function vwma(s: ArrayLike<number>, vol: ArrayLike<number>, l: number, n: number): Float64Array {
  const sv = new Float64Array(n);
  for (let i = 0; i < n; i++) sv[i] = s[i] * vol[i];
  const a = sma(sv, l, n);
  const b = sma(vol, l, n);
  const out = nan(n);
  for (let i = 0; i < n; i++) if (b[i] !== 0) out[i] = a[i] / b[i];
  return out;
}

export function bollinger(s: ArrayLike<number>, l: number, mult: number, n: number) {
  const basis = sma(s, l, n);
  const dev = stdev(s, l, n);
  const upper = nan(n);
  const lower = nan(n);
  for (let i = 0; i < n; i++) {
    upper[i] = basis[i] + mult * dev[i];
    lower[i] = basis[i] - mult * dev[i];
  }
  return { basis, upper, lower };
}

export function rsi(s: ArrayLike<number>, l: number, n: number): Float64Array {
  const up = nan(n);
  const dn = nan(n);
  for (let i = 1; i < n; i++) {
    const d = s[i] - s[i - 1];
    up[i] = d > 0 ? d : 0;
    dn[i] = d < 0 ? -d : 0;
  }
  const u = rma(up, l, n);
  const d = rma(dn, l, n);
  const out = nan(n);
  for (let i = 0; i < n; i++) {
    if (u[i] !== u[i]) continue;
    out[i] = d[i] === 0 ? 100 : u[i] === 0 ? 0 : 100 - 100 / (1 + u[i] / d[i]);
  }
  return out;
}

export function macd(s: ArrayLike<number>, fast: number, slow: number, sig: number, n: number) {
  const f = ema(s, fast, n);
  const sl = ema(s, slow, n);
  const m = nan(n);
  for (let i = 0; i < n; i++) m[i] = f[i] - sl[i];
  const signal = ema(m, sig, n);
  const hist = nan(n);
  for (let i = 0; i < n; i++) hist[i] = m[i] - signal[i];
  return { macd: m, signal, hist };
}

export function stochastic(bars: Bars, k: number, smoothK: number, d: number) {
  const n = bars.count;
  const hh = highest(bars.high, k, n);
  const ll = lowest(bars.low, k, n);
  const raw = nan(n);
  for (let i = 0; i < n; i++) {
    const r = hh[i] - ll[i];
    raw[i] = r !== r ? NaN : r === 0 ? 0 : (100 * (bars.close[i] - ll[i])) / r;
  }
  const kk = smoothK > 1 ? sma(raw, smoothK, n) : raw;
  return { k: kk, d: sma(kk, d, n) };
}

export function adx(bars: Bars, dilen: number, adxlen: number) {
  const n = bars.count;
  const { high, low } = bars;
  const pdm = nan(n);
  const mdm = nan(n);
  for (let i = 1; i < n; i++) {
    const up = high[i] - high[i - 1];
    const down = low[i - 1] - low[i];
    pdm[i] = up > down && up > 0 ? up : 0;
    mdm[i] = down > up && down > 0 ? down : 0;
  }
  const tr = rma(trueRange(bars), dilen, n);
  const p = rma(pdm, dilen, n);
  const m = rma(mdm, dilen, n);
  const plus = nan(n);
  const minus = nan(n);
  const dx = nan(n);
  for (let i = 0; i < n; i++) {
    if (tr[i] !== tr[i] || p[i] !== p[i]) continue;
    plus[i] = (100 * p[i]) / tr[i];
    minus[i] = (100 * m[i]) / tr[i];
    const s = plus[i] + minus[i];
    dx[i] = (100 * Math.abs(plus[i] - minus[i])) / (s === 0 ? 1 : s);
  }
  return { adx: rma(dx, adxlen, n), plus, minus };
}

export function obv(bars: Bars): Float64Array {
  const n = bars.count;
  const out = new Float64Array(n);
  let acc = 0;
  for (let i = 1; i < n; i++) {
    const d = bars.close[i] - bars.close[i - 1];
    if (d > 0) acc += bars.volume[i];
    else if (d < 0) acc -= bars.volume[i];
    out[i] = acc;
  }
  return out;
}

/** Session VWAP, resetting at each UTC day. Bands = volume weighted stdev * mult. Data without any volume falls back to equal weights. */
export function vwap(bars: Bars, s: ArrayLike<number>, mult: number) {
  const n = bars.count;
  const out = nan(n);
  const up = nan(n);
  const lo = nan(n);
  let anyVol = false;
  for (let i = 0; i < n && !anyVol; i++) if (bars.volume[i] > 0) anyVol = true;
  let day = -1;
  let sv = 0, svs = 0, sw = 0; // sum(w*x), sum(w*x^2), sum(w)
  for (let i = 0; i < n; i++) {
    const d = Math.floor(bars.time[i] / 86400);
    if (d !== day) { day = d; sv = svs = sw = 0; }
    const w = anyVol ? bars.volume[i] : 1;
    const x = s[i];
    sv += w * x; svs += w * x * x; sw += w;
    if (sw > 0) {
      const v = sv / sw;
      out[i] = v;
      const variance = svs / sw - v * v;
      const dev = variance > 0 ? Math.sqrt(variance) : 0;
      up[i] = v + mult * dev;
      lo[i] = v - mult * dev;
    }
  }
  return { vwap: out, upper: up, lower: lo };
}

export function donchian(bars: Bars, l: number) {
  const n = bars.count;
  const upper = highest(bars.high, l, n);
  const lower = lowest(bars.low, l, n);
  const basis = nan(n);
  for (let i = 0; i < n; i++) basis[i] = (upper[i] + lower[i]) / 2;
  return { upper, lower, basis };
}

export const BUILTINS: IndicatorDef[] = [
  maDef('sma', 'Moving Average (Simple)', 'SMA', BLUE, sma),
  maDef('ema', 'Moving Average Exponential', 'EMA', ORANGE, ema),
  maDef('wma', 'Moving Average Weighted', 'WMA', PURPLE, wma),
  {
    id: 'vwma', name: 'Volume Weighted Moving Average', shortName: 'VWMA', group: 'Moving averages', overlay: true,
    inputs: [len(20), src()],
    plots: [line('ma', 'VWMA', '#e91e63')],
    compute: (b, i) => ({ ma: vwma(source(b, String(i.source)), b.volume, num(i, 'length'), b.count) }),
  },
  {
    id: 'bb', name: 'Bollinger Bands', shortName: 'BB', group: 'Volatility', overlay: true,
    inputs: [len(20), src(), { id: 'mult', label: 'StdDev', type: 'number', default: 2, min: 0.001, max: 50, step: 0.1 }],
    plots: [line('basis', 'Basis', ORANGE, { lineWidth: 1 }), line('upper', 'Upper', BLUE, { lineWidth: 1 }), line('lower', 'Lower', BLUE, { lineWidth: 1 })],
    fills: [{ id: 'fill', title: 'Background', from: 'upper', to: 'lower', color: 'rgba(33,150,243,0.1)' }],
    compute: (b, i) => bollinger(source(b, String(i.source)), num(i, 'length'), num(i, 'mult'), b.count),
  },
  {
    id: 'keltner', name: 'Keltner Channels', shortName: 'KC', group: 'Volatility', overlay: true,
    inputs: [len(20), src(), { id: 'atrLength', label: 'ATR length', type: 'int', default: 10, min: 1, max: 5000 }, { id: 'mult', label: 'Multiplier', type: 'number', default: 2, min: 0.001, max: 50, step: 0.1 }],
    plots: [line('basis', 'Basis', BLUE, { lineWidth: 1 }), line('upper', 'Upper', BLUE, { lineWidth: 1 }), line('lower', 'Lower', BLUE, { lineWidth: 1 })],
    fills: [{ id: 'fill', title: 'Background', from: 'upper', to: 'lower', color: 'rgba(41,98,255,0.1)' }],
    compute: (b, i) => {
      const n = b.count;
      const basis = ema(source(b, String(i.source)), num(i, 'length'), n);
      const a = atr(b, num(i, 'atrLength'));
      const m = num(i, 'mult');
      const upper = nan(n);
      const lower = nan(n);
      for (let k = 0; k < n; k++) {
        upper[k] = basis[k] + m * a[k];
        lower[k] = basis[k] - m * a[k];
      }
      return { basis, upper, lower };
    },
  },
  {
    id: 'donchian', name: 'Donchian Channels', shortName: 'DC', group: 'Volatility', overlay: true,
    inputs: [len(20)],
    plots: [line('upper', 'Upper', BLUE, { lineWidth: 1 }), line('lower', 'Lower', BLUE, { lineWidth: 1 }), line('basis', 'Basis', ORANGE, { lineWidth: 1 })],
    fills: [{ id: 'fill', title: 'Background', from: 'upper', to: 'lower', color: 'rgba(41,98,255,0.1)' }],
    compute: (b, i) => donchian(b, num(i, 'length')),
  },
  {
    id: 'vwap', name: 'VWAP (daily reset)', shortName: 'VWAP', group: 'Volume', overlay: true,
    inputs: [src('hlc3'), { id: 'mult', label: 'Bands multiplier', type: 'number', default: 1, min: 0.001, max: 50, step: 0.1 }],
    plots: [line('vwap', 'VWAP', '#2196f3'), line('upper', 'Upper band', GREEN, { lineWidth: 1, visible: false }), line('lower', 'Lower band', GREEN, { lineWidth: 1, visible: false })],
    fills: [{ id: 'fill', title: 'Bands background', from: 'upper', to: 'lower', color: 'rgba(8,153,129,0.1)' }],
    compute: (b, i) => vwap(b, source(b, String(i.source)), num(i, 'mult')),
  },
  {
    id: 'rsi', name: 'Relative Strength Index', shortName: 'RSI', group: 'Oscillators', overlay: false, format: 'percent',
    inputs: [len(14), src()],
    plots: [line('rsi', 'RSI', '#7e57c2', { lineWidth: 1 })],
    levels: [
      { value: 70, color: '#787b86', lineStyle: 'dashed' },
      { value: 50, color: 'rgba(120,123,134,0.5)', lineStyle: 'dotted', visible: false },
      { value: 30, color: '#787b86', lineStyle: 'dashed' },
    ],
    compute: (b, i) => ({ rsi: rsi(source(b, String(i.source)), num(i, 'length'), b.count) }),
  },
  {
    id: 'macd', name: 'MACD', shortName: 'MACD', group: 'Oscillators', overlay: false, format: 'price',
    inputs: [
      { id: 'fast', label: 'Fast length', type: 'int', default: 12, min: 1, max: 5000, inTitle: true },
      { id: 'slow', label: 'Slow length', type: 'int', default: 26, min: 1, max: 5000, inTitle: true },
      src(),
      { id: 'signal', label: 'Signal smoothing', type: 'int', default: 9, min: 1, max: 5000, inTitle: true },
    ],
    plots: [
      { id: 'hist', title: 'Histogram', type: 'histogram', color: '#26a69a', negColor: '#ef5350', lineWidth: 1, lineStyle: 'solid' },
      line('macd', 'MACD', BLUE, { lineWidth: 1 }),
      line('signal', 'Signal', ORANGE, { lineWidth: 1 }),
    ],
    levels: [{ value: 0, color: '#787b86', lineStyle: 'solid', visible: false }],
    compute: (b, i) => {
      const r = macd(source(b, String(i.source)), num(i, 'fast'), num(i, 'slow'), num(i, 'signal'), b.count);
      return { hist: r.hist, macd: r.macd, signal: r.signal };
    },
  },
  {
    id: 'stoch', name: 'Stochastic', shortName: 'Stoch', group: 'Oscillators', overlay: false, format: 'percent',
    inputs: [
      { id: 'k', label: '%K length', type: 'int', default: 14, min: 1, max: 5000 },
      { id: 'smoothK', label: '%K smoothing', type: 'int', default: 1, min: 1, max: 5000 },
      { id: 'd', label: '%D smoothing', type: 'int', default: 3, min: 1, max: 5000 },
    ],
    plots: [line('k', '%K', BLUE, { lineWidth: 1 }), line('d', '%D', ORANGE, { lineWidth: 1 })],
    levels: [
      { value: 80, color: '#787b86', lineStyle: 'dashed' },
      { value: 20, color: '#787b86', lineStyle: 'dashed' },
    ],
    compute: (b, i) => stochastic(b, num(i, 'k'), num(i, 'smoothK'), num(i, 'd')),
  },
  {
    id: 'atr', name: 'Average True Range', shortName: 'ATR', group: 'Volatility', overlay: false, format: 'price',
    inputs: [len(14)],
    plots: [line('atr', 'ATR', '#b71c1c', { lineWidth: 1 })],
    compute: (b, i) => ({ atr: atr(b, num(i, 'length')) }),
  },
  {
    id: 'adx', name: 'Average Directional Index (DMI)', shortName: 'ADX', group: 'Oscillators', overlay: false, format: 'percent',
    inputs: [
      { id: 'adxLength', label: 'ADX smoothing', type: 'int', default: 14, min: 1, max: 5000 },
      { id: 'diLength', label: 'DI length', type: 'int', default: 14, min: 1, max: 5000 },
    ],
    plots: [line('adx', 'ADX', RED, { lineWidth: 1 }), line('plus', '+DI', BLUE, { lineWidth: 1 }), line('minus', '-DI', ORANGE, { lineWidth: 1 })],
    compute: (b, i) => adx(b, num(i, 'diLength'), num(i, 'adxLength')),
  },
  {
    id: 'obv', name: 'On Balance Volume', shortName: 'OBV', group: 'Volume', overlay: false, format: 'volume',
    inputs: [],
    plots: [line('obv', 'OBV', '#2962ff', { lineWidth: 1 })],
    compute: (b) => ({ obv: obv(b) }),
  },
];
