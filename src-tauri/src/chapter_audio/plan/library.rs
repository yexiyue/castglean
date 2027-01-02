//! Confirmed project choices only. Never consult automatic routing for a clone.
use super::*;
use crate::engine::{EngineState, ModelEntry, ResourceState};
use crate::voice_binding::CloneRoute;
use crate::voices::versions::FrozenVersions;
use sea_orm::ConnectionTrait;

type Failure = (ChapterAudioBlockerKind, String);
pub(super) type Choices = HashMap<BindingTarget, Result<Choice, Failure>>;

pub(super) struct Choice {
    pub config: UnitConfig,
    pub versions: Option<FrozenVersions>,
}

fn validate(
    binding: &BindingView,
    route: &CloneRoute,
    entry: Option<&ModelEntry>,
    revision: Option<&str>,
    device: Result<InferenceDevice, ChapterAudioBlockerKind>,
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
        // Worker inference is admitted by the isolated registry, not the CPU host.
        || (!matches!(device, InferenceDevice::Cuda | InferenceDevice::Rocm) && !entry.available_devices.contains(&device))
    {
        return Err(unavailable());
    }
    let Some(VoiceRef::Library { id }) = &binding.voice else {
        return Err((
            ChapterAudioBlockerKind::VoiceMissing,
            "请重新选择克隆音色".into(),
        ));
    };
    // Only the planned units tell us which files are actually needed.
    Ok(UnitConfig {
        report: None,
        narration: None,
        engine: EngineConfig {
            backend: route.backend.clone(),
            model: route.model.clone(),
            text_semantics: route.revision.clone(),
            device,
        },
        reference: Some(Reference {
            id: id.clone(),
            fingerprint: route.fingerprint.clone(),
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
            let VoiceRef::Library { .. } = binding.voice.as_ref()? else {
                return None;
            };
            Some((binding, binding.clone_route.as_ref()?))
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
                    .any(|(_, c)| c.backend == backend && c.model == model)
        },
    )
    .await
    .map_err(|_| ChapterAudioError::ReadFailed)?;
    Ok(requested
        .into_iter()
        .map(|(binding, c)| {
            let entry = entries
                .iter()
                .find(|e| e.backend == c.backend && e.model == c.model);
            let revision = crate::engine::catalog::text_revision(&registry, &c.backend, &c.model);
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
                )
                .map(|config| Choice {
                    config,
                    versions: c.versions.clone(),
                }),
            )
        })
        .collect())
}

impl UnitConfig {
    /// Adoption compares binding identity without requiring the model or files
    /// to remain installed for playback.
    pub(in crate::chapter_audio) fn matches_binding(&self, binding: &BindingView) -> bool {
        let (Some(reference), Some(route)) = (&self.reference, &binding.clone_route) else {
            return false;
        };
        binding.binding_id == reference.binding_id
            && binding.revision == reference.binding_revision
            && matches!(&binding.voice, Some(VoiceRef::Library{id}) if id==&reference.id)
            && route.versions.as_ref().map_or_else(
                || route.fingerprint == reference.fingerprint,
                |versions| {
                    versions.default_version == reference.fingerprint
                        || versions
                            .mappings
                            .iter()
                            .any(|mapping| mapping.version == reference.fingerprint)
                },
            )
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
        crate::voices::versions::load(library, &self.id, &self.fingerprint)
            .map_err(|_| "missing, changed or corrupt voice reference".into())
    }
}

