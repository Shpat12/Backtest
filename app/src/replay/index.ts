/** Wires replay + journal into a window (main and charts window share this). */
import type { Layout } from '../chart/Layout';
import type { DataBackend } from '../types';
import { openJournalDialog } from '../journal/JournalDialog';
import type { JournalTrade } from '../journal/model';
import { ReplayController } from './controller';

export interface ReplayApi {
  controller: ReplayController;
  toggle(): void;
  openJournal(): void;
}

export function installReplay(o: { backend: DataBackend; layout: Layout; toast(e: unknown): void; setToolbarOn(on: boolean): void }): ReplayApi {
  let journalOpen = false;
  const { backend, layout } = o;

  /** Show a trade: leave the replay, then bring a chart of its symbol to the trade's time span. */
  const jump = (t: JournalTrade): void => {
    if (controller.isActive()) controller.exit();
    const panes = layout.panes();
    const targets = panes.filter((p) => p.symbol() === t.symbol);
    const go = (): void => {
      const pad = Math.max(1800, (t.exitTime - t.entryTime) * 1.5);
      for (const p of layout.panes().filter((q) => q.symbol() === t.symbol)) {
        // every pane shows a span around the trade; the chart's own bar count keeps the zoom sensible
        p.setTimeRange({ from: t.entryTime - pad, to: t.exitTime + pad });
      }
    };
    if (targets.length === 0) {
      const info = backend.listDatasets().find((d) => d.symbol === t.symbol);
      if (!info) return o.toast(`No open file for ${t.symbol}`);
      void layout
        .activePane()
        .show(info, layout.activePane().dataset() ? layout.activePane().timeframe() : info.availableTimeframes[0])
        .then(go, o.toast);
      return;
    }
    go();
  };

  const openJournal = (): void => {
    if (journalOpen) return;
    journalOpen = true;
    const dlg = openJournalDialog({
      onJump: jump,
      onError: o.toast,
      symbols: () => [...new Set(backend.listDatasets().map((d) => d.symbol))],
    });
    // the dialog has no close callback of its own: poll its element
    const iv = setInterval(() => {
      if (!dlg.el.isConnected) {
        clearInterval(iv);
        journalOpen = false;
      }
    }, 300);
  };

  const controller: ReplayController = new ReplayController({
    backend,
    panes: () => layout.panes(),
    activePane: () => layout.activePane(),
    toast: o.toast,
    onModeChange: o.setToolbarOn,
    openJournal,
  });
  return { controller, toggle: () => controller.toggle(), openJournal };
}
