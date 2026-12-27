use super::{
    INVALID, IO, OfficialPackageProgress,
    catalog::{File, Pin},
};
use rig_reqwest::reqwest;
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Default)]
pub(in crate::voices) struct Download {
    active: std::sync::Mutex<Option<(Uuid, CancellationToken)>>,
}

pub(super) struct Guard<'a> {
    owner: &'a Download,
    pub(super) token: CancellationToken,
}

impl Download {
    pub(super) fn start(&self, id: Uuid) -> Result<Guard<'_>, String> {
        let mut active = self.active.lock().map_err(|_| IO)?;
        if active.is_some() {
            return Err("official_busy".into());
        }
        let token = CancellationToken::new();
        *active = Some((id, token.clone()));
        Ok(Guard { owner: self, token })
    }

    pub(super) fn cancel(&self, id: Uuid) -> Result<(), String> {
        if let Some((current, token)) = self.active.lock().map_err(|_| IO)?.as_ref()
            && *current == id
        {
            token.cancel();
        }
        Ok(())
    }
}

impl Drop for Guard<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.owner.active.lock() {
            *active = None;
        }
    }
}

pub(super) struct Cache {
    pub pin: Pin,
    pub data: PathBuf,
    pub cache: PathBuf,
}

/// Bound channel traffic without skipping the first and last event of a file.
pub(super) fn reporter(
    index: u32,
    packages: u32,
    offset: u32,
    size: u32,
    total: u32,
    mut send: impl FnMut(OfficialPackageProgress),
) -> impl FnMut(u32) {
    let mut last: Option<Instant> = None;
    move |received| {
        if received < size && last.is_some_and(|time| time.elapsed() < Duration::from_millis(100)) {
            return;
        }
        last = Some(Instant::now());
        send(OfficialPackageProgress::Retrieving {
            index,
            packages,
            bytes: offset + received,
            total,
        });
    }
}

fn allowed(url: &reqwest::Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.host_str().is_some_and(|h| {
            h == "huggingface.co" || h.ends_with(".huggingface.co") || h.ends_with(".hf.co")
        })
}
const CACHE_ROOT: &str = "official-voices-v1";

pub(super) fn directory(base: &Path, hash: &str) -> Result<PathBuf, String> {
    let mut dir = base.to_owned();
    std::fs::create_dir_all(base).map_err(|_| IO)?;
    for component in [CACHE_ROOT, hash] {
        dir.push(component);
        if let Err(e) = std::fs::create_dir(&dir)
            && e.kind() != std::io::ErrorKind::AlreadyExists
        {
            return Err(IO.into());
        }
        if !dir.symlink_metadata().map_err(|_| IO)?.is_dir() {
            return Err(INVALID.into());
        }
    }
    Ok(dir)
}

// The catalog validates the full release path. Only its filename belongs in the cache.
// Identical files can be reverified offline across releases. Receipts stay
// scoped to the catalog digest, never to this shared file location.
pub(super) fn artifact(base: &Path, file: &File) -> Result<PathBuf, String> {
    let name = Path::new(&file.path).file_name().ok_or(INVALID)?;
    Ok(directory(base, &file.sha256)?.join(name))
}

// Merely opening the catalog must not create a per-package cache for each
// voice and every earlier edition. Existing paths still go through artifact.
pub(super) fn cached(base: &Path, file: &File) -> Result<Option<PathBuf>, String> {
    if !base
        .join(CACHE_ROOT)
        .join(&file.sha256)
        .try_exists()
        .map_err(|_| IO)?
    {
        return Ok(None);
    }
    let path = artifact(base, file)?;
    Ok(read(&path, file)?.map(|_| path))
}

pub(super) fn read(path: &Path, file: &File) -> Result<Option<Vec<u8>>, String> {
    let meta = match path.symlink_metadata() {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(IO.into()),
    };
    if !meta.is_file() {
        return Err(INVALID.into());
    }
    if meta.len() != u64::from(file.bytes) {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .map_err(|_| IO)?
        .take(meta.len() + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| IO)?;
    Ok(file.matches(&bytes).then_some(bytes))
}

pub(super) fn stage(path: &Path, bytes: &[u8]) -> Result<tempfile::NamedTempFile, String> {
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or(IO)?).map_err(|_| IO)?;
    tmp.write_all(bytes).map_err(|_| IO)?;
    Ok(tmp)
}

