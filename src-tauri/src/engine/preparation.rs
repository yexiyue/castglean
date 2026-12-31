//! Application-owned preparation contract; SDK types never cross IPC.
use super::{EngineState, asr, designs, dialogue, emotion, voice_models};
use crate::download_sources::DownloadStrategy;
use crate::prosody;
use serde::Serialize;
use talechime::{Registry, ResourceInventory, ResourcePlan, ResourceStatus};
use tokio::sync::mpsc;

/// Only the model-specific operations differ. Admission,
/// confirmation, task ownership and progress all stay in the engine thread.
pub(super) enum Target {
    Speech(Box<talechime::ResolvedModel>),
    Design(String),
    Analysis {
        kind: Analysis,
        downloads: talechime::Downloads,
    },
}

#[derive(Clone, Copy)]
pub(super) enum Analysis {
    Emotion,
    Asr(asr::Model),
    Prosody,
    Dialogue,
    Voice(voice_models::Model),
}

impl Analysis {
    pub(super) const FIXED: [Self; 5] = [
        Self::Emotion,
        Self::Asr(asr::Model::Qwen),
        Self::Asr(asr::Model::SenseVoice),
        Self::Prosody,
        Self::Dialogue,
    ];

    pub(super) fn resolve(backend: &str, id: &str) -> Option<Self> {
        if dialogue::matches(backend, id) {
            Some(Self::Dialogue)
        } else if prosody::matches(backend, id) {
            Some(Self::Prosody)
        } else if emotion::matches(backend, id) {
            Some(Self::Emotion)
        } else if let Some(model) = asr::Model::resolve(backend, id) {
            Some(Self::Asr(model))
        } else {
            voice_models::resolve(backend, id).map(Self::Voice)
        }
    }
    pub(super) fn descriptor(self) -> (&'static str, &'static str, talechime::PinnedManifest) {
        match self {
            Self::Dialogue => (
                dialogue::BACKEND,
                dialogue::MODEL,
                talechime::dialogue::DialogueIsolator::manifest(),
            ),
            Self::Prosody => (prosody::BACKEND, prosody::MODEL, prosody::MANIFEST),
            Self::Emotion => (emotion::BACKEND, emotion::MODEL, emotion::MANIFEST),
            Self::Asr(model) => (asr::BACKEND, model.id(), model.manifest()),
            Self::Voice(model) => (voice_models::BACKEND, model.id, model.manifest()),
        }
    }
    async fn verify(self, cache: &std::path::Path) -> Result<(), String> {
        match self {
            Self::Voice(model) => model
                .verify(cache)
                .await
                .map_err(|_| "音色分析模型文件缺失、损坏或无法运行".into()),
            Self::Dialogue => dialogue::verify(cache).await,
            Self::Prosody => prosody::verify(cache)
                .await
                .map_err(|_| "韵律预测模型文件缺失、损坏或无法加载".into()),
            Self::Emotion => emotion::verify(cache)
                .await
                .map_err(|_| "情绪模型文件缺失、损坏或无法加载".into()),
            Self::Asr(model) => model
                .verify(cache)
                .await
                .map_err(|_| "语音识别模型文件缺失、损坏或无法加载".into()),
        }
    }
}

impl Target {
    pub(super) fn resolve(
        registry: &Registry,
        backend: &str,
        model: Option<&str>,
    ) -> anyhow::Result<Self> {
        if backend == designs::BACKEND {
            let id = model
                .filter(|id| !id.is_empty() && id.len() <= 256)
                .ok_or_else(|| anyhow::anyhow!("invalid design engine"))?;
            let (owner, variant) = designs::resource_id(backend, id);
            if owner != designs::BACKEND {
                return Self::resolve(registry, owner, Some(variant));
            }
            return Ok(Self::Design(id.to_owned()));
        }
        if let Some(kind) = Analysis::resolve(backend, model.unwrap_or_default()) {
            Ok(Self::Analysis {
                kind,
                downloads: registry.downloads().clone(),
            })
        } else {
            Ok(Self::Speech(Box::new(registry.resolve(backend, model)?)))
        }
    }

