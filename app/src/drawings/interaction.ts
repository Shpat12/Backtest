/**
 * Pointer + keyboard handling for one pane. Capture-phase listeners on pane.container so drawing
 * gestures are intercepted before Lightweight Charts sees them; everything else passes through.
 */
import type { ChartPaneHandle, Drawing, DrawingPoint, DrawingToolType } from '../types';
import { newId } from './DrawingStore';
import type { DrawingLayer } from './DrawingLayer';
import type { Controller } from './shared';
import { clickCount, defaultPosition, defaultStyle } from './model';
import { getSettings } from '../chart/settings';
import { isModActive } from '../modifiers';
import { POSITION_BARS, POS_RIGHT, defaultPositionPoints, isPositionType, movePositionHandle } from './position';
import { HIT_BODY, effectiveMagnet, magnetPick, simplifyPath, snapAngle, type MagnetMode, type Px } from './tools';

const DOUBLE_CLICK_MS = 450;
const CLICK_SLOP = 4;
const MIN_SECOND_POINT_PX = 3;

const CURSOR_CLASSES = ['trad-cur-pointer', 'trad-cur-move', 'trad-cur-grab', 'trad-cur-grabbing', 'trad-cur-cross'];
let styleInstalled = false;
function installStyle(): void {
  if (styleInstalled || typeof document === 'undefined') return;
  styleInstalled = true;
  const st = document.createElement('style');
  st.id = 'trad-drawing-cursors';
  st.textContent = `
.trad-cur-pointer, .trad-cur-pointer * { cursor: pointer !important; }
.trad-cur-move, .trad-cur-move * { cursor: move !important; }
.trad-cur-grab, .trad-cur-grab * { cursor: grab !important; }
.trad-cur-grabbing, .trad-cur-grabbing * { cursor: grabbing !important; }
.trad-cur-cross, .trad-cur-cross * { cursor: crosshair !important; }`;
  document.head.appendChild(st);
}

interface DragState {
  d: Drawing;
  handle: number; // HIT_BODY or point index
  startX: number;
  startY: number;
  orig: DrawingPoint[];
  origPx: Px[];
  pointerId: number;
}

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || el.isContentEditable;
}

/** Freehand stroke simplification tolerance, CSS px. */
export const BRUSH_EPS_PX = 1;
const BRUSH_MIN_STEP_PX = 1;

