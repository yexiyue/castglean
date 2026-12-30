use super::*;
use crate::engine::{ResourceKey, catalog, preparation};

#[test]
fn sdk_errors_do_not_expose_diagnostics() {
    use IsolationError::*;
    for (error, expected) in [
        (ResourceUnavailable, "dialogue_resource_unavailable"),
        (ResourceChanged, "dialogue_resource_changed"),
        (InvalidInput, "dialogue_invalid_input"),
        (InvalidOutput, "dialogue_invalid_output"),
        (InferenceFailed, "dialogue_inference_failed"),
        (Cancelled, "dialogue_cancelled"),
    ] {
        assert_eq!(code(error), expected);
    }
}

#[tokio::test]
async fn optional_dialogue_uses_sdk_files_and_cache_bound_confirmation() -> anyhow::Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path();
    let state = EngineState::new(
        path.join("settings.json"),
        path.join("hub"),
        path.join("data/engine"),
        path.join("cache/engine"),
    );
    let registry = state.registry()?;
    assert!(preparation::Target::resolve(&registry, BACKEND, Some("unknown")).is_err());
    assert_eq!(ResourceKey::model(BACKEND, MODEL), ResourceKey::Dialogue);
    assert!(ResourceKey::Dialogue.valid());
    assert!(!ResourceKey::model(BACKEND, "other").valid());
    let rows = catalog::resource_entries(&state, |_, _| {}).await?;
    let row = rows.iter().find(|row| row.backend == BACKEND).unwrap();
    assert_eq!(row.purpose, ModelPurpose::ReferenceAudio);
    assert!(!row.capabilities.preset && !row.capabilities.reference_cloning);
    assert!(
        catalog::routing_models(&state)
            .await?
            .iter()
            .all(|row| row.backend != BACKEND)
    );
    let manifest = DialogueIsolator::manifest();
    let plan = preparation::plan(&state, BACKEND, Some(MODEL)).await?;
    let info = plan.weights.unwrap();
    assert_eq!(info.source, manifest.repo);
    assert_eq!(info.license, "CC BY-SA 4.0");
    assert_eq!(
        info.size_bytes,
        manifest.files.iter().map(|file| file.size).sum::<u64>() as f64
    );
    assert_eq!(plan.download_bytes, info.size_bytes);
    assert_eq!(
        row.resource,
        ResourceState::Missing {
            missing_bytes: plan.download_bytes
        }
    );
    assert_eq!(state.active_preparations(), Ok(0));
    let snap = state
        .default_cache_dir
        .join(format!("models--{}", manifest.repo.replace('/', "--")))
        .join("snapshots")
        .join(manifest.revision);
    std::fs::create_dir_all(&snap)?;
    let file = snap.join(manifest.files[0].name);
    std::fs::write(&file, b"corrupt")?;
    assert_eq!(
        verify(&state.default_cache_dir).await,
        Err(UNAVAILABLE.into())
    );
    assert_eq!(entry(&state).await?.resource, row.resource);
    let paused = ResourceState::Paused {
        downloaded_bytes: 4.,
        total_bytes: info.size_bytes,
        current_file: None,
    };
    state.record_task_state(BACKEND, MODEL, paused.clone());
    let mut settings = state.settings()?;
    settings.cache_dir = Some(path.join("second-hub"));
    state.set_settings(settings.clone())?;
    assert_eq!(state.task_state(BACKEND, MODEL), None);
    let next = preparation::plan(&state, BACKEND, Some(MODEL)).await?;
    assert_ne!(plan.fingerprint, next.fingerprint);
    settings.cache_dir = None;
    state.set_settings(settings)?;
    assert_eq!(state.task_state(BACKEND, MODEL), Some(paused));
    assert_eq!(std::fs::read(file)?, b"corrupt");
    Ok(())
}
