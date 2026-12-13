import { describe, expect, it } from 'vitest';
import { deriveSymbol, parseCsv } from './csv';

const utc = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h, mi, s) / 1000;

describe('parseCsv', () => {
  it('parses MT4 (no header, date,time,o,h,l,c,v)', () => {
    const text = '2024.01.02,00:00,1.10000,1.10100,1.09900,1.10050,120\r\n2024.01.02,00:01,1.10050,1.10200,1.10000,1.10150,80\r\n2024.01.02,00:02,1.10150,1.10160,1.10100,1.10110,55\r\n';
    const { info, bars } = parseCsv(text, 'C:\\data\\EURUSD_M1.csv');
    expect(info.format).toBe('mt4');
    expect(info.symbol).toBe('EURUSD');
    expect(info.rows).toBe(3);
    expect(bars.time[0]).toBe(utc(2024, 1, 2));
    expect(bars.time[2]).toBe(utc(2024, 1, 2, 0, 2));
    expect(bars.open[0]).toBe(1.1);
    expect(bars.close[1]).toBe(1.1015);
    expect(bars.volume[1]).toBe(80);
    expect(info.hasVolume).toBe(true);
    expect(info.baseTfSeconds).toBe(60);
    expect(info.baseTimeframe).toBe('M1');
    expect(info.availableTimeframes).toEqual(['M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN']);
    expect(info.skippedRows).toBe(0);
  });

  it('parses MT5 tab export with angle-bracket header and TICKVOL', () => {
    const text =
      '\uFEFF<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\t<SPREAD>\n' +
      '2024.03.01\t10:00:00\t1.0800\t1.0810\t1.0795\t1.0805\t300\t0\t10\n' +
      '2024.03.01\t10:05:00\t1.0805\t1.0820\t1.0800\t1.0815\t250\t0\t10\n' +
      '2024.03.01\t10:10:00\t1.0815\t1.0816\t1.0790\t1.0795\t410\t0\t10\n';
    const { info, bars } = parseCsv(text, 'EURUSD_M5_202403011000_202403011010.csv');
    expect(info.format).toBe('mt5');
    expect(info.symbol).toBe('EURUSD');
    expect(info.baseTimeframe).toBe('M5');
    expect(info.availableTimeframes[0]).toBe('M5');
    expect(bars.volume[0]).toBe(300);
    expect(bars.time[1]).toBe(utc(2024, 3, 1, 10, 5));
  });

  it('falls back to VOL when TICKVOL is all zero', () => {
    const text = '<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\n2024.03.01\t10:00\t1\t2\t0.5\t1.5\t0\t7\n2024.03.01\t10:01\t1\t2\t0.5\t1.5\t0\t9\n';
    const { bars, info } = parseCsv(text, 'x.csv');
    expect(info.hasVolume).toBe(true);
    expect(Array.from(bars.volume)).toEqual([7, 9]);
  });

  it('parses header CSV with ISO times and offsets', () => {
    const text = 'time,open,high,low,close,volume\n2024-01-02T10:00:00Z,10,12,9,11,100\n2024-01-02T13:00:00+02:00,11,13,10,12,200\n2024-01-02T12:00:00.500,12,14,11,13,300\n';
    const { info, bars } = parseCsv(text, 'AAPL-1h.csv');
    expect(info.format).toBe('header');
    expect(info.symbol).toBe('AAPL');
    expect(bars.time[0]).toBe(utc(2024, 1, 2, 10));
    expect(bars.time[1]).toBe(utc(2024, 1, 2, 11)); // +02:00 -> UTC
    expect(bars.time[2]).toBe(utc(2024, 1, 2, 12) + 0.5);
  });

  it('parses unix milliseconds and seconds', () => {
    const ms = '1704190800000,1,2,0.5,1.5,10\n1704194400000,1.5,2.5,1,2,20\n';
    const a = parseCsv(ms, 'btcusdt-1h.csv');
    expect(a.info.format).toBe('unix');
    expect(a.info.symbol).toBe('BTCUSDT');
    expect(a.bars.time[0]).toBe(1704190800);
    expect(a.info.baseTimeframe).toBe('H1');
    const sec = 'timestamp,open,high,low,close\n1704190800,1,2,0.5,1.5\n1704190860,1.5,2.5,1,2\n';
    const b = parseCsv(sec, 'a.csv');
    expect(b.bars.time[1]).toBe(1704190860);
    expect(b.info.baseTimeframe).toBe('M1');
    expect(b.info.hasVolume).toBe(false);
  });

  it('parses ; delimiter with decimal comma', () => {
    const text = 'Date;Time;Open;High;Low;Close;Volume\n02.01.2024;10:00;1,1050;1,1100;1,1000;1,1080;12\n02.01.2024;11:00;1,1080;1,1120;1,1070;1,1090;15\n';
    const { bars, info } = parseCsv(text, 'x.csv');
    expect(bars.open[0]).toBe(1.105);
    expect(bars.close[1]).toBe(1.109);
    expect(bars.time[0]).toBe(utc(2024, 1, 2, 10));
    expect(info.baseTimeframe).toBe('H1');
  });

  it('sorts unsorted rows and drops duplicate timestamps keeping the last', () => {
    const text = '2024.01.02,00:02,3,3,3,3,3\n2024.01.02,00:00,1,1,1,1,1\n2024.01.02,00:01,2,2,2,2,2\n2024.01.02,00:01,9,9,9,9,9\n';
    const { bars, info } = parseCsv(text, 'a.csv');
    expect(info.rows).toBe(3);
    expect(Array.from(bars.time)).toEqual([utc(2024, 1, 2), utc(2024, 1, 2, 0, 1), utc(2024, 1, 2, 0, 2)]);
    expect(Array.from(bars.open)).toEqual([1, 9, 3]);
  });

  it('parses DD.MM.YYYY and DD/MM/YYYY (MM/DD when forced by a later row)', () => {
    const dot = parseCsv('25.12.2023;10:00;1;2;0;1\n26.12.2023;10:00;1;2;0;1\n', 'a.csv');
    expect(dot.bars.time[0]).toBe(utc(2023, 12, 25, 10));
    const sl = parseCsv('datetime,o,h,l,c\n01/02/2024 10:00,1,2,0,1\n02/02/2024 10:00,1,2,0,1\n', 'a.csv');
    expect(sl.bars.time[0]).toBe(utc(2024, 2, 1, 10));
    const us = parseCsv('datetime,o,h,l,c\n01/02/2024 10:00,1,2,0,1\n01/13/2024 10:00,1,2,0,1\n', 'a.csv');
    expect(us.bars.time[0]).toBe(utc(2024, 1, 2, 10));
    expect(us.bars.time[1]).toBe(utc(2024, 1, 13, 10));
  });

  it('parses YYYYMMDD with HHMMSS and YYYY/MM/DD', () => {
    const a = parseCsv('20240102,100000,1,2,0,1,5\n20240102,110000,1,2,0,1,5\n', 'a.csv');
    expect(a.bars.time[0]).toBe(utc(2024, 1, 2, 10));
    const b = parseCsv('2024/01/02,1,2,0,1\n2024/01/03,1,2,0,1\n', 'a.csv');
    expect(b.info.baseTimeframe).toBe('D1');
    expect(b.bars.time[1]).toBe(utc(2024, 1, 3));
  });

  it('skips bad rows and counts them; widens high/low', () => {
    const text = '2024.01.02,00:00,1.0,1.1,0.9,1.05,1\nGARBAGE LINE\n2024.01.02,00:01,abc,1,1,1,1\n\n2024.01.02,00:02,1.0,0.5,1.5,1.2,1\n2024.01.99,00:03,1,1,1,1,1\n';
    const { info, bars } = parseCsv(text, 'a.csv');
    expect(info.rows).toBe(2);
    expect(info.skippedRows).toBe(3);
    // open 1.0, high 0.5, low 1.5, close 1.2 -> high 1.2, low 1.0
    expect(bars.high[1]).toBe(1.2);
    expect(bars.low[1]).toBe(1.0);
  });

  it('detects mode gap ignoring weekends, MN and W1', () => {
    const rows: string[] = [];
    for (let i = 0; i < 5; i++) rows.push(`2024.01.0${i + 1},00:00,1,1,1,1,1`);
    rows.push('2024.01.15,00:00,1,1,1,1,1');
    const d = parseCsv(rows.join('\n'), 'a.csv');
    expect(d.info.baseTimeframe).toBe('D1');
    const m = parseCsv('2024-01-01,1,1,1,1\n2024-02-01,1,1,1,1\n2024-03-01,1,1,1,1\n2024-04-01,1,1,1,1\n', 'a.csv');
    expect(m.info.baseTimeframe).toBe('MN');
    expect(m.info.availableTimeframes).toEqual(['MN']);
    const w = parseCsv('2024-01-01,1,1,1,1\n2024-01-08,1,1,1,1\n2024-01-15,1,1,1,1\n', 'a.csv');
    expect(w.info.baseTimeframe).toBe('W1');
    expect(w.info.availableTimeframes).toEqual(['W1', 'MN']);
  });

  it('non-standard base interval', () => {
    const { info } = parseCsv('2024.01.02,00:00,1,1,1,1\n2024.01.02,02:00,1,1,1,1\n2024.01.02,04:00,1,1,1,1\n', 'a.csv');
    expect(info.baseTfSeconds).toBe(7200);
    expect(info.baseTimeframe).toBeNull();
    expect(info.availableTimeframes).toEqual(['H4', 'D1', 'W1', 'MN']);
  });

  it('throws on empty / unparseable files', () => {
    expect(() => parseCsv('', 'a.csv')).toThrow();
    expect(() => parseCsv('hello,world\nfoo,bar\n', 'a.csv')).toThrow();
  });
});