fn public_url(pin: Pin, file: &File) -> String {
    format!(
        "https://huggingface.co/datasets/{}/resolve/{}/{}",
        pin.repo, pin.commit, file.path
    )
}

impl Cache {
    pub fn new(app: &tauri::AppHandle, pin: Pin) -> Self {
        Self {
            pin,
            data: crate::storage::data(app),
            cache: crate::storage::cache(app),
        }
    }
    pub async fn fetch(
        &self,
        file: &File,
        mut received: impl FnMut(u32),
    ) -> Result<(PathBuf, Vec<u8>), String> {
        let base = if file.path.ends_with(".voice") {
            &self.data
        } else {
            &self.cache
        };
        let base = base.clone();
        let descriptor = file.clone();
        let (path, cached) = tauri::async_runtime::spawn_blocking(move || {
            let path = artifact(&base, &descriptor)?;
            let bytes = read(&path, &descriptor)?;
            Ok::<_, String>((path, bytes))
        })
        .await
        .map_err(|_| IO)??;
        if let Some(bytes) = cached {
            received(file.bytes);
            return Ok((path, bytes));
        }
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(90))
            .redirect(reqwest::redirect::Policy::custom(|a| {
                if a.previous().len() < 5 && allowed(a.url()) {
                    a.follow()
                } else {
                    a.stop()
                }
            }))
            .build()
            .map_err(|_| IO)?;
        let url = public_url(self.pin, file);
        let mut response = client.get(url).send().await.map_err(|_| IO)?;
        if response.status() != reqwest::StatusCode::OK
            || response
                .content_length()
                .is_some_and(|n| n != u64::from(file.bytes))
        {
            return Err(INVALID.into());
        }
        let mut bytes = Vec::with_capacity(file.bytes as usize);
        while let Some(chunk) = response.chunk().await.map_err(|_| IO)? {
            if chunk.len() > file.bytes as usize - bytes.len() {
                return Err(INVALID.into());
            }
            bytes.extend_from_slice(&chunk);
            // The catalog bounds each file to 16 MiB and the check above rejects overflow.
            received(bytes.len() as u32);
        }
        if !file.matches(&bytes) {
            return Err(INVALID.into());
        }
        tauri::async_runtime::spawn_blocking(move || {
            stage(&path, &bytes)?.persist(&path).map_err(|_| IO)?;
            Ok((path, bytes))
        })
        .await
        .map_err(|_| IO)?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_package_boundaries_even_for_an_instant_cache_hit() {
        let mut events = Vec::new();
        for (index, offset, size) in [(1, 0, 128), (2, 128, 512)] {
            let mut emit = reporter(index, 2, offset, size, 640, |event| events.push(event));
            emit(0);
            emit(size);
        }
        let expected = [(1, 0), (1, 128), (2, 128), (2, 640)].map(|(index, bytes)| {
            OfficialPackageProgress::Retrieving {
                index,
                packages: 2,
                bytes,
                total: 640,
            }
        });
        assert_eq!(events, expected);
    }

    #[test]
    fn distribution_uses_public_snapshot_and_file_only() {
        let pin = Pin {
            repo: "fixture/public",
            commit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            sha256: "private-local-digest",
            json: b"private metadata",
        };
        let file = File {
            path: "voices/narrator/narrator-01.voice".into(),
            bytes: 10,
            sha256: "local".into(),
        };
        let url = public_url(pin, &file);
        assert_eq!(
            url,
            "https://huggingface.co/datasets/fixture/public/resolve/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/voices/narrator/narrator-01.voice"
        );
        assert!(allowed(&reqwest::Url::parse(&url).unwrap()));
        assert!(!allowed(
            &reqwest::Url::parse("https://huggingface.co.example.org/file").unwrap()
        ));
    }
}
