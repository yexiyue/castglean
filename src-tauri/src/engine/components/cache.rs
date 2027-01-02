//! Download artifacts are disposable. This module never traverses the installation tree.
use super::{Accelerator, State};
use serde::Serialize;
use std::{
    fs, io,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::Manager;

const KINDS: [Accelerator; 3] = [Accelerator::Cuda, Accelerator::Cudnn, Accelerator::Rocm];
const TTL: Duration = Duration::from_secs(7 * 86400);

pub(super) fn directory(app: &tauri::AppHandle, kind: Accelerator) -> PathBuf {
    crate::storage::cache(app)
        .join("inference-downloads")
        .join(kind.name())
}

#[derive(Serialize, specta::Type)]
pub(crate) struct ComponentCache {
    kind: Accelerator,
    #[specta(type=f64)]
    bytes: u64,
    status: Option<String>,
}

fn artifact(name: &str) -> bool {
    name.split_once('.').is_some_and(|(hash, ext)| {
        hash.len() == 64
            && hash.bytes().all(|b| b.is_ascii_hexdigit())
            && matches!(ext, "zip" | "part")
    })
}

#[derive(Clone, Copy, PartialEq)]
enum Cleanup {
    Keep,
    Expire,
    Clear,
}

fn inspect(dir: &Path, action: Cleanup) -> io::Result<u64> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(e),
    };
    let mut bytes = 0;
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        if !artifact(&name.to_string_lossy()) || !entry.file_type()?.is_file() {
            continue;
        }
        let meta = entry.metadata()?;
        if action == Cleanup::Clear
            || (action == Cleanup::Expire && meta.modified()?.elapsed().is_ok_and(|age| age >= TTL))
        {
            fs::remove_file(entry.path())?;
        } else {
            bytes += meta.len();
        }
    }
    if action != Cleanup::Keep && bytes == 0 {
        let _ = fs::remove_file(dir.join("status"));
    }
    Ok(bytes)
}

pub(super) fn finish(dir: &Path, status: &str) {
    if status == "success" {
        let _ = inspect(dir, Cleanup::Clear);
    } else if inspect(dir, Cleanup::Keep).is_ok_and(|n| n > 0) {
        let path = dir.join("status");
        let _ = fs::remove_file(&path);
        if let Ok(mut file) = fs::File::create_new(path) {
            use io::Write;
            let _ = file.write_all(status.as_bytes());
        }
    }
}

pub(crate) fn expire(app: &tauri::AppHandle) {
    if cfg!(windows) {
        for kind in KINDS {
            let _ = inspect(&directory(app, kind), Cleanup::Expire);
        }
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) fn component_cache(
    app: tauri::AppHandle,
    clear: Option<Accelerator>,
) -> Result<Vec<ComponentCache>, String> {
    if !cfg!(windows) {
        return Ok(vec![]);
    }
    let state = app.state::<State>();
    let active = state.0.lock().map_err(|_| "busy")?;
    if clear.is_some() && active.is_some() {
        return Err("busy".into());
    }
    let mut result = vec![];
    for kind in KINDS {
        let dir = directory(&app, kind);
        let action = if clear == Some(kind) {
            Cleanup::Clear
        } else if active.is_some() {
            Cleanup::Keep
        } else {
            Cleanup::Expire
        };
        let bytes = inspect(&dir, action).map_err(|_| "storage")?;
        if bytes > 0 {
            let path = dir.join("status");
            let status = fs::symlink_metadata(&path)
                .ok()
                .filter(|m| m.is_file() && m.len() < 64)
                .and_then(|_| fs::read_to_string(path).ok());
            result.push(ComponentCache {
                kind,
                bytes,
                status,
            });
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cleanup_preserves_fresh_and_unrelated_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let old = path.join(format!("{}.part", "a".repeat(64)));
        let new = path.join(format!("{}.zip", "b".repeat(64)));
        fs::write(&old, b"old").unwrap();
        fs::File::options()
            .write(true)
            .open(&old)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - TTL)
            .unwrap();
        fs::write(new, b"fresh").unwrap();
        fs::write(path.join("other.zip"), b"user").unwrap();
        finish(path, "probe");
        assert_eq!(inspect(path, Cleanup::Expire).unwrap(), 5);
        assert!(!old.exists());
        assert!(path.join("status").exists());
        finish(path, "success");
        assert_eq!(fs::read_dir(path).unwrap().count(), 1);
        assert!(path.join("other.zip").exists());
    }
}
