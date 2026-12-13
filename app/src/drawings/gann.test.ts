import { describe, expect, it } from 'vitest';
import { GANN_SLOTS, defaultGannLevels, defaultGannStyle, gannBodyHit, gannLabel, gannPrice, gannTime, priceLabelPos, sortedEnabledGann, timeLabelPos } from './gann';
import { HIT_BODY, HIT_NONE, hitTest } from './tools';
import { defaultStyle, factoryStyle, normalizeDrawing } from './model';
import type { Drawing } from '../types';

describe('gann defaults', () => {
  it('7 slots, TradingView values, all enabled', () => {
    const l = defaultGannLevels();
    expect(l.length).toBe(GANN_SLOTS);
    expect(l.map((x) => x.value)).toEqual([0, 0.25, 0.382, 0.5, 0.618, 0.75, 1]);
    expect(l.every((x) => x.on && /^#/.test(x.color))).toBe(true);
    const s = defaultGannStyle();
    expect(s.angles).toBe(false);
    expect(s.reverse).toBe(false);
    expect(s.priceLevels.length).toBe(7);
    expect(s.timeLevels.length).toBe(7);
  });
});

describe('level math', () => {
  it('price: level 0 at point 1, 1 at point 2', () => {
    expect(gannPrice(100, 200, 0)).toBe(100);
    expect(gannPrice(100, 200, 1)).toBe(200);
    expect(gannPrice(100, 200, 0.382)).toBeCloseTo(138.2, 9);
    expect(gannPrice(200, 100, 0.25)).toBe(175);
  });
  it('price reverse swaps direction', () => {
    expect(gannPrice(100, 200, 0, true)).toBe(200);
    expect(gannPrice(100, 200, 1, true)).toBe(100);
    expect(gannPrice(100, 200, 0.25, true)).toBe(175);
  });
  it('time: linear between anchors, fractional seconds allowed', () => {
    expect(gannTime(1000, 2000, 0)).toBe(1000);
    expect(gannTime(1000, 2000, 1)).toBe(2000);
    expect(gannTime(1000, 2000, 0.382)).toBeCloseTo(1382, 9);
    expect(gannTime(1000, 1001, 0.5)).toBe(1000.5);
    expect(gannTime(2000, 1000, 0.25)).toBe(1750);
  });
  it('time reverse', () => {
    expect(gannTime(1000, 2000, 0, true)).toBe(2000);
    expect(gannTime(1000, 2000, 1, true)).toBe(1000);
    expect(gannTime(1000, 2000, 0.75, true)).toBe(1250);
  });
  it('levels outside 0..1 extrapolate', () => {
    expect(gannPrice(100, 200, 1.5)).toBe(250);
    expect(gannTime(1000, 2000, -0.5)).toBe(500);
  });
});

describe('ordering and labels', () => {
  it('sorts enabled levels by value', () => {
    const l = defaultGannLevels();
    l[0].value = 0.9;
    l[1].on = false;
    const out = new Int32Array(GANN_SLOTS);
    const n = sortedEnabledGann(l, out);
    expect(n).toBe(6);
    const vals = Array.from(out.subarray(0, n)).map((i) => l[i].value);
    expect(vals).toEqual([...vals].sort((a, b) => a - b));
  });
  it('formats labels', () => {
    expect(gannLabel(0.382)).toBe('0.382');
    expect(gannLabel(1)).toBe('1');
    expect(gannLabel(0.33333)).toBe('0.333');
  });
  it('price labels: left/right of the box, flipped inside when there is no room', () => {
    expect(priceLabelPos('left', 100, 300, 30, 4, 800)).toEqual({ x: 96, align: 'right' });
    expect(priceLabelPos('left', 20, 300, 30, 4, 800)).toEqual({ x: 24, align: 'left' });
    expect(priceLabelPos('right', 100, 300, 30, 4, 800)).toEqual({ x: 304, align: 'left' });
    expect(priceLabelPos('right', 100, 790, 30, 4, 800)).toEqual({ x: 786, align: 'right' });
  });
  it('time labels: above top edge / below bottom edge', () => {
    expect(timeLabelPos('top', 200, 100, 3)).toEqual({ y: 97, baseline: 'bottom' });
    expect(timeLabelPos('bottom', 200, 100, 3)).toEqual({ y: 203, baseline: 'top' });
  });
});

describe('hit-testing', () => {
  const a = { x: 100, y: 100 };
  const b = { x: 300, y: 200 };
  const corners = [a, b, { x: 100, y: 200 }, { x: 300, y: 100 }];
  const vp = { w: 800, h: 600 };
  it('4 corner handles win over the body', () => {
    expect(hitTest('gannbox', corners, vp, 102, 101)).toBe(0);
    expect(hitTest('gannbox', corners, vp, 299, 199)).toBe(1);
    expect(hitTest('gannbox', corners, vp, 101, 199)).toBe(2);
    expect(hitTest('gannbox', corners, vp, 301, 99)).toBe(3);
  });
  it('body inside the box, none outside', () => {
    expect(hitTest('gannbox', corners, vp, 200, 150)).toBe(HIT_BODY);
    expect(hitTest('gannbox', corners, vp, 200, 220)).toBe(HIT_NONE);
    expect(hitTest('gannbox', corners, vp, 320, 150)).toBe(HIT_NONE);
  });
  it('handles are ignored when not selected', () => {
    expect(hitTest('gannbox', corners, vp, 102, 101, 6, undefined, false, 4)).toBe(HIT_BODY);
  });
  it('body extends to levels outside the 0..1 range', () => {
    const xs = [100, 300, 400, NaN];
    const ys = [100, 200, 50, NaN];
    expect(gannBodyHit(100, 100, 300, 200, xs, ys, 380, 150, 6)).toBe(true);
    expect(gannBodyHit(100, 100, 300, 200, xs, ys, 200, 60, 6)).toBe(true);
    expect(gannBodyHit(100, 100, 300, 200, xs, ys, 450, 150, 6)).toBe(false);
    expect(gannBodyHit(100, 100, 300, 200, xs, ys, 200, 20, 6)).toBe(false);
  });
});

describe('model / migration', () => {
  const mk = (style: unknown): Drawing =>
    ({ id: 'g', symbol: 'X', type: 'gannbox', points: [{ time: 1, price: 1 }, { time: 2, price: 2 }], style }) as Drawing;
  it('fills a bare style with defaults', () => {
    const d = mk({ color: '#ff0000', width: 1, dash: 'solid' });
    expect(normalizeDrawing(d, 'X')).toBe(true);
    expect(d.style.gann!.priceLevels.length).toBe(7);
    expect(d.style.gann!.timeLevels.length).toBe(7);
    expect(d.style.gann!.timeBg).toBe(true);
    expect(d.style.color).toBe('#ff0000');
    expect(d.position).toBeUndefined();
  });
  it('pads short level arrays and keeps customised ones', () => {
    const g = defaultGannStyle();
    g.priceLevels = g.priceLevels.slice(0, 3);
    g.priceLevels[1].value = 0.9;
    g.angles = true;
    const d = mk({ ...factoryStyle('gannbox'), gann: g });
    expect(normalizeDrawing(d, 'X')).toBe(true);
    expect(d.style.gann!.priceLevels.length).toBe(7);
    expect(d.style.gann!.priceLevels[1].value).toBe(0.9);
    expect(d.style.gann!.angles).toBe(true);
    expect(d.style.gann!.priceLevels[6].value).toBe(1);
  });
  it('rejects a box with one point', () => {
    const d = mk({});
    d.points = [d.points[0]];
    expect(normalizeDrawing(d, 'X')).toBe(false);
  });
  it('default style for new boxes', () => {
    const st = defaultStyle('gannbox');
    expect(st.gann!.priceLevels.length).toBe(7);
  });
});
