import { afterEach, describe, expect, it } from 'vitest';
import { formatTick, formatTime, setTimeZone } from './timefmt';

describe('timefmt', () => {
  afterEach(() => setTimeZone('UTC'));
  const t = Date.UTC(2024, 0, 15, 12, 30, 45) / 1000; // 12:30:45 UTC, winter
  it('formats ticks in UTC', () => {
    expect(formatTick(t, 3)).toBe('12:30');
    expect(formatTick(t, 4)).toBe('12:30:45');
    expect(formatTick(t, 2)).toBe('15');
    expect(formatTick(t, 1)).toBe('Jan');
    expect(formatTick(t, 0)).toBe('2024');
  });
  it('shifts by the zone offset (America/New_York = UTC-5 in winter, -4 in summer)', () => {
    setTimeZone('America/New_York');
    expect(formatTick(t, 3)).toBe('07:30');
    expect(formatTime(t, 'datetime')).toContain('07:30');
    const summer = Date.UTC(2024, 6, 15, 12, 30) / 1000;
    expect(formatTick(summer, 3)).toBe('08:30');
  });
  it('moves the day across midnight', () => {
    const early = Date.UTC(2024, 0, 15, 2, 0) / 1000;
    expect(formatTick(early, 2)).toBe('15');
    setTimeZone('America/New_York');
    expect(formatTick(early, 2)).toBe('14');
    setTimeZone('Asia/Tokyo');
    expect(formatTick(t, 3)).toBe('21:30');
  });
});