export function installInteraction(pane: ChartPaneHandle, layer: DrawingLayer, ctrl: Controller): () => void {
  installStyle();
  const el = pane.container;
  const coords = layer.coords;
  const store = ctrl.store;

  let creating: Drawing | null = null;
  let drag: DragState | null = null;
  let down: { x: number; y: number; id: number } | null = null;
  // brush stroke in progress: raw pixel samples + their time/price
  let brush: { id: number; px: Px[]; pts: DrawingPoint[] } | null = null;
  let cursorClass = '';
  let savedScroll: unknown = null;
  let savedScale: unknown = null;
  let locked = false;
  let raf = 0;
  const pend = { has: false, cx: 0, cy: 0, shift: false, mod: false };
  let lastDown: { t: number; x: number; y: number; id: string } | null = null;
  const magYs = [NaN, NaN, NaN, NaN];
  const magVals = [0, 0, 0, 0];
  const tmp: Px = { x: 0, y: 0 };
  const pxA: Px[] = [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ];

  // ---- helpers ------------------------------------------------------------

  function local(e: { clientX: number; clientY: number }, out: Px): Px {
    const r = pane.chart.chartElement().getBoundingClientRect();
    out.x = e.clientX - r.left;
    out.y = e.clientY - r.top;
    return out;
  }
  const lp: Px = { x: 0, y: 0 };
  function inPlot(x: number, y: number): boolean {
    const s = pane.chart.paneSize(0); // drawings live in the main pane only (indicator panes are below it)
    return x >= 0 && y >= 0 && x <= s.width && y <= s.height;
  }
  function setCursor(c: string): void {
    if (c === cursorClass) return;
    if (cursorClass) el.classList.remove(cursorClass);
    cursorClass = c;
    if (c) el.classList.add(c);
  }
  function lockChart(): void {
    if (locked) return;
    locked = true;
    const o = pane.chart.options();
    // options() returns live objects that applyOptions mutates in place: copy them
    savedScroll = typeof o.handleScroll === 'object' ? { ...o.handleScroll } : o.handleScroll;
    savedScale = typeof o.handleScale === 'object' ? { ...o.handleScale, axisPressedMouseMove: { ...(o.handleScale as { axisPressedMouseMove: object }).axisPressedMouseMove } } : o.handleScale;
    pane.chart.applyOptions({ handleScroll: false, handleScale: false });
  }
  function unlockChart(): void {
    if (!locked) return;
    locked = false;
    pane.chart.applyOptions({ handleScroll: (savedScroll ?? true) as never, handleScale: (savedScale ?? true) as never });
  }

  function magnetFor(mod: boolean): MagnetMode {
    return effectiveMagnet(ctrl.ui.magnet, mod);
  }

  /**
   * Convert a pixel position (with Shift / magnet modifiers) into a drawing anchor.
   * `barTime` forces the time onto the nearest bar (anchored VWAP).
   */
  function resolve(x: number, y: number, shift: boolean, mag: MagnetMode, anchor: Px | null, barTime = false): DrawingPoint | null {
    if (shift && anchor) {
      snapAngle(anchor.x, anchor.y, x, y, tmp);
      x = tmp.x;
      y = tmp.y;
    }
    let time = coords.xToTime(x);
    let price = coords.yToPrice(y);
    if (time === null || price === null) return null;
    if (mag !== 'off' || barTime) {
      const bars = coords.getBars();
      const l = coords.xToLogical(x);
      if (bars && l !== null && bars.count > 0) {
        const raw = Math.round(l);
        const i = Math.min(bars.count - 1, Math.max(0, raw));
        const inRange = raw >= 0 && raw <= bars.count - 1;
        if (barTime) time = bars.time[i];
        if (mag !== 'off' && inRange) {
          magVals[0] = bars.open[i];
          magVals[1] = bars.high[i];
          magVals[2] = bars.low[i];
          magVals[3] = bars.close[i];
          for (let k = 0; k < 4; k++) magYs[k] = coords.priceToY(magVals[k]) ?? NaN;
          const k = magnetPick(mag, magYs, y);
          if (k >= 0) {
            price = magVals[k];
            if (mag === 'strong') time = bars.time[i];
          }
        }
      }
    }
    return { time: Math.round(time), price };
  }

  /** "All charts" key held now: the drawing is shown in every chart (sticky: it stays global afterwards). */
  function markAll(d: Drawing): boolean {
    if (d.allCharts || !isModActive(getSettings().drawAllKey)) return false;
    d.allCharts = true;
    return true;
  }

  function endBrushCapture(): void {
    if (!brush) return;
    const id = brush.id;
    brush = null;
    try {
      if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
    } catch {
      /* ignore */
    }
    unlockChart();
  }

  function startBrush(e: PointerEvent, x: number, y: number): void {
    const sym = pane.symbol();
    const p = resolve(x, y, false, 'off', null);
    if (!sym || !p) return;
    const d = newDrawing('brush', sym, p);
    creating = d;
    brush = { id: e.pointerId, px: [{ x, y }], pts: [{ time: p.time, price: p.price }] };
    d.points = [{ ...brush.pts[0] }];
    lockChart();
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    layer.setPreview(d);
  }

  function addBrushPoint(x: number, y: number): void {
    if (!brush || !creating) return;
    const last = brush.px[brush.px.length - 1];
    if (Math.hypot(x - last.x, y - last.y) < BRUSH_MIN_STEP_PX) return;
    const p = resolve(x, y, false, 'off', null);
    if (!p) return;
    brush.px.push({ x, y });
    brush.pts.push({ time: p.time, price: p.price });
    creating.points.push({ ...brush.pts[brush.pts.length - 1] });
    layer.setPreview(creating);
  }

  function finishBrush(): void {
    const b = brush;
    const d = creating;
    endBrushCapture();
    if (!b || !d) return;
    const keep = simplifyPath(b.px, BRUSH_EPS_PX);
    if (keep.length < 2) {
      cancelCreation();
      return;
    }
    d.points = keep.map((i) => b.pts[i]);
    finishCreation(d);
  }

  function cancelCreation(): void {
    endBrushCapture();
    if (!creating) return;
    creating = null;
    layer.setPreview(null);
  }

  function finishCreation(d: Drawing): void {
    creating = null;
    layer.setPreview(null);
    markAll(d);
    store.add(d);
    ctrl.setTool(null); // clears the selection, so select afterwards
    if (!ctrl.ui.locked) ctrl.selection.set(d, pane);
  }

  // ---- click-click creation ------------------------------------------------------

  function newDrawing(tool: DrawingToolType, sym: string, p: DrawingPoint): Drawing {
    const d: Drawing = { id: newId(), symbol: sym, type: tool, points: [p], style: defaultStyle(tool), owner: pane.id, v: 2 };
    markAll(d);
    if (tool === 'long' || tool === 'short') {
      const vp = layer.viewport();
      const top = coords.yToPrice(0);
      const bot = coords.yToPrice(vp.h);
      let range = top !== null && bot !== null ? Math.abs(top - bot) : 0;
      if (!(range > 0)) range = Math.abs(p.price) * 0.02 || 1;
      const l0 = coords.map.timeToLogical(p.time);
      const end = Math.round(coords.map.logicalToTime(l0 + POSITION_BARS));
      d.points = defaultPositionPoints(tool, p.time, p.price, range, end);
      d.position = defaultPosition(tool);
    }
    return d;
  }

  function handleCreateClick(x: number, y: number, shift: boolean, mag: MagnetMode): void {
    const tool = ctrl.getTool();
    const sym = pane.symbol();
    if (!tool || !sym) return;
    if (!creating) {
      const p = resolve(x, y, false, mag, null, tool === 'avwap');
      if (!p) return;
      const d = newDrawing(tool, sym, p);
      if (clickCount(tool) === 1) {
        finishCreation(d);
        return;
      }
      d.points.push({ time: p.time, price: p.price });
      creating = d;
      layer.setPreview(d);
      return;
    }
    if (creating.symbol !== sym) return;
    if (!layer.toPx(creating, pxA)) return;
    const p = resolve(x, y, shift, mag, pxA[0]);
    if (!p) return;
    const ex = coords.timeToX(p.time);
    const ey = coords.priceToY(p.price);
    if (ex !== null && ey !== null && Math.hypot(ex - pxA[0].x, ey - pxA[0].y) < MIN_SECOND_POINT_PX) return;
    creating.points[1] = p;
    finishCreation(creating);
  }

  // ---- dragging ----------------------------------------------------------------------

  function startDrag(d: Drawing, handle: number, e: PointerEvent, x: number, y: number): void {
    const orig = d.points.map((p) => ({ time: p.time, price: p.price }));
    const origPx: Px[] = d.points.map(() => ({ x: 0, y: 0 }));
    if (!layer.toPx(d, origPx)) return;
    drag = { d, handle, startX: x, startY: y, orig, origPx, pointerId: e.pointerId };
    lockChart();
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    setCursor('trad-cur-grabbing');
  }

  function endDrag(): void {
    if (!drag) return;
    const { pointerId } = drag;
    drag = null;
    try {
      if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
    } catch {
      /* ignore */
    }
    unlockChart();
    setCursor('');
    store.flush();
  }

  function applyDrag(x: number, y: number, shift: boolean, mag: MagnetMode): void {
    const g = drag!;
    const d = g.d;
    if (d.owner && markAll(d)) store.changed(d.symbol);
    if (g.handle === HIT_BODY) {
      let dx = x - g.startX;
      let dy = y - g.startY;
      if (shift) {
        snapAngle(0, 0, dx, dy, tmp);
        dx = tmp.x;
        dy = tmp.y;
      }
      for (let i = 0; i < d.points.length; i++) {
        const t = coords.xToTime(g.origPx[i].x + dx);
        const p = coords.yToPrice(g.origPx[i].y + dy);
        if (t !== null && p !== null) {
          d.points[i].time = Math.round(t);
          d.points[i].price = p;
        }
      }
    } else if (isPositionType(d.type)) {
      const p = resolve(x, y, false, mag, null);
      if (p) movePositionHandle(d, g.handle, p, g.handle === POS_RIGHT ? coords.map.spacing : 0);
    } else if (d.type === 'gannbox' && g.handle >= 2) {
      // edge corners: 2 = (time 1, price 2), 3 = (time 2, price 1); the opposite corner is fixed
      const o = g.origPx;
      const anchor = g.handle === 2 ? { x: o[1].x, y: o[0].y } : { x: o[0].x, y: o[1].y };
      const p = resolve(x, y, shift, mag, anchor);
      if (p) {
        const ti = g.handle === 2 ? 0 : 1;
        d.points[ti].time = p.time;
        d.points[1 - ti].price = p.price;
      }
    } else if (d.type === 'avwap') {
      const p = resolve(x, y, false, mag, null, true);
      if (p) {
        d.points[0].time = p.time;
        d.points[0].price = p.price;
      }
    } else {
      const anchor = d.points.length > 1 ? g.origPx[1 - g.handle] : null;
      const p = resolve(x, y, shift, mag, anchor);
      if (p) {
        d.points[g.handle].time = p.time;
        d.points[g.handle].price = p.price;
      }
    }
    store.changed(d.symbol);
  }

  // ---- coalesced pointer move ---------------------------------------------------------

  function processMove(): void {
    raf = 0;
    if (!pend.has) return;
    pend.has = false;
    local({ clientX: pend.cx, clientY: pend.cy }, lp);
    const x = lp.x;
    const y = lp.y;
    if (drag) {
      applyDrag(x, y, pend.shift, magnetFor(pend.mod));
      return;
    }
    const tool = ctrl.getTool();
    if (tool) {
      if (creating && creating.symbol === pane.symbol() && layer.toPx(creating, pxA)) {
        const p = resolve(x, y, pend.shift, magnetFor(pend.mod), pxA[0]);
        if (p) {
          creating.points[1].time = p.time;
          creating.points[1].price = p.price;
          layer.setPreview(creating);
        }
      }
      return;
    }
    if (!inPlot(x, y)) {
      layer.setHover(null);
      setCursor('');
      return;
    }
    if (layer.hit(x, y)) {
      const d = layer.hitDrawing!;
      layer.setHover(d.id);
      if (layer.hitHandle >= 0) setCursor(d.locked ? 'trad-cur-pointer' : 'trad-cur-grab');
      else setCursor(d.locked ? 'trad-cur-pointer' : 'trad-cur-move');
    } else {
      layer.setHover(null);
      setCursor('');
    }
  }

  function scheduleMove(e: PointerEvent): void {
    pend.has = true;
    pend.cx = e.clientX;
    pend.cy = e.clientY;
    pend.shift = e.shiftKey;
    pend.mod = e.ctrlKey || e.metaKey;
    if (!raf) raf = requestAnimationFrame(processMove);
  }

  // ---- listeners -----------------------------------------------------------------------

  function onPointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    local(e, lp);
    const x = lp.x;
    const y = lp.y;
    if (!inPlot(x, y)) return;
    if (ctrl.getTool() === 'brush') {
      e.stopPropagation();
      e.preventDefault();
      startBrush(e, x, y);
      return;
    }
    if (ctrl.getTool()) {
      down = { x, y, id: e.pointerId };
      return; // let the chart pan; a click (no movement) places a point on pointerup
    }
    if (layer.hit(x, y)) {
      const d = layer.hitDrawing!;
      const handle = layer.hitHandle;
      ctrl.selection.set(d, pane);
      e.stopPropagation();
      e.preventDefault();
      const now = performance.now();
      if (lastDown && lastDown.id === d.id && now - lastDown.t < DOUBLE_CLICK_MS && Math.hypot(x - lastDown.x, y - lastDown.y) < 6) {
        lastDown = null;
        ctrl.openSettings(d, pane);
        return;
      }
      lastDown = { t: now, x, y, id: d.id };
      if (!d.locked) startDrag(d, handle, e, x, y);
      return;
    }
    lastDown = null;
    ctrl.selection.clear();
  }

  function onPointerMove(e: PointerEvent): void {
    if (brush) {
      if (e.pointerId !== brush.id) return;
      e.stopPropagation();
      const evs = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      for (const ce of evs.length ? evs : [e]) addBrushPoint(local(ce, lp).x, lp.y);
      return;
    }
    if (drag) {
      if (e.pointerId !== drag.pointerId) return;
      e.stopPropagation();
    }
    scheduleMove(e);
  }

  function onPointerUp(e: PointerEvent): void {
    if (brush) {
      if (e.pointerId !== brush.id) return;
      e.stopPropagation();
      local(e, lp);
      addBrushPoint(lp.x, lp.y);
      finishBrush();
      return;
    }
    if (drag) {
      if (e.pointerId === drag.pointerId) {
        if (raf) {
          cancelAnimationFrame(raf);
          processMove();
        }
        e.stopPropagation();
        endDrag();
      }
      return;
    }
    if (down && down.id === e.pointerId && e.button === 0) {
      const d0 = down;
      down = null;
      local(e, lp);
      if (Math.hypot(lp.x - d0.x, lp.y - d0.y) <= CLICK_SLOP && inPlot(lp.x, lp.y)) {
        handleCreateClick(lp.x, lp.y, e.shiftKey, magnetFor(e.ctrlKey || e.metaKey));
      }
    }
  }

  function onPointerCancel(e: PointerEvent): void {
    if (brush && e.pointerId === brush.id) cancelCreation();
    down = null;
    if (drag && e.pointerId === drag.pointerId) endDrag();
  }

  function onLostCapture(e: PointerEvent): void {
    if (brush && e.pointerId === brush.id) finishBrush();
    if (drag && e.pointerId === drag.pointerId) endDrag();
  }

  function onLeave(): void {
    if (!drag) {
      layer.setHover(null);
      if (!ctrl.getTool()) setCursor('');
    }
  }

  /** Compatibility events that would reach the chart after a pointerdown we handled. */
  function swallowIfDragging(e: Event): void {
    if (drag) e.stopPropagation();
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (!pane.isActive() || isTypingTarget(e.target)) return;
    if (e.key === 'Escape') {
      if (drag) {
        // restore original geometry
        drag.d.points.forEach((p, i) => {
          p.time = drag!.orig[i].time;
          p.price = drag!.orig[i].price;
        });
        store.changed(drag.d.symbol);
        endDrag();
      }
      cancelCreation();
      ctrl.selection.clear();
      ctrl.setTool(null);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      const sel = ctrl.selection;
      if (sel.id && sel.symbol && sel.symbol === pane.symbol() && !ctrl.ui.locked) {
        if (drag) endDrag();
        store.remove(sel.symbol, sel.id);
        sel.clear();
        e.preventDefault();
      }
    }
  }

  const cap = { capture: true } as const;
  el.addEventListener('pointerdown', onPointerDown, cap);
  el.addEventListener('pointermove', onPointerMove, cap);
  el.addEventListener('pointerup', onPointerUp, cap);
  el.addEventListener('pointercancel', onPointerCancel, cap);
  el.addEventListener('lostpointercapture', onLostCapture, cap);
  el.addEventListener('pointerleave', onLeave, cap);
  el.addEventListener('mousedown', swallowIfDragging, cap);
  el.addEventListener('touchstart', swallowIfDragging, cap);
  document.addEventListener('keydown', onKeyDown, true);

  const unsubTool = ctrl.onToolChange(() => {
    const t: DrawingToolType | null = ctrl.getTool();
    if (creating && creating.type !== t) cancelCreation();
    if (!drag) setCursor(t ? 'trad-cur-cross' : '');
    if (t) layer.setHover(null);
  });
  const unsubData = pane.onDataChanged(() => {
    if (creating && creating.symbol !== pane.symbol()) cancelCreation();
    if (ctrl.selection.pane === pane && ctrl.selection.symbol !== pane.symbol()) ctrl.selection.clear();
  });
  if (ctrl.getTool()) setCursor('trad-cur-cross');

  return () => {
    el.removeEventListener('pointerdown', onPointerDown, cap);
    el.removeEventListener('pointermove', onPointerMove, cap);
    el.removeEventListener('pointerup', onPointerUp, cap);
    el.removeEventListener('pointercancel', onPointerCancel, cap);
    el.removeEventListener('lostpointercapture', onLostCapture, cap);
    el.removeEventListener('pointerleave', onLeave, cap);
    el.removeEventListener('mousedown', swallowIfDragging, cap);
    el.removeEventListener('touchstart', swallowIfDragging, cap);
    document.removeEventListener('keydown', onKeyDown, true);
    unsubTool();
    unsubData();
    if (raf) cancelAnimationFrame(raf);
    endDrag();
    cancelCreation();
    for (const c of CURSOR_CLASSES) el.classList.remove(c);
    if (ctrl.selection.pane === pane) ctrl.selection.clear();
    layer.setHover(null);
  };
}
