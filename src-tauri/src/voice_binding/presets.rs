//! Device-ready preset inventory, in model and catalog order.
use super::types::{BindingError, VoiceRef};
use crate::{
    app_state::speech::SpeechModelKey,
    chapter_audio::ChapterAudioDeviceChoice,
    engine::{self, InferenceDevice, ModelEntry, ResourceState},
    tts_routing::{self as routing, Language, Observations, Purpose},
};
use routing::policy::{CompatibilityEvidence, PresetUse};
use tauri::Manager;

pub(crate) struct ReadyPresets {
    models: Vec<PresetModel>,
    observations: Observations,
    project_id: String,
}

struct PresetModel {
    backend: String,
    model: String,
    default_voice: String,
    voices: Vec<VoiceRef>,
    revision: String,
    evidence: Option<CompatibilityEvidence>,
    eligible: bool,
    speed: Option<f64>,
    /// 手动顺序里的位次；未列入为 `u32::MAX`，排在已列入的模型之后。
    priority: u32,
    device: InferenceDevice,
}

impl PresetModel {
    fn expressive(&self) -> bool {
        self.evidence == Some(CompatibilityEvidence::Expressive)
    }

    fn is_default(&self, voice: &VoiceRef) -> bool {
        matches!(voice, VoiceRef::Preset { voice, .. } if voice == &self.default_voice)
    }

    fn can_assign(&self, voice: &VoiceRef) -> bool {
        self.expressive()
            || !matches!(voice, VoiceRef::Preset { backend, model, voice }
            if engine::role_preset(backend, model, voice).is_some())
    }

    fn preferred(&self) -> bool {
        self.evidence.is_some_and(|e| e.preferred(self.device))
    }
}

/// Cost breaks ties, but cannot displace a working automatic binding.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct SortKey {
    priority: u32,
    feedback: std::cmp::Reverse<i32>,
    ordinary: bool,
    unverified: bool,
    cost: u64,
}

/// 顺序视图用的已就绪模型事实。
pub(crate) struct ReadyModel<'a> {
    pub backend: &'a str,
    pub model: &'a str,
    /// 参与自动选择时的尝试位次；不适用时为空。
    pub tried: Option<usize>,
    pub verified: bool,
    pub device: InferenceDevice,
    pub speed: Option<f64>,
}

impl ReadyPresets {
    fn ordered(&self, narrator: Option<&VoiceRef>) -> impl Iterator<Item = &PresetModel> {
        let primary = narrator
            .and_then(|voice| match voice {
                VoiceRef::Preset { backend, model, .. } => self
                    .models
                    .iter()
                    .position(|entry| &entry.backend == backend && &entry.model == model),
                VoiceRef::Library { .. } => None,
            })
            .unwrap_or(0);
        self.models.get(primary).into_iter().chain(
            self.models
                .iter()
                .enumerate()
                .filter_map(move |(index, entry)| (index != primary).then_some(entry)),
        )
    }

    pub(super) fn choices(&self, narrator: Option<&VoiceRef>) -> impl Iterator<Item = &VoiceRef> {
        self.ordered(narrator).flat_map(|entry| &entry.voices)
    }

    pub(crate) fn set_priority(&mut self, priority: &[SpeechModelKey]) {
        for model in &mut self.models {
            model.priority = routing::priority_rank(priority, &model.backend, &model.model);
        }
        self.models.sort_by_key(|model| model.priority);
    }

    pub(crate) fn default_narrator(&self) -> Option<&VoiceRef> {
        self.narrator_avoiding(|_| false)
    }

    pub(super) fn narrator_avoiding(&self, taken: impl Fn(&VoiceRef) -> bool) -> Option<&VoiceRef> {
        self.narrators(&taken)
            .min_by_key(|(_, key, voice)| (taken(voice), *key))
            .map(|(_, _, voice)| voice)
    }

    /// Each model contributes its best free voice. The engine default only
    /// breaks ties within that model. If all voices are taken we can still read.
    fn narrators(
        &self,
        taken: impl Fn(&VoiceRef) -> bool,
    ) -> impl Iterator<Item = (usize, SortKey, &VoiceRef)> {
        let rank = self.ranker("narrator");
        self.models
            .iter()
            .enumerate()
            .filter(|(_, model)| model.eligible)
            .filter_map(move |(index, model)| {
                model
                    .voices
                    .iter()
                    .filter(|voice| model.can_assign(voice))
                    .map(|voice| (index, rank(model, voice), voice))
                    .min_by_key(|(_, key, voice)| (taken(voice), *key, !model.is_default(voice)))
            })
    }

