/**
 * Indicator computation plumbing: compute context, result normalization + cache (keyed by the Bars
 * object and the inputs) and async handling with stale-result protection. DOM/chart free.
 */
import type { Bars, ChartPaneHandle, DataBackend, Timeframe } from '../types';
import { TIMEFRAME_SECONDS } from '../types';
import { GraphicsIndex } from './graphicsIndex';
import { isIndicatorResult } from './types';
import { replayTruncate } from '../replay/hook';
import type { ComputeContext, ComputeOutput, IndicatorDef, InputValues } from './types';

/** Normalized result of one compute. */
export interface Computed {
  plots: Record<string, Float64Array>;
  graphics: GraphicsIndex | null;
  /** IndicatorResult.info */
  info?: string;
}

export function normalizeOutput(out: ComputeOutput): Computed {
  if (isIndicatorResult(out)) {
    const g = out.graphics;
    const has = !!g && ((g.boxes?.length ?? 0) + (g.bands?.length ?? 0) + (g.lines?.length ?? 0) + (g.markers?.length ?? 0) + (g.labels?.length ?? 0) + (g.barColors?.length ?? 0) > 0);
    return { plots: out.plots ?? {}, graphics: has ? new GraphicsIndex(g!) : null, ...(out.info ? { info: out.info } : {}) };
  }
  return { plots: out, graphics: null };
}

/** Build the compute context of a pane: other timeframes come from the backend (cached there). */
export function makeComputeContext(pane: ChartPaneHandle, backend: DataBackend): ComputeContext {
  const datasetId = pane.datasetId();
  const info = datasetId ? backend.listDatasets().find((d) => d.id === datasetId) : undefined;
  return {
    symbol: pane.symbol() ?? '',
    tf: pane.timeframe(),
    baseTimeframe: info?.baseTimeframe ?? null,
    getBars(tf: Timeframe): Promise<Bars> {
      if (!datasetId || !info) return Promise.reject(new Error('getBars: no dataset is loaded'));
      if (!(tf in TIMEFRAME_SECONDS)) return Promise.reject(new Error(`getBars: unknown timeframe ${String(tf)}`));
      if (TIMEFRAME_SECONDS[tf] < info.baseTfSeconds) {
        return Promise.reject(new Error(`getBars: timeframe ${tf} is below the data's base timeframe ${info.baseTimeframe ?? info.baseTfSeconds + 's'}`));
      }
      // bar replay: other timeframes are cut at the replay time too (no lookahead through getBars)
      const symbol = info.symbol;
      return backend.getBars(datasetId, tf).then((b) => replayTruncate(symbol, b));
    },
  };
}

const CACHE_CAP = 24;
const cache = new WeakMap<Bars, Map<string, Computed | Promise<Computed>>>();

/** Cached compute result for (bars, key): a value, a pending promise, or undefined. */
export function peekComputed(bars: Bars, key: string): Computed | Promise<Computed> | undefined {
  return cache.get(bars)?.get(key);
}

/** Run (or reuse) the compute. Sync errors throw; async ones reject. Pending promises are cached and replaced by their value. */
export function getComputed(def: IndicatorDef, bars: Bars, inputs: InputValues, key: string, ctx: ComputeContext): Computed | Promise<Computed> {
  let m = cache.get(bars);
  if (!m) cache.set(bars, (m = new Map()));
  const hit = m.get(key);
  if (hit) return hit;
  const out = def.compute(bars, inputs, ctx);
  let res: Computed | Promise<Computed>;
  if (out instanceof Promise) {
    const mm = m;
    res = out.then(
      (o) => {
        const c = normalizeOutput(o);
        mm.set(key, c);
        return c;
      },
      (e) => {
        mm.delete(key);
        throw e;
      },
    );
  } else res = normalizeOutput(out);
  m.set(key, res);
  if (m.size > CACHE_CAP) m.delete(m.keys().next().value as string);
  return res;
}

/** Per-instance bookkeeping that lets late async results be recognized as stale. */
export class ComputeSlot {
  token = 0;
  pendingKey = '';
  pendingBars: Bars | null = null;
  /** Invalidate whatever is in flight. */
  cancel(): void {
    this.token++;
    this.pendingKey = '';
    this.pendingBars = null;
  }
}

export type ComputeState =
  | { state: 'ready'; value: Computed }
  | { state: 'pending' }
  | { state: 'error'; error: string };

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Request a result for (bars, inputs). Returns immediately: ready / pending / error. When pending, `settled`
 * is called once with the outcome, unless the request became stale meanwhile (slot cancelled or a newer
 * request made, or `isStale()` says the pane moved on to other data): stale outcomes are dropped.
 */
export function requestCompute(
  slot: ComputeSlot,
  def: IndicatorDef,
  bars: Bars,
  inputs: InputValues,
  key: string,
  ctx: ComputeContext,
  isStale: () => boolean,
  settled: (s: ComputeState) => void,
): ComputeState {
  if (slot.pendingBars === bars && slot.pendingKey === key) return { state: 'pending' };
  slot.cancel();
  let r: Computed | Promise<Computed>;
  try {
    r = getComputed(def, bars, inputs, key, ctx);
  } catch (e) {
    return { state: 'error', error: errMsg(e) };
  }
  if (!(r instanceof Promise)) return { state: 'ready', value: r };
  const token = slot.token;
  slot.pendingKey = key;
  slot.pendingBars = bars;
  r.then(
    (c) => {
      if (slot.token !== token || isStale()) return;
      slot.pendingKey = '';
      slot.pendingBars = null;
      settled({ state: 'ready', value: c });
    },
    (e) => {
      if (slot.token !== token || isStale()) return;
      slot.pendingKey = '';
      slot.pendingBars = null;
      settled({ state: 'error', error: errMsg(e) });
    },
  );
  return { state: 'pending' };
}
