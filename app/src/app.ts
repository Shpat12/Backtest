import './styles.css';
import { isTauri, onBeforeFlush, onCloseRequest } from './persist';
import { asBrowserBackend, asTauriBackend, createBackend } from './data/backend';
import { Layout, LAYOUT_PANES } from './chart/Layout';
import type { LayoutKind } from './chart/Layout';
import type { ChartPane, PaneView } from './chart/ChartPane';
import { defaultTimeframe, nearestTimeframe, paneTimeframes } from './chart/tf';
import { installScreenshotBridge, isScreenshotShortcut, takeScreenshot } from './screenshot';
import { Toolbar } from './ui/Toolbar';
import { createDrawingSystem } from './drawings';
import { createIndicatorSystem } from './indicators';
import { getSettings, onSettingsChange, setSettings } from './chart/settings';
import { openChartSettings } from './ui/ChartSettingsDialog';
import { showContextMenu } from './ui/ContextMenu';
import { installReplay } from './replay';
import { createCrosshairBridge } from './crosshairBridge';
import { createViewSync } from './viewSync';
import { emitAppEvent, onAppEvent } from './sync';
import { getChartsWindow, openChartsWindow } from './chartsWindow';
import { readChartsSession } from './chartsSession';
import { applyToolbarsVisible, loadToolbarsVisible, saveToolbarsVisible } from './ui/toolbars';
import { MAIN_LABEL, SESSION_KEYS, paneIdFor } from './winctx';
import { TIMEFRAMES } from './types';
import type { DatasetInfo, Timeframe } from './types';

const LEGACY_KEY = 'trad.state.v1';
const SESSION_KEY = SESSION_KEYS[MAIN_LABEL];
const RECENT_KEY = 'trad.recent.v1';
const MAX_RECENT = 10;
/** Layout of a new install: two charts side by side (the second window adds two more on the other monitor). */
const DEFAULT_LAYOUT: LayoutKind = '2';

interface PaneRec {
  /** Path of the file shown in the pane (null: empty pane). */
  path: string | null;
  tf: Timeframe;
  view?: PaneView;
}
interface Session {
  v: 1;
  files: { path: string; symbol: string }[];
  layout: LayoutKind;
  /** Index of the active pane. */
  active: number;
  panes: PaneRec[];
}

function loadSession(): Session {
  const empty: Session = { v: 1, files: [], layout: DEFAULT_LAYOUT, active: 0, panes: [] };
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw) {
      const s = JSON.parse(raw) as Partial<Session>;
      const num = (n: unknown) => typeof n === 'number' && Number.isFinite(n);
      return {
        v: 1,
        files: Array.isArray(s.files) ? s.files.filter((f) => f && typeof f.path === 'string') : [],
        layout: s.layout && s.layout in LAYOUT_PANES ? s.layout : DEFAULT_LAYOUT,
        active: num(s.active) ? (s.active as number) : 0,
        panes: Array.isArray(s.panes)
          ? s.panes.map((p) => ({
              path: p && typeof p.path === 'string' ? p.path : null,
              tf: p && TIMEFRAMES.includes(p.tf) ? p.tf : 'M1',
              view: p?.view && num(p.view.t) && num(p.view.off) && num(p.view.bars) ? p.view : undefined,
            }))
          : [],
      };
    }
    // older versions only stored layout + timeframes
    const old = JSON.parse(localStorage.getItem(LEGACY_KEY) ?? '{}') as { layout?: LayoutKind; tfs?: Timeframe[] };
    return {
      ...empty,
      layout: old.layout && old.layout in LAYOUT_PANES ? old.layout : DEFAULT_LAYOUT,
      panes: Array.isArray(old.tfs) ? old.tfs.filter((t) => TIMEFRAMES.includes(t)).map((tf) => ({ path: null, tf })) : [],
    };
  } catch {
    return empty;
  }
}

const session = loadSession();
const saved = { layout: session.layout, tfs: session.panes.map((p) => p.tf) };
/** True while the previous session is being reopened: nothing may overwrite the stored session meanwhile. */
let restoring = isTauri() && session.files.length > 0;
const backend = createBackend();
const browser = asBrowserBackend(backend);
const tauri = asTauriBackend(backend);
const indicators = createIndicatorSystem({ backend });
const drawings = createDrawingSystem({ toolbarEl: document.getElementById('drawing-toolbar')!, indicators });
const detach = new Map<ChartPane, () => void>();

let parseMs: number | null = null;
let renderMs: number | null = null;
let volume = getSettings().volume;