    pub(super) fn id(&self) -> &str {
        match self {
            Self::Design(engine) => engine,
            Self::Speech(model) => model.capabilities().model.as_deref().unwrap_or_default(),
            Self::Analysis { kind, .. } => kind.descriptor().1,
        }
    }

    pub(super) async fn resource_plan(
        &self,
        registry: &Registry,
    ) -> anyhow::Result<(&str, ResourcePlan)> {
        let (backend, plan) = match self {
            Self::Design(engine) => (designs::BACKEND, registry.design_plan(engine).await?),
            Self::Speech(model) => (
                model.capabilities().backend.as_str(),
                model.resource_plan().await?,
            ),
            Self::Analysis { kind, downloads } => {
                let (backend, _, manifest) = kind.descriptor();
                (backend, manifest.plan(downloads).await?)
            }
        };
        Ok((backend, plan))
    }

    /// Preview and execution use the same inventory. Only the confirmed plan
    /// holds the files eligible for transfer, even if the cache changes later.
    pub(super) async fn plan_download(
        &self,
        registry: &Registry,
        config: &talechime::DownloadConfig,
        strategy: &DownloadStrategy,
    ) -> anyhow::Result<(ResourceInventory, ResourcePlan)> {
        let (backend, plan) = self.resource_plan(registry).await?;
        let inventory = plan.inventory();
        let fingerprint = download_fingerprint(
            config,
            strategy,
            (backend, self.id()),
            inventory.missing_bytes,
            &inventory.fingerprint,
            registry.root(),
            registry.cache(),
        );
        Ok((
            ResourceInventory {
                fingerprint,
                missing_bytes: inventory.missing_bytes,
            },
            plan.with_automatic_weight_sources(strategy.automatic()),
        ))
    }

    pub(super) async fn verify(&self) -> Result<(), String> {
        let model = match self {
            Self::Design(_) => return Err("音色设计引擎不支持单独加载验证".into()),
            Self::Speech(model) => model,
            Self::Analysis {
                kind, downloads, ..
            } => return kind.verify(downloads.cache_dir()).await,
        };
        let Some(device) = super::InferenceDevice::preferred_order(model.available_devices())
            .first()
            .copied()
        else {
            return Err("模型没有可用的验证设备".into());
        };
        let options = talechime::PrepareOptions {
            device: device.into(),
            ..Default::default()
        };
        let (tx, mut rx) = mpsc::channel(16);
        let drain = async { while rx.recv().await.is_some() {} };
        let (result, ()) = tokio::join!(model.load_existing(options, tx), drain);
        result.map(|_| ()).map_err(|e| e.to_string())
    }
}

// Windows publishes the Hub snapshot as a second copy of every blob.
pub(super) fn peak_additional_bytes(missing: u64) -> f64 {
    missing as f64 * if cfg!(windows) { 2. } else { 1. }
}

pub(super) async fn status(
    registry: &Registry,
    backend: &str,
    model: &str,
) -> anyhow::Result<ResourceStatus> {
    let (backend, model) = designs::resource_id(backend, model);
    if backend == designs::BACKEND {
        let missing_bytes = registry.design_inventory(model).await?.missing_bytes;
        return Ok(if missing_bytes == 0 {
            ResourceStatus::Ready
        } else {
            ResourceStatus::Missing { missing_bytes }
        });
    }
    if let Some(kind) = Analysis::resolve(backend, model) {
        Ok(kind
            .descriptor()
            .2
            .inspect(registry.downloads().cache_dir())
            .await?
            .status)
    } else {
        registry.resource_status(backend, Some(model)).await
    }
}

#[derive(Clone, Serialize, specta::Type)]
pub(crate) struct ModelPreparationPlan {
    pub fingerprint: String,
    pub download_bytes: f64,
    pub peak_additional_bytes: f64,
    pub cache_dir: String,
    pub available_bytes: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weights: Option<dialogue::ModelWeights>,
}
pub(crate) async fn plan(
    state: &EngineState,
    backend: &str,
    model: Option<&str>,
) -> anyhow::Result<ModelPreparationPlan> {
    let settings = state.settings()?;
    let config = settings.download_config(&state.default_cache_dir)?;
    let registry = state.registry_for(&settings)?;
    let resolved = Target::resolve(&registry, backend, model)?;
    let (inventory, _) = resolved
        .plan_download(&registry, &config, &settings.download_strategy)
        .await?;
    let missing = inventory.missing_bytes;
    Ok(ModelPreparationPlan {
        weights: dialogue::matches(backend, resolved.id()).then(dialogue::weights),
        fingerprint: inventory.fingerprint,
        download_bytes: missing as f64,
        peak_additional_bytes: peak_additional_bytes(missing),
        cache_dir: config.cache_dir.display().to_string(),
        available_bytes: super::inventory::available_for(&config.cache_dir).ok(),
    })
}

