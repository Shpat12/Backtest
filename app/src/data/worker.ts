/// <reference lib="webworker" />
import type { Bars, DatasetInfo, Timeframe } from '../types';
import { encodeBars } from './binary';
import { parseCsv } from './csv';
import { resample } from './resample';
import { generateSampleBars, sampleInfo } from './sample';

export type WorkerRequest =
  | { type: 'load'; reqId: number; name: string; file?: File; text?: string; buffer?: ArrayBuffer }
  | { type: 'getBars'; reqId: number; id: string; tf: Timeframe }
  | { type: 'close'; reqId: number; id: string }
  | { type: 'sample'; reqId: number; bars: number };

export type WorkerResponse =
  | { type: 'loaded'; reqId: number; info: DatasetInfo }
  | { type: 'bars'; reqId: number; buffer: ArrayBuffer; ms: number }
  | { type: 'closed'; reqId: number }
  | { type: 'error'; reqId: number; message: string };

interface Entry {
  info: DatasetInfo;
  base: Bars;
  cache: Map<Timeframe, Bars>;
}

const datasets = new Map<string, Entry>();
let nextId = 1;
const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  try {
    switch (msg.type) {
      case 'load': {
        let text = msg.text;
        if (text === undefined) {
          if (msg.file) text = await msg.file.text();
          else if (msg.buffer) text = new TextDecoder('utf-8').decode(msg.buffer);
          else throw new Error('No data to load');
        }
        const parsed = parseCsv(text, msg.name);
        const id = `ds${nextId++}`;
        const info: DatasetInfo = { id, ...parsed.info };
        datasets.set(id, { info, base: parsed.bars, cache: new Map() });
        ctx.postMessage({ type: 'loaded', reqId: msg.reqId, info } satisfies WorkerResponse);
        break;
      }
      case 'sample': {
        const t0 = performance.now();
        const bars = generateSampleBars(msg.bars);
        const id = `ds${nextId++}`;
        const info = sampleInfo(id, bars, performance.now() - t0);
        datasets.set(id, { info, base: bars, cache: new Map() });
        ctx.postMessage({ type: 'loaded', reqId: msg.reqId, info } satisfies WorkerResponse);
        break;
      }
      case 'getBars': {
        const e = datasets.get(msg.id);
        if (!e) throw new Error(`Unknown dataset ${msg.id}`);
        const t0 = performance.now();
        let bars = e.cache.get(msg.tf);
        if (!bars) {
          bars = resample(e.base, e.info.baseTfSeconds, e.info.baseTimeframe, msg.tf);
          e.cache.set(msg.tf, bars);
        }
        const buffer = encodeBars(bars); // copy: the cached columns stay valid
        ctx.postMessage({ type: 'bars', reqId: msg.reqId, buffer, ms: performance.now() - t0 } satisfies WorkerResponse, [buffer]);
        break;
      }
      case 'close':
        datasets.delete(msg.id);
        ctx.postMessage({ type: 'closed', reqId: msg.reqId } satisfies WorkerResponse);
        break;
    }
  } catch (err) {
    ctx.postMessage({ type: 'error', reqId: msg.reqId, message: err instanceof Error ? err.message : String(err) } satisfies WorkerResponse);
  }
};
