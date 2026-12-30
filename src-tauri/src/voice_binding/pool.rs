//! Rank assignable voices. Resource discovery lives in the loader.
mod load;
#[cfg(test)]
mod tests;
use super::types::{CloneRoute, VoiceGender, VoiceRef};
use crate::{
    app_state::speech::{SpeechModelKey, SpeechPreference},
    engine::{self, InferenceDevice},
    tts_routing::{self as routing, Language, Observations},
};
pub(crate) use load::{casting_pool, load_presets, single_narrator};
use routing::hardware::{self, ComputeTier};
use routing::policy::CompatibilityEvidence;
use routing::preference::{self, Metrics, Rank, SpeechReason};
use std::collections::BTreeMap;

pub(crate) struct LibraryRole {
    pub id: String,
    pub route: CloneRoute,
    pub device: InferenceDevice,
    pub gender: Option<VoiceGender>,
    pub narrator: Option<bool>,
    pub description: Option<String>,
}

pub(crate) struct CastingPool {
    // One selectable ID per verified recording, even across engines and imports.
    recordings: BTreeMap<String, VoiceRef>,
    library: BTreeMap<String, LibraryRole>,
    models: Vec<ModelGroup>,
    pub(crate) ready_models: usize,
    pub(crate) preference: SpeechPreference,
    tier: ComputeTier,
    observations: Observations,
    project_id: String,
}

struct ModelGroup {
    language: Language,
    backend: String,
    model: String,
    default_voice: String,
    voices: Vec<VoiceRef>,
    revision: String,
    evidence: Option<CompatibilityEvidence>,
    metrics: Metrics,
    eligible: bool,
    speed: Option<f64>,
    /// 手动顺序里的位次；未列入为 `u32::MAX`，排在已列入的模型之后。
    priority: u32,
    device: InferenceDevice,
}

impl ModelGroup {
    fn expressive(&self) -> bool {
        self.evidence == Some(CompatibilityEvidence::Expressive)
    }

    fn is_default(&self, voice: &VoiceRef) -> bool {
        matches!(voice, VoiceRef::Preset { voice, .. } if voice == &self.default_voice)
    }

    fn can_assign(&self, voice: &VoiceRef) -> bool {
        if self.backend == "qwen" && self.model == super::tags::QWEN_MODEL {
            return matches!(voice, VoiceRef::Preset { voice, .. }
                if super::tags::automatic_qwen(voice, &self.revision, self.language));
        }
        self.expressive()
            || !matches!(voice, VoiceRef::Preset { backend, model, voice }
            if engine::role_preset(backend, model, voice).is_some())
    }

    fn preferred(&self, tier: ComputeTier) -> bool {
        let min_tier = hardware::expressive_min_tier(&self.backend, &self.model);
        self.evidence
            .is_some_and(|e| e.preferred(self.device, tier, min_tier))
    }
}

/// Cost breaks ties, but cannot displace a working automatic binding.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct SortKey {
    priority: u32,
    feedback: std::cmp::Reverse<i32>,
    rank: Rank,
    cost: u64,
    affinity: (std::cmp::Reverse<usize>, bool, bool),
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

impl CastingPool {
    pub(super) fn gender(&self, voice: &VoiceRef) -> Option<VoiceGender> {
        match voice {
            VoiceRef::Library { id } => self.library.get(id)?.gender,
            _ => self
                .description(voice)
                .and_then(|_| super::tags::gender(voice)),
        }
    }

    pub(super) fn route(&self, voice: &VoiceRef) -> Option<&CloneRoute> {
        let VoiceRef::Library { id } = voice else {
            return None;
        };
        Some(&self.library.get(id)?.route)
    }

    pub(crate) fn candidate_counts(&self) -> (usize, usize) {
        self.models
            .iter()
            .filter(|group| group.eligible)
            .flat_map(|group| group.voices.iter().filter(|v| group.can_assign(v)))
            .fold((0, 0), |(presets, library), voice| match voice {
                VoiceRef::Preset { .. } => (presets + 1, library),
                VoiceRef::Library { .. } => (presets, library + 1),
            })
    }

    pub(crate) fn has_library(&self) -> bool {
        !self.library.is_empty()
    }

    /// A reused ID with new content cannot authorize a rematch, even if
    /// the old recording is still available elsewhere in the library.
    pub(super) fn can_reuse(&self, voice: &VoiceRef, saved: Option<&CloneRoute>) -> bool {
        match voice {
            VoiceRef::Preset { .. } => self.contains(voice),
            VoiceRef::Library { .. } => self
                .route(voice)
                .zip(saved)
                .is_some_and(|(current, old)| current.fingerprint == old.fingerprint),
        }
    }

