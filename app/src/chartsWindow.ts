/** Open / focus the second window, and remember its position, size, maximized state and monitor. */
import { CHARTS_LABEL, isTauri } from './winctx';
import { pickPlacement, readChartsSession } from './chartsSession';
import type { Box, SavedRect } from './chartsSession';

const URL_PATH = `index.html?window=${CHARTS_LABEL}`;
const TITLE = 'Backtest – Charts';

let browserWin: Window | null = null;

const boxOf = (m: { position: { x: number; y: number }; size: { width: number; height: number } }): Box => ({
  x: m.position.x,
  y: m.position.y,
  w: m.size.width,
  h: m.size.height,
});

/** Open the charts window, or bring it to the front when it already exists. */
export async function openChartsWindow(opts: { focus?: boolean } = {}): Promise<void> {
  const focus = opts.focus ?? true;
  if (!isTauri()) {
    if (browserWin && !browserWin.closed) {
      if (focus) browserWin.focus();
      return;
    }
    browserWin = window.open(`${location.pathname}?window=${CHARTS_LABEL}`, 'trad-charts2');
    return;
  }
  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
  const existing = await WebviewWindow.getByLabel(CHARTS_LABEL);
  if (existing) {
    if (focus) {
      await existing.unminimize().catch(() => undefined);
      await existing.show();
      await existing.setFocus();
    }
    return;
  }
  const win = await import('@tauri-apps/api/window');
  const monitors = await win.availableMonitors().catch(() => []);
  const primary = await win.primaryMonitor().catch(() => null);
  let mainCentre: { x: number; y: number } | null = null;
  try {
    const me = win.getCurrentWindow();
    const [pos, size] = await Promise.all([me.outerPosition(), me.outerSize()]);
    mainCentre = { x: pos.x + size.width / 2, y: pos.y + size.height / 2 };
  } catch {
    /* ignore */
  }
  const place = pickPlacement(readChartsSession().win, monitors.map(boxOf), primary ? boxOf(primary) : null, mainCentre);

  const w = new WebviewWindow(CHARTS_LABEL, {
    url: URL_PATH,
    title: TITLE,
    width: 1200,
    height: 800,
    minWidth: 480,
    minHeight: 320,
    backgroundColor: '#131722',
    visible: false,
    center: !place,
  });
  await new Promise<void>((resolve, reject) => {
    void w.once('tauri://created', () => resolve());
    void w.once('tauri://error', (e) => reject(new Error(String((e as { payload?: unknown }).payload ?? 'could not create the window'))));
  });
  try {
    if (place) {
      const { PhysicalPosition, PhysicalSize } = await import('@tauri-apps/api/dpi');
      // position first (moves the window to the right monitor), then size, then position again: a DPI change
      // on the way over may have shifted it
      await w.setPosition(new PhysicalPosition(place.x, place.y));
      await w.setSize(new PhysicalSize(place.w, place.h));
      await w.setPosition(new PhysicalPosition(place.x, place.y));
      if (place.maximized) await w.maximize();
    }
  } finally {
    await w.show();
    if (focus) await w.setFocus().catch(() => undefined);
  }
}

/** The charts window's own rect (Tauri), for saving. null while minimized / fullscreen. */
export async function readOwnRect(): Promise<SavedRect | null> {
  if (!isTauri()) return null;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  const w = getCurrentWindow();
  const [maximized, minimized, fullscreen] = await Promise.all([w.isMaximized(), w.isMinimized(), w.isFullscreen()]);
  if (minimized || fullscreen) return null;
  const [pos, size] = await Promise.all([w.outerPosition(), w.outerSize()]);
  return { x: pos.x, y: pos.y, w: size.width, h: size.height, maximized };
}

/**
 * Call `onRect` (debounced) whenever the window moved / resized. While maximized only the flag changes: the
 * stored rect keeps the normal (restored) size and position.
 */
export async function trackOwnRect(onRect: (r: SavedRect) => void, previous?: SavedRect): Promise<void> {
  if (!isTauri()) return;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  const w = getCurrentWindow();
  let normal = previous;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const capture = async () => {
    try {
      const r = await readOwnRect();
      if (!r) return;
      if (r.maximized) normal = { ...(normal ?? r), maximized: true };
      else normal = r;
      onRect(normal);
    } catch {
      /* window going away */
    }
  };
  const later = () => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => void capture(), 400);
  };
  await w.onMoved(later);
  await w.onResized(later);
  void capture();
}

/** Tauri: the charts window object when it exists. */
export async function getChartsWindow(): Promise<import('@tauri-apps/api/webviewWindow').WebviewWindow | null> {
  if (!isTauri()) return null;
  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
  return WebviewWindow.getByLabel(CHARTS_LABEL);
}
