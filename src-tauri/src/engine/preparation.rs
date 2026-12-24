//! Application-owned preparation contract; SDK types never cross IPC.
use super::{EngineState, asr, emotion, voice_models};
use serde::Serialize;
use talechime::{Event, Registry, ResourceInventory, ResourceStatus};
use tokio::sync::mpsc;

/// Only the model-specific operations differ. Admission,
/// confirmation, task ownership and progress all stay in the engine thread.
pub(super) enum Target {
    Speech(Box<talechime::ResolvedModel>),
    Voice {
        model: voice_models::Model,
        downloads: talechime::Downloads,
        missing: bool,
    },
    Emotion {
        downloads: talechime::Downloads,
        // Freeze the exact missing files at confirmation. If a cached file
        // disappears later, the final scan reports it for the next plan.
        missing: Vec<castglean_emotion::ModelFile>,
    },
    Asr {
        downloads: talechime::Downloads,
        missing: Vec<castglean_emotion::ModelFile>,
    },
}

impl Target {
    pub(super) fn resolve(
        registry: &Registry,
        backend: &str,
        model: Option<&str>,
    ) -> anyhow::Result<Self> {
        if let Some(model) = voice_models::resolve(backend, model.unwrap_or_default()) {
            Ok(Self::Voice {
                model,
                downloads: registry.downloads().clone(),
                missing: false,
            })
        } else if emotion::matches(backend, model.unwrap_or_default()) {
            Ok(Self::Emotion {
                downloads: registry.downloads().clone(),
                missing: vec![],
            })
        } else if asr::matches(backend, model.unwrap_or_default()) {
            Ok(Self::Asr {
                downloads: registry.downloads().clone(),
                missing: vec![],
            })
        } else {
            Ok(Self::Speech(Box::new(registry.resolve(backend, model)?)))
        }
    }

    pub(super) fn id(&self) -> &str {
        match self {
            Self::Speech(model) => model.capabilities().model.as_deref().unwrap_or_default(),
            Self::Emotion { .. } => emotion::MODEL,
            Self::Asr { .. } => asr::MODEL,
            Self::Voice { model, .. } => model.id,
        }
    }

    pub(super) fn peak_additional_bytes(&self, missing: u64) -> f64 {
        // The pinned Hub client publishes a copy of each blob on Windows.
        if cfg!(windows) && !matches!(self, Self::Speech(_)) {
            return (missing * 2) as f64;
        }
        missing as f64
    }

    /// Both preview and confirmation bind the same source, paths and files.
    /// Keep the approved subset for transfer, never rescan to expand it.
    pub(super) async fn plan_download(
        &mut self,
        registry: &Registry,
        config: &talechime::DownloadConfig,
    ) -> anyhow::Result<ResourceInventory> {
        let (backend, model_id, inventory) = match self {
            Self::Speech(model) => {
                let caps = model.capabilities();
                let id = caps.model.as_deref().unwrap_or_default();
                let inventory = registry.resource_inventory(&caps.backend, Some(id)).await?;
                (caps.backend.as_str(), id, inventory)
            }
            Self::Voice {
                model,
                downloads,
                missing,
            } => {
                let (_, inventory) = model.inspect(downloads.cache_dir()).await?;
                *missing = inventory.missing_bytes > 0;
                (voice_models::BACKEND, model.id, inventory)
            }
            Self::Emotion { downloads, missing } => {
                let scan = emotion::inspect(downloads.cache_dir()).await?;
                *missing = scan.missing;
                (emotion::BACKEND, emotion::MODEL, scan.inventory)
            }
            Self::Asr { downloads, missing } => {
                let scan = asr::inspect(downloads.cache_dir()).await?;
                *missing = scan.missing;
                (asr::BACKEND, asr::MODEL, scan.inventory)
            }
        };
        let fingerprint = download_fingerprint(
            config,
            backend,
            model_id,
            inventory.missing_bytes,
            &inventory.fingerprint,
            registry.root(),
            registry.cache(),
        );
        Ok(ResourceInventory {
            fingerprint,
            ..inventory
        })
    }

    pub(super) async fn prepare_resources(&self, tx: mpsc::Sender<Event>) -> anyhow::Result<()> {
        match self {
            Self::Speech(model) => model.prepare_resources(tx).await,
            Self::Voice {
                model,
                downloads,
                missing,
            } => {
                if *missing {
                    model.prepare(downloads, tx).await
                } else {
                    Ok(())
                }
            }
            Self::Emotion { downloads, missing } => emotion::prepare(downloads, missing, tx).await,
            Self::Asr { downloads, missing } => asr::prepare(downloads, missing, tx).await,
        }
    }

