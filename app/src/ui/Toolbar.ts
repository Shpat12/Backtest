import type { LayoutKind } from '../chart/Layout';
import { showContextMenu } from './ContextMenu';

const ICONS: Record<LayoutKind, string> = {
  '1': '<svg viewBox="0 0 20 20" width="20" height="20"><rect x="3" y="4" width="14" height="12" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  '2': '<svg viewBox="0 0 20 20" width="20" height="20"><rect x="3" y="4" width="14" height="12" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10 4v12" stroke="currentColor" stroke-width="1.5"/></svg>',
  '2v': '<svg viewBox="0 0 20 20" width="20" height="20"><rect x="3" y="4" width="14" height="12" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M3 10h14" stroke="currentColor" stroke-width="1.5"/></svg>',
  '4': '<svg viewBox="0 0 20 20" width="20" height="20"><rect x="3" y="4" width="14" height="12" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10 4v12M3 10h14" stroke="currentColor" stroke-width="1.5"/></svg>',
};
const LAYOUT_TITLES: Record<LayoutKind, string> = { '1': 'Single chart', '2': 'Two charts side by side', '2v': 'Two charts stacked', '4': 'Four charts (2x2)' };

export interface ToolbarOptions {
  toolbarEl: HTMLElement;
  statusEl: HTMLElement;
  backendKind: 'tauri' | 'browser';
  /** Provide to show the "Sample" button (browser mode only). */
  onSample?: () => void;
  onOpen: () => void;
  /** Provide (Tauri only) to show the recent-files dropdown next to "Open CSV". */
  recent?: { list: () => string[]; onOpen: (path: string) => void; onClear: () => void };
  onLayout: (k: LayoutKind) => void;
  onVolume: (v: boolean) => void;
  onIndicators: () => void;
  onSettings: () => void;
  /** "Replay": bar replay start / exit. */
  onReplay?: () => void;
  /** "Journal": the trade journal. */
  onJournal?: () => void;
  /** Camera button / Ctrl+Alt+S. */
  onScreenshot?: () => void;
  /** Open (or focus) the second charts window. */
  onNewWindow?: () => void;
  volumeVisible: boolean;
  layout: LayoutKind;
}

export interface StatusInfo {
  datasets: number;
  rows: number;
  parseMs: number | null;
  renderMs: number | null;
}

export class Toolbar {
  private layoutBtns = new Map<LayoutKind, HTMLButtonElement>();
  private volBtn: HTMLButtonElement;
  private replayBtn: HTMLButtonElement | null = null;
  private statusEl: HTMLElement;
  private kind: 'tauri' | 'browser';
  private toast: HTMLElement;
  private toastTimer = 0;
  private busy: string | null = null;
  private lastStatus: StatusInfo = { datasets: 0, rows: 0, parseMs: null, renderMs: null };

