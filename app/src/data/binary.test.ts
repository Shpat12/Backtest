import { describe, expect, it } from 'vitest';
import { decodeBars, encodeBars } from './binary';
import { generateSampleBars } from './sample';

describe('binary', () => {
  it('round trips and decodes zero-copy', () => {
    const bars = generateSampleBars(1000);
    const buf = encodeBars(bars);
    expect(buf.byteLength).toBe(8 + 48 * 1000);
    const dv = new DataView(buf);
    expect(dv.getUint32(0, true)).toBe(1000);
    expect(dv.getUint32(4, true)).toBe(0);
    const d = decodeBars(buf);
    expect(d.count).toBe(1000);
    expect(d.time.buffer).toBe(buf);
    expect(d.time.byteOffset).toBe(8);
    expect(d.open.byteOffset).toBe(8 + 8000);
    for (const k of ['time', 'open', 'high', 'low', 'close', 'volume'] as const) expect(Array.from(d[k])).toEqual(Array.from(bars[k]));
  });

  it('encodes only the first count entries of oversized columns', () => {
    const b = generateSampleBars(10);
    const big = { ...b, count: 5 };
    expect(encodeBars(big).byteLength).toBe(8 + 48 * 5);
    expect(decodeBars(encodeBars(big)).count).toBe(5);
  });

  it('rejects truncated buffers', () => {
    const buf = encodeBars(generateSampleBars(10));
    expect(() => decodeBars(buf.slice(0, 100))).toThrow();
  });

  it('sample generator is deterministic and sorted', () => {
    const a = generateSampleBars(500, 7);
    const b = generateSampleBars(500, 7);
    expect(Array.from(a.close)).toEqual(Array.from(b.close));
    for (let i = 1; i < 500; i++) expect(a.time[i]).toBeGreaterThan(a.time[i - 1]);
  });
});
