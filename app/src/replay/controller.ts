/**
 * Bar replay controller of one window: start / step / play, paper trading with SL / TP, trade lines (draggable) on the
 * charts, and the sync with the other window (`replay-state`). The replay itself (what is visible) is engine.ts.
 */
import type { IPriceLine } from 'lightweight-charts';
import type { ChartPane } from '../chart/ChartPane';
import { isDialogOpen } from '../ui/dialog';
import { captureScreenshot } from '../screenshot';
import { emitAppEvent, onAppEvent } from '../sync';
import { floorIndex } from '../chart/tf';
import { addTrade } from '../journal/store';
import { makeTrade } from '../journal/model';
import type { ExitReason, Side } from '../journal/model';
import { TIMEFRAME_SECONDS } from '../types';
import type { DataBackend, DatasetInfo } from '../types';
import { ReplayEngine } from './engine';
import { setActiveReplay } from './hook';
import { ReplayBar } from './ui';
import type { ReplayPrefs } from './ui';
import { openPnlPoints, scanFills, usd } from './trading';
import type { Fill, Position } from './trading';
import { isTauri } from '../winctx';

export interface ReplayHost {
  backend: DataBackend;
  panes(): readonly ChartPane[];
  activePane(): ChartPane;
  toast(msg: unknown): void;
  /** Replay started / ended in this window (toolbar highlight). */
  onModeChange?(on: boolean): void;
  openJournal(): void;
}

type Mode = 'off' | 'picking' | 'on' | 'follow';
interface PosSnap {
  side: Side;
  qty: number;
  entry: number;
  sl: number | null;
  tp: number | null;
  pts: number;
  usd: number;
}
interface SyncState {
  on: boolean;
  symbol?: string;
  time?: number;
  pos?: PosSnap | null;
}

const PREFS_KEY = 'trad.replay.prefs.v1';
const DEFAULT_PREFS: ReplayPrefs = { qty: 1, pointValue: 20, speed: 2, unit: 'chart', autoShots: isTauri(), slPts: 0, tpPts: 0, setup: '', tags: '' };

function loadPrefs(): ReplayPrefs {
  try {
    return { ...DEFAULT_PREFS, ...(JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<ReplayPrefs>) };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

const frames = (n: number) =>
  new Promise<void>((res) => {
    const f = () => (n-- <= 0 ? res() : requestAnimationFrame(f));
    f();
  });

class TradeLines {
  private map = new Map<ChartPane, { entry?: IPriceLine; sl?: IPriceLine; tp?: IPriceLine }>();

  sync(panes: readonly ChartPane[], p: PosSnap | null): void {
    for (const [pane, l] of [...this.map]) {
      if (!p || !panes.includes(pane)) {
        this.drop(pane, l);
        this.map.delete(pane);
      }
    }
    if (!p) return;
    for (const pane of panes) {
      let l = this.map.get(pane);
      if (!l) this.map.set(pane, (l = {}));
      const up = p.pts >= 0;
      const title = `${p.side === 'long' ? 'LONG' : 'SHORT'} ${p.qty}  ${p.usd >= 0 ? '+' : ''}${Math.round(p.usd)}$`;
      this.set(pane, l, 'entry', p.entry, up ? '#26a69a' : '#ef5350', 0, title);
      this.set(pane, l, 'sl', p.sl, '#ef5350', 2, 'SL');
      this.set(pane, l, 'tp', p.tp, '#26a69a', 2, 'TP');
    }
  }

  private set(pane: ChartPane, l: { entry?: IPriceLine; sl?: IPriceLine; tp?: IPriceLine }, k: 'entry' | 'sl' | 'tp', price: number | null, color: string, style: number, title: string): void {
    try {
      const cur = l[k];
      if (price === null) {
        if (cur) pane.series.removePriceLine(cur);
        delete l[k];
      } else if (cur) cur.applyOptions({ price, color, title });
      else l[k] = pane.series.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title });
    } catch {
      /* pane destroyed */
    }
  }

  private drop(pane: ChartPane, l: { entry?: IPriceLine; sl?: IPriceLine; tp?: IPriceLine }): void {
    for (const k of ['entry', 'sl', 'tp'] as const) {
      try {
        if (l[k]) pane.series.removePriceLine(l[k]!);
      } catch {
        /* pane destroyed */
      }
    }
  }
}

