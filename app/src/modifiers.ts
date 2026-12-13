/**
 * Configurable modifier keys ("shortcuts" settings). A spec is one of:
 *   'capslock' | 'alt' | 'ctrl' | 'shift' | 'meta'   a modifier (CapsLock: on = active)
 *   'key:g'                                          a letter / digit key, active while held
 *   'always' | 'off'
 * The live state (modifiers + held keys) is tracked from window-level capture listeners, so any code can ask
 * `isModActive(spec)` without having an event at hand (e.g. from a chart range-change callback).
 */
export interface ModState {
  alt: boolean;
  ctrl: boolean;
  shift: boolean;
  meta: boolean;
  caps: boolean;
  keys: ReadonlySet<string>;
}

const FIXED = ['capslock', 'alt', 'ctrl', 'shift', 'meta', 'always', 'off'];

export function isModSpec(v: unknown): v is string {
  return typeof v === 'string' && (FIXED.includes(v) || /^key:[a-z0-9]$/.test(v));
}

/** Is `spec` active in state `st`? Unknown specs are inactive. */
export function isModActive(spec: string, st: ModState = modState()): boolean {
  switch (spec) {
    case 'always':
      return true;
    case 'capslock':
      return st.caps;
    case 'alt':
      return st.alt;
    case 'ctrl':
      return st.ctrl;
    case 'shift':
      return st.shift;
    case 'meta':
      return st.meta;
    default:
      return spec.startsWith('key:') && st.keys.has(spec.slice(4));
  }
}

export const MOD_OPTIONS: { value: string; label: string }[] = [
  { value: 'capslock', label: 'CapsLock (on)' },
  { value: 'alt', label: 'Alt' },
  { value: 'ctrl', label: 'Ctrl' },
  { value: 'shift', label: 'Shift' },
  { value: 'meta', label: 'Meta / Win' },
  { value: 'always', label: 'Always on' },
  { value: 'off', label: 'Off' },
];

// ------------------------------------------------------------------------------------ live state
const held = new Set<string>();
const live = { alt: false, ctrl: false, shift: false, meta: false, caps: false };
let installed = false;

export function modState(): ModState {
  install();
  return { ...live, keys: held };
}

function take(e: KeyboardEvent | MouseEvent): void {
  live.alt = e.altKey;
  live.ctrl = e.ctrlKey;
  live.shift = e.shiftKey;
  live.meta = e.metaKey;
  if (typeof e.getModifierState === 'function') live.caps = e.getModifierState('CapsLock');
}

function install(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const cap = { capture: true, passive: true } as const;
  window.addEventListener('keydown', (e) => {
    take(e);
    if (e.key.length === 1) held.add(e.key.toLowerCase());
  }, cap);
  window.addEventListener('keyup', (e) => {
    take(e);
    if (e.key.length === 1) held.delete(e.key.toLowerCase());
  }, cap);
  for (const t of ['pointerdown', 'pointermove', 'mousedown', 'mousemove', 'wheel'] as const) window.addEventListener(t, take as EventListener, cap);
  window.addEventListener('blur', () => {
    held.clear();
    live.alt = live.ctrl = live.shift = live.meta = false;
  });
}
install();
