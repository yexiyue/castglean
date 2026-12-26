//! Local TTS preference evidence and device-aware recommendations.
pub(crate) mod cloning;
pub(crate) mod hardware;
mod observations;
pub(crate) mod order;
pub(crate) mod policy;
pub(crate) mod preference;
pub(crate) mod store;

pub(crate) use observations::Observations;
pub(crate) use policy::{
    Language, Purpose, chapter_language, model_priority, preferred_device, priority_rank, revision,
    synthesis_device, target_key, verified,
};
pub(crate) use store::{Artifact, Rating, SCHEMA, Sample, adoption, rate, rating, sample};

#[derive(Clone, serde::Serialize, specta::Type, tauri_specta::Event)]
pub(crate) struct TtsPreferencesChanged;

pub(crate) fn preferences_changed(app: &tauri::AppHandle) {
    use tauri_specta::Event;
    let _ = TtsPreferencesChanged.emit(app);
}

#[cfg(test)]
mod test_support {
    use crate::engine::{self, InferenceDevice, ModelEntry, ResourceState};
    pub(super) fn model(backend: &str, model: &str, resource: ResourceState) -> ModelEntry {
        ModelEntry {
            purpose: crate::engine::ModelPurpose::Speech,
            technical_spec: None,
            design: None,
            backend: backend.into(),
            model: model.into(),
            name: model.into(),
            compiled_devices: vec![InferenceDevice::Cpu, InferenceDevice::Metal],
            available_devices: vec![InferenceDevice::Cpu],
            voice_catalog: vec![],
            default_voice: String::new(),
            capabilities: engine::ModelCapabilities {
                preset: true,
                reference_cloning: false,
                narration_style: false,
                style: false,
            },
            style_spec: None,
            voices: 0,
            resource,
            unavailable_reason: None,
        }
    }
}
