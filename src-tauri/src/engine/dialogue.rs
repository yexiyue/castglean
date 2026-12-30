//! Optional, offline dialogue extraction. Only the SDK knows the pinned files.
use super::{
    EngineState, ModelEntry, ModelPurpose, ResourceState, inventory, resources::EngineThread,
};
use serde::Serialize;
use std::path::Path;
use talechime::dialogue::{DialogueIsolator, IsolationError};
use tauri::{AppHandle, Manager};
use tokio_util::sync::CancellationToken;

mod policy;
mod session;
pub(super) use session::{Job, Session};

pub(crate) const BACKEND: &str = "dialogue";
pub(crate) const MODEL: &str = "bandit-v2-speech";
const UNAVAILABLE: &str = "dialogue_resource_unavailable";
const CHANGED: &str = "dialogue_resource_changed";
const FAILED: &str = "dialogue_inference_failed";
const CANCELLED: &str = "dialogue_cancelled";

pub(super) fn matches(backend: &str, model: &str) -> bool {
    backend == BACKEND && model == MODEL
}

#[derive(Clone, Serialize, specta::Type)]
pub(crate) struct ModelWeights {
    pub source: String,
    pub license: String,
    pub size_bytes: f64,
}

pub(super) fn weights() -> ModelWeights {
    let manifest = DialogueIsolator::manifest();
    ModelWeights {
        source: manifest.repo.into(),
        license: "CC BY-SA 4.0".into(),
        size_bytes: manifest.files.iter().map(|file| file.size).sum::<u64>() as f64,
    }
}

pub(super) async fn entry(state: &EngineState) -> anyhow::Result<ModelEntry> {
    let cache = state.download_config()?.cache_dir;
    let scan = DialogueIsolator::manifest().inspect(&cache).await;
    let info = weights();
    Ok(ModelEntry::cpu_analysis(
        ModelPurpose::ReferenceAudio,
        BACKEND,
        MODEL,
        "Bandit v2",
        Some(format!(
            "{} · {:.1} MB · {}",
            info.source,
            info.size_bytes / 1_000_000.,
            info.license
        )),
        inventory::from_scan(scan.map(|scan| scan.status)),
    ))
}

pub(super) async fn verify(cache: &Path) -> Result<(), String> {
    let cache = cache.to_owned();
    tokio::task::spawn_blocking(move || DialogueIsolator::load(&cache).map(drop))
        .await
        .map_err(|_| FAILED.to_owned())?
        .map_err(|error| code(error).into())
}

/// The listen window gets a single confirmation target and no filesystem paths.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub(crate) struct DialogueResource {
    pub state: ResourceState,
    pub source: String,
    pub license: String,
    pub size_bytes: f64,
    pub fingerprint: String,
    pub download_bytes: f64,
}

pub(crate) async fn dialogue_resource(app: &AppHandle) -> Result<DialogueResource, String> {
    let plan = app
        .state::<EngineThread>()
        .plan(BACKEND.into(), Some(MODEL.into()))
        .await
        .map_err(|_| UNAVAILABLE.to_owned())?;
    let state = app.state::<EngineState>();
    if state
        .download_config()
        .map_err(|_| UNAVAILABLE)?
        .cache_dir
        .to_string_lossy()
        != plan.cache_dir
    {
        return Err(CHANGED.into());
    }
    let resource = state
        .task_state(BACKEND, MODEL)
        .filter(|task| task.active() || plan.download_bytes > 0.)
        .unwrap_or(if plan.download_bytes == 0. {
            ResourceState::Ready
        } else {
            ResourceState::Missing {
                missing_bytes: plan.download_bytes,
            }
        });
    let info = plan.weights.ok_or(UNAVAILABLE)?;
    Ok(DialogueResource {
        state: resource,
        source: info.source,
        license: info.license,
        size_bytes: info.size_bytes,
        fingerprint: plan.fingerprint,
        download_bytes: plan.download_bytes,
    })
}

pub(crate) async fn isolate_dialogue(
    app: &AppHandle,
    samples: Vec<f32>,
    rate: u32,
    cancel: CancellationToken,
) -> Result<Vec<f32>, String> {
    if cancel.is_cancelled() {
        return Err(CANCELLED.into());
    }
    let result = app
        .state::<EngineThread>()
        .dialogue(Job::Isolate {
            samples,
            rate,
            cancel: cancel.clone(),
        })
        .await;
    if cancel.is_cancelled() {
        Err(CANCELLED.into())
    } else {
        result
    }
}

pub(crate) async fn warm_dialogue(
    app: &AppHandle,
    cancel: CancellationToken,
) -> Result<(), String> {
    app.state::<EngineThread>()
        .dialogue(Job::Warm(cancel))
        .await
        .map(drop)
}

pub(crate) async fn release_dialogue(app: &AppHandle) {
    let _ = app.state::<EngineThread>().dialogue(Job::Release).await;
}

fn code(error: IsolationError) -> &'static str {
    match error {
        IsolationError::InvalidInput => "dialogue_invalid_input",
        IsolationError::InvalidOutput => policy::INVALID_OUTPUT,
        IsolationError::ResourceUnavailable => UNAVAILABLE,
        IsolationError::ResourceChanged => CHANGED,
        IsolationError::Cancelled => CANCELLED,
        IsolationError::InferenceFailed => FAILED,
    }
}

#[cfg(test)]
mod tests;
