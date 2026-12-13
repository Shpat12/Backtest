import { describe, expect, it } from 'vitest';
import { HIT_BODY, HIT_NONE, WEAK_MAGNET_PX, clipLine, distToSegment, effectiveMagnet, extendLimits, fibLevelPrice, hitTest, lineSegments, magnetPick, snapAngle, withAlpha } from './tools';

const vp = { w: 800, h: 600 };

describe('clipLine', () => {
  it('ray extends to the edge', () => {
    const out: number[] = [];
    expect(clipLine(100, 100, 200, 100, 0, Infinity, vp.w, vp.h, out)).toBe(true);
    expect(out).toEqual([100, 100, 800, 100]);
  });
  it('extended goes both ways', () => {
    const out: number[] = [];
    clipLine(100, 100, 200, 200, -Infinity, Infinity, vp.w, vp.h, out);
    expect(out).toEqual([0, 0, 600, 600]);
  });
  it('ray pointing away is invisible', () => {
    const out: number[] = [];
    expect(clipLine(100, 100, 50, 100, 0, Infinity, vp.w, vp.h, out)).toBe(true);
    expect(out).toEqual([100, 100, 0, 100]);
    out.length = 0;
    expect(clipLine(-10, 700, -20, 710, 0, Infinity, vp.w, vp.h, out)).toBe(false);
  });
  it('degenerate and outside', () => {
    expect(clipLine(5, 5, 5, 5, 0, 1, 10, 10, [])).toBe(false);
    expect(clipLine(0, -5, 10, -5, 0, 1, 10, 10, [])).toBe(false);
  });
});

describe('hitTest', () => {
  const a = { x: 100, y: 100 };
  const b = { x: 300, y: 200 };
  it('trendline segment: within 6px, not beyond the ends', () => {
    expect(hitTest('trendline', [a, b], vp, 200, 150)).toBe(HIT_BODY);
    expect(hitTest('trendline', [a, b], vp, 200, 150 + 8)).toBe(HIT_NONE);
    expect(hitTest('trendline', [a, b], vp, 400, 250)).toBe(HIT_NONE);
  });
  it('ray continues past p2 but not before p1', () => {
    expect(hitTest('ray', [a, b], vp, 500, 300)).toBe(HIT_BODY);
    expect(hitTest('ray', [a, b], vp, 0, 50)).toBe(HIT_NONE);
  });
  it('extended hits on both sides', () => {
    expect(hitTest('extended', [a, b], vp, 0, 50)).toBe(HIT_BODY);
    expect(hitTest('extended', [a, b], vp, 500, 300)).toBe(HIT_BODY);
  });
  it('hline / vline', () => {
    expect(hitTest('hline', [a], vp, 700, 104)).toBe(HIT_BODY);
    expect(hitTest('hline', [a], vp, 700, 110)).toBe(HIT_NONE);
    expect(hitTest('vline', [a], vp, 105, 500)).toBe(HIT_BODY);
  });
  it('handles win over body', () => {
    expect(hitTest('trendline', [a, b], vp, 103, 102)).toBe(0);
    expect(hitTest('trendline', [a, b], vp, 298, 199)).toBe(1);
    expect(hitTest('trendline', [a, b], vp, 103, 102, 6, undefined, false)).toBe(HIT_BODY);
  });
  it('rect inside and edge', () => {
    expect(hitTest('rect', [a, b], vp, 200, 150)).toBe(HIT_BODY);
    expect(hitTest('rect', [a, b], vp, 200, 210)).toBe(HIT_NONE);
    expect(hitTest('rect', [a, b], vp, 200, 203)).toBe(HIT_BODY);
  });
  it('fib level lines', () => {
    const ys = [200, 180, 160, 150, 140, 120, 100];
    expect(hitTest('fib', [a, b], vp, 200, 160, 6, ys)).toBe(HIT_BODY);
    expect(hitTest('fib', [a, b], vp, 200, 170, 6, ys)).toBe(HIT_NONE);
    expect(hitTest('fib', [a, b], vp, 500, 160, 6, ys)).toBe(HIT_NONE);
  });
});

describe('misc', () => {
  it('distToSegment', () => {
    expect(distToSegment(5, 5, 0, 0, 10, 0)).toBe(5);
    expect(distToSegment(-3, 4, 0, 0, 10, 0)).toBe(5);
  });
  it('lineSegments for hline/vline span the viewport', () => {
    const out: number[] = [];
    lineSegments('hline', { x: 50, y: 70 }, null, vp, out);
    lineSegments('vline', { x: 50, y: 70 }, null, vp, out);
    expect(out).toEqual([0, 70, 800, 70, 50, 0, 50, 600]);
  });
  it('snapAngle', () => {
    const o = { x: 0, y: 0 };
    expect(snapAngle(0, 0, 100, 10, o)).toEqual({ x: 100, y: 0 });
    expect(snapAngle(0, 0, 10, 100, o)).toEqual({ x: 0, y: 100 });
    expect(snapAngle(0, 0, 100, -80, o)).toEqual({ x: 90, y: -90 });
  });
  it('fib prices and alpha', () => {
    expect(fibLevelPrice(100, 200, 0)).toBe(200);
    expect(fibLevelPrice(100, 200, 1)).toBe(100);
    expect(fibLevelPrice(100, 200, 0.5)).toBe(150);
    expect(withAlpha('#2962ff', 0.1)).toBe('rgba(41,98,255,0.1)');
  });
});

