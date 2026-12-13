import { describe, expect, it } from 'vitest';
import type { Bars } from '../../../types';
import type { InputValues } from '../../types';
import { fromNY } from '../tz';
import { computeSessions, stepSession, defs, firstTouch, parseHM, slotLabel } from './index';
import { computeSlotBoxes } from './core';

const U = (y: number, mo: number, d: number, h = 0, mi = 0): number => Date.UTC(y, mo - 1, d, h, mi) / 1000;

/** Deterministic pseudo-random 1m bars between two UTC instants; skip(t) drops bars. */
function synth(from: number, to: number, skip: (t: number) => boolean = () => false): Bars {
  const t: number[] = [];
  const h: number[] = [];
  const l: number[] = [];
  let seed = 12345;
  const rnd = (): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let x = from; x < to; x += 60) {
    if (skip(x)) continue;
    const mid = 1000 + 50 * Math.sin(x / 20000) + rnd() * 10;
    t.push(x);
    h.push(mid + rnd() * 3);
    l.push(mid - rnd() * 3);
  }
  const n = t.length;
  const time = Float64Array.from(t);
  const high = Float64Array.from(h);
  const low = Float64Array.from(l);
  return { count: n, time, open: high, high, low, close: low, volume: new Float64Array(n) };
}

const base: InputValues = Object.fromEntries(defs[0].inputs.map((i) => [i.id, i.default]));
const only = (n: number, extra: InputValues = {}): InputValues => {
  const v: InputValues = { ...base, ...extra };
  for (let k = 1; k <= 10; k++) v[`s${k}_on`] = k === n;
  return v;
};

describe('helpers', () => {
  it('parseHM / slotLabel', () => {
    expect(parseHM('20:00')).toBe(72000);
    expect(parseHM('24:00')).toBe(86400);
    expect(parseHM('25:00')).toBeNull();
    expect(parseHM('abc')).toBeNull();
    expect(slotLabel('auto', 72000, 75600)).toBe('20-21');
    expect(slotLabel('auto', 72000 + 1800, 75600)).toBe('20:30-21');
  });
});

