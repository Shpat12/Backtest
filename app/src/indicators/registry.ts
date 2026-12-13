import { BUILTINS } from './builtins';
import type { IndicatorDef } from './types';

const defs = new Map<string, IndicatorDef>();
const listeners = new Set<() => void>();
for (const d of BUILTINS) defs.set(d.id, d);

/** Register (or replace) an indicator at runtime. */
export function registerIndicator(def: IndicatorDef): void {
  defs.set(def.id, def);
  for (const cb of [...listeners]) cb();
}

export function unregisterIndicator(id: string): void {
  if (defs.delete(id)) for (const cb of [...listeners]) cb();
}

export function getIndicator(id: string): IndicatorDef | undefined {
  return defs.get(id);
}

export function listIndicators(): IndicatorDef[] {
  return [...defs.values()];
}

const refreshListeners = new Set<(defId: string) => void>();

/** Ask every pane to re-run the instances of an indicator (its `revision()` changed, e.g. a data file was loaded). */
export function refreshIndicator(defId: string): void {
  for (const cb of [...refreshListeners]) cb(defId);
}

/** Called by refreshIndicator. Returns unsubscribe. */
export function onIndicatorRefresh(cb: (defId: string) => void): () => void {
  refreshListeners.add(cb);
  return () => refreshListeners.delete(cb);
}

/** Called after registerIndicator / unregisterIndicator. Returns unsubscribe. */
export function onRegistryChanged(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