describe('magnet', () => {
  // pixel y of O, H, L, C
  const ys = [100, 60, 140, 120];
  it('off never snaps', () => {
    expect(magnetPick('off', ys, 100)).toBe(-1);
  });
  it('weak snaps only within ~20px', () => {
    expect(WEAK_MAGNET_PX).toBe(20);
    expect(magnetPick('weak', ys, 105)).toBe(0);
    expect(magnetPick('weak', ys, 78)).toBe(1); // 18 px from the high
    expect(magnetPick('weak', ys, 80)).toBe(1); // exactly 20
    expect(magnetPick('weak', ys, 200)).toBe(-1);
    expect(magnetPick('weak', ys, 39)).toBe(-1);
  });
  it('strong always snaps to the nearest', () => {
    expect(magnetPick('strong', ys, 400)).toBe(2);
    expect(magnetPick('strong', ys, -50)).toBe(1);
    expect(magnetPick('strong', ys, 118)).toBe(3);
  });
  it('ignores NaN pixels (values that could not be converted)', () => {
    expect(magnetPick('strong', [NaN, NaN, 50, NaN], 300)).toBe(2);
    expect(magnetPick('strong', [NaN, NaN, NaN, NaN], 300)).toBe(-1);
  });
  it('Ctrl / Meta toggles', () => {
    expect(effectiveMagnet('off', false)).toBe('off');
    expect(effectiveMagnet('off', true)).toBe('strong');
    expect(effectiveMagnet('weak', true)).toBe('off');
    expect(effectiveMagnet('strong', true)).toBe('off');
    expect(effectiveMagnet('weak', false)).toBe('weak');
  });
});

describe('extend modes', () => {
  it('limits', () => {
    expect(extendLimits('trendline')).toEqual([0, 1]);
    expect(extendLimits('ray')).toEqual([0, Infinity]);
    expect(extendLimits('extended')).toEqual([-Infinity, Infinity]);
    expect(extendLimits('trendline', 'left')).toEqual([-Infinity, 1]);
    expect(extendLimits('ray', 'none')).toEqual([0, 1]);
  });
  it('a trendline extended to the right becomes a clipped ray', () => {
    const out: number[] = [];
    lineSegments('trendline', { x: 100, y: 100 }, { x: 200, y: 100 }, vp, out, 'right');
    expect(out).toEqual([100, 100, 800, 100]);
    out.length = 0;
    lineSegments('ray', { x: 100, y: 100 }, { x: 200, y: 100 }, vp, out, 'left');
    expect(out).toEqual([0, 100, 200, 100]);
  });
  it('hit testing follows extend', () => {
    const pts = [{ x: 100, y: 100 }, { x: 200, y: 100 }];
    expect(hitTest('trendline', pts, vp, 500, 100, 6, undefined, false)).toBe(HIT_NONE);
    expect(hitTest('trendline', pts, vp, 500, 100, 6, undefined, false, 2, 'right')).toBe(HIT_BODY);
    expect(hitTest('rect', [{ x: 100, y: 100 }, { x: 200, y: 200 }], vp, 500, 150, 6, undefined, false, 2, 'right')).toBe(HIT_BODY);
  });
  it('long / short hit: handles then body', () => {
    // entry, target, stop, right edge
    const pts = [{ x: 100, y: 200 }, { x: 150, y: 100 }, { x: 150, y: 250 }, { x: 200, y: 200 }];
    expect(hitTest('long', pts, vp, 150, 101, 6, undefined, true, 4)).toBe(1);
    expect(hitTest('long', pts, vp, 200, 200, 6, undefined, true, 4)).toBe(3);
    expect(hitTest('long', pts, vp, 120, 150, 6, undefined, true, 4)).toBe(HIT_BODY);
    expect(hitTest('long', pts, vp, 300, 150, 6, undefined, true, 4)).toBe(HIT_NONE);
  });
});

import { distToPolyline, simplifyPath } from './tools';
import { normalizeDrawing } from './model';

describe('brush', () => {
  it('simplifies a noisy straight line to its ends and keeps corners', () => {
    const line = Array.from({ length: 50 }, (_, i) => ({ x: i, y: 10 + (i % 2) * 0.3 }));
    expect(simplifyPath(line, 1)).toEqual([0, 49]);
    const l = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];
    expect(simplifyPath(l, 1)).toEqual([0, 1, 2]);
  });
  it('hit-tests the polyline', () => {
    const xy = [0, 0, 10, 0, 10, 10];
    expect(distToPolyline(5, 3, xy)).toBeCloseTo(3);
    expect(distToPolyline(13, 5, xy)).toBeCloseTo(3);
    expect(distToPolyline(1, 1, [])).toBe(Infinity);
  });
  it('migrates: a stored brush gets default style fields', () => {
    const d: any = { id: 'a', symbol: 'X', type: 'brush', points: [{ time: 1, price: 1 }, { time: 2, price: 2 }], style: { color: '#fff', width: 2, dash: 'solid' } };
    expect(normalizeDrawing(d, 'X')).toBe(true);
    expect(d.style.opacity).toBe(1);
  });
});
