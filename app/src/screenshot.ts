import { CHARTS_LABEL, IS_CHARTS_WINDOW } from './winctx';
/**
 * Screenshots: every chart of a window composited like the layout grid (chart.takeScreenshot() + the HTML legend drawn
 * as text), or only the active pane. Saved directly (Tauri: Rust `save_screenshot`; browser: download).
 */
import type { ChartPane } from './chart/ChartPane';
import { getSettings } from './chart/settings';
import { isModActive } from './modifiers';
import { isTauri } from './persist';
import { showToast } from './ui/toast';
import { emitAppEvent, onAppEvent } from './sync';
import { getTimeZone } from './timefmt';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Placement {
  /** Destination in the composite, device pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** `d.m.yyyy.png` in local time, e.g. 12.12.2026.png. */
export function screenshotFileName(d: Date = new Date()): string {
  return `${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}.png`;
}

/**
 * `d.m.yyyy.png` for unix seconds `t` in the zone `tz` (the date the chart shows), or today's local date when `t` is null.
 */
export function screenshotNameForTime(t: number | null, tz: string = getTimeZone(), now: Date = new Date()): string {
  if (t === null || !Number.isFinite(t)) return screenshotFileName(now);
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(new Date(t * 1000));
  const v = (k: string) => String(Number(parts.find((p) => p.type === k)?.value ?? ''));
  return `${v('day')}.${v('month')}.${v('year')}.png`;
}

/** Date of the newest visible bar (right edge of the visible range, never past the last loaded bar) of the pane. */
export function paneScreenshotTime(pane: ChartPane): number | null {
  const to = pane.getTimeRange()?.to;
  if (to === undefined || !Number.isFinite(to)) return null;
  const b = pane.bars();
  return b && b.count > 0 ? Math.min(to, b.time[b.count - 1]) : to;
}

/** Two images side by side, same height (the right one is scaled to the left one's height). */
export function sideBySide(aw: number, ah: number, bw: number, bh: number): { width: number; height: number; bw: number } {
  const w2 = bh > 0 ? Math.max(1, Math.round((bw * ah) / bh)) : bw;
  return { width: aw + w2, height: ah, bw: w2 };
}

const REQ = 'screenshot-request';
const RES = 'screenshot-result';
export interface Bus {
  emit(name: string, data?: unknown): void;
  on(name: string, cb: (data: any) => void): () => void;
}
const realBus: Bus = { emit: emitAppEvent, on: onAppEvent };

/** Ask the other window for its composite (base64 PNG). Resolves null on timeout / failure / no other window. */
export function requestRemoteShot(bus: Bus = realBus, timeoutMs = 1500, id = `${Date.now()}-${Math.random().toString(36).slice(2)}`): Promise<string | null> {
  return new Promise((resolve) => {
    let off: () => void = () => {};
    const timer = setTimeout(() => {
      off();
      resolve(null);
    }, timeoutMs);
    off = bus.on(RES, (d: { id?: string; png?: string | null }) => {
      if (!d || d.id !== id) return;
      clearTimeout(timer);
      off();
      resolve(typeof d.png === 'string' && d.png ? d.png : null);
    });
    bus.emit(REQ, { id });
  });
}

/** Answer other windows' screenshot requests with this window's composite of all its charts. */
export function installScreenshotBridge(getPanes: () => readonly ChartPane[], bus: Bus = realBus): () => void {
  return bus.on(REQ, (d: { id?: string }) => {
    if (!d || typeof d.id !== 'string') return;
    const id = d.id;
    void (async () => {
      try {
        const cv = composePanes(getPanes(), getSettings().bgColor);
        bus.emit(RES, { id, png: await toBase64(await toBlob(cv)) });
      } catch {
        bus.emit(RES, { id, png: null });
      }
    })();
  });
}

function loadImage(b64: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error('Bad screenshot from the other window'));
    im.src = `data:image/png;base64,${b64}`;
  });
}

/** Local composite on the left, the other window's PNG on the right. */
async function joinWindows(local: HTMLCanvasElement, remoteB64: string, bg: string): Promise<HTMLCanvasElement> {
  const im = await loadImage(remoteB64);
  const l = sideBySide(local.width, local.height, im.naturalWidth, im.naturalHeight);
  const cv = document.createElement('canvas');
  cv.width = l.width;
  cv.height = l.height;
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.drawImage(local, 0, 0);
  ctx.drawImage(im, local.width, 0, l.bw, l.height);
  return cv;
}

/**
 * Where each pane image goes in the composite: the bounding box of all `rects` (CSS px, any common origin) scaled by `ratio`.
 * Every placement is snapped to whole device pixels with shared edges, so neighbouring panes never overlap or leave seams.
 */
