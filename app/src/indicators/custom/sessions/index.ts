import type { Bars, Timeframe } from '../../../types';
import { TIMEFRAME_SECONDS } from '../../../types';
import type { LegendAction, ComputeContext, GBox, GLabel, GLine, GraphicsGroupDef, IndicatorDef, IndicatorResult, InputDef, InputValues, LineStyleName } from '../../types';
import { dayStart, toNY } from '../tz';
import { centerOnTime, visibleCenterTime } from '../nav';
import { computeSlotBoxes, firstTouch, nextNY1700, parseHM, type LinesMode, type Slot } from './core';

export { computeSlotBoxes, firstTouch, nextNY1700, parseHM, lowerBound } from './core';

const DAY = 86400;
const NSLOTS = 10;

interface SlotDefault { on: boolean; label: string; start: string; end: string; color: string }
const SLOT_DEFAULTS: SlotDefault[] = [
  { on: true, label: '20-21', start: '20:00', end: '21:00', color: '#2962ff' },
  { on: true, label: '03-04', start: '03:00', end: '04:00', color: '#ff9800' },
  { on: true, label: '09-11', start: '09:00', end: '11:00', color: '#089981' },
  { on: false, label: 'Slot 4', start: '00:00', end: '00:00', color: '#f23645' },
  { on: false, label: 'Slot 5', start: '00:00', end: '00:00', color: '#9c27b0' },
  { on: false, label: 'Slot 6', start: '00:00', end: '00:00', color: '#00bcd4' },
  { on: false, label: 'Slot 7', start: '00:00', end: '00:00', color: '#ffeb3b' },
  { on: false, label: 'Slot 8', start: '00:00', end: '00:00', color: '#e91e63' },
  { on: false, label: 'Slot 9', start: '00:00', end: '00:00', color: '#8bc34a' },
  { on: false, label: 'Slot 10', start: '00:00', end: '00:00', color: '#795548' },
];

/** HH:MM every 5 minutes (the settings UI has no free-text input type, so times are selects). */
const TIME_OPTIONS: string[] = [];
for (let m = 0; m < 1440; m += 5) TIME_OPTIONS.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
const LABEL_OPTIONS = ['auto', 'none', 'Asia', 'London', 'NY', 'NY AM', 'NY PM', 'Lunch', 'Overnight', 'Open', 'Close', 'Killzone', 'A', 'B', 'C'];

/** Slot label: 'auto' -> "20-21" (or "20:30-21:15"), 'none' -> empty. */
export function slotLabel(label: string, start: number, end: number): string {
  if (label === 'none') return '';
  if (label !== 'auto') return label;
  const f = (s: number): string => (s % 3600 === 0 ? String(Math.floor(s / 3600) % 24).padStart(2, '0') : `${String(Math.floor(s / 3600) % 24).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`);
  return `${f(start)}-${f(end)}`;
}

const slotInputs: InputDef[] = [];
const slotGroups: GraphicsGroupDef[] = [];
SLOT_DEFAULTS.forEach((d, k) => {
  const n = k + 1;
  slotInputs.push(
    { id: `s${n}_on`, label: `Slot ${n}: enabled`, type: 'bool', default: d.on },
    { id: `s${n}_label`, label: `Slot ${n}: label`, type: 'select', default: 'auto', options: LABEL_OPTIONS },
    { id: `s${n}_start`, label: `Slot ${n}: start (HH:MM NY)`, type: 'select', default: d.start, options: TIME_OPTIONS },
    { id: `s${n}_end`, label: `Slot ${n}: end (HH:MM NY)`, type: 'select', default: d.end, options: TIME_OPTIONS },
    { id: `s${n}_color`, label: `Slot ${n}: color`, type: 'color', default: d.color },
    { id: `s${n}_op`, label: `Slot ${n}: fill opacity % (-1 = global)`, type: 'int', default: -1, min: -1, max: 100 },
  );
  slotGroups.push({ id: `s${n}`, title: n <= 3 ? `Session ${n} (${d.label})` : `Session ${n}`, visible: true });
});

const TF_LIMITS = ['none', 'M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'] as const;

/** '#rrggbb' / '#rgb' / 'rgb(a)(...)' + opacity 0..1 -> rgba() string. */
export function withAlpha(color: string, alpha: number): string {
  const a = Math.max(0, Math.min(1, alpha));
  let m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color.trim());
  if (m) {
    const v = parseInt(m[1], 16);
    return `rgba(${v >> 16},${(v >> 8) & 255},${v & 255},${a})`;
  }
  m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color.trim());
  if (m) return `rgba(${parseInt(m[1] + m[1], 16)},${parseInt(m[2] + m[2], 16)},${parseInt(m[3] + m[3], 16)},${a})`;
  const r = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(color.trim());
  if (r) return `rgba(${r[1]},${r[2]},${r[3]},${a})`;
  return color;
}

