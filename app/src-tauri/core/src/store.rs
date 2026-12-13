//! Dataset store: id -> parsed base bars + metadata + cache of encoded bars per timeframe.
//! The internal lock is never held while parsing or resampling.

use crate::binary;
use crate::csv::{parse_csv, symbol_from_path};
use crate::resample::{check_tf, resample};
use crate::timeframe::{available_timeframes, detect_base};
use crate::{Bars, Timeframe};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;

/// Matches `DatasetInfo` in app/src/types.ts.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetInfo {
    pub id: String,
    pub symbol: String,
    pub path: String,
    pub rows: u64,
    pub first_time: f64,
    pub last_time: f64,
    pub base_tf_seconds: i64,
    pub base_timeframe: Option<Timeframe>,
    pub available_timeframes: Vec<Timeframe>,
    pub format: String,
    pub has_volume: bool,
    pub skipped_rows: u64,
    pub parse_ms: f64,
}

struct Entry {
    info: DatasetInfo,
    base: Arc<Bars>,
    cache: HashMap<Timeframe, Arc<Vec<u8>>>,
}

#[derive(Default)]
struct Inner {
    entries: Vec<Entry>,
}

#[derive(Default)]
pub struct Store {
    inner: Mutex<Inner>,
    next_id: AtomicU64,
}