export class ReplayController {
  mode: Mode = 'off';
  eng: ReplayEngine | null = null;
  playing = false;
  pos: Position | null = null;
  prefs = loadPrefs();
  realized = { points: 0, usd: 0, trades: 0 };
  /** Duration of the last move (data + panes + indicators), ms. */
  lastStepMs = 0;
  private info: DatasetInfo | null = null;
  private bar: ReplayBar;
  private lines = new TradeLines();
  private unsubClicks: (() => void)[] = [];
  private raf = 0;
  private acc = 0;
  private last = 0;
  private entryShot: Promise<string> = Promise.resolve('');
  private drag: { kind: 'sl' | 'tp'; pane: ChartPane } | null = null;
  private bcTimer = 0;
  private bcLast = 0;
  private starting = false;

  constructor(private host: ReplayHost) {
    this.bar = new ReplayBar(
      {
        onStep: (d) => this.step(d),
        onPlay: () => this.togglePlay(),
        onExit: () => this.exit(),
        onJump: (t) => this.jumpTo(t),
        onStart: (t) => void this.startAt(t),
        onBuy: () => this.open('long'),
        onSell: () => this.open('short'),
        onClose: () => this.closeNow(),
        onPrefs: (p) => this.setPrefs(p),
        onLevels: (sl, tp) => this.setLevels(sl, tp),
        onJournal: () => host.openJournal(),
      },
      this.prefs,
    );
    window.addEventListener('keydown', this.onKey);
    document.addEventListener('mousedown', this.onDown, true);
    document.addEventListener('pointerdown', this.onDown, true);
    window.addEventListener('mousemove', this.onMove, true);
    window.addEventListener('mouseup', this.onUp, true);
    onAppEvent<SyncState>('replay-state', (s) => void this.onRemote(s));
  }

  // ------------------------------------------------------------------ start / exit

  isActive(): boolean {
    return this.mode !== 'off';
  }

  toggle(): void {
    if (this.mode === 'picking' || this.mode === 'on') this.exit();
    else this.beginPicking();
  }

  private symbolPanes(): ChartPane[] {
    const s = this.eng?.symbol ?? this.info?.symbol;
    return s ? this.host.panes().filter((p) => p.symbol() === s) : [];
  }

  private beginPicking(): void {
    const pane = this.host.activePane();
    const info = pane?.dataset();
    if (!pane || !info) return this.host.toast('Open a CSV first');
    if (!info.baseTimeframe) return this.host.toast('Replay needs a data file with a standard timeframe (M1, M5, ...)');
    if (this.mode === 'follow') this.leaveFollow();
    this.info = info;
    this.mode = 'picking';
    this.bar.setMode('picking', pane.bars() && pane.bars()!.count ? pane.bars()!.time[pane.bars()!.count - 1] : undefined);
    for (const p of this.symbolPanes()) {
      const h = (param: { time?: unknown }) => {
        if (param.time === undefined || typeof param.time !== 'number') return;
        const tf = TIMEFRAME_SECONDS[p.timeframe()];
        void this.startAt(param.time + tf - TIMEFRAME_SECONDS[info.baseTimeframe!]);
      };
      p.chart.subscribeClick(h as never);
      this.unsubClicks.push(() => p.chart.unsubscribeClick(h as never));
    }
    this.host.onModeChange?.(true);
  }

  /** Start the replay at unix time `t` (the last base bar at or before it is the newest visible one). */
  async startAt(t: number): Promise<void> {
    const info = this.info;
    if (!info || this.starting || this.mode !== 'picking') return;
    this.starting = true;
    try {
      const base = await this.host.backend.getBars(info.id, info.baseTimeframe!);
      if (this.mode !== 'picking') return;
      if (base.count === 0) return this.host.toast('The data file is empty');
      this.clearClicks();
      const idx = Math.max(0, floorIndex(base.time, base.count, t));
      this.eng = new ReplayEngine(info.symbol, base, info.baseTfSeconds, idx);
      setActiveReplay(this.eng);
      this.mode = 'on';
      this.realized = { points: 0, usd: 0, trades: 0 };
      this.bar.setUnits(info.availableTimeframes, this.prefs.unit);
      this.bar.setMode('on');
      this.refreshPanes(false, true);
      this.afterMove();
      this.broadcast(true);
    } catch (e) {
      this.host.toast(e);
    } finally {
      this.starting = false;
    }
  }

