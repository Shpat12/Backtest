use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::str::FromStr;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Serialize, Deserialize)]
pub enum Timeframe {
    M1,
    M3,
    M5,
    M15,
    M30,
    H1,
    H4,
    D1,
    W1,
    MN,
}

impl Timeframe {
    pub const ALL: [Timeframe; 10] = [
        Timeframe::M1,
        Timeframe::M3,
        Timeframe::M5,
        Timeframe::M15,
        Timeframe::M30,
        Timeframe::H1,
        Timeframe::H4,
        Timeframe::D1,
        Timeframe::W1,
        Timeframe::MN,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Timeframe::M1 => "M1",
            Timeframe::M3 => "M3",
            Timeframe::M5 => "M5",
            Timeframe::M15 => "M15",
            Timeframe::M30 => "M30",
            Timeframe::H1 => "H1",
            Timeframe::H4 => "H4",
            Timeframe::D1 => "D1",
            Timeframe::W1 => "W1",
            Timeframe::MN => "MN",
        }
    }

    /// Nominal seconds (MN = 30 days, like the TypeScript contract).
    pub fn seconds(self) -> i64 {
        match self {
            Timeframe::M1 => 60,
            Timeframe::M3 => 180,
            Timeframe::M5 => 300,
            Timeframe::M15 => 900,
            Timeframe::M30 => 1800,
            Timeframe::H1 => 3600,
            Timeframe::H4 => 14400,
            Timeframe::D1 => 86400,
            Timeframe::W1 => 604800,
            Timeframe::MN => 2_592_000,
        }
    }

    /// Seconds used when comparing against a base interval (MN counts as 28 days).
    pub fn min_seconds(self) -> i64 {
        match self {
            Timeframe::MN => 28 * 86400,
            other => other.seconds(),
        }
    }
}

impl FromStr for Timeframe {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, String> {
        Timeframe::ALL
            .iter()
            .copied()
            .find(|t| t.as_str() == s)
            .ok_or_else(|| format!("unknown timeframe '{s}'"))
    }
}

/// Most common positive gap between consecutive times (ties -> smaller gap).
/// Returns (base_tf_seconds, standard timeframe if any).
pub fn detect_base(time: &[f64]) -> (i64, Option<Timeframe>) {
    let mut counts: HashMap<i64, u64> = HashMap::new();
    let mut run_gap = 0i64;
    let mut run_len = 0u64;
    for w in time.windows(2) {
        let g = (w[1] - w[0]).round() as i64;
        if g <= 0 {
            continue;
        }
        if g == run_gap {
            run_len += 1;
        } else {
            if run_len > 0 {
                *counts.entry(run_gap).or_insert(0) += run_len;
            }
            run_gap = g;
            run_len = 1;
        }
    }
    if run_len > 0 {
        *counts.entry(run_gap).or_insert(0) += run_len;
    }
    let mut best: Option<(i64, u64)> = None;
    for (g, c) in counts {
        best = match best {
            None => Some((g, c)),
            Some((bg, bc)) => {
                if c > bc || (c == bc && g < bg) {
                    Some((g, c))
                } else {
                    Some((bg, bc))
                }
            }
        };
    }
    let secs = best.map(|b| b.0).unwrap_or(60);
    (secs, timeframe_for_gap(secs))
}

pub fn timeframe_for_gap(secs: i64) -> Option<Timeframe> {
    for tf in Timeframe::ALL {
        if tf != Timeframe::MN && tf.seconds() == secs {
            return Some(tf);
        }
    }
    if (28 * 86400..=31 * 86400).contains(&secs) {
        return Some(Timeframe::MN);
    }
    None
}

pub fn available_timeframes(base_secs: i64, base_tf: Option<Timeframe>) -> Vec<Timeframe> {
    if base_tf == Some(Timeframe::MN) {
        return vec![Timeframe::MN];
    }
    let v: Vec<Timeframe> = Timeframe::ALL
        .iter()
        .copied()
        .filter(|t| t.min_seconds() >= base_secs)
        .collect();
    if v.is_empty() {
        vec![Timeframe::MN]
    } else {
        v
    }
}

// ---------------------------------------------------------------------------
// Calendar helpers (proleptic Gregorian, days since 1970-01-01)
// ---------------------------------------------------------------------------

pub fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

pub fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

pub fn days_in_month(y: i64, m: i64) -> i64 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        _ => {
            if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 {
                29
            } else {
                28
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_roundtrip() {
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(days_from_civil(2000, 3, 1), 11017);
        assert_eq!(civil_from_days(11017), (2000, 3, 1));
        for d in (-100000..100000).step_by(37) {
            let (y, m, dd) = civil_from_days(d);
            assert_eq!(days_from_civil(y, m, dd), d);
        }
        assert_eq!(days_in_month(2024, 2), 29);
        assert_eq!(days_in_month(1900, 2), 28);
    }

    #[test]
    fn parse_names() {
        assert_eq!("H4".parse::<Timeframe>().unwrap(), Timeframe::H4);
        assert!("h4".parse::<Timeframe>().is_err());
        assert!("X".parse::<Timeframe>().is_err());
    }

    #[test]
    fn base_detection() {
        let t: Vec<f64> = (0..100).map(|i| (i * 60) as f64).collect();
        assert_eq!(detect_base(&t), (60, Some(Timeframe::M1)));
        // gaps: mode 300, a few 3600 (ties/outliers)
        let mut t = vec![];
        let mut x = 0.0;
        for i in 0..100 {
            x += if i % 20 == 0 { 3600.0 } else { 300.0 };
            t.push(x);
        }
        assert_eq!(detect_base(&t), (300, Some(Timeframe::M5)));
        // tie -> smaller
        assert_eq!(detect_base(&[0.0, 60.0, 180.0]).0, 60);
        // non-standard
        assert_eq!(detect_base(&[0.0, 90.0, 180.0]), (90, None));
        // monthly
        let m: Vec<f64> = [(2024, 1), (2024, 2), (2024, 3), (2024, 4)]
            .iter()
            .map(|&(y, mo)| (days_from_civil(y, mo, 1) * 86400) as f64)
            .collect();
        let (s, tf) = detect_base(&m);
        assert_eq!(tf, Some(Timeframe::MN));
        assert_eq!(available_timeframes(s, tf), vec![Timeframe::MN]);
        // single bar
        assert_eq!(detect_base(&[5.0]).0, 60);
    }

    #[test]
    fn available() {
        assert_eq!(available_timeframes(60, Some(Timeframe::M1)).len(), 10);
        assert_eq!(
            available_timeframes(3600, Some(Timeframe::H1)),
            vec![
                Timeframe::H1,
                Timeframe::H4,
                Timeframe::D1,
                Timeframe::W1,
                Timeframe::MN
            ]
        );
        assert_eq!(
            available_timeframes(604800, Some(Timeframe::W1)),
            vec![Timeframe::W1, Timeframe::MN]
        );
        assert_eq!(
            available_timeframes(4500, None),
            vec![Timeframe::H4, Timeframe::D1, Timeframe::W1, Timeframe::MN]
        );
    }
}
