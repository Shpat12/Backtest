//! CSV format detection and parsing into columnar bars. Works directly on bytes.

use crate::timeframe::{days_from_civil, days_in_month};
use crate::Bars;

const MAXF: usize = 48;
type Fields = [(usize, usize); MAXF];

pub struct ParsedCsv {
    pub bars: Bars,
    /// "mt5" | "mt4" | "unix" | "header" | "noheader"
    pub format: &'static str,
    pub has_volume: bool,
    pub skipped_rows: u64,
    /// Root symbol from a `contract` / `symbol` / `ticker` column (last row), e.g. "NQ 12-26" -> "NQ".
    pub symbol: Option<String>,
}

// ---------------------------------------------------------------------------
// Low-level scanning
// ---------------------------------------------------------------------------

struct Lines<'a> {
    data: &'a [u8],
    pos: usize,
    line_start: usize,
}

impl<'a> Lines<'a> {
    fn new(data: &'a [u8], pos: usize) -> Self {
        Lines {
            data,
            pos,
            line_start: pos,
        }
    }
}

impl<'a> Iterator for Lines<'a> {
    type Item = &'a [u8];
    #[inline]
    fn next(&mut self) -> Option<&'a [u8]> {
        while self.pos < self.data.len() {
            let start = self.pos;
            let end = match memchr::memchr(b'\n', &self.data[start..]) {
                Some(i) => start + i,
                None => self.data.len(),
            };
            self.pos = end + 1;
            let mut line = &self.data[start..end];
            if let Some(&b'\r') = line.last() {
                line = &line[..line.len() - 1];
            }
            if line.iter().all(|b| b.is_ascii_whitespace()) {
                continue;
            }
            self.line_start = start;
            return Some(line);
        }
        None
    }
}

#[inline]
fn trim_field(mut f: &[u8]) -> &[u8] {
    while let Some(&b) = f.first() {
        if b == b' ' || b == b'"' || b == b'\t' || b == b'\r' {
            f = &f[1..];
        } else {
            break;
        }
    }
    while let Some(&b) = f.last() {
        if b == b' ' || b == b'"' || b == b'\t' || b == b'\r' {
            f = &f[..f.len() - 1];
        } else {
            break;
        }
    }
    f
}

/// Splits `line` into trimmed field ranges. Returns the number of fields (capped at MAXF).
#[inline]
fn split_fields(line: &[u8], delim: u8, out: &mut Fields) -> usize {
    let mut n = 0;
    let mut start = 0;
    let quoted = memchr::memchr(b'"', line).is_some();
    let mut in_q = false;
    for (i, &b) in line.iter().enumerate() {
        if quoted && b == b'"' {
            in_q = !in_q;
            continue;
        }
        if b == delim && !in_q {
            if n < MAXF {
                out[n] = trim_range(line, start, i);
                n += 1;
            }
            start = i + 1;
        }
    }
    if n < MAXF {
        out[n] = trim_range(line, start, line.len());
        n += 1;
    }
    n
}

#[inline]
fn trim_range(line: &[u8], s: usize, e: usize) -> (usize, usize) {
    let t = trim_field(&line[s..e]);
    if t.is_empty() {
        return (s, s);
    }
    let off = t.as_ptr() as usize - line.as_ptr() as usize;
    (off, off + t.len())
}

fn detect_delimiter(data: &[u8]) -> Option<u8> {
    let mut rows: Vec<[usize; 3]> = Vec::new();
    for line in Lines::new(data, 0).take(20) {
        let mut c = [0usize; 3];
        for &b in line {
            match b {
                b'\t' => c[0] += 1,
                b';' => c[1] += 1,
                b',' => c[2] += 1,
                _ => {}
            }
        }
        rows.push(c);
    }
    let delims = *b"\t;,";
    let mut best: Option<(usize, u8)> = None;
    for (k, &d) in delims.iter().enumerate() {
        let mut freq: Vec<(usize, usize)> = Vec::new();
        for r in &rows {
            let c = r[k];
            if c == 0 {
                continue;
            }
            match freq.iter_mut().find(|e| e.0 == c) {
                Some(e) => e.1 += 1,
                None => freq.push((c, 1)),
            }
        }
        if let Some(&(_, score)) = freq.iter().max_by_key(|e| e.1) {
            if best.is_none_or(|b| score > b.0) {
                best = Some((score, d));
            }
        }
    }
    best.map(|b| b.1)
}

// ---------------------------------------------------------------------------
// Number / date / time parsing
// ---------------------------------------------------------------------------

const POW10: [f64; 23] = [
    1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16,
    1e17, 1e18, 1e19, 1e20, 1e21, 1e22,
];

