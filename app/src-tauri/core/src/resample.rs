//! Timeframe aggregation. Buckets are aligned to UTC; bar time = bucket start.

use crate::timeframe::{civil_from_days, days_from_civil};
use crate::{Bars, Timeframe};

/// Monday 1970-12-... offset: 1970-01-01 is a Thursday, so Monday weeks start 4 days later.
const WEEK_OFFSET: f64 = 4.0 * 86400.0;

/// (bucket start, bucket end) in unix seconds for the bucket containing `t`.
#[inline]
pub fn bucket(t: f64, tf: Timeframe) -> (f64, f64) {
    match tf {
        Timeframe::W1 => {
            let w = 604800.0;
            let s = ((t - WEEK_OFFSET) / w).floor() * w + WEEK_OFFSET;
            (s, s + w)
        }
        Timeframe::MN => {
            let days = (t / 86400.0).floor() as i64;
            let (y, m, _) = civil_from_days(days);
            let s = days_from_civil(y, m, 1) * 86400;
            let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
            let e = days_from_civil(ny, nm, 1) * 86400;
            (s as f64, e as f64)
        }
        other => {
            let sec = other.seconds() as f64;
            let s = (t / sec).floor() * sec;
            (s, s + sec)
        }
    }
}

/// Checks `tf` against the data's base interval.
/// Ok(true) = same as base (return base unchanged), Ok(false) = resample needed.
pub fn check_tf(base_secs: i64, base_tf: Option<Timeframe>, tf: Timeframe) -> Result<bool, String> {
    if base_tf == Some(tf) {
        return Ok(true);
    }
    if tf.min_seconds() < base_secs {
        return Err("timeframe smaller than data".into());
    }
    Ok(false)
}

pub fn resample(base: &Bars, tf: Timeframe) -> Bars {
    let n = base.len();
    let mut out = Bars::with_capacity(n / 2 + 1);
    if n == 0 {
        return out;
    }
    let mut start = f64::NEG_INFINITY;
    let mut end = f64::NEG_INFINITY;
    let (mut o, mut h, mut l, mut c, mut v) = (0.0, 0.0, 0.0, 0.0, 0.0);
    let mut open_bucket = false;
    for i in 0..n {
        let t = base.time[i];
        if t >= end || t < start {
            if open_bucket {
                out.push(start, o, h, l, c, v);
            }
            let (s, e) = bucket(t, tf);
            start = s;
            end = e;
            o = base.open[i];
            h = base.high[i];
            l = base.low[i];
            c = base.close[i];
            v = base.volume[i];
            open_bucket = true;
        } else {
            if base.high[i] > h {
                h = base.high[i];
            }
            if base.low[i] < l {
                l = base.low[i];
            }
            c = base.close[i];
            v += base.volume[i];
        }
    }
    if open_bucket {
        out.push(start, o, h, l, c, v);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(y: i64, m: i64, d: i64) -> f64 {
        (days_from_civil(y, m, d) * 86400) as f64
    }

    fn mk(times: &[f64]) -> Bars {
        let mut b = Bars::default();
        for (i, &t) in times.iter().enumerate() {
            let x = i as f64;
            b.push(t, 10.0 + x, 20.0 + x, 5.0 + x, 11.0 + x, 1.0);
        }
        b
    }

    #[test]
    fn m5_aggregation() {
        let t0 = day(2024, 1, 2);
        let b = mk(&[t0, t0 + 60.0, t0 + 120.0, t0 + 300.0, t0 + 360.0]);
        let r = resample(&b, Timeframe::M5);
        assert_eq!(r.time, vec![t0, t0 + 300.0]);
        assert_eq!(r.open, vec![10.0, 13.0]); // first open
        assert_eq!(r.high, vec![22.0, 24.0]); // max high
        assert_eq!(r.low, vec![5.0, 8.0]); // min low
        assert_eq!(r.close, vec![13.0, 15.0]); // last close
        assert_eq!(r.volume, vec![3.0, 2.0]); // sum
    }

    #[test]
    fn h4_alignment() {
        let t0 = day(2024, 1, 2);
        let h = 3600.0;
        let b = mk(&[
            t0 + 3.0 * h,
            t0 + 4.0 * h,
            t0 + 7.0 * h + 3540.0,
            t0 + 8.0 * h,
        ]);
        let r = resample(&b, Timeframe::H4);
        assert_eq!(r.time, vec![t0, t0 + 4.0 * 3600.0, t0 + 8.0 * 3600.0]);
        assert_eq!(r.volume, vec![1.0, 2.0, 1.0]);
    }

    #[test]
    fn daily_and_weekly_monday() {
        // 2024-01-01 is a Monday
        let mon = day(2024, 1, 1);
        let times: Vec<f64> = (0..14).map(|i| mon + i as f64 * 86400.0 + 3600.0).collect();
        let b = mk(&times);
        let d = resample(&b, Timeframe::D1);
        assert_eq!(d.len(), 14);
        assert_eq!(d.time[0], mon);
        let w = resample(&b, Timeframe::W1);
        assert_eq!(w.time, vec![mon, mon + 7.0 * 86400.0]);
        assert_eq!(w.volume, vec![7.0, 7.0]);
        // a Sunday belongs to the week starting the previous Monday
        let sun = day(2024, 1, 7) + 100.0;
        assert_eq!(bucket(sun, Timeframe::W1).0, mon);
        // 1970-01-01 (Thursday) belongs to week starting 1969-12-29
        assert_eq!(bucket(0.0, Timeframe::W1).0, -3.0 * 86400.0);
    }

    #[test]
    fn monthly() {
        let b = mk(&[
            day(2024, 1, 31) + 5.0,
            day(2024, 2, 1),
            day(2024, 2, 29),
            day(2024, 12, 31),
            day(2025, 1, 1),
        ]);
        let r = resample(&b, Timeframe::MN);
        assert_eq!(
            r.time,
            vec![
                day(2024, 1, 1),
                day(2024, 2, 1),
                day(2024, 12, 1),
                day(2025, 1, 1)
            ]
        );
        assert_eq!(r.volume, vec![1.0, 2.0, 1.0, 1.0]);
        assert_eq!(bucket(day(2024, 12, 15), Timeframe::MN).1, day(2025, 1, 1));
    }

    #[test]
    fn negative_times_floor() {
        // before 1970: floor, not truncate
        assert_eq!(bucket(-1.0, Timeframe::M1).0, -60.0);
        assert_eq!(bucket(-1.0, Timeframe::D1).0, -86400.0);
    }

    #[test]
    fn empty_and_check() {
        assert!(resample(&Bars::default(), Timeframe::H1).is_empty());
        assert_eq!(check_tf(300, Some(Timeframe::M5), Timeframe::M5), Ok(true));
        assert_eq!(check_tf(300, Some(Timeframe::M5), Timeframe::H1), Ok(false));
        assert_eq!(
            check_tf(300, Some(Timeframe::M5), Timeframe::M1),
            Err("timeframe smaller than data".to_string())
        );
        assert_eq!(
            check_tf(90, None, Timeframe::M1),
            Err("timeframe smaller than data".to_string())
        );
        assert_eq!(check_tf(90, None, Timeframe::M5), Ok(false));
    }
}
