/** Pane navigation for indicators: center the chart on a time keeping the zoom (re-centers the pane's sliding data window when needed). */
import type { ChartPaneHandle } from '../../types';

interface PaneExt {
  info?: unknown;
  show?: (info: unknown, tf: string, view?: { t: number; off: number; bars: number }) => Promise<unknown>;
}

/** Index of the last bar with time <= t (-1 if none). */
function floorIdx(time: Float64Array, n: number, t: number): number {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (time[m] <= t) lo = m + 1;
    else hi = m;
  }
  return lo - 1;
}

/** Time at the center of the visible range (unix seconds), or null while empty. */
export function visibleCenterTime(pane: ChartPaneHandle): number | null {
  const all = pane.allBars();
  const r = pane.chart.timeScale().getVisibleLogicalRange();
  if (!all || all.count === 0 || !r) return null;
  const c = pane.windowStart() + (r.from + r.to) / 2;
  const i = Math.min(all.count - 1, Math.max(0, Math.round(c)));
  return all.time[i];
}

/** Center the chart on time `t`, keeping the number of visible bars. */
export function centerOnTime(pane: ChartPaneHandle, t: number): void {
  const all = pane.allBars();
  const win = pane.bars();
  const r = pane.chart.timeScale().getVisibleLogicalRange();
  if (!all || !win || !r || all.count === 0) return;
  const w = r.to - r.from;
  const idx = Math.max(0, floorIdx(all.time, all.count, t));
  const gFrom = idx - w / 2;
  const gTo = idx + w / 2;
  const ws = pane.windowStart();
  const margin = Math.min(w, 50);
  const inWindow = gFrom - ws >= margin && gTo - ws <= win.count - margin;
  const ext = pane as unknown as PaneExt;
  if (!inWindow && ext.show && ext.info) {
    void ext.show(ext.info, pane.timeframe(), { t: all.time[idx], off: 0, bars: w });
    return;
  }
  pane.chart.timeScale().setVisibleLogicalRange({ from: gFrom - ws, to: gTo - ws });
}
