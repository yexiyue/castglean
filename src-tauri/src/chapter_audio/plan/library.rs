//! Confirmed project choices only. Never consult automatic routing for a clone.
use super::*;
use crate::engine::{EngineState, ModelEntry, ResourceState};
use crate::voice_binding::CloneRoute;
use sea_orm::ConnectionTrait;

type Failure = (ChapterAudioBlockerKind, String);
pub(super) type Choices = HashMap<BindingTarget, Result<UnitConfig, Failure>>;

fn validate(
    binding: &BindingView,
    route: &CloneRoute,
    entry: Option<&ModelEntry>,
    revision: Option<&str>,
    device: Result<InferenceDevice, ChapterAudioBlockerKind>,
    asset: Option<&talechime::VoiceAsset>,
) -> Result<UnitConfig, Failure> {
    let detail = || {
        format!(
            "{}/{}（请检查已确认的克隆模型、修订和设备）",
            route.backend, route.model
        )
    };
    let unavailable = || (ChapterAudioBlockerKind::ResourceNotReady, detail());
    let entry = entry.ok_or_else(unavailable)?;
    let device = device.map_err(|kind| (kind, detail()))?;
    if !revision.is_some_and(|rev| route.matches_model(&entry.backend, &entry.model, rev))
        || !entry.capabilities.reference_cloning
        || entry.resource != ResourceState::Ready
        || !entry.available_devices.contains(&device)
        || device == InferenceDevice::Cuda
    {
        return Err(unavailable());
    }
    let asset = asset
        .filter(|a| {
            route.matches_reference(a)
                && matches!(&binding.voice,Some(VoiceRef::Library{id}) if id==a.id())
        })
        .ok_or_else(|| {
            (
                ChapterAudioBlockerKind::VoiceMissing,
                "参考录音或转写缺失或已更改，请重新试听确认".into(),
            )
        })?;
    Ok(UnitConfig {
        narration: None,
        engine: EngineConfig {
            backend: route.backend.clone(),
            model: route.model.clone(),
            text_semantics: route.revision.clone(),
            device,
        },
        reference: Some(Reference {
            id: asset.id().into(),
            fingerprint: asset.fingerprint().into(),
            binding_id: binding.binding_id.clone(),
            binding_revision: binding.revision,
        }),
        // Preset style support is not evidence for the cloning path.
        style: NarrationStyle::Off {},
    })
}

pub(super) async fn resolve(
    engine: &EngineState,
    bindings: &[BindingView],
    used: &HashSet<BindingTarget>,
    select: impl Fn(
        &BindingTarget,
        &ModelEntry,
        &str,
    ) -> Result<InferenceDevice, ChapterAudioBlockerKind>,
) -> Result<Choices, ChapterAudioError> {
    let requested: Vec<_> = bindings
        .iter()
        .filter(|b| used.contains(&b.target))
        .filter_map(|binding| {
            let VoiceRef::Library { id } = binding.voice.as_ref()? else {
                return None;
            };
            Some((binding, id, binding.clone_route.as_ref()?))
        })
        .collect();
    if requested.is_empty() {
        return Ok(Choices::new());
    }
    let registry = engine
        .registry()
        .map_err(|_| ChapterAudioError::ReadFailed)?;
    let entries = crate::engine::catalog::scan_matching_models(
        engine,
        &registry,
        |backend, model, cloning| {
            cloning
                && requested
                    .iter()
                    .any(|(_, _, c)| c.backend == backend && c.model == model)
        },
    )
    .await
    .map_err(|_| ChapterAudioError::ReadFailed)?;
    let _read = crate::voices::lock_catalog();
    let library = talechime::VoiceLibrary::open(engine.voice_library_root()).ok();
    Ok(requested
        .into_iter()
        .map(|(binding, id, c)| {
            let entry = entries
                .iter()
                .find(|e| e.backend == c.backend && e.model == c.model);
            let revision = crate::engine::catalog::text_revision(&registry, &c.backend, &c.model);
            let asset = library.as_ref().and_then(|l| l.get(id).ok());
            (
                binding.target.clone(),
                validate(
                    binding,
                    c,
                    entry,
                    revision.as_deref(),
                    entry
                        .ok_or(ChapterAudioBlockerKind::ResourceNotReady)
                        .and_then(|e| select(&binding.target, e, &c.revision)),
                    asset.as_ref(),
                ),
            )
        })
        .collect())
}

impl UnitConfig {
    // Segmentation adds per-unit narration and style after the binding is resolved.
    fn same_route(&self, other: &Self) -> bool {
        self.reference == other.reference && self.engine == other.engine
    }

    /// Adoption compares binding identity without requiring the model or files
    /// to remain installed for playback.
    pub(in crate::chapter_audio) fn matches_binding(&self, binding: &BindingView) -> bool {
        let (Some(reference), Some(route)) = (&self.reference, &binding.clone_route) else {
            return false;
        };
        binding.binding_id == reference.binding_id
            && binding.revision == reference.binding_revision
            && matches!(&binding.voice, Some(VoiceRef::Library{id}) if id==&reference.id)
            && route.fingerprint == reference.fingerprint
            && route.matches_model(
                &self.engine.backend,
                &self.engine.model,
                &self.engine.text_semantics,
            )
    }
}