export function composeLayout(rects: readonly Rect[], ratio: number): { width: number; height: number; places: Placement[] } {
  if (rects.length === 0) return { width: 0, height: 0, places: [] };
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.w));
  const y1 = Math.max(...rects.map((r) => r.y + r.h));
  const px = (v: number, o: number) => Math.round((v - o) * ratio);
  return {
    width: px(x1, x0),
    height: px(y1, y0),
    places: rects.map((r) => {
      const l = px(r.x, x0);
      const t = px(r.y, y0);
      return { x: l, y: t, w: px(r.x + r.w, x0) - l, h: px(r.y + r.h, y0) - t };
    }),
  };
}

/** Draw the pane's HTML legend (symbol · TF, OHLC, indicator rows) as text at its on-screen position. */
function drawLegend(ctx: CanvasRenderingContext2D, pane: ChartPane, ox: number, oy: number, ratio: number): void {
  const origin = pane.container.getBoundingClientRect();
  const walker = document.createTreeWalker(pane.legendEl, NodeFilter.SHOW_TEXT);
  ctx.save();
  ctx.textBaseline = 'middle';
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent ?? '';
    const parent = n.parentElement;
    if (!parent || !text.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const r = range.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const cs = getComputedStyle(parent);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${parseFloat(cs.fontSize) * ratio}px ${cs.fontFamily}`;
    ctx.fillStyle = cs.color;
    ctx.fillText(text.replace(/\s+/g, ' ').trim(), ox + (r.left - origin.left) * ratio, oy + (r.top + r.height / 2 - origin.top) * ratio);
  }
  ctx.restore();
}

/** Composite the given panes (grid order) into one canvas. */
export function composePanes(panes: readonly ChartPane[], bg: string, border = '#2a2e39'): HTMLCanvasElement {
  const shots = panes.map((p) => ({ p, shot: p.chart.takeScreenshot(true), rect: p.container.getBoundingClientRect() }));
  const ratio = shots[0] && shots[0].rect.width > 0 ? shots[0].shot.width / shots[0].rect.width : window.devicePixelRatio || 1;
  const lay = composeLayout(shots.map((s) => ({ x: s.rect.left, y: s.rect.top, w: s.rect.width, h: s.rect.height })), ratio);
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, lay.width);
  cv.height = Math.max(1, lay.height);
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, cv.width, cv.height);
  shots.forEach((s, i) => {
    const pl = lay.places[i];
    ctx.drawImage(s.shot, pl.x, pl.y, pl.w, pl.h);
    drawLegend(ctx, s.p, pl.x, pl.y, ratio);
  });
  if (shots.length > 1) {
    ctx.strokeStyle = border;
    ctx.lineWidth = Math.max(1, Math.round(ratio));
    for (const pl of lay.places) ctx.strokeRect(pl.x + 0.5, pl.y + 0.5, pl.w - 1, pl.h - 1);
  }
  return cv;
}

function toBlob(cv: HTMLCanvasElement): Promise<Blob> {
  return new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error('PNG encoding failed'))), 'image/png'));
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Save the PNG; returns the saved path (Tauri) or the file name (browser download). */
async function savePng(blob: Blob, name: string): Promise<string> {
  if (isTauri()) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<string>('save_screenshot', { folder: getSettings().screenshotFolder, name, png: await toBase64(blob) });
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return name;
}

/**
 * Capture all panes of this window (plus the other window's, unless `single`), save the PNG under `name` (default: the
 * date of the active chart) and return the saved path. No toast.
 */
export async function captureScreenshot(panes: readonly ChartPane[], active: ChartPane, opts: { single?: boolean; name?: string } = {}): Promise<string> {
  const s = getSettings();
  const single = opts.single ?? isModActive(s.screenshotKey);
  const remote = single ? Promise.resolve(null) : otherWindowOpen().then((open) => (open ? requestRemoteShot() : null));
  let cv = composePanes(single ? [active] : panes, s.bgColor);
  const other = await remote;
  if (other) {
    try {
      cv = await joinWindows(cv, other, s.bgColor);
    } catch (e) {
      console.warn(e);
    }
  }
  return savePng(await toBlob(cv), opts.name ?? screenshotNameForTime(paneScreenshotTime(active)));
}

/** Capture all panes, or only the active one while the configured modifier is held; saves and shows a toast. */
export async function takeScreenshot(panes: readonly ChartPane[], active: ChartPane, singleOverride?: boolean): Promise<void> {
  try {
    const saved = await captureScreenshot(panes, active, singleOverride === undefined ? {} : { single: singleOverride });
    showToast(`Saved: ${saved}`);
  } catch (e) {
    showToast(e);
  }
}

/** Ctrl+Alt+S (Cmd+Alt+S). */
export function isScreenshotShortcut(e: KeyboardEvent): boolean {
  return (e.ctrlKey || e.metaKey) && e.altKey && e.code === 'KeyS';
}

/** Is the other window open? Only the main window can be alone; skips the reply timeout then (Tauri). */
async function otherWindowOpen(): Promise<boolean> {
  if (!('__TAURI_INTERNALS__' in window) || IS_CHARTS_WINDOW) return true;
  try {
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    return (await WebviewWindow.getByLabel(CHARTS_LABEL)) !== null;
  } catch {
    return true;
  }
}