    /// Updating an automatic match reason alone must not switch its engine.
    pub(super) fn selected_route(
        &self,
        voice: &VoiceRef,
        saved: Option<&CloneRoute>,
    ) -> Result<Option<CloneRoute>, super::BindingError> {
        let VoiceRef::Library { .. } = voice else {
            return Ok(None);
        };
        match saved {
            Some(route) if self.can_reuse(voice, saved) => Ok(Some(route.clone())),
            Some(_) => Err(super::BindingError::InvalidVoiceRef),
            None => self
                .route(voice)
                .cloned()
                .map(Some)
                .ok_or(super::BindingError::InvalidVoiceRef),
        }
    }

    /// Only the reservation is normalized. A human selection keeps its local ID.
    pub(super) fn reservation<'a>(
        &'a self,
        voice: &'a VoiceRef,
        saved: Option<&CloneRoute>,
    ) -> &'a VoiceRef {
        saved
            .and_then(|route| self.recordings.get(&route.fingerprint))
            .unwrap_or(voice)
    }

    pub(super) fn add_role(&mut self, role: LibraryRole) {
        let route = &role.route;
        if self.library.contains_key(&role.id) || self.recordings.contains_key(&route.fingerprint) {
            return;
        }
        let voice = VoiceRef::Library {
            id: role.id.clone(),
        };
        self.recordings
            .insert(route.fingerprint.clone(), voice.clone());
        if let Some(group) = self.models.iter_mut().find(|group| {
            matches!(group.voices.first(), Some(VoiceRef::Library { .. }))
                && group.device == role.device
                && route.matches_model(&group.backend, &group.model, &group.revision)
        }) {
            group.voices.push(voice);
        } else {
            let evidence = routing::cloning::evidence(
                &route.backend,
                &route.model,
                &route.revision,
                role.device,
            );
            self.models.push(ModelGroup {
                language: Language::Chinese,
                backend: route.backend.clone(),
                model: route.model.clone(),
                default_voice: String::new(),
                voices: vec![voice],
                revision: route.revision.clone(),
                evidence: Some(evidence),
                metrics: Metrics::default(),
                eligible: true,
                speed: None,
                priority: u32::MAX,
                device: role.device,
            });
        }
        self.library.insert(role.id.clone(), role);
    }

    fn ordered(&self, narrator: Option<&VoiceRef>) -> impl Iterator<Item = &ModelGroup> {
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

    pub(crate) fn set_preference(&mut self, saved: Option<SpeechPreference>) {
        self.preference = preference::resolve(
            saved,
            self.models
                .iter()
                .filter(|m| m.eligible && m.voices.iter().any(|v| m.can_assign(v)))
                .map(|m| m.metrics),
        );
    }

    pub(crate) fn reason(&self) -> Option<SpeechReason> {
        let (index, key, _) = self
            .narrators("", |_| false)
            .min_by_key(|(_, key, _)| *key)?;
        let model = &self.models[index];
        Some(if key.priority != u32::MAX {
            SpeechReason::Manual
        } else if self
            .narrators("", |_| false)
            .any(|(_, other, _)| other.feedback != key.feedback)
        {
            SpeechReason::Feedback
        } else {
            let min_tier = hardware::expressive_min_tier(&model.backend, &model.model);
            model
                .metrics
                .evaluate(
                    self.preference,
                    model.evidence,
                    model.device,
                    self.tier,
                    min_tier,
                )
                .1
        })
    }

    pub(crate) fn set_priority(&mut self, priority: &[SpeechModelKey]) {
        for model in &mut self.models {
            model.priority = routing::priority_rank(priority, &model.backend, &model.model);
        }
        self.models.sort_by(|a, b| {
            (a.priority, &a.backend, &a.model).cmp(&(b.priority, &b.backend, &b.model))
        });
    }

    pub(crate) fn default_narrator(&self) -> Option<&VoiceRef> {
        self.narrator_avoiding("", |_| false)
    }

    pub(super) fn narrator_avoiding(
        &self,
        profile: &str,
        taken: impl Fn(&VoiceRef) -> bool,
    ) -> Option<&VoiceRef> {
        self.narrators(profile, &taken)
            .min_by_key(|(_, key, voice)| (taken(voice), *key))
            .map(|(_, _, voice)| voice)
    }

    /// Each model contributes its best free voice. The engine default only
    /// breaks ties within that model. If all voices are taken we can still read.
    fn narrators<'a: 'p, 'p>(
        &'a self,
        profile: &'p str,
        taken: impl Fn(&VoiceRef) -> bool + 'p,
    ) -> impl Iterator<Item = (usize, SortKey, &'a VoiceRef)> + 'p {
        let rank = self.ranker("narrator", profile);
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

    fn ranker<'a>(
        &'a self,
        target: &'a str,
        profile: &'a str,
    ) -> impl Fn(&ModelGroup, &VoiceRef) -> SortKey + 'a {
        let compare_speed = self.enough_timing();
        move |entry, voice| {
            let score = self
                .observations
                .quality(&self.project_id, target, voice, &entry.revision);
            let (description, purpose) = match voice {
                VoiceRef::Library { id } => self
                    .library
                    .get(id)
                    .map_or((None, None), |v| (v.description.as_deref(), v.narrator)),
                VoiceRef::Preset { voice, .. } => (
                    super::tags::preset_description(
                        &entry.backend,
                        &entry.model,
                        &entry.revision,
                        voice,
                    ),
                    None,
                ),
            };
            SortKey {
                affinity: super::matching::affinity(
                    profile,
                    description,
                    target == "narrator",
                    purpose,
                ),
                priority: entry.priority,
                feedback: std::cmp::Reverse((score * 8.0).round() as i32),
                rank: entry
                    .metrics
                    .evaluate(
                        self.preference,
                        entry.evidence,
                        entry.device,
                        self.tier,
                        hardware::expressive_min_tier(&entry.backend, &entry.model),
                    )
                    .0,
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
        let mut ranked: Vec<_> = self.narrators("", |_| false).collect();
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

    /// Match only registered presets and available library metadata.
    pub(super) fn fit(&self, traits: super::age::Traits, voice: &VoiceRef) -> super::age::Fit {
        traits.fit(self.description(voice))
    }

    fn description(&self, voice: &VoiceRef) -> Option<&str> {
        match voice {
            VoiceRef::Library { id } => self.library.get(id).and_then(|v| v.description.as_deref()),
            VoiceRef::Preset {
                backend,
                model,
                voice,
            } => self
                .models
                .iter()
                .find(|m| m.backend == *backend && m.model == *model)
                .and_then(|m| super::tags::preset_description(backend, model, &m.revision, voice)),
        }
    }
    /// Within an eligible age tier speed alone cannot replace a stable match.
    pub(super) fn best_role<'a>(
        &'a self,
        narrator: Option<&VoiceRef>,
        target: &super::types::BindingTarget,
        profile: &str,
        retained: Option<&'a VoiceRef>,
        accepts: impl Fn(&VoiceRef) -> bool,
    ) -> Option<&'a VoiceRef> {
        self.role_by_load(narrator, target, profile, retained, |v| {
            accepts(v).then_some(0)
        })
    }

    /// All choices, including shared recordings, must pass the same model gates.
    pub(super) fn role_by_load<'a>(
        &'a self,
        narrator: Option<&VoiceRef>,
        target: &super::types::BindingTarget,
        profile: &str,
        retained: Option<&'a VoiceRef>,
        load: impl Fn(&VoiceRef) -> Option<usize>,
    ) -> Option<&'a VoiceRef> {
        let target = routing::target_key(target);
        let rank = self.ranker(&target, profile);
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
                    && !(model.backend == "voxcpm" && model.expressive() && model.is_default(voice))
            })
            .filter_map(|(model, voice)| {
                let count = load(voice)?;
                let key = rank(model, voice);
                let improves = current.is_none_or(|(_, old)| {
                    model.expressive()
                        && (model.preferred(self.tier) || model.priority < old.priority)
                        && key < old
                });
                improves.then_some(((count, key), voice))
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
        let mut models: Vec<ModelGroup> = Vec::new();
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
                models.push(ModelGroup {
                    language: Language::Chinese,
                    backend: backend.clone(),
                    model: model.clone(),
                    default_voice: String::new(),
                    voices: vec![entry.clone()],
                    revision: match (backend.as_str(), model.as_str()) {
                        ("kokoro", "1.1-zh-g2pw") => super::tags::KOKORO_REVISION,
                        _ => "",
                    }
                    .into(),
                    evidence: None,
                    metrics: Metrics::default(),
                    eligible: true,
                    speed: None,
                    priority: u32::MAX,
                    device: InferenceDevice::Cpu,
                });
            }
        }
        Self {
            recordings: BTreeMap::new(),
            library: BTreeMap::new(),
            ready_models: models.len(),
            models,
            preference: SpeechPreference::Balanced,
            tier: ComputeTier::Ultra,
            observations: Observations::default(),
            project_id: String::new(),
        }
    }
}
