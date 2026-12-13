/** Wall-clock <-> unix time in an IANA zone (the app's display zone), for the date/time inputs. */

function parts(t: number, tz: string): Record<string, number> {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(t * 1000));
  const o: Record<string, number> = {};
  for (const x of p) if (x.type !== 'literal') o[x.type] = Number(x.value);
  return o;
}

/** `YYYY-MM-DDTHH:mm` (the value format of <input type="datetime-local">) of unix seconds in `tz`. */
export function toLocalInput(t: number, tz: string): string {
  const p = parts(t, tz);
  const z = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${z(p.year, 4)}-${z(p.month)}-${z(p.day)}T${z(p.hour % 24)}:${z(p.minute)}`;
}

/** Unix seconds of a `datetime-local` value read as wall-clock time in `tz`; null when it does not parse. */
export function fromLocalInput(v: string, tz: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(v.trim());
  if (!m) return null;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0) / 1000;
  const off = (t: number) => {
    const p = parts(t, tz);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) / 1000 - t;
  };
  let t = guess - off(guess);
  t = guess - off(t); // second pass settles zones whose offset changes between the guess and the result
  return Number.isFinite(t) ? t : null;
}
