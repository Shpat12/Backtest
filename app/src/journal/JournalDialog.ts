/** The trade journal dialog: trades table + filters + editor, statistics, manual entry. */
import { openDialog, row, select, numberInput, textInput, textArea, section } from '../ui/dialog';
import type { DialogHandle } from '../ui/dialog';
import { formatTime, getTimeZone } from '../timefmt';
import { fromLocalInput, toLocalInput } from '../replay/time';
import { addTrade, deleteTrades, exportCsv, importCsv, loadJournal, onJournalChanged, updateTrade } from './store';
import { applyFilter, byHour, bySetup, byWeekday, computeStats } from './stats';
import type { Bucket, Filter, Stats } from './stats';
import { makeTrade } from './model';
import type { JournalTrade, Side } from './model';

export interface JournalOptions {
  /** Show a trade on the charts (the caller leaves the replay first). */
  onJump(t: JournalTrade): void;
  onError(e: unknown): void;
  /** Symbols of the open files, for the manual entry form. */
  symbols(): string[];
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

const f2 = (v: number) => (Math.round(v * 100) / 100).toString();
const sgn = (v: number) => (v > 0 ? '+' : '') + f2(v);
const dur = (s: number) => (s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${f2(s / 3600)}h` : `${f2(s / 86400)}d`);

export function drawEquity(cv: HTMLCanvasElement, equity: readonly number[]): void {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth || 600;
  const hh = cv.clientHeight || 160;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(hh * dpr);
  const g = cv.getContext('2d');
  if (!g) return;
  g.scale(dpr, dpr);
  g.fillStyle = '#131722';
  g.fillRect(0, 0, w, hh);
  const pts = [0, ...equity];
  if (pts.length < 2) {
    g.fillStyle = '#787b86';
    g.font = '12px sans-serif';
    g.fillText('No trades', 10, 20);
    return;
  }
  const lo = Math.min(...pts);
  const hi = Math.max(...pts);
  const span = hi - lo || 1;
  const pad = 8;
  const X = (i: number) => pad + (i / (pts.length - 1)) * (w - 2 * pad);
  const Y = (v: number) => hh - pad - ((v - lo) / span) * (hh - 2 * pad);
  g.strokeStyle = '#363a45';
  g.beginPath();
  g.moveTo(0, Y(0));
  g.lineTo(w, Y(0));
  g.stroke();
  g.strokeStyle = pts[pts.length - 1] >= 0 ? '#26a69a' : '#ef5350';
  g.lineWidth = 1.5;
  g.beginPath();
  pts.forEach((v, i) => (i ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v))));
  g.stroke();
  g.fillStyle = '#787b86';
  g.font = '11px sans-serif';
  g.fillText(`${f2(hi)} $`, 6, 12);
  g.fillText(`${f2(lo)} $`, 6, hh - 4);
}

function bucketTable(title: string, rows: Bucket[]): HTMLElement {
  const box = h('div', 'jr-bk');
  box.append(section(title));
  if (!rows.length) {
    box.append(h('div', 'jr-dim', 'no trades'));
    return box;
  }
  const max = Math.max(...rows.map((r) => Math.abs(r.pnlUsd)), 1);
  for (const r of rows) {
    const line = h('div', 'jr-bk-row');
    const bar = h('div', 'jr-bk-bar');
    const fill = h('div', r.pnlUsd >= 0 ? 'jr-fill up' : 'jr-fill dn');
    fill.style.width = `${(Math.abs(r.pnlUsd) / max) * 100}%`;
    bar.append(fill);
    line.append(h('span', 'jr-bk-k', r.key), bar, h('span', r.pnlUsd >= 0 ? 'jr-v up' : 'jr-v dn', `${sgn(r.pnlUsd)} $`), h('span', 'jr-dim', `${r.trades} tr · ${Math.round((r.wins / r.trades) * 100)}%`));
    box.append(line);
  }
  return box;
}

function statGrid(s: Stats): HTMLElement {
  const g = h('div', 'jr-stats');
  const cell = (k: string, v: string, cls = '') => {
    const c = h('div', 'jr-stat');
    c.append(h('div', 'jr-dim', k), h('div', `jr-sv ${cls}`, v));
    g.append(c);
  };
  cell('Trades', String(s.trades));
  cell('Win rate', `${f2(s.winRate * 100)}%`);
  cell('Net P&L', `${sgn(s.netUsd)} $`, s.netUsd >= 0 ? 'up' : 'dn');
  cell('Net points', sgn(s.netPoints), s.netPoints >= 0 ? 'up' : 'dn');
  cell('Avg win', `${f2(s.avgWin)} $`, 'up');
  cell('Avg loss', `${f2(s.avgLoss)} $`, 'dn');
  cell('Profit factor', s.profitFactor === null ? '-' : s.profitFactor === Infinity ? '∞' : f2(s.profitFactor));
  cell('Expectancy', `${sgn(s.expectancy)} $ / trade`);
  cell('Avg R', s.avgR === null ? '-' : f2(s.avgR));
  cell('Max drawdown', `${f2(s.maxDrawdown)} $`, s.maxDrawdown > 0 ? 'dn' : '');
  return g;
}

export function openJournalDialog(o: JournalOptions): DialogHandle {
  let all: JournalTrade[] = [];
  let sel: string | null = null;
  const flt: Filter & { from?: number | null; to?: number | null } = { result: 'all' };
  let tab = 0;
  const offs: (() => void)[] = [];

  const filtered = () => applyFilter(all, flt);
  const reload = () => {
    void loadJournal().then(
      (l) => {
        all = l;
        dlg.refresh();
      },
      (e) => o.onError(e),
    );
  };

  const dlg: DialogHandle = openDialog({
    title: 'Trade journal',
    width: 1040,
    tabs: [
      { label: 'Trades', render: (b) => renderTrades(b) },
      { label: 'Statistics', render: (b) => renderStats(b) },
      { label: 'Add trade', render: (b) => renderAdd(b) },
    ],
    tab,
    templates: [
      {
        label: 'Export CSV…',
        action: () =>
          void exportCsv(filtered()).then(
            (p) => p && alert(`Exported ${filtered().length} trades to ${p}`),
            (e) => o.onError(e),
          ),
      },
      {
        label: 'Import CSV…',
        action: () =>
          void importCsv().then(
            (r) => {
              if (r) alert(`Imported ${r.added} trades (${r.skipped} rows skipped, known trades ignored)`);
            },
            (e) => o.onError(e),
          ),
      },
    ],
    onOk: () => offs.forEach((f) => f()),
    onCancel: () => offs.forEach((f) => f()),
  });
  // remember the tab the user is on (the dialog re-renders the same tab on refresh)
  dlg.el.querySelectorAll('.dlg-tab').forEach((b, i) => b.addEventListener('click', () => (tab = i)));
  offs.push(onJournalChanged(reload));
  reload();

  // ---------------------------------------------------------------- trades tab
  function renderTrades(body: HTMLElement): void {
    const tz = getTimeZone();
    const dateIn = (cur: number | null | undefined, set: (t: number | null) => void, end: boolean) => {
      const i = h('input', 'dlg-input');
      i.type = 'date';
      i.style.width = '140px';
      if (cur != null) i.value = toLocalInput(cur, tz).slice(0, 10);
      i.addEventListener('change', () => {
        const t = i.value ? fromLocalInput(`${i.value}T${end ? '23:59' : '00:00'}`, tz) : null;
        set(t);
        dlg.refresh();
      });
      return i;
    };
    const uniq = (f: (t: JournalTrade) => string[]) => ['', ...[...new Set(all.flatMap(f))].filter(Boolean).sort()];
    const opt = (l: string[]) => l.map((v) => ({ value: v, label: v || 'all' }));
    const bar = h('div', 'dlg-inline jr-filters');
    bar.append(
      h('span', 'jr-dim', 'From'),
      dateIn(flt.from, (t) => (flt.from = t), false),
      h('span', 'jr-dim', 'to'),
      dateIn(flt.to, (t) => (flt.to = t), true),
      h('span', 'jr-dim', 'Symbol'),
      select(flt.symbol ?? '', opt(uniq((t) => [t.symbol])), (v) => ((flt.symbol = v), dlg.refresh())),
      h('span', 'jr-dim', 'Tag'),
      select(flt.tag ?? '', opt(uniq((t) => t.tags)), (v) => ((flt.tag = v), dlg.refresh())),
      h('span', 'jr-dim', 'Setup'),
      select(flt.setup ?? '', opt(uniq((t) => [t.setup])), (v) => ((flt.setup = v), dlg.refresh())),
      select(flt.result ?? 'all', ['all', 'win', 'loss'] as const, (v) => ((flt.result = v), dlg.refresh())),
    );
    body.append(bar);
    const list = filtered().sort((a, b) => b.exitTime - a.exitTime);
    const wrap = h('div', 'jr-table-wrap');
    const tbl = h('table', 'jr-table');
    const head = h('tr');
    for (const c of ['Exit time', 'Symbol', 'Side', 'Qty', 'Entry', 'Exit', 'Points', '$', 'R', 'Held', 'Setup', 'Tags', 'By']) head.append(h('th', '', c));
    tbl.append(head);
    for (const t of list) {
      const tr = h('tr', t.id === sel ? 'on' : '');
      const cells: [string, string?][] = [
        [formatTime(t.exitTime, 'datetime')],
        [t.symbol],
        [t.side === 'long' ? 'Long' : 'Short', t.side],
        [String(t.qty)],
        [String(t.entryPrice)],
        [String(t.exitPrice)],
        [sgn(t.pnlPoints), t.pnlPoints >= 0 ? 'up' : 'dn'],
        [sgn(t.pnlUsd), t.pnlUsd >= 0 ? 'up' : 'dn'],
        [t.r === null ? '' : f2(t.r)],
        [dur(t.durationSec)],
        [t.setup],
        [t.tags.join(', ')],
        [t.exitReason === 'manual' ? t.source : t.exitReason.toUpperCase()],
      ];
      for (const [v, cls] of cells) tr.append(h('td', cls ?? '', v));
      tr.title = t.note || '';
      tr.addEventListener('click', () => {
        sel = t.id;
        o.onJump(t);
        dlg.refresh();
      });
      tbl.append(tr);
    }
    wrap.append(tbl);
    body.append(wrap);
    if (!list.length) body.append(h('div', 'jr-dim jr-empty', all.length ? 'No trades match the filters.' : 'No trades yet. Close a trade in Replay or use "Add trade".'));
    body.append(h('div', 'jr-dim', `${list.length} of ${all.length} trades`));
    const t = all.find((x) => x.id === sel);
    if (t) body.append(editor(t));
  }

  function editor(t: JournalTrade): HTMLElement {
    const box = h('div', 'jr-edit');
    let setup = t.setup;
    let tags = t.tags.join(', ');
    let notes = t.notes;
    box.append(section(`Trade ${formatTime(t.entryTime, 'datetime')} → ${formatTime(t.exitTime, 'datetime')}  ${t.side} ${t.symbol}`));
    box.append(
      row('Setup', textInput(setup, (v) => (setup = v), 'setup name')),
      row('Tags', textInput(tags, (v) => (tags = v), 'comma separated')),
      row('Notes', textArea(notes, (v) => (notes = v), 'notes')),
    );
    if (t.note) box.append(h('div', 'jr-dim', t.note));
    if (t.entryShot || t.exitShot) box.append(h('div', 'jr-dim jr-sel', `Screenshots: ${[t.entryShot, t.exitShot].filter(Boolean).join('  |  ')}`));
    const bar = h('div', 'dlg-inline');
    const save = h('button', 'dlg-btn primary', 'Save');
    save.addEventListener('click', () => {
      void updateTrade({ ...t, setup: setup.trim(), tags: tags.split(',').map((x) => x.trim()).filter(Boolean), notes }).catch((e) => o.onError(e));
    });
    const del = h('button', 'dlg-btn', 'Delete');
    del.addEventListener('click', () => {
      if (!confirm('Delete this trade from the journal?')) return;
      sel = null;
      void deleteTrades([t.id]).catch((e) => o.onError(e));
    });
    const go = h('button', 'dlg-btn', 'Show on chart');
    go.addEventListener('click', () => {
      o.onJump(t);
      dlg.close();
      offs.forEach((f) => f());
    });
    bar.append(save, del, go);
    box.append(bar);
    return box;
  }

  // ---------------------------------------------------------------- stats tab
  function renderStats(body: HTMLElement): void {
    const list = filtered();
    const s = computeStats(list);
    body.append(h('div', 'jr-dim', `Statistics of the ${list.length} trades matching the filters of the Trades tab.`), statGrid(s));
    body.append(section('Equity curve ($, closed trades by exit time)'));
    const cv = h('canvas', 'jr-eq');
    body.append(cv);
    requestAnimationFrame(() => drawEquity(cv, s.equity));
    const tz = getTimeZone();
    const cols = h('div', 'jr-cols');
    cols.append(bucketTable('P&L by setup', bySetup(list)), bucketTable(`P&L by weekday (entry, ${tz})`, byWeekday(list, tz)), bucketTable(`P&L by hour (entry, ${tz})`, byHour(list, tz)));
    body.append(cols);
  }

  // ---------------------------------------------------------------- add trade tab
  function renderAdd(body: HTMLElement): void {
    const syms = o.symbols();
    const now = Math.floor(Date.now() / 1000);
    const tz = getTimeZone();
    const f = { symbol: syms[0] ?? '', side: 'long' as Side, entry: toLocalInput(now - 3600, tz), exit: toLocalInput(now, tz), ep: 0, xp: 0, qty: 1, pv: 20, sl: 0, tp: 0, setup: '', tags: '', notes: '' };
    const dt = (v: string, set: (s: string) => void) => {
      const i = h('input', 'dlg-input');
      i.type = 'datetime-local';
      i.style.width = '190px';
      i.value = v;
      i.addEventListener('input', () => set(i.value));
      return i;
    };
    const symIn = textInput(f.symbol, (v) => (f.symbol = v.trim()), 'e.g. NQ');
    symIn.setAttribute('list', 'jr-syms');
    const dl = h('datalist');
    dl.id = 'jr-syms';
    for (const s of syms) dl.append(Object.assign(h('option'), { value: s }));
    body.append(
      dl,
      row('Symbol', symIn),
      row('Side', select<Side>('long', ['long', 'short'], (v) => (f.side = v))),
      row(`Entry time (${tz})`, dt(f.entry, (v) => (f.entry = v))),
      row('Entry price', numberInput(0, (v) => (f.ep = v), { width: 110 })),
      row(`Exit time (${tz})`, dt(f.exit, (v) => (f.exit = v))),
      row('Exit price', numberInput(0, (v) => (f.xp = v), { width: 110 })),
      row('Quantity', numberInput(1, (v) => (f.qty = v), { min: 0, width: 80 })),
      row('$ per point', numberInput(20, (v) => (f.pv = v), { min: 0, width: 80 })),
      row('Stop (price, optional)', numberInput(0, (v) => (f.sl = v), { width: 110 })),
      row('Target (price, optional)', numberInput(0, (v) => (f.tp = v), { width: 110 })),
      row('Setup', textInput('', (v) => (f.setup = v.trim()), 'setup name')),
      row('Tags', textInput('', (v) => (f.tags = v), 'comma separated')),
      row('Notes', textArea('', (v) => (f.notes = v), 'notes')),
    );
    const add = h('button', 'dlg-btn primary', 'Add trade');
    const msg = h('span', 'jr-dim');
    add.addEventListener('click', () => {
      const et = fromLocalInput(f.entry, tz);
      const xt = fromLocalInput(f.exit, tz);
      if (!f.symbol || et === null || xt === null || !(f.ep > 0) || !(f.xp > 0) || !(f.qty > 0)) {
        msg.textContent = 'Fill in symbol, times, prices (> 0) and quantity.';
        return;
      }
      const t = makeTrade({
        symbol: f.symbol,
        side: f.side,
        entryTime: et,
        entryPrice: f.ep,
        exitTime: xt,
        exitPrice: f.xp,
        qty: f.qty,
        sl: f.sl > 0 ? f.sl : null,
        tp: f.tp > 0 ? f.tp : null,
        pointValue: f.pv,
        setup: f.setup,
        tags: f.tags.split(',').map((x) => x.trim()).filter(Boolean),
        notes: f.notes,
        source: 'manual',
        exitReason: 'manual',
      });
      void addTrade(t).then(
        () => {
          sel = t.id;
          msg.textContent = `Added: ${sgn(t.pnlPoints)} pts, ${sgn(t.pnlUsd)} $`;
        },
        (e) => o.onError(e),
      );
    });
    body.append(h('div', 'dlg-inline', ''), add, msg);
  }

  return dlg;
}
