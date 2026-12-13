/**
 * Dev-only stress indicator (registered only with ?devind=1): ~200k random boxes / lines / markers /
 * labels plus bar colors spread over the data, and a few deterministic "calibration" objects at the
 * end (also published on globalThis.__devindCalib) used by the rendering probes.
 */
import type { Bars } from '../types';
import { typicalSpacing } from '../drawings/coords';
import type { GBarColor, GBox, GLabel, GLine, GMarker, IndicatorDef, IndicatorResult, MarkerShape } from './types';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FILLS = ['rgba(41,98,255,0.25)', 'rgba(242,54,69,0.25)', 'rgba(8,153,129,0.25)', 'rgba(255,152,0,0.25)', 'rgba(156,39,176,0.25)'];
const BORDERS = ['#2962ff', '#f23645', '#089981', '#ff9800', '#9c27b0'];
const SHAPES: MarkerShape[] = ['star', 'circle', 'square', 'diamond', 'triangleUp', 'triangleDown', 'arrowUp', 'arrowDown', 'cross'];

export const demoIndicator: IndicatorDef = {
  id: 'dev-gfx-demo',
  name: 'Graphics stress test (dev)',
  shortName: 'GFX demo',
  group: 'Dev',
  overlay: true,
  inputs: [{ id: 'count', label: 'Objects', type: 'int', default: 200000, min: 1000, max: 2_000_000, inTitle: true }],
  plots: [],
  graphicsGroups: [
    { id: 'boxes', title: 'Boxes' },
    { id: 'lines', title: 'Lines' },
    { id: 'markers', title: 'Markers' },
    { id: 'labels', title: 'Labels' },
    { id: 'bars', title: 'Bar colors' },
    { id: 'calib', title: 'Calibration objects' },
  ],
  compute(bars: Bars, inputs): IndicatorResult {
    const n = bars.count;
    const total = Number(inputs.count);
    const r = rng(12345);
    const sp = typicalSpacing(bars.time, n);
    let range = 0;
    const sample = Math.min(n, 2000);
    for (let k = 0; k < sample; k++) {
      const i = Math.floor((k * n) / sample);
      range += bars.high[i] - bars.low[i];
    }
    range = Math.max(range / sample, 1e-9);
    const tAt = (i: number) => (i < n ? bars.time[i] : bars.time[n - 1] + (i - n + 1) * sp);
    const boxes: GBox[] = [];
    const lines: GLine[] = [];
    const markers: GMarker[] = [];
    const labels: GLabel[] = [];
    const barColors: GBarColor[] = [];
    const nb = Math.floor(total * 0.35);
    const nl = Math.floor(total * 0.3);
    const nm = Math.floor(total * 0.25);
    const nt = Math.floor(total * 0.05);
    for (let k = 0; k < nb; k++) {
      const i = Math.floor(r() * n);
      const len = 1 + Math.floor(r() * r() * 400);
      const c = Math.floor(r() * FILLS.length);
      const p = bars.close[i] + (r() - 0.5) * range * 6;
      const h = range * (0.3 + r() * 3);
      const ext = r() < 0.02;
      boxes.push({
        t1: bars.time[i], t2: tAt(i + len), p1: p, p2: p + h, fill: FILLS[c], border: BORDERS[c], extendRight: ext, group: 'boxes',
        ...(r() < 0.05 ? { text: 'FVG', textColor: '#ffffff', textH: 'left' as const, textV: 'top' as const } : {}),
      });
    }
    for (let k = 0; k < nl; k++) {
      const i = Math.floor(r() * n);
      const len = 1 + Math.floor(r() * r() * 300);
      const p = bars.close[i] + (r() - 0.5) * range * 6;
      const flat = r() < 0.6;
      lines.push({
        t1: bars.time[i], p1: p, t2: tAt(i + len), p2: flat ? p : p + (r() - 0.5) * range * 2,
        color: BORDERS[Math.floor(r() * BORDERS.length)], width: r() < 0.2 ? 2 : 1, dash: r() < 0.3 ? 'dashed' : 'solid', extendRight: r() < 0.02, group: 'lines',
        ...(r() < 0.05 ? { text: '0.618', textPos: 'right' as const } : {}),
      });
    }
    for (let k = 0; k < nm; k++) {
      const i = Math.floor(r() * n);
      markers.push({
        time: bars.time[i], position: r() < 0.5 ? 'above' : 'below', shape: SHAPES[Math.floor(r() * SHAPES.length)], color: BORDERS[Math.floor(r() * BORDERS.length)],
        group: 'markers', ...(r() < 0.05 ? { text: 'V1' } : {}),
      });
    }
    for (let k = 0; k < nt; k++) {
      const i = Math.floor(r() * n);
      labels.push({ time: bars.time[i], price: bars.close[i] + (r() - 0.5) * range * 4, text: 'L' + (k % 100), bg: 'rgba(30,34,45,0.85)', group: 'labels' });
    }
    const nbc = Math.min(n, Math.floor(n / 40), 30000);
    for (let k = 0; k < nbc; k++) {
      barColors.push({ time: bars.time[Math.floor(r() * n)], color: r() < 0.5 ? '#ffeb3b' : '#e040fb', group: 'bars' });
    }
    // calibration objects around the last bar
    const last = n - 1;
    const lo = bars.close[last] - range * 2;
    const hi = bars.close[last] + range * 2;
    const calib = {
      boxT1: bars.time[Math.max(0, last - 5)], boxT2: tAt(last + 20), boxP1: lo, boxP2: hi,
      lineT1: tAt(last + 3), lineT2: tAt(last + 15), lineP: hi + range, markerTime: bars.time[last],
      colorLast: bars.time[last], colorPrev: bars.time[Math.max(0, last - 1)], spacing: sp,
    };
    (globalThis as unknown as Record<string, unknown>).__devindCalib = calib;
    boxes.push({ t1: calib.boxT1, t2: calib.boxT2, p1: lo, p2: hi, fill: '#ff00ff', group: 'calib', text: 'ZONE\nline2', textColor: '#000', textH: 'left', textV: 'top' });
    lines.push({ t1: calib.lineT1, p1: calib.lineP, t2: calib.lineT2, p2: calib.lineP, color: '#00ffff', width: 3, group: 'calib', text: 'CAL', textPos: 'center' });
    markers.push({ time: calib.markerTime, position: 'above', shape: 'star', color: '#ffff00', size: 16, text: '★', group: 'calib' });
    markers.push({ time: tAt(last - 3), position: 'below', shape: 'none', color: '#00e5ff', text: 'V2\u2193', group: 'calib' });
    labels.push({ time: tAt(last + 8), price: lo - range, text: 'FUTURE\nP=62%\nbuy zone', bg: '#ff0000', color: '#ffffff', group: 'calib' });
    barColors.push({ time: calib.colorLast, color: '#00ff00', group: 'calib' }, { time: calib.colorPrev, color: '#ff8800', group: 'calib' });
    return { kind: 'result', graphics: { boxes, lines, markers, labels, barColors } };
  },
};
