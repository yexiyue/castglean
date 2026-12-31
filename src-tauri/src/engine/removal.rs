//! Single-use confirmation bound to the selected capability, not an IPC file path.
use super::{EngineState, designs, events::ModelResourceUpdate, inventory, preparation};
use serde::Serialize;
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::Manager;

#[derive(Debug, Serialize, specta::Type, PartialEq)]
pub(crate) enum RemovalError {
    Busy,
    Unsafe,
    Changed,
    Failed,
}

#[derive(Debug, Serialize, specta::Type)]
pub(crate) struct ModelRemoval {
    token: String,
    path: String,
    bytes: f64,
    remaining: f64,
    alias: Option<String>,
}

#[derive(Default)]
pub(crate) struct Confirmations(Mutex<Option<Pending>>);

struct Pending {
    token: String,
    backend: String,
    model: String,
    created: Instant,
    fingerprint: String,
}

impl Confirmations {
    fn issue(
        &self,
        backend: String,
        model: String,
        fingerprint: String,
    ) -> Result<String, RemovalError> {
        let token = uuid::Uuid::new_v4().to_string();
        *self.0.lock().map_err(|_| RemovalError::Failed)? = Some(Pending {
            token: token.clone(),
            backend,
            model,
            created: Instant::now(),
            fingerprint,
        });
        Ok(token)
    }

    fn consume(&self, backend: &str, model: &str, token: &str) -> Result<String, RemovalError> {
        let mut slot = self.0.lock().map_err(|_| RemovalError::Failed)?;
        slot.take_if(|p| {
            p.backend == backend
                && p.model == model
                && p.token == token
                && p.created.elapsed() < Duration::from_secs(600)
        })
        .map(|p| p.fingerprint)
        .ok_or(RemovalError::Changed)
    }
}

fn alias(backend: &str, model: &str) -> Option<String> {
    let (owner, variant) = designs::resource_id(backend, model);
    if owner != backend {
        Some(format!("{owner}/{variant}"))
    } else {
        designs::shared_designer(owner, variant).map(|id| format!("{}/{id}", designs::BACKEND))
    }
}

/// Interrupted ranges can exist even if no full snapshot file was published.
/// Only probe the selected detail. Do not issue or replace a confirmation.
#[tauri::command]
#[specta::specta]
pub(crate) async fn has_model_residue(
    app: tauri::AppHandle,
    backend: String,
    model: String,
) -> bool {
    let state = app.state::<EngineState>();
    let Ok(registry) = state.registry() else {
        return false;
    };
    let (owner, variant) = designs::resource_id(&backend, &model);
    registry
        .has_removal_residue(target(owner, variant), &pinned())
        .await
        .unwrap_or(false)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn plan_model_removal(
    app: tauri::AppHandle,
    backend: String,
    model: String,
) -> Result<ModelRemoval, RemovalError> {
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(process(&app, backend, model, None))
    })
    .await
    .map_err(|_| RemovalError::Failed)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn remove_model(
    app: tauri::AppHandle,
    backend: String,
    model: String,
    token: String,
) -> Result<ModelRemoval, RemovalError> {
    let fingerprint = app
        .state::<Confirmations>()
        .consume(&backend, &model, &token)?;
    app.state::<super::resources::EngineThread>()
        .with_model_removal(move |app| async move {
            let installs = app.state::<crate::desktop_updates::InstallGate>();
            let Ok(_admission) = crate::desktop_updates::admit(&installs) else {
                return Ok(Err(RemovalError::Busy));
            };
            Ok(process(&app, backend, model, Some(fingerprint)).await)
        })
        .await
        .map_err(|_| RemovalError::Busy)?
}

fn pinned() -> Vec<talechime::PinnedManifest> {
    use preparation::Analysis;
    Analysis::FIXED
        .into_iter()
        .chain(super::voice_models::all().map(Analysis::Voice))
        .map(|kind| kind.descriptor().2)
        .collect()
}

fn target<'a>(owner: &'a str, variant: &'a str) -> talechime::RemovalTarget<'a> {
    use talechime::RemovalTarget;
    if owner == designs::BACKEND {
        RemovalTarget::Design(variant)
    } else if let Some(kind) = preparation::Analysis::resolve(owner, variant) {
        RemovalTarget::Pinned(kind.descriptor().2)
    } else {
        RemovalTarget::Speech(owner, variant)
    }
}

