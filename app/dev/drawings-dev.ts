import { CandlestickSeries, ColorType, HistogramSeries, createChart, type UTCTimestamp } from 'lightweight-charts';
import type { Bars, ChartPaneHandle, Timeframe } from '../src/types';
import { createDrawingSystem } from '../src/drawings';

const SYMBOL = 'SYN';
const M15 = 900;
const H4 = 14400;

function makeBars(n: number): Bars {
  const time = new Float64Array(n);
  const open = new Float64Array(n);
  const high = new Float64Array(n);
  const low = new Float64Array(n);
  const close = new Float64Array(n);
  const volume = new Float64Array(n);
  let seed = 12345;
  const rnd = (): number => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  let p = 1.08;
  let t = 1_700_000_100 - (1_700_000_100 % M15);
  for (let i = 0; i < n; i++) {
    time[i] = t;
    open[i] = p;
    const c = p + (rnd() - 0.5) * 0.0016;
    close[i] = c;
    high[i] = Math.max(p, c) + rnd() * 0.0006;
    low[i] = Math.min(p, c) - rnd() * 0.0006;
    volume[i] = 100 + rnd() * 50;
    p = c;
    t += M15;
  }
  return { count: n, time, open, high, low, close, volume };
}

function resample(b: Bars, sec: number): Bars {
  const time: number[] = [], open: number[] = [], high: number[] = [], low: number[] = [], close: number[] = [], volume: number[] = [];
  let cur = -1;
  for (let i = 0; i < b.count; i++) {
    const k = Math.floor(b.time[i] / sec) * sec;
    if (k !== cur) {
      cur = k;
      time.push(k); open.push(b.open[i]); high.push(b.high[i]); low.push(b.low[i]); close.push(b.close[i]); volume.push(b.volume[i]);
    } else {
      const j = time.length - 1;
      high[j] = Math.max(high[j], b.high[i]);
      low[j] = Math.min(low[j], b.low[i]);
      close[j] = b.close[i];
      volume[j] += b.volume[i];
    }
  }
  return {
    count: time.length,
    time: Float64Array.from(time), open: Float64Array.from(open), high: Float64Array.from(high),
    low: Float64Array.from(low), close: Float64Array.from(close), volume: Float64Array.from(volume),
  };
}

let activePane: ChartPaneHandle | null = null;

/** A zero-copy window [from, to) of the bars (like the app's sliding window for big datasets). */
function windowOf(b: Bars, from: number, to: number): Bars {
  return {
    count: to - from,
    time: b.time.subarray(from, to),
    open: b.open.subarray(from, to),
    high: b.high.subarray(from, to),
    low: b.low.subarray(from, to),
    close: b.close.subarray(from, to),
    volume: b.volume.subarray(from, to),
  };
}

function makePane(id: string, el: HTMLElement, tf: Timeframe, all: Bars, winStart: number, visibleBars: number): ChartPaneHandle {
  const bars = winStart > 0 ? windowOf(all, winStart, all.count) : all;
  const container = document.createElement('div');
  container.style.cssText = 'position:absolute;inset:0';
  el.appendChild(container);
  const chart = createChart(container, {
    autoSize: true,
    layout: { background: { type: ColorType.Solid, color: '#131722' }, textColor: '#d1d4dc', attributionLogo: false },
    grid: { vertLines: { color: '#1e222d' }, horzLines: { color: '#1e222d' } },
    rightPriceScale: { borderColor: '#2a2e39' },
    timeScale: { borderColor: '#2a2e39', timeVisible: true, rightOffset: 10 },
    crosshair: { mode: 0 },
  });
  const series = chart.addSeries(CandlestickSeries, {
    priceFormat: { type: 'price', precision: 5, minMove: 0.00001 },
    upColor: '#26a69a', downColor: '#ef5350', borderVisible: false, wickUpColor: '#26a69a', wickDownColor: '#ef5350',
  });
  const data = new Array(bars.count);
  const vol = new Array(bars.count);
  for (let i = 0; i < bars.count; i++) {
    const t = bars.time[i] as UTCTimestamp;
    data[i] = { time: t, open: bars.open[i], high: bars.high[i], low: bars.low[i], close: bars.close[i] };
    vol[i] = { time: t, value: bars.volume[i], color: bars.close[i] >= bars.open[i] ? '#26a69a88' : '#ef535088' };
  }
  series.setData(data);
  // volume histogram in its own pane (index 1): drawings must stay out of it
  const volSeries = chart.addSeries(HistogramSeries, { priceFormat: { type: 'volume' } }, 1);
  volSeries.setData(vol);
  chart.panes()[1]?.setHeight(80);
  chart.timeScale().setVisibleLogicalRange({ from: bars.count - visibleBars, to: bars.count + 8 });
  const cbs = new Set<() => void>();
  const pane: ChartPaneHandle = {
    id, container, chart, series,
    symbol: () => SYMBOL,
    datasetId: () => SYMBOL,
    timeframe: () => tf,
    bars: () => bars,
    allBars: () => all,
    windowStart: () => winStart,
    onDataChanged: (cb) => { cbs.add(cb); return () => cbs.delete(cb); },
    isActive: () => activePane === pane,
  };
  container.addEventListener('pointerdown', () => { activePane = pane; }, true);
  return pane;
}