describe('session boxes', () => {
  it('DST: 20:00 NY stays 20:00 NY, UTC shifts by 1 h', () => {
    const bars = synth(U(2024, 1, 1), U(2024, 12, 31));
    const r = computeSessions(bars, only(1, { days: 0 }));
    const boxes = r.graphics!.boxes!;
    const w = boxes.find((b) => b.t1 === U(2024, 1, 15, 1))!; // winter: 20:00 EST = 01:00 UTC next day
    expect(w).toBeTruthy();
    expect(w.t2 - w.t1).toBe(3600);
    const s = boxes.find((b) => b.t1 === U(2024, 7, 15, 0))!; // summer: 20:00 EDT = 00:00 UTC next day
    expect(s).toBeTruthy();
    // transition days: Mar 10 2024 (DST starts 02:00): 20:00 on Mar 9 is EST, on Mar 10 EDT
    expect(boxes.find((b) => b.t1 === U(2024, 3, 10, 1))).toBeTruthy();
    expect(boxes.find((b) => b.t1 === U(2024, 3, 11, 0))).toBeTruthy();
  });

  it('window crossing midnight 20:00 -> 01:00 (5 h) and the DST night', () => {
    const bars = synth(U(2024, 3, 8), U(2024, 3, 14));
    const v = only(1, { days: 0, s1_start: '20:00', s1_end: '01:00' });
    const boxes = computeSessions(bars, v).graphics!.boxes!;
    // Fri Mar 8 20:00 EST = Sat 01:00 UTC; window 5 h
    const fri = boxes.find((x) => x.t1 === U(2024, 3, 9, 1))!;
    expect(fri.t2 - fri.t1).toBe(5 * 3600);
    // Sat Mar 9 20:00 EST -> Sun 01:00 EDT-ish: crosses the 02:00 change? ends 01:00 EST (before 02:00): 5 h
    const sat = boxes.find((x) => x.t1 === U(2024, 3, 10, 1))!;
    expect(sat.t2).toBe(U(2024, 3, 10, 6));
    // Sun Mar 10 20:00 EDT = Mon 00:00 UTC, ends 01:00 EDT
    const sun = boxes.find((x) => x.t1 === U(2024, 3, 11, 0))!;
    expect(sun.t2).toBe(U(2024, 3, 11, 5));
  });

  it('window spanning the spring DST change is 1 h shorter in real time', () => {
    const bars = synth(U(2024, 3, 9), U(2024, 3, 12));
    const boxes = computeSessions(bars, only(1, { days: 0, s1_start: '00:00', s1_end: '04:00' })).graphics!.boxes!;
    const sun = boxes.find((b) => b.t1 === U(2024, 3, 10, 5))!; // 00:00 EST
    expect(sun.t2 - sun.t1).toBe(3 * 3600); // 03:00 EST..04:00 EDT: only 3 real hours
    const sat = boxes.find((b) => b.t1 === U(2024, 3, 9, 5))!;
    expect(sat.t2 - sat.t1).toBe(4 * 3600);
  });

  it('missing data inside a window -> no box; partial data -> box from available bars', () => {
    // no bars Sat/Sun entirely
    const bars = synth(U(2024, 1, 1), U(2024, 1, 20), (t) => {
      const d = new Date(t * 1000).getUTCDay();
      return d === 6 || d === 0;
    });
    const boxes = computeSessions(bars, only(3, { days: 0 })).graphics!.boxes!; // 09-11 NY
    for (const b of boxes) {
      const d = new Date((b.t1 - 5 * 3600) * 1000).getUTCDay();
      expect(d === 0 || d === 6).toBe(false);
    }
    expect(boxes.length).toBeGreaterThan(8);
    // a hole in the middle of one window leaves the box, an empty window removes it
    const holeA = U(2024, 1, 10, 14); // 09:00 NY
    const bars2 = synth(U(2024, 1, 8), U(2024, 1, 12), (t) => t >= holeA && t < holeA + 2 * 3600);
    const bx = computeSessions(bars2, only(3, { days: 0 })).graphics!.boxes!;
    expect(bx.find((b) => b.t1 === holeA)).toBeUndefined();
    expect(bx.find((b) => b.t1 === holeA - 86400)).toBeTruthy();
  });

  it('high/low equal brute force', () => {
    const bars = synth(U(2024, 2, 1), U(2024, 3, 1));
    const boxes = computeSessions(bars, only(2, { days: 0 })).graphics!.boxes!;
    expect(boxes.length).toBeGreaterThan(15);
    for (const b of boxes) {
      let hi = -Infinity;
      let lo = Infinity;
      for (let i = 0; i < bars.count; i++) {
        if (bars.time[i] >= b.t1 && bars.time[i] < b.t2) {
          hi = Math.max(hi, bars.high[i]);
          lo = Math.min(lo, bars.low[i]);
        }
      }
      expect(b.p2).toBe(hi);
      expect(b.p1).toBe(lo);
    }
  });

  it('running window grows to the last bar and is drawn to its scheduled end', () => {
    const bars = synth(U(2024, 2, 5), U(2024, 2, 7, 14, 30)); // last bar 09:29 NY, window 09-11
    const boxes = computeSessions(bars, only(3, { days: 0 })).graphics!.boxes!;
    const last = boxes[boxes.length - 1];
    expect(last.t1).toBe(U(2024, 2, 7, 14));
    expect(last.t2).toBe(U(2024, 2, 7, 16));
    const raw = computeSlotBoxes(bars, { label: '', start: 9 * 3600, end: 11 * 3600 }, 0, 1e10, false);
    expect(raw[raw.length - 1].running).toBe(true);
    expect(raw[raw.length - 1].lastBar).toBe(bars.time[bars.count - 1]);
  });

  it('lines: eod / hours / touched, mid line, groups', () => {
    const bars = synth(U(2024, 2, 5), U(2024, 2, 9));
    const eod = computeSessions(bars, only(3, { days: 0, linesMode: 'eod', showMid: true })).graphics!;
    const bx = eod.boxes![0];
    const hiLine = eod.lines!.find((l) => l.p1 === bx.p2)!;
    expect(hiLine.t2).toBe(fromNY(Date.UTC(2024, 1, 5, 17) / 1000)); // same day 17:00 NY
    expect(eod.lines!.some((l) => l.dash === 'dotted' && l.p1 === (bx.p1 + bx.p2) / 2)).toBe(true);
    const hrs = computeSessions(bars, only(3, { days: 0, linesMode: 'hours', lineHours: 3 })).graphics!;
    expect(hrs.lines![0].t2).toBe(hrs.boxes![0].t2 + 3 * 3600);
    const tch = computeSessions(bars, only(3, { days: 0, linesMode: 'touched' })).graphics!;
    expect(firstTouch(bars, 0, 1e9, true)).toBe(-1);
    for (const l of tch.lines!) {
      // brute force: a touched line ends at the first later bar beyond its level, else it extends right
      const isHigh = tch.boxes!.some((b) => b.p2 === l.p1 && b.t1 === l.t1);
      const box = tch.boxes!.find((b) => b.t1 === l.t1 && (isHigh ? b.p2 : b.p1) === l.p1)!;
      let want = -1;
      for (let i = 0; i < bars.count; i++) if (bars.time[i] >= box.t2 && (isHigh ? bars.high[i] > l.p1 : bars.low[i] < l.p1)) { want = bars.time[i]; break; }
      if (want < 0) expect(l.extendRight).toBe(true);
      else expect(l.t2).toBe(want);
    }
    expect(Object.keys(Object.fromEntries(defs[0].graphicsGroups!.map((g) => [g.id, 1]))).length).toBe(12);
  });

  it('unused slot (start == end) and disabled slots draw nothing; lookback limits days', () => {
    const bars = synth(U(2024, 1, 1), U(2024, 3, 1));
    expect(computeSessions(bars, only(4, { s4_on: true, days: 0 })).graphics!.boxes!.length).toBe(0);
    const r = computeSessions(bars, only(3, { days: 5 })).graphics!.boxes!;
    expect(r.length).toBeLessThanOrEqual(6);
    expect(r.length).toBeGreaterThanOrEqual(3);
  });

  it('compute() hides above the timeframe limit', async () => {
    const bars = synth(U(2024, 1, 1), U(2024, 1, 5));
    const ctx = { symbol: 'X', tf: 'H4', baseTimeframe: 'M1', getBars: async () => bars } as never;
    const r = await defs[0].compute(bars, base, ctx);
    expect((r as { graphics: { boxes?: unknown[] } }).graphics.boxes).toBeUndefined();
    const ctx2 = { symbol: 'X', tf: 'M5', baseTimeframe: 'M1', getBars: async () => bars } as never;
    const r2 = await defs[0].compute(bars, base, ctx2);
    expect((r2 as { graphics: { boxes: unknown[] } }).graphics.boxes.length).toBeGreaterThan(0);
  });
});

