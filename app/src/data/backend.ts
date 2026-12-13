import { decodeBars } from './binary';
import type { Bars, DataBackend, DatasetInfo, Timeframe } from '../types';
import type { WorkerRequest, WorkerResponse } from './worker';

type Req = WorkerRequest extends infer R ? (R extends { reqId: number } ? Omit<R, 'reqId'> : never) : never;

type Loaded = (datasets: DatasetInfo[]) => void;
type Failed = (err: unknown) => void;

const CSV_EXT = /\.(csv|txt)$/i;
/** Error text of a file that is gone (Rust: "cannot read '<path>': <os error>"). */
const MISSING_RE = /no such file|cannot find|not found|os error [23]\b|does not exist/i;

export interface RestoreResult {
  loaded: Map<string, DatasetInfo>;
  failed: { path: string; message: string; missing: boolean }[];
}

/** Tauri-only extras (reopen known paths); null in browser mode. */
export interface TauriLike extends DataBackend {
  openPaths(paths: string[]): Promise<DatasetInfo[]>;
  restorePaths(paths: string[]): Promise<RestoreResult>;
  /** Replace the local dataset list with the one of the Rust store (the other window may have opened / closed files). */
  syncDatasets(): Promise<DatasetInfo[]>;
}

/** Shared caching + de-duplication of getBars. */
abstract class BaseBackend implements DataBackend {
  abstract readonly kind: 'tauri' | 'browser';
  protected datasets: DatasetInfo[] = [];
  private barCache = new Map<string, Promise<Bars>>();

  abstract openFiles(): Promise<DatasetInfo[]>;
  abstract installDropHandler(onLoaded: Loaded, onError: Failed): void;
  protected abstract fetchBars(datasetId: string, tf: Timeframe): Promise<Bars>;
  protected abstract closeRemote(datasetId: string): Promise<void>;

  getBars(datasetId: string, tf: Timeframe): Promise<Bars> {
    const key = `${datasetId}|${tf}`;
    let p = this.barCache.get(key);
    if (!p) {
      p = this.fetchBars(datasetId, tf);
      this.barCache.set(key, p);
      p.catch(() => this.barCache.delete(key));
    }
    return p;
  }

  /** Forget cached bars of datasets that are gone. */
  protected dropCachesExcept(ids: Set<string>): void {
    for (const k of [...this.barCache.keys()]) if (!ids.has(k.slice(0, k.indexOf('|')))) this.barCache.delete(k);
  }

  listDatasets(): DatasetInfo[] {
    return this.datasets.slice();
  }

  async closeDataset(datasetId: string): Promise<void> {
    this.datasets = this.datasets.filter((d) => d.id !== datasetId);
    for (const k of [...this.barCache.keys()]) if (k.startsWith(datasetId + '|')) this.barCache.delete(k);
    await this.closeRemote(datasetId);
  }
}

// ---------------------------------------------------------------------------
// Tauri
// ---------------------------------------------------------------------------

class TauriBackend extends BaseBackend {
  readonly kind = 'tauri' as const;

  private async invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<T>(cmd, args);
  }

  private async loadPaths(paths: string[]): Promise<DatasetInfo[]> {
    const out: DatasetInfo[] = [];
    const errors: string[] = [];
    for (const path of paths) {
      try {
        const info = await this.invoke<DatasetInfo>('load_csv', { path });
        this.datasets.push(info);
        out.push(info);
      } catch (e) {
        errors.push(`${path.split(/[\\/]/).pop()}: ${typeof e === 'string' ? e : (e as Error)?.message ?? String(e)}`);
      }
    }
    if (errors.length && out.length === 0) throw new Error(errors.join('\n'));
    if (errors.length) console.warn('Some files failed to load:', errors);
    return out;
  }

  /** Open known paths (recent files). Paths that are already loaded return their existing dataset. */
  async openPaths(paths: string[]): Promise<DatasetInfo[]> {
    const have = (p: string) => this.datasets.find((d) => d.path === p);
    const out: DatasetInfo[] = [];
    for (const p of paths) {
      const d = have(p);
      if (d) out.push(d);
      else out.push(...(await this.loadPaths([p])));
    }
    return out;
  }

  /** Reload the files of a saved session in parallel. Datasets are registered in the saved order. */
  async restorePaths(paths: string[]): Promise<RestoreResult> {
    const uniq = [...new Set(paths)];
    const res = await Promise.allSettled(uniq.map((path) => this.invoke<DatasetInfo>('load_csv', { path })));
    const loaded = new Map<string, DatasetInfo>();
    const failed: { path: string; message: string; missing: boolean }[] = [];
    res.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        this.datasets.push(r.value);
        loaded.set(uniq[i], r.value);
      } else {
        const e = r.reason;
        const message = typeof e === 'string' ? e : (e as Error)?.message ?? String(e);
        failed.push({ path: uniq[i], message, missing: MISSING_RE.test(message) });
      }
    });
    return { loaded, failed };
  }

  async syncDatasets(): Promise<DatasetInfo[]> {
    const list = await this.invoke<DatasetInfo[]>('list_datasets');
    const ids = new Set(list.map((d) => d.id));
    this.datasets = list;
    this.dropCachesExcept(ids);
    return list.slice();
  }

  async openFiles(): Promise<DatasetInfo[]> {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const sel = await open({ multiple: true, filters: [{ name: 'CSV / text', extensions: ['csv', 'txt'] }] });
    if (!sel) return [];
    return this.loadPaths(Array.isArray(sel) ? sel : [sel]);
  }

  installDropHandler(onLoaded: Loaded, onError: Failed): void {
    void (async () => {
      const { getCurrentWebview } = await import('@tauri-apps/api/webview');
      await getCurrentWebview().onDragDropEvent((ev) => {
        if (ev.payload.type !== 'drop') return;
        const paths = ev.payload.paths.filter((p) => CSV_EXT.test(p));
        if (paths.length === 0) return;
        this.loadPaths(paths).then((d) => d.length && onLoaded(d), onError);
      });
    })().catch(onError);
  }

  protected async fetchBars(datasetId: string, tf: Timeframe): Promise<Bars> {
    const res = await this.invoke<ArrayBuffer | ArrayLike<number>>('get_bars', { datasetId, tf });
    if (res instanceof ArrayBuffer) return decodeBars(res);
    if (ArrayBuffer.isView(res)) {
      const v = res as ArrayBufferView;
      return decodeBars(v.byteOffset === 0 && v.byteLength === v.buffer.byteLength ? (v.buffer as ArrayBuffer) : (v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer));
    }
    return decodeBars(Uint8Array.from(res as ArrayLike<number>).buffer);
  }

  protected async closeRemote(datasetId: string): Promise<void> {
    await this.invoke('close_dataset', { datasetId });
  }
}

