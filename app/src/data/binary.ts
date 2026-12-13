import type { Bars } from '../types';

/** Wire format: u32 count, u32 reserved, then f64[count] x 6 (time, open, high, low, close, volume). */
export function decodeBars(buf: ArrayBuffer): Bars {
  const count = new DataView(buf).getUint32(0, true);
  if (buf.byteLength < 8 + 48 * count) throw new Error(`Bar buffer too small: ${buf.byteLength} bytes for ${count} bars`);
  const col = (i: number) => new Float64Array(buf, 8 + i * 8 * count, count);
  return { count, time: col(0), open: col(1), high: col(2), low: col(3), close: col(4), volume: col(5) };
}

/** Encodes (copies) the first `count` entries of every column. */
export function encodeBars(bars: Bars): ArrayBuffer {
  const n = bars.count;
  const buf = new ArrayBuffer(8 + 48 * n);
  const dv = new DataView(buf);
  dv.setUint32(0, n, true);
  dv.setUint32(4, 0, true);
  const cols = [bars.time, bars.open, bars.high, bars.low, bars.close, bars.volume];
  for (let i = 0; i < 6; i++) new Float64Array(buf, 8 + i * 8 * n, n).set(cols[i].subarray(0, n));
  return buf;
}

export function emptyBars(): Bars {
  const z = new Float64Array(0);
  return { count: 0, time: z, open: z, high: z, low: z, close: z, volume: z };
}