    pub(super) async fn verify(&self) -> Result<(), String> {
        let model = match self {
            Self::Speech(model) => model,
            Self::Voice {
                model, downloads, ..
            } => {
                return model
                    .verify(downloads.cache_dir())
                    .await
                    .map_err(|_| "音色分析模型文件缺失、损坏或无法运行".into());
            }
            Self::Emotion { downloads, .. } => {
                return emotion::verify(downloads.cache_dir())
                    .await
                    .map_err(|_| "情绪模型文件缺失、损坏或无法加载".into());
            }
            Self::Asr { downloads, .. } => {
                return asr::verify(downloads.cache_dir())
                    .await
                    .map_err(|_| "语音识别模型文件缺失、损坏或无法加载".into());
            }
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

pub(super) async fn status(
    registry: &Registry,
    backend: &str,
    model: &str,
) -> anyhow::Result<ResourceStatus> {
    if let Some(model) = voice_models::resolve(backend, model) {
        Ok(model.inspect(registry.downloads().cache_dir()).await?.0)
    } else if emotion::matches(backend, model) {
        Ok(emotion::inspect(registry.downloads().cache_dir())
            .await?
            .status)
    } else if asr::matches(backend, model) {
        Ok(asr::inspect(registry.downloads().cache_dir()).await?.status)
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
}
pub(crate) async fn plan(
    state: &EngineState,
    backend: &str,
    model: Option<&str>,
) -> anyhow::Result<ModelPreparationPlan> {
    let settings = state.settings()?;
    let config = settings.download_config(&state.default_cache_dir)?;
    let registry = state.registry_for(&settings)?;
    let mut resolved = Target::resolve(&registry, backend, model)?;
    let inventory = resolved.plan_download(&registry, &config).await?;
    let missing = inventory.missing_bytes;
    Ok(ModelPreparationPlan {
        fingerprint: inventory.fingerprint,
        download_bytes: missing as f64,
        peak_additional_bytes: resolved.peak_additional_bytes(missing),
        cache_dir: config.cache_dir.display().to_string(),
        available_bytes: super::inventory::available_for(&config.cache_dir).ok(),
    })
}

/// Opaque confirmation identity; raw source credentials never leave this module.
fn download_fingerprint(
    config: &talechime::DownloadConfig,
    backend: &str,
    model: &str,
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
            .unwrap_or("https://huggingface.co"),
        config.token.as_deref().unwrap_or(""),
        backend,
        model,
        inventory,
    ] {
        hash.update((value.len() as u64).to_le_bytes());
        hash.update(value.as_bytes());
    }
    hash.update(missing.to_le_bytes());
    format!("{:x}", hash.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn download_confirmation_binds_source_credentials_cache_and_inventory_without_disclosing_them()
    {
        let root = tempfile::tempdir().unwrap();
        let mut config = talechime::DownloadConfig {
            cache_dir: root.path().join("a"),
            endpoint: None,
            token: Some("private-test-token".into()),
        };
        let data = root.path().join("data");
        let app_cache = root.path().join("app-cache");
        let fingerprint = |config: &talechime::DownloadConfig, missing| {
            download_fingerprint(
                config,
                "moss",
                "nano",
                missing,
                "inventory-a",
                &data,
                &app_cache,
            )
        };
        let original = fingerprint(&config, 100);
        assert!(!original.contains("private-test-token"));
        assert_ne!(original, fingerprint(&config, 99));
        assert_ne!(
            original,
            download_fingerprint(
                &config,
                "moss",
                "nano",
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
                "moss",
                "nano",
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
                "moss",
                "nano",
                100,
                "inventory-a",
                &data,
                &root.path().join("other-cache")
            )
        );
        config.token = Some("another-private-token".into());
        assert_ne!(original, fingerprint(&config, 100));
        config.token = Some("private-test-token".into());
        config.endpoint = Some("https://mirror.example".into());
        assert_ne!(original, fingerprint(&config, 100));
        config.endpoint = None;
        config.cache_dir = root.path().join("b");
        assert_ne!(original, fingerprint(&config, 100));
    }
}