#[inline]
fn parse_num(f: &[u8], dc: bool) -> Option<f64> {
    let n = f.len();
    if n == 0 {
        return None;
    }
    let mut i = 0;
    let mut neg = false;
    if f[0] == b'-' {
        neg = true;
        i = 1;
    } else if f[0] == b'+' {
        i = 1;
    }
    let mut mant: u64 = 0;
    let mut nd = 0u32;
    let mut frac = 0usize;
    let mut seen_dot = false;
    let mut any = false;
    let mut fast = true;
    while i < n {
        let b = f[i];
        if b.is_ascii_digit() {
            any = true;
            nd += 1;
            if nd > 18 {
                fast = false;
                break;
            }
            mant = mant * 10 + (b - b'0') as u64;
            if seen_dot {
                frac += 1;
            }
        } else if (b == b'.' || (dc && b == b',')) && !seen_dot {
            seen_dot = true;
        } else {
            fast = false;
            break;
        }
        i += 1;
    }
    if fast && any && frac <= 22 && mant < (1u64 << 53) {
        let v = mant as f64 / POW10[frac];
        return Some(if neg { -v } else { v });
    }
    // slow path: exponents, very long mantissas
    let s = std::str::from_utf8(f).ok()?;
    let first = f[0];
    if !(first.is_ascii_digit()
        || first == b'-'
        || first == b'+'
        || first == b'.'
        || (dc && first == b','))
    {
        return None;
    }
    let v: f64 = if dc && s.contains(',') {
        s.replace(',', ".").parse().ok()?
    } else {
        s.parse().ok()?
    };
    if v.is_finite() {
        Some(v)
    } else {
        None
    }
}

#[inline]
fn digits2(f: &[u8], i: usize) -> Option<u32> {
    let a = *f.get(i)?;
    let b = *f.get(i + 1)?;
    if a.is_ascii_digit() && b.is_ascii_digit() {
        Some((a - b'0') as u32 * 10 + (b - b'0') as u32)
    } else {
        None
    }
}

fn valid_ymd(y: i64, m: i64, d: i64) -> Option<i64> {
    if !(1..=12).contains(&m) || d < 1 || y < 1 || d > days_in_month(y, m) {
        return None;
    }
    Some(days_from_civil(y, m, d))
}

/// Date only -> days since epoch. `mdy` applies to `a/b/YYYY` only.
fn parse_date(f: &[u8], mdy: bool) -> Option<i64> {
    if f.len() == 8 && f.iter().all(|b| b.is_ascii_digit()) {
        let y = (digits2(f, 0)? * 100 + digits2(f, 2)?) as i64;
        return valid_ymd(y, digits2(f, 4)? as i64, digits2(f, 6)? as i64);
    }
    let mut nums = [0i64; 3];
    let mut lens = [0usize; 3];
    let mut idx = 0;
    let mut sep = 0u8;
    let mut cur = 0i64;
    let mut len = 0usize;
    for &b in f {
        match b {
            b'0'..=b'9' => {
                if len >= 4 {
                    return None;
                }
                cur = cur * 10 + (b - b'0') as i64;
                len += 1;
            }
            b'-' | b'.' | b'/' => {
                if len == 0 || idx >= 2 {
                    return None;
                }
                if sep == 0 {
                    sep = b;
                } else if sep != b {
                    return None;
                }
                nums[idx] = cur;
                lens[idx] = len;
                idx += 1;
                cur = 0;
                len = 0;
            }
            _ => return None,
        }
    }
    if idx != 2 || len == 0 {
        return None;
    }
    nums[2] = cur;
    lens[2] = len;
    let (y, m, d) = if lens[0] == 4 {
        (nums[0], nums[1], nums[2])
    } else if lens[2] == 4 {
        if sep == b'/' && mdy {
            (nums[2], nums[0], nums[1])
        } else {
            (nums[2], nums[1], nums[0])
        }
    } else {
        return None;
    };
    valid_ymd(y, m, d)
}

/// Time of day in seconds (fraction allowed).
fn parse_time(f: &[u8]) -> Option<f64> {
    if f.is_empty() {
        return None;
    }
    let (h, m, s): (u32, u32, f64);
    if f.contains(&b':') {
        let mut parts = f.splitn(3, |&b| b == b':');
        let hp = parts.next()?;
        let mp = parts.next()?;
        let sp = parts.next();
        h = small_uint(hp)?;
        m = small_uint(mp)?;
        s = match sp {
            Some(sp) => parse_num(sp, false)?,
            None => 0.0,
        };
    } else if f.iter().all(|b| b.is_ascii_digit()) && (f.len() == 4 || f.len() == 6) {
        h = digits2(f, 0)?;
        m = digits2(f, 2)?;
        s = if f.len() == 6 {
            digits2(f, 4)? as f64
        } else {
            0.0
        };
    } else {
        return None;
    }
    if h > 23 || m > 59 || !(0.0..61.0).contains(&s) {
        return None;
    }
    Some(h as f64 * 3600.0 + m as f64 * 60.0 + s)
}

fn small_uint(f: &[u8]) -> Option<u32> {
    if f.is_empty() || f.len() > 2 || !f.iter().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(f.iter().fold(0u32, |a, &b| a * 10 + (b - b'0') as u32))
}

