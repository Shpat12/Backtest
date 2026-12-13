import type { ChartPaneHandle, CreateDrawingSystem, Drawing, DrawingSystem, DrawingToolType } from '../types';
import { DrawingLayer } from './DrawingLayer';
import { DrawingStore } from './DrawingStore';
import { createDrawingToolbar } from './DrawingToolbar';
import { createStyleBar } from './StyleBar';
import { installInteraction } from './interaction';
import { openDrawingSettings } from './SettingsDialog';
import { Selection, UiState, type Controller } from './shared';

export { DrawingStore } from './DrawingStore';

export const createDrawingSystem: CreateDrawingSystem = ({ toolbarEl, indicators }) => {
  const store = new DrawingStore();
  const selection = new Selection();
  const ui = new UiState();
  const draftCbs = new Set<() => void>();
  let tool: DrawingToolType | null = null;
  const toolCbs = new Set<() => void>();
  const panes = new Set<ChartPaneHandle>();
  let lastPane: ChartPaneHandle | null = null;

  const ctrl: Controller = {
    store,
    selection,
    ui,
    getTool: () => tool,
    draft: null,
    draftVersion: 0,
    setDraft(d) {
      ctrl.draft = d;
      ctrl.draftVersion++;
      for (const cb of [...draftCbs]) cb();
    },
    onDraft(cb) {
      draftCbs.add(cb);
      return () => draftCbs.delete(cb);
    },
    openSettings(d: Drawing, pane: ChartPaneHandle, tab?: number) {
      openDrawingSettings(ctrl, pane, d, tab);
    },
    setTool(t) {
      if (t === tool) return;
      if (t && ui.hidden) ui.setHidden(false); // a new drawing must not be created invisibly
      tool = t;
      selection.clear();
      for (const cb of [...toolCbs]) cb();
    },
    onToolChange(cb) {
      toolCbs.add(cb);
      return () => toolCbs.delete(cb);
    },
  };

  const activeSymbol = (): string | null => {
    for (const p of panes) if (p.isActive() && p.symbol()) return p.symbol();
    if (lastPane?.symbol()) return lastPane.symbol();
    for (const p of panes) if (p.symbol()) return p.symbol();
    return null;
  };

  const system: DrawingSystem = {
    attach(pane) {
      const layer = new DrawingLayer(pane, ctrl);
      pane.series.attachPrimitive(layer);
      const detachInteraction = installInteraction(pane, layer, ctrl);
      const mark = (): void => {
        lastPane = pane;
      };
      pane.container.addEventListener('pointerdown', mark, true);
      panes.add(pane);
      let done = false;
      return () => {
        if (done) return;
        done = true;
        detachInteraction();
        pane.container.removeEventListener('pointerdown', mark, true);
        try {
          pane.series.detachPrimitive(layer);
        } catch {
          /* series already removed */
        }
        panes.delete(pane);
        if (lastPane === pane) lastPane = null;
      };
    },
    setTool: (t) => ctrl.setTool(t),
    activeTool: () => tool,
    setHidden: (h) => ui.setHidden(h),
    isHidden: () => ui.hidden,
    setLocked: (l) => ui.setLocked(l),
    isLocked: () => ui.locked,
    clearSymbol: (symbol) => {
      store.clear(symbol);
      if (selection.symbol === symbol) selection.clear();
    },
  };

  // another window deleted the selected drawing
  store.onExternalChange((symbol) => {
    if (selection.symbol === symbol && selection.id && !store.find(symbol, selection.id)) selection.clear();
  });
  ui.subscribe(() => {
    if (ui.locked || ui.hidden) selection.clear();
  });
  createDrawingToolbar(
    toolbarEl,
    ctrl,
    () => {
      const sym = activeSymbol();
      if (!sym) return;
      if (confirm(`Remove all drawings of ${sym}?`)) system.clearSymbol(sym);
    },
    { indicators },
  );
  createStyleBar(ctrl);
  // `store` is not part of the DrawingSystem contract; dev tools / e2e tests read it from the handle
  return Object.assign(system, { store });
};
