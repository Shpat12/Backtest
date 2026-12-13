/**
 * App-wide display time zone. Bar times stay unix seconds UTC everywhere; only formatting
 * uses the chosen zone. Used by the chart axis/crosshair, the legend and drawing labels.
 */
import { onExternalKey } from './sync';

const KEY = 'trad.timezone';
let zone = (typeof localStorage !== 'undefined' && localStorage.getItem(KEY)) || 'UTC';
const listeners = new Set<(tz: string) => void>();
const cache = new Map<string, Intl.DateTimeFormat>();

export function getTimeZone(): string {
  return zone;
}

/** IANA zone name, e.g. "UTC", "Europe/London", "America/New_York". */
export function setTimeZone(tz: string): void {
  if (tz === zone) return;
  zone = tz;
  cache.clear();
  try {
    localStorage.setItem(KEY, tz);
  } catch {
    /* ignore */
  }
  for (const cb of [...listeners]) cb(tz);
}

export function onTimeZoneChange(cb: (tz: string) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

type Style = 'datetime' | 'date' | 'time' | 'timeSec' | 'month' | 'year' | 'dayMonth';

function fmt(style: Style): Intl.DateTimeFormat {
  let f = cache.get(style);
  if (!f) {
    const base: Intl.DateTimeFormatOptions = { timeZone: zone, hourCycle: 'h23' };
    const o: Record<Style, Intl.DateTimeFormatOptions> = {
      datetime: { ...base, year: '2-digit', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' },
      date: { ...base, year: '2-digit', month: 'short', day: 'numeric' },
      time: { ...base, hour: '2-digit', minute: '2-digit' },
      timeSec: { ...base, hour: '2-digit', minute: '2-digit', second: '2-digit' },
      month: { ...base, month: 'short' },
      year: { ...base, year: 'numeric' },
      dayMonth: { ...base, day: 'numeric' },
    };
    f = new Intl.DateTimeFormat('en-GB', o[style]);
    cache.set(style, f);
  }
  return f;
}

/** Format unix seconds in the display zone. */
export function formatTime(t: number, style: Style = 'datetime'): string {
  return fmt(style).format(new Date(t * 1000));
}

/** A short list of zones for pickers (any IANA name also works). */
export const COMMON_TIMEZONES = [
  'UTC', 'Europe/London', 'Europe/Berlin', 'Europe/Athens', 'Europe/Moscow', 'Asia/Dubai',
  'Asia/Kolkata', 'Asia/Singapore', 'Asia/Hong_Kong', 'Asia/Tokyo', 'Australia/Sydney',
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Sao_Paulo',
];

/**
 * Axis tick label in the display zone. `type` is Lightweight Charts' TickMarkType:
 * 0 Year, 1 Month, 2 DayOfMonth, 3 Time, 4 TimeWithSeconds.
 */
export function formatTick(t: number, type: number): string {
  switch (type) {
    case 0:
      return formatTime(t, 'year');
    case 1:
      return formatTime(t, 'month');
    case 2:
      return formatTime(t, 'dayMonth');
    case 4:
      return formatTime(t, 'timeSec');
    default:
      return formatTime(t, 'time');
  }
}

// another window changed the zone: adopt it (not saved again)
onExternalKey((key) => {
  if (key !== null && key !== KEY) return;
  let tz = 'UTC';
  try {
    tz = (typeof localStorage !== 'undefined' && localStorage.getItem(KEY)) || 'UTC';
  } catch {
    /* ignore */
  }
  if (tz === zone) return;
  zone = tz;
  cache.clear();
  for (const cb of [...listeners]) cb(tz);
});
