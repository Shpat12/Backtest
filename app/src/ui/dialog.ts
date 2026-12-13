/**
 * Shared TradingView-style modal dialog + form controls.
 * Used by drawing settings, chart settings and indicator settings so they look the same.
 *
 *   const dlg = openDialog({
 *     title: 'Fib retracement',
 *     tabs: [{ label: 'Style', render: (el) => { el.append(row('Extend', select(...))) } }],
 *     onOk: () => commit(), onCancel: () => revert(),
 *   });
 *
 * Controls call `onChange` immediately (live preview); the caller reverts on Cancel.
 */
import './dialog.css';

export interface DialogTab {
  label: string;
  render(body: HTMLElement): void;
}

export interface DialogOptions {
  title: string;
  tabs: DialogTab[];
  /** Initially selected tab index. */
  tab?: number;
  onOk?(): void;
  /** Also called when closed with Esc, the X button or a click outside. */
  onCancel?(): void;
  /** Optional "Template" menu on the bottom left. */
  templates?: { label: string; action(): void }[];
  width?: number;
}

export interface DialogHandle {
  close(): void;
  /** Re-render the current tab (e.g. after applying a template). */
  refresh(): void;
  el: HTMLElement;
}

let openCount = 0;

/** True while any dialog is open (keyboard shortcuts elsewhere should ignore keys). */
export function isDialogOpen(): boolean {
  return openCount > 0;
}

export function openDialog(o: DialogOptions): DialogHandle {
  const backdrop = h('div', 'dlg-backdrop');
  const box = h('div', 'dlg');
  if (o.width) box.style.width = `${o.width}px`;
  const head = h('div', 'dlg-head');
  const title = h('div', 'dlg-title', o.title);
  const x = h('button', 'dlg-x', '✕');
  x.title = 'Close';
  head.append(title, x);
  const tabsEl = h('div', 'dlg-tabs');
  const body = h('div', 'dlg-body');
  const foot = h('div', 'dlg-foot');
  const left = h('div', 'dlg-foot-left');
  const cancel = h('button', 'dlg-btn', 'Cancel');
  const ok = h('button', 'dlg-btn primary', 'Ok');
  foot.append(left, cancel, ok);
  box.append(head, tabsEl, body, foot);
  backdrop.append(box);
  document.body.append(backdrop);
  openCount++;

  let cur = Math.min(o.tab ?? 0, o.tabs.length - 1);
  const tabBtns = o.tabs.map((t, i) => {
    const b = h('button', 'dlg-tab', t.label);
    b.addEventListener('click', () => {
      cur = i;
      renderTab();
    });
    tabsEl.append(b);
    return b;
  });
  if (o.tabs.length < 2) tabsEl.style.display = 'none';

  function renderTab(): void {
    tabBtns.forEach((b, i) => b.classList.toggle('on', i === cur));
    body.textContent = '';
    o.tabs[cur].render(body);
  }

  if (o.templates?.length) {
    const tb = h('button', 'dlg-btn ghost', 'Template ▾');
    const menu = h('div', 'dlg-menu');
    for (const t of o.templates) {
      const it = h('div', 'dlg-menu-item', t.label);
      it.addEventListener('click', () => {
        menu.classList.remove('open');
        t.action();
        renderTab();
      });
      menu.append(it);
    }
    tb.addEventListener('click', (e) => {
      e.stopPropagation();
      menu.classList.toggle('open');
    });
    box.addEventListener('click', () => menu.classList.remove('open'));
    left.append(tb, menu);
  }

  let closed = false;
  function close(): void {
    if (closed) return;
    closed = true;
    openCount--;
    window.removeEventListener('keydown', onKey, true);
    backdrop.remove();
  }
  function doCancel(): void {
    if (closed) return;
    close();
    o.onCancel?.();
  }
  function doOk(): void {
    if (closed) return;
    close();
    o.onOk?.();
  }
  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      doCancel();
    } else if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement)) {
      e.stopPropagation();
      e.preventDefault();
      doOk();
    } else {
      // keep app shortcuts (Delete, Alt+T, ...) away from the chart while typing in the dialog
      e.stopPropagation();
    }
  }
  window.addEventListener('keydown', onKey, true);
  x.addEventListener('click', doCancel);
  cancel.addEventListener('click', doCancel);
  ok.addEventListener('click', doOk);
  backdrop.addEventListener('pointerdown', (e) => {
    if (e.target === backdrop) doCancel();
  });

  // draggable by the header
  head.addEventListener('pointerdown', (e) => {
    if (e.target === x) return;
    const r = box.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    const move = (ev: PointerEvent) => {
      box.style.position = 'fixed';
      box.style.margin = '0';
      box.style.left = `${Math.max(0, Math.min(innerWidth - 80, ev.clientX - dx))}px`;
      box.style.top = `${Math.max(0, Math.min(innerHeight - 40, ev.clientY - dy))}px`;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });

  renderTab();
  return { close, refresh: renderTab, el: box };
}

