/**
 * Which window this page is: the main window, or the second "charts" window (opened with `?window=charts2`).
 * Everything that must not collide between the two windows (pane ids, session key) is derived from here.
 */
export const MAIN_LABEL = 'main';
export const CHARTS_LABEL = 'charts2';
export type WindowLabel = typeof MAIN_LABEL | typeof CHARTS_LABEL;

export function windowLabelFromSearch(search: string): WindowLabel {
  return new URLSearchParams(search).get('window') === CHARTS_LABEL ? CHARTS_LABEL : MAIN_LABEL;
}

export const WINDOW_LABEL: WindowLabel = typeof location !== 'undefined' ? windowLabelFromSearch(location.search) : MAIN_LABEL;
export const IS_CHARTS_WINDOW = WINDOW_LABEL === CHARTS_LABEL;

/** Pane id of slot `slot` (1-based): `p1..p4` in the main window, `w2p1..` in the charts window (indicators are stored per pane id). */
export function paneIdFor(label: WindowLabel, slot: number): string {
  return label === CHARTS_LABEL ? `w2p${slot}` : `p${slot}`;
}

export const SESSION_KEYS: Record<WindowLabel, string> = {
  [MAIN_LABEL]: 'trad.session.v1',
  [CHARTS_LABEL]: 'trad.session.charts2.v1',
};

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}