const fmtPts = (x: number): string => {
  const s = x.toFixed(2);
  return s.replace(/\.?0+$/, '');
};

export function readSlots(inputs: InputValues): { slot: Slot; n: number; color: string; opacity: number }[] {
  const out: { slot: Slot; n: number; color: string; opacity: number }[] = [];
  for (let n = 1; n <= NSLOTS; n++) {
    if (inputs[`s${n}_on`] === false) continue;
    const start = parseHM(String(inputs[`s${n}_start`] ?? ''));
    const end = parseHM(String(inputs[`s${n}_end`] ?? ''));
    if (start === null || end === null || start === end) continue;
    out.push({
      slot: { label: slotLabel(String(inputs[`s${n}_label`] ?? 'auto'), start, end), start, end },
      n,
      color: String(inputs[`s${n}_color`] ?? '#2962ff'),
      opacity: Number(inputs[`s${n}_op`] ?? -1),
    });
  }
  return out;
}

export function computeSessions(fine: Bars, inputs: InputValues): IndicatorResult {
  const boxes: GBox[] = [];
  const lines: GLine[] = [];
  const labels: GLabel[] = [];
  const result: IndicatorResult = { kind: 'result', graphics: { boxes, lines, labels } };
  const n = fine.count;
  if (n === 0) return result;

  const days = Math.max(0, Math.floor(Number(inputs.days) || 0));
  const weekdaysOnly = inputs.weekdaysOnly === true;
  const globalOp = Number(inputs.fillOpacity ?? 15);
  const border = inputs.border !== false;
  const borderDash = String(inputs.borderStyle ?? 'solid') as LineStyleName;
  const labelMode = String(inputs.labelMode ?? 'inside');
  const showRange = inputs.showRange === true;
  const linesMode = String(inputs.linesMode ?? 'none') as LinesMode;
  const lineHours = Math.max(0.1, Number(inputs.lineHours) || 24);
  const showMid = inputs.showMid === true;
  const lastT = fine.time[n - 1];
  const lastDay = dayStart(toNY(lastT));
  const firstDay = days > 0 ? lastDay - days * DAY : dayStart(toNY(fine.time[0])) - DAY;

  for (const { slot, n: sn, color, opacity } of readSlots(inputs)) {
    const group = `s${sn}`;
    const fill = withAlpha(color, (opacity >= 0 ? opacity : globalOp) / 100);
    for (const b of computeSlotBoxes(fine, slot, firstDay, lastDay, weekdaysOnly)) {
      const text = (slot.label + (showRange ? ` ${fmtPts(b.hi - b.lo)}` : '')).trim();
      boxes.push({
        t1: b.t1,
        t2: b.t2,
        p1: b.lo,
        p2: b.hi,
        fill,
        border: border ? color : undefined,
        borderWidth: 1,
        borderDash,
        group,
        ...(labelMode === 'inside' && text ? { text, textColor: color, textH: 'left' as const, textV: 'top' as const, textSize: 11 } : {}),
      });
      if (labelMode === 'above' && text) labels.push({ time: b.t1, price: b.hi, text, color, align: 'left', group: 'labels' });
      if (showMid) lines.push({ t1: b.t1, p1: (b.hi + b.lo) / 2, t2: b.t2, p2: (b.hi + b.lo) / 2, color, width: 1, dash: 'dotted', group: 'lines' });
      if (linesMode !== 'none') {
        for (const isHigh of [true, false]) {
          const p = isHigh ? b.hi : b.lo;
          let t2 = b.t2;
          let ext = false;
          if (linesMode === 'eod') t2 = Math.max(t2, nextNY1700(b.t2 - 1));
          else if (linesMode === 'hours') t2 = b.t2 + lineHours * 3600;
          else {
            const t = b.running ? -1 : firstTouch(fine, b.endIdx, p, isHigh);
            if (t >= 0) t2 = t;
            else ext = true;
          }
          lines.push({ t1: b.t1, p1: p, t2, p2: p, color, width: 1, dash: 'dashed', extendRight: ext, group: 'lines' });
        }
      }
    }
  }
  return result;
}

/**
 * Mid time of the previous (dir -1) / next (dir +1) session window relative to `center` (unix s), among the enabled
 * slots (or only slot `navSlot`); null if none. `eps` is the tolerance (one chart bar) so that a just-centered window is skipped.
 */
