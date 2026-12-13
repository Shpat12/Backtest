import { describe, expect, it } from 'vitest';
import type { Bars } from '../types';
import { SL_FIRST_NOTE, checkBar, openPnlPoints, scanFills, usd } from './trading';

const bar = (o: number, h: number, l: number, time = 1000) => ({ time, open: o, high: h, low: l });

describe('checkBar', () => {
  it('long: stop and target inside the bar', () => {
    expect(checkBar({ side: 'long', sl: 95, tp: 110 }, bar(100, 105, 99), 1)).toBeNull();
    expect(checkBar({ side: 'long', sl: 95, tp: 110 }, bar(100, 111, 99), 1)).toMatchObject({ reason: 'tp', price: 110, note: '' });
    expect(checkBar({ side: 'long', sl: 95, tp: 110 }, bar(100, 105, 94), 1)).toMatchObject({ reason: 'sl', price: 95 });
  });
  it('both hit in one bar: SL first, with a note', () => {
    const f = checkBar({ side: 'long', sl: 95, tp: 110 }, bar(100, 112, 90), 7)!;
    expect(f).toMatchObject({ reason: 'sl', price: 95, idx: 7, note: SL_FIRST_NOTE });
    const s = checkBar({ side: 'short', sl: 105, tp: 90 }, bar(100, 106, 89), 7)!;
    expect(s).toMatchObject({ reason: 'sl', price: 105, note: SL_FIRST_NOTE });
  });
  it('short side mirrors', () => {
    expect(checkBar({ side: 'short', sl: 105, tp: 90 }, bar(100, 104, 89), 1)).toMatchObject({ reason: 'tp', price: 90 });
  });
  it('gaps fill at the open', () => {
    expect(checkBar({ side: 'long', sl: 95, tp: null }, bar(93, 96, 92), 1)).toMatchObject({ reason: 'sl', price: 93 });
    expect(checkBar({ side: 'long', sl: null, tp: 110 }, bar(112, 113, 111), 1)).toMatchObject({ reason: 'tp', price: 112 });
    expect(checkBar({ side: 'short', sl: 105, tp: null }, bar(107, 108, 106), 1)).toMatchObject({ reason: 'sl', price: 107 });
  });
  it('no levels, no fill', () => {
    expect(checkBar({ side: 'long', sl: null, tp: null }, bar(1, 1000, -1000), 1)).toBeNull();
  });
});

describe('scanFills', () => {
  const b: Bars = {
    count: 4,
    time: Float64Array.from([0, 60, 120, 180]),
    open: Float64Array.from([100, 100, 101, 100]),
    high: Float64Array.from([101, 102, 112, 103]),
    low: Float64Array.from([99, 98, 100, 90]),
    close: Float64Array.from([100, 101, 110, 95]),
    volume: new Float64Array(4),
  };
  it('skips the entry bar, reports the first bar in order', () => {
    const p = { side: 'long' as const, sl: 92, tp: 111 };
    expect(scanFills(p, b, 0, 1)).toBeNull();
    expect(scanFills(p, b, 0, 3)).toMatchObject({ reason: 'tp', idx: 2, time: 120 });
    expect(scanFills({ ...p, tp: null }, b, 0, 3)).toMatchObject({ reason: 'sl', idx: 3, price: 92 });
    expect(scanFills(p, b, 2, 3)).toMatchObject({ reason: 'sl', idx: 3 });
  });
});

describe('pnl', () => {
  it('points and dollars (NQ point value 20)', () => {
    expect(openPnlPoints({ side: 'long', entry: 100 }, 107.5)).toBe(7.5);
    expect(openPnlPoints({ side: 'short', entry: 100 }, 107.5)).toBe(-7.5);
    expect(usd(7.5, 2, 20)).toBe(300);
  });
});