const toolbar: Toolbar = new Toolbar({
  toolbarEl: document.getElementById('toolbar')!,
  statusEl: document.getElementById('statusbar')!,
  backendKind: backend.kind,
  layout: saved.layout,
  volumeVisible: volume,
  onOpen: () => void openFiles(),
  recent: tauri
    ? {
        list: () => recentFiles(),
        onOpen: (p) => void openRecent(p),
        onClear: () => localStorage.removeItem(RECENT_KEY),
      }
    : undefined,
  onSample: browser ? () => void loadSample(1_000_000) : undefined,
  onLayout: (k) => setLayout(k),
  onVolume: (v) => setSettings({ volume: v }, { persist: true }),
  onIndicators: () => indicators.openDialog(layout.activePane()),
  onSettings: () => openChartSettings(),
  onReplay: () => replay.toggle(),
  onJournal: () => replay.openJournal(),
  onScreenshot: () => void takeScreenshot(layout.panes(), layout.activePane()),
  onNewWindow: () => void openChartsWindow().catch((e) => toolbar.showError(e)),
});

// the settings dialog / toolbar toggle / tests all go through the shared chart settings
onSettingsChange((s) => {
  if (s.volume === volume) return;
  volume = s.volume;
  layout.setVolumeVisible(volume);
  toolbar.setVolume(volume);
  persist();
});

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let saveDue = 0;

/** Debounced session save. A pending save is never postponed (so a steady scroll still saves every `delay` ms). */
function persist(delay = 300): void {
  const due = Date.now() + delay;
  if (saveTimer !== null && saveDue <= due) return;
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveDue = due;
  saveTimer = setTimeout(saveSession, delay);
}

function saveSession(): void {
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = null;
  if (restoring) return;
  const panes = layout.panes();
  const files = backend.listDatasets();
  const s: Session = {
    v: 1,
    files: files.map((d) => ({ path: d.path, symbol: d.symbol })),
    layout: layout.layout,
    active: Math.max(0, panes.indexOf(layout.activePane())),
    panes: panes.map((p) => ({ path: p.dataset()?.path ?? null, tf: p.timeframe(), view: p.getView() ?? undefined })),
  };
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

function recentFiles(): string[] {
  try {
    const l = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(l) ? l.filter((p) => typeof p === 'string').slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

function addRecent(paths: string[]): void {
  const next = [...paths.slice().reverse(), ...recentFiles()];
  const uniq = next.filter((p, i) => next.indexOf(p) === i).slice(0, MAX_RECENT);
  localStorage.setItem(RECENT_KEY, JSON.stringify(uniq));
}

function updateStatus(): void {
  const ds = backend.listDatasets();
  toolbar.setStatus({ datasets: ds.length, rows: ds.reduce((a, d) => a + d.rows, 0), parseMs, renderMs });
}

const crosshair = createCrosshairBridge(() => layout);
const viewSync = createViewSync(() => layout);

const layout: Layout = new Layout({
  el: document.getElementById('layout')!,
  backend,
  volumeVisible: volume,
  paneId: (slot) => paneIdFor(MAIN_LABEL, slot),
  onLocalCrosshair: crosshair,
  onUserRange: viewSync,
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
      { label: 'Settings…', action: () => openChartSettings() },
      { label: 'Reset chart view', action: () => p.resetView() },
      { label: `Show toolbars${loadToolbarsVisible(MAIN_LABEL) ? '  ✓' : ''}`, action: toggleToolbars },
    ]);
  },
  onUserChange: () => persist(),
  onViewChange: () => persist(1000),
  onActiveChanged: () => persist(),
  onRender: (_p, ms) => {
    renderMs = ms;
    updateStatus();
  },
  onError: (e) => toolbar.showError(e),
});

const replay = installReplay({ backend, layout, toast: (e) => toolbar.showError(e), setToolbarOn: (on) => toolbar.setReplayOn(on) });

function toggleToolbars(): void {
  const v = !loadToolbarsVisible(MAIN_LABEL);
  saveToolbarsVisible(MAIN_LABEL, v);
  applyToolbarsVisible(v);
}

function setLayout(k: LayoutKind): void {
  layout.setLayout(k);
  toolbar.setLayout(k);
  // fill newly created panes with the dataset of the first non-empty pane
  const src = layout.panes().find((p) => p.dataset())?.dataset();
  if (src) {
    const empty = layout.panes().filter((p) => !p.dataset());
    if (empty.length) {
      const used = new Set(layout.panes().filter((p) => p.dataset()).map((p) => p.timeframe()));
      const seq = paneTimeframes(src, layout.panes().length + used.size).filter((t) => !used.has(t));
      empty.forEach((p, i) => {
        p.show(src, seq[i] ?? seq[seq.length - 1] ?? defaultTimeframe(src)).then(() => persist(), (e) => toolbar.showError(e));
      });
    }
  }
  layout.refreshDatasets();
  persist();
}