/// Parses `+HH:MM`, `-HHMM`, `+HH` (sign included). Returns seconds east of UTC.
fn parse_offset(f: &[u8]) -> Option<f64> {
    let sign = match f.first()? {
        b'+' => 1.0,
        b'-' => -1.0,
        _ => return None,
    };
    let rest = &f[1..];
    let (h, m) = if rest.contains(&b':') {
        let mut p = rest.splitn(2, |&b| b == b':');
        (small_uint(p.next()?)?, small_uint(p.next()?)?)
    } else if rest.len() == 2 {
        (digits2(rest, 0)?, 0)
    } else if rest.len() == 4 {
        (digits2(rest, 0)?, digits2(rest, 2)?)
    } else {
        return None;
    };
    Some(sign * (h as f64 * 3600.0 + m as f64 * 60.0))
}

/// Full timestamp -> unix seconds UTC.
fn parse_datetime(f: &[u8], mdy: bool) -> Option<f64> {
    if f.is_empty() {
        return None;
    }
    if f[0].is_ascii_digit() {
        let mut dots = 0;
        let mut all = true;
        let mut int_len = 0;
        for &b in f {
            if b.is_ascii_digit() {
                if dots == 0 {
                    int_len += 1;
                }
            } else if b == b'.' {
                dots += 1;
            } else {
                all = false;
                break;
            }
        }
        if all && dots <= 1 && int_len >= 9 {
            let v = parse_num(f, false)?;
            return Some(if v >= 1e11 { v / 1000.0 } else { v });
        }
    }
    let sep = f.iter().position(|&b| b == b' ' || b == b'T' || b == b't');
    match sep {
        None => parse_date(f, mdy).map(|d| d as f64 * 86400.0),
        Some(i) => {
            let days = parse_date(&f[..i], mdy)?;
            let mut rest = trim_field(&f[i + 1..]);
            let mut offset = 0.0;
            if let Some(&last) = rest.last() {
                if last == b'Z' || last == b'z' {
                    rest = &rest[..rest.len() - 1];
                } else if let Some(p) = rest.iter().rposition(|&b| b == b'+' || b == b'-') {
                    if p > 0 {
                        offset = parse_offset(&rest[p..])?;
                        rest = &rest[..p];
                    }
                }
            }
            let secs = if rest.is_empty() {
                0.0
            } else {
                parse_time(trim_field(rest))?
            };
            Some(days as f64 * 86400.0 + secs - offset)
        }
    }
}

/// For `a/b/YYYY`: returns (a, b).
fn slash_ambiguous(f: &[u8]) -> Option<(u32, u32)> {
    let end = f
        .iter()
        .position(|&b| b == b' ' || b == b'T')
        .unwrap_or(f.len());
    let f = &f[..end];
    let mut p = f.split(|&b| b == b'/');
    let a = small_uint(p.next()?)?;
    let b = small_uint(p.next()?)?;
    let y = p.next()?;
    if p.next().is_some() || y.len() != 4 {
        return None;
    }
    Some((a, b))
}

// ---------------------------------------------------------------------------
// Layout detection
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
enum TimeSpec {
    Combined(usize),
    Split { date: usize, time: usize },
}

struct Layout {
    time: TimeSpec,
    o: usize,
    h: usize,
    l: usize,
    c: usize,
    vols: Vec<usize>,
    max_col: usize,
}

fn field<'a>(line: &'a [u8], f: &Fields, i: usize) -> &'a [u8] {
    &line[f[i].0..f[i].1]
}

fn is_header(line: &[u8], f: &Fields, nf: usize, dc: bool) -> bool {
    for i in 0..nf {
        let s = field(line, f, i);
        if s.iter().any(|b| b.is_ascii_alphabetic())
            && parse_num(s, dc).is_none()
            && parse_datetime(s, false).is_none()
        {
            return true;
        }
    }
    false
}

fn normalize_name(s: &[u8]) -> String {
    s.iter()
        .filter(|&&b| !matches!(b, b'<' | b'>' | b' ' | b'"' | b'\'' | b'\t'))
        .map(|b| b.to_ascii_lowercase() as char)
        .collect()
}

fn layout_from_header(line: &[u8], f: &Fields, nf: usize) -> Result<Layout, String> {
    let (mut date, mut time, mut dt) = (None, None, None);
    let (mut o, mut h, mut l, mut c) = (None, None, None, None);
    let mut vols: Vec<(u8, usize)> = Vec::new();
    for i in 0..nf {
        let name = normalize_name(field(line, f, i));
        match name.as_str() {
            "date" | "day" => date = date.or(Some(i)),
            "time" => time = time.or(Some(i)),
            "datetime" | "timestamp" | "date_time" | "time_stamp" | "opentime" | "open_time"
            | "gmttime" | "localtime" => dt = dt.or(Some(i)),
            "open" | "o" => o = o.or(Some(i)),
            "high" | "h" => h = h.or(Some(i)),
            "low" | "l" => l = l.or(Some(i)),
            "close" => c = Some(i),
            "c" | "last" | "price" => c = c.or(Some(i)),
            "tickvol" | "tick_volume" | "tickvolume" => vols.push((0, i)),
            "vol" => vols.push((1, i)),
            "volume" => vols.push((2, i)),
            "real_volume" | "realvolume" => vols.push((3, i)),
            "v" => vols.push((4, i)),
            _ => {}
        }
    }
    let time_spec = if let Some(d) = dt {
        TimeSpec::Combined(d)
    } else if let (Some(d), Some(t)) = (date, time) {
        TimeSpec::Split { date: d, time: t }
    } else if let Some(d) = date.or(time) {
        TimeSpec::Combined(d)
    } else {
        return Err("no date/time column found in header".into());
    };
    let need =
        |x: Option<usize>, n: &str| x.ok_or_else(|| format!("missing '{n}' column in header"));
    let (o, h, l, c) = (
        need(o, "open")?,
        need(h, "high")?,
        need(l, "low")?,
        need(c, "close")?,
    );
    vols.sort();
    let vols: Vec<usize> = vols.into_iter().map(|v| v.1).collect();
    Ok(finish_layout(time_spec, o, h, l, c, vols))
}

