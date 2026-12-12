//! Local TTS preference evidence and device-aware recommendations.
pub(crate) mod policy;
pub(crate) mod store;

pub(crate) use policy::{
    Language, Observations, Purpose, chapter_language, model_priority, priority_rank, quality_band,
    revision, synthesis_device, target_key, verified,
};
pub(crate) use store::{Artifact, Rating, SCHEMA, Sample, adoption, rate, rating, sample};

#[derive(Clone, serde::Serialize, specta::Type, tauri_specta::Event)]
pub(crate) struct TtsPreferencesChanged;

pub(crate) fn preferences_changed(app: &tauri::AppHandle) {
    use tauri_specta::Event;
    let _ = TtsPreferencesChanged.emit(app);
}
