/**
 * CSV parser for OHLC(V) files (MT4 / MT5 / header / unix / ISO ...). The Rust side implements the same rules.
 * Parses line by line with indexOf / charCodeAt, no regex per line, no per-row objects.
 */
import type { Bars, DatasetInfo } from '../types';
import { detectBase, daysFromCivil } from './resample';

export interface ParsedCsv {
  info: Omit<DatasetInfo, 'id'>;
  bars: Bars;
}

// ---------------------------------------------------------------------------
// Symbol from file name
// ---------------------------------------------------------------------------

const TF_TOKEN = /[_\-. ](?:(?:m|h|d|w|mn)\d*|\d+(?:m|min|h|d|w)|daily|weekly|monthly|hourly|minute|ticks?)$/i;
const MT5_RANGE = /_\d{12}_\d{12}$/;

export function deriveSymbol(path: string): string {
  let name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  const dot = name.lastIndexOf('.');
  if (dot > 0) name = name.slice(0, dot);
  const orig = name;
  name = name.replace(MT5_RANGE, '');
  name = name.replace(TF_TOKEN, '');
  if (!name) name = orig;
  return name.toUpperCase();
}

// ---------------------------------------------------------------------------
// Low-level field parsers working on [s, e) ranges of the source text
// ---------------------------------------------------------------------------

/** Shared scratch state (single-threaded; reset per parse). */
const P = { mdy: false, conflict: false, pos: 0, off: 0 };

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

/** Parses a decimal number from [s,e). NaN if not a plain number. `comma` allows ',' as decimal separator. */
function parseNum(text: string, s: number, e: number, comma: boolean): number {
  let c = 0;
  while (s < e && ((c = text.charCodeAt(s)) <= 32 || c === 34 || c === 39)) s++;
  while (e > s && ((c = text.charCodeAt(e - 1)) <= 32 || c === 34 || c === 39)) e--;
  if (s >= e) return NaN;
  const s0 = s;
  let neg = false;
  c = text.charCodeAt(s);
  if (c === 45) {
    neg = true;
    s++;
  } else if (c === 43) s++;
  let mant = 0;
  let digits = 0;
  let scale = 0;
  while (s < e && isDigit((c = text.charCodeAt(s)))) {
    mant = mant * 10 + (c - 48);
    digits++;
    s++;
  }
  if (s < e && (c === 46 || (comma && c === 44))) {
    s++;
    while (s < e && isDigit((c = text.charCodeAt(s)))) {
      mant = mant * 10 + (c - 48);
      digits++;
      scale++;
      s++;
    }
  }
  if (digits === 0) return NaN;
  if (s < e) {
    if (c === 101 || c === 69) {
      const v = Number(text.substring(s0, e).replace(',', '.'));
      return Number.isFinite(v) ? v : NaN;
    }
    return NaN;
  }
  if (digits > 15 || scale > 22) {
    const v = Number(text.substring(s0, e).replace(',', '.'));
    return Number.isFinite(v) ? v : NaN;
  }
  const v = scale === 0 ? mant : mant / 10 ** scale;
  return neg ? -v : v;
}

function validYmd(y: number, m: number, d: number): boolean {
  return y >= 1 && y <= 9999 && m >= 1 && m <= 12 && d >= 1 && d <= 31;
}

/** Parses a date starting at s (no leading space). Returns unix seconds of 00:00 UTC; sets P.pos after the date. */
function parseDateAt(text: string, s: number, e: number): number {
  let i = s;
  let c = 0;
  let a = 0;
  let la = 0;
  while (i < e && isDigit((c = text.charCodeAt(i)))) {
    a = a * 10 + (c - 48);
    la++;
    i++;
  }
  if (la === 0) return NaN;
  const sep = i < e ? text.charCodeAt(i) : 0;
  const isSep = sep === 45 || sep === 46 || sep === 47;
  if (!isSep) {
    if (la !== 8) return NaN;
    P.pos = i;
    const y = Math.floor(a / 10000);
    const m = Math.floor(a / 100) % 100;
    const d = a % 100;
    return validYmd(y, m, d) ? daysFromCivil(y, m, d) * 86400 : NaN;
  }
  i++;
  let b = 0;
  let lb = 0;
  while (i < e && isDigit((c = text.charCodeAt(i)))) {
    b = b * 10 + (c - 48);
    lb++;
    i++;
  }
  if (lb === 0 || i >= e || text.charCodeAt(i) !== sep) return NaN;
  i++;
  let d3 = 0;
  let lc = 0;
  while (i < e && isDigit((c = text.charCodeAt(i)))) {
    d3 = d3 * 10 + (c - 48);
    lc++;
    i++;
  }
  if (lc === 0) return NaN;
  P.pos = i;
  let y: number;
  let m: number;
  let d: number;
  if (la === 4) {
    y = a;
    m = b;
    d = d3;
  } else if (lc === 4) {
    y = d3;
    if (sep === 47 && P.mdy) {
      m = a;
      d = b;
    } else {
      d = a;
      m = b;
      if (m > 12 && sep === 47 && d <= 12) {
        P.conflict = true;
        return NaN;
      }
    }
  } else return NaN;
  if (!validYmd(y, m, d)) return NaN;
  return daysFromCivil(y, m, d) * 86400;
}

