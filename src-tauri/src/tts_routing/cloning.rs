//! Choose a model only for a new reference audition or an unbound role.
//! A stored binding and an approved audition always keep their exact route.
use super::policy::MEASURED_VOXCPM as VOXCPM_Q8_REVISION;
use super::{policy, priority_rank};
use crate::{
    app_state::speech::{SpeechModelKey, SpeechPreference, SpeechPreferences},
    engine::{self, InferenceDevice, ModelEntry, ResourceState},
    voices,
};
use std::collections::BTreeMap;
use tauri::Manager;

const BASE: &str =
    "backend-owned-text-v2:fd4b254389122332181a7c3db7f27e918eec64e3:official-backend-text-v3";

// Pinned compatibility runs, never a listening score. See pilot-screening.md.
// Both paths passed the same-script comparison. The former also ran both
// chapters. The latter is the lighter of these two verified Metal paths.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Coverage {
    Chapters,
    Probes,
    Unknown,
}

fn coverage(backend: &str, model: &str, revision: &str, device: InferenceDevice) -> Coverage {
    match (backend, model, revision, device) {
        ("qwen", "1.7b-base", BASE, InferenceDevice::Metal) => Coverage::Chapters,
        ("voxcpm", "2b-q8_0", VOXCPM_Q8_REVISION, InferenceDevice::Metal) => Coverage::Probes,
        _ => Coverage::Unknown,
    }
}

pub(crate) fn evidence(
    backend: &str,
    model: &str,
    revision: &str,
    device: InferenceDevice,
) -> policy::CompatibilityEvidence {
    match coverage(backend, model, revision, device) {
        Coverage::Unknown => policy::CompatibilityEvidence::Standard,
        _ => policy::CompatibilityEvidence::Expressive,
    }
}

fn rank<'a>(
    preferences: &SpeechPreferences,
    backend: &'a str,
    model: &'a str,
    revision: &str,
    device: InferenceDevice,
) -> (u32, u8, &'a str, &'a str) {
    let speed = preferences.preference == Some(SpeechPreference::Speed);
    let tier = match coverage(backend, model, revision, device) {
        Coverage::Chapters => u8::from(speed),
        Coverage::Probes => u8::from(!speed),
        Coverage::Unknown => 2,
    };
    (
        priority_rank(&preferences.model_priority, backend, model),
        tier,
        backend,
        model,
    )
}

/// Resolve model preference once, independently of how many voices are available.
pub(crate) fn order_models(models: &mut [voices::CloneModel], preferences: &SpeechPreferences) {
    models.sort_by(|a, b| {
        rank(preferences, &a.backend, &a.model, &a.revision, a.device).cmp(&rank(
            preferences,
            &b.backend,
            &b.model,
            &b.revision,
            b.device,
        ))
    });
}

#[derive(Default)]
pub(crate) struct ClonePolicy {
    preferences: SpeechPreferences,
    memory: Option<u64>,
    revisions: BTreeMap<(String, String), String>,
    references: BTreeMap<String, f64>,
}

impl ClonePolicy {
    #[cfg(test)]
    pub(crate) fn fixture(models: &[ModelEntry], id: &str) -> Self {
        Self {
            memory: Some(16 << 30),
            revisions: models
                .iter()
                .map(|e| ((e.backend.clone(), e.model.clone()), "fixture".into()))
                .collect(),
            references: [(id.to_owned(), 4.0)].into(),
            ..Default::default()
        }
    }

    async fn read(app: &tauri::AppHandle, models: &[ModelEntry]) -> Self {
        let memory = policy::available_ram().await;
        let registry = app.state::<engine::EngineState>().registry().ok();
        let revisions = models
            .iter()
            .filter(|entry| entry.capabilities.reference_cloning)
            .filter_map(|entry| {
                let rev = engine::catalog::text_revision(
                    registry.as_ref()?,
                    &entry.backend,
                    &entry.model,
                )?;
                Some(((entry.backend.clone(), entry.model.clone()), rev))
            })
            .collect();
        Self {
            memory,
            preferences: policy::preferences(app),
            revisions,
            ..Self::default()
        }
    }

    pub(crate) async fn for_library(
        app: &tauri::AppHandle,
        models: &[ModelEntry],
    ) -> Result<Self, ()> {
        let mut policy = Self::read(app, models).await;
        let app = app.clone();
        policy.references = tauri::async_runtime::spawn_blocking(move || {
            let inventory = app
                .state::<voices::VoiceState>()
                .catalog_voices()
                .map_err(|_| ())?;
            Ok::<_, ()>(
                inventory
                    .into_iter()
                    .filter(|voice| !voice.transcript().trim().is_empty())
                    .map(|voice| (voice.id().to_owned(), voice.duration_seconds()))
                    .collect(),
            )
        })
        .await
        .map_err(|_| ())??;
        Ok(policy)
    }

    pub(crate) fn library<'a>(
        &self,
        models: &'a [ModelEntry],
        id: &str,
        allow_missing: bool,
    ) -> Option<&'a ModelEntry> {
        self.choose(models, *self.references.get(id)?, allow_missing)
    }

    fn choose<'a>(
        &self,
        models: &'a [ModelEntry],
        seconds: f64,
        allow_missing: bool,
    ) -> Option<&'a ModelEntry> {
        models
            .iter()
            .filter_map(|entry| {
                let device = *entry.available_devices.first()?;
                let ready = entry.resource == ResourceState::Ready;
                if !(ready || allow_missing)
                    || !entry.capabilities.reference_cloning
                    || !voices::supports_duration(&entry.backend, &entry.model, seconds)
                    || !policy::fits_memory(entry, device, self.memory)
                {
                    return None;
                }
                let revision = self
                    .revisions
                    .get(&(entry.backend.clone(), entry.model.clone()))?;
                let key = rank(
                    &self.preferences,
                    &entry.backend,
                    &entry.model,
                    revision,
                    device,
                );
                Some(((!ready, key), entry))
            })
            .min_by(|a, b| a.0.cmp(&b.0))
            .map(|(_, entry)| entry)
    }
}

/// Local hint only. Studio revalidates the actual audio and model on submission.
#[tauri::command]
#[specta::specta]
pub(crate) async fn recommend_clone_model(
    app: tauri::AppHandle,
    duration: f64,
) -> Result<Option<SpeechModelKey>, engine::commands::EngineCommandError> {
    let models = engine::commands::casting_models(&app).await?;
    let policy = ClonePolicy::read(&app, &models).await;
    Ok(policy
        .choose(&models, duration, false)
        .map(|entry| SpeechModelKey {
            backend: entry.backend.clone(),
            model: entry.model.clone(),
        }))
}

#[cfg(test)]
mod tests;
