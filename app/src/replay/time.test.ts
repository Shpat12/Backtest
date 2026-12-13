import { describe, expect, it } from 'vitest';
import { fromLocalInput, toLocalInput } from './time';

describe('local input times', () => {
  it('round-trips in several zones (incl. DST)', () => {
    const t = Date.UTC(2026, 9, 5, 13, 45) / 1000;
    for (const tz of ['UTC', 'Europe/Athens', 'America/New_York', 'Asia/Tokyo']) {
      expect(fromLocalInput(toLocalInput(t, tz), tz)).toBe(t);
    }
    expect(toLocalInput(t, 'Europe/Athens')).toBe('2026-10-05T16:45');
    expect(fromLocalInput('2026-01-15T09:30', 'America/New_York')).toBe(Date.UTC(2026, 0, 15, 14, 30) / 1000);
    expect(fromLocalInput('garbage', 'UTC')).toBeNull();
  });
});
