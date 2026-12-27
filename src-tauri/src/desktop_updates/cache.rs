//! Only regular files with fixed names in our own directory. The index commits last.
use super::{CHANNEL, Update};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

const PACKAGE: &str = "package";
const INDEX: &str = "index.json";
const LIMIT: u64 = 1024 * 1024 * 1024;

pub(super) fn directory(path: PathBuf) -> io::Result<PathBuf> {
    fs::create_dir_all(&path)?;
    if !fs::symlink_metadata(&path)?.is_dir() {
        return Err(io::Error::other("invalid directory"));
    }
    Ok(path)
}
pub(super) fn atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut tmp = tempfile::Builder::new().prefix(".update-").tempfile_in(
        path.parent()
            .ok_or_else(|| io::Error::other("missing update directory"))?,
    )?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    Ok(())
}
pub(super) fn read<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > 32768 {
        return None;
    }
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}
pub(super) fn save(path: &Path, value: &impl Serialize) -> io::Result<()> {
    atomic(path, &serde_json::to_vec(value)?)
}
#[derive(Serialize, Deserialize, Debug, PartialEq)]
struct Index {
    schema: u8,
    channel: String,
    target: String,
    version: String,
    signature_hash: String,
    length: u64,
}
impl Index {
    fn new(target: &str, version: &str, signature: &str, length: u64) -> Self {
        Self {
            schema: 1,
            channel: CHANNEL.unwrap_or_default().into(),
            target: target.into(),
            version: version.into(),
            signature_hash: format!("{:x}", Sha256::digest(signature)),
            length,
        }
    }
}
pub(super) fn root(app: &tauri::AppHandle) -> io::Result<PathBuf> {
    directory(
        crate::storage::cache(app).join(format!("desktop-updates-{}", CHANNEL.unwrap_or_default())),
    )
}
pub(super) fn clear(dir: &Path) {
    for name in [INDEX, PACKAGE] {
        let _ = fs::remove_file(dir.join(name));
    }
}
pub(super) fn pending(dir: &Path) -> bool {
    if let Ok(entries) = fs::read_dir(dir) {
        for e in entries.flatten() {
            if e.file_name().to_string_lossy().starts_with(".update-")
                && e.file_type().is_ok_and(|t| t.is_file())
            {
                let _ = fs::remove_file(e.path());
            }
        }
    }
    if let Some(i) = read::<Index>(&dir.join(INDEX))
        && i.schema == 1
        && i.channel == CHANNEL.unwrap_or_default()
        && i.length > 0
        && i.length <= LIMIT
        && fs::symlink_metadata(dir.join(PACKAGE)).is_ok_and(|m| m.is_file() && m.len() == i.length)
    {
        return true;
    }
    clear(dir);
    false
}
fn publish(dir: &Path, index: Index, bytes: &[u8]) -> io::Result<()> {
    if index.length == 0 || index.length > LIMIT {
        return Err(io::Error::other("invalid package length"));
    }
    atomic(&dir.join(PACKAGE), bytes)?;
    if let Err(e) = save(&dir.join(INDEX), &index) {
        clear(dir);
        return Err(e);
    }
    Ok(())
}
pub(super) fn store(dir: &Path, update: &Update, bytes: &[u8]) -> io::Result<()> {
    publish(
        dir,
        Index::new(
            &update.target,
            &update.version,
            &update.signature,
            bytes.len() as u64,
        ),
        bytes,
    )
}
fn load(
    dir: &Path,
    target: &str,
    version: &str,
    signature: &str,
    verify: impl FnOnce(&[u8]) -> bool,
) -> Result<Option<Vec<u8>>, ()> {
    if !pending(dir) {
        return Ok(None);
    }
    let index: Index = read(&dir.join(INDEX)).ok_or(())?;
    if index != Index::new(target, version, signature, index.length) {
        clear(dir);
        return Ok(None);
    }
    let bytes = fs::read(dir.join(PACKAGE)).map_err(|_| ())?;
    if bytes.len() as u64 != index.length || !verify(&bytes) {
        clear(dir);
        return Err(());
    }
    Ok(Some(bytes))
}
pub(super) fn verified(dir: &Path, update: &Update) -> Result<Option<Vec<u8>>, ()> {
    load(
        dir,
        &update.target,
        &update.version,
        &update.signature,
        |b| update.verify(b).is_ok(),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reuse_replacement_tampering_and_partial_writes() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let put = || publish(dir, Index::new("mac", "2", "sig", 3), b"abc").unwrap();
        put();
        assert_eq!(
            load(dir, "mac", "2", "sig", |b| b == b"abc")
                .unwrap()
                .unwrap(),
            b"abc"
        );
        for (t, v, s) in [
            ("win", "2", "sig"),
            ("mac", "3", "sig"),
            ("mac", "2", "new"),
        ] {
            put();
            assert_eq!(load(dir, t, v, s, |_| panic!()), Ok(None));
            assert!(!pending(dir));
        }
        put();
        fs::write(dir.join(PACKAGE), b"bad").unwrap();
        assert!(load(dir, "mac", "2", "sig", |_| false).is_err());
        put();
        fs::write(dir.join(INDEX), b"{").unwrap();
        fs::write(dir.join("keep"), b"keep").unwrap();
        assert!(!pending(dir));
        assert!(dir.join("keep").exists());
        fs::create_dir(dir.join(INDEX)).unwrap();
        assert!(publish(dir, Index::new("mac", "2", "sig", 3), b"abc").is_err());
        assert!(!dir.join(PACKAGE).exists());
    }
    #[cfg(unix)]
    #[test]
    fn never_follows_cache_symlinks() {
        let tmp = tempfile::tempdir().unwrap();
        let link = tmp.path().join("redirect");
        std::os::unix::fs::symlink(tmp.path(), &link).unwrap();
        assert!(directory(link).is_err());
    }
}
