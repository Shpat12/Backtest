/** Forward the crosshair of panes to the other window (for panes showing the same symbol) and show the one coming from it. */
import type { Layout } from './chart/Layout';
import { emitAppEvent, onAppEvent } from './sync';

interface Msg {
  sym: string | null;
  t: number | null;
}

/** Returns the `onLocalCrosshair` callback for the Layout; the remote side is wired to `getLayout()`. */
export function createCrosshairBridge(getLayout: () => Layout | undefined): (sym: string | null, t: number | null) => void {
  let pending: Msg | null = null;
  let raf = 0;
  onAppEvent<Msg>('crosshair', (m) => getLayout()?.setRemoteCrosshair(m.sym, m.t));
  const flush = () => {
    raf = 0;
    if (!pending) return;
    emitAppEvent('crosshair', pending);
    pending = null;
  };
  return (sym, t) => {
    pending = { sym, t }; // only the latest position per animation frame is sent
    if (t === null) {
      // leaving a pane: clear the other window right away
      if (raf) cancelAnimationFrame(raf);
      flush();
    } else if (!raf) {
      raf = requestAnimationFrame(flush);
    }
  };
}