// ---------------------------------------------------------------------------
// Layout helpers
// ---------------------------------------------------------------------------

/** A labelled row: label on the left, controls on the right. */
export function row(label: string | HTMLElement, ...controls: HTMLElement[]): HTMLElement {
  const r = h('div', 'dlg-row');
  const l = typeof label === 'string' ? h('div', 'dlg-label', label) : label;
  l.classList.add('dlg-label');
  const c = h('div', 'dlg-controls');
  c.append(...controls);
  r.append(l, c);
  return r;
}

/** A section heading inside a tab. */
export function section(title: string): HTMLElement {
  return h('div', 'dlg-section', title);
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

export function checkbox(value: boolean, onChange: (v: boolean) => void, label?: string): HTMLElement {
  const wrap = h('label', 'dlg-check');
  const i = document.createElement('input');
  i.type = 'checkbox';
  i.checked = value;
  i.addEventListener('change', () => onChange(i.checked));
  wrap.append(i);
  if (label) wrap.append(h('span', '', label));
  return wrap;
}

export function numberInput(
  value: number,
  onChange: (v: number) => void,
  opts: { min?: number; max?: number; step?: number; width?: number } = {},
): HTMLInputElement {
  const i = document.createElement('input');
  i.type = 'number';
  i.className = 'dlg-input';
  i.value = String(value);
  if (opts.min !== undefined) i.min = String(opts.min);
  if (opts.max !== undefined) i.max = String(opts.max);
  i.step = String(opts.step ?? 'any');
  if (opts.width) i.style.width = `${opts.width}px`;
  i.addEventListener('input', () => {
    const v = parseFloat(i.value);
    if (Number.isFinite(v)) onChange(v);
  });
  return i;
}

export function textInput(value: string, onChange: (v: string) => void, placeholder = ''): HTMLInputElement {
  const i = document.createElement('input');
  i.type = 'text';
  i.className = 'dlg-input';
  i.value = value;
  i.placeholder = placeholder;
  i.addEventListener('input', () => onChange(i.value));
  return i;
}

export function textArea(value: string, onChange: (v: string) => void, placeholder = 'Add text'): HTMLTextAreaElement {
  const t = document.createElement('textarea');
  t.className = 'dlg-textarea';
  t.value = value;
  t.placeholder = placeholder;
  t.addEventListener('input', () => onChange(t.value));
  return t;
}

export function select<T extends string | number>(
  value: T,
  options: readonly (T | { value: T; label: string })[],
  onChange: (v: T) => void,
): HTMLSelectElement {
  const s = document.createElement('select');
  s.className = 'dlg-select';
  const vals: T[] = [];
  for (const o of options) {
    const opt = document.createElement('option');
    const v = typeof o === 'object' ? o.value : o;
    opt.value = String(v);
    opt.textContent = typeof o === 'object' ? o.label : String(o);
    vals.push(v);
    s.append(opt);
  }
  s.value = String(value);
  s.addEventListener('change', () => onChange(vals[s.selectedIndex]));
  return s;
}

/** Segmented buttons, e.g. line width 1/2/3/4. */
export function segmented<T extends string | number>(
  value: T,
  options: readonly { value: T; label: string; title?: string }[],
  onChange: (v: T) => void,
): HTMLElement {
  const wrap = h('div', 'dlg-seg');
  const btns = options.map((o) => {
    const b = h('button', 'dlg-seg-btn', o.label);
    if (o.title) b.title = o.title;
    b.addEventListener('click', () => {
      btns.forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      onChange(o.value);
    });
    if (o.value === value) b.classList.add('on');
    wrap.append(b);
    return b;
  });
  return wrap;
}

export const PALETTE = [
  '#ffffff', '#d1d4dc', '#9598a1', '#787b86', '#5d606b', '#434651', '#2a2e39', '#000000',
  '#f23645', '#ff9800', '#ffeb3b', '#4caf50', '#089981', '#00bcd4', '#2962ff', '#673ab7',
  '#9c27b0', '#e91e63', '#f7525f', '#ffb74d', '#fff176', '#81c784', '#4dd0e1', '#90bff9',
];

/**
 * Color button with a popover: palette swatches, custom color input and opacity slider.
 * Value is a CSS color: "#rrggbb" or "rgba(r,g,b,a)".
 */
export function colorPicker(value: string, onChange: (v: string) => void, opts: { opacity?: boolean } = {}): HTMLElement {
  const withOpacity = opts.opacity ?? true;
  const btn = h('button', 'dlg-color');
  const sw = h('span', 'dlg-color-sw');
  btn.append(sw);
  let { hex, alpha } = parseColor(value);
  const paint = () => {
    sw.style.background = toCss(hex, alpha);
  };
  paint();
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    document.querySelectorAll('.dlg-pop').forEach((p) => p.remove());
    const pop = h('div', 'dlg-pop');
    const grid = h('div', 'dlg-pop-grid');
    for (const c of PALETTE) {
      const s = h('button', 'dlg-pop-sw');
      s.style.background = c;
      if (c.toLowerCase() === hex.toLowerCase()) s.classList.add('on');
      s.addEventListener('click', () => {
        hex = c;
        paint();
        onChange(toCss(hex, alpha));
        grid.querySelectorAll('.on').forEach((x) => x.classList.remove('on'));
        s.classList.add('on');
      });
      grid.append(s);
    }
    const custom = document.createElement('input');
    custom.type = 'color';
    custom.className = 'dlg-pop-custom';
    custom.value = hex;
    custom.addEventListener('input', () => {
      hex = custom.value;
      paint();
      onChange(toCss(hex, alpha));
    });
    pop.append(grid, row('Custom', custom));
    if (withOpacity) {
      const rng = document.createElement('input');
      rng.type = 'range';
      rng.min = '0';
      rng.max = '100';
      rng.value = String(Math.round(alpha * 100));
      rng.className = 'dlg-range';
      const pct = h('span', 'dlg-pct', `${rng.value}%`);
      rng.addEventListener('input', () => {
        alpha = Number(rng.value) / 100;
        pct.textContent = `${rng.value}%`;
        paint();
        onChange(toCss(hex, alpha));
      });
      pop.append(row('Opacity', rng, pct));
    }
    document.body.append(pop);
    const r = btn.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    pop.style.left = `${Math.min(innerWidth - pr.width - 8, r.left)}px`;
    pop.style.top = `${r.bottom + 6 + pr.height > innerHeight ? r.top - pr.height - 6 : r.bottom + 6}px`;
    const off = (ev: Event) => {
      if (!pop.contains(ev.target as Node)) {
        pop.remove();
        window.removeEventListener('pointerdown', off, true);
      }
    };
    window.addEventListener('pointerdown', off, true);
  });
  return btn;
}

