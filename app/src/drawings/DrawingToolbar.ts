/** Left vertical tool bar (44px) rendered into the given element. */
import type { DrawingToolType, IndicatorSystem } from '../types';
import type { MagnetMode } from './tools';
import type { Controller } from './shared';

const S = 'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';
const svg = (inner: string): string => `<svg width="24" height="24" viewBox="0 0 24 24" ${S}>${inner}</svg>`;
const dot = (x: number, y: number): string => `<circle cx="${x}" cy="${y}" r="1.9" fill="currentColor" stroke="none"/>`;

const ICONS: Record<string, string> = {
  cursor: svg('<path d="M6 4l12 7.5-5.2 1.3L10.5 18z" fill="currentColor" fill-opacity=".25"/>'),
  trendline: svg(`<path d="M5 18L19 6"/>${dot(5, 18)}${dot(19, 6)}`),
  ray: svg(`<path d="M5 18L21 4.5"/>${dot(5, 18)}<path d="M13 11.3l.01 0" stroke-width="2.4"/>`),
  extended: svg(`<path d="M3 20L21 4"/>${dot(9, 14.7)}${dot(15, 9.3)}`),
  hline: svg(`<path d="M3 12h18"/>${dot(12, 12)}`),
  vline: svg(`<path d="M12 3v18"/>${dot(12, 12)}`),
  rect: svg(`<rect x="5" y="7" width="14" height="10" fill="currentColor" fill-opacity=".18"/>${dot(5, 7)}${dot(19, 17)}`),
  brush: svg('<path d="M4 19c3 0 3-3 5-3 1.5 0 1.5 2 .5 3-1 1-3 1.5-5.500 0z" fill="currentColor" fill-opacity=".25"/><path d="M9.500 16L18 6.500a1.800 1.800 0 0 1 2.500 2.500L12 17.500"/>'),
  fib: svg('<path d="M3 5h18M3 10h18M3 14h18M3 19h18" /><path d="M6 19L18 5" stroke-dasharray="2 2"/>'),
  gannbox: svg('<rect x="4" y="4" width="16" height="16"/><path d="M4 9.3h16M4 14.7h16M9.3 4v16M14.7 4v16M4 20L20 4" stroke-width="1.1"/>'),
  long: svg('<rect x="5" y="4" width="14" height="7" fill="#089981" fill-opacity=".35" stroke="#089981"/><rect x="5" y="11" width="14" height="6" fill="#f23645" fill-opacity=".35" stroke="#f23645"/><path d="M5 11h14"/><path d="M12 20v-3M10.5 18.5L12 20l1.5-1.5"/>'),
  short: svg('<rect x="5" y="7" width="14" height="6" fill="#f23645" fill-opacity=".35" stroke="#f23645"/><rect x="5" y="13" width="14" height="7" fill="#089981" fill-opacity=".35" stroke="#089981"/><path d="M5 13h14"/><path d="M12 4v3M10.5 5.5L12 4l1.5 1.5"/>'),
  avwap: svg(`<path d="M4 17c3-1 4-8 8-8s4 4 8 2" /><path d="M4 21V3" stroke-width="1.2" stroke-dasharray="2 2"/>${dot(4, 17)}<text x="9" y="21" font-size="6" fill="currentColor" stroke="none" font-family="sans-serif">VWAP</text>`),
  magnet: svg('<path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4z"/><path d="M6 8h4M14 8h4"/>'),
  lock: svg('<rect x="6" y="11" width="12" height="9" rx="1.5"/><path d="M9 11V8a3 3 0 0 1 6 0v3"/>'),
  unlock: svg('<rect x="6" y="11" width="12" height="9" rx="1.5"/><path d="M9 11V8a3 3 0 0 1 5.5-1.6"/>'),
  eye: svg('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>'),
  eyeOff: svg('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/><path d="M4 20L20 4"/>'),
  trash: svg('<path d="M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13M10 11v6M14 11v6"/>'),
};