    /// 两个模型都有可比样本时才比较耗时。
    fn enough_timing(&self) -> bool {
        self.models
            .iter()
            .filter(|entry| entry.eligible && entry.speed.is_some())
            .count()
            >= 2
    }

    fn ranker<'a>(&'a self, target: &'a str) -> impl Fn(&PresetModel, &VoiceRef) -> SortKey + 'a {
        let compare_speed = self.enough_timing();
        move |entry, voice| {
            let score = self
                .observations
                .quality(&self.project_id, target, voice, &entry.revision);
            SortKey {
                priority: entry.priority,
                feedback: std::cmp::Reverse((score * 8.0).round() as i32),
                ordinary: !entry.preferred(),
                unverified: entry.evidence.is_none(),
                cost: entry
                    .speed
                    .filter(|_| compare_speed)
                    .map_or(u64::MAX, |value| (value * 1000.0) as u64),
            }
        }
    }

    /// Only persist models eligible for automatic selection at save time.
    pub(crate) fn narrating_keys(&self, keys: Vec<SpeechModelKey>) -> Vec<SpeechModelKey> {
        let mut kept = Vec::new();
        for key in keys {
            if kept.len() >= 64 {
                break;
            }
            let known = self.models.iter().any(|entry| {
                entry.backend == key.backend
                    && entry.model == key.model
                    && entry.eligible
                    && !entry.voices.is_empty()
            });
            if known && !kept.contains(&key) {
                kept.push(key);
            }
        }
        kept
    }

    /// The settings view gets both the default and attempt order from the same ranking.
    pub(crate) fn narrator_order(&self) -> (Option<&VoiceRef>, Vec<ReadyModel<'_>>) {
        let mut ranked: Vec<_> = self.narrators(|_| false).collect();
        ranked.sort_by_key(|(_, key, _)| *key);
        let default = ranked.first().map(|(_, _, voice)| *voice);
        let mut rows: Vec<_> = self
            .models
            .iter()
            .map(|entry| ReadyModel {
                backend: &entry.backend,
                model: &entry.model,
                tried: None,
                verified: entry.evidence.is_some(),
                device: entry.device,
                speed: entry.speed,
            })
            .collect();
        for (rank, (index, _, _)) in ranked.into_iter().enumerate() {
            rows[index].tried = Some(rank);
        }
        (default, rows)
    }

    /// Preserve a working automatic match unless a strictly preferred
    /// expressive role is available. Speed alone never recasts a character.
    pub(super) fn best_role<'a>(
        &'a self,
        narrator: Option<&VoiceRef>,
        target: &super::types::BindingTarget,
        retained: Option<&'a VoiceRef>,
        accepts: impl Fn(&VoiceRef) -> bool,
    ) -> Option<&'a VoiceRef> {
        let target = routing::target_key(target);
        let rank = self.ranker(&target);
        let current = retained.and_then(|voice| {
            self.models
                .iter()
                .find(|model| model.voices.contains(voice))
                .map(|model| (model, rank(model, voice)))
        });
        if current.is_some_and(|(model, _)| !model.eligible || model.expressive()) {
            return retained;
        }
        self.ordered(narrator)
            .filter(|model| model.eligible)
            .flat_map(|model| model.voices.iter().map(move |voice| (model, voice)))
            .filter(|(model, voice)| {
                model.can_assign(voice)
                    && !(model.expressive() && model.is_default(voice))
                    && accepts(voice)
            })
            .filter_map(|(model, voice)| {
                let key = rank(model, voice);
                let improves = current.is_none_or(|(_, old)| {
                    model.expressive()
                        && (model.preferred() || model.priority < old.priority)
                        && key < old
                });
                improves.then_some((key, voice))
            })
            .min_by_key(|(key, _)| *key)
            .map(|(_, voice)| voice)
            .or(retained)
    }

    pub(super) fn contains(&self, voice: &VoiceRef) -> bool {
        self.choices(None).any(|candidate| candidate == voice)
    }

    #[cfg(test)]
    pub(super) fn from_voices(voices: &[VoiceRef]) -> Self {
        let mut models: Vec<PresetModel> = Vec::new();
        for entry in voices {
            let VoiceRef::Preset { backend, model, .. } = entry else {
                continue;
            };
            if let Some(group) = models
                .iter_mut()
                .find(|group| &group.backend == backend && &group.model == model)
            {
                group.voices.push(entry.clone());
            } else {
                models.push(PresetModel {
                    backend: backend.clone(),
                    model: model.clone(),
                    default_voice: String::new(),
                    voices: vec![entry.clone()],
                    revision: String::new(),
                    evidence: None,
                    eligible: true,
                    speed: None,
                    priority: u32::MAX,
                    device: InferenceDevice::Cpu,
                });
            }
        }
        Self {
            models,
            observations: Observations::default(),
            project_id: String::new(),
        }
    }
}