export function stepSession(bars: Bars, inputs: InputValues, center: number, dir: 1 | -1, eps: number): number | null {
  if (bars.count === 0) return null;
  const only = String(inputs.navSlot ?? 'any');
  const slots = readSlots(inputs).filter((s) => only === 'any' || String(s.n) === only);
  if (!slots.length) return null;
  const weekdaysOnly = inputs.weekdaysOnly === true;
  const t0 = bars.time[0];
  const t1 = bars.time[bars.count - 1];
  for (const span of [10, 45, 400, 4000]) {
    const from = dayStart(toNY(Math.max(t0, center - span * DAY))) - DAY;
    const to = dayStart(toNY(Math.min(t1, center + span * DAY)));
    let best: number | null = null;
    for (const { slot } of slots) {
      for (const b of computeSlotBoxes(bars, slot, from, to, weekdaysOnly)) {
        const mid = (b.t1 + Math.min(b.t2, t1 + eps)) / 2;
        if (dir > 0 ? mid > center + eps : mid < center - eps) {
          if (best === null || (dir > 0 ? mid < best : mid > best)) best = mid;
        }
      }
    }
    // a hit within the searched span on the side we look at is final (the closest one is inside the span)
    if (best !== null || (dir < 0 ? from <= dayStart(toNY(t0)) - DAY : to >= dayStart(toNY(t1)))) return best;
  }
  return null;
}

function navigate(dir: 1 | -1): LegendAction['run'] {
  return ({ pane, inputs }) => {
    const all = pane.allBars();
    const c = visibleCenterTime(pane);
    if (!all || c === null) return;
    const eps = TIMEFRAME_SECONDS[pane.timeframe()];
    const t = stepSession(all, inputs, c, dir, eps);
    if (t !== null) centerOnTime(pane, t);
  };
}

export const sessionBoxes: IndicatorDef = {
  id: 'session-boxes-ny',
  name: 'Session boxes (NY time)',
  shortName: 'Sessions',
  titleInputs: [],
  group: 'Custom',
  overlay: true,
  legendActions: [
    { id: 'prev', title: 'Previous session', text: '\u25c0', run: navigate(-1) },
    { id: 'next', title: 'Next session', text: '\u25b6', run: navigate(1) },
  ],
  inputs: [
    { id: 'navSlot', label: 'Navigate (\u25c0 \u25b6)', type: 'select', default: 'any', options: [{ value: 'any', label: 'Any enabled slot' }, ...Array.from({ length: NSLOTS }, (_, i) => ({ value: String(i + 1), label: `Slot ${i + 1}` }))] },
    { id: 'days', label: 'Days to draw (0 = all)', type: 'int', default: 20, min: 0, max: 6000 },
    { id: 'tfLimit', label: 'Hide on charts above', type: 'select', default: 'H1', options: TF_LIMITS },
    { id: 'weekdaysOnly', label: 'Weekdays only (window start day)', type: 'bool', default: false },
    { id: 'fillOpacity', label: 'Fill opacity %', type: 'int', default: 15, min: 0, max: 100 },
    { id: 'border', label: 'Border', type: 'bool', default: true },
    { id: 'borderStyle', label: 'Border style', type: 'select', default: 'solid', options: ['solid', 'dashed', 'dotted'] },
    {
      id: 'labelMode',
      label: 'Label',
      type: 'select',
      default: 'inside',
      options: [
        { value: 'none', label: 'None' },
        { value: 'inside', label: 'Inside (top left)' },
        { value: 'above', label: 'Above the box' },
      ],
    },
    { id: 'showRange', label: 'Show range (points) in label', type: 'bool', default: false },
    {
      id: 'linesMode',
      label: 'High/low lines until',
      type: 'select',
      default: 'none',
      options: [
        { value: 'none', label: 'None' },
        { value: 'eod', label: 'End of day (17:00 NY)' },
        { value: 'touched', label: 'Until touched' },
        { value: 'hours', label: 'N hours after the end' },
      ],
    },
    { id: 'lineHours', label: 'Line hours (N hours mode)', type: 'number', default: 24, min: 0.1, max: 2000 },
    { id: 'showMid', label: 'Mid line (50 %)', type: 'bool', default: false },
    ...slotInputs,
  ],
  plots: [],
  graphicsGroups: [...slotGroups, { id: 'lines', title: 'High/low + mid lines', visible: true }, { id: 'labels', title: 'Labels (above box)', visible: true }],
  async compute(bars: Bars, inputs: InputValues, ctx: ComputeContext): Promise<IndicatorResult> {
    const empty: IndicatorResult = { kind: 'result', graphics: {} };
    const lim = String(inputs.tfLimit ?? 'H1');
    if (lim !== 'none' && TIMEFRAME_SECONDS[ctx.tf] > TIMEFRAME_SECONDS[lim as Timeframe]) return empty;
    const base = ctx.baseTimeframe ?? ctx.tf;
    const fine = base === ctx.tf ? bars : await ctx.getBars(base);
    return computeSessions(fine, inputs);
  },
};

export const defs: IndicatorDef[] = [sessionBoxes];