interface ToolDef {
  tool: DrawingToolType | null;
  icon: string;
  label: string;
  shortcut: string;
}
export const TOOL_DEFS: ToolDef[] = [
  { tool: null, icon: 'cursor', label: 'Cursor', shortcut: 'Esc' },
  { tool: 'trendline', icon: 'trendline', label: 'Trend line', shortcut: 'Alt+T' },
  { tool: 'ray', icon: 'ray', label: 'Ray', shortcut: 'Alt+R' },
  { tool: 'extended', icon: 'extended', label: 'Extended line', shortcut: 'Alt+E' },
  { tool: 'hline', icon: 'hline', label: 'Horizontal line', shortcut: 'Alt+H' },
  { tool: 'vline', icon: 'vline', label: 'Vertical line', shortcut: 'Alt+V' },
  { tool: 'rect', icon: 'rect', label: 'Rectangle', shortcut: 'Alt+B' },
  { tool: 'brush', icon: 'brush', label: 'Brush', shortcut: 'Alt+P' },
  { tool: 'fib', icon: 'fib', label: 'Fib retracement', shortcut: 'Alt+F' },
  { tool: 'gannbox', icon: 'gannbox', label: 'Gann box', shortcut: 'Alt+G' },
  { tool: 'long', icon: 'long', label: 'Long position', shortcut: 'Alt+L' },
  { tool: 'short', icon: 'short', label: 'Short position', shortcut: 'Alt+S' },
  { tool: 'avwap', icon: 'avwap', label: 'Anchored VWAP', shortcut: 'Alt+W' },
];
/** Separator before these tools (toolbar groups). */
const GROUP_START = new Set<DrawingToolType>(['trendline', 'rect', 'long']);
const KEYS: Record<string, DrawingToolType> = {
  KeyT: 'trendline',
  KeyR: 'ray',
  KeyE: 'extended',
  KeyH: 'hline',
  KeyV: 'vline',
  KeyB: 'rect',
  KeyP: 'brush',
  KeyF: 'fib',
  KeyG: 'gannbox',
  KeyL: 'long',
  KeyS: 'short',
  KeyW: 'avwap',
};

const CSS = `
.trad-dtb { display:flex; flex-direction:column; align-items:center; gap:2px; width:44px; box-sizing:border-box;
  padding:6px 0; background:#131722; user-select:none; }
.trad-dtb button { width:36px; height:36px; display:flex; align-items:center; justify-content:center; padding:0;
  border:0; border-radius:4px; background:transparent; color:#b2b5be; cursor:pointer; }
.trad-dtb button:hover { background:#2a2e39; color:#fff; }
.trad-dtb button.active { background:#2962ff; color:#fff; }
.trad-dtb .sep { width:26px; height:1px; background:#2a2e39; margin:4px 0; }
.trad-dtb button.flag { color:#2962ff; }
.trad-menu { position:fixed; z-index:60; background:#1e222d; border:1px solid #2a2e39; border-radius:6px; padding:4px 0; min-width:170px;
  box-shadow:0 6px 20px rgba(0,0,0,.5); color:#d1d4dc; font:13px -apple-system,"Segoe UI",Roboto,sans-serif; user-select:none; }
.trad-menu .it { display:flex; align-items:center; gap:8px; padding:7px 12px; cursor:pointer; white-space:nowrap; }
.trad-menu .it:hover { background:#2a2e39; }
.trad-menu .it.dis { opacity:.45; pointer-events:none; }
.trad-menu .ck { width:14px; color:#2962ff; font-weight:700; }
`;

export interface ToolbarOpts {
  indicators?: Pick<IndicatorSystem, 'setHidden' | 'isHidden'>;
}

interface MenuItem {
  label: string;
  checked: boolean;
  disabled?: boolean;
  action(): void;
}

let openMenu: { el: HTMLElement; off: () => void } | null = null;
function closeMenu(): void {
  openMenu?.off();
  openMenu = null;
}
function showMenu(anchor: HTMLElement, items: MenuItem[]): void {
  closeMenu();
  const el = document.createElement('div');
  el.className = 'trad-menu';
  for (const it of items) {
    const row = document.createElement('div');
    row.className = 'it' + (it.disabled ? ' dis' : '');
    const ck = document.createElement('span');
    ck.className = 'ck';
    ck.textContent = it.checked ? '\u2713' : '';
    const tx = document.createElement('span');
    tx.textContent = it.label;
    row.append(ck, tx);
    row.addEventListener('click', () => {
      closeMenu();
      it.action();
    });
    el.append(row);
  }
  document.body.append(el);
  const r = anchor.getBoundingClientRect();
  el.style.left = `${Math.round(r.right + 6)}px`;
  el.style.top = `${Math.round(Math.min(r.top, innerHeight - el.offsetHeight - 8))}px`;
  const onDown = (e: Event): void => {
    if (!el.contains(e.target as Node)) closeMenu();
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') closeMenu();
  };
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('keydown', onKey, true);
  openMenu = {
    el,
    off: () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      el.remove();
    },
  };
}

