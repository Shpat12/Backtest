/** The replay of this window, as seen by the chart panes and the indicator compute context (see engine.ts). */
import type { Bars } from '../types';
import type { ReplayEngine } from './engine';

let active: ReplayEngine | null = null;

export function setActiveReplay(e: ReplayEngine | null): void {
  active = e;
}
export function getActiveReplay(): ReplayEngine | null {
  return active;
}

/** `src` cut at the replay time when a replay of `symbol` is running; `src` itself otherwise. */
export function replayTruncate(symbol: string | null | undefined, src: Bars): Bars {
  return active && symbol && symbol === active.symbol ? active.viewFor(src) : src;
}