fn finish_layout(
    time: TimeSpec,
    o: usize,
    h: usize,
    l: usize,
    c: usize,
    vols: Vec<usize>,
) -> Layout {
    let mut max_col = o.max(h).max(l).max(c);
    max_col = max_col.max(match time {
        TimeSpec::Combined(i) => i,
        TimeSpec::Split { date, time } => date.max(time),
    });
    Layout {
        time,
        o,
        h,
        l,
        c,
        vols,
        max_col,
    }
}

/// Returns (layout, format).
fn layout_no_header(line: &[u8], f: &Fields, nf: usize) -> Result<(Layout, &'static str), String> {
    if nf >= 6 {
        let d = field(line, f, 0);
        let t = field(line, f, 1);
        if parse_date(d, false).is_some()
            && parse_time(t).is_some()
            && (t.contains(&b':') || t.len() >= 4)
        {
            let vols = if nf >= 7 { vec![6] } else { vec![] };
            return Ok((
                finish_layout(TimeSpec::Split { date: 0, time: 1 }, 2, 3, 4, 5, vols),
                "mt4",
            ));
        }
    }
    if nf >= 5 {
        let first = field(line, f, 0);
        let pure_num = first.iter().all(|b| b.is_ascii_digit() || *b == b'.') && first.len() >= 9;
        let vols = if nf >= 6 { vec![5] } else { vec![] };
        let fmt = if pure_num { "unix" } else { "noheader" };
        return Ok((finish_layout(TimeSpec::Combined(0), 1, 2, 3, 4, vols), fmt));
    }
    Err(format!("unrecognised CSV layout ({nf} columns, no header)"))
}

// ---------------------------------------------------------------------------
// Row parser
// ---------------------------------------------------------------------------

struct RowParser<'a> {
    layout: &'a Layout,
    delim: u8,
    dc: bool,
    mdy: bool,
    fields: Fields,
    cache_date: &'a [u8],
    cache_days: f64,
}

struct Row {
    t: f64,
    o: f64,
    h: f64,
    l: f64,
    c: f64,
    v: [f64; 5],
}

impl<'a> RowParser<'a> {
    #[inline]
    fn parse(&mut self, line: &'a [u8], row: &mut Row) -> bool {
        let nf = split_fields(line, self.delim, &mut self.fields);
        let lay = self.layout;
        if nf <= lay.max_col {
            return false;
        }
        let t = match lay.time {
            TimeSpec::Combined(i) => match parse_datetime(field(line, &self.fields, i), self.mdy) {
                Some(t) => t,
                None => return false,
            },
            TimeSpec::Split { date, time } => {
                let df = field(line, &self.fields, date);
                let days = if df == self.cache_date {
                    self.cache_days
                } else {
                    match parse_date(df, self.mdy) {
                        Some(d) => {
                            self.cache_date = df;
                            self.cache_days = d as f64;
                            d as f64
                        }
                        None => return false,
                    }
                };
                match parse_time(field(line, &self.fields, time)) {
                    Some(s) => days * 86400.0 + s,
                    None => return false,
                }
            }
        };
        let dc = self.dc;
        let (Some(o), Some(h), Some(l), Some(c)) = (
            parse_num(field(line, &self.fields, lay.o), dc),
            parse_num(field(line, &self.fields, lay.h), dc),
            parse_num(field(line, &self.fields, lay.l), dc),
            parse_num(field(line, &self.fields, lay.c), dc),
        ) else {
            return false;
        };
        row.t = t;
        row.o = o;
        row.h = h;
        row.l = l;
        row.c = c;
        for (k, &vi) in lay.vols.iter().enumerate().take(5) {
            row.v[k] = if vi < nf {
                parse_num(field(line, &self.fields, vi), dc).unwrap_or(0.0)
            } else {
                0.0
            };
        }
        true
    }
}

