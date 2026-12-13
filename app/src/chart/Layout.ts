import type { DataBackend } from '../types';
import { ChartPane } from './ChartPane';
import type { TimeRange } from './timeRange';

export type LayoutKind = '1' | '2' | '2v' | '4';
export const LAYOUT_PANES: Record<LayoutKind, number> = { '1': 1, '2': 2, '2v': 2, '4': 4 };

const GRID: Record<LayoutKind, { cols: string; rows: string }> = {
  '1': { cols: '1fr', rows: '1fr' },
  '2': { cols: '1fr 1fr', rows: '1fr' },
  '2v': { cols: '1fr', rows: '1fr 1fr' },
  '4': { cols: '1fr 1fr', rows: '1fr 1fr' },
};

export interface LayoutOptions {
  el: HTMLElement;
  backend: DataBackend;
  volumeVisible: boolean;
  onPaneCreated: (pane: ChartPane) => void;
  onPaneDestroyed: (pane: ChartPane) => void;
  /** User changed the dataset/timeframe of a pane. */
  onUserChange: (pane: ChartPane) => void;
  onViewChange?: (pane: ChartPane) => void;
  onActiveChanged?: (pane: ChartPane) => void;
  onRender?: (pane: ChartPane, ms: number) => void;
  onError: (err: unknown) => void;
  /** Pane id of slot `slot` (1-based). Default `p1..p4`; the charts window uses its own scheme so indicators don't collide. */
  paneId?: (slot: number) => string;
  /** The crosshair of a pane moved (symbol of the pane, bar time; null = left the pane): forward it to other windows. */
  onLocalCrosshair?: (symbol: string | null, time: number | null) => void;
  /** The user panned / zoomed a pane (mouse drag / wheel). */
  onUserRange?: (pane: ChartPane) => void;
  /** Right-click on a pane (client coordinates). */
  onContextMenu?: (pane: ChartPane, x: number, y: number) => void;
}

export class Layout {
  private opts: LayoutOptions;
  private panes_: ChartPane[] = [];
  private kind: LayoutKind = '1';
  private volume: boolean;
  private active: ChartPane | null = null;
  private syncing = false;

  constructor(opts: LayoutOptions) {
    this.opts = opts;
    this.volume = opts.volumeVisible;
    opts.el.classList.add('layout-grid');
  }

  get layout(): LayoutKind {
    return this.kind;
  }
  panes(): readonly ChartPane[] {
    return this.panes_;
  }
  activePane(): ChartPane {
    return this.active ?? this.panes_[0];
  }

  /** Change layout; existing panes (the first N) are kept, only the difference is created/destroyed. */
  setLayout(kind: LayoutKind): void {
    this.kind = kind;
    const want = LAYOUT_PANES[kind];
    while (this.panes_.length > want) {
      const p = this.panes_.pop()!;
      this.opts.onPaneDestroyed(p);
      p.destroy();
    }
    while (this.panes_.length < want) {
      const p = new ChartPane({
        // slot-based ids (p1..p4) so per-pane indicators / settings are found again after a restart
        id: this.opts.paneId ? this.opts.paneId(this.panes_.length + 1) : `p${this.panes_.length + 1}`,
        parent: this.opts.el,
        backend: this.opts.backend,
        volumeVisible: this.volume,
        onActivate: (pane) => this.setActive(pane),
        onUserChange: (pane) => this.opts.onUserChange(pane),
        onError: this.opts.onError,
        onViewChange: (pane) => this.opts.onViewChange?.(pane),
        onRender: this.opts.onRender,
        onUserRange: (pane) => this.opts.onUserRange?.(pane),
        onCrosshair: (pane, t) => this.syncCrosshair(pane, t),
        onContextMenu: (pane, x, y) => this.opts.onContextMenu?.(pane, x, y),
      });
      this.panes_.push(p);
      this.opts.onPaneCreated(p);
    }
    const g = GRID[kind];
    this.opts.el.style.gridTemplateColumns = g.cols;
    this.opts.el.style.gridTemplateRows = g.rows;
    if (!this.active || !this.panes_.includes(this.active)) this.setActive(this.panes_[0]);
  }

  setActive(pane: ChartPane): void {
    if (this.active === pane) return;
    this.active = pane;
    for (const p of this.panes_) p.setActive(p === pane);
    this.opts.onActiveChanged?.(pane);
  }

  setVolumeVisible(v: boolean): void {
    this.volume = v;
    for (const p of this.panes_) p.setVolumeVisible(v);
  }

  refreshDatasets(): void {
    for (const p of this.panes_) p.refreshDatasets();
  }

  /** Mirror the crosshair of `src` to the other panes showing the same symbol. */
  private syncCrosshair(src: ChartPane, time: number | null): void {
    if (this.syncing) return;
    this.syncing = true;
    try {
      const sym = src.symbol();
      this.opts.onLocalCrosshair?.(sym, time);
      for (const p of this.panes_) {
        if (p === src) continue;
        if (time === null || sym === null || p.symbol() !== sym) p.setExternalCrosshair(null);
        else p.setExternalCrosshair(time);
      }
    } finally {
      this.syncing = false;
    }
  }

  /** Crosshair coming from another window: show it on the panes that show `symbol` (null clears them). */
  setRemoteCrosshair(symbol: string | null, time: number | null): void {
    for (const p of this.panes_) p.setExternalCrosshair(time === null || symbol === null || p.symbol() !== symbol ? null : time);
  }

  /** Show the same time span in every pane (except `except`). */
  setTimeRange(range: TimeRange, except?: ChartPane): void {
    for (const p of this.panes_) if (p !== except) p.setTimeRange(range);
  }

  destroy(): void {
    for (const p of this.panes_.splice(0)) {
      this.opts.onPaneDestroyed(p);
      p.destroy();
    }
  }
}