/** Parses a time of day at s: HH:MM[:SS[.fff]] | HHMMSS | HHMM, plus optional zone (Z, GMT+0100, +02:00). Sets P.pos, P.off. */
function parseTodAt(text: string, s: number, e: number): number {
  let i = s;
  let c = 0;
  let a = 0;
  let la = 0;
  while (i < e && isDigit((c = text.charCodeAt(i)))) {
    a = a * 10 + (c - 48);
    la++;
    i++;
  }
  if (la === 0) return NaN;
  let h: number;
  let m = 0;
  let sec = 0;
  if (i < e && text.charCodeAt(i) === 58) {
    if (la > 2) return NaN;
    h = a;
    i++;
    let lm = 0;
    while (i < e && isDigit((c = text.charCodeAt(i)))) {
      m = m * 10 + (c - 48);
      lm++;
      i++;
    }
    if (lm === 0) return NaN;
    if (i < e && text.charCodeAt(i) === 58) {
      i++;
      let ls = 0;
      while (i < e && isDigit((c = text.charCodeAt(i)))) {
        sec = sec * 10 + (c - 48);
        ls++;
        i++;
      }
      if (ls === 0) return NaN;
      if (i < e && ((c = text.charCodeAt(i)) === 46 || c === 44)) {
        i++;
        let f = 0;
        let sc = 1;
        while (i < e && isDigit((c = text.charCodeAt(i)))) {
          if (sc < 1e9) {
            f = f * 10 + (c - 48);
            sc *= 10;
          }
          i++;
        }
        sec += f / sc;
      }
    }
  } else if (la === 6) {
    h = Math.floor(a / 10000);
    m = Math.floor(a / 100) % 100;
    sec = a % 100;
  } else if (la === 4) {
    h = Math.floor(a / 100);
    m = a % 100;
  } else return NaN;
  if (h > 23 || m > 59 || sec >= 61) return NaN;
  // optional zone
  P.off = 0;
  let j = i;
  while (j < e && text.charCodeAt(j) === 32) j++;
  if (j < e) {
    c = text.charCodeAt(j);
    if (c === 90 || c === 122) {
      j++;
    } else {
      if ((c === 71 || c === 85) && j + 2 < e) {
        const w = text.substr(j, 3);
        if (w === 'GMT' || w === 'UTC') {
          j += 3;
          c = j < e ? text.charCodeAt(j) : 0;
        }
      }
      if (c === 43 || c === 45) {
        let k = j + 1;
        let hh = 0;
        let lh = 0;
        while (k < e && lh < 2 && isDigit((c2 = text.charCodeAt(k)))) {
          hh = hh * 10 + (c2 - 48);
          lh++;
          k++;
        }
        if (lh > 0) {
          if (k < e && text.charCodeAt(k) === 58) k++;
          let mm = 0;
          let lm2 = 0;
          while (k < e && lm2 < 2 && isDigit((c2 = text.charCodeAt(k)))) {
            mm = mm * 10 + (c2 - 48);
            lm2++;
            k++;
          }
          P.off = (c === 45 ? -1 : 1) * (hh * 3600 + mm * 60);
          j = k;
        }
      }
    }
    i = j;
  }
  P.pos = i;
  return h * 3600 + m * 60 + sec;
}
let c2 = 0;

