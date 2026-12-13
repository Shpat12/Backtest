//! Trade journal storage (`journal.json`): one JSON object `{"v":1,"trades":[...]}` written atomically (tmp + fsync +
//! rename), the previous good copy kept as `journal.json.bak`. Plus plain text read / write for CSV export / import.

use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;

const MAIN: &str = "journal.json";
const TMP: &str = "journal.json.tmp";
const BAK: &str = "journal.json.bak";
const EMPTY: &str = r#"{"v":1,"trades":[]}"#;

static LOCK: Mutex<()> = Mutex::new(());

/// A JSON object with a `trades` array.
fn valid(text: &str) -> bool {
    matches!(
        serde_json::from_str::<serde_json::Value>(text),
        Ok(serde_json::Value::Object(m)) if m.get("trades").is_some_and(|t| t.is_array())
    )
}

fn read_valid(path: &Path) -> Option<String> {
    let text = fs::read_to_string(path).ok()?;
    valid(&text).then_some(text)
}

/// `journal.json`, else `journal.json.bak` when the main file is missing / corrupt, else an empty journal.
pub fn load_from(dir: &Path) -> String {
    read_valid(&dir.join(MAIN))
        .or_else(|| read_valid(&dir.join(BAK)))
        .unwrap_or_else(|| EMPTY.to_string())
}

/// Atomically replace the journal with `json` (an object with a `trades` array).
pub fn save_to(dir: &Path, json: &str) -> Result<(), String> {
    if !valid(json) {
        return Err("journal must be a JSON object with a \"trades\" array".into());
    }
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    let tmp = dir.join(TMP);
    let main = dir.join(MAIN);
    {
        let mut f =
            File::create(&tmp).map_err(|e| format!("cannot write {}: {e}", tmp.display()))?;
        f.write_all(json.as_bytes()).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
    }
    if read_valid(&main).is_some() {
        fs::copy(&main, dir.join(BAK)).map_err(|e| format!("cannot write backup: {e}"))?;
    }
    fs::rename(&tmp, &main).map_err(|e| format!("cannot replace {}: {e}", main.display()))?;
    #[cfg(unix)]
    if let Ok(d) = File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

/// Write a text file chosen by the user (CSV export).
pub fn write_text(path: &Path, text: &str) -> Result<(), String> {
    fs::write(path, text).map_err(|e| format!("cannot write {}: {e}", path.display()))
}

/// Read a text file chosen by the user (CSV import); capped at 64 MB.
pub fn read_text(path: &Path) -> Result<String, String> {
    let len = fs::metadata(path)
        .map_err(|e| format!("cannot read {}: {e}", path.display()))?
        .len();
    if len > 64 * 1024 * 1024 {
        return Err("file is too large".into());
    }
    fs::read_to_string(path).map_err(|e| format!("cannot read {}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("backtest-journal-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn empty_then_roundtrip_with_backup() {
        let d = tmpdir("rt");
        assert_eq!(load_from(&d), EMPTY);
        save_to(&d, r#"{"v":1,"trades":[{"id":"a"}]}"#).unwrap();
        assert_eq!(load_from(&d), r#"{"v":1,"trades":[{"id":"a"}]}"#);
        assert!(!d.join(TMP).exists());
        assert!(!d.join(BAK).exists());
        save_to(&d, r#"{"v":1,"trades":[]}"#).unwrap();
        assert_eq!(fs::read_to_string(d.join(BAK)).unwrap(), r#"{"v":1,"trades":[{"id":"a"}]}"#);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn corrupt_main_falls_back_to_backup_and_bad_input_is_rejected() {
        let d = tmpdir("bad");
        save_to(&d, r#"{"trades":[1]}"#).unwrap();
        save_to(&d, r#"{"trades":[1,2]}"#).unwrap();
        fs::write(d.join(MAIN), b"{\"trades\":[1,").unwrap();
        assert_eq!(load_from(&d), r#"{"trades":[1]}"#);
        assert!(save_to(&d, "[]").is_err());
        assert!(save_to(&d, r#"{"x":1}"#).is_err());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn text_files() {
        let d = tmpdir("txt");
        fs::create_dir_all(&d).unwrap();
        let p = d.join("j.csv");
        write_text(&p, "a,b\n1,2\n").unwrap();
        assert_eq!(read_text(&p).unwrap(), "a,b\n1,2\n");
        assert!(read_text(&d.join("missing.csv")).is_err());
        let _ = fs::remove_dir_all(&d);
    }
}
