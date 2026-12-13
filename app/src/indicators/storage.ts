import type { IndicatorInstance } from './types';
import type { InstanceTemplate } from './instance';

const K_INST = 'trad.indicators.v1.pane.';
const K_TPL = 'trad.indicators.v1.default.';
export const K_HIDDEN = 'trad.indicators.v1.hidden';

function read<T>(key: string, fallback: T): T {
  try {
    const s = localStorage.getItem(key);
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, v: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* quota / private mode */
  }
}

export function loadInstances(paneId: string): Partial<IndicatorInstance>[] {
  const v = read<unknown>(K_INST + paneId, []);
  return Array.isArray(v) ? (v as Partial<IndicatorInstance>[]).filter((x) => x && typeof x === 'object' && typeof x.defId === 'string') : [];
}
export function saveInstances(paneId: string, list: IndicatorInstance[]): void {
  write(K_INST + paneId, list);
}
export function loadTemplate(defId: string): Partial<InstanceTemplate> | null {
  return read<Partial<InstanceTemplate> | null>(K_TPL + defId, null);
}
export function saveTemplate(defId: string, t: InstanceTemplate | null): void {
  if (t) write(K_TPL + defId, t);
  else {
    try { localStorage.removeItem(K_TPL + defId); } catch { /* ignore */ }
  }
}
export function loadHidden(): boolean {
  return read<boolean>(K_HIDDEN, false) === true;
}
export function saveHidden(h: boolean): void {
  write(K_HIDDEN, h);
}
