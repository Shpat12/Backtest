import { describe, expect, it } from 'vitest';
import { fromZonedInput, toZonedInput } from './zoned';

describe('zoned date-time input', () => {
  const t = Date.UTC(2024, 0, 15, 12, 30) / 1000;
  it('UTC', () => {
    expect(toZonedInput(t, 'UTC')).toBe('2024-01-15T12:30');
    expect(fromZonedInput('2024-01-15T12:30', 'UTC')).toBe(t);
  });
  it('winter and summer offsets', () => {
    expect(toZonedInput(t, 'America/New_York')).toBe('2024-01-15T07:30');
    expect(fromZonedInput('2024-01-15T07:30', 'America/New_York')).toBe(t);
    const s = Date.UTC(2024, 6, 15, 12, 30) / 1000;
    expect(toZonedInput(s, 'Europe/Berlin')).toBe('2024-07-15T14:30');
    expect(fromZonedInput('2024-07-15T14:30', 'Europe/Berlin')).toBe(s);
    expect(toZonedInput(t, 'Asia/Kolkata')).toBe('2024-01-15T18:00');
  });
  it('rejects garbage', () => {
    expect(Number.isNaN(fromZonedInput('nope', 'UTC'))).toBe(true);
  });
});