/// Bind confirmation to the selected source, storage roots and resource inventory.
fn download_fingerprint(
    config: &talechime::DownloadConfig,
    strategy: &DownloadStrategy,
    (backend, model): (&str, &str),
    missing: u64,
    inventory: &str,
    data_dir: &std::path::Path,
    app_cache_dir: &std::path::Path,
) -> String {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    for value in [
        config.cache_dir.to_string_lossy().as_ref(),
        data_dir.to_string_lossy().as_ref(),
        app_cache_dir.to_string_lossy().as_ref(),
        config
            .endpoint
            .as_deref()
            .unwrap_or(crate::download_sources::OFFICIAL_HF_ENDPOINT),
        backend,
        model,
        inventory,
    ] {
        hash.update((value.len() as u64).to_le_bytes());
        hash.update(value.as_bytes());
    }
    // The normalized client endpoint above binds the mirror or custom base URL.
    // Also bind intent, even when two strategies resolve to the same URL.
    hash.update(match strategy {
        DownloadStrategy::Auto => "auto",
        DownloadStrategy::Official => "official",
        DownloadStrategy::Mirror { .. } => "mirror",
        DownloadStrategy::Custom { .. } => "custom",
    });
    hash.update(missing.to_le_bytes());
    format!("{:x}", hash.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn download_confirmation_binds_source_storage_and_inventory() {
        let root = tempfile::tempdir().unwrap();
        let mut config = talechime::DownloadConfig {
            cache_dir: root.path().join("a"),
            endpoint: None,
            token: None,
        };
        let data = root.path().join("data");
        let app_cache = root.path().join("app-cache");
        let fingerprint = |config: &talechime::DownloadConfig, missing| {
            download_fingerprint(
                config,
                &DownloadStrategy::Auto,
                ("moss", "nano"),
                missing,
                "inventory-a",
                &data,
                &app_cache,
            )
        };
        let original = fingerprint(&config, 100);
        let fixed = |strategy| {
            download_fingerprint(
                &config,
                &strategy,
                ("moss", "nano"),
                100,
                "inventory-a",
                &data,
                &app_cache,
            )
        };
        assert_ne!(
            fixed(DownloadStrategy::Official),
            fixed(DownloadStrategy::Custom {
                endpoint: crate::download_sources::OFFICIAL_HF_ENDPOINT.into()
            })
        );
        assert_ne!(original, fingerprint(&config, 99));
        assert_ne!(
            original,
            download_fingerprint(
                &config,
                &DownloadStrategy::Official,
                ("moss", "nano"),
                100,
                "inventory-a",
                &data,
                &app_cache
            )
        );
        assert_ne!(
            original,
            download_fingerprint(
                &config,
                &DownloadStrategy::Auto,
                ("moss", "nano"),
                100,
                "inventory-b",
                &data,
                &app_cache
            )
        );
        assert_ne!(
            original,
            download_fingerprint(
                &config,
                &DownloadStrategy::Auto,
                ("moss", "nano"),
                100,
                "inventory-a",
                &root.path().join("other-data"),
                &app_cache
            )
        );
        assert_ne!(
            original,
            download_fingerprint(
                &config,
                &DownloadStrategy::Auto,
                ("moss", "nano"),
                100,
                "inventory-a",
                &data,
                &root.path().join("other-cache")
            )
        );
        config.endpoint = Some("https://mirror.example".into());
        assert_ne!(original, fingerprint(&config, 100));
        config.endpoint = None;
        config.cache_dir = root.path().join("b");
        assert_ne!(original, fingerprint(&config, 100));
    }
}