/// Decide once per file whether `a/b/YYYY` dates are MM/DD (true) or DD/MM (false).
fn detect_mdy(data: &[u8], start: usize, layout: &Layout, delim: u8) -> bool {
    let date_col = match layout.time {
        TimeSpec::Combined(i) => i,
        TimeSpec::Split { date, .. } => date,
    };
    let mut fields: Fields = [(0, 0); MAXF];
    let mut first = true;
    let (mut a_big, mut b_big) = (false, false);
    for line in Lines::new(data, start) {
        let nf = split_fields(line, delim, &mut fields);
        if date_col >= nf {
            continue;
        }
        match slash_ambiguous(field(line, &fields, date_col)) {
            Some((a, b)) => {
                a_big |= a > 12;
                b_big |= b > 12;
                if a_big && b_big {
                    break;
                }
            }
            None => {
                if first {
                    return false;
                }
            }
        }
        first = false;
    }
    b_big && !a_big
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

pub fn parse_csv(data: &[u8]) -> Result<ParsedCsv, String> {
    let data = data.strip_prefix(&[0xEF, 0xBB, 0xBF][..]).unwrap_or(data);
    let delim = detect_delimiter(data).ok_or("could not detect CSV delimiter")?;
    let dc = delim == b';';

    let mut lines = Lines::new(data, 0);
    let first = lines.next().ok_or("empty file")?;
    let first_start = lines.line_start;
    let mut fields: Fields = [(0, 0); MAXF];
    let nf = split_fields(first, delim, &mut fields);

    let header = is_header(first, &fields, nf, dc);
    let sym_col = if header {
        symbol_column(first, &fields, nf)
    } else {
        None
    };
    let (layout, format, body_start) = if header {
        let layout = layout_from_header(first, &fields, nf)?;
        let fmt = if first.contains(&b'<') {
            "mt5"
        } else {
            "header"
        };
        (layout, fmt, lines.pos)
    } else {
        let (layout, fmt) = layout_no_header(first, &fields, nf)?;
        (layout, fmt, first_start)
    };

    let mdy = detect_mdy(data, body_start, &layout, delim);

    let est = data.len() / first.len().max(16) + 16;
    let mut bars = Bars::with_capacity(est);
    let nvol = layout.vols.len().min(5);
    let mut vol_cols: Vec<Vec<f64>> = (0..nvol).map(|_| Vec::with_capacity(est)).collect();
    let mut skipped = 0u64;

    let mut rp = RowParser {
        layout: &layout,
        delim,
        dc,
        mdy,
        fields: [(0, 0); MAXF],
        cache_date: &[],
        cache_days: 0.0,
    };
    let mut row = Row {
        t: 0.0,
        o: 0.0,
        h: 0.0,
        l: 0.0,
        c: 0.0,
        v: [0.0; 5],
    };
    for line in Lines::new(data, body_start) {
        if rp.parse(line, &mut row) {
            bars.time.push(row.t);
            bars.open.push(row.o);
            bars.high.push(row.h);
            bars.low.push(row.l);
            bars.close.push(row.c);
            for (k, col) in vol_cols.iter_mut().enumerate() {
                col.push(row.v[k]);
            }
        } else {
            skipped += 1;
        }
    }
    if bars.is_empty() {
        return Err(format!(
            "no valid rows found ({skipped} rows could not be parsed)"
        ));
    }

    // choose the first volume column that is not all zero
    let mut chosen: Option<Vec<f64>> = None;
    for col in vol_cols.iter() {
        if col.iter().any(|&v| v > 0.0) {
            chosen = Some(col.clone());
            break;
        }
    }
    bars.volume = match chosen {
        Some(c) => c,
        None => vol_cols
            .into_iter()
            .next()
            .unwrap_or_else(|| vec![0.0; bars.time.len()]),
    };

    normalize(&mut bars);
    let has_volume = bars.volume.iter().any(|&v| v > 0.0);
    let symbol = sym_col.and_then(|i| last_symbol(data, body_start, delim, i));
    Ok(ParsedCsv {
        bars,
        format,
        has_volume,
        skipped_rows: skipped,
        symbol,
    })
}

fn symbol_column(line: &[u8], f: &Fields, nf: usize) -> Option<usize> {
    (0..nf).find(|&i| {
        matches!(
            normalize_name(field(line, f, i)).as_str(),
            "contract" | "symbol" | "ticker" | "instrument"
        )
    })
}

/// Root symbol from the last non-empty data line's symbol column.
fn last_symbol(data: &[u8], body_start: usize, delim: u8, col: usize) -> Option<String> {
    let body = &data[body_start.min(data.len())..];
    let line = body
        .split(|&b| b == b'\n')
        .rev()
        .map(|l| l.strip_suffix(b"\r").unwrap_or(l))
        .find(|l| !l.iter().all(|b| b.is_ascii_whitespace()))?;
    let mut fields: Fields = [(0, 0); MAXF];
    let nf = split_fields(line, delim, &mut fields);
    if col >= nf {
        return None;
    }
    symbol_root(field(line, &fields, col))
}

/// "NQ 12-26" -> "NQ", "\"ES\"" -> "ES". None if there is no letter.
pub fn symbol_root(raw: &[u8]) -> Option<String> {
    let s = String::from_utf8_lossy(raw);
    let tok = s
        .trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .split_whitespace()
        .next()?;
    let root: String = tok
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '!' | '/'))
        .collect::<String>()
        .to_ascii_uppercase();
    if root.chars().any(|c| c.is_ascii_alphabetic()) {
        Some(root)
    } else {
        None
    }
}

