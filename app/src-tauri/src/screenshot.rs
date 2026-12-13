//! Saving chart screenshots: unique file names inside a folder.
use std::path::{Path, PathBuf};

/// `name` if free in `dir`, else `stem (2).ext`, `stem (3).ext`, ...
pub fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    let ext = p.extension().and_then(|s| s.to_str());
    (2u32..)
        .map(|n| match ext {
            Some(e) => dir.join(format!("{stem} ({n}).{e}")),
            None => dir.join(format!("{stem} ({n})")),
        })
        .find(|c| !c.exists())
        .expect("unbounded range")
}

/// Create `dir` and write `bytes` to a unique file; returns the full path.
pub fn save(dir: &Path, name: &str, bytes: &[u8]) -> Result<String, String> {
    if name.is_empty() || name.contains(['/', '\\']) || name == ".." || name == "." {
        return Err(format!("invalid file name: {name}"));
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    let path = unique_path(dir, name);
    std::fs::write(&path, bytes).map_err(|e| format!("cannot write {}: {e}", path.display()))?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unique_names_get_numeric_suffix() {
        let dir = std::env::temp_dir().join(format!("backtest-shot-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let a = save(&dir, "12.12.2026.png", b"a").unwrap();
        let b = save(&dir, "12.12.2026.png", b"b").unwrap();
        let c = save(&dir, "12.12.2026.png", b"c").unwrap();
        assert!(a.ends_with("12.12.2026.png"));
        assert!(b.ends_with("12.12.2026 (2).png"));
        assert!(c.ends_with("12.12.2026 (3).png"));
        assert_eq!(std::fs::read(&b).unwrap(), b"b");
        assert!(save(&dir, "../x.png", b"").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