impl Store {
    pub fn new() -> Self {
        Store::default()
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Read and parse a file (no lock held), then register it.
    pub fn load_file(&self, path: &str) -> Result<DatasetInfo, String> {
        let t0 = Instant::now();
        let bytes = std::fs::read(path).map_err(|e| format!("cannot read '{path}': {e}"))?;
        self.load_bytes_timed(path, &bytes, t0)
    }

    pub fn load_bytes(&self, path: &str, bytes: &[u8]) -> Result<DatasetInfo, String> {
        self.load_bytes_timed(path, bytes, Instant::now())
    }

    fn load_bytes_timed(
        &self,
        path: &str,
        bytes: &[u8],
        t0: Instant,
    ) -> Result<DatasetInfo, String> {
        let parsed = parse_csv(bytes)?;
        let bars = parsed.bars;
        let (base_secs, base_tf) = detect_base(&bars.time);
        let n = bars.len();
        let parse_ms = t0.elapsed().as_secs_f64() * 1000.0;
        let id = format!("ds{}", self.next_id.fetch_add(1, Ordering::SeqCst) + 1);
        let info = DatasetInfo {
            id,
            symbol: parsed
                .symbol
                .clone()
                .unwrap_or_else(|| symbol_from_path(path)),
            path: path.to_string(),
            rows: n as u64,
            first_time: bars.time[0],
            last_time: bars.time[n - 1],
            base_tf_seconds: base_secs,
            base_timeframe: base_tf,
            available_timeframes: available_timeframes(base_secs, base_tf),
            format: parsed.format.to_string(),
            has_volume: parsed.has_volume,
            skipped_rows: parsed.skipped_rows,
            parse_ms,
        };
        self.lock().entries.push(Entry {
            info: info.clone(),
            base: Arc::new(bars),
            cache: HashMap::new(),
        });
        Ok(info)
    }

    pub fn list(&self) -> Vec<DatasetInfo> {
        self.lock().entries.iter().map(|e| e.info.clone()).collect()
    }

    pub fn close(&self, id: &str) {
        self.lock().entries.retain(|e| e.info.id != id);
    }

    /// Encoded bars (wire format) for a dataset and timeframe; resampled lazily and cached.
    pub fn get_bars_bytes(&self, id: &str, tf: &str) -> Result<Arc<Vec<u8>>, String> {
        let tf: Timeframe = tf.parse()?;
        let (base, base_secs, base_tf) = {
            let g = self.lock();
            let e = g
                .entries
                .iter()
                .find(|e| e.info.id == id)
                .ok_or_else(|| format!("unknown dataset '{id}'"))?;
            if let Some(hit) = e.cache.get(&tf) {
                return Ok(hit.clone());
            }
            (
                e.base.clone(),
                e.info.base_tf_seconds,
                e.info.base_timeframe,
            )
        };
        let same = check_tf(base_secs, base_tf, tf)?;
        let bytes = if same {
            binary::encode(&base)
        } else {
            binary::encode(&resample(&base, tf))
        };
        let bytes = Arc::new(bytes);
        let mut g = self.lock();
        if let Some(e) = g.entries.iter_mut().find(|e| e.info.id == id) {
            e.cache.insert(tf, bytes.clone());
        }
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::binary::decode;

    const M1: &str = "2024.01.02,00:00,1,2,0.5,1.5,1\n2024.01.02,00:01,1.5,3,1,2,1\n2024.01.02,00:05,2,4,1,3,1\n2024.01.02,00:06,3,5,2,4,1\n";

    #[test]
    fn ids_info_and_close() {
        let s = Store::new();
        let a = s.load_bytes("EURUSD_M1.csv", M1.as_bytes()).unwrap();
        let b = s.load_bytes("/x/GBPUSD_M1.csv", M1.as_bytes()).unwrap();
        assert_eq!(a.id, "ds1");
        assert_eq!(b.id, "ds2");
        assert_eq!(a.symbol, "EURUSD");
        assert_eq!(a.rows, 4);
        assert_eq!(a.base_tf_seconds, 60);
        assert_eq!(a.base_timeframe, Some(Timeframe::M1));
        assert_eq!(a.available_timeframes.len(), 10);
        assert_eq!(a.format, "mt4");
        assert!(a.has_volume);
        assert_eq!(a.first_time, 1704153600.0);
        assert_eq!(a.last_time, 1704153600.0 + 360.0);
        assert_eq!(s.list().len(), 2);
        s.close("ds1");
        assert_eq!(s.list().len(), 1);
        let c = s.load_bytes("c.csv", M1.as_bytes()).unwrap();
        assert_eq!(c.id, "ds3");
        assert!(s.get_bars_bytes("ds1", "M1").is_err());
    }

    #[test]
    fn serializes_camel_case() {
        let s = Store::new();
        let a = s.load_bytes("EURUSD_M1.csv", M1.as_bytes()).unwrap();
        let v = serde_json::to_value(&a).unwrap();
        assert_eq!(v["baseTfSeconds"], 60);
        assert_eq!(v["baseTimeframe"], "M1");
        assert_eq!(v["availableTimeframes"][0], "M1");
        assert_eq!(v["skippedRows"], 0);
        assert_eq!(v["hasVolume"], true);
        assert_eq!(v["firstTime"], 1704153600.0);
    }

    #[test]
    fn get_bars_base_resampled_cached_and_errors() {
        let s = Store::new();
        let a = s.load_bytes("EURUSD_M1.csv", M1.as_bytes()).unwrap();
        let base = decode(&s.get_bars_bytes(&a.id, "M1").unwrap()).unwrap();
        assert_eq!(base.len(), 4);
        let m5 = s.get_bars_bytes(&a.id, "M5").unwrap();
        let m5b = decode(&m5).unwrap();
        assert_eq!(m5b.len(), 2);
        assert_eq!(m5b.volume, vec![2.0, 2.0]);
        assert_eq!(m5b.high, vec![3.0, 5.0]);
        // cache hit returns the same allocation
        assert!(Arc::ptr_eq(&m5, &s.get_bars_bytes(&a.id, "M5").unwrap()));
        assert!(s.get_bars_bytes(&a.id, "bogus").is_err());
        assert!(s.get_bars_bytes("nope", "M1").is_err());

        let h = "date,open,high,low,close\n2024-01-02 00:00,1,2,1,2\n2024-01-02 01:00,1,2,1,2\n2024-01-02 02:00,1,2,1,2\n";
        let b = s.load_bytes("X_H1.csv", h.as_bytes()).unwrap();
        assert_eq!(b.base_timeframe, Some(Timeframe::H1));
        assert_eq!(b.available_timeframes[0], Timeframe::H1);
        assert!(!b.has_volume);
        assert_eq!(
            s.get_bars_bytes(&b.id, "M5").unwrap_err(),
            "timeframe smaller than data"
        );
        assert!(s.get_bars_bytes(&b.id, "H4").is_ok());
    }

    #[test]
    fn load_file_missing() {
        assert!(Store::new().load_file("/definitely/not/here.csv").is_err());
    }

    #[test]
    fn concurrent_access() {
        let s = Arc::new(Store::new());
        let a = s.load_bytes("A_M1.csv", M1.as_bytes()).unwrap();
        let hs: Vec<_> = (0..8)
            .map(|_| {
                let s = s.clone();
                let id = a.id.clone();
                std::thread::spawn(move || {
                    for tf in ["M5", "H1", "D1", "W1", "MN"] {
                        s.get_bars_bytes(&id, tf).unwrap();
                    }
                })
            })
            .collect();
        for h in hs {
            h.join().unwrap();
        }
    }
}
