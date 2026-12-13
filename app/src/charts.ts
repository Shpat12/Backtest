/**
 * The second window ("charts2"): charts with the same top toolbar and drawing toolbar as the main window (hideable with the
 * right-click menu "Show toolbars", persisted per window); no status bar. Datasets live in the Rust store and are opened in the main window; this window lists them
 * with `list_datasets` and refreshes whenever Rust announces `datasets-changed`. Drawings, chart settings, indicator
 * visibility, and time zone are shared with the main window through sync.ts.
 */
import './styles.css';
import { flushState, onBeforeFlush, onCloseRequest } from './persist';
import { asTauriBackend, createBackend } from './data/backend';
import { Layout } from './chart/Layout';
import type { LayoutKind } from './chart/Layout';
import type { ChartPane } from './chart/ChartPane';
import { chartsWindowTimeframes, nearestTimeframe } from './chart/tf';
import { Toolbar } from './ui/Toolbar';
import { applyToolbarsVisible, loadToolbarsVisible, saveToolbarsVisible } from './ui/toolbars';
import { createDrawingSystem } from './drawings';
import { createIndicatorSystem } from './indicators';
import { getSettings, onSettingsChange, setSettings } from './chart/settings';
import { openChartSettings } from './ui/ChartSettingsDialog';
import { showContextMenu } from './ui/ContextMenu';
import { installScreenshotBridge, isScreenshotShortcut, takeScreenshot } from './screenshot';
import { showToast } from './ui/toast';
import { installReplay } from './replay';
import { createCrosshairBridge } from './crosshairBridge';
import { emitAppEvent, onAppEvent } from './sync';
import { createViewSync } from './viewSync';
import { CHARTS_SESSION_KEY, readChartsSession } from './chartsSession';
import type { ChartsPaneRec, ChartsSession, SavedRect } from './chartsSession';
import { trackOwnRect } from './chartsWindow';
import { CHARTS_LABEL, isTauri, paneIdFor } from './winctx';
import type { DatasetInfo } from './types';

document.body.classList.add('charts-win');
document.title = 'Backtest – Charts';

const session: ChartsSession = readChartsSession();
const backend = createBackend();
const tauri = asTauriBackend(backend);
const indicators = createIndicatorSystem({ backend });
const drawings = createDrawingSystem({ toolbarEl: document.getElementById('drawing-toolbar')!, indicators });
const detach = new Map<ChartPane, () => void>();

/** Saved panes whose file is not open (yet): kept in the session until it appears. */
const pending = new Map<number, ChartsPaneRec>(session.panes.map((p, i) => [i, p] as const).filter(([, p]) => !!p.path));
const known = new Set<string>();
let winRect: SavedRect | undefined = session.win;
let closed = false;
let volume = getSettings().volume;

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function persist(delay = 300): void {
  if (saveTimer !== null) return;
  saveTimer = setTimeout(saveSession, delay);
}

