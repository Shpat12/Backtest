/**
 * "Sync all charts": while the user pans / zooms a pane and the sync modifier is active (settings.syncKey), every other
 * pane of every window shows the same time span. Local panes are driven directly, other windows get a `view-range`
 * app event. Only user gestures trigger it (ChartPane.onUserRange), and a pane that receives a range never re-emits it,
 * so there is no feedback loop. At most one update per animation frame.
 */
import type { ChartPane } from './chart/ChartPane';
import type { Layout } from './chart/Layout';
import type { TimeRange } from './chart/timeRange';
import { getSettings } from './chart/settings';
import { isModActive } from './modifiers';
import { emitAppEvent, onAppEvent } from './sync';

/** Returns the `onUserRange` callback for the Layout; the remote side is wired to `getLayout()`. */
export function createViewSync(getLayout: () => Layout | undefined): (pane: ChartPane) => void {
  let pending: { pane: ChartPane; range: TimeRange } | null = null;
  let raf = 0;
  onAppEvent<TimeRange>('view-range', (r) => {
    if (r && Number.isFinite(r.from) && Number.isFinite(r.to)) getLayout()?.setTimeRange(r);
  });
  const flush = () => {
    raf = 0;
    const p = pending;
    pending = null;
    if (!p) return;
    getLayout()?.setTimeRange(p.range, p.pane);
    emitAppEvent('view-range', p.range);
  };
  return (pane) => {
    if (!isModActive(getSettings().syncKey)) return;
    const range = pane.getTimeRange();
    if (!range) return;
    pending = { pane, range };
    if (!raf) raf = requestAnimationFrame(flush);
  };
}
