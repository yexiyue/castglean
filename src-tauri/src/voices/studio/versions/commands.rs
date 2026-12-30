use super::*;
use crate::{
    voice_binding::{self, VoiceRef},
    voices::{VoiceState, official, studio::StudioState},
};
use talechime::VoiceLibrary;
use tauri::Manager;

fn anchor(app: &tauri::AppHandle, state: &VoiceState, id: &str) -> Result<VoiceAsset, String> {
    let a = state.library.get(id).map_err(|_| MISSING)?;
    let reserved = official::reserved_fingerprints(app).map_err(|_| MISSING)?;
    if !personal(&a, &reserved) {
        return Err(PROTECTED.into());
    }
    Ok(a)
}

pub(super) fn personal(a: &VoiceAsset, reserved: &std::collections::HashSet<String>) -> bool {
    matches!(a.source(), talechime::VoiceSource::Imported)
        && !a.transcript().trim().is_empty()
        && !reserved.contains(a.fingerprint())
}
pub(in crate::voices::studio) async fn with_set<T: Send + 'static>(
    app: tauri::AppHandle,
    id: String,
    f: impl FnOnce(&VoiceLibrary, ReferenceSet) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let voices = app.state::<VoiceState>();
        let _guard = crate::voices::lock_catalog();
        let voice = anchor(&app, &voices, &id)?;
        f(&voices.library, disk::read(&voices.library, &voice)?.set)
    })
    .await
    .map_err(|_| MISSING)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn reference_set(
    app: tauri::AppHandle,
    id: String,
) -> Result<ReferenceSet, String> {
    with_set(app, id, |_, set| Ok(set)).await
}

