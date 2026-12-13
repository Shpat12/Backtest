/** Session of the second (charts) window: `trad.session.charts2.v1`. Separate from the main window's session. */
import { LAYOUT_PANES } from './chart/Layout';
import type { LayoutKind } from './chart/Layout';
import type { PaneView } from './chart/ChartPane';
import { TIMEFRAMES } from './types';
import type { Timeframe } from './types';
import { CHARTS_LABEL, SESSION_KEYS } from './winctx';

export const CHARTS_SESSION_KEY = SESSION_KEYS[CHARTS_LABEL];

export interface SavedRect {
  /** Physical pixels of the virtual desktop (outer position / size, not maximized). */
  x: number;
  y: number;
  w: number;
  h: number;
  maximized: boolean;
}
export interface ChartsPaneRec {
  path: string | null;
  tf: Timeframe;
  view?: PaneView;
}
export interface ChartsSession {
  v: 1;
  /** The window was open when the app closed (it is reopened at startup). */
  open: boolean;
  layout: LayoutKind;
  active: number;
  panes: ChartsPaneRec[];
  win?: SavedRect;
}

export function emptyChartsSession(): ChartsSession {
  return { v: 1, open: false, layout: '2', active: 0, panes: [] };
}

const num = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

export function parseChartsSession(raw: string | null): ChartsSession {
  const out = emptyChartsSession();
  if (!raw) return out;
  try {
    const s = JSON.parse(raw) as Partial<ChartsSession>;
    out.open = s.open === true;
    if (s.layout && s.layout in LAYOUT_PANES && s.layout !== '4') out.layout = s.layout;
    if (num(s.active)) out.active = s.active;
    if (Array.isArray(s.panes)) {
      out.panes = s.panes.map((p) => ({
        path: p && typeof p.path === 'string' ? p.path : null,
        tf: p && TIMEFRAMES.includes(p.tf) ? p.tf : 'M15',
        view: p?.view && num(p.view.t) && num(p.view.off) && num(p.view.bars) ? p.view : undefined,
      }));
    }
    const w = s.win;
    if (w && num(w.x) && num(w.y) && num(w.w) && num(w.h) && w.w >= 200 && w.h >= 150) {
      out.win = { x: Math.round(w.x), y: Math.round(w.y), w: Math.round(w.w), h: Math.round(w.h), maximized: w.maximized === true };
    }
  } catch {
    /* corrupt: start fresh */
  }
  return out;
}

export function readChartsSession(): ChartsSession {
  try {
    return parseChartsSession(localStorage.getItem(CHARTS_SESSION_KEY));
  } catch {
    return emptyChartsSession();
  }
}

// ------------------------------------------------------------------------------------ placement
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Placement extends Box {
  maximized: boolean;
}

const contains = (m: Box, px: number, py: number) => px >= m.x && px < m.x + m.w && py >= m.y && py < m.y + m.h;

/**
 * Where to put the charts window at (re)open. All values are physical pixels of the virtual desktop.
 *  - saved rect whose centre is on a connected monitor: restored as is (size capped to that monitor);
 *  - saved rect but its monitor is gone: centred on the primary monitor;
 *  - nothing saved: centred (90 %) on a monitor other than the one `mainCentre` is on, else on the primary one.
 * Returns null when no monitor is known (let the OS place the window).
 */
export function pickPlacement(saved: SavedRect | undefined, monitors: Box[], primary: Box | null, mainCentre: { x: number; y: number } | null): Placement | null {
  const mons = monitors.length ? monitors : primary ? [primary] : [];
  if (mons.length === 0) return null;
  const centreIn = (m: Box, w: number, h: number): Box => ({ x: Math.round(m.x + (m.w - w) / 2), y: Math.round(m.y + (m.h - h) / 2), w, h });
  if (saved) {
    const cx = saved.x + saved.w / 2;
    const cy = saved.y + saved.h / 2;
    // the title bar must be reachable: test the top-centre point too
    const m = mons.find((mm) => contains(mm, cx, cy) && contains(mm, cx, saved.y + 10));
    if (m) {
      const w = Math.min(saved.w, m.w);
      const h = Math.min(saved.h, m.h);
      const x = Math.min(Math.max(saved.x, m.x), m.x + m.w - w);
      const y = Math.min(Math.max(saved.y, m.y), m.y + m.h - h);
      return { x, y, w, h, maximized: saved.maximized };
    }
    const p = primary ?? mons[0];
    const r = centreIn(p, Math.min(saved.w, p.w), Math.min(saved.h, p.h));
    return { ...r, maximized: saved.maximized };
  }
  const other = mainCentre ? mons.find((m) => !contains(m, mainCentre.x, mainCentre.y)) : undefined;
  const m = other ?? primary ?? mons[0];
  return { ...centreIn(m, Math.round(m.w * 0.9), Math.round(m.h * 0.9)), maximized: false };
}
