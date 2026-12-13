import { describe, expect, it } from 'vitest';
import { composeLayout, screenshotFileName } from './screenshot';

describe('screenshotFileName', () => {
  it('uses d.m.yyyy.png without zero padding', () => {
    expect(screenshotFileName(new Date(2026, 11, 12))).toBe('12.12.2026.png');
    expect(screenshotFileName(new Date(2027, 0, 5))).toBe('5.1.2027.png');
  });
});

describe('composeLayout', () => {
  it('lays a 2x2 grid out relative to the bounding box', () => {
    const r = (x: number, y: number) => ({ x: 100 + x, y: 50 + y, w: 400, h: 300 });
    const l = composeLayout([r(0, 0), r(400, 0), r(0, 300), r(400, 300)], 1);
    expect(l.width).toBe(800);
    expect(l.height).toBe(600);
    expect(l.places[3]).toEqual({ x: 400, y: 300, w: 400, h: 300 });
  });
  it('scales by the device ratio and keeps shared edges seamless', () => {
    const l = composeLayout([{ x: 0, y: 0, w: 333.3, h: 100 }, { x: 333.3, y: 0, w: 333.4, h: 100 }], 1.5);
    expect(l.width).toBe(1000);
    expect(l.height).toBe(150);
    expect(l.places[0].x + l.places[0].w).toBe(l.places[1].x);
    expect(l.places[1].x + l.places[1].w).toBe(l.width);
  });
  it('handles an empty list', () => {
    expect(composeLayout([], 2)).toEqual({ width: 0, height: 0, places: [] });
  });
});

import { vi } from 'vitest';
import { requestRemoteShot, screenshotNameForTime, sideBySide, type Bus } from './screenshot';

describe('screenshotNameForTime', () => {
  it('uses the date in the display time zone', () => {
    const t = Date.UTC(2026, 11, 11, 23, 30) / 1000; // 11 Dec 23:30 UTC
    expect(screenshotNameForTime(t, 'UTC')).toBe('11.12.2026.png');
    expect(screenshotNameForTime(t, 'Europe/Athens')).toBe('12.12.2026.png');
    expect(screenshotNameForTime(t, 'America/New_York')).toBe('11.12.2026.png');
  });
  it('falls back to today without data', () => {
    expect(screenshotNameForTime(null, 'UTC', new Date(2027, 0, 5))).toBe('5.1.2027.png');
  });
});

describe('cross-window screenshot', () => {
  it('places the other window on the right at the same height', () => {
    expect(sideBySide(800, 400, 600, 200)).toEqual({ width: 800 + 1200, height: 400, bw: 1200 });
  });
  function bus() {
    const hs: Record<string, ((d: unknown) => void)[]> = {};
    const emitted: { name: string; data: any }[] = [];
    const b: Bus = {
      emit: (name, data) => void emitted.push({ name, data }),
      on: (name, cb) => {
        (hs[name] ??= []).push(cb);
        return () => (hs[name] = hs[name].filter((x) => x !== cb));
      },
    };
    return { b, emitted, fire: (n: string, d: unknown) => (hs[n] ?? []).forEach((h) => h(d)) };
  }
  it('resolves with the reply that matches the request id', async () => {
    const { b, emitted, fire } = bus();
    const p = requestRemoteShot(b, 1500, 'r1');
    expect(emitted[0]).toEqual({ name: 'screenshot-request', data: { id: 'r1' } });
    fire('screenshot-result', { id: 'other', png: 'X' });
    fire('screenshot-result', { id: 'r1', png: 'PNG' });
    expect(await p).toBe('PNG');
  });
  it('times out to null', async () => {
    vi.useFakeTimers();
    const { b } = bus();
    const p = requestRemoteShot(b, 1500, 'r2');
    vi.advanceTimersByTime(1600);
    expect(await p).toBeNull();
    vi.useRealTimers();
  });
});
