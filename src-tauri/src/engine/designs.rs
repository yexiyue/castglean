//! Design capabilities are distinct even when a synthesis model owns the exact same files.
use super::{EngineState, InferenceDevice};
use serde::{Deserialize, Serialize};

pub(super) const BACKEND: &str = "design";

/// Canonical transfer identity for confirmation, admission, cancellation and persistence.
pub(super) fn resource_id<'a>(backend: &'a str, model: &'a str) -> (&'a str, &'a str) {
    if backend == BACKEND
        && let Some(&(_, owner, variant)) = talechime::Registry::shared_design_models()
            .iter()
            .find(|(id, _, _)| *id == model)
    {
        return (owner, variant);
    }
    (backend, model)
}

pub(super) fn shared_designer(backend: &str, model: &str) -> Option<&'static str> {
    talechime::Registry::shared_design_models()
        .iter()
        .find(|(_, owner, variant)| *owner == backend && *variant == model)
        .map(|&(id, _, _)| id)
}

#[derive(Debug, Clone)]
pub(crate) struct DesignEngineEntry {
    pub id: String,
    pub name: String,
    pub devices: Vec<InferenceDevice>,
    pub resource: super::ResourceState,
    pub limits: DesignCapabilities,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub(crate) struct DesignCapabilities {
    pub reuses_synthesis_model: bool,
    pub text_max_chars: u32,
    pub description_max_chars: Option<u32>,
    pub description_max_bytes: u32,
    pub forbid_parentheses: bool,
}
pub(crate) async fn list(state: &EngineState) -> anyhow::Result<Vec<DesignEngineEntry>> {
    Ok(state
        .registry()?
        .designers()
        .await?
        .into_iter()
        .map(|info| DesignEngineEntry {
            id: info.id.into(),
            name: info.name.into(),
            devices: InferenceDevice::preferred_order(info.devices),
            resource: if info.ready {
                super::ResourceState::Ready
            } else {
                super::ResourceState::Missing {
                    missing_bytes: info.extra_download_bytes as f64,
                }
            },
            limits: DesignCapabilities {
                reuses_synthesis_model: info.reuses_synthesis_model,
                text_max_chars: info.inputs.text_max_chars as u32,
                description_max_chars: info.inputs.description_max_chars.map(|n| n as u32),
                description_max_bytes: info.inputs.description_max_bytes as u32,
                forbid_parentheses: info.inputs.forbid_parentheses,
            },
        })
        .collect())
}

impl From<DesignEngineEntry> for super::ModelEntry {
    fn from(info: DesignEngineEntry) -> Self {
        let (name, technical_spec) = super::names::labels(BACKEND, &info.id, info.name);
        Self {
            purpose: super::ModelPurpose::Design,
            backend: BACKEND.into(),
            model: info.id,
            name,
            technical_spec,
            compiled_devices: info.devices.clone(),
            available_devices: info.devices.clone(),
            voice_catalog: vec![],
            default_voice: String::new(),
            capabilities: super::ModelCapabilities {
                preset: false,
                reference_cloning: false,
                style: false,
                narration_style: false,
            },
            style_spec: None,
            voices: 0,
            resource: info.resource,
            unavailable_reason: info
                .devices
                .is_empty()
                .then_some(super::ModelUnavailableReason::NoAvailableDevice),
            design: Some(info.limits),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{ModelPurpose, ResourceKey, ResourceState, catalog, preparation};

    #[tokio::test]
    async fn only_exact_weight_sharing_reuses_confirmation_and_journal() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let state = EngineState::new(
            root.path().join("settings.json"),
            root.path().join("hub"),
            root.path().join("data"),
            root.path().join("app-cache"),
        );
        let entries = catalog::resource_entries(&state, |_, _| {}).await?;
        let speech = catalog::routing_models(&state).await?;
        assert!(
            speech
                .iter()
                .all(|row| row.purpose == ModelPurpose::Speech && row.design.is_none())
        );
        let mut shared = 0;
        let mut independent = 0;
        for row in entries
            .iter()
            .filter(|row| row.purpose == ModelPurpose::Design)
        {
            let info = row.design.as_ref().unwrap();
            assert_eq!(row.backend, BACKEND);
            let missing_bytes = match row.resource {
                ResourceState::Missing { missing_bytes } => missing_bytes,
                _ => panic!("expected empty cache"),
            };
            assert!(!speech.iter().any(|entry| entry.backend == row.backend));
            let key = ResourceKey::model(BACKEND, &row.model);
            let (owner, model) = resource_id(BACKEND, &row.model);
            if info.reuses_synthesis_model {
                shared += 1;
                assert!(matches!(key, ResourceKey::Synthesis { .. }));
                assert_eq!(key, ResourceKey::model(owner, model));
                let plan = preparation::plan(&state, BACKEND, Some(&row.model)).await?;
                let narration = preparation::plan(&state, owner, Some(model)).await?;
                assert_eq!(plan.fingerprint, narration.fingerprint);
                assert_eq!(plan.download_bytes, missing_bytes);
                assert_eq!(
                    plan.peak_additional_bytes,
                    missing_bytes * if cfg!(windows) { 2. } else { 1. }
                );
            } else {
                independent += 1;
                assert!(matches!(key, ResourceKey::Design { .. }));
                if !row.available_devices.is_empty() {
                    let plan = preparation::plan(&state, BACKEND, Some(&row.model)).await?;
                    assert_eq!(plan.download_bytes, missing_bytes);
                    assert_eq!(
                        plan.peak_additional_bytes,
                        missing_bytes * if cfg!(windows) { 2. } else { 1. }
                    );
                    assert!(plan.download_bytes > 0.);
                }
            }
            let paused = ResourceState::Paused {
                downloaded_bytes: 1.,
                total_bytes: missing_bytes,
                current_file: None,
            };
            state.record_task_state(owner, model, paused.clone());
            assert_eq!(state.task_state(BACKEND, &row.model), Some(paused));
        }
        assert!(shared > 0 && independent > 0);
        assert!(
            preparation::plan(&state, BACKEND, Some("unknown"))
                .await
                .is_err()
        );
        assert!(preparation::plan(&state, BACKEND, None).await.is_err());
        Ok(())
    }
}
