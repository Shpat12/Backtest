//! Disk-backed key/value state (`state.json`): a JSON object of string -> string written atomically,
//! with the previous good copy kept as `state.json.bak`.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;

const MAIN: &str = "state.json";
const TMP: &str = "state.json.tmp";
const BAK: &str = "state.json.bak";

/// Serializes every read-modify-write of the state file (two windows save concurrently).
static LOCK: Mutex<()> = Mutex::new(());

/// Some(text) if `text` is a JSON object.
fn valid_object(text: &str) -> bool {
    matches!(
        serde_json::from_str::<serde_json::Value>(text),
        Ok(serde_json::Value::Object(_))
    )
}

fn read_valid(path: &Path) -> Option<String> {
    let text = fs::read_to_string(path).ok()?;
    valid_object(&text).then_some(text)
}

/// Load the state: `state.json`, else `state.json.bak` if the main file is missing/corrupt, else "{}".
pub fn load_from(dir: &Path) -> String {
    read_valid(&dir.join(MAIN))
        .or_else(|| read_valid(&dir.join(BAK)))
        .unwrap_or_else(|| "{}".to_string())
}

/// Atomically replace `state.json` with `json` (must be a JSON object).
/// Writes `state.json.tmp`, fsyncs it, keeps the previous (valid) file as `state.json.bak`, then renames.
pub fn save_to(dir: &Path, json: &str) -> Result<(), String> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    save_unlocked(dir, json)
}

fn save_unlocked(dir: &Path, json: &str) -> Result<(), String> {
    if !valid_object(json) {
        return Err("state must be a JSON object".into());
    }
    fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    let tmp = dir.join(TMP);
    let main = dir.join(MAIN);
    {
        let mut f =
            File::create(&tmp).map_err(|e| format!("cannot write {}: {e}", tmp.display()))?;
        f.write_all(json.as_bytes()).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
    }
    // only a valid current file may replace the backup (never overwrite a good .bak with garbage)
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

/// Merge a change set into the stored state: `set` keys are written, `remove` keys deleted, all other keys are
/// kept. Both windows send only the keys they changed, so neither can drop the other's keys.
pub fn patch_in(dir: &Path, set: &HashMap<String, String>, remove: &[String]) -> Result<(), String> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut cur = match serde_json::from_str::<serde_json::Value>(&load_from(dir)) {
        Ok(serde_json::Value::Object(m)) => m,
        _ => serde_json::Map::new(),
    };
    for k in remove {
        cur.remove(k);
    }
    for (k, v) in set {
        cur.insert(k.clone(), serde_json::Value::String(v.clone()));
    }
    save_unlocked(dir, &serde_json::Value::Object(cur).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("backtest-state-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn empty_dir_loads_empty_object() {
        let d = tmpdir("empty");
        assert_eq!(load_from(&d), "{}");
    }

    #[test]
    fn save_then_load_roundtrip_and_no_tmp_left() {
        let d = tmpdir("rt");
        save_to(&d, r#"{"trad.a":"1"}"#).unwrap();
        assert_eq!(load_from(&d), r#"{"trad.a":"1"}"#);
        assert!(!d.join(TMP).exists());
        assert!(!d.join(BAK).exists(), "no backup before the second save");
        save_to(&d, r#"{"trad.a":"2"}"#).unwrap();
        assert_eq!(load_from(&d), r#"{"trad.a":"2"}"#);
        assert_eq!(
            fs::read_to_string(d.join(BAK)).unwrap(),
            r#"{"trad.a":"1"}"#
        );
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn corrupt_main_falls_back_to_bak() {
        let d = tmpdir("corrupt");
        save_to(&d, r#"{"k":"old"}"#).unwrap();
        save_to(&d, r#"{"k":"new"}"#).unwrap();
        fs::write(d.join(MAIN), b"{\"k\":\"ne").unwrap(); // torn write
        assert_eq!(load_from(&d), r#"{"k":"old"}"#);
        // saving over a corrupt main must not clobber the good backup
        save_to(&d, r#"{"k":"newer"}"#).unwrap();
        assert_eq!(fs::read_to_string(d.join(BAK)).unwrap(), r#"{"k":"old"}"#);
        assert_eq!(load_from(&d), r#"{"k":"newer"}"#);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn missing_main_uses_bak_and_both_corrupt_is_empty() {
        let d = tmpdir("both");
        save_to(&d, r#"{"k":"1"}"#).unwrap();
        save_to(&d, r#"{"k":"2"}"#).unwrap();
        fs::remove_file(d.join(MAIN)).unwrap();
        assert_eq!(load_from(&d), r#"{"k":"1"}"#);
        fs::write(d.join(MAIN), b"garbage").unwrap();
        fs::write(d.join(BAK), b"[1,2]").unwrap();
        assert_eq!(load_from(&d), "{}");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn rejects_non_object() {
        let d = tmpdir("bad");
        assert!(save_to(&d, "[1]").is_err());
        assert!(save_to(&d, "nope").is_err());
        assert!(!d.join(MAIN).exists());
    }

    #[test]
    fn patch_merges_and_concurrent_patches_lose_nothing() {
        let d = tmpdir("patch");
        save_to(&d, r#"{"trad.a":"1","trad.b":"2"}"#).unwrap();
        let set: HashMap<String, String> = [("trad.c".to_string(), "3".to_string())].into();
        patch_in(&d, &set, &["trad.a".to_string()]).unwrap();
        let v: serde_json::Value = serde_json::from_str(&load_from(&d)).unwrap();
        assert_eq!(v, serde_json::json!({"trad.b":"2","trad.c":"3"}));
        let threads: Vec<_> = (0..2)
            .map(|w| {
                let d = d.clone();
                std::thread::spawn(move || {
                    for i in 0..25 {
                        let set: HashMap<String, String> =
                            [(format!("trad.w{w}.{i}"), "x".to_string())].into();
                        patch_in(&d, &set, &[]).unwrap();
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        let v: serde_json::Value = serde_json::from_str(&load_from(&d)).unwrap();
        assert_eq!(v.as_object().unwrap().len(), 2 + 50);
        let _ = fs::remove_dir_all(&d);
    }
}