/** Combined date+time, ISO, or unix timestamp. Returns unix seconds (UTC) or NaN. */
function parseCombined(text: string, s: number, e: number): number {
  let c = 0;
  while (s < e && ((c = text.charCodeAt(s)) <= 32 || c === 34 || c === 39)) s++;
  while (e > s && ((c = text.charCodeAt(e - 1)) <= 32 || c === 34 || c === 39)) e--;
  if (s >= e) return NaN;
  // unix: integer part >= 9 digits, optional fraction
  let i = s;
  while (i < e && isDigit(text.charCodeAt(i))) i++;
  const intLen = i - s;
  if (intLen >= 9 && (i === e || text.charCodeAt(i) === 46)) {
    const v = parseNum(text, s, e, false);
    if (Number.isNaN(v)) return NaN;
    return v >= 1e11 ? v / 1000 : v;
  }
  const date = parseDateAt(text, s, e);
  if (Number.isNaN(date)) return NaN;
  i = P.pos;
  P.off = 0;
  if (i >= e) return date;
  c = text.charCodeAt(i);
  if (c !== 32 && c !== 84 && c !== 116) return NaN;
  i++;
  while (i < e && text.charCodeAt(i) === 32) i++;
  const tod = parseTodAt(text, i, e);
  if (Number.isNaN(tod)) return NaN;
  return date + tod - P.off;
}

function parseDateOnly(text: string, s: number, e: number): number {
  let c = 0;
  while (s < e && ((c = text.charCodeAt(s)) <= 32 || c === 34 || c === 39)) s++;
  while (e > s && ((c = text.charCodeAt(e - 1)) <= 32 || c === 34 || c === 39)) e--;
  if (s >= e) return NaN;
  const d = parseDateAt(text, s, e);
  if (Number.isNaN(d)) return NaN;
  // tolerate a trailing time (e.g. a "date" column that also has 00:00)
  return d;
}

function parseTimeOnly(text: string, s: number, e: number): number {
  let c = 0;
  while (s < e && ((c = text.charCodeAt(s)) <= 32 || c === 34 || c === 39)) s++;
  while (e > s && ((c = text.charCodeAt(e - 1)) <= 32 || c === 34 || c === 39)) e--;
  if (s >= e) return NaN;
  P.off = 0;
  return parseTodAt(text, s, e);
}

// ---------------------------------------------------------------------------
// Structure detection
// ---------------------------------------------------------------------------

const DELIMS = ['\t', ';', ','] as const;

function countChar(line: string, ch: string): number {
  const code = ch.charCodeAt(0);
  let n = 0;
  for (let i = 0; i < line.length; i++) if (line.charCodeAt(i) === code) n++;
  return n;
}