async fn in_use(app: &tauri::AppHandle, id: &str, version: &str) -> Result<bool, String> {
    let db = app.state::<sea_orm::DatabaseConnection>();
    let voice = VoiceRef::Library { id: id.to_owned() };
    let refs = voice_binding::references_with_titles(db.inner(), &voice)
        .await
        .map_err(|_| MISSING)?;
    let mut checked = std::collections::HashSet::new();
    for r in refs {
        if !checked.insert(r.project_id.clone()) {
            continue;
        }
        for b in voice_binding::project_bindings(db.inner(), &r.project_id)
            .await
            .map_err(|_| MISSING)?
        {
            if b.voice.as_ref() == Some(&voice)
                && b.clone_route
                    .and_then(|c| c.versions)
                    .is_some_and(|v| v.uses(version))
            {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn edit_reference_set(
    app: tauri::AppHandle,
    id: String,
    expected: u32,
    key: String,
    edit: ReferenceEdit,
) -> Result<ReferenceSet, String> {
    let state = app.state::<VoiceState>();
    let _guard = state.binding_changes.lock().await;
    if let ReferenceEdit::Delete { version } = &edit
        && in_use(&app, &id, version).await?
    {
        return Err("referenced".into());
    }
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let voices = handle.state::<VoiceState>();
        let _catalog = crate::voices::lock_catalog();
        let voice = anchor(&handle, &voices, &id)?;
        let (set, written) = disk::update(&voices.library, &voice, expected, &key, &edit, || {
            evidence_for(&handle, &voices, &id, &edit)
        })?;
        if written && let ReferenceEdit::Add { parent, .. } = edit {
            record_addition(&handle, &voices, &id, &set, parent.is_some());
        }
        Ok(set)
    })
    .await
    .map_err(|_| MISSING)?
}

fn evidence_for(
    handle: &tauri::AppHandle,
    voices: &VoiceState,
    id: &str,
    edit: &ReferenceEdit,
) -> Result<Option<Evidence>, String> {
    let studio = handle.state::<StudioState>();
    let candidate = match edit {
        ReferenceEdit::Add { candidate, .. } | ReferenceEdit::Confirm { candidate, .. } => {
            candidate
        }
        ReferenceEdit::Delete { .. } => {
            let playback = studio.store.lock().map_err(|_| BUSY)?.asset_busy(id);
            if studio.active() || playback || voices.transfers.lock().map_err(|_| BUSY)?.occupied()
            {
                return Err(BUSY.into());
            }
            return Ok(None);
        }
        _ => return Ok(None),
    };
    let reserved = official::reserved_fingerprints(handle).map_err(|_| MISSING)?;
    let store = studio.store.lock().map_err(|_| BUSY)?;
    let reference = store.reference(candidate)?;
    if !personal(reference.asset(), &reserved)
        || (matches!(edit, ReferenceEdit::Add { .. }) && store.already_saved(candidate))
    {
        return Err(PROTECTED.into());
    }
    let source = match store.provenance(candidate).map(|p| p.input) {
        Some(super::super::store::Input::Mic) => "mic",
        Some(super::super::store::Input::System) => "system",
        Some(super::super::store::Input::File) => "file",
        None => "saved",
    };
    Ok(Some(Evidence {
        candidate: reference,
        heard: store.save_path(candidate) == "previewed",
        source,
    }))
}

fn record_addition(
    handle: &tauri::AppHandle,
    voices: &VoiceState,
    id: &str,
    set: &ReferenceSet,
    replaced: bool,
) {
    if let Some(row) = set.versions.last() {
        crate::telemetry::cloning::version(handle, id, &row.id);
    }
    let (event, properties) = addition(voices, id, set, replaced);
    crate::telemetry::capture_analytics(handle, event, properties);
}

pub(super) fn addition(
    voices: &VoiceState,
    id: &str,
    set: &ReferenceSet,
    replaced: bool,
) -> (&'static str, serde_json::Value) {
    if let Ok(mut grants) = voices.permissions.lock() {
        grants.remove(id);
    }
    let bucket = match set.versions.len() {
        1 => "1",
        2 => "2",
        3..=5 => "3_5",
        _ => "6_plus",
    };
    let event = if replaced {
        "voice_reference_replaced"
    } else {
        "voice_reference_added"
    };
    (
        event,
        serde_json::json!({
            "clone_schema":1,
            "reference_count_bucket":bucket,
            "emotion_mapped":!set.mappings.is_empty()
        }),
    )
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn preview_reference_version(
    app: tauri::AppHandle,
    id: String,
    version: String,
) -> Result<String, String> {
    let handle = app.clone();
    with_set(app, id.clone(), move |lib, set| {
        set.active(&version)?;
        let clip = load(lib, &id, &version)?;
        let state = handle.state::<StudioState>();
        let mut store = state.store.lock().map_err(|_| BUSY)?;
        let token = store.audio(clip.wav(), Some(id))?;
        store.media.get_mut(&token).ok_or(MISSING)?.retained = false;
        Ok(token)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn prepare_reference_version(
    app: tauri::AppHandle,
    id: String,
    version: String,
) -> Result<String, String> {
    let handle = app.clone();
    with_set(app, id.clone(), move |lib, set| {
        let row = set.active(&version)?;
        let clip = load(lib, &id, &version)?;
        let state = handle.state::<StudioState>();
        let mut store = state.store.lock().map_err(|_| BUSY)?;
        let candidate = VoiceCandidate::new(
            &format!("review-{}", uuid::Uuid::new_v4().simple()),
            &row.label,
            clip.wav().to_vec(),
            &row.transcript,
            clip.asset().description(),
            talechime::VoiceSource::Imported,
        )
        .map_err(|_| MISSING)?;
        Ok(store.add(candidate)?.id)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn export_reference_version(
    app: tauri::AppHandle,
    id: String,
    version: String,
) -> Result<Option<u32>, String> {
    let (library, key) = with_set(app.clone(), id.clone(), move |lib, set| {
        set.active(&version)?;
        disk::location(lib, &id, &version)
    })
    .await?;
    crate::voices::commands::export_from(app, vec![key], library)
        .await
        .map_err(|_| MISSING.into())
}

pub(crate) async fn freeze_for_binding(
    app: tauri::AppHandle,
    asset: VoiceAsset,
    expected: Option<u32>,
    emotions: bool,
    backend: String,
    model: String,
) -> Result<Option<FrozenVersions>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<VoiceState>();
        let _guard = crate::voices::lock_catalog();
        let set = disk::read(&state.library, &asset)?.set;
        // An unversioned confirmation only describes the original recording.
        if expected.unwrap_or(0) != set.revision {
            return Err(CONFLICT.into());
        }
        if set.revision == 0 {
            if emotions {
                return Err(PROTECTED.into());
            }
            return Ok(None);
        }
        anchor(&app, &state, asset.id())?;
        let frozen = set.freeze(emotions);
        if emotions && frozen.mappings.is_empty() {
            return Err(PROTECTED.into());
        }
        for version in std::iter::once(&frozen.default_version)
            .chain(frozen.mappings.iter().map(|m| &m.version))
        {
            let row = set.active(version)?;
            if !crate::voices::supports_duration(&backend, &model, row.duration)
                || (emotions && !row.confirmed)
            {
                return Err(PROTECTED.into());
            }
        }
        Ok(Some(frozen))
    })
    .await
    .map_err(|_| MISSING)?
}

pub(crate) fn recover_snapshots(library: VoiceLibrary) {
    if !library
        .root()
        .with_file_name("clone-references-v1")
        .is_dir()
    {
        return;
    }
    if let Ok(inventory) = library.inventory() {
        for asset in inventory.assets {
            disk::recover(&library, &asset)
        }
    }
}
