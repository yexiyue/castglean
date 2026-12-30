//! Build one casting pool from the available models and verified references.
use super::{CastingPool, LibraryRole, ModelGroup};
use crate::{
    app_state::speech::SpeechPreference,
    chapter_audio::ChapterAudioDeviceChoice,
    engine::{self, ModelEntry, ResourceState},
    tts_routing::{self as routing, Language, Observations, Purpose, policy::PresetUse},
    voice_binding::{BindingError, CloneRoute, VoiceRef},
    voices::{CastingReference, CloneModel},
};
use std::collections::BTreeMap;
use tauri::Manager;

pub(crate) async fn casting_pool(
    app: &tauri::AppHandle,
    device: Option<ChapterAudioDeviceChoice>,
    project: &str,
    chapter: &str,
    purpose: Purpose,
) -> Result<CastingPool, BindingError> {
    chapter_pool(app, device, project, chapter, purpose, PoolScope::Casting).await
}

/// A preset can be used directly. A library voice needs a confirmed clone route
/// for this project's narrator, which plan preflight will validate again.
pub(crate) async fn single_narrator(
    app: &tauri::AppHandle,
    device: Option<ChapterAudioDeviceChoice>,
    project: &str,
    chapter: &str,
    purpose: Purpose,
) -> Result<Option<VoiceRef>, BindingError> {
    let db = app
        .try_state::<sea_orm::DatabaseConnection>()
        .ok_or(BindingError::ReadFailed)?;
    if let Some(voice) = crate::voice_binding::narrator_binding(db.inner(), project)
        .await?
        .and_then(|binding| binding.voice)
    {
        return Ok(Some(voice));
    }
    let pool = chapter_pool(app, device, project, chapter, purpose, PoolScope::Presets).await?;
    Ok(pool.default_narrator().cloned())
}

enum PoolScope {
    Casting,
    Presets,
}

async fn chapter_pool(
    app: &tauri::AppHandle,
    device: Option<ChapterAudioDeviceChoice>,
    project: &str,
    chapter: &str,
    purpose: Purpose,
    scope: PoolScope,
) -> Result<CastingPool, BindingError> {
    let language = routing::chapter_language(app, project, chapter).await;
    let models = engine::commands::routing_models(app)
        .await
        .map_err(|_| BindingError::ReadFailed)?;
    let profile = routing::hardware::detect_profile().await;
    let usage = PresetUse::Synthesize(purpose, profile.routing_ram_bytes(), profile.gpu_vram_bytes);
    let mut pool = load_presets(app, &models, device, project, language, usage, profile.tier).await;
    let preferences = routing::policy::preferences(app);
    if matches!(scope, PoolScope::Casting) && language == Language::Chinese {
        let references = crate::voices::casting_references(app).await;
        if !references.is_empty() {
            let mut routes = ready_clones(app, &models, device, usage);
            routing::cloning::order_models(&mut routes, &preferences);
            add_references(&mut pool, &routes, &references);
        }
    }
    pool.set_priority(&preferences.model_priority);
    Ok(pool)
}

fn ready_clones(
    app: &tauri::AppHandle,
    models: &[ModelEntry],
    device: Option<ChapterAudioDeviceChoice>,
    usage: PresetUse,
) -> Vec<CloneModel> {
    models
        .iter()
        .filter(|m| m.resource == ResourceState::Ready && m.capabilities.reference_cloning)
        .filter_map(|entry| {
            let revision = routing::revision(app, &entry.backend, &entry.model)?;
            let device =
                routing::synthesis_device(app, device, entry, Language::Chinese, &revision).ok()?;
            if !usage.eligible(entry, Language::Chinese, device) {
                return None;
            }
            Some(CloneModel {
                backend: entry.backend.clone(),
                model: entry.model.clone(),
                revision,
                device,
            })
        })
        .collect()
}

/// Iterate routes in recommendation order. Deduplicate by content only after
/// considering the approved revision, duration and device for each reference.
fn add_references(pool: &mut CastingPool, routes: &[CloneModel], references: &[CastingReference]) {
    for model in routes {
        for reference in references {
            if !pool.library.contains_key(reference.id()) && reference.permits(model) {
                pool.add_role(LibraryRole {
                    id: reference.id().to_owned(),
                    gender: reference.gender,
                    narrator: reference.narrator(),
                    description: reference.casting_description(),
                    device: model.device,
                    route: CloneRoute {
                        versions: None,
                        backend: model.backend.clone(),
                        model: model.model.clone(),
                        revision: model.revision.clone(),
                        fingerprint: reference.fingerprint().to_owned(),
                    },
                });
            }
        }
    }
}

pub(crate) async fn load_presets(
    app: &tauri::AppHandle,
    models: &[ModelEntry],
    device: Option<ChapterAudioDeviceChoice>,
    project: &str,
    language: Language,
    usage: PresetUse,
    tier: routing::hardware::ComputeTier,
) -> CastingPool {
    #[cfg(any(windows, target_os = "linux"))]
    if device.is_none() {
        engine::cuda::ensure_checked(app).await;
    }
    let observations = match app.try_state::<sea_orm::DatabaseConnection>() {
        Some(db) => Observations::load(db.inner(), language)
            .await
            .unwrap_or_default(),
        None => Observations::default(),
    };
    let registry = app
        .try_state::<engine::EngineState>()
        .and_then(|state| state.registry().ok());
    let ranked: Vec<_> = models
        .iter()
        .filter_map(|entry| {
            if entry.resource != ResourceState::Ready
                || !entry.capabilities.preset
                || entry.voice_catalog.is_empty()
            {
                return None;
            }
            let revision = registry
                .as_ref()
                .and_then(|registry| {
                    engine::catalog::text_revision(registry, &entry.backend, &entry.model)
                })
                .unwrap_or_default();
            let selected =
                routing::synthesis_device(app, device, entry, language, &revision).ok()?;
            let eligible = usage.eligible(entry, language, selected);
            let evidence = routing::policy::evidence_for(entry, language, selected, &revision);
            let speed = observations.speed(entry, &revision, selected, usage.timing());
            let voices = entry
                .voice_catalog
                .iter()
                .map(|voice| VoiceRef::Preset {
                    backend: entry.backend.clone(),
                    model: entry.model.clone(),
                    voice: voice.id.clone(),
                })
                .collect();
            Some(ModelGroup {
                language,
                voices,
                backend: entry.backend.clone(),
                model: entry.model.clone(),
                default_voice: entry.default_voice.clone(),
                metrics: routing::preference::metrics(
                    entry,
                    &revision,
                    selected,
                    language,
                    usage.timing(),
                ),
                revision,
                evidence,
                eligible,
                speed,
                priority: u32::MAX,
                device: selected,
            })
        })
        .collect();
    let mut pool = CastingPool {
        recordings: BTreeMap::new(),
        library: BTreeMap::new(),
        preference: SpeechPreference::Balanced,
        tier,
        ready_models: models
            .iter()
            .filter(|entry| {
                entry.resource == ResourceState::Ready
                    && (entry.capabilities.preset || entry.capabilities.reference_cloning)
            })
            .count(),
        models: ranked,
        observations,
        project_id: project.to_owned(),
    };
    pool.set_preference(routing::policy::preferences(app).preference);
    pool
}