  exit(): void {
    if (this.mode === 'off') return;
    this.pause();
    this.clearClicks();
    if (this.mode === 'follow') {
      this.leaveFollow();
      return;
    }
    if (this.pos && this.eng) this.closePosition(this.eng.close, this.eng.time, 'manual', 'Closed when the replay was exited');
    const panes = this.symbolPanes();
    this.mode = 'off';
    this.eng = null;
    setActiveReplay(null);
    for (const p of panes) {
      p.refreshReplay();
      p.flushReplay();
    }
    this.lines.sync([], null);
    this.bar.setMode('hidden');
    this.host.onModeChange?.(false);
    this.broadcastOff();
  }

  private clearClicks(): void {
    for (const u of this.unsubClicks.splice(0)) u();
  }

  // ------------------------------------------------------------------ moving

  private unitSec(): number {
    const e = this.eng!;
    const u = this.prefs.unit;
    const tf = u === 'chart' ? (this.host.activePane().symbol() === e.symbol ? this.host.activePane().timeframe() : null) : u;
    return Math.max(e.baseSeconds, tf ? TIMEFRAME_SECONDS[tf] : e.baseSeconds);
  }

  step(dir: 1 | -1, count = 1): void {
    const e = this.eng;
    if (!e || this.mode !== 'on') return;
    if (dir > 0 && e.index >= e.lastIndex) {
      this.pause();
      return this.bar.setMessage('End of the data');
    }
    let target = e.stepTarget(this.unitSec(), dir, count);
    if (dir < 0 && this.pos) target = Math.max(target, this.pos.entryIdx);
    if (target !== e.index) this.moveTo(target);
  }

  jumpTo(t: number): void {
    const e = this.eng;
    if (!e || this.mode !== 'on') return;
    const idx = e.indexAt(t);
    if (this.pos && idx < this.pos.entryIdx) return this.bar.setMessage('Close the position before jumping back before its entry');
    this.moveTo(idx, true);
  }

  /** Move the replay to base bar `idx`: SL / TP of the open position are checked bar by bar on the way (a fill stops the move there). */
  moveTo(idx: number, recenter = false): void {
    const e = this.eng!;
    const old = e.index;
    const t0 = performance.now();
    let fill: Fill | null = null;
    if (this.pos && idx > old) {
      fill = scanFills(this.pos, e.base, old, idx);
      if (fill) idx = fill.idx;
    }
    e.setIndex(idx);
    this.refreshPanes(true, recenter);
    if (fill) this.closePosition(fill.price, fill.time, fill.reason, fill.note);
    this.afterMove();
    this.broadcast(false);
    this.lastStepMs = performance.now() - t0;
  }

  private refreshPanes(throttle: boolean, recenter = false): void {
    for (const p of this.symbolPanes()) p.refreshReplay({ throttle, recenter });
  }

  private snap(): PosSnap | null {
    const p = this.pos;
    if (!p || !this.eng) return null;
    const pts = openPnlPoints(p, this.eng.close);
    return { side: p.side, qty: p.qty, entry: p.entry, sl: p.sl, tp: p.tp, pts, usd: usd(pts, p.qty, this.prefs.pointValue) };
  }

  private afterMove(message?: string): void {
    const e = this.eng;
    if (!e) return;
    const s = this.snap();
    this.lines.sync(this.symbolPanes(), s);
    this.bar.update({ time: e.time, playing: this.playing, pos: s, realizedPts: this.realized.points, realizedUsd: this.realized.usd, trades: this.realized.trades, ...(message !== undefined ? { message } : {}) });
  }

  // ------------------------------------------------------------------ play

  togglePlay(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  play(): void {
    if (this.mode !== 'on' || this.playing) return;
    this.playing = true;
    this.acc = 0;
    this.last = performance.now();
    const tick = (now: number): void => {
      if (!this.playing) return;
      this.acc += ((now - this.last) * this.prefs.speed) / 1000;
      this.last = now;
      const n = Math.min(Math.floor(this.acc), 200);
      if (n >= 1) {
        this.acc = this.acc >= 200 ? 0 : this.acc - n;
        if (this.eng!.index >= this.eng!.lastIndex) {
          this.pause();
          this.bar.setMessage('End of the data');
          return;
        }
        this.step(1, n);
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
    this.afterMove();
  }

  pause(): void {
    if (!this.playing) return;
    this.playing = false;
    cancelAnimationFrame(this.raf);
    for (const p of this.symbolPanes()) p.flushReplay();
    this.afterMove();
  }

  // ------------------------------------------------------------------ prefs / keys

  private setPrefs(p: Partial<ReplayPrefs>): void {
    this.prefs = { ...this.prefs, ...p };
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs));
    } catch {
      /* ignore */
    }
    if (this.mode === 'on') this.afterMove();
  }

