//! Optional CPU classifiers. Model preparation uses the engine's pinned Hub client.
mod ecapa;
use super::{EngineState, InferenceDevice, ModelCapabilities, ModelEntry, inventory};
use castglean_voice_analysis::{Classifier, Kind};
pub(crate) use ecapa::{Comparator, ENCODER, LABELS};
use std::path::{Path, PathBuf};
use talechime::PinnedFile as ModelFile;
use talechime::{PinnedManifest, ResourceInventory, ResourceStatus};

pub(crate) const BACKEND: &str = "voice-analysis";
const FILE: &str = "onnx/model_quantized.onnx";
#[derive(Clone, Copy)]
enum Resource {
    Classifier(Kind),
    Encoder,
    Centers,
}
#[derive(Clone, Copy)]
pub(crate) struct Model {
    pub id: &'static str,
    name: &'static str,
    kind: Resource,
    repo: &'static str,
    revision: &'static str,
    file: &'static ModelFile,
}

pub(crate) const MODELS: [Model; 2] = [
    Model {
        id: "speaker-gender",
        name: "Speaker Gender",
        kind: Resource::Classifier(Kind::Gender),
        repo: "empiriolabsai/speaker-gender",
        revision: "ba8aead476ae327c9edd2b3f7e880dfed85fef99",
        file: &ModelFile {
            name: FILE,
            size: 356452444,
            sha256: "ea81c4486efd39cd529fd15d6b5547046c6f52b53954027622a6a04e6c9c72c2",
        },
    },
    Model {
        id: "speaker-age",
        name: "Speaker Age",
        kind: Resource::Classifier(Kind::Age),
        repo: "empiriolabsai/speaker-age",
        revision: "ce82c3d204c68fb8e1379c382eee90e74b963d65",
        file: &ModelFile {
            name: FILE,
            size: 817981705,
            sha256: "8f3510dc6058baac182295485c859ce94736418b4c52a7196c3208d9771749c5",
        },
    },
];

pub(crate) fn all() -> impl Iterator<Item = Model> {
    MODELS.into_iter().chain([ENCODER, LABELS])
}
pub(crate) fn resolve(backend: &str, id: &str) -> Option<Model> {
    all().find(|m| backend == BACKEND && m.id == id)
}

impl Model {
    pub(super) fn manifest(self) -> PinnedManifest {
        PinnedManifest {
            repo: self.repo,
            revision: self.revision,
            files: std::slice::from_ref(self.file),
        }
    }
    pub(crate) fn present(self, cache: &Path) -> bool {
        self.manifest().present(cache)
    }
    fn read_bytes(self, cache: &Path) -> anyhow::Result<Vec<u8>> {
        self.manifest().read_verified(cache, self.file.name)
    }
    fn required(self, cache: &Path) -> anyhow::Result<PathBuf> {
        self.manifest()
            .verified_path(cache, self.file.name)?
            .ok_or_else(|| anyhow::anyhow!("invalid voice analysis resource"))
    }
    pub(crate) fn classifier_kind(self) -> Option<Kind> {
        match self.kind {
            Resource::Classifier(kind) => Some(kind),
            _ => None,
        }
    }
    pub(crate) fn load(self, cache: &Path) -> anyhow::Result<Classifier> {
        let Some(kind) = self.classifier_kind() else {
            anyhow::bail!("not a classifier")
        };
        Classifier::load(kind, &self.required(cache)?)
    }
    pub(super) async fn inspect(
        self,
        cache: &Path,
    ) -> anyhow::Result<(ResourceStatus, ResourceInventory)> {
        let scan = self.manifest().inspect(cache).await?;
        Ok((scan.status, scan.inventory))
    }