// optional seeding for perf tests: ?seed=100&avwap=10
const qs = new URLSearchParams(location.search);
const seedN = Number(qs.get('seed') ?? 0);
const avwapN = Number(qs.get('avwap') ?? 0);
const m15 = makeBars(20000);
const h4 = resample(m15, H4);
if (seedN > 0) {
  const types = ['trendline', 'ray', 'extended', 'hline', 'vline', 'rect', 'fib', 'gannbox', 'long', 'short'];
  const t0 = m15.time[m15.count - 600];
  const list: unknown[] = [];
  for (let i = 0; i < seedN; i++) {
    const type = types[i % types.length];
    const ta = t0 + ((i * 37) % 500) * M15;
    const tb = ta + (20 + (i % 60)) * M15;
    const pa = 1.07 + ((i * 13) % 100) * 0.0004;
    const pb = pa + (((i * 7) % 40) - 20) * 0.0004;
    const pts = type === 'hline' || type === 'vline' ? [{ time: ta, price: pa }]
      : type === 'long' || type === 'short' ? [{ time: ta, price: pa }, { time: tb, price: pa + (type === 'long' ? 0.008 : -0.008) }, { time: tb, price: pa + (type === 'long' ? -0.004 : 0.004) }]
      : [{ time: ta, price: pa }, { time: tb, price: pb }];
    // old-format styles on purpose: they go through the migration path
    list.push({
      id: 'seed' + i, symbol: SYMBOL, type, points: pts,
      style: { color: '#2962ff', width: 1, dash: 'solid', ...(type === 'rect' ? { fill: 'rgba(41,98,255,0.15)' } : {}) },
    });
  }
  for (let i = 0; i < avwapN; i++) {
    list.push({
      id: 'vw' + i, symbol: SYMBOL, type: 'avwap', v: 2,
      points: [{ time: m15.time[m15.count - 5000 + i * 300], price: 1.08 }],
      style: { color: i % 2 ? '#ff9800' : '#2962ff', width: 1, dash: 'solid', vwap: { source: 'hlc3', bands: i % 2 === 0, mults: [1, 2, 3] } },
    });
  }
  localStorage.setItem('trad.drawings.v1.' + SYMBOL, JSON.stringify(list));
}

let indHidden = false;
const toolbarEl = document.getElementById('tb')!;
const drawings = createDrawingSystem({ toolbarEl, indicators: { setHidden: (h) => { indHidden = h; }, isHidden: () => indHidden } });
const p1 = makePane('p1', document.getElementById('p1')!, 'M15', m15, 0, 300);
// p2 shows a window of the data (starts at index 100), like the app does for huge datasets
const p2 = makePane('p2', document.getElementById('p2')!, 'H4', h4, 100, 90);
activePane = p1;
drawings.attach(p1);
drawings.attach(p2);

(window as unknown as Record<string, unknown>).__dev = { drawings, p1, p2, m15, h4 };
