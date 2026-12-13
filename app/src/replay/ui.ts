/** The floating replay controls (DOM only; all logic lives in controller.ts). */
import type { Timeframe } from '../types';
import { formatTime, getTimeZone } from '../timefmt';
import { fromLocalInput, toLocalInput } from './time';

export interface ReplayPrefs {
  qty: number;
  pointValue: number;
  speed: number;
  unit: Timeframe | 'chart';
  autoShots: boolean;
  slPts: number;
  tpPts: number;
  setup: string;
  tags: string;
}

export const SPEEDS = [0.5, 1, 2, 3, 5, 10, 20, 50];

export interface BarCallbacks {
  onStep(dir: 1 | -1): void;
  onPlay(): void;
  onExit(): void;
  onJump(t: number): void;
  onStart(t: number): void;
  onBuy(): void;
  onSell(): void;
  onClose(): void;
  onPrefs(p: Partial<ReplayPrefs>): void;
  onLevels(sl: number | null, tp: number | null): void;
  onJournal(): void;
}

export interface BarState {
  time: number;
  playing: boolean;
  /** Open position summary, null when flat. */
  pos: { side: 'long' | 'short'; qty: number; entry: number; sl: number | null; tp: number | null; pts: number; usd: number } | null;
  realizedPts: number;
  realizedUsd: number;
  trades: number;
  message?: string;
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

function num(label: string, value: number, step: string, w = 54): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = h('label', 'rp-f');
  wrap.append(h('span', '', label));
  const input = h('input', 'rp-in');
  input.type = 'number';
  input.step = step;
  input.value = String(value);
  input.style.width = `${w}px`;
  wrap.append(input);
  return { wrap, input };
}

const fmt = (v: number, d = 2) => (Math.round(v * 10 ** d) / 10 ** d).toString();
const sgn = (v: number) => (v > 0 ? '+' : '') + fmt(v);

export class ReplayBar {
  readonly el = h('div', 'rp-bar');
  private timeEl = h('span', 'rp-time');
  private playBtn = h('button', 'rp-btn', '▶');
  private speed = h('select', 'rp-sel');
  private unit = h('select', 'rp-sel');
  private date = h('input', 'rp-in rp-date');
  private main = h('div', 'rp-row');
  private trade = h('div', 'rp-row rp-trade');
  private pick = h('div', 'rp-row');
  private msg = h('div', 'rp-msg');
  private posEl = h('span', 'rp-pos');
  private pnlEl = h('span', 'rp-pnl');
  private qty: HTMLInputElement;
  private pv: HTMLInputElement;
  private sl: HTMLInputElement;
  private tp: HTMLInputElement;
  private slLabel: HTMLElement;
  private tpLabel: HTMLElement;
  private buy = h('button', 'rp-btn rp-buy', 'Buy');
  private sell = h('button', 'rp-btn rp-sell', 'Sell');
  private close = h('button', 'rp-btn', 'Close position');
  private pickDate = h('input', 'rp-in rp-date');
  private flat = true;
  private tz = getTimeZone();

  constructor(cb: BarCallbacks, prefs: ReplayPrefs) {
    const el = this.el;
    el.id = 'replay-bar';
    el.style.display = 'none';
    // ---- picking row
    this.pickDate.type = 'datetime-local';
    const pickGo = h('button', 'rp-btn primary', 'Start');
    const pickX = h('button', 'rp-btn', '✕');
    pickX.title = 'Cancel';
    this.pick.append(h('span', 'rp-title', 'Replay'), h('span', 'rp-hint', 'Click a bar on a chart to start there, or pick a date and time:'), this.pickDate, pickGo, pickX);
    pickGo.addEventListener('click', () => {
      const t = fromLocalInput(this.pickDate.value, getTimeZone());
      if (t !== null) cb.onStart(t);
    });
    pickX.addEventListener('click', () => cb.onExit());
    // ---- main row
    const back = h('button', 'rp-btn', '⏴');
    back.title = 'Step back (Left arrow; Shift = 10)';
    back.addEventListener('click', () => cb.onStep(-1));
    this.playBtn.title = 'Play / pause';
    this.playBtn.addEventListener('click', () => cb.onPlay());
    const fwd = h('button', 'rp-btn', '⏭');
    fwd.title = 'Step forward (Right arrow; Shift = 10)';
    fwd.addEventListener('click', () => cb.onStep(1));
    for (const s of SPEEDS) {
      const o = h('option', '', `${s}x`);
      o.value = String(s);
      this.speed.append(o);
    }
    this.speed.value = String(prefs.speed);
    this.speed.title = 'Speed: steps per second';
    this.speed.addEventListener('change', () => cb.onPrefs({ speed: Number(this.speed.value) }));
    this.unit.title = 'Step unit';
    this.unit.addEventListener('change', () => cb.onPrefs({ unit: this.unit.value as ReplayPrefs['unit'] }));
    this.date.type = 'datetime-local';
    const go = h('button', 'rp-btn', 'Go');
    go.title = 'Jump to date';
    go.addEventListener('click', () => {
      const t = fromLocalInput(this.date.value, getTimeZone());
      if (t !== null) cb.onJump(t);
    });
    const jr = h('button', 'rp-btn', 'Journal');
    jr.addEventListener('click', () => cb.onJournal());
    const x = h('button', 'rp-btn rp-x', '✕');
    x.title = 'Exit replay';
    x.addEventListener('click', () => cb.onExit());
    this.main.append(h('span', 'rp-title', 'Replay'), this.timeEl, back, this.playBtn, fwd, this.speed, this.unit, this.date, go, jr, x);
    // ---- trade row
    const q = num('Qty', prefs.qty, '1', 44);
    const p = num('$/pt', prefs.pointValue, 'any', 52);
    const s = num('SL pts', prefs.slPts, 'any', 66);
    const t = num('TP pts', prefs.tpPts, 'any', 66);
    this.qty = q.input;
    this.pv = p.input;
    this.sl = s.input;
    this.tp = t.input;
    this.slLabel = s.wrap.firstElementChild as HTMLElement;
    this.tpLabel = t.wrap.firstElementChild as HTMLElement;
    this.qty.addEventListener('change', () => cb.onPrefs({ qty: Math.max(1, Math.round(Number(this.qty.value)) || 1) }));
    this.pv.addEventListener('change', () => cb.onPrefs({ pointValue: Math.max(0, Number(this.pv.value) || 0) }));
    const levels = () => {
      const v = (i: HTMLInputElement) => (i.value.trim() === '' || !Number.isFinite(Number(i.value)) ? null : Number(i.value));
      if (this.flat) cb.onPrefs({ slPts: Math.max(0, v(this.sl) ?? 0), tpPts: Math.max(0, v(this.tp) ?? 0) });
      else cb.onLevels(v(this.sl), v(this.tp));
    };
    this.sl.addEventListener('change', levels);
    this.tp.addEventListener('change', levels);
    const setup = h('input', 'rp-in');
    setup.placeholder = 'setup';
    setup.value = prefs.setup;
    setup.style.width = '80px';
    setup.addEventListener('change', () => cb.onPrefs({ setup: setup.value.trim() }));
    const tags = h('input', 'rp-in');
    tags.placeholder = 'tags, comma';
    tags.value = prefs.tags;
    tags.style.width = '90px';
    tags.addEventListener('change', () => cb.onPrefs({ tags: tags.value.trim() }));
    this.buy.addEventListener('click', () => cb.onBuy());
    this.sell.addEventListener('click', () => cb.onSell());
    this.close.addEventListener('click', () => cb.onClose());
    this.trade.append(q.wrap, p.wrap, s.wrap, t.wrap, setup, tags, this.buy, this.sell, this.close, this.posEl, this.pnlEl);
    el.append(this.pick, this.main, this.trade, this.msg);
    el.addEventListener('keydown', (e) => e.stopPropagation()); // typing in the fields must not trigger chart shortcuts
    document.body.appendChild(el);
    this.setMode('hidden');
  }