  private onKey = (e: KeyboardEvent): void => {
    if (this.mode !== 'on' || isDialogOpen() || e.ctrlKey || e.metaKey || e.altKey) return;
    const el = e.target as HTMLElement | null;
    const tag = el?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.key === 'ArrowRight') this.step(1, e.shiftKey ? 10 : 1);
    else if (e.key === 'ArrowLeft') this.step(-1, e.shiftKey ? 10 : 1);
    else if (e.key === ' ' && tag !== 'BUTTON') this.togglePlay();
    else return;
    e.preventDefault();
  };

  // ------------------------------------------------------------------ paper trading

  open(side: Side): void {
    const e = this.eng;
    if (!e || this.mode !== 'on') return;
    if (this.pos) return this.bar.setMessage('Close the open position first');
    const price = e.close;
    const d = side === 'long' ? 1 : -1;
    const sl = this.prefs.slPts > 0 ? price - d * this.prefs.slPts : null;
    const tp = this.prefs.tpPts > 0 ? price + d * this.prefs.tpPts : null;
    this.pos = { side, qty: Math.max(1, Math.round(this.prefs.qty) || 1), entry: price, entryTime: e.time, entryIdx: e.index, sl, tp, initialSl: sl, entryShot: '' };
    this.entryShot = this.shot('entry', e.symbol, e.time);
    this.bar.setLevelInputs(sl ?? 0, tp ?? 0);
    this.afterMove(`${side === 'long' ? 'Bought' : 'Sold'} ${this.pos.qty} @ ${price}`);
    this.broadcast(true);
  }

  closeNow(): void {
    const e = this.eng;
    if (!e || !this.pos) return;
    this.closePosition(e.close, e.time, 'manual', '');
    this.afterMove();
    this.broadcast(true);
  }

  private setLevels(sl: number | null, tp: number | null): void {
    const p = this.pos;
    if (!p) return;
    p.sl = sl;
    p.tp = tp;
    if (sl !== null && p.initialSl === null) p.initialSl = sl;
    this.afterMove();
    this.broadcast(true);
  }

  private async shot(kind: 'entry' | 'exit', symbol: string, time: number): Promise<string> {
    if (!this.prefs.autoShots) return '';
    try {
      await frames(2);
      const stamp = new Date(time * 1000).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '_');
      const name = `${symbol.replace(/[^\w.-]+/g, '_')}_${stamp}_${kind}.png`;
      return await captureScreenshot(this.host.panes(), this.host.activePane(), { name });
    } catch (err) {
      console.warn('journal screenshot failed', err);
      return '';
    }
  }

  private closePosition(price: number, time: number, reason: ExitReason, note: string): void {
    const p = this.pos;
    const e = this.eng;
    if (!p || !e) return;
    this.pos = null;
    const trade = makeTrade({
      symbol: e.symbol,
      side: p.side,
      entryTime: p.entryTime,
      entryPrice: p.entry,
      exitTime: time,
      exitPrice: price,
      qty: p.qty,
      sl: p.initialSl,
      tp: p.tp,
      pointValue: this.prefs.pointValue,
      setup: this.prefs.setup,
      tags: this.prefs.tags.split(',').map((x) => x.trim()).filter(Boolean),
      exitReason: reason,
      note,
      source: 'replay',
    });
    this.realized.points += trade.pnlPoints;
    this.realized.usd += trade.pnlUsd;
    this.realized.trades++;
    this.bar.setLevelInputs(this.prefs.slPts, this.prefs.tpPts);
    const entryShot = this.entryShot;
    const msg = `Closed ${p.side === 'long' ? 'LONG' : 'SHORT'} ${reason === 'manual' ? '' : reason.toUpperCase() + ' '}${trade.pnlPoints >= 0 ? '+' : ''}${trade.pnlPoints.toFixed(2)} pts ($${trade.pnlUsd.toFixed(0)})${note ? ' - ' + note : ''}`;
    this.bar.setMessage(msg);
    void (async () => {
      const exitShot = this.shot('exit', e.symbol, time);
      trade.entryShot = await Promise.race([entryShot, new Promise<string>((r) => setTimeout(() => r(''), 4000))]);
      trade.exitShot = await exitShot;
      await addTrade(trade);
    })().catch((err) => this.host.toast(err));
  }

  // ------------------------------------------------------------------ dragging SL / TP

  private hit(e: MouseEvent): { kind: 'sl' | 'tp'; pane: ChartPane } | null {
    const p = this.pos;
    if (this.mode !== 'on' || !p) return null;
    const t = e.target as Node | null;
    for (const pane of this.symbolPanes()) {
      if (!t || !pane.container.contains(t)) continue;
      const r = pane.container.getBoundingClientRect();
      const y = e.clientY - r.top;
      for (const kind of ['sl', 'tp'] as const) {
        const price = p[kind];
        const c = price === null ? null : pane.series.priceToCoordinate(price);
        if (c !== null && Math.abs(c - y) <= 6) return { kind, pane };
      }
    }
    return null;
  }

  private onDown = (e: MouseEvent): void => {
    if (e.button !== 0) return;
    const h = this.hit(e);
    if (!h) return;
    if (e.type === 'mousedown') this.drag = h;
    e.stopPropagation();
    e.preventDefault();
  };

  private onMove = (e: MouseEvent): void => {
    const d = this.drag;
    const p = this.pos;
    if (!d || !p) return;
    e.stopPropagation();
    const r = d.pane.container.getBoundingClientRect();
    const raw = d.pane.series.coordinateToPrice(e.clientY - r.top);
    if (raw === null) return;
    const prec = (d.pane.series.options().priceFormat as { precision?: number }).precision ?? 2;
    p[d.kind] = Number(raw.toFixed(prec));
    this.afterMove();
  };

  private onUp = (e: MouseEvent): void => {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    e.stopPropagation();
    if (this.pos && d.kind === 'sl' && this.pos.initialSl === null) this.pos.initialSl = this.pos.sl;
    this.broadcast(true);
  };

  // ------------------------------------------------------------------ other window

  private broadcast(now: boolean): void {
    const e = this.eng;
    if (!e || this.mode !== 'on') return;
    const send = () => {
      this.bcTimer = 0;
      this.bcLast = performance.now();
      const st: SyncState = { on: true, symbol: e.symbol, time: e.time, pos: this.snap() };
      emitAppEvent('replay-state', st);
    };
    if (now || performance.now() - this.bcLast > 90) {
      clearTimeout(this.bcTimer);
      send();
    } else if (!this.bcTimer) this.bcTimer = window.setTimeout(send, 90);
  }

  private broadcastOff(): void {
    clearTimeout(this.bcTimer);
    this.bcTimer = 0;
    emitAppEvent('replay-state', { on: false } satisfies SyncState);
  }

  private async onRemote(s: SyncState): Promise<void> {
    if (!s.on) {
      if (this.mode === 'follow') this.leaveFollow();
      return;
    }
    if (typeof s.symbol !== 'string' || typeof s.time !== 'number') return;
    if (this.mode === 'on' || this.mode === 'picking') {
      // the other window took over: stop driving, follow it
      this.pause();
      this.clearClicks();
      this.pos = null;
      this.bar.setMode('hidden');
      this.mode = 'follow';
      this.eng = null;
    }
    if (!this.eng || this.eng.symbol !== s.symbol) {
      const info = this.host.backend.listDatasets().find((d) => d.symbol === s.symbol && d.baseTimeframe);
      if (!info) return;
      const base = await this.host.backend.getBars(info.id, info.baseTimeframe!);
      this.eng = new ReplayEngine(info.symbol, base, info.baseTfSeconds, 0);
      this.info = info;
      setActiveReplay(this.eng);
    }
    const first = this.mode !== 'follow';
    this.mode = 'follow';
    this.eng.setIndex(this.eng.indexAt(s.time));
    this.refreshPanes(true, first);
    this.lines.sync(this.symbolPanes(), s.pos ?? null);
    this.host.onModeChange?.(true);
  }

  private leaveFollow(): void {
    const panes = this.symbolPanes();
    this.mode = 'off';
    this.eng = null;
    setActiveReplay(null);
    for (const p of panes) {
      p.refreshReplay();
      p.flushReplay();
    }
    this.lines.sync([], null);
    this.host.onModeChange?.(false);
  }
}