describe('deriveSymbol', () => {
  it('strips dir, extension, MT5 range and timeframe token', () => {
    expect(deriveSymbol('EURUSD_M1.csv')).toBe('EURUSD');
    expect(deriveSymbol('btcusdt-1h.csv')).toBe('BTCUSDT');
    expect(deriveSymbol('/a/b/XAUUSD_H4_202001010000_202401010000.csv')).toBe('XAUUSD');
    expect(deriveSymbol('C:\\x\\GBPJPY.daily.txt')).toBe('GBPJPY');
    expect(deriveSymbol('SPX 15m.csv')).toBe('SPX');
    expect(deriveSymbol('eurusd.csv')).toBe('EURUSD');
    expect(deriveSymbol('US30_D1.csv')).toBe('US30');
  });
});

describe('symbol column', () => {
  it('uses the contract root as symbol', () => {
    const text = 'datetime,open,high,low,close,volume,contract\n2026-12-04 21:58:00,1,2,0.5,1.5,10,NQ 12-26\n2026-12-04 21:59:00,1,2,0.5,1.5,10,NQ 12-26\n';
    expect(parseCsv(text, 'nq_market_hours_utc.csv').info.symbol).toBe('NQ');
    expect(parseCsv('2024.01.02,00:00,1,2,0.5,1.5,7\n2024.01.02,00:01,1,2,0.5,1.5,7\n', 'EURUSD_M1.csv').info.symbol).toBe('EURUSD');
  });
});