/// Sort (stable) if needed, drop duplicate timestamps (keep last), repair high/low.
fn normalize(b: &mut Bars) {
    let n = b.len();
    let sorted = b.time.windows(2).all(|w| w[0] <= w[1]);
    if !sorted {
        let mut idx: Vec<u32> = (0..n as u32).collect();
        idx.sort_by(|&x, &y| b.time[x as usize].total_cmp(&b.time[y as usize]));
        let perm = |col: &Vec<f64>| -> Vec<f64> { idx.iter().map(|&i| col[i as usize]).collect() };
        b.time = perm(&b.time);
        b.open = perm(&b.open);
        b.high = perm(&b.high);
        b.low = perm(&b.low);
        b.close = perm(&b.close);
        b.volume = perm(&b.volume);
    }
    // dedupe, keep last
    let mut w = 0usize;
    for r in 0..n {
        if w > 0 && b.time[w - 1] == b.time[r] {
            w -= 1;
        }
        if w != r {
            b.time[w] = b.time[r];
            b.open[w] = b.open[r];
            b.high[w] = b.high[r];
            b.low[w] = b.low[r];
            b.close[w] = b.close[r];
            b.volume[w] = b.volume[r];
        }
        w += 1;
    }
    for col in [
        &mut b.time,
        &mut b.open,
        &mut b.high,
        &mut b.low,
        &mut b.close,
        &mut b.volume,
    ] {
        col.truncate(w);
    }
    for i in 0..w {
        let (o, c) = (b.open[i], b.close[i]);
        if b.high[i] < o.max(c) {
            b.high[i] = o.max(c);
        }
        if b.low[i] > o.min(c) {
            b.low[i] = o.min(c);
        }
    }
}

// ---------------------------------------------------------------------------
// Symbol from file name
// ---------------------------------------------------------------------------

fn is_tf_token(tok: &str) -> bool {
    let t = tok.to_ascii_lowercase();
    if matches!(
        t.as_str(),
        "daily" | "weekly" | "monthly" | "hourly" | "minute" | "tick" | "ticks"
    ) {
        return true;
    }
    let all_digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    for pre in ["mn", "m", "h", "d", "w"] {
        if let Some(rest) = t.strip_prefix(pre) {
            if all_digits(rest) {
                return true;
            }
        }
    }
    // \d+(m|min|h|d|w)
    let digits = t.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digits > 0 {
        let suf = &t[digits..];
        if matches!(suf, "m" | "min" | "h" | "d" | "w") {
            return true;
        }
    }
    false
}

