//! Device-ready preset inventory, in model and catalog order.
use super::types::{BindingError, VoiceRef};
use crate::{
    chapter_audio::{ChapterAudioDeviceChoice, plan::SynthesisDevice},
    engine::{self, ModelEntry, ResourceState},
    tts_routing::{self as routing, Language, Observations, Purpose},
};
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
    verified: bool,
    eligible: bool,
    speed: Option<f64>,
    /// 手动顺序里的位次；未列入为 `u32::MAX`，排在已列入的模型之后。
    priority: u32,
    device: SynthesisDevice,
}

/// 手动顺序优先；其内按质量档位，再按起播或生成耗时。
type SortKey = (u32, std::cmp::Reverse<i32>, bool, u64);

/// 顺序视图用的已就绪模型事实。
pub(crate) struct ReadyModel {
    pub backend: String,
    pub model: String,
    /// 参与自动选择时的尝试位次；不适用时为空。
    pub tried: Option<usize>,
    pub eligible: bool,
    pub verified: bool,
    pub device: SynthesisDevice,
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

    pub(crate) fn set_priority(&mut self, priority: &[crate::app_state::speech::SpeechModelKey]) {
        for model in &mut self.models {
            model.priority = routing::priority_rank(priority, &model.backend, &model.model);
        }
        self.models.sort_by_key(|model| model.priority);
    }

    pub(crate) fn default_narrator(&self) -> Option<&VoiceRef> {
        let mut ranked: Vec<_> = self.ordered(None).filter(|entry| entry.eligible).flat_map(|entry| {
            let is_default = |voice: &&VoiceRef| matches!(voice, VoiceRef::Preset { voice, .. } if voice == &entry.default_voice);
            entry.voices.iter().filter(is_default)
                .chain(entry.voices.iter().filter(move |voice| !is_default(voice)))
                .map(move |voice| (entry, voice))
        }).collect();
        self.sort(&mut ranked, "narrator");
        ranked.first().map(|(_, voice)| *voice)
    }

    fn ranked(&self, narrator: Option<&VoiceRef>) -> Vec<(&PresetModel, &VoiceRef)> {
        self.ordered(narrator)
            .filter(|entry| entry.eligible)
            .flat_map(|entry| entry.voices.iter().map(move |voice| (entry, voice)))
            .collect()
    }

    /// 两个模型都有可比样本时才比较耗时。
    fn enough_timing(&self) -> bool {
        self.models
            .iter()
            .filter(|entry| entry.eligible && entry.speed.is_some())
            .count()
            >= 2
    }

    fn sort_key(&self, target: &str, entry: &PresetModel, voice: &VoiceRef) -> SortKey {
        let score = self
            .observations
            .quality(&self.project_id, target, voice, &entry.revision);
        let quality = routing::quality_band(score, entry.verified);
        let cost = if self.enough_timing() {
            entry.speed.map(|value| (value * 1000.0) as u64)
        } else {
            None
        };
        (
            entry.priority,
            std::cmp::Reverse(quality),
            cost.is_none(),
            cost.unwrap_or_default(),
        )
    }

    fn sort(&self, candidates: &mut [(&PresetModel, &VoiceRef)], target: &str) {
        candidates.sort_by_cached_key(|(entry, voice)| self.sort_key(target, entry, voice));
    }

    /// 已就绪且有预置音色的模型及其在默认旁白里的尝试位次，顺序同候选列表。
    pub(crate) fn ready_models(&self) -> Vec<ReadyModel> {
        let attempt = self.ordered_models();
        self.models
            .iter()
            .enumerate()
            .map(|(index, entry)| ReadyModel {
                backend: entry.backend.clone(),
                model: entry.model.clone(),
                tried: attempt.iter().position(|item| *item == index),
                eligible: entry.eligible,
                verified: entry.verified,
                device: entry.device,
                speed: entry.speed,
            })
            .collect()
    }

    /// 参与自动选择的模型在 `models` 里的下标，按默认旁白的尝试顺序排列。
    fn ordered_models(&self) -> Vec<usize> {
        let mut ranked: Vec<(usize, SortKey)> = self
            .models
            .iter()
            .enumerate()
            .filter(|(_, entry)| entry.eligible)
            .filter_map(|(index, entry)| {
                let best = entry
                    .voices
                    .iter()
                    .map(|voice| self.sort_key("narrator", entry, voice))
                    .min()?;
                Some((index, best))
            })
            .collect();
        ranked.sort_by_key(|(_, key)| *key);
        ranked.into_iter().map(|(index, _)| index).collect()
    }

    pub(super) fn for_target(
        &self,
        narrator: Option<&VoiceRef>,
        target: &super::types::BindingTarget,
    ) -> Vec<&VoiceRef> {
        let target = routing::target_key(target);
        let mut ranked = self.ranked(narrator);
        self.sort(&mut ranked, &target);
        ranked.into_iter().map(|(_, voice)| voice).collect()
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
                    verified: false,
                    eligible: true,
                    speed: None,
                    priority: u32::MAX,
                    device: SynthesisDevice::Cpu,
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
    let models = engine::commands::routing_models(app.clone())
        .await
        .map_err(|_| BindingError::ReadFailed)?;
    let mut presets = load_presets(
        app,
        models,
        device,
        project,
        language,
        purpose,
        routing::policy::available_ram().await,
    )
    .await;
    presets.set_priority(&routing::model_priority(app));
    Ok(presets)
}

pub(crate) async fn load_presets(
    app: &tauri::AppHandle,
    models: Vec<ModelEntry>,
    device: Option<ChapterAudioDeviceChoice>,
    project: &str,
    language: Language,
    purpose: Purpose,
    ram: Option<u64>,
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
        .into_iter()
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
                    crate::chapter_audio::plan::UnitConfig::current(
                        registry,
                        &entry.backend,
                        &entry.model,
                    )
                })
                .unwrap_or_default();
            let selected =
                routing::synthesis_device(app, device, &entry, language, &revision).ok()?;
            let eligible = routing::policy::eligible(&entry, language, selected, ram);
            let verified = routing::verified(&entry, language, selected, &revision);
            let speed = observations.speed(&entry, &revision, selected, purpose);
            let mut voices: Vec<_> = entry
                .voice_catalog
                .into_iter()
                .map(|voice| VoiceRef::Preset {
                    backend: entry.backend.clone(),
                    model: entry.model.clone(),
                    voice: voice.id,
                })
                .collect();
            voices.sort_by_key(|voice| super::tags::tags(voice).priority.unwrap_or(u16::MAX));
            Some(PresetModel {
                voices,
                backend: entry.backend,
                model: entry.model,
                default_voice: entry.default_voice,
                revision,
                verified,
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
            bank.for_target(
                Some(&retained),
                &super::super::types::BindingTarget::Narrator
            ),
            [&available],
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
        assert_eq!(bank.ordered_models(), [1, 0, 2]);
        assert_eq!(bank.default_narrator(), Some(&fast));

        // 手动把较慢的排到前面：它成为默认旁白，未列入的仍按系统排序跟在后面。
        bank.models[0].priority = 0;
        assert_eq!(bank.ordered_models(), [0, 1, 2]);
        assert_eq!(bank.default_narrator(), Some(&slow));

        // 首选不适用（语言或内存）时顺延到下一个适用的模型。
        bank.models[0].eligible = false;
        assert_eq!(bank.ordered_models(), [1, 2]);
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
}