pub(crate) async fn ready_presets(
    app: &tauri::AppHandle,
    device: Option<ChapterAudioDeviceChoice>,
    project: &str,
    chapter: &str,
    purpose: Purpose,
) -> Result<ReadyPresets, BindingError> {
    let language = routing::chapter_language(app, project, chapter).await;
    let models = engine::commands::routing_models(app)
        .await
        .map_err(|_| BindingError::ReadFailed)?;
    let mut presets = load_presets(
        app,
        &models,
        device,
        project,
        language,
        PresetUse::Synthesize(purpose, routing::policy::available_ram().await),
    )
    .await;
    presets.set_priority(&routing::model_priority(app));
    Ok(presets)
}

pub(crate) async fn load_presets(
    app: &tauri::AppHandle,
    models: &[ModelEntry],
    device: Option<ChapterAudioDeviceChoice>,
    project: &str,
    language: Language,
    usage: PresetUse,
) -> ReadyPresets {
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
            Some(PresetModel {
                voices,
                backend: entry.backend.clone(),
                model: entry.model.clone(),
                default_voice: entry.default_voice.clone(),
                revision,
                evidence,
                eligible,
                speed,
                priority: u32::MAX,
                device: selected,
            })
        })
        .collect();
    ReadyPresets {
        models: ranked,
        observations,
        project_id: project.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn voice(model: &str, id: &str) -> VoiceRef {
        VoiceRef::Preset {
            backend: "kokoro".into(),
            model: model.into(),
            voice: id.into(),
        }
    }

    fn attempts(bank: &ReadyPresets) -> Vec<usize> {
        let (narrator, rows) = bank.narrator_order();
        assert_eq!(narrator, bank.default_narrator());
        let mut ordered = rows
            .iter()
            .enumerate()
            .filter_map(|(index, row)| row.tried.map(|rank| (rank, index)))
            .collect::<Vec<_>>();
        ordered.sort_unstable();
        ordered.into_iter().map(|(_, index)| index).collect()
    }

    #[test]
    fn save_skips_missing_ineligible_and_duplicate_models() {
        let mut bank = ReadyPresets::from_voices(&[voice("blocked", "a"), voice("ready", "b")]);
        bank.models[0].eligible = false;
        let key = |model: &str| SpeechModelKey {
            backend: "kokoro".into(),
            model: model.into(),
        };
        let submitted = vec![
            key("missing"),
            key("blocked"),
            key("ready"),
            key("ready"),
            key("gone"),
        ];
        assert!(bank.narrating_keys(submitted) == [key("ready")]);
        assert!(bank.narrating_keys(Vec::new()).is_empty());
    }

    #[test]
    fn default_prefers_supported_engine_voice_and_falls_back_in_catalog_order() {
        let first = voice("main", "first");
        let engine_default = voice("main", "engine");
        let mut bank = ReadyPresets::from_voices(&[first.clone(), engine_default.clone()]);
        assert_eq!(bank.default_narrator(), Some(&first));
        bank.models[0].default_voice = "engine".into();
        assert_eq!(bank.default_narrator(), Some(&engine_default));
    }

    #[test]
    fn default_voice_does_not_break_ties_across_models() {
        let first = voice("one", "first");
        let later = voice("two", "engine");
        let mut bank = ReadyPresets::from_voices(&[first.clone(), later]);
        bank.models[1].default_voice = "engine".into();
        bank.models[0].speed = Some(20.0);
        assert_eq!(bank.default_narrator(), Some(&first));
        assert_eq!(attempts(&bank), [0, 1]);
    }

    #[test]
    fn prioritizes_the_narrator_model_and_uses_inventory_order_for_library_voices() {
        let a = voice("one", "a");
        let b = voice("two", "b");
        let bank = ReadyPresets::from_voices(&[a.clone(), b.clone()]);
        assert_eq!(bank.choices(Some(&b)).collect::<Vec<_>>(), [&b, &a]);
        assert_eq!(
            bank.choices(Some(&VoiceRef::Library {
                id: "library".into()
            }))
            .collect::<Vec<_>>(),
            [&a, &b]
        );
    }

    #[test]
    fn an_ineligible_model_stays_available_for_existing_bindings_only() {
        let retained = voice("retained", "a");
        let available = voice("available", "b");
        let mut bank = ReadyPresets::from_voices(&[retained.clone(), available.clone()]);
        bank.models[0].eligible = false;
        assert!(bank.contains(&retained));
        assert_eq!(bank.default_narrator(), Some(&available));
        assert_eq!(
            bank.best_role(
                Some(&retained),
                &super::super::types::BindingTarget::Narrator,
                None,
                |_| true,
            ),
            Some(&available),
        );
    }

    #[test]
    fn a_saved_order_outranks_speed_and_unlisted_models_follow_in_system_order() {
        let slow = voice("slow", "a");
        let fast = voice("fast", "b");
        let later = voice("later", "c");
        let mut bank = ReadyPresets::from_voices(&[slow.clone(), fast.clone(), later]);
        for entry in &mut bank.models {
            entry.revision = "r".into();
        }
        bank.models[0].speed = Some(10.0);
        bank.models[1].speed = Some(2.0);
        assert_eq!(attempts(&bank), [1, 0, 2]);
        assert_eq!(bank.default_narrator(), Some(&fast));

        // 手动把较慢的排到前面：它成为默认旁白，未列入的仍按系统排序跟在后面。
        bank.models[0].priority = 0;
        assert_eq!(attempts(&bank), [0, 1, 2]);
        assert_eq!(bank.default_narrator(), Some(&slow));

        // 首选不适用（语言或内存）时顺延到下一个适用的模型。
        bank.models[0].eligible = false;
        assert_eq!(attempts(&bank), [1, 2]);
        assert_eq!(bank.default_narrator(), Some(&fast));
        assert!(bank.contains(&slow));
    }

    #[tokio::test]
    async fn similar_quality_prefers_speed_but_observed_preference_can_change_the_default()
    -> anyhow::Result<()> {
        let (root, db, project) = crate::project::test_support::fixture().await;
        crate::project::store::save(&db, root.path(), &project, None).await?;
        let preferred = voice("preferred", "a");
        let fast = voice("fast", "b");
        let mut pool = ReadyPresets::from_voices(&[preferred.clone(), fast.clone()]);
        pool.project_id = "project".into();
        pool.models[0].revision = "r".into();
        pool.models[0].speed = Some(10.0);
        pool.models[1].revision = "r".into();
        pool.models[1].speed = Some(2.0);
        assert_eq!(pool.default_narrator(), Some(&fast));
        let artifact = routing::Artifact {
            id: "sample".into(),
            project: "project".into(),
            target: "narrator".into(),
            language: Language::Chinese,
            backend: "kokoro".into(),
            model: "preferred".into(),
            revision: "r".into(),
            voice: "a".into(),
        };
        routing::rate(&db, &artifact, Some(routing::Rating::Like)).await?;
        pool.observations = Observations::load(&db, Language::Chinese).await?;
        assert_eq!(pool.default_narrator(), Some(&preferred));
        routing::rate(&db, &artifact, Some(routing::Rating::Dislike)).await?;
        pool.observations = Observations::load(&db, Language::Chinese).await?;
        assert_eq!(pool.default_narrator(), Some(&fast));
        routing::rate(&db, &artifact, None).await?;
        pool.observations = Observations::load(&db, Language::Chinese).await?;
        assert_eq!(pool.default_narrator(), Some(&fast));
        Ok(())
    }
    fn vox(voice: &str) -> VoiceRef {
        VoiceRef::Preset {
            backend: "voxcpm".into(),
            model: "2b-q8_0".into(),
            voice: voice.into(),
        }
    }

    #[test]
    fn chinese_roles_require_evidence_for_new_matches_but_remain_addressable() {
        let narrator = vox("narrator");
        let role = vox("cg-v1-m-clear");
        let mut pool = ReadyPresets::from_voices(&[role.clone(), narrator.clone()]);
        let target = super::super::types::BindingTarget::Character {
            character_id: "a".into(),
        };
        assert_eq!(pool.default_narrator(), Some(&narrator));
        assert!(pool.contains(&role));
        assert_eq!(
            pool.best_role(Some(&narrator), &target, None, |v| v != &narrator),
            None
        );
        assert_eq!(
            pool.best_role(Some(&narrator), &target, Some(&role), |_| true),
            Some(&role)
        );
        pool.models[0].evidence = Some(CompatibilityEvidence::Expressive);
        pool.models[0].default_voice = "narrator".into();
        assert_eq!(
            pool.best_role(Some(&narrator), &target, None, |_| true),
            Some(&role)
        );
    }

    #[test]
    fn expressive_roles_take_precedence_over_timing_and_only_upgrade_automatic_choices() {
        use super::super::{
            assign::{self, CastingFacts},
            store::BindingView,
            types::{
                AutomaticBasis, BindingOrigin, BindingTarget, EffectiveGender, VoiceGender,
                VoiceGenderSource,
            },
        };
        let old = voice("1.1-zh-g2pw", "zm_009");
        let reserve = voice("1.1-zh-g2pw", "zm_010");
        let clear = vox("cg-v1-m-clear");
        let deep = vox("cg-v1-m-deep");
        let warm = vox("cg-v1-f-warm");
        let narrator = vox("narrator");
        let mut pool = ReadyPresets::from_voices(&[
            old.clone(),
            reserve.clone(),
            narrator.clone(),
            clear.clone(),
            deep.clone(),
            warm.clone(),
        ]);
        pool.models[0].speed = Some(0.05);
        pool.models[0].evidence = Some(CompatibilityEvidence::Compact);
        pool.models[1].speed = Some(1.7);
        pool.models[1].evidence = Some(CompatibilityEvidence::Expressive);
        pool.models[1].default_voice = "narrator".into();
        pool.models[1].device = InferenceDevice::Metal;
        let role = |id: &str| BindingTarget::Character {
            character_id: id.into(),
        };
        let targets = [
            BindingTarget::Narrator,
            role("a"),
            role("b"),
            role("c"),
            role("d"),
        ];
        let genders = ["a", "b", "c", "d"]
            .into_iter()
            .map(|id| {
                (
                    id.to_owned(),
                    EffectiveGender {
                        value: if id == "c" {
                            VoiceGender::Female
                        } else {
                            VoiceGender::Male
                        },
                        source: VoiceGenderSource::Analysis,
                    },
                )
            })
            .collect();
        let mut facts = CastingFacts {
            genders,
            bindings: vec![BindingView {
                binding_id: "old".into(),
                target: role("a"),
                revision: 1,
                voice: Some(old.clone()),
                origin: Some(BindingOrigin::Automatic {
                    run_id: "r".into(),
                    basis: AutomaticBasis::Matched,
                    reason: None,
                }),
                updated_at: "1".into(),
            }],
        };
        let changes = assign::assign(&targets, &facts, &pool, None).unwrap();
        assert_eq!(
            changes.iter().map(|a| a.voice).collect::<Vec<_>>(),
            [&narrator, &clear, &deep, &warm, &old]
        );
        assert_eq!(changes[1].revision, 1);
        pool.models[0].priority = 0;
        let changes = assign::assign(&targets, &facts, &pool, None).unwrap();
        assert!(changes.iter().all(|a| a.target != &role("a")));
        assert_eq!(changes[0].voice, &reserve);
        pool.models[0].priority = u32::MAX;
        for origin in [
            BindingOrigin::Manual,
            BindingOrigin::Suggestion {
                run_id: "adopted".into(),
            },
        ] {
            facts.bindings[0].origin = Some(origin);
            let changes = assign::assign(&targets, &facts, &pool, None).unwrap();
            assert!(
                changes
                    .iter()
                    .all(|a| a.target != &role("a") && a.voice != &old)
            );
        }
    }
}