function onDatasetsLoaded(infos: DatasetInfo[]): void {
  if (infos.length === 0) return;
  if (tauri) addRecent(infos.map((d) => d.path));
  parseMs = infos.reduce((a, d) => a + d.parseMs, 0);
  const first = infos[0];
  const active = layout.activePane();
  const wasEmpty = layout.panes().every((p) => !p.dataset());
  const tf = wasEmpty && saved.tfs[0] && first.availableTimeframes.includes(saved.tfs[0]) ? saved.tfs[0] : nearestTimeframe(first.availableTimeframes, wasEmpty ? defaultTimeframe(first) : active.timeframe());
  const ready = active.show(first, tf);
  ready.then(
    () => {
      // fill the other empty panes with the same symbol on other timeframes
      const panes = layout.panes();
      const seq = paneTimeframes(first, panes.length);
      panes.forEach((p, i) => {
        if (p === active || p.dataset()) return;
        const st = saved.tfs[i];
        p.show(first, st && first.availableTimeframes.includes(st) ? st : seq[i]).then(() => persist(), (e) => toolbar.showError(e));
      });
      layout.refreshDatasets();
      persist();
    },
    (e) => toolbar.showError(e),
  );
  layout.refreshDatasets();
  updateStatus();
}

async function openFiles(): Promise<void> {
  try {
    onDatasetsLoaded(await backend.openFiles());
  } catch (e) {
    toolbar.showError(e);
  }
}

async function loadSample(n: number): Promise<void> {
  if (!browser) return;
  try {
    onDatasetsLoaded([await browser.loadSample(n)]);
  } catch (e) {
    toolbar.showError(e);
  }
}

async function openRecent(path: string): Promise<void> {
  if (!tauri) return;
  try {
    onDatasetsLoaded(await tauri.openPaths([path]));
  } catch (e) {
    localStorage.setItem(RECENT_KEY, JSON.stringify(recentFiles().filter((p) => p !== path)));
    toolbar.showError(e);
  }
}

/** Put the previous session back: reload every file (in parallel), then each pane's file, timeframe and view. */
async function restoreSession(): Promise<void> {
  if (!tauri || !restoring) return;
  toolbar.setBusy('Restoring session…');
  try {
    const paths = [...session.files.map((f) => f.path), ...session.panes.map((p) => p.path).filter((p): p is string => !!p)];
    const { loaded, failed } = await tauri.restorePaths(paths);
    if (failed.length) toolbar.showError(failed.map((f) => (f.missing ? `File not found: ${f.path}` : `Could not reopen ${f.path}: ${f.message}`)).join('\n'));
    parseMs = [...loaded.values()].reduce((a, d) => a + d.parseMs, 0) || null;
    layout.refreshDatasets();
    await Promise.all(
      layout.panes().map((p, i) => {
        const rec = session.panes[i];
        const info = rec?.path ? loaded.get(rec.path) : undefined;
        return info ? p.show(info, rec.tf, rec.view).catch((e) => toolbar.showError(e)) : undefined;
      }),
    );
    const act = layout.panes()[session.active];
    if (act) layout.setActive(act);
    layout.refreshDatasets();
  } catch (e) {
    toolbar.showError(e);
  } finally {
    restoring = false;
    toolbar.setBusy(null);
    updateStatus();
    saveSession();
  }
}

backend.installDropHandler(onDatasetsLoaded, (e) => toolbar.showError(e));

installScreenshotBridge(() => layout.panes());

window.addEventListener('keydown', (e) => {
  if (isScreenshotShortcut(e)) {
    e.preventDefault();
    void takeScreenshot(layout.panes(), layout.activePane());
  } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o') {
    e.preventDefault();
    void openFiles();
  } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
    e.preventDefault();
    void openChartsWindow().catch((err) => toolbar.showError(err));
  } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o' && tauri) {
    e.preventDefault();
    const last = recentFiles()[0];
    if (last) void openRecent(last);
    else toolbar.showError('No recent files');
  }
});
onBeforeFlush(saveSession);
window.addEventListener('pagehide', saveSession);

// Quitting: the main window owns the app. Ask the charts window to write its session first (it stays marked as open so it
// is reopened next time), then destroy it; the close request of this window then flushes the state and ends the app.
onCloseRequest(async () => {
  const w = await getChartsWindow();
  if (!w) return;
  await Promise.race([
    new Promise<void>((resolve) => {
      const off = onAppEvent('charts-saved', () => {
        off();
        resolve();
      });
      emitAppEvent('app-closing');
    }),
    new Promise<void>((r) => setTimeout(r, 1500)),
  ]);
  await w.destroy().catch(() => undefined);
});
// reopen the second window when it was open at the last exit
if (tauri && readChartsSession().open) void openChartsWindow({ focus: false }).catch((e) => toolbar.showError(e));

layout.setLayout(saved.layout);
updateStatus();
void restoreSession();

// dev / benchmark handle
(window as unknown as Record<string, unknown>).__trad = {
  backend,
  layout,
  drawings,
  indicators,
  replay,
  setLayout,
  settings: { get: getSettings, set: (p: Parameters<typeof setSettings>[0], persist = false) => setSettings(p, { persist }) },
};

const sampleParam = new URLSearchParams(location.search).get('sample');
if (sampleParam && browser) {
  const n = Math.max(10, Math.min(20_000_000, parseInt(sampleParam, 10) || 0));
  if (n) void loadSample(n);
}
