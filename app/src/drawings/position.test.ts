import { describe, expect, it } from 'vitest';
import type { Drawing } from '../types';
import { DEFAULT_POSITION, POS_ENTRY, POS_RIGHT, POS_STOP, POS_TARGET, defaultPositionPoints, movePositionHandle, positionStats, riskAmountOf, roundTo } from './position';

const P = { ...DEFAULT_POSITION, accountSize: 10000, risk: 1, riskUnit: 'percent' as const, lotSize: 1, qtyPrecision: 2 };

describe('positionStats', () => {
  it('long: R:R, percentages and qty from risk', () => {
    const s = positionStats('long', 100, 110, 95, P);
    expect(s.profitDist).toBe(10);
    expect(s.riskDist).toBe(5);
    expect(s.rr).toBe(2);
    expect(s.profitPct).toBeCloseTo(10, 9);
    expect(s.riskPct).toBeCloseTo(5, 9);
    expect(s.riskAmount).toBe(100);
    expect(s.qty).toBe(20); // 100 / 5
    expect(s.profitAmount).toBe(200);
    expect(s.lossAmount).toBe(100);
  });
  it('short mirrors the signs', () => {
    const s = positionStats('short', 100, 90, 104, P);
    expect(s.profitDist).toBe(10);
    expect(s.riskDist).toBe(4);
    expect(s.rr).toBe(2.5);
    expect(s.qty).toBe(25);
  });
  it('target on the wrong side gives a negative profit', () => {
    const s = positionStats('long', 100, 98, 95, P);
    expect(s.profitDist).toBe(-2);
    expect(s.rr).toBeLessThan(0);
  });
  it('amount risk, lot size and precision', () => {
    const p = { ...P, riskUnit: 'amount' as const, risk: 50, lotSize: 100, qtyPrecision: 0 };
    expect(riskAmountOf(p)).toBe(50);
    const s = positionStats('long', 1.1, 1.103, 1.098, p);
    // risk per unit = 0.002 * 100 = 0.2 -> 250 qty
    expect(s.qty).toBe(250);
    expect(roundTo(1.23456, 2)).toBe(1.23);
  });
  it('zero risk distance: qty 0 and rr NaN', () => {
    const s = positionStats('long', 100, 110, 100, P);
    expect(s.qty).toBe(0);
    expect(Number.isNaN(s.rr)).toBe(true);
  });
});

describe('position geometry', () => {
  it('default points: long is above entry for the target, R:R 2', () => {
    const pts = defaultPositionPoints('long', 1000, 100, 50, 5000);
    expect(pts[1].price).toBeCloseTo(110, 9);
    expect(pts[2].price).toBeCloseTo(95, 9);
    expect(pts[1].time).toBe(5000);
    expect(pts[2].time).toBe(5000);
    const sh = defaultPositionPoints('short', 1000, 100, 50, 5000);
    expect(sh[1].price).toBeCloseTo(90, 9);
    expect(sh[2].price).toBeCloseTo(105, 9);
  });
  it('handle edits', () => {
    const d = { points: defaultPositionPoints('long', 1000, 100, 50, 4000) } as Drawing;
    movePositionHandle(d, POS_TARGET, { time: 1, price: 130 }, 0);
    movePositionHandle(d, POS_STOP, { time: 1, price: 90 }, 0);
    expect(d.points[1].price).toBe(130);
    expect(d.points[2].price).toBe(90);
    expect(d.points[1].time).toBe(4000);
    movePositionHandle(d, POS_RIGHT, { time: 6000, price: 0 }, 0);
    expect(d.points[1].time).toBe(6000);
    expect(d.points[2].time).toBe(6000);
    movePositionHandle(d, POS_RIGHT, { time: 500, price: 0 }, 60); // clamped to entry + min width
    expect(d.points[1].time).toBe(1060);
    movePositionHandle(d, POS_ENTRY, { time: 2000, price: 101 }, 0);
    expect(d.points[0]).toEqual({ time: 2000, price: 101 });
    expect(d.points[1].time).toBe(2060); // width preserved
    expect(d.points[1].price).toBe(130);
  });
});