/// Validate each selected recording once per backend, after overrides and
/// whitespace filtering. The SDK candidate ID may be the content fingerprint.
fn reference_blockers(
    plan: &Plan,
    root: &std::path::Path,
    characters: &[Character],
) -> Vec<ChapterAudioBlocker> {
    let library = std::cell::LazyCell::new(|| talechime::VoiceLibrary::open(root).ok());
    let mut checked = HashMap::new();
    let mut blockers: Vec<ChapterAudioBlocker> = Vec::new();
    let mut reported = HashMap::new();
    let names = names_of(characters);
    for unit in &plan.units {
        let Some(config) = &unit.config else { continue };
        let Some(reference) = &config.reference else {
            continue;
        };
        let key = (
            &reference.id,
            &reference.fingerprint,
            &config.engine.backend,
            &config.engine.model,
        );
        let valid = checked.entry(key).or_insert_with(|| {
            library
                .as_ref()
                .and_then(|lib| reference.candidate(lib).ok())
                .is_some_and(|candidate| {
                    let asset = candidate.asset();
                    asset.fingerprint() == reference.fingerprint
                        && crate::voices::supports_reference(
                            &config.engine.backend,
                            &config.engine.model,
                            asset,
                        )
                })
        });
        if !*valid {
            let index = *reported
                .entry((&unit.target, key))
                .or_insert(blockers.len());
            if let Some(blocker) = blockers.get_mut(index) {
                blocker.count += 1;
                continue;
            }
            blockers.push(ChapterAudioBlocker {
                kind: ChapterAudioBlockerKind::VoiceMissing,
                count: 1,
                line: unit.line,
                range: Some(unit.range.clone()),
                segment_id: Some(unit.segment_id.clone()),
                group_id: unit.target.group_id().map(str::to_owned),
                character_id: unit.target.character_id().map(str::to_owned),
                character_name: unit.target.display_name(&names),
                detail: Some("所选参考版本缺失、已损坏或不适用于该模型，请重新试听确认".into()),
            });
        }
    }
    blockers
}

pub(super) fn preflight(
    outcome: Outcome,
    root: &std::path::Path,
    characters: &[Character],
) -> Outcome {
    if let Outcome::Ready(plan) = &outcome {
        let blockers = reference_blockers(plan, root, characters);
        if !blockers.is_empty() {
            return Outcome::Blocked(blockers);
        }
    }
    outcome
}