  /** Step units: the available timeframes of the dataset (+ "chart"). */
  setUnits(units: readonly Timeframe[], cur: Timeframe | 'chart'): void {
    this.unit.textContent = '';
    for (const u of ['chart', ...units] as const) {
      const o = h('option', '', u === 'chart' ? 'Chart TF' : u);
      o.value = u;
      this.unit.append(o);
    }
    this.unit.value = units.includes(cur as Timeframe) || cur === 'chart' ? cur : 'chart';
  }

  setMode(m: 'hidden' | 'picking' | 'on', pickTime?: number): void {
    this.el.style.display = m === 'hidden' ? 'none' : '';
    this.pick.style.display = m === 'picking' ? '' : 'none';
    this.main.style.display = m === 'on' ? '' : 'none';
    this.trade.style.display = m === 'on' ? '' : 'none';
    if (m === 'picking') this.pickDate.value = toLocalInput(pickTime ?? Date.now() / 1000, getTimeZone());
    if (m === 'on') this.msg.textContent = '';
  }

  setMessage(text: string): void {
    this.msg.textContent = text;
  }

  update(s: BarState): void {
    this.tz = getTimeZone();
    this.timeEl.textContent = formatTime(s.time, 'datetime');
    this.timeEl.title = new Date(s.time * 1000).toISOString();
    this.playBtn.textContent = s.playing ? '⏸' : '▶';
    if (document.activeElement !== this.date) this.date.value = toLocalInput(s.time, this.tz);
    const flat = !s.pos;
    this.buy.disabled = this.sell.disabled = !flat;
    this.close.disabled = flat;
    if (flat !== this.flat) {
      this.flat = flat;
      this.slLabel.textContent = flat ? 'SL pts' : 'SL';
      this.tpLabel.textContent = flat ? 'TP pts' : 'TP';
    }
    if (s.pos) {
      const p = s.pos;
      if (document.activeElement !== this.sl) this.sl.value = p.sl === null ? '' : String(p.sl);
      if (document.activeElement !== this.tp) this.tp.value = p.tp === null ? '' : String(p.tp);
      this.posEl.textContent = `${p.side === 'long' ? 'LONG' : 'SHORT'} ${p.qty} @ ${p.entry}`;
      this.posEl.className = `rp-pos ${p.side}`;
      this.pnlEl.innerHTML = `Open <b class="${p.pts >= 0 ? 'up' : 'dn'}">${sgn(p.pts)} pts / ${sgn(p.usd)} $</b> · `;
    } else {
      this.posEl.textContent = 'Flat';
      this.posEl.className = 'rp-pos';
      this.pnlEl.textContent = '';
    }
    this.pnlEl.innerHTML += `Realized <b class="${s.realizedUsd >= 0 ? 'up' : 'dn'}">${sgn(s.realizedPts)} pts / ${sgn(s.realizedUsd)} $</b> (${s.trades})`;
    if (s.message !== undefined) this.msg.textContent = s.message;
  }

  /** Reflect prefs changed elsewhere (e.g. Sl / TP fields reset after a trade). */
  setLevelInputs(sl: number, tp: number): void {
    this.sl.value = String(sl || '');
    this.tp.value = String(tp || '');
  }

  destroy(): void {
    this.el.remove();
  }
}