function detectDelimiter(lines: string[]): string {
  let best = ',';
  let bestScore = -1;
  for (const d of DELIMS) {
    const counts = new Map<number, number>();
    for (const l of lines) {
      const n = countChar(l, d);
      if (n > 0) counts.set(n, (counts.get(n) ?? 0) + 1);
    }
    let score = 0;
    for (const v of counts.values()) if (v > score) score = v;
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

function stripField(f: string): string {
  let s = 0;
  let e = f.length;
  while (s < e && (f.charCodeAt(s) <= 32 || f.charCodeAt(s) === 34 || f.charCodeAt(s) === 39)) s++;
  while (e > s && (f.charCodeAt(e - 1) <= 32 || f.charCodeAt(e - 1) === 34 || f.charCodeAt(e - 1) === 39)) e--;
  return f.slice(s, e);
}

function normHeader(f: string): string {
  return f.toLowerCase().replace(/[<>\s"']/g, '');
}

const COMBINED_NAMES = new Set(['datetime', 'timestamp', 'date_time', 'time_stamp', 'opentime', 'open_time', 'gmttime', 'localtime']);
const VOL_PRIORITY: Record<string, number> = { tickvol: 0, tick_volume: 0, tickvolume: 0, vol: 1, volume: 2, real_volume: 3, realvolume: 3, v: 4 };

type TimeKind = 'sep' | 'combined';
interface Cols {
  kind: TimeKind;
  dateCol: number;
  timeCol: number; // for 'combined': the combined column (stored in timeCol)
  o: number;
  h: number;
  l: number;
  c: number;
  vols: number[];
}

function isTimeLikeField(f: string, nfields: number): boolean {
  if (f.indexOf(':') >= 0) return !Number.isNaN(parseTimeOnly(f, 0, f.length));
  if (f.length === 6 && /^\d{6}$/.test(f)) return !Number.isNaN(parseTimeOnly(f, 0, 6));
  if (f.length === 4 && nfields >= 7 && /^\d{4}$/.test(f)) return !Number.isNaN(parseTimeOnly(f, 0, 4));
  return false;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

class Col {
  a: Float64Array;
  constructor(cap: number) {
    this.a = new Float64Array(cap);
  }
  grow(cap: number): void {
    const b = new Float64Array(cap);
    b.set(this.a);
    this.a = b;
  }
}

interface PassResult {
  n: number;
  time: Float64Array;
  open: Float64Array;
  high: Float64Array;
  low: Float64Array;
  close: Float64Array;
  vols: Float64Array[];
  volAny: boolean[];
  skipped: number;
  unix: boolean;
}

/** "NQ 12-26" -> "NQ"; null if there is no letter. */
export function symbolRoot(raw: string): string | null {
  const tok = raw.trim().replace(/^["']|["']$/g, '').trim().split(/\s+/)[0] ?? '';
  const root = tok.replace(/[^A-Za-z0-9._\-!/]/g, '').toUpperCase();
  return /[A-Z]/.test(root) ? root : null;
}

/** Root symbol from the last non-empty line's symbol column. */
function lastSymbol(text: string, delim: string, col: number): string | null {
  let end = text.length;
  while (end > 0) {
    const start = text.lastIndexOf('\n', end - 1) + 1;
    const line = text.slice(start, end).replace(/\r$/, '');
    if (line.trim().length > 0) {
      const f = line.split(delim);
      return col < f.length ? symbolRoot(f[col]) : null;
    }
    end = start - 1;
  }
  return null;
}

export function parseCsv(text: string, path: string): ParsedCsv {
  const t0 = performance.now();
  const len = text.length;
  const startPos = len > 0 && text.charCodeAt(0) === 0xfeff ? 1 : 0;

  // collect the first non-blank lines
  const firstLines: string[] = [];
  const firstLineEnds: number[] = [];
  let pos = startPos;
  let totalLen = 0;
  while (pos < len && firstLines.length < 12) {
    let end = text.indexOf('\n', pos);
    if (end < 0) end = len;
    let le = end;
    if (le > pos && text.charCodeAt(le - 1) === 13) le--;
    const line = text.slice(pos, le);
    if (line.trim().length > 0) {
      firstLines.push(line);
      firstLineEnds.push(end + 1);
      totalLen += line.length + 1;
    }
    pos = end + 1;
  }
  if (firstLines.length === 0) throw new Error('File is empty');

  const delim = detectDelimiter(firstLines);
  const comma = delim === ';'; // decimal comma only possible when ',' is not the delimiter
  const fields0 = firstLines[0].split(delim).map(stripField);
  const header = fields0.some((f) => {
    if (f.length === 0) return false;
    const c = f.charCodeAt(0);
    return !(isDigit(c) || c === 43 || c === 45 || c === 46);
  });

  let cols: Cols;
  let format: string;
  let dataStart = startPos;
  const hasAngle = header && firstLines[0].indexOf('<') >= 0;

  let symCol = -1;
  if (header) {
    const names = fields0.map(normHeader);
    symCol = names.findIndex((nm) => nm === 'contract' || nm === 'symbol' || nm === 'ticker' || nm === 'instrument');
    let dateCol = -1;
    let timeCol = -1;
    let combCol = -1;
    let o = -1;
    let h = -1;
    let l = -1;
    let c = -1;
    const vols: { col: number; pri: number }[] = [];
    names.forEach((nm, i) => {
      if (nm === 'date' || nm === 'day') dateCol = dateCol < 0 ? i : dateCol;
      else if (nm === 'time') timeCol = timeCol < 0 ? i : timeCol;
      else if (COMBINED_NAMES.has(nm)) combCol = combCol < 0 ? i : combCol;
      else if (nm === 'open' || nm === 'o') o = o < 0 ? i : o;
      else if (nm === 'high' || nm === 'h') h = h < 0 ? i : h;
      else if (nm === 'low' || nm === 'l') l = l < 0 ? i : l;
      else if (nm === 'close' || nm === 'c' || nm === 'last' || nm === 'price') c = c < 0 ? i : c;
      else if (nm in VOL_PRIORITY) vols.push({ col: i, pri: VOL_PRIORITY[nm] });
    });
    if (c < 0) throw new Error('Could not find a close/price column in the header');
    if (o < 0) o = c;
    if (h < 0) h = c;
    if (l < 0) l = c;
    vols.sort((x, y) => x.pri - y.pri || x.col - y.col);
    let kind: TimeKind;
    let tcol: number;
    if (combCol >= 0) {
      kind = 'combined';
      tcol = combCol;
    } else if (dateCol >= 0 && timeCol >= 0) {
      kind = 'sep';
      tcol = timeCol;
    } else if (dateCol >= 0) {
      kind = 'combined';
      tcol = dateCol;
    } else if (timeCol >= 0) {
      kind = 'combined';
      tcol = timeCol;
    } else throw new Error('Could not find a date/time column in the header');
    cols = { kind, dateCol, timeCol: tcol, o, h, l, c, vols: vols.slice(0, 4).map((v) => v.col) };
    format = hasAngle ? 'mt5' : 'header';
    dataStart = firstLineEnds[0];
  } else {
    const f = fields0;
    const nf = f.length;
    const d0 = parseDateOnly(f[0], 0, f[0].length);
    const d0end = P.pos;
    const d0IsDate = !Number.isNaN(d0) && d0end === f[0].length;
    if (d0IsDate && nf >= 6 && f[1] !== undefined && isTimeLikeField(f[1], nf)) {
      cols = { kind: 'sep', dateCol: 0, timeCol: 1, o: 2, h: 3, l: 4, c: 5, vols: nf > 6 ? [6] : [] };
      format = 'mt4';
    } else {
      const comb = parseCombined(f[0], 0, f[0].length);
      if (Number.isNaN(comb)) throw new Error('Could not parse the date/time of the first row');
      if (nf < 5 && nf !== 2) throw new Error('Expected at least datetime,open,high,low,close');
      cols = { kind: 'combined', dateCol: -1, timeCol: 0, o: 1, h: 2, l: 3, c: 4, vols: nf > 5 ? [5] : [] };
      if (nf < 5) {
        cols.o = cols.h = cols.l = cols.c = 1; // time,price
      }
      format = 'noheader';
    }
    dataStart = startPos;
  }

  const maxNeeded = Math.max(cols.dateCol, cols.timeCol, cols.o, cols.h, cols.l, cols.c);
  const maxCol = Math.max(maxNeeded, ...cols.vols);
  const avgLine = Math.max(8, totalLen / firstLines.length);
  const estRows = Math.ceil((len - dataStart) / avgLine * 1.03) + 16;

  const pass = (mdy: boolean): PassResult => {
    P.mdy = mdy;
    P.conflict = false;
    let cap = Math.max(64, estRows);
    const time = new Col(cap);
    const open = new Col(cap);
    const high = new Col(cap);
    const low = new Col(cap);
    const close = new Col(cap);
    const vcols = cols.vols.map(() => new Col(cap));
    const volAny = cols.vols.map(() => false);
    const starts = new Int32Array(maxCol + 1);
    const ends = new Int32Array(maxCol + 1);
    const sep = cols.kind === 'sep';
    const delimCode = delim.charCodeAt(0);
    let n = 0;
    let skipped = 0;
    let unix = false;
    let p = dataStart;
    while (p < len) {
      let lineEnd = text.indexOf('\n', p);
      if (lineEnd < 0) lineEnd = len;
      const next = lineEnd + 1;
      if (lineEnd > p && text.charCodeAt(lineEnd - 1) === 13) lineEnd--;
      let q = p;
      while (q < lineEnd && text.charCodeAt(q) <= 32 && text.charCodeAt(q) !== delimCode) q++;
      if (q >= lineEnd) {
        p = next;
        continue;
      }
      // split fields
      let nf = 0;
      let fs = p;
      for (;;) {
        let fe = text.indexOf(delim, fs);
        if (fe < 0 || fe > lineEnd) fe = lineEnd;
        starts[nf] = fs;
        ends[nf] = fe;
        nf++;
        if (fe >= lineEnd || nf > maxCol) break;
        fs = fe + 1;
      }
      p = next;
      if (nf <= maxNeeded) {
        skipped++;
        continue;
      }
      let ts: number;
      if (sep) {
        const d = parseDateOnly(text, starts[cols.dateCol], ends[cols.dateCol]);
        const tod = Number.isNaN(d) ? NaN : parseTimeOnly(text, starts[cols.timeCol], ends[cols.timeCol]);
        ts = d + tod - P.off;
      } else {
        ts = parseCombined(text, starts[cols.timeCol], ends[cols.timeCol]);
      }
      const o = parseNum(text, starts[cols.o], ends[cols.o], comma);
      const h = parseNum(text, starts[cols.h], ends[cols.h], comma);
      const l = parseNum(text, starts[cols.l], ends[cols.l], comma);
      const c = parseNum(text, starts[cols.c], ends[cols.c], comma);
      if (ts !== ts || o !== o || h !== h || l !== l || c !== c) {
        skipped++;
        continue;
      }
      if (n >= cap) {
        cap = cap * 2;
        time.grow(cap);
        open.grow(cap);
        high.grow(cap);
        low.grow(cap);
        close.grow(cap);
        for (const vc of vcols) vc.grow(cap);
      }
      if (!unix && cols.kind === 'combined' && n === 0) {
        // remember whether the time column is a unix timestamp (for the format label)
        let i = starts[cols.timeCol];
        const e = ends[cols.timeCol];
        while (i < e && text.charCodeAt(i) <= 34) i++;
        let k = i;
        while (k < e && isDigit(text.charCodeAt(k))) k++;
        unix = k - i >= 9 && (k >= e || text.charCodeAt(k) === 46);
      }
      time.a[n] = ts;
      open.a[n] = o;
      high.a[n] = h;
      low.a[n] = l;
      close.a[n] = c;
      for (let v = 0; v < vcols.length; v++) {
        const col = cols.vols[v];
        let x = col < nf ? parseNum(text, starts[col], ends[col], comma) : 0;
        if (x !== x) x = 0;
        if (x > 0) volAny[v] = true;
        vcols[v].a[n] = x;
      }
      n++;
    }
    return {
      n,
      time: time.a,
      open: open.a,
      high: high.a,
      low: low.a,
      close: close.a,
      vols: vcols.map((v) => v.a),
      volAny,
      skipped,
      unix,
    };
  };

  let r = pass(false);
  if (P.conflict) r = pass(true);
  if (r.n === 0) throw new Error('No valid rows found (check the file format)');
  if (r.unix && !hasAngle && format !== 'mt4') format = 'unix';

  // choose the volume column: first non-all-zero in priority order
  let volArr: Float64Array | null = null;
  let hasVolume = false;
  for (let v = 0; v < r.vols.length; v++) {
    if (r.volAny[v]) {
      volArr = r.vols[v];
      hasVolume = true;
      break;
    }
  }
  if (!volArr) volArr = r.vols.length > 0 ? r.vols[0] : new Float64Array(r.n);

  let { time, open, high, low, close } = r;
  let volume: Float64Array = volArr;
  const n = r.n;

  // sort if needed (stable)
  let sorted = true;
  for (let i = 1; i < n; i++) {
    if (time[i] < time[i - 1]) {
      sorted = false;
      break;
    }
  }
  if (!sorted) {
    const idx = new Uint32Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    const tt = time;
    idx.sort((a, b) => tt[a] - tt[b] || a - b);
    const gather = (src: Float64Array): Float64Array => {
      const out = new Float64Array(n);
      for (let i = 0; i < n; i++) out[i] = src[idx[i]];
      return out;
    };
    time = gather(time);
    open = gather(open);
    high = gather(high);
    low = gather(low);
    close = gather(close);
    volume = gather(volume);
  }

  // drop duplicate timestamps (keep last) + widen high/low
  let w = -1;
  for (let i = 0; i < n; i++) {
    if (w >= 0 && time[w] === time[i]) {
      // overwrite previous with the later row
    } else w++;
    const o = open[i];
    const c = close[i];
    let hh = high[i];
    let ll = low[i];
    const mx = o > c ? o : c;
    const mn = o < c ? o : c;
    if (hh < mx) hh = mx;
    if (ll > mn) ll = mn;
    time[w] = time[i];
    open[w] = o;
    high[w] = hh;
    low[w] = ll;
    close[w] = c;
    volume[w] = volume[i];
  }
  const count = w + 1;
  const bars: Bars = {
    count,
    time: time.subarray(0, count),
    open: open.subarray(0, count),
    high: high.subarray(0, count),
    low: low.subarray(0, count),
    close: close.subarray(0, count),
    volume: volume.subarray(0, count),
  };
  const base = detectBase(bars.time, count);
  return {
    bars,
    info: {
      symbol: (symCol >= 0 ? lastSymbol(text, delim, symCol) : null) ?? deriveSymbol(path),
      path,
      rows: count,
      firstTime: bars.time[0],
      lastTime: bars.time[count - 1],
      ...base,
      format,
      hasVolume,
      skippedRows: r.skipped,
      parseMs: performance.now() - t0,
    },
  };
}