/// Called under the SQLite writer lock for generation, derivation and resume.
pub(in crate::chapter_audio) async fn recheck(
    db: &impl ConnectionTrait,
    project: &str,
    chapter: &str,
    engine: &EngineState,
    plan: &Plan,
) -> Result<(), ChapterAudioError> {
    let mut expected = HashMap::<BindingTarget, Vec<&UnitConfig>>::new();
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
        expected.entry(owner).or_default().push(config);
    }
    if expected.is_empty() {
        return Ok(());
    }
    let bindings = crate::voice_binding::project_bindings(db, project).await?;
    let used = expected.keys().cloned().collect();
    let current = resolve(engine, &bindings, &used, |target, _, _| {
        Ok(expected[target][0].engine.device)
    })
    .await?;
    for (owner, configs) in expected {
        let Some(Ok(choice)) = current.get(&owner) else {
            return Err(ChapterAudioError::Conflict);
        };
        let binding = bindings
            .iter()
            .find(|b| b.target == owner)
            .ok_or(ChapterAudioError::Conflict)?;
        if configs
            .iter()
            .any(|config| config.engine != choice.config.engine || !config.matches_binding(binding))
        {
            return Err(ChapterAudioError::Conflict);
        }
    }
    if !reference_blockers(plan, &engine.voice_library_root(), &[]).is_empty() {
        return Err(ChapterAudioError::Conflict);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::ModelCapabilities;
    fn wav(sample: i16) -> Vec<u8> {
        wav_with_samples(sample, 24000)
    }
    fn wav_with_samples(sample: i16, samples: usize) -> Vec<u8> {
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
        for _ in 0..samples {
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
            versions: None,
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
        let check = |entry: &ModelEntry| {
            validate(
                &binding,
                &choice,
                Some(entry),
                Some("rev"),
                Ok(InferenceDevice::Cpu),
            )
        };
        let config = check(&entry).unwrap();
        let mut planned = config.clone();
        planned.narration = Some(NarrationRevision::ContinuousV2);
        assert!(planned.matches_binding(&binding));
        assert!(!planned.matches_plan(&config));
        planned.narration = Some(NarrationRevision::StableV1);
        assert!(planned.matches_binding(&binding));
        planned.reference.as_mut().unwrap().binding_revision += 1;
        assert!(!planned.matches_binding(&binding));
        planned.reference = config.reference.clone();
        planned.engine.model = "other".into();
        assert!(!planned.matches_binding(&binding));
        let reference = config.reference.as_ref().unwrap();
        library
            .describe(asset.id(), Some("编辑后的显示说明"))
            .unwrap();
        assert!(config.matches_binding(&binding));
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
            )
            .is_err()
        );
        let gpu = validate(
            &binding,
            &choice,
            Some(&entry),
            Some("rev"),
            Ok(InferenceDevice::Cuda),
        )
        .unwrap();
        assert_eq!(gpu.engine.device, InferenceDevice::Cuda);
        assert_eq!(gpu.reference, config.reference);
        entry.capabilities.reference_cloning = false;
        assert!(
            validate(
                &binding,
                &choice,
                Some(&entry),
                Some("rev"),
                Ok(InferenceDevice::Cuda)
            )
            .is_err()
        );
        assert!(check(&entry).is_err());
        entry.capabilities.reference_cloning = true;
        entry.available_devices.clear();
        assert!(check(&entry).is_err());
        entry.available_devices.push(InferenceDevice::Cpu);
        entry.resource = ResourceState::Missing { missing_bytes: 1. };
        assert!(check(&entry).is_err());
        for (sample, text) in [(1, "转写改变"), (2, "公开测试短句")] {
            library.remove("voice-a").unwrap();
            assert!(reference.candidate(&library).is_err());
            create(sample, text).unwrap();
            assert!(reference.candidate(&library).is_err());
        }
    }

    #[test]
    fn preflight_checks_only_spoken_versions_and_rejects_bad_audio() {
        let root = tempfile::tempdir().unwrap();
        let library = talechime::VoiceLibrary::open(root.path()).unwrap();
        let make = |id: &str, samples| {
            library
                .create(
                    id,
                    "测试",
                    &wav_with_samples(500, samples),
                    "公开测试短句",
                    None,
                    talechime::VoiceSource::Imported,
                )
                .unwrap()
        };
        let good = make("voice-a", 24000);
        let short = make("voice-b", 12000);
        let unit = |id: &str, fingerprint: &str, start| {
            let mut config = UnitConfig::fixture();
            config.engine.backend = "qwen".into();
            config.engine.model = "1.7b-base".into();
            config.reference = Some(Reference {
                binding_id: "binding".into(),
                binding_revision: 1,
                id: id.into(),
                fingerprint: fingerprint.into(),
            });
            PlannedUnit {
                segment_id: format!("s{start}"),
                range: ByteRange {
                    start,
                    end: start + 3,
                },
                line: 0,
                target: BindingTarget::Narrator.into(),
                voice: id.into(),
                config: Some(config),
            }
        };
        let mut plan = Plan {
            source_id: "source".into(),
            source_sha256: "sha".into(),
            version_id: None,
            units: vec![unit(good.id(), good.fingerprint(), 0)],
        };
        let check = |plan: &Plan| reference_blockers(plan, library.root(), &[]);
        assert!(check(&plan).is_empty());
        plan.units.push(unit(good.id(), &"f".repeat(64), 3));
        plan.units.push(unit(short.id(), short.fingerprint(), 6));
        let blocked = check(&plan);
        assert_eq!(blocked.len(), 2);
        assert_eq!(blocked[0].range.as_ref(), Some(&plan.units[1].range));
        assert_eq!(blocked[1].range.as_ref(), Some(&plan.units[2].range));
        plan.units[1].config = None;
        let route = &mut plan.units[2].config.as_mut().unwrap().engine;
        route.backend = "voxcpm".into();
        route.model = "2b-q8_0".into();
        // VoxCPM also uses the shared decoder's one-second minimum.
        assert_eq!(check(&plan).len(), 1);
        plan.units[2].config = None;
        let longer = make("voice-c", 16 * 24000);
        for (start, model) in [(9, "nano-candle"), (12, "realtime-1.7b")] {
            let mut next = unit(longer.id(), longer.fingerprint(), start);
            let route = &mut next.config.as_mut().unwrap().engine;
            route.backend = "moss".into();
            route.model = model.into();
            plan.units.push(next);
        }
        let blocked = check(&plan);
        assert_eq!(blocked.len(), 1);
        assert_eq!(blocked[0].range.as_ref(), Some(&plan.units[4].range));
        plan.units.pop();
        assert!(check(&plan).is_empty());
        std::fs::write(
            library.root().join(good.id()).join("reference.wav"),
            b"broken",
        )
        .unwrap();
        assert_eq!(check(&plan).len(), 1);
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