    pub(super) async fn verify(self, cache: &Path) -> anyhow::Result<()> {
        let cache = cache.to_owned();
        tokio::task::spawn_blocking(move || match self.kind {
            Resource::Classifier(_) => self.load(&cache)?.verify(),
            kind => ecapa::verify(kind, &cache),
        })
        .await?
    }
}
pub(super) async fn entries(state: &EngineState) -> anyhow::Result<Vec<ModelEntry>> {
    let cache = state.download_config()?.cache_dir;
    let mut entries = Vec::new();
    for model in all() {
        let resource = inventory::from_scan(model.inspect(&cache).await.map(|scan| scan.0));
        entries.push(ModelEntry {
            purpose: super::ModelPurpose::VoiceAnalysis,
            technical_spec: None,
            design: None,
            backend: BACKEND.into(),
            model: model.id.into(),
            name: model.name.into(),
            compiled_devices: vec![InferenceDevice::Cpu],
            available_devices: vec![InferenceDevice::Cpu],
            voice_catalog: vec![],
            default_voice: String::new(),
            capabilities: ModelCapabilities {
                preset: false,
                reference_cloning: false,
                narration_style: false,
                style: false,
            },
            style_spec: None,
            voices: 0,
            resource,
            unavailable_reason: None,
        });
    }
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{
        ResourceKey,
        preparation::{self, Target},
    };
    use talechime::Event;
    use tokio::sync::mpsc;
    fn host(root: &Path) -> EngineState {
        EngineState::new(
            root.join("settings.json"),
            root.join("hub"),
            root.join("data"),
            root.join("app-cache"),
        )
    }
    #[tokio::test]
    async fn voice_models_have_separate_confirmations_and_detect_corruption() -> anyhow::Result<()>
    {
        let root = tempfile::tempdir()?;
        let state = host(root.path());
        let registry = state.registry()?;
        assert!(Target::resolve(&registry, BACKEND, Some("other")).is_err());
        let mut keys = std::collections::HashSet::new();
        let mut plans = std::collections::HashSet::new();
        for entry in entries(&state).await? {
            assert_eq!(entry.purpose, crate::engine::ModelPurpose::VoiceAnalysis);
            assert!(entry.design.is_none());
        }
        for model in all() {
            assert_eq!(model.manifest().files, std::slice::from_ref(model.file));
            let key = ResourceKey::model(BACKEND, model.id);
            assert!(key.valid() && keys.insert(key));
            let plan = preparation::plan(&state, BACKEND, Some(model.id)).await?;
            assert_eq!(plan.download_bytes, model.file.size as f64);
            assert!(plans.insert(plan.fingerprint));
            let cache = &state.default_cache_dir;
            let path = cache
                .join(format!("models--{}", model.repo.replace('/', "--")))
                .join("snapshots")
                .join(model.revision)
                .join(model.file.name);
            std::fs::create_dir_all(path.parent().unwrap())?;
            std::fs::write(&path, b"partial")?;
            assert!(!model.present(cache));
            if !matches!(model.kind, Resource::Classifier(_)) {
                std::fs::File::create(&path)?.set_len(model.file.size)?;
                assert!(model.present(cache));
                assert!(model.read_bytes(cache).is_err());
            }
            assert!(model.verify(cache).await.is_err());
            assert!(matches!(
                preparation::status(&registry, BACKEND, model.id).await?,
                ResourceStatus::Missing { .. }
            ));
        }
        Ok(())
    }
    #[tokio::test]
    #[ignore = "Downloads pinned analysis resources into an isolated Hub cache"]
    async fn prepare_and_verify_voice_models() -> anyhow::Result<()> {
        let root = PathBuf::from(std::env::var_os("CASTGLEAN_TEST_MODEL_ROOT").unwrap());
        let state = host(&root);
        state.settings.lock().unwrap().download_endpoint =
            Some(std::env::var("CASTGLEAN_TEST_ENDPOINT")?);
        let registry = state.registry()?;
        for model in all().filter(|model| {
            std::env::var_os("CASTGLEAN_TEST_ECAPA_ONLY").is_none()
                || !matches!(model.kind, Resource::Classifier(_))
        }) {
            let target = Target::resolve(&registry, BACKEND, Some(model.id))?;
            let preview = preparation::plan(&state, BACKEND, Some(model.id)).await?;
            let (confirmed, transfer) = target
                .plan_download(&registry, &state.download_config()?)
                .await?;
            assert_eq!(preview.fingerprint, confirmed.fingerprint);
            let (tx, mut rx) = mpsc::channel(16);
            let collect = async {
                let mut last = 0;
                while let Some(event) = rx.recv().await {
                    if let Event::ModelProgress {
                        downloaded, total, ..
                    } = event
                    {
                        assert_eq!(total, model.file.size);
                        last = downloaded;
                    }
                }
                last
            };
            let (result, bytes) = tokio::join!(transfer.prepare(tx), collect);
            result?;
            assert_eq!(bytes, confirmed.missing_bytes);
            assert_eq!(
                preparation::plan(&state, BACKEND, Some(model.id))
                    .await?
                    .download_bytes,
                0.
            );
            target.verify().await.unwrap();
        }
        Ok(())
    }
}
