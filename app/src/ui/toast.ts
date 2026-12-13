/** Small dismissible message at the bottom right (used by the charts window, which has no toolbar / status bar). */
let el: HTMLElement | null = null;
let timer = 0;

export function showToast(msg: unknown, opts: { sticky?: boolean } = {}): void {
  const text = typeof msg === 'string' ? msg : msg instanceof Error ? msg.message : JSON.stringify(msg);
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    document.body.appendChild(el);
  }
  const box = el;
  box.innerHTML = '';
  const t = document.createElement('span');
  t.textContent = text;
  const x = document.createElement('button');
  x.className = 'toast-x';
  x.textContent = '×';
  x.title = 'Dismiss';
  x.addEventListener('click', () => (box.style.display = 'none'));
  box.append(t, x);
  box.style.display = 'flex';
  clearTimeout(timer);
  if (!opts.sticky) timer = window.setTimeout(() => (box.style.display = 'none'), 12000);
}
