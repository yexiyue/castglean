//! Explicit local copies of completed clone auditions. No reference audio or project links.
use super::{JobState, StudioJob, StudioRequest, StudioState, VoiceSelection, store::Store};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
};
use tauri::Manager;

const MAX_WAV: u64 = 25 * 1024 * 1024;
const MAX_ENTRIES: usize = 100;
const MAX_TOTAL: u64 = 500 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type, PartialEq)]
pub(crate) struct CloneFavorite {
    version: u8,
    id: String,
    name: String,
    text: String,
    model: String,
    backend: String,
    device: String,
    bytes: u32,
    sha256: String,
    saved_at: f64,
}

fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn directory(root: &Path) -> Result<()> {
    fs::create_dir_all(root)?;
    ensure!(root.symlink_metadata()?.file_type().is_dir());
    Ok(())
}
fn read(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let meta = path.symlink_metadata()?;
    ensure!(meta.file_type().is_file() && meta.len() <= limit);
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(limit + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 == meta.len());
    Ok(bytes)
}
fn metadata(root: &Path, id: &str) -> Result<CloneFavorite> {
    ensure!(valid_id(id));
    let dir = root.join(id);
    ensure!(dir.symlink_metadata()?.file_type().is_dir());
    let item: CloneFavorite = serde_json::from_slice(&read(&dir.join("record.json"), 32 * 1024)?)?;
    ensure!(item.version == 1 && item.id == id && u64::from(item.bytes) <= MAX_WAV);
    let wav = dir.join("preview.wav").symlink_metadata()?;
    ensure!(wav.file_type().is_file() && wav.len() == u64::from(item.bytes));
    Ok(item)
}
fn list(root: &Path) -> Result<Vec<CloneFavorite>> {
    directory(root)?;
    let mut entries = Vec::new();
    for entry in fs::read_dir(root)? {
        let name = entry?.file_name();
        let Some(id) = name.to_str().filter(|id| valid_id(id)) else {
            continue;
        };
        entries.push(metadata(root, id)?);
        ensure!(entries.len() <= MAX_ENTRIES);
    }
    entries.sort_by(|a, b| b.saved_at.total_cmp(&a.saved_at));
    Ok(entries)
}
fn write(path: &Path, data: &[u8]) -> Result<()> {
    let mut file = fs::File::create_new(path)?;
    file.write_all(data)?;
    file.sync_all()?;
    Ok(())
}
fn persist(root: &Path, item: CloneFavorite, wav: &[u8]) -> Result<CloneFavorite> {
    ensure!(valid_id(&item.id) && wav.len() as u64 <= MAX_WAV);
    ensure!(
        item.bytes as usize == wav.len() && item.sha256 == format!("{:x}", Sha256::digest(wav))
    );
    super::waveform::extract(Cursor::new(wav)).map_err(anyhow::Error::msg)?;
    let items = list(root)?;
    if let Some(existing) = items.iter().find(|row| row.id == item.id) {
        ensure!(existing.sha256 == item.sha256 && load(root, &item.id)? == wav);
        return Ok(existing.clone());
    }
    ensure!(items.len() < MAX_ENTRIES);
    ensure!(
        items.iter().map(|row| u64::from(row.bytes)).sum::<u64>() + wav.len() as u64 <= MAX_TOTAL
    );
    let json = serde_json::to_vec(&item)?;
    ensure!(json.len() <= 32 * 1024);
    let pending = tempfile::Builder::new()
        .prefix(".adding-")
        .tempdir_in(root)?;
    write(&pending.path().join("preview.wav"), wav)?;
    write(&pending.path().join("record.json"), &json)?;
    fs::rename(pending.path(), root.join(&item.id))?;
    Ok(item)
}
fn load(root: &Path, id: &str) -> Result<Vec<u8>> {
    directory(root)?;
    let item = metadata(root, id)?;
    let bytes = read(&root.join(id).join("preview.wav"), MAX_WAV)?;
    ensure!(format!("{:x}", Sha256::digest(&bytes)) == item.sha256);
    Ok(bytes)
}
fn remove(root: &Path, id: &str) -> Result<()> {
    ensure!(valid_id(id));
    directory(root)?;
    let dir = root.join(id);
    if !dir.try_exists()? {
        return Ok(());
    }
    metadata(root, id)?;
    ensure!(fs::read_dir(&dir)?.count() == 2);
    let removed = root.join(format!(".deleting-{}", uuid::Uuid::new_v4().simple()));
    fs::rename(dir, &removed)?;
    fs::remove_file(removed.join("preview.wav"))?;
    fs::remove_file(removed.join("record.json"))?;
    fs::remove_dir(removed)?;
    Ok(())
}
fn output(job: &StudioJob) -> Result<(&str, &str), String> {
    if job.state == JobState::Succeeded
        && let StudioRequest::Audition {
            voice: VoiceSelection::Candidate { id },
            ..
        } = &job.request
        && let Some(audio) = &job.audio
    {
        return Ok((id, audio));
    }
    Err("not a completed audition".into())
}
fn public_job(state: &StudioState, job: u32) -> Result<StudioJob, String> {
    let tasks = state.tasks.lock().map_err(|_| "unavailable")?;
    tasks.require_public(job)?;
    tasks.get(job).ok_or_else(|| "unknown job".into())
}
fn snapshot(store: &Store, job: &StudioJob) -> Result<(CloneFavorite, Vec<u8>), String> {
    let (id, audio) = output(job)?;
    let name = store.imported_name(id)?.to_owned();
    let wav = store.read_media_bytes(audio)?;
    let StudioRequest::Audition {
        text,
        model,
        backend,
        device,
        ..
    } = &job.request
    else {
        return Err("unexpected job".into());
    };
    Ok((
        CloneFavorite {
            version: 1,
            id: audio.into(),
            text: text.clone(),
            name,
            model: model.clone(),
            backend: backend.clone(),
            device: format!("{device:?}"),
            bytes: wav.len() as u32,
            sha256: format!("{:x}", Sha256::digest(&wav)),
            saved_at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs() as f64,
        },
        wav,
    ))
}
async fn with_root<T: Send + 'static>(
    app: tauri::AppHandle,
    work: impl FnOnce(PathBuf) -> Result<T> + Send + 'static,
) -> Result<T, String> {
    let root = crate::storage::data(&app).join("clone-favorites-v1");
    tauri::async_runtime::spawn_blocking(move || {
        directory(&root)?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(root.join(".lock"))?;
        lock.try_lock()?;
        work(root)
    })
    .await
    .map_err(|_| "favorites unavailable")?
    .map_err(|_| "favorites unavailable".into())
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn list_clone_favorites(
    app: tauri::AppHandle,
) -> Result<Vec<CloneFavorite>, String> {
    with_root(app, |root| list(&root)).await
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn save_clone_favorite(
    app: tauri::AppHandle,
    job: u32,
) -> Result<CloneFavorite, String> {
    let handle = app.clone();
    with_root(app, move |root| {
        let state = handle.state::<StudioState>();
        let job = public_job(&state, job).map_err(anyhow::Error::msg)?;
        let (item, wav) = {
            let store = state
                .store
                .lock()
                .map_err(|_| anyhow::anyhow!("unavailable"))?;
            snapshot(&store, &job).map_err(anyhow::Error::msg)?
        };
        persist(&root, item, &wav)
    })
    .await
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn play_clone_favorite(
    app: tauri::AppHandle,
    id: String,
) -> Result<String, String> {
    let wav = with_root(app.clone(), move |root| load(&root, &id)).await?;
    super::preview_audio(app, wav).await
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn delete_clone_favorite(app: tauri::AppHandle, id: String) -> Result<(), String> {
    with_root(app, move |root| remove(&root, &id)).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn mark_clone_preview_played(
    state: tauri::State<'_, StudioState>,
    job: u32,
) -> Result<(), String> {
    let result = public_job(&state, job)?;
    let (id, audio) = output(&result)?;
    state
        .store
        .lock()
        .map_err(|_| "unavailable")?
        .mark_played(id, audio)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> (CloneFavorite, Vec<u8>) {
        let wav =
            super::super::editing::encode(16000, 1, vec![500_i16; 16000].into_iter()).unwrap();
        (
            CloneFavorite {
                version: 1,
                id: uuid::Uuid::new_v4().simple().to_string(),
                name: "sample".into(),
                text: "example".into(),
                model: "example".into(),
                backend: "qwen".into(),
                device: "Cpu".into(),
                bytes: wav.len() as u32,
                sha256: format!("{:x}", Sha256::digest(&wav)),
                saved_at: 1.0,
            },
            wav,
        )
    }
    #[test]
    fn favorite_reopens_and_removes_only_selected_audio() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (first, wav) = sample();
        let (second, _) = sample();
        for row in [&first, &first, &second] {
            persist(root, row.clone(), &wav).unwrap();
        }
        assert_eq!(list(root).unwrap().len(), 2);
        assert_eq!(load(root, &first.id).unwrap(), wav);
        assert!(remove(root, "../other").is_err());
        remove(root, &first.id).unwrap();
        remove(root, &first.id).unwrap();
        assert_eq!(list(root).unwrap(), vec![second]);
    }
    #[test]
    fn invalid_media_and_damaged_copy_fail_closed() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (item, wav) = sample();
        assert!(persist(root, item.clone(), b"bad").is_err());
        assert!(list(root).unwrap().is_empty());
        persist(root, item.clone(), &wav).unwrap();
        fs::write(root.join(&item.id).join("preview.wav"), vec![0; wav.len()]).unwrap();
        assert!(load(root, &item.id).is_err());
        assert!(persist(root, item.clone(), &wav).is_err());
        remove(root, &item.id).unwrap();
    }
}