export function createDrawingToolbar(el: HTMLElement, ctrl: Controller, onClear: () => void, opts: ToolbarOpts = {}): () => void {
  if (!document.getElementById('trad-dtb-style')) {
    const st = document.createElement('style');
    st.id = 'trad-dtb-style';
    st.textContent = CSS;
    document.head.appendChild(st);
  }
  const bar = document.createElement('div');
  bar.className = 'trad-dtb';
  const buttons: { tool: DrawingToolType | null; btn: HTMLButtonElement }[] = [];
  const addSep = (): void => {
    const sep = document.createElement('div');
    sep.className = 'sep';
    bar.appendChild(sep);
  };
  for (const def of TOOL_DEFS) {
    if (def.tool && GROUP_START.has(def.tool)) addSep();
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = ICONS[def.icon];
    b.title = `${def.label} (${def.shortcut})`;
    b.dataset.tool = def.tool ?? 'cursor';
    b.addEventListener('click', () => ctrl.setTool(def.tool));
    bar.appendChild(b);
    buttons.push({ tool: def.tool, btn: b });
  }
  addSep();
  const mkBtn = (icon: string, title: string, action: string, fn: (b: HTMLButtonElement) => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = ICONS[icon];
    b.title = title;
    b.dataset.action = action;
    b.addEventListener('click', () => fn(b));
    bar.appendChild(b);
    return b;
  };
  const magnet = mkBtn('magnet', 'Magnet', 'magnet', (b) => {
    const set = (m: MagnetMode) => () => ctrl.ui.setMagnet(m);
    const cur = ctrl.ui.magnet;
    showMenu(b, [
      { label: 'Off', checked: cur === 'off', action: set('off') },
      { label: 'Weak magnet', checked: cur === 'weak', action: set('weak') },
      { label: 'Strong magnet', checked: cur === 'strong', action: set('strong') },
    ]);
  });
  const lock = mkBtn('lock', 'Lock all drawings', 'lock', () => ctrl.ui.setLocked(!ctrl.ui.locked));
  const eye = mkBtn('eye', 'Hide', 'hide', (b) => {
    const ind = opts.indicators;
    const dh = ctrl.ui.hidden;
    const ih = ind ? ind.isHidden() : false;
    showMenu(b, [
      { label: 'Hide drawings', checked: dh, action: () => ctrl.ui.setHidden(!dh) },
      { label: 'Hide indicators', checked: ih, disabled: !ind, action: () => ind?.setHidden(!ih) },
      {
        label: 'Hide all',
        checked: dh && ih,
        action: () => {
          const target = !(dh && (ih || !ind));
          ctrl.ui.setHidden(target);
          ind?.setHidden(target);
        },
      },
    ]);
  });
  addSep();
  const trash = mkBtn('trash', 'Remove all drawings of this symbol', 'clear', onClear);
  void trash;
  el.appendChild(bar);

  const refreshUi = (): void => {
    magnet.classList.toggle('flag', ctrl.ui.magnet !== 'off');
    magnet.title = `Magnet: ${ctrl.ui.magnet}`;
    lock.innerHTML = ctrl.ui.locked ? ICONS.lock : ICONS.unlock;
    lock.classList.toggle('flag', ctrl.ui.locked);
    lock.title = ctrl.ui.locked ? 'Unlock all drawings' : 'Lock all drawings';
    eye.innerHTML = ctrl.ui.hidden ? ICONS.eyeOff : ICONS.eye;
    eye.classList.toggle('flag', ctrl.ui.hidden || !!opts.indicators?.isHidden());
  };
  refreshUi();
  const unsubUi = ctrl.ui.subscribe(refreshUi);

  const refresh = (): void => {
    const t = ctrl.getTool();
    for (const { tool, btn } of buttons) btn.classList.toggle('active', tool === t);
  };
  refresh();
  const unsub = ctrl.onToolChange(refresh);

  const onKey = (e: KeyboardEvent): void => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (e.altKey && !e.ctrlKey && !e.metaKey && KEYS[e.code]) {
      e.preventDefault();
      ctrl.setTool(KEYS[e.code]);
    } else if (e.key === 'Escape') {
      ctrl.setTool(null);
    }
  };
  window.addEventListener('keydown', onKey);

  return () => {
    unsub();
    unsubUi();
    closeMenu();
    window.removeEventListener('keydown', onKey);
    bar.remove();
  };
}
