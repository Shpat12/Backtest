import { describe, expect, it } from 'vitest';
import { fromNY, nyOffset, toNY, chicagoOffset, parts } from './tz';

const u = (s: string) => Date.parse(s) / 1000;

describe('tz', () => {
  it('matches Intl for New York across years and DST edges', () => {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' });
    for (let t = u('2005-01-01T00:00:00Z'); t < u('2027-01-01T00:00:00Z'); t += 3600 * 7 + 1234) {
      const name = f.formatToParts(new Date(t * 1000)).find((p) => p.type === 'timeZoneName')!.value; // GMT-4 / GMT-5
      expect(nyOffset(t)).toBe(Number(name.replace('GMT', '')) * 3600);
    }
  });
  it('exact transition instants 2026', () => {
    expect(nyOffset(u('2026-03-08T06:59:59Z'))).toBe(-5 * 3600);
    expect(nyOffset(u('2026-03-08T07:00:00Z'))).toBe(-4 * 3600);
    expect(nyOffset(u('2026-11-01T05:59:59Z'))).toBe(-4 * 3600);
    expect(nyOffset(u('2026-11-01T06:00:00Z'))).toBe(-5 * 3600);
    expect(chicagoOffset(u('2026-07-01T00:00:00Z'))).toBe(-5 * 3600);
  });
  it('round trips', () => {
    const t = u('2026-12-04T14:06:00Z');
    expect(parts(toNY(t)).hh).toBe(9);
    expect(fromNY(toNY(t))).toBe(t);
    const s = u('2026-07-04T13:30:00Z');
    expect(fromNY(toNY(s))).toBe(s);
  });
});
