//! Shared one-shot grant for native drops. No caller-supplied paths.
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
pub(crate) const MAX_FILES: usize = 8;
#[derive(Default)]
pub(crate) struct Dropped(Mutex<Option<(Instant, Vec<PathBuf>)>>);
impl Dropped {
    pub(crate) fn remember(&self, paths: &[PathBuf]) {
        if let Ok(mut pending) = self.0.lock() {
            *pending = Some((
                Instant::now(),
                paths.iter().take(MAX_FILES + 1).cloned().collect(),
            ));
        }
    }
    pub(crate) fn take(&self) -> Result<Vec<PathBuf>, String> {
        self.0
            .lock()
            .map_err(|_| "unavailable")?
            .take()
            .filter(|(at, _)| at.elapsed() < Duration::from_secs(5))
            .map(|(_, paths)| paths)
            .ok_or_else(|| "expired".into())
    }
}

pub(crate) const MAX_IMAGE_BYTES: u64 = 10 * 1024 * 1024;

pub(crate) fn is_image(bytes: &[u8]) -> bool {
    bytes.len() as u64 <= MAX_IMAGE_BYTES
        && (bytes.starts_with(b"\x89PNG\r\n\x1a\n")
            || bytes.starts_with(b"\xff\xd8\xff")
            || bytes.starts_with(b"GIF87a")
            || bytes.starts_with(b"GIF89a")
            || bytes.starts_with(b"BM")
            || matches!(bytes.get(4..12), Some(b"ftypavif" | b"ftypavis"))
            || (bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP")))
}

fn read_image(path: &Path) -> Result<String, &'static str> {
    let meta = path.symlink_metadata().map_err(|_| "invalid")?;
    if !meta.is_file() || meta.len() > MAX_IMAGE_BYTES {
        return Err("invalid");
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .map_err(|_| "invalid")?
        .take(MAX_IMAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "invalid")?;
    if !is_image(&bytes) {
        return Err("invalid");
    }
    Ok(STANDARD.encode(bytes))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn take_support_images(
    window: tauri::WebviewWindow,
    dropped: tauri::State<'_, Dropped>,
) -> Result<Vec<String>, String> {
    if window.label() != "main" {
        return Err("unavailable".into());
    }
    let paths = dropped.take()?;
    if paths.is_empty() || paths.len() > 5 {
        return Err("invalid".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .iter()
            .map(|p| read_image(p))
            .collect::<Result<Vec<_>, _>>()
    })
    .await
    .map_err(|_| "unavailable")?
    .map_err(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn images_are_bounded_and_drops_expire() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("image.png");
        std::fs::write(&path, b"private").unwrap();
        assert!(read_image(&path).is_err());
        std::fs::write(&path, b"\x89PNG\r\n\x1a\n").unwrap();
        assert!(read_image(&path).is_ok());
        std::fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(MAX_IMAGE_BYTES + 1)
            .unwrap();
        assert!(read_image(&path).is_err());
        let dropped = Dropped::default();
        *dropped.0.lock().unwrap() = Some((Instant::now() - Duration::from_secs(6), vec![path]));
        assert!(dropped.take().is_err());
    }
}
