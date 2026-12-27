//! Official releases are selected at build time. IPC accepts only catalog IDs.
mod catalog;
mod download;
mod import;
mod installation;
mod previous;
pub(super) use previous::description;
#[cfg(test)]
mod tests;

use super::{VoiceFileSelection, VoiceState};
use catalog::{Pin, Snapshot};
pub(super) use download::Download;
pub(super) use import::VerifiedPackages;
use serde::Serialize;
use tauri::Manager;

#[tauri::command]
#[specta::specta]
pub(crate) fn cancel_official_voice_download(
    app: tauri::AppHandle,
    request: String,
) -> Result<(), String> {
    app.state::<VoiceState>()
        .official_download
        .cancel(request.parse().map_err(|_| INVALID)?)
}

// Byte-identical to the anonymously verified Dataset commit. Set to None to withdraw.
static RELEASE: Option<Pin> = Some(Pin {
    repo: "yexiyue/castglean-voices",
    commit: "a0005566eba44b1deed1b323521903eb746f6ef7",
    sha256: "c00a91b7b92e0f881b0650e968db224ff1331689ff314fcdfa9278b9a44621e2",
    json: include_bytes!("official/catalog.json"),
});
const UNPUBLISHED: &str = "official_unpublished";
const INVALID: &str = "official_invalid";
const IO: &str = "official_io";

#[derive(Serialize, specta::Type)]
pub(crate) struct OfficialCatalog {
    pub release: String,
    pub voices: Vec<OfficialVoice>,
}

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub(crate) struct OfficialVoice {
    pub id: String,
    pub name: String,
    pub group: String,
    pub gender: Option<super::VoiceGender>,
    pub description: String,
    pub analysis: Option<super::analysis::VoiceAnalysis>,
    pub terms: String,
    pub attribution: String,
    pub models: Vec<String>,
    pub preview_model: String,
    pub bytes: u32,
    pub installed: bool,
    pub local_id: Option<String>,
}

fn compatible<T: std::str::FromStr + Ord>(current: &T, minimum: &str) -> Result<bool, String> {
    Ok(current >= &minimum.parse::<T>().map_err(|_| INVALID)?)
}

fn snapshot(app: &tauri::AppHandle) -> Result<Snapshot, String> {
    let pin = RELEASE.ok_or(UNPUBLISHED)?;
    let snapshot = pin.load()?;
    let current = &app.package_info().version;
    if !compatible(current, &snapshot.min_client)? {
        return Err(INVALID.into());
    }
    Ok(snapshot)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn official_voice_catalog(
    app: tauri::AppHandle,
) -> Result<Option<OfficialCatalog>, String> {
    available_catalog(app).await
}

pub(crate) async fn available_catalog(
    app: tauri::AppHandle,
) -> Result<Option<OfficialCatalog>, String> {
    if RELEASE.is_none() {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let catalog = snapshot(&app)?;
        catalog
            .project(&app.state::<VoiceState>(), &crate::storage::data(&app))
            .map(Some)
    })
    .await
    .map_err(|_| IO)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn official_voice_preview(
    app: tauri::AppHandle,
    id: String,
) -> Result<String, String> {
    let catalog = snapshot(&app)?;
    let voice = catalog.find(&id)?;
    let cache = download::Cache::new(&app, catalog.pin);
    let (_, bytes) = cache.fetch(&voice.files.preview, |_| {}).await?;
    crate::voices::studio::preview_audio(app, bytes).await
}

/// One request-scoped channel. Retrieval includes verified cache hits, never a wire-rate estimate.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, specta::Type)]
#[serde(tag = "stage", rename_all = "snake_case")]
pub(crate) enum OfficialPackageProgress {
    Retrieving {
        index: u32,
        packages: u32,
        bytes: u32,
        total: u32,
    },
    Verifying {
        checked: u32,
        packages: u32,
    },
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn official_voice_packages(
    app: tauri::AppHandle,
    ids: Vec<String>,
    request: String,
    progress: tauri::ipc::Channel<OfficialPackageProgress>,
) -> Result<VoiceFileSelection, String> {
    let catalog = snapshot(&app)?;
    let voices = catalog.select(&ids)?;
    let state = app.state::<VoiceState>();
    let guard = state
        .official_download
        .start(request.parse().map_err(|_| INVALID)?)?;
    let cache = download::Cache::new(&app, catalog.pin);
    let mut paths = Vec::with_capacity(voices.len());
    // Checked catalog: at most 32 packages of at most 16 MiB each.
    let packages = voices.len() as u32;
    let total = voices.iter().map(|voice| voice.files.package.bytes).sum();
    let mut offset = 0;
    for (index, voice) in voices.into_iter().enumerate() {
        let file = &voice.files.package;
        let mut report = download::reporter(
            index as u32 + 1,
            packages,
            offset,
            file.bytes,
            total,
            |event| {
                let _ = progress.send(event);
            },
        );
        report(0);
        let (path, _) = tokio::select! {
            biased;
            _ = guard.token.cancelled() => return Err("official_cancelled".into()),
            result = cache.fetch(file, report) => result?,
        };
        offset += file.bytes;
        paths.push(path);
    }
    let app = app.clone();
    let cancel = guard.token.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<VoiceState>();
        let _ = progress.send(OfficialPackageProgress::Verifying {
            checked: 0,
            packages,
        });
        for (index, (voice, path)) in catalog.select(&ids)?.into_iter().zip(&paths).enumerate() {
            if cancel.is_cancelled() {
                return Err("official_cancelled".into());
            }
            voice.inspect(&state.library, path)?;
            let _ = progress.send(OfficialPackageProgress::Verifying {
                checked: index as u32 + 1,
                packages,
            });
        }
        if cancel.is_cancelled() {
            return Err("official_cancelled".into());
        }
        state.select_files(paths).map_err(|_| IO.to_owned())
    })
    .await
    .map_err(|_| IO)?
}

pub(super) use installation::InstalledOfficial;

fn optional_snapshot(app: &tauri::AppHandle) -> Result<Option<Snapshot>, String> {
    RELEASE.map(|_| snapshot(app)).transpose()
}

pub(super) fn installed_references(
    app: &tauri::AppHandle,
    state: &VoiceState,
) -> Result<super::casting::ReviewedReferences, String> {
    Ok(optional_snapshot(app)?
        .map(|catalog| catalog.reviewed(state, &crate::storage::data(app)))
        .unwrap_or_default())
}

pub(super) fn installed_official(
    app: &tauri::AppHandle,
    state: &VoiceState,
) -> Result<InstalledOfficial, String> {
    Ok(optional_snapshot(app)?
        .map(|catalog| catalog.installed_official(state, &crate::storage::data(app)))
        .unwrap_or_default())
}

pub(super) fn reserved_fingerprints(
    app: &tauri::AppHandle,
) -> Result<std::collections::HashSet<String>, String> {
    Ok(optional_snapshot(app)?
        .map(|catalog| catalog.reserved_fingerprints())
        .unwrap_or_default())
}