async fn process(
    app: &tauri::AppHandle,
    backend: String,
    model: String,
    confirmed: Option<String>,
) -> Result<ModelRemoval, RemovalError> {
    let state = app.state::<EngineState>();
    let (owner, variant) = designs::resource_id(&backend, &model);
    if state
        .task_state(owner, variant)
        .is_some_and(|s| s.active() || matches!(s, super::ResourceState::Paused { .. }))
    {
        return Err(RemovalError::Busy);
    }
    let registry = state.registry().map_err(|_| RemovalError::Failed)?;
    let path = registry
        .downloads()
        .cache_dir()
        .to_str()
        .ok_or(RemovalError::Unsafe)?
        .to_owned();
    let other = alias(&backend, &model);
    let plan = registry
        .removal_plan(target(owner, variant), &pinned())
        .await;
    let Some(expected) = confirmed else {
        let plan = plan.map_err(|_| RemovalError::Unsafe)?;
        let token =
            app.state::<Confirmations>()
                .issue(backend, model, plan.fingerprint().to_owned())?;
        return Ok(ModelRemoval {
            token,
            path,
            bytes: plan.reclaimable_bytes() as f64,
            remaining: 0.,
            alias: other,
        });
    };
    let outcome = async {
        let plan = plan.map_err(|_| RemovalError::Changed)?;
        if plan.fingerprint() != expected {
            return Err(RemovalError::Changed);
        }
        let report = registry
            .execute_removal(&plan)
            .await
            .map_err(|_| RemovalError::Changed)?;
        if !report.complete && (report.removed_bytes == 0 || report.remaining_bytes == 0) {
            return Err(RemovalError::Failed);
        }
        if crate::prosody::matches(owner, variant) {
            crate::prosody::unload();
        }
        Ok(ModelRemoval {
            token: String::new(),
            path,
            bytes: report.removed_bytes as f64,
            remaining: report.remaining_bytes as f64,
            alias: other,
        })
    }
    .await;
    // Publish before releasing admission. This also invalidates both memoized
    // catalogs and replicates the state to the design alias, even on failure.
    let fresh = inventory::from_scan(preparation::status(&registry, owner, variant).await);
    ModelResourceUpdate::state(owner, variant, fresh)
        .publish(app)
        .map_err(|_| RemovalError::Failed)?;
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn confirmation_is_single_use_and_bound_to_selection() {
        let slots = Confirmations::default();
        let issue = || {
            slots
                .issue("design".into(), "a".into(), "plan".into())
                .unwrap()
        };
        let old = issue();
        let current = issue();
        let consume = |id, token| slots.consume("design", id, token);
        assert_eq!(consume("a", &old), Err(RemovalError::Changed));
        assert_eq!(consume("b", &current), Err(RemovalError::Changed));
        assert_eq!(consume("a", &current).unwrap(), "plan");
        assert_eq!(consume("a", &current), Err(RemovalError::Changed));
    }

    #[test]
    fn both_capabilities_name_the_other_before_confirmation() {
        for &(id, owner, variant) in talechime::Registry::shared_design_models() {
            assert_eq!(alias("design", id), Some(format!("{owner}/{variant}")));
            assert_eq!(alias(owner, variant), Some(format!("design/{id}")));
        }
    }

    fn prosody_host(root: &std::path::Path) -> EngineState {
        EngineState::new(
            root.join("settings.json"),
            root.join("hub"),
            root.join("data"),
            root.join("cache"),
        )
    }

    #[tokio::test]
    async fn wetts_is_optional_and_only_managed_as_analysis() -> anyhow::Result<()> {
        use crate::{
            engine::{ModelPurpose, ResourceKey, ResourceState, catalog},
            prosody::{BACKEND, MANIFEST, MODEL},
        };
        let dir = tempfile::tempdir()?;
        let state = prosody_host(dir.path());
        let registry = state.registry()?;
        assert_eq!(ResourceKey::model(BACKEND, MODEL), ResourceKey::Prosody);
        assert!(ResourceKey::Prosody.valid());
        assert!(
            !ResourceKey::Synthesis {
                backend: BACKEND.into(),
                model: MODEL.into()
            }
            .valid()
        );
        assert!(preparation::Target::resolve(&registry, BACKEND, Some("unknown")).is_err());
        let rows = catalog::resource_entries(&state, |_, _| {}).await?;
        let entry = rows.iter().find(|row| row.backend == BACKEND).unwrap();
        assert_eq!(entry.purpose, ModelPurpose::Prosody);
        assert!(matches!(entry.resource, ResourceState::Missing { .. }));
        assert!(!entry.capabilities.preset && !entry.capabilities.reference_cloning);
        assert!(
            catalog::list_models(&state)
                .await?
                .iter()
                .all(|row| row.backend != BACKEND)
        );
        let plan = preparation::plan(&state, BACKEND, Some(MODEL)).await?;
        assert_eq!(plan.download_bytes, 430644758.);
        let hub = registry.downloads().cache_dir();
        assert!(crate::prosody::boundaries(hub, "缺失时不下载").is_empty());
        assert!(!MANIFEST.present(hub));
        assert!(pinned().iter().any(|m| m.revision == MANIFEST.revision));
        Ok(())
    }

    #[tokio::test]
    #[ignore = "downloads the pinned WeTTS snapshot into a temporary Hub"]
    async fn wetts_download_with_confirmed_plan() -> anyhow::Result<()> {
        use crate::prosody::{BACKEND, MODEL};
        let dir = tempfile::tempdir()?;
        let state = prosody_host(dir.path());
        state.settings.lock().unwrap().download_strategy =
            crate::download_sources::DownloadStrategy::fixed(
                std::env::var("TALETWILL_TEST_ENDPOINT").ok(),
            );
        let registry = state.registry()?;
        let model = preparation::Target::resolve(&registry, BACKEND, Some(MODEL))?;
        let preview = preparation::plan(&state, BACKEND, Some(MODEL)).await?;
        let (confirmed, transfer) = model
            .plan_download(
                &registry,
                &state.download_config()?,
                &state.settings()?.download_strategy,
            )
            .await?;
        assert_eq!(confirmed.fingerprint, preview.fingerprint);
        let (tx, mut rx) = tokio::sync::mpsc::channel(16);
        let progress = async {
            let mut seen = false;
            while let Some(event) = rx.recv().await {
                if matches!(event, talechime::Event::ModelProgress { .. }) {
                    seen = true;
                }
            }
            seen
        };
        let (result, seen) = tokio::join!(transfer.prepare(tx), progress);
        result?;
        assert!(seen);
        assert_eq!(
            preparation::plan(&state, BACKEND, Some(MODEL))
                .await?
                .download_bytes,
            0.
        );
        model.verify().await.map_err(anyhow::Error::msg)?;
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires the model center WeTTS Baker snapshot in HF_HUB_CACHE"]
    async fn wetts_verify_predict_and_remove_in_isolated_hub() -> anyhow::Result<()> {
        use crate::prosody::{self, BACKEND, MANIFEST, MODEL};
        let dir = tempfile::tempdir()?;
        let state = prosody_host(dir.path());
        let registry = state.registry()?;
        let cache = registry.downloads().cache_dir();
        let source = std::path::PathBuf::from(std::env::var_os("HF_HUB_CACHE").unwrap());
        let snapshot = cache
            .join(format!("models--{}", MANIFEST.repo.replace('/', "--")))
            .join("snapshots")
            .join(MANIFEST.revision);
        for file in MANIFEST.files {
            let dest = snapshot.join(file.name);
            std::fs::create_dir_all(dest.parent().unwrap())?;
            std::fs::copy(MANIFEST.cached_path(&source, file.name)?.unwrap(), dest)?;
        }
        let model = preparation::Target::resolve(&registry, BACKEND, Some(MODEL))?;
        assert_eq!(
            preparation::plan(&state, BACKEND, Some(MODEL))
                .await?
                .download_bytes,
            0.
        );
        model.verify().await.map_err(anyhow::Error::msg)?;
        let text = "他站在窗前望着远处渐渐消失在夜色中的身影，心里忽然涌起一种说不出的悲凉。";
        assert!(!prosody::boundaries(cache, text).is_empty());
        let plan = registry
            .removal_plan(target(BACKEND, MODEL), &pinned())
            .await?;
        let report = registry.execute_removal(&plan).await?;
        assert!(report.complete);
        assert!(!MANIFEST.present(cache));
        assert!(prosody::boundaries(cache, text).is_empty());
        assert!(MANIFEST.present(&source));
        prosody::unload();
        Ok(())
    }

    #[tokio::test]
    async fn isolated_host_catalog_reclaims_only_the_selected_partial_download() {
        use std::fs;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let cache = root.join("hub");
        let state = EngineState::new(
            root.join("settings.json"),
            cache.clone(),
            root.join("data"),
            root.join("app-cache"),
        );
        let registry = state.registry().unwrap();
        let all = pinned();
        let mut residuals = Vec::new();
        for manifest in &all {
            let blobs = cache
                .join(format!("models--{}", manifest.repo.replace('/', "--")))
                .join("blobs");
            fs::create_dir_all(&blobs).unwrap();
            let file = blobs.join(format!("{}.incomplete", manifest.files[0].sha256));
            fs::write(&file, b"incomplete").unwrap();
            residuals.push(file);
        }
        use crate::engine::{asr, dialogue};
        for (backend, model) in [
            (dialogue::BACKEND, dialogue::MODEL),
            (asr::BACKEND, asr::Model::Qwen.id()),
            (asr::BACKEND, asr::Model::SenseVoice.id()),
        ] {
            let selected = target(backend, model);
            let talechime::RemovalTarget::Pinned(manifest) = selected else {
                panic!("auxiliary model was routed to speech");
            };
            let index = all.iter().position(|item| item == &manifest).unwrap();
            let plan = registry
                .removal_plan(target(backend, model), &all)
                .await
                .unwrap();
            assert_eq!(plan.reclaimable_bytes(), 10);
            assert!(residuals.iter().all(|file| file.exists()));
            let report = registry.execute_removal(&plan).await.unwrap();
            assert!(report.complete);
            assert_eq!(report.removed_bytes, 10);
            for (i, file) in residuals.iter().enumerate() {
                assert_eq!(file.exists(), i != index);
            }
            assert!(registry.execute_removal(&plan).await.is_err());
            fs::write(&residuals[index], b"incomplete").unwrap();
        }
    }
}
