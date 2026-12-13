import type { ChartPaneHandle, Drawing, DrawingToolType } from '../types';
import type { DrawingStore } from './DrawingStore';
import type { MagnetMode } from './tools';
import { onExternalKey } from '../sync';

/** Currently selected drawing, shared by every pane. */
export class Selection {
  id: string | null = null;
  symbol: string | null = null;
  pane: ChartPaneHandle | null = null;
  private cbs = new Set<() => void>();

  set(d: Drawing, pane: ChartPaneHandle): void {
    if (this.id === d.id && this.pane === pane) return;
    this.id = d.id;
    this.symbol = d.symbol;
    this.pane = pane;
    this.emit();
  }

  clear(): void {
    if (this.id === null) return;
    this.id = null;
    this.symbol = null;
    this.pane = null;
    this.emit();
  }

  subscribe(cb: () => void): () => void {
    this.cbs.add(cb);
    return () => this.cbs.delete(cb);
  }

  emit(): void {
    for (const cb of [...this.cbs]) cb();
  }
}

const K_MAGNET = 'trad.drawings.magnet';
const K_HIDDEN = 'trad.drawings.hidden';
const K_LOCKED = 'trad.drawings.locked';

function ls(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** Toolbar state (magnet / hide / lock), persisted in localStorage. */
export class UiState {
  private m: MagnetMode = 'off';
  private h = false;
  private l = false;
  private cbs = new Set<() => void>();

  constructor() {
    const st = ls();
    const m = st?.getItem(K_MAGNET);
    if (m === 'weak' || m === 'strong' || m === 'off') this.m = m;
    this.h = st?.getItem(K_HIDDEN) === '1';
    this.l = st?.getItem(K_LOCKED) === '1';
    onExternalKey((key) => {
      if (key === null || key === K_MAGNET || key === K_HIDDEN || key === K_LOCKED) this.reloadExternal();
    });
  }

  /** Another window changed magnet / hide / lock: adopt the stored values (not saved again, so no echo). */
  private reloadExternal(): void {
    const st = ls();
    const m = st?.getItem(K_MAGNET);
    const nm: MagnetMode = m === 'weak' || m === 'strong' ? m : 'off';
    const nh = st?.getItem(K_HIDDEN) === '1';
    const nl = st?.getItem(K_LOCKED) === '1';
    if (nm === this.m && nh === this.h && nl === this.l) return;
    this.m = nm;
    this.h = nh;
    this.l = nl;
    for (const cb of [...this.cbs]) cb();
  }

  get magnet(): MagnetMode {
    return this.m;
  }
  get hidden(): boolean {
    return this.h;
  }
  get locked(): boolean {
    return this.l;
  }
  setMagnet(m: MagnetMode): void {
    if (m === this.m) return;
    this.m = m;
    this.save(K_MAGNET, m);
  }
  setHidden(v: boolean): void {
    if (v === this.h) return;
    this.h = v;
    this.save(K_HIDDEN, v ? '1' : '0');
  }
  setLocked(v: boolean): void {
    if (v === this.l) return;
    this.l = v;
    this.save(K_LOCKED, v ? '1' : '0');
  }
  subscribe(cb: () => void): () => void {
    this.cbs.add(cb);
    return () => this.cbs.delete(cb);
  }
  private save(k: string, v: string): void {
    try {
      ls()?.setItem(k, v);
    } catch {
      /* ignore */
    }
    for (const cb of [...this.cbs]) cb();
  }
}

/** Shared state handed to each pane's layer/interaction and to the UI pieces. */
export interface Controller {
  store: DrawingStore;
  selection: Selection;
  ui: UiState;
  getTool(): DrawingToolType | null;
  setTool(t: DrawingToolType | null): void;
  onToolChange(cb: () => void): () => void;
  /** Live preview of a drawing being edited in the settings dialog (replaces the stored one while rendering). */
  draft: Drawing | null;
  draftVersion: number;
  setDraft(d: Drawing | null): void;
  onDraft(cb: () => void): () => void;
  /** Open the settings dialog for a drawing. */
  openSettings(d: Drawing, pane: ChartPaneHandle, tab?: number): void;
}