  constructor(o: ToolbarOptions) {
    this.statusEl = o.statusEl;
    this.kind = o.backendKind;
    const el = o.toolbarEl;
    el.innerHTML = '';
    const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, html = '', title = ''): HTMLElementTagNameMap[K] => {
      const e = document.createElement(tag);
      e.className = cls;
      e.innerHTML = html;
      if (title) e.title = title;
      return e;
    };
    el.appendChild(mk('div', 'app-name', 'Backtest'));
    const open = mk('button', 'tb-btn primary', 'Open CSV', 'Open CSV files (Ctrl+O)');
    open.addEventListener('click', () => o.onOpen());
    el.appendChild(open);
    if (o.recent) {
      const r = o.recent;
      open.classList.add('split');
      const dd = mk('button', 'tb-btn primary split-dd', '&#9662;', 'Recent files (Ctrl+Shift+O reopens the last one)');
      dd.id = 'tb-recent';
      dd.addEventListener('click', () => {
        const b = dd.getBoundingClientRect();
        const list = r.list();
        const base = (p: string) => p.split(/[\\/]/).pop() || p;
        showContextMenu(
          b.left,
          b.bottom + 2,
          list.length === 0
            ? [{ label: '(no recent files)', action: () => undefined }]
            : [...list.map((p) => ({ label: base(p), action: () => r.onOpen(p) })), { label: 'Clear list', action: () => r.onClear() }],
        );
      });
      el.appendChild(dd);
    }
    if (o.onSample) {
      const s = mk('button', 'tb-btn', 'Sample', 'Load 1,000,000 synthetic M1 bars');
      s.addEventListener('click', () => o.onSample!());
      el.appendChild(s);
    }
    el.appendChild(mk('div', 'tb-sep'));
    const grp = mk('div', 'tb-group');
    for (const k of ['1', '2', '2v', '4'] as LayoutKind[]) {
      const b = mk('button', 'tb-btn icon', ICONS[k], LAYOUT_TITLES[k]);
      b.addEventListener('click', () => o.onLayout(k));
      grp.appendChild(b);
      this.layoutBtns.set(k, b);
    }
    el.appendChild(grp);
    el.appendChild(mk('div', 'tb-sep'));
    this.volBtn = mk('button', 'tb-btn', 'Volume', 'Show / hide volume');
    this.volBtn.addEventListener('click', () => o.onVolume(!this.volBtn.classList.contains('on')));
    el.appendChild(this.volBtn);
    el.appendChild(mk('div', 'tb-sep'));
    const ind = mk('button', 'tb-btn', '<span class="tb-fx">ƒx</span>Indicators', 'Indicators');
    ind.id = 'tb-indicators';
    ind.addEventListener('click', () => o.onIndicators());
    el.appendChild(ind);
    if (o.onReplay) {
      const rp = mk('button', 'tb-btn', '⏵ Replay', 'Bar replay: hide the bars after a chosen time and step / play forward, with paper trading');
      rp.id = 'tb-replay';
      rp.addEventListener('click', () => o.onReplay!());
      el.appendChild(rp);
      this.replayBtn = rp;
    }
    if (o.onJournal) {
      const jr = mk('button', 'tb-btn', 'Journal', 'Trade journal: closed trades, statistics, manual entries');
      jr.id = 'tb-journal';
      jr.addEventListener('click', () => o.onJournal!());
      el.appendChild(jr);
    }
    el.appendChild(mk('div', 'tb-grow'));
    const nw = mk(
      'button',
      'tb-btn icon',
      '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="2.5" y="5.5" width="10" height="9" rx="1.2"/><path d="M7.5 5.5v-2a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-2M15 6.5v4M13 8.5h4"/></svg>',
      'New window: a second charts window for another monitor (Ctrl+Shift+N)',
    );
    nw.id = 'tb-newwindow';
    nw.addEventListener('click', () => o.onNewWindow?.());
    if (o.onNewWindow) el.appendChild(nw);
    if (o.onScreenshot) {
      const cam = mk(
        'button',
        'tb-btn icon',
        '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M2.5 6.5h3l1.2-2h6.6l1.2 2h3v9h-15z"/><circle cx="10" cy="10.5" r="3"/></svg>',
        'Screenshot of all charts (Ctrl+Alt+S); hold the screenshot modifier (Chart settings > Shortcuts) for the active chart only',
      );
      cam.id = 'tb-screenshot';
      cam.addEventListener('click', () => o.onScreenshot!());
      el.appendChild(cam);
    }
    const gear = mk(
      'button',
      'tb-btn icon',
      '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><circle cx="10" cy="10" r="2.6"/><path d="M10 2.5l1.3 1.9 2.3-.5.6 2.3 2.2.9-.9 2.2 1.4 1.9-1.9 1.4.1 2.3-2.3.3-1.2 2-2-1.2-2 1.2-1.2-2-2.3-.3.1-2.3-1.9-1.4 1.4-1.9-.9-2.2 2.2-.9.6-2.3 2.3.5z"/></svg>',
      'Chart settings',
    );
    gear.id = 'tb-settings';
    gear.addEventListener('click', () => o.onSettings());
    el.appendChild(gear);

    this.toast = mk('div', 'toast');
    this.toast.style.display = 'none';
    document.body.appendChild(this.toast);

    this.setLayout(o.layout);
    this.setVolume(o.volumeVisible);
    this.setStatus({ datasets: 0, rows: 0, parseMs: null, renderMs: null });
  }

  setLayout(k: LayoutKind): void {
    for (const [kk, b] of this.layoutBtns) b.classList.toggle('on', kk === k);
  }

  setReplayOn(on: boolean): void {
    this.replayBtn?.classList.toggle('on', on);
  }

  setVolume(v: boolean): void {
    this.volBtn.classList.toggle('on', v);
  }

  /** Show a transient message ("Restoring session...") in the status bar; null to clear. */
  setBusy(msg: string | null): void {
    this.busy = msg;
    this.setStatus(this.lastStatus);
  }

  setStatus(s: StatusInfo): void {
    this.lastStatus = s;
    const fmt = (n: number) => n.toLocaleString('en-US');
    const ms = (v: number | null) => (v === null ? '-' : `${Math.round(v)} ms`);
    this.statusEl.innerHTML =
      (this.busy ? `<span class="busy">${this.busy}</span>` : '') +
      `<span>Datasets: <b>${s.datasets}</b></span><span>Rows: <b>${fmt(s.rows)}</b></span>` +
      `<span>Parse: <b>${ms(s.parseMs)}</b></span><span>Render: <b>${ms(s.renderMs)}</b></span>` +
      `<span class="grow"></span><span>${this.kind === 'tauri' ? 'Rust engine' : 'Browser (worker)'}</span>`;
  }

  showError(err: unknown): void {
    const msg = typeof err === 'string' ? err : err instanceof Error ? err.message : JSON.stringify(err);
    this.toast.innerHTML = '';
    const t = document.createElement('span');
    t.textContent = msg;
    const x = document.createElement('button');
    x.className = 'toast-x';
    x.textContent = '×';
    x.title = 'Dismiss';
    x.addEventListener('click', () => (this.toast.style.display = 'none'));
    this.toast.append(t, x);
    this.toast.style.display = 'flex';
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (this.toast.style.display = 'none'), 12000);
    console.error(err);
  }
}