// ---------------------------------------------------------------------------
// Browser (Web Worker)
// ---------------------------------------------------------------------------

export interface BrowserLike extends DataBackend {
  loadSample(bars: number): Promise<DatasetInfo>;
}

class BrowserBackend extends BaseBackend implements BrowserLike {
  readonly kind = 'browser' as const;
  private worker: Worker | null = null;
  private reqs = new Map<number, { resolve: (r: WorkerResponse) => void; reject: (e: Error) => void }>();
  private nextReq = 1;
  private input: HTMLInputElement | null = null;
  /** ms the worker spent on the last getBars calls (for benchmarks). */
  lastGetBarsMs = 0;

  private getWorker(): Worker {
    if (!this.worker) {
      const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (ev: MessageEvent<WorkerResponse>) => {
        const r = ev.data;
        const h = this.reqs.get(r.reqId);
        if (!h) return;
        this.reqs.delete(r.reqId);
        if (r.type === 'error') h.reject(new Error(r.message));
        else h.resolve(r);
      };
      w.onerror = (ev) => {
        const err = new Error(ev.message || 'Worker error');
        for (const h of this.reqs.values()) h.reject(err);
        this.reqs.clear();
      };
      this.worker = w;
    }
    return this.worker;
  }

  private request(msg: Req, transfer: Transferable[] = []): Promise<WorkerResponse> {
    const reqId = this.nextReq++;
    return new Promise((resolve, reject) => {
      this.reqs.set(reqId, { resolve, reject });
      this.getWorker().postMessage({ ...msg, reqId }, transfer);
    });
  }

  private async loadFile(file: File): Promise<DatasetInfo> {
    const r = await this.request({ type: 'load', name: file.name, file });
    if (r.type !== 'loaded') throw new Error('Unexpected worker response');
    this.datasets.push(r.info);
    return r.info;
  }

  async loadFiles(files: File[]): Promise<DatasetInfo[]> {
    const out: DatasetInfo[] = [];
    const errors: string[] = [];
    for (const f of files) {
      try {
        out.push(await this.loadFile(f));
      } catch (e) {
        errors.push(`${f.name}: ${(e as Error).message}`);
      }
    }
    if (errors.length && out.length === 0) throw new Error(errors.join('\n'));
    if (errors.length) console.warn('Some files failed to load:', errors);
    return out;
  }

  async loadSample(bars: number): Promise<DatasetInfo> {
    const r = await this.request({ type: 'sample', bars });
    if (r.type !== 'loaded') throw new Error('Unexpected worker response');
    this.datasets.push(r.info);
    return r.info;
  }

  openFiles(): Promise<DatasetInfo[]> {
    if (!this.input) {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.accept = '.csv,.txt';
      input.style.display = 'none';
      document.body.appendChild(input);
      this.input = input;
    }
    const input = this.input;
    return new Promise((resolve, reject) => {
      const done = (files: File[]) => {
        input.value = '';
        if (files.length === 0) resolve([]);
        else this.loadFiles(files).then(resolve, reject);
      };
      input.addEventListener('change', () => done(Array.from(input.files ?? [])), { once: true });
      input.addEventListener('cancel', () => done([]), { once: true });
      input.click();
    });
  }

  installDropHandler(onLoaded: Loaded, onError: Failed): void {
    document.addEventListener('dragover', (e) => e.preventDefault());
    document.addEventListener('drop', (e) => {
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files ?? []).filter((f) => CSV_EXT.test(f.name));
      if (files.length === 0) return;
      this.loadFiles(files).then((d) => d.length && onLoaded(d), onError);
    });
  }

  protected async fetchBars(datasetId: string, tf: Timeframe): Promise<Bars> {
    const r = await this.request({ type: 'getBars', id: datasetId, tf });
    if (r.type !== 'bars') throw new Error('Unexpected worker response');
    this.lastGetBarsMs = r.ms;
    return decodeBars(r.buffer);
  }

  protected async closeRemote(datasetId: string): Promise<void> {
    await this.request({ type: 'close', id: datasetId });
  }
}

export function createBackend(): DataBackend {
  return '__TAURI_INTERNALS__' in window ? new TauriBackend() : new BrowserBackend();
}

export function asTauriBackend(b: DataBackend): TauriLike | null {
  return typeof (b as Partial<TauriLike>).restorePaths === 'function' ? (b as TauriLike) : null;
}

/** Browser-mode extras (sample data); null in Tauri mode. */
export function asBrowserBackend(b: DataBackend): BrowserLike | null {
  return typeof (b as Partial<BrowserLike>).loadSample === 'function' ? (b as BrowserLike) : null;
}