pub fn symbol_from_path(path: &str) -> String {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let stem = match name.rfind('.') {
        Some(i) if i > 0 => &name[..i],
        _ => name,
    };
    let mut s = stem;
    // MT5 export suffix _YYYYMMDDHHMM_YYYYMMDDHHMM
    let b = s.as_bytes();
    if b.len() > 26 {
        let tail = &b[b.len() - 26..];
        let ok = tail[0] == b'_'
            && tail[13] == b'_'
            && tail[1..13].iter().all(|c| c.is_ascii_digit())
            && tail[14..].iter().all(|c| c.is_ascii_digit());
        if ok {
            s = &s[..s.len() - 26];
        }
    }
    if let Some(i) = s.rfind(['_', '-', '.', ' ']) {
        if i > 0 && is_tf_token(&s[i + 1..]) {
            s = &s[..i];
        }
    }
    let sym = s.trim().to_uppercase();
    if sym.is_empty() {
        stem.to_uppercase()
    } else {
        sym
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn p(s: &str) -> ParsedCsv {
        parse_csv(s.as_bytes()).unwrap()
    }

    #[test]
    fn mt4_no_header() {
        let r = p(
            "2024.01.02,00:00,1.1,1.2,1.0,1.15,100\n2024.01.02,00:01,1.15,1.3,1.1,1.2,50\r\n\r\n",
        );
        assert_eq!(r.format, "mt4");
        assert_eq!(r.bars.len(), 2);
        assert_eq!(r.bars.time[0], 1704153600.0);
        assert_eq!(r.bars.time[1], 1704153660.0);
        assert_eq!(r.bars.open[0], 1.1);
        assert_eq!(r.bars.close[1], 1.2);
        assert_eq!(r.bars.volume[0], 100.0);
        assert!(r.has_volume);
        assert_eq!(r.skipped_rows, 0);
    }

    #[test]
    fn mt4_without_volume() {
        let r = p("2024.01.02,00:00,1.1,1.2,1.0,1.15\n2024.01.02,00:01,1.15,1.3,1.1,1.2\n");
        assert_eq!(r.format, "mt4");
        assert!(!r.has_volume);
        assert_eq!(r.bars.volume, vec![0.0, 0.0]);
    }

    #[test]
    fn mt5_tab_with_bom_and_tickvol() {
        let s =
            "\u{feff}<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\t<SPREAD>\n\
                 2024.01.02\t00:00:00\t1.1\t1.2\t1.0\t1.15\t77\t0\t10\n\
                 2024.01.02\t00:05:00\t1.15\t1.3\t1.1\t1.2\t88\t0\t10\n";
        let r = p(s);
        assert_eq!(r.format, "mt5");
        assert_eq!(r.bars.len(), 2);
        assert_eq!(r.bars.volume, vec![77.0, 88.0]);
        assert_eq!(r.bars.time[1] - r.bars.time[0], 300.0);
    }

    #[test]
    fn volume_prefers_first_nonzero() {
        let s = "<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\n\
                 2024.01.02\t00:00:00\t1\t2\t1\t2\t0\t9\n";
        assert_eq!(p(s).bars.volume, vec![9.0]);
    }

    #[test]
    fn header_iso_datetime_with_offset() {
        let s = "timestamp,open,high,low,close,volume\n\
                 2024-01-02T00:00:00Z,1,2,0.5,1.5,10\n\
                 2024-01-02T02:00:00+02:00,1,2,0.5,1.5,10\n\
                 2024-01-02T01:00:00.250-01:00,1,2,0.5,1.5,10\n";
        let r = p(s);
        assert_eq!(r.format, "header");
        // 00:00Z, 00:00Z (dup, keep last), 02:00Z + 0.25
        assert_eq!(r.bars.len(), 2);
        assert_eq!(r.bars.time[0], 1704153600.0);
        assert_eq!(r.bars.time[1], 1704153600.0 + 7200.25);
    }

    #[test]
    fn unix_seconds_and_ms() {
        let r = p("1704153600,1,2,0.5,1.5,10\n1704153660,1,2,0.5,1.5,10\n");
        assert_eq!(r.format, "unix");
        assert_eq!(r.bars.time, vec![1704153600.0, 1704153660.0]);
        let r =
            p("time,open,high,low,close\n1704153600000,1,2,0.5,1.5\n1704153660000,1,2,0.5,1.5\n");
        assert_eq!(r.bars.time, vec![1704153600.0, 1704153660.0]);
    }

    #[test]
    fn semicolon_decimal_comma() {
        let s = "Date;Time;Open;High;Low;Close;Volume\n02.01.2024;10:15;1,10;1,20;1,05;1,15;100\n02.01.2024;10:16;1,15;1,25;1,10;1,20;200\n";
        let r = p(s);
        assert_eq!(r.bars.len(), 2);
        assert_eq!(r.bars.open[0], 1.10);
        assert_eq!(r.bars.high[1], 1.25);
        assert_eq!(r.bars.time[0], 1704153600.0 + 10.25 * 3600.0);
    }

    #[test]
    fn date_formats() {
        let d = |s: &str, mdy| parse_date(s.as_bytes(), mdy).map(|x| x * 86400);
        let want = Some(1704153600);
        assert_eq!(d("2024-01-02", false), want);
        assert_eq!(d("2024.01.02", false), want);
        assert_eq!(d("2024/01/02", false), want);
        assert_eq!(d("20240102", false), want);
        assert_eq!(d("02.01.2024", false), want);
        assert_eq!(d("02/01/2024", false), want);
        assert_eq!(d("01/02/2024", true), want);
        assert_eq!(d("2024-13-02", false), None);
        assert_eq!(d("2024-02-30", false), None);
        assert_eq!(d("abc", false), None);
    }

    #[test]
    fn time_formats() {
        assert_eq!(parse_time(b"10:15"), Some(36900.0));
        assert_eq!(parse_time(b"10:15:30"), Some(36930.0));
        assert_eq!(parse_time(b"10:15:30.5"), Some(36930.5));
        assert_eq!(parse_time(b"101530"), Some(36930.0));
        assert_eq!(parse_time(b"1015"), Some(36900.0));
        assert_eq!(parse_time(b"25:00"), None);
        assert_eq!(parse_time(b"1.15"), None);
    }

    #[test]
    fn mdy_vs_dmy_detection() {
        let mdy = "date,open,high,low,close\n01/02/2024,1,2,1,2\n01/15/2024,1,2,1,2\n";
        let r = p(mdy);
        assert_eq!(r.bars.time[0], 1704153600.0); // Jan 2
        assert_eq!(r.bars.len(), 2);
        let dmy = "date,open,high,low,close\n01/02/2024,1,2,1,2\n15/02/2024,1,2,1,2\n";
        let r = p(dmy);
        assert_eq!(r.bars.time[0], 1704067200.0 + 31.0 * 86400.0); // Feb 1
    }

    #[test]
    fn combined_space_datetime_no_header() {
        let r = p("2024-01-02 10:00:00,1,2,0.5,1.5,10\n2024-01-02 10:05:00,1,2,0.5,1.5,10\n");
        assert_eq!(r.format, "noheader");
        assert_eq!(r.bars.time[0], 1704153600.0 + 36000.0);
    }

    #[test]
    fn yyyymmdd_hhmmss_split() {
        let r = p("20240102,101530,1,2,0.5,1.5,10\n20240102,101630,1,2,0.5,1.5,10\n");
        assert_eq!(r.format, "mt4");
        assert_eq!(r.bars.time[0], 1704153600.0 + 36930.0);
    }

    #[test]
    fn skips_bad_rows_counts_them() {
        let r = p("2024.01.02,00:00,1,2,0.5,1.5,1\nGARBAGE\n2024.01.02,00:02,x,2,0.5,1.5,1\n2024.01.02,00:03,1,2,0.5,1.5,1\n");
        assert_eq!(r.bars.len(), 2);
        assert_eq!(r.skipped_rows, 2);
    }

    #[test]
    fn sorts_dedups_and_fixes_ohlc() {
        let s = "2024.01.02,00:02,1,2,0.5,1.5,1\n\
                 2024.01.02,00:00,1,2,0.5,1.5,1\n\
                 2024.01.02,00:01,1,1.2,1.1,3,1\n\
                 2024.01.02,00:00,9,9,9,9,5\n";
        let r = p(s);
        assert_eq!(r.bars.time, vec![1704153600.0, 1704153660.0, 1704153720.0]);
        assert_eq!(r.bars.open[0], 9.0); // last duplicate wins
        assert_eq!(r.bars.volume[0], 5.0);
        // bar 2: high 1.2 < close 3 -> widened; low 1.1 > open 1 -> widened
        assert_eq!(r.bars.high[1], 3.0);
        assert_eq!(r.bars.low[1], 1.0);
    }

    #[test]
    fn quoted_fields_and_crlf() {
        let r = p("\"Date\",\"Open\",\"High\",\"Low\",\"Close\"\r\n\"2024-01-02\",\"1\",\"2\",\"0.5\",\"1.5\"\r\n");
        assert_eq!(r.bars.len(), 1);
        assert_eq!(r.bars.close[0], 1.5);
    }

    #[test]
    fn header_name_variants() {
        let r = p("Gmt time,Open,High,Low,Close,Volume\n02.01.2024 10:00:00.000,1,2,0.5,1.5,10\n");
        assert_eq!(r.bars.time[0], 1704153600.0 + 36000.0);
        let r =
            p("<DATE>,<TIME>,<OPEN>,<HIGH>,<LOW>,<CLOSE>,<VOL>\n20240102,100000,1,2,0.5,1.5,10\n");
        assert_eq!(r.format, "mt5");
        assert_eq!(r.bars.time[0], 1704153600.0 + 36000.0);
    }

    #[test]
    fn errors() {
        assert!(parse_csv(b"").is_err());
        assert!(parse_csv(b"hello world\n").is_err());
        assert!(parse_csv(b"date,open,high,low,close\nfoo,1,2,3,4\n").is_err());
        assert!(parse_csv(b"date,open,high\n2024-01-01,1,2\n").is_err());
    }

    #[test]
    fn number_parsing() {
        assert_eq!(parse_num(b"1.5", false), Some(1.5));
        assert_eq!(parse_num(b"-0.25", false), Some(-0.25));
        assert_eq!(parse_num(b"1e3", false), Some(1000.0));
        assert_eq!(parse_num(b"1,5", true), Some(1.5));
        assert_eq!(
            parse_num(b"123456789012345678901.5", false),
            Some(123456789012345678901.5)
        );
        assert_eq!(parse_num(b"1.08765", false), Some(1.08765));
        assert_eq!(parse_num(b"nan", false), None);
        assert_eq!(parse_num(b"inf", false), None);
        assert_eq!(parse_num(b"", false), None);
        assert_eq!(parse_num(b"1.2.3", false), None);
    }

    #[test]
    fn symbol_column_root() {
        let csv = b"datetime,open,high,low,close,volume,contract\n2026-12-04 21:58:00,1,2,0.5,1.5,10,NQ 12-26\n2026-12-04 21:59:00,1,2,0.5,1.5,10,NQ 12-26\n";
        let r = parse_csv(csv).unwrap();
        assert_eq!(r.symbol.as_deref(), Some("NQ"));
        assert_eq!(symbol_root(b"\"ES\""), Some("ES".into()));
        assert_eq!(symbol_root(b"12-26"), None);
        assert_eq!(
            parse_csv(b"2024.01.02,00:00,1,2,0.5,1.5,7\n")
                .unwrap()
                .symbol,
            None
        );
    }

    #[test]
    fn symbols() {
        assert_eq!(symbol_from_path("EURUSD_M1.csv"), "EURUSD");
        assert_eq!(symbol_from_path("btcusdt-1h.csv"), "BTCUSDT");
        assert_eq!(symbol_from_path("XAUUSD.csv"), "XAUUSD");
        assert_eq!(
            symbol_from_path("EURUSD_M1_202401010000_202412312359.csv"),
            "EURUSD"
        );
        assert_eq!(symbol_from_path("C:\\data\\GBPUSD.H4.csv"), "GBPUSD");
        assert_eq!(symbol_from_path("/tmp/x/spx daily.csv"), "SPX");
        assert_eq!(symbol_from_path("AAPL_15min.csv"), "AAPL");
        assert_eq!(symbol_from_path("NAS100_MN.csv"), "NAS100");
        assert_eq!(symbol_from_path("us30_ticks.csv"), "US30");
        assert_eq!(symbol_from_path("D1.csv"), "D1");
    }
}
