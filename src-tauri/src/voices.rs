//! 音色资产与搬运域。模型对象、工程角色和 ZIP 布局不进入本域契约。
pub(crate) mod analysis;
mod casting;
pub(crate) mod commands;
mod edits;
pub(crate) mod events;
mod library;
pub(crate) mod official;
pub(crate) mod studio;
pub(crate) use studio::versions;
mod transfers;

pub(crate) use casting::{
    CastingReference, CloneModel, VoiceGender, casting_references, supports_duration,
    supports_reference,
};
pub(crate) use events::*;
pub(crate) use official::{OfficialVoice, available_catalog};
use std::{path::PathBuf, sync::Mutex};
use talechime::VoiceLibrary;
use tauri::Manager;

/// The SDK takes a non-waiting file lock even for reads. The host and engine
/// open separate handles to one process-wide library. Guard only synchronous
/// library access, never model loading, inference, or an await.
pub(crate) fn lock_catalog() -> std::sync::MutexGuard<'static, ()> {
    static READS: Mutex<()> = Mutex::new(());
    READS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub(crate) struct VoiceState {
    library: VoiceLibrary,
    analysis: analysis::Store,
    official_download: official::Download,
    // Local session only. Never imported from a voice package or restored on restart.
    permissions: Mutex<std::collections::BTreeMap<String, (String, PersonalCasting)>>,
    /// Serializes binding validation/publication with library deletion.
    pub(crate) binding_changes: tokio::sync::Mutex<()>,
    transfers: Mutex<transfers::Transfers>,
    edits: Mutex<edits::EditReceipts>,
}
impl VoiceState {
    pub(crate) fn active_transfers(&self) -> Result<u32, String> {
        let transfers = self
            .transfers
            .lock()
            .map_err(|_| "voice task lock unavailable")?;
        Ok(transfers
            .snapshots()
            .iter()
            .filter(|task| {
                matches!(
                    task.state,
                    VoiceTaskState::Running | VoiceTaskState::Cancelling
                )
            })
            .count() as u32)
    }
    pub(crate) async fn reference(
        app: &tauri::AppHandle,
        id: &str,
    ) -> Option<talechime::VoiceAsset> {
        let app = app.clone();
        let id = id.to_owned();
        tauri::async_runtime::spawn_blocking(move || {
            let state = app.state::<VoiceState>();
            let _read = lock_catalog();
            let asset = state.library.get(&id).ok()?;
            (!asset.transcript().trim().is_empty()).then_some(asset)
        })
        .await
        .ok()
        .flatten()
    }
    #[cfg(test)]
    fn new(root: PathBuf) -> Result<Self, VoiceError> {
        let cache = root.with_file_name("test-voice-analysis");
        Self::with_cache(root, cache)
    }
    fn with_cache(root: PathBuf, cache: PathBuf) -> Result<Self, VoiceError> {
        Ok(Self {
            official_download: Default::default(),
            analysis: analysis::Store::new(cache),
            library: VoiceLibrary::open(root).map_err(VoiceError::from)?,
            permissions: Default::default(),
            binding_changes: tokio::sync::Mutex::new(()),
            transfers: Mutex::new(transfers::Transfers::default()),
            edits: Mutex::new(edits::EditReceipts::default()),
        })
    }
}

pub(crate) fn init(app: &tauri::AppHandle) -> Result<(), tauri::Error> {
    let root = crate::storage::data(app).join(talechime::VOICE_LIBRARY_DIR);
    let state = VoiceState::with_cache(root, crate::storage::cache(app).join("voice-analysis-v2"))
        .map_err(|_| {
            tauri::Error::Io(std::io::Error::other("voice library initialization failed"))
        })?;
    let library = state.library.clone();
    tauri::async_runtime::spawn_blocking(move || versions::recover_snapshots(library));
    app.manage(state);
    studio::StudioState::init(app)
        .map_err(|e| tauri::Error::Io(std::io::Error::other(e.to_string())))?;
    Ok(())
}
