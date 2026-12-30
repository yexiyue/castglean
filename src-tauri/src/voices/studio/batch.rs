//! One-shot grants from native drop events. IPC never accepts filesystem paths.
use super::{StagedReferenceAudio, StudioState, reference, store::Store};
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

pub(super) const MAX_FILES: usize = 8;
pub(super) const MAX_BYTES: usize = 100 * 1024 * 1024;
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
    fn take(&self) -> Result<Vec<PathBuf>, String> {
        self.0
            .lock()
            .map_err(|_| "unavailable")?
            .take()
            .filter(|(at, _)| at.elapsed() < Duration::from_secs(5))
            .map(|(_, paths)| paths)
            .ok_or_else(|| "expired".into())
    }
}

// The slot covers the picker as well as decoding. A late cancel cannot
// interrupt a different drop, even when the original caller has gone away.
struct Import {
    key: uuid::Uuid,
    cancelled: AtomicBool,
}
#[derive(Default)]
pub(super) struct Imports(Mutex<std::sync::Weak<Import>>);
impl Imports {
    fn begin(&self, key: &str) -> Result<Arc<Import>, String> {
        let key = uuid::Uuid::parse_str(key).map_err(|_| "invalid_import")?;
        let mut slot = self.0.lock().map_err(|_| "unavailable")?;
        if slot.upgrade().is_some() {
            return Err("import_busy".into());
        }
        let task = Arc::new(Import {
            key,
            cancelled: AtomicBool::new(false),
        });
        *slot = Arc::downgrade(&task);
        Ok(task)
    }
    fn cancel(&self, key: &str) {
        if let Ok(key) = uuid::Uuid::parse_str(key)
            && let Ok(slot) = self.0.lock()
            && let Some(current) = slot.upgrade()
            && current.key == key
        {
            current.cancelled.store(true, Ordering::Release);
        }
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) fn cancel_voice_reference_import(app: tauri::AppHandle, key: String) {
    app.state::<Imports>().cancel(&key);
}

#[derive(serde::Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum ImportResult {
    Ready { clip: StagedReferenceAudio },
    Failed { file_name: String, limit: bool },
    Cancelled { file_name: String },
}

