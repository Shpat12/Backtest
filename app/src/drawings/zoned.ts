/** Date-time <-> unix seconds conversion in an arbitrary IANA zone (for the Coordinates tab). */

const fmts = new Map<string, Intl.DateTimeFormat>();
function fmtFor(tz: string): Intl.DateTimeFormat {
  let f = fmts.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    fmts.set(tz, f);
  }
  return f;
}

/** Wall-clock fields of `t` in `tz`, as if they were UTC fields (ms since epoch). */
function wallAsUtc(t: number, tz: string): number {
  const parts = fmtFor(tz).formatToParts(new Date(t * 1000));
  const g = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour') % 24, g('minute'), g('second')) / 1000;
}

const p2 = (n: number): string => String(n).padStart(2, '0');

/** "YYYY-MM-DDTHH:mm" (value format of <input type="datetime-local">) in the given zone. */
export function toZonedInput(t: number, tz: string): string {
  const d = new Date(wallAsUtc(t, tz) * 1000);
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}T${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}

/** Inverse of toZonedInput. Returns NaN for an invalid string. */
export function fromZonedInput(s: string, tz: string): number {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return NaN;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0) / 1000;
  // offset(t) = wallAsUtc(t) - t; solve t + offset(t) = wall (two fixed-point steps handle DST edges)
  let t = wall;
  for (let i = 0; i < 3; i++) t = wall - (wallAsUtc(t, tz) - t);
  return t;
}