function saveSession(): void {
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = null;
  const panes = layout.panes();
  const s: ChartsSession = {
    v: 1,
    open: !closed,
    layout: layout.layout,
    active: Math.max(0, panes.indexOf(layout.activePane())),
    panes: panes.map((p, i) => ({
      path: p.dataset()?.path ?? pending.get(i)?.path ?? null,
      tf: p.dataset() ? p.timeframe() : (pending.get(i)?.tf ?? p.timeframe()),
      view: p.dataset() ? (p.getView() ?? undefined) : pending.get(i)?.view,
    })),
    win: winRect,
  };
  try {
    localStorage.setItem(CHARTS_SESSION_KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

const toolbar = new Toolbar({
  toolbarEl: document.getElementById('toolbar')!,
  statusEl: document.getElementById('statusbar')!,
  backendKind: backend.kind,
  layout: session.layout,
  volumeVisible: volume,
  onOpen: () => void openFiles(),
  onLayout: (k) => setLayout(k),
  onVolume: (v) => setSettings({ volume: v }, { persist: true }),
  onIndicators: () => indicators.openDialog(layout.activePane()),
  onSettings: () => openChartSettings(),
  onReplay: () => replay.toggle(),
  onJournal: () => replay.openJournal(),
  onScreenshot: () => void takeScreenshot(layout.panes(), layout.activePane()),
});

installScreenshotBridge(() => layout.panes());

window.addEventListener('keydown', (e) => {
  if (isScreenshotShortcut(e)) {
    e.preventDefault();
    void takeScreenshot(layout.panes(), layout.activePane());
  }
});

function toggleToolbars(): void {
  const v = !loadToolbarsVisible(CHARTS_LABEL);
  saveToolbarsVisible(CHARTS_LABEL, v);
  applyToolbarsVisible(v);
}

/** Open CSV from this window: the file goes into the shared store and shows in the active pane. */
async function openFiles(): Promise<void> {
  try {
    const infos = await backend.openFiles();
    if (infos.length === 0) return;
    if (tauri) await syncDatasets();
    else layout.refreshDatasets();
    const p = layout.activePane();
    const i = Math.max(0, layout.panes().indexOf(p));
    const tf = p.dataset() ? p.timeframe() : chartsWindowTimeframes(infos[0], layout.panes().length)[i];
    await p.show(infos[0], nearestTimeframe(infos[0].availableTimeframes, tf));
    autofill(infos[0]);
    layout.refreshDatasets();
    persist();
  } catch (e) {
    showToast(e);
  }
}

const crosshair = createCrosshairBridge(() => layout);

// "Sync all charts" across windows: listen for the main window's view-range events and send ours.
const viewSync = createViewSync(() => layout);
const layout: Layout = new Layout({
  el: document.getElementById('layout')!,
  onUserRange: viewSync,
  backend,
  volumeVisible: volume,
  paneId: (slot) => paneIdFor(CHARTS_LABEL, slot),
  onLocalCrosshair: crosshair,
  onPaneCreated: (p) => {
    const offD = drawings.attach(p);
    const offI = indicators.attach(p);
    detach.set(p, () => {
      offI();
      offD();
    });
  },
  onPaneDestroyed: (p) => {
    detach.get(p)?.();
    detach.delete(p);
  },
  onContextMenu: (p, x, y) => {
    layout.setActive(p);
    showContextMenu(x, y, [
      { label: 'Indicators…', action: () => indicators.openDialog(p) },
      { label: 'Settings…', action: () => openChartSettings() },
      { label: 'Reset chart view', action: () => p.resetView() },
      { label: `Show toolbars${loadToolbarsVisible(CHARTS_LABEL) ? '  ✓' : ''}`, action: toggleToolbars },
      ...(['2', '1', '2v', '4'] as LayoutKind[]).map((k) => ({ label: `Layout: ${LAYOUT_NAMES[k]}${layout.layout === k ? '  ✓' : ''}`, action: () => setLayout(k) })),
    ]);
  },
  // the user picked another file / timeframe in a pane: a saved-but-unopened file no longer applies to it
  onUserChange: (p) => {
    pending.delete(layout.panes().indexOf(p));
    persist();
  },
  onViewChange: () => persist(1000),
  onActiveChanged: () => persist(),
  onError: (e) => showToast(e),
});
const replay = installReplay({ backend, layout, toast: (e) => showToast(e), setToolbarOn: (on) => toolbar.setReplayOn(on) });
const LAYOUT_NAMES: Record<LayoutKind, string> = { '1': 'single chart', '2': 'two side by side', '2v': 'two stacked', '4': 'four' };

onSettingsChange((s) => {
  if (s.volume === volume) return;
  volume = s.volume;
  layout.setVolumeVisible(volume);
  toolbar.setVolume(volume);
});

function setLayout(k: LayoutKind): void {
  layout.setLayout(k);
  toolbar.setLayout(k);
  for (const i of [...pending.keys()]) if (i >= layout.panes().length) pending.delete(i);
  autofill([...backend.listDatasets()][0]);
  layout.refreshDatasets();
  persist();
}

/** Put saved panes back as soon as their file shows up in the store. */
function resolvePending(): void {
  const list = backend.listDatasets();
  for (const [i, rec] of [...pending]) {
    const info = list.find((d) => d.path === rec.path);
    const p = layout.panes()[i];
    if (!info || !p) continue;
    pending.delete(i);
    void p.show(info, rec.tf, rec.view).then(() => persist(), (e) => showToast(e));
  }
}

/** Empty panes without a saved file get `src` at the charts-window timeframes (M15 + H1 for two panes). */
function autofill(src: DatasetInfo | undefined): void {
  if (!src) return;
  const empty = layout.panes().map((p, i) => ({ p, i })).filter(({ p, i }) => !p.dataset() && !pending.has(i));
  if (empty.length === 0) return;
  const seq = chartsWindowTimeframes(src, layout.panes().length);
  for (const { p, i } of empty) void p.show(src, seq[i] ?? seq[seq.length - 1]).then(() => persist(), (e) => showToast(e));
}

let syncing = false;
let again = false;
async function syncDatasets(): Promise<void> {
  if (!tauri) return;
  if (syncing) {
    again = true;
    return;
  }
  syncing = true;
  try {
    do {
      again = false;
      const list = await tauri.syncDatasets();
      const fresh = list.filter((d) => !known.has(d.id));
      for (const d of list) known.add(d.id);
      layout.refreshDatasets();
      resolvePending();
      autofill(fresh[0]);
    } while (again);
  } catch (e) {
    showToast(e);
  } finally {
    syncing = false;
  }
}

layout.setLayout(session.layout);
const act = layout.panes()[session.active];
if (act) layout.setActive(act);

if (tauri) {
  onAppEvent('datasets-changed', () => void syncDatasets());
  void syncDatasets();
} else {
  showToast('Browser mode: data is not shared between windows. Open files in the main window of the desktop app.', { sticky: true });
}

// the main window asks us to save before it quits the app (we stay marked as "open" so we are reopened)
onAppEvent('app-closing', () => {
  saveSession();
  void flushState().finally(() => emitAppEvent('charts-saved'));
});
// the user closed this window: remember that it is closed
onCloseRequest(() => {
  closed = true;
  saveSession();
});
onBeforeFlush(saveSession);
window.addEventListener('pagehide', saveSession);
void trackOwnRect((r) => {
  winRect = r;
  persist(500);
}, session.win);

window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

saveSession(); // marks the window as open

(window as unknown as Record<string, unknown>).__trad = {
  backend,
  layout,
  drawings,
  indicators,
  replay,
  setLayout,
  isTauri: isTauri(),
  settings: { get: getSettings, set: (p: Parameters<typeof setSettings>[0], persist = false) => setSettings(p, { persist }) },
};
