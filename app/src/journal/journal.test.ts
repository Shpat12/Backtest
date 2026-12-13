import { describe, expect, it } from 'vitest';
import { csvToTrades, mergeTrades, parseCsv, tradesToCsv } from './csv';
import { makeTrade, normalizeTrade, rMultiple } from './model';
import { applyFilter, byHour, bySetup, byWeekday, computeStats } from './stats';

const T0 = Date.UTC(2026, 9, 5, 9, 30) / 1000; // Monday
const mk = (i: number, side: 'long' | 'short', entry: number, exit: number, extra: Partial<Parameters<typeof makeTrade>[0]> = {}) =>
  makeTrade({ id: `id${i}`, symbol: 'NQ', side, entryTime: T0 + i * 3600, entryPrice: entry, exitTime: T0 + i * 3600 + 600, exitPrice: exit, qty: 1, pointValue: 20, ...extra });

describe('trade math', () => {
  it('points, dollars, R and duration', () => {
    const t = mk(0, 'long', 100, 110, { sl: 95, qty: 2 });
    expect(t.pnlPoints).toBe(10);
    expect(t.pnlUsd).toBe(400);
    expect(t.r).toBe(2);
    expect(t.durationSec).toBe(600);
    expect(mk(1, 'short', 100, 110, { sl: 105 }).r).toBe(-2);
    expect(rMultiple('long', 100, 110, null)).toBeNull();
    expect(rMultiple('long', 100, 110, 100)).toBeNull();
  });
  it('normalizeTrade rejects broken rows and recomputes derived fields', () => {
    expect(normalizeTrade({ side: 'long' })).toBeNull();
    const t = normalizeTrade({ side: 'short', entryTime: 1, exitTime: 2, entryPrice: 10, exitPrice: 8, qty: 3, pointValue: 5, pnlUsd: 999 } as never)!;
    expect(t.pnlUsd).toBe(30);
  });
});

describe('stats', () => {
  const trades = [
    mk(0, 'long', 100, 110, { sl: 95, setup: 'ORB', tags: ['a'] }), // +200
    mk(1, 'long', 100, 95, { sl: 95, setup: 'ORB' }), // -100
    mk(2, 'short', 100, 90, { setup: 'fade' }), // +200
    mk(3, 'long', 100, 90, { setup: 'fade', tags: ['a', 'b'] }), // -200
    mk(4, 'long', 100, 90), // -200
  ];
  const s = computeStats(trades);
  it('headline numbers', () => {
    expect(s.trades).toBe(5);
    expect(s.wins).toBe(2);
    expect(s.losses).toBe(3);
    expect(s.winRate).toBeCloseTo(0.4);
    expect(s.netUsd).toBe(-100);
    expect(s.avgWin).toBe(200);
    expect(s.avgLoss).toBeCloseTo(-500 / 3);
    expect(s.profitFactor).toBeCloseTo(400 / 500);
    expect(s.expectancy).toBe(-20);
    expect(s.equity).toEqual([200, 100, 300, 100, -100]);
    expect(s.maxDrawdown).toBe(400); // 300 -> -100
    expect(s.avgR).toBeCloseTo((2 - 1) / 2);
  });
  it('empty and lossless', () => {
    expect(computeStats([]).profitFactor).toBeNull();
    expect(computeStats([trades[0]]).profitFactor).toBe(Infinity);
  });
  it('groups', () => {
    expect(bySetup(trades).map((b) => [b.key, b.pnlUsd])).toEqual([['ORB', 100], ['fade', 0], ['(none)', -200]]);
    expect(byWeekday(trades, 'UTC')).toEqual([{ key: 'Mon', trades: 5, pnlUsd: -100, wins: 2 }]);
    expect(byHour(trades, 'UTC').map((b) => b.key)).toEqual(['09', '10', '11', '12', '13']);
    expect(byHour(trades, 'Europe/Athens')[0].key).toBe('12');
  });
  it('filters', () => {
    expect(applyFilter(trades, { tag: 'a' }).map((t) => t.id)).toEqual(['id0', 'id3']);
    expect(applyFilter(trades, { setup: 'fade', result: 'win' }).map((t) => t.id)).toEqual(['id2']);
    expect(applyFilter(trades, { result: 'loss' }).length).toBe(3);
    expect(applyFilter(trades, { from: T0 + 2 * 3600, to: T0 + 3 * 3600 + 700 }).length).toBe(2);
    expect(applyFilter(trades, { symbol: 'ES' }).length).toBe(0);
  });
});

describe('csv', () => {
  it('round-trips trades including quotes, commas and line breaks', () => {
    const t = mk(0, 'long', 100.25, 110.5, { sl: 95, tp: 120, tags: ['a', 'b c'], setup: 'ORB, "classic"', notes: 'line1\nline2, "quoted"', entryShot: 'C:\\pics\\a.png', exitReason: 'tp', note: 'x' });
    const u = mk(1, 'short', 50, 51, { source: 'manual' });
    const { trades, skipped } = csvToTrades(tradesToCsv([t, u]));
    expect(skipped).toBe(0);
    expect(trades).toEqual([t, u]);
  });
  it('parses quoted cells and skips bad rows', () => {
    expect(parseCsv('a,"b,c",d\r\n1,"x ""y""",3\n')).toEqual([['a', 'b,c', 'd'], ['1', 'x "y"', '3']]);
    const r = csvToTrades('side,entryTime,exitTime,entryPrice,exitPrice\nlong,1,2,10,12\nnope,1,2,3,4\n');
    expect(r.trades.length).toBe(1);
    expect(r.skipped).toBe(1);
    expect(r.trades[0].pnlPoints).toBe(2);
  });
  it('merge skips known ids', () => {
    const a = mk(0, 'long', 1, 2);
    const m = mergeTrades([a], [a, mk(1, 'long', 1, 2)]);
    expect(m.added).toBe(1);
    expect(m.merged.length).toBe(2);
  });
});