impl Reference {
    pub(in crate::chapter_audio) fn valid(&self) -> bool {
        self.id.parse::<talechime::VoiceId>().is_ok()
            && !self.binding_id.is_empty()
            && self.binding_revision > 0
            && self.fingerprint.len() == 64
            && self.fingerprint.bytes().all(|b| b.is_ascii_hexdigit())
    }

    /// Install the bytes we verified, never resolve a mutable id a second time.
    pub(in crate::chapter_audio) fn candidate(
        &self,
        library: &talechime::VoiceLibrary,
    ) -> Result<talechime::VoiceCandidate, String> {
        let _read = crate::voices::lock_catalog();
        library
            .load_reference(&self.id, &self.fingerprint)
            .map_err(|_| "missing, changed or corrupt voice reference".into())
    }
}

/// Called under the SQLite writer lock for generation, derivation and resume.
pub(in crate::chapter_audio) async fn recheck(
    db: &impl ConnectionTrait,
    project: &str,
    chapter: &str,
    engine: &EngineState,
    plan: &Plan,
) -> Result<(), ChapterAudioError> {
    let mut expected = HashMap::new();
    let mut groups = None;
    for unit in &plan.units {
        let Some(config) = unit.config.as_ref().filter(|c| c.reference.is_some()) else {
            continue;
        };
        let owner = match &unit.target {
            PlanTarget::Binding(owner) => owner.clone(),
            PlanTarget::Group { id, .. } => {
                if groups.is_none() {
                    let source =
                        crate::chapter_analysis::analysis_binding(db, project, chapter).await?;
                    groups = Some(group_voices::read(db, &source).await?);
                }
                if groups.as_ref().is_some_and(|settings| {
                    settings.iter().any(|g| {
                        g.group_id == *id
                            && g.range.as_ref().is_none_or(|r| {
                                r.start <= unit.range.start && unit.range.end <= r.end
                            })
                    })
                }) {
                    return Err(ChapterAudioError::Conflict);
                }
                BindingTarget::Narrator
            }
        };
        if expected
            .insert(owner, config)
            .is_some_and(|old| !old.same_route(config))
        {
            return Err(ChapterAudioError::Conflict);
        }
    }
    if expected.is_empty() {
        return Ok(());
    }
    let bindings = crate::voice_binding::project_bindings(db, project).await?;
    let used = expected.keys().cloned().collect();
    let current = resolve(engine, &bindings, &used, |target, _, _| {
        Ok(expected[target].engine.device)
    })
    .await?;
    if expected.into_iter().any(|(owner, config)| {
        current
            .get(&owner)
            .and_then(|c| c.as_ref().ok())
            .is_none_or(|live| !config.same_route(live))
    }) {
        return Err(ChapterAudioError::Conflict);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::ModelCapabilities;
    fn wav(sample: i16) -> Vec<u8> {
        let mut bytes = std::io::Cursor::new(Vec::new());
        let mut writer = hound::WavWriter::new(
            &mut bytes,
            hound::WavSpec {
                channels: 1,
                sample_rate: 24000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        for _ in 0..24000 {
            writer.write_sample(sample).unwrap();
        }
        writer.finalize().unwrap();
        bytes.into_inner()
    }
    #[test]
    fn concurrent_reference_reads_do_not_contend_for_the_sdk_file_lock() {
        let root = tempfile::tempdir().unwrap();
        let library = talechime::VoiceLibrary::open(root.path()).unwrap();
        let asset = library
            .create(
                "test",
                "测试",
                &wav(500),
                "测试",
                None,
                talechime::VoiceSource::Imported,
            )
            .unwrap();
        let reference = Reference {
            id: asset.id().into(),
            fingerprint: asset.fingerprint().into(),
            binding_id: "narrator".into(),
            binding_revision: 1,
        };
        let start = std::sync::Barrier::new(4);
        std::thread::scope(|threads| {
            for _ in 0..4 {
                threads.spawn(|| {
                    start.wait();
                    for _ in 0..4 {
                        reference.candidate(&library).unwrap();
                    }
                });
            }
        });
    }

    #[test]
    fn clone_requires_confirmed_model_device_and_unchanged_reference() {
        let root = tempfile::tempdir().unwrap();
        let library = talechime::VoiceLibrary::open(root.path()).unwrap();
        let create = |sample, text| {
            library.create(
                "voice-a",
                "测试",
                &wav(sample),
                text,
                None,
                talechime::VoiceSource::Imported,
            )
        };
        assert!(create(1, "   ").is_err());
        let asset = create(1, "公开测试短句").unwrap();
        let choice = CloneRoute {
            backend: "qwen".into(),
            model: "1.7b-base".into(),
            revision: "rev".into(),
            fingerprint: asset.fingerprint().into(),
        };
        let binding = BindingView {
            binding_id: "binding".into(),
            target: BindingTarget::Narrator,
            revision: 1,
            voice: Some(VoiceRef::Library {
                id: "voice-a".into(),
            }),
            clone_route: Some(choice.clone()),
            origin: None,
            updated_at: "1".into(),
        };
        let mut entry = ModelEntry {
            purpose: crate::engine::ModelPurpose::Speech,
            technical_spec: None,
            design: None,
            backend: "qwen".into(),
            model: "1.7b-base".into(),
            name: "test".into(),
            compiled_devices: vec![InferenceDevice::Cpu],
            available_devices: vec![InferenceDevice::Cpu],
            voice_catalog: vec![],
            default_voice: String::new(),
            voices: 0,
            capabilities: ModelCapabilities {
                preset: false,
                reference_cloning: true,
                style: false,
                narration_style: false,
            },
            style_spec: None,
            resource: ResourceState::Ready,
            unavailable_reason: None,
        };
        let check = |entry: &ModelEntry, asset: &talechime::VoiceAsset| {
            validate(
                &binding,
                &choice,
                Some(entry),
                Some("rev"),
                Ok(InferenceDevice::Cpu),
                Some(asset),
            )
        };
        let config = check(&entry, &asset).unwrap();
        let mut planned = config.clone();
        planned.narration = Some(NarrationRevision::ContinuousV2);
        assert!(planned.same_route(&config));
        assert!(!planned.matches_plan(&config));
        planned.narration = Some(NarrationRevision::StableV1);
        assert!(planned.same_route(&config));
        planned.reference.as_mut().unwrap().binding_revision += 1;
        assert!(!planned.same_route(&config));
        planned.reference = config.reference.clone();
        planned.engine.model = "other".into();
        assert!(!planned.same_route(&config));
        let reference = config.reference.as_ref().unwrap();
        library
            .describe(asset.id(), Some("编辑后的显示说明"))
            .unwrap();
        let edited = library.get(asset.id()).unwrap();
        assert!(check(&entry, &edited).is_ok());
        assert_eq!(
            reference.candidate(&library).unwrap().asset().fingerprint(),
            asset.fingerprint()
        );
        assert!(
            validate(
                &binding,
                &choice,
                Some(&entry),
                Some("other"),
                Ok(InferenceDevice::Cpu),
                Some(&asset)
            )
            .is_err()
        );
        assert!(
            validate(
                &binding,
                &choice,
                Some(&entry),
                Some("rev"),
                Ok(InferenceDevice::Metal),
                Some(&asset)
            )
            .is_err()
        );
        entry.capabilities.reference_cloning = false;
        assert!(check(&entry, &asset).is_err());
        entry.capabilities.reference_cloning = true;
        entry.available_devices.clear();
        assert!(check(&entry, &asset).is_err());
        entry.available_devices.push(InferenceDevice::Cpu);
        entry.resource = ResourceState::Missing { missing_bytes: 1. };
        assert!(check(&entry, &asset).is_err());
        entry.resource = ResourceState::Ready;
        for (sample, text) in [(1, "转写改变"), (2, "公开测试短句")] {
            library.remove("voice-a").unwrap();
            assert!(reference.candidate(&library).is_err());
            let replacement = create(sample, text).unwrap();
            assert!(matches!(
                check(&entry, &replacement),
                Err((ChapterAudioBlockerKind::VoiceMissing, _))
            ));
            assert!(reference.candidate(&library).is_err());
        }
    }

    #[tokio::test]
    async fn qwen_reuses_and_rebuilds_the_same_materialized_reference() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let library = talechime::VoiceLibrary::open(root.path().join("voices"))?;
        let asset = library.create(
            "test",
            "测试",
            &wav(500),
            "公开测试短句",
            None,
            talechime::VoiceSource::Imported,
        )?;
        let reference = Reference {
            id: asset.id().into(),
            fingerprint: asset.fingerprint().into(),
            binding_id: "binding".into(),
            binding_revision: 1,
        };
        for (dir, was_cached) in [("initial", false), ("initial", true), ("rebuilt", false)] {
            let state = EngineState::new(
                root.path().join("settings.json"),
                root.path().join("hub"),
                root.path().join(dir),
                root.path().join("cache"),
            );
            let registry = state.registry()?;
            let studio = talechime::VoiceStudio::at_registry(&registry, library.root())?;
            let candidate = reference
                .candidate(studio.library())
                .map_err(anyhow::Error::msg)?;
            let fresh = || {
                registry.reference_fresh(
                    "qwen",
                    Some("1.7b-base"),
                    candidate.asset().id(),
                    asset.fingerprint(),
                )
            };
            assert_eq!(fresh(), was_cached);
            let id = studio
                .install_candidate_for("qwen", Some("1.7b-base"), &candidate)
                .await?;
            assert_eq!(id, format!("custom:{}", reference.fingerprint));
            assert!(fresh());
        }
        Ok(())
    }
}
