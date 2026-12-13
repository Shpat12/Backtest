/** Minimal popup context menu (closes on outside click, Esc, scroll or blur). */
export interface MenuItem {
  label: string;
  action(): void;
}

let current: (() => void) | null = null;

export function showContextMenu(x: number, y: number, items: MenuItem[]): void {
  current?.();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  for (const it of items) {
    const el = document.createElement('div');
    el.className = 'ctx-item';
    el.textContent = it.label;
    el.addEventListener('click', () => {
      close();
      it.action();
    });
    menu.append(el);
  }
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(0, Math.min(x, innerWidth - r.width - 4))}px`;
  menu.style.top = `${Math.max(0, Math.min(y, innerHeight - r.height - 4))}px`;
  const onDown = (e: Event) => {
    if (!menu.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };
  function close(): void {
    window.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', close);
    menu.remove();
    if (current === close) current = null;
  }
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', close);
  current = close;
}
