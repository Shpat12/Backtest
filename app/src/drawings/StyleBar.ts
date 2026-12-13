/** Small floating bar shown near the top of the pane while a drawing is selected. */
import type { Drawing } from '../types';
import type { Controller } from './shared';
import { withAlpha } from './tools';
import { isGlobalDrawing, setDrawingGlobal } from './model';

const COLORS = ['#2962ff', '#f23645', '#089981', '#ff9800', '#9c27b0', '#00bcd4', '#d1d4dc', '#787b86'];
const CSS = `
.trad-sb { position:fixed; z-index:50; display:none; align-items:center; gap:6px; padding:4px 6px; background:#1e222d;
  border:1px solid #2a2e39; border-radius:6px; box-shadow:0 2px 8px rgba(0,0,0,.5); color:#d1d4dc;
  font:12px -apple-system,"Segoe UI",Roboto,sans-serif; user-select:none; }
.trad-sb .sw { width:16px; height:16px; border-radius:3px; border:1px solid transparent; cursor:pointer; padding:0; }
.trad-sb .sw.on { border-color:#fff; }
.trad-sb .sp { width:1px; height:18px; background:#2a2e39; }
.trad-sb button.b { min-width:24px; height:24px; border:0; border-radius:4px; background:transparent; color:#d1d4dc; cursor:pointer; padding:0 4px; }
.trad-sb button.b:hover { background:#2a2e39; }
.trad-sb button.b.on { background:#2962ff; color:#fff; }
`;

export function createStyleBar(ctrl: Controller): () => void {
  if (!document.getElementById('trad-sb-style')) {
    const st = document.createElement('style');
    st.id = 'trad-sb-style';
    st.textContent = CSS;
    document.head.appendChild(st);
  }
  const bar = document.createElement('div');
  bar.className = 'trad-sb';
  bar.addEventListener('pointerdown', (e) => e.stopPropagation());

  const mk = (cls: string, html: string, title: string, fn: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.innerHTML = html;
    b.title = title;
    b.addEventListener('click', fn);
    bar.appendChild(b);
    return b;
  };
  const sep = (): void => {
    const s = document.createElement('div');
    s.className = 'sp';
    bar.appendChild(s);
  };
  const cur = (): Drawing | undefined => {
    const s = ctrl.selection;
    return s.id && s.symbol ? ctrl.store.find(s.symbol, s.id) : undefined;
  };
  const edit = (fn: (d: Drawing) => void): void => {
    const d = cur();
    if (!d || d.locked) return;
    fn(d);
    ctrl.store.changed(d.symbol);
    refresh();
  };

  const sw = COLORS.map((c) =>
    mk('sw', '', c, () =>
      edit((d) => {
        d.style.color = c;
        if (d.type === 'gannbox' && d.style.gann) {
          d.style.gann.color = c;
          d.style.gann.oneColor = true;
        }
        if (d.type === 'rect') d.style.fill = withAlpha(c, 0.15);
      }),
    ),
  );
  sw.forEach((b, i) => (b.style.background = COLORS[i]));
  sep();
  const wd = [1, 2, 3].map((w) => mk('b', String(w), `Line width ${w}`, () => edit((d) => ((d.style.width = w), d.style.gann && (d.style.gann.lineWidth = w)))));
  sep();
  const dashDefs: ['solid' | 'dashed' | 'dotted', string][] = [
    ['solid', '&#9472;'],
    ['dashed', '&#9548;'],
    ['dotted', '&#9676;'],
  ];
  const ds = dashDefs.map(([k, g]) => mk('b', g, `${k} line`, () => edit((d) => ((d.style.dash = k), d.style.gann && (d.style.gann.lineDash = k)))));
  sep();
  mk('b', '&#9881;', 'Settings', () => {
    const d = cur();
    const pane = ctrl.selection.pane;
    if (d && pane) ctrl.openSettings(d, pane);
  });
  const all = mk('b', '&#10064;&#10064;', 'Show in all charts (off: only in the chart where it was drawn)', () => {
    const d = cur();
    const pane = ctrl.selection.pane;
    if (!d || d.locked || !pane) return;
    setDrawingGlobal(d, !isGlobalDrawing(d), pane.id);
    ctrl.store.changed(d.symbol);
    refresh();
  });
  all.classList.add('all');
  const lock = mk('b', '&#128274;', 'Lock / unlock', () => {
    const d = cur();
    if (!d) return;
    d.locked = !d.locked;
    ctrl.store.changed(d.symbol);
    refresh();
  });
  mk('b', '&#128465;', 'Delete', () => {
    const s = ctrl.selection;
    if (s.id && s.symbol) {
      ctrl.store.remove(s.symbol, s.id);
      s.clear();
    }
  });
  document.body.appendChild(bar);

  let ro: ResizeObserver | null = null;
  let observed: HTMLElement | null = null;

  function refresh(): void {
    const d = cur();
    const pane = ctrl.selection.pane;
    if (!d || !pane) {
      bar.style.display = 'none';
      return;
    }
    sw.forEach((b, i) => b.classList.toggle('on', COLORS[i] === d.style.color));
    wd.forEach((b, i) => b.classList.toggle('on', d.style.width === i + 1));
    ds.forEach((b, i) => b.classList.toggle('on', d.style.dash === dashDefs[i][0]));
    all.classList.toggle('on', isGlobalDrawing(d));
    lock.classList.toggle('on', !!d.locked);
    lock.innerHTML = d.locked ? '&#128274;' : '&#128275;';
    position();
  }
  function position(): void {
    const pane = ctrl.selection.pane;
    if (!pane) return;
    bar.style.display = 'flex';
    const r = pane.container.getBoundingClientRect();
    bar.style.top = `${Math.round(r.top + 8)}px`;
    bar.style.left = `${Math.round(r.left + Math.max(0, (r.width - bar.offsetWidth) / 2))}px`;
    if (observed !== pane.container) {
      ro?.disconnect();
      observed = pane.container;
      ro = new ResizeObserver(position);
      ro.observe(observed);
    }
  }

  const unsubSel = ctrl.selection.subscribe(refresh);
  window.addEventListener('resize', position);
  return () => {
    unsubSel();
    window.removeEventListener('resize', position);
    ro?.disconnect();
    bar.remove();
  };
}