export type LineDash = 'solid' | 'dashed' | 'dotted';

/** Line width + dash picker shown as one compact control. */
export function lineStylePicker(
  width: number,
  dash: LineDash,
  onChange: (width: number, dash: LineDash) => void,
): HTMLElement {
  const wrap = h('div', 'dlg-inline');
  wrap.append(
    segmented(width, [1, 2, 3, 4].map((w) => ({ value: w, label: `${w}px` })), (w) => {
      width = w;
      onChange(width, dash);
    }),
    segmented(
      dash,
      [
        { value: 'solid' as LineDash, label: '───', title: 'Solid' },
        { value: 'dashed' as LineDash, label: '- - -', title: 'Dashed' },
        { value: 'dotted' as LineDash, label: '·····', title: 'Dotted' },
      ],
      (d) => {
        dash = d;
        onChange(width, dash);
      },
    ),
  );
  return wrap;
}

// ---------------------------------------------------------------------------
// Color utils
// ---------------------------------------------------------------------------

export function parseColor(c: string): { hex: string; alpha: number } {
  c = c.trim();
  const m = c.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i);
  if (m) {
    const hx = (n: string) => Number(n).toString(16).padStart(2, '0');
    return { hex: `#${hx(m[1])}${hx(m[2])}${hx(m[3])}`, alpha: m[4] === undefined ? 1 : Number(m[4]) };
  }
  if (/^#[0-9a-f]{3}$/i.test(c)) return { hex: '#' + [...c.slice(1)].map((x) => x + x).join(''), alpha: 1 };
  if (/^#[0-9a-f]{8}$/i.test(c)) return { hex: c.slice(0, 7), alpha: parseInt(c.slice(7), 16) / 255 };
  if (/^#[0-9a-f]{6}$/i.test(c)) return { hex: c, alpha: 1 };
  return { hex: '#2962ff', alpha: 1 };
}

export function toCss(hex: string, alpha: number): string {
  if (alpha >= 1) return hex;
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.round(alpha * 100) / 100})`;
}

/** Same color with a different opacity. */
export function withAlpha(c: string, alpha: number): string {
  return toCss(parseColor(c).hex, alpha);
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  if (e instanceof HTMLButtonElement) e.type = 'button';
  return e;
}
