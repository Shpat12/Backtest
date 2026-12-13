/** "Show toolbars" (top toolbar + drawing toolbar): persisted per window, applied as the `hide-tb` class on <html>. */
import type { WindowLabel } from '../winctx';

export const toolbarsKey = (label: WindowLabel): string => `trad.toolbars.${label}`;

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function store(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** Visible by default; only an explicit '0' hides them. */
export function loadToolbarsVisible(label: WindowLabel, st: StorageLike | null = store()): boolean {
  try {
    return st?.getItem(toolbarsKey(label)) !== '0';
  } catch {
    return true;
  }
}

export function saveToolbarsVisible(label: WindowLabel, visible: boolean, st: StorageLike | null = store()): void {
  try {
    st?.setItem(toolbarsKey(label), visible ? '1' : '0');
  } catch {
    /* ignore */
  }
}

export function applyToolbarsVisible(visible: boolean): void {
  if (typeof document !== 'undefined') document.documentElement.classList.toggle('hide-tb', !visible);
}