fn stage(
    store: &Mutex<Store>,
    paths: Vec<PathBuf>,
    cancel: &AtomicBool,
) -> Result<Vec<ImportResult>, String> {
    if paths.len() > MAX_FILES {
        return Err("batch_limit".into());
    }
    let mut remaining = MAX_BYTES;
    let mut items: Vec<_> = paths
        .into_iter()
        .map(|path| {
            let name = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("reference")
                .to_owned();
            if cancel.load(Ordering::Acquire) {
                return ImportResult::Cancelled { file_name: name };
            }
            match freeze(&path, store, &mut remaining, cancel) {
                Ok((audio, duration)) => ImportResult::Ready {
                    clip: StagedReferenceAudio {
                        file_name: name,
                        audio,
                        duration,
                    },
                },
                Err(limit) => ImportResult::Failed {
                    file_name: name,
                    limit,
                },
            }
        })
        .collect();
    if cancel.load(Ordering::Acquire) {
        discard_batch(store, &mut items)?;
    }
    Ok(items)
}
fn discard_batch(store: &Mutex<Store>, items: &mut [ImportResult]) -> Result<(), String> {
    let mut store = store.lock().map_err(|_| "unavailable")?;
    for item in items {
        let name = match item {
            ImportResult::Ready { clip } => {
                store.release_media(&clip.audio)?;
                std::mem::take(&mut clip.file_name)
            }
            ImportResult::Failed { file_name, .. } => std::mem::take(file_name),
            ImportResult::Cancelled { .. } => continue,
        };
        *item = ImportResult::Cancelled { file_name: name };
    }
    Ok(())
}
fn freeze(
    path: &Path,
    store: &Mutex<Store>,
    remaining: &mut usize,
    cancel: &AtomicBool,
) -> Result<(String, f64), bool> {
    let metadata = path.symlink_metadata().map_err(|_| false)?;
    if !metadata.is_file() {
        return Err(false);
    }
    if metadata.len() > reference::MAX_BYTES as u64 || metadata.len() > *remaining as u64 {
        return Err(true);
    }
    let (wav, input_len) = reference::read_bounded(path, "limit", *remaining, Some(cancel))
        .map_err(|e| e == "limit" || e.contains("exceeds"))?;
    let size = wav.len().max(input_len);
    if size > *remaining {
        return Err(true);
    }
    let duration = reference::import_duration(&wav, cancel).map_err(|e| e.contains("exceeds"))?;
    if cancel.load(Ordering::Acquire) {
        return Err(false);
    }
    let audio = store
        .lock()
        .map_err(|_| false)?
        .stage(
            &wav,
            super::store::Provenance {
                input: super::store::Input::File,
                processed: false,
            },
        )
        .map_err(|e| e.contains("budget"))?;
    *remaining -= size;
    Ok((audio, duration))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn pick_voice_reference_audio(
    app: tauri::AppHandle,
    dropped: bool,
    key: String,
) -> Result<Vec<ImportResult>, String> {
    let task = app.state::<Imports>().begin(&key)?;
    tauri::async_runtime::spawn_blocking(move || {
        let paths = if dropped {
            app.state::<Dropped>().take()?
        } else {
            let window = app.get_webview_window("main").ok_or("unavailable")?;
            let Some(files) = app
                .dialog()
                .file()
                .set_parent(&window)
                .add_filter("Audio", &["wav", "mp3", "m4a", "aac", "flac", "ogg"])
                .blocking_pick_files()
            else {
                return Ok(Vec::new());
            };
            files
                .into_iter()
                .map(|f| f.into_path().map_err(|_| "unavailable"))
                .collect::<Result<Vec<_>, _>>()?
        };
        stage(&app.state::<StudioState>().store, paths, &task.cancelled)
    })
    .await
    .map_err(|_| "unavailable")?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mixed_inputs_freeze_only_valid_copies() {
        let dir = tempfile::tempdir().unwrap();
        let store = Mutex::new(Store::new(dir.path().into()).unwrap());
        let good = dir.path().join("good.wav");
        let bad = dir.path().join("bad.wav");
        let big = dir.path().join("big.wav");
        let original = super::super::editing::encode(
            16000,
            1,
            [1000i16, -1000].into_iter().cycle().take(32000),
        )
        .unwrap();
        std::fs::write(&good, &original).unwrap();
        std::fs::write(&bad, b"damaged").unwrap();
        std::fs::File::create(&big)
            .unwrap()
            .set_len(26 * 1024 * 1024)
            .unwrap();
        let drop = Dropped::default();
        drop.remember(&[bad, big, good.clone()]);
        let items = stage(&store, drop.take().unwrap(), &AtomicBool::new(false)).unwrap();
        assert!(drop.take().is_err());
        assert!(matches!(
            items[0],
            ImportResult::Failed { limit: false, .. }
        ));
        assert!(matches!(items[1], ImportResult::Failed { limit: true, .. }));
        let ImportResult::Ready { clip } = &items[2] else {
            panic!("missing staged copy")
        };
        std::fs::write(&good, b"changed").unwrap();
        assert_eq!(
            store.lock().unwrap().read_media_bytes(&clip.audio).unwrap(),
            original
        );
        assert!(stage(&store, vec![good; 9], &AtomicBool::new(false)).is_err());
        assert_eq!(store.lock().unwrap().media.len(), 1);
    }

    #[test]
    fn job_scope_cancel_and_recovery_do_not_touch_older_media_or_external_files() {
        let jobs = Imports::default();
        let key = uuid::Uuid::new_v4().to_string();
        let other = uuid::Uuid::new_v4().to_string();
        let job = jobs.begin(&key).unwrap();
        assert!(jobs.begin(&other).is_err());
        jobs.cancel(&other);
        let root = tempfile::tempdir().unwrap();
        let store = Mutex::new(Store::new(root.path().into()).unwrap());
        let src = root.path().join("a.wav");
        let bytes =
            super::super::editing::encode(16000, 1, std::iter::repeat_n(200i16, 4000)).unwrap();
        std::fs::write(&src, &bytes).unwrap();
        let start = || stage(&store, vec![src.clone()], &job.cancelled).unwrap();
        let prior = start();
        let ImportResult::Ready { clip } = &prior[0] else {
            panic!("failed to import")
        };
        let mut staged = start();
        jobs.cancel(&key);
        discard_batch(&store, &mut staged).unwrap();
        for batch in [staged, start()] {
            assert!(matches!(batch[0], ImportResult::Cancelled { .. }));
        }
        assert_eq!(store.lock().unwrap().media.len(), 1);
        assert_eq!(
            store.lock().unwrap().read_media_bytes(&clip.audio).unwrap(),
            bytes
        );
        assert_eq!(std::fs::read(&src).unwrap(), bytes);
        drop(job);
        let next = jobs.begin(&other).unwrap();
        jobs.cancel(&key);
        assert!(!next.cancelled.load(Ordering::Acquire));
    }

    #[test]
    fn bounded_input_rejects_decoded_expansion_and_expired_grants() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sample.wav");
        let wav =
            super::super::editing::encode(16000, 1, std::iter::repeat_n(400i16, 8000)).unwrap();
        std::fs::write(&path, &wav).unwrap();
        let cancel = AtomicBool::new(false);
        assert!(reference::read_bounded(&path, "limit", wav.len() - 1, Some(&cancel)).is_err());
        assert!(reference::read_bounded(&path, "limit", wav.len(), Some(&cancel)).is_ok());
        // 8-bit source fits the input budget, but not the 16-bit processing budget.
        let mut writer = hound::WavWriter::create(
            &path,
            hound::WavSpec {
                sample_rate: 16000,
                channels: 1,
                bits_per_sample: 8,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        for _ in 0..8000 {
            writer.write_sample(1i8).unwrap();
        }
        writer.finalize().unwrap();
        assert!(
            reference::read_bounded(&path, "limit", 9000, Some(&cancel))
                .unwrap_err()
                .contains("exceeds")
        );
        let mut damaged = wav.clone();
        damaged.truncate(wav.len() - 8);
        assert!(reference::import_duration(&damaged, &cancel).is_err());
        cancel.store(true, Ordering::Release);
        assert!(reference::import_duration(&wav, &cancel).is_err());
        let dropped = Dropped::default();
        *dropped.0.lock().unwrap() = Some((Instant::now() - Duration::from_secs(6), vec![path]));
        assert!(dropped.take().is_err());
    }
}
