use std::fmt::Write;
use std::time::Instant;
use backtest_core::binary::decode;
use backtest_core::timeframe::{civil_from_days, days_from_civil, Timeframe};
use backtest_core::Store;

fn gen_m1(rows: usize) -> String {
    let mut s = String::with_capacity(rows * 52);
    let start = days_from_civil(2015, 1, 1);
    let mut price = 1.1000f64;
    let mut seed = 12345u64;
    for i in 0..rows {
        let (y, m, d) = civil_from_days(start + (i / 1440) as i64);
        let mins = i % 1440;
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        let r = ((seed >> 33) as f64 / (1u64 << 31) as f64 - 0.5) * 0.0004;
        let o = price;
        let c = price + r;
        let h = o.max(c) + 0.0001;
        let l = o.min(c) - 0.0001;
        price = c;
        writeln!(
            s,
            "{y:04}.{m:02}.{d:02},{:02}:{:02},{o:.5},{h:.5},{l:.5},{c:.5},{}",
            mins / 60,
            mins % 60,
            10 + i % 90
        )
        .unwrap();
    }
    s
}

#[test]
fn one_million_rows_parse_and_resample_all_timeframes() {
    let rows = 1_000_000;
    let csv = gen_m1(rows);
    println!("csv size: {:.1} MB", csv.len() as f64 / 1e6);
    let store = Store::new();
    let t = Instant::now();
    let info = store.load_bytes("EURUSD_M1.csv", csv.as_bytes()).unwrap();
    let parse = t.elapsed();
    println!(
        "parse 1M rows: {:.1} ms ({:.1} M rows/s), reported parseMs {:.1}",
        parse.as_secs_f64() * 1000.0,
        rows as f64 / parse.as_secs_f64() / 1e6,
        info.parse_ms
    );
    assert_eq!(info.rows, rows as u64);
    assert_eq!(info.skipped_rows, 0);
    assert_eq!(info.base_timeframe, Some(Timeframe::M1));
    assert_eq!(info.available_timeframes.len(), 10);
    for tf in Timeframe::ALL {
        let t = Instant::now();
        let bytes = store.get_bars_bytes(&info.id, tf.as_str()).unwrap();
        let ms = t.elapsed().as_secs_f64() * 1000.0;
        let b = decode(&bytes).unwrap();
        println!(
            "resample {:>3}: {:>8.1} ms -> {} bars",
            tf.as_str(),
            ms,
            b.len()
        );
        assert!(!b.is_empty());
        assert!(b.time.windows(2).all(|w| w[0] < w[1]));
        if tf == Timeframe::M1 {
            assert_eq!(b.len(), rows);
        } else {
            assert!(b.len() < rows);
        }
    }
    let t = Instant::now();
    let _ = store.get_bars_bytes(&info.id, "H1").unwrap();
    println!("cache hit H1: {:.3} ms", t.elapsed().as_secs_f64() * 1000.0);
}