describe('stepSession', () => {
  const bars = synth(U(2026, 11, 2), U(2026, 11, 12));
  const inp = Object.fromEntries(defs[0].inputs.map((i) => [i.id, i.default])) as InputValues;
  const mids = (): number[] => {
    const out: number[] = [];
    let c = bars.time[0];
    for (let k = 0; k < 40; k++) { const t = stepSession(bars, inp, c, 1, 900); if (t === null) break; out.push(t); c = Math.floor(t / 900) * 900; }
    return out;
  };
  it('walks forward through the enabled slots in order and back again', () => {
    const m = mids();
    expect(m.length).toBeGreaterThan(15);
    for (let i = 1; i < m.length; i++) expect(m[i]).toBeGreaterThan(m[i - 1]);
    const back = stepSession(bars, inp, Math.floor(m[5] / 900) * 900, -1, 900);
    expect(back).toBe(m[4]);
  });
  it('navSlot restricts to one slot; nothing past the data', () => {
    const one = { ...inp, navSlot: '3' };
    const a = stepSession(bars, one, bars.time[0], 1, 900)!;
    const b = stepSession(bars, one, Math.floor(a / 900) * 900, 1, 900)!;
    expect(b - a).toBeCloseTo(86400, -3);
    expect(stepSession(bars, inp, bars.time[bars.count - 1] + 10 * 86400, 1, 900)).toBeNull();
  });
});
