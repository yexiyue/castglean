use super::hardware::{self, ComputeTier, DeviceProfile};
use super::preference::{self, Metrics, SpeechReason};
use crate::app_state::speech::{SpeechPreference, SpeechPreferences};
use crate::{
    app_state::{AppState, speech::SpeechModelKey},
    chapter_audio::{ChapterAudioBlockerKind, ChapterAudioDeviceChoice},
    engine::{self, InferenceDevice, ModelEntry, ResourceState},
    voice_binding::{BindingTarget, VoiceRef},
};
use sea_orm::DatabaseConnection;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::Manager;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Language {
    Chinese,
    English,
    Other,
    #[default]
    Unknown,
}

pub(crate) fn is_han(c: char) -> bool {
    matches!(c as u32,
            0x3400..=0x4dbf | 0x4e00..=0x9fff | 0xf900..=0xfaff |
            0x20000..=0x2a6df | 0x2a700..=0x2ee5f | 0x2f800..=0x2fa1f | 0x30000..=0x3347f)
}

impl Language {
    const SAMPLE_CHARS: usize = 80;

    pub(crate) fn of(text: &str) -> Self {
        let limit = text
            .char_indices()
            .nth(Self::SAMPLE_CHARS)
            .map_or(text.len(), |(index, _)| index);
        let text = &text[..limit];
        let (mut han, mut latin, mut other) = (0, 0, 0);
        for character in text.chars() {
            match character {
                c if is_han(c) => han += 1,
                'a'..='z' | 'A'..='Z' => latin += 1,
                '\u{3040}'..='\u{30ff}' | '\u{ac00}'..='\u{d7af}' => return Self::Other,
                character if character.is_alphabetic() => other += 1,
                _ => {}
            }
        }
        if han > 0 && han * 2 >= latin + other {
            Self::Chinese
        } else if latin >= 4 && 4 * other <= latin {
            // Require a prose signal. ASCII names and short Latin-script snippets
            // alone do not establish the language of the chapter.
            let english = text
                .split(|character: char| !character.is_ascii_alphabetic())
                .filter(|word| {
                    [
                        "the", "and", "with", "from", "was", "were", "this", "that", "of", "to",
                    ]
                    .iter()
                    .any(|marker| word.eq_ignore_ascii_case(marker))
                })
                .take(2)
                .count();
            if english >= 2 {
                Self::English
            } else if other > 0 {
                Self::Other
            } else {
                Self::Unknown
            }
        } else if other > 0 {
            Self::Other
        } else {
            Self::Unknown
        }
    }

    pub(super) fn key(self) -> &'static str {
        match self {
            Self::Chinese => "zh",
            Self::English => "en",
            Self::Other => "other",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Purpose {
    Listening,
    Production,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Recommendation {
    pub preference: SpeechPreference,
    pub reason: Option<SpeechReason>,
    pub language: Language,
    pub device_profile: DeviceProfile,
    pub ready_voice: Option<VoiceRef>,
    pub primary: Option<RecommendedModel>,
    pub lighter: Option<RecommendedModel>,
    pub blockers: Vec<RecommendationBlocker>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RecommendationBlocker {
    Memory,
    Disk,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecommendedModel {
    #[serde(skip)]
    pub(super) metrics: Metrics,
    pub backend: String,
    pub model: String,
    pub name: String,
    pub device: InferenceDevice,
    pub ready: bool,
    pub missing_bytes: Option<f64>,
}

pub(crate) async fn chapter_language(
    app: &tauri::AppHandle,
    project: &str,
    chapter: &str,
) -> Language {
    let Some(db) = app.try_state::<DatabaseConnection>() else {
        return Language::Unknown;
    };
    let Ok(binding) = crate::chapter_analysis::analysis_binding(db.inner(), project, chapter).await
    else {
        return Language::Unknown;
    };
    let root = crate::chapter_audio::store::sources_root(&crate::storage::data(app));
    tauri::async_runtime::spawn_blocking(move || {
        crate::project::source_asset_prefixes(
            &root,
            &binding.sha256,
            &[(binding.start, binding.end)],
            Language::SAMPLE_CHARS,
        )
        .map_or(Language::Unknown, |parts| Language::of(&parts.concat()))
    })
    .await
    .unwrap_or_default()
}

pub(crate) fn target_key(target: &BindingTarget) -> String {
    match target {
        BindingTarget::Narrator => "narrator".into(),
        BindingTarget::Character { character_id } => format!("character:{character_id}"),
    }
}

/// Only validated, pinned combinations qualify as initial downloads. Existing ready
/// models may still contribute via local observations or stable inventory order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CompatibilityEvidence {
    Compact,
    Standard,
    Expressive,
}

impl CompatibilityEvidence {
    /// Expressive models earn automatic preference only on accelerated
    /// devices whose compute/bandwidth tier meets the model's threshold.
    pub(crate) fn preferred(
        self,
        device: InferenceDevice,
        tier: ComputeTier,
        min_tier: ComputeTier,
    ) -> bool {
        self == Self::Expressive
            && matches!(device, InferenceDevice::Metal | InferenceDevice::Cuda)
            && tier >= min_tier
    }
}

// Historical listening evidence is tied to the exact front end tested.
pub(super) const MEASURED_VOXCPM: &str = "backend-owned-text-v2:169f64d8b98bbaab1761e4ca3a83e6af653456cc-candle-v1:official-backend-text-v3";
pub(super) const MEASURED_QWEN: &str =
    "backend-owned-text-v2:0c0e3051f131929182e2c023b9537f8b1c68adfe:official-backend-text-v3";

pub(crate) fn evidence_for(
    entry: &ModelEntry,
    language: Language,
    device: InferenceDevice,
    revision: &str,
) -> Option<CompatibilityEvidence> {
    // The native two-chapter run and the offline role test cover this
    // precise text front end. A new revision needs fresh evidence.
    if entry.backend == "voxcpm"
        && entry.model == "2b-q8_0"
        && revision == MEASURED_VOXCPM
        && language == Language::Chinese
        && matches!(device, InferenceDevice::Metal | InferenceDevice::Cpu)
        && entry.capabilities.narration_style
        && entry.capabilities.reference_cloning
    {
        return Some(CompatibilityEvidence::Expressive);
    }
    // The offline Chinese baseline and the four-voice trial cover synthesis
    // and style input on Metal only. They do not establish a listener score.
    if entry.backend == "qwen"
        && entry.model == crate::voice_binding::QWEN_MODEL
        && revision == MEASURED_QWEN
        && language == Language::Chinese
        && device == InferenceDevice::Metal
        && entry.capabilities.preset
        && entry.capabilities.narration_style
    {
        return Some(CompatibilityEvidence::Expressive);
    }
    // Full acceptance on this exact combination also qualifies new backends.
    let reviewed = preference::metrics(entry, revision, device, language, Purpose::Listening);
    if reviewed.score.is_some() && reviewed.rtf.is_some() {
        return Some(CompatibilityEvidence::Standard);
    }
    let revision = revision.split(':').nth(1)?;
    match (
        entry.backend.as_str(),
        entry.model.as_str(),
        revision,
        language,
        device,
    ) {
        // See chapter-audio-validation.md and release-desktop-app/validation.md.
        (
            "kokoro",
            "1.1-zh-g2pw",
            "01e7505-runtime-f32-v3-text-v5-loqui-neural-0.4.0",
            Language::Chinese | Language::Unknown,
            _,
        )
        | (
            "kokoro",
            "1.1-zh-g2pw",
            "01e7505-runtime-f32-v3-text-v5-loqui-neural-0.4.0",
            Language::English,
            InferenceDevice::Cpu,
        ) => Some(CompatibilityEvidence::Compact),
        // The native mixed chapter and the CPU-cache acceptance ran actual
        // inference on this revision.
        (
            "moss",
            "nano-candle",
            "44502f80dbf9743528fa921cc544d662c685ebec",
            Language::Chinese,
            InferenceDevice::Cpu,
        ) => Some(CompatibilityEvidence::Standard),
        _ => None,
    }
}

pub(crate) fn revision(app: &tauri::AppHandle, backend: &str, model: &str) -> Option<String> {
    let engine = app.try_state::<engine::EngineState>()?;
    engine::catalog::text_revision(&engine.registry().ok()?, backend, model)
}

pub(crate) fn verified(
    entry: &ModelEntry,
    language: Language,
    device: InferenceDevice,
    revision: &str,
) -> bool {
    evidence_for(entry, language, device, revision).is_some()
}

pub(crate) async fn available_ram() -> Option<u64> {
    tauri::async_runtime::spawn_blocking(hardware::routing_ram_budget_sync)
        .await
        .ok()
        .flatten()
}

pub(super) fn language_supported(entry: &ModelEntry, language: Language) -> bool {
    // The bundled Kokoro front end has Mandarin and English phonemizers.
    (entry.backend.as_str(), entry.model.as_str(), language)
        != ("kokoro", "1.1-zh-g2pw", Language::Other)
}

pub(super) fn fits_memory(entry: &ModelEntry, device: InferenceDevice, ram: Option<u64>) -> bool {
    fits_device_memory(entry, device, ram, None)
}

pub(super) fn fits_device_memory(
    entry: &ModelEntry,
    device: InferenceDevice,
    ram: Option<u64>,
    vram: Option<u64>,
) -> bool {
    fits_model_memory(&entry.backend, &entry.model, device, ram, vram)
}

pub(crate) fn fits_model_memory(
    backend: &str,
    model: &str,
    device: InferenceDevice,
    ram: Option<u64>,
    vram: Option<u64>,
) -> bool {
    // Rounded-up process/VRAM budgets covering all integrated TTS backends.
    let required = match (backend, model, device) {
        ("voxcpm", "2b-bf16", _) => 10,
        ("voxcpm", "2b-q8_0", _) => 6,
        // Peak footprint on unified memory, not the RSS of the first sentence.
        // Five preset lines reached 9.27 GiB and four cloned voices reached 11.87 GiB.
        (
            "qwen",
            crate::voice_binding::QWEN_MODEL,
            InferenceDevice::Metal | InferenceDevice::Cuda | InferenceDevice::Rocm,
        ) => 10,
        (
            "qwen",
            "1.7b-base",
            InferenceDevice::Metal | InferenceDevice::Cuda | InferenceDevice::Rocm,
        ) => 12,
        ("qwen", "0.6b-customvoice", _) => 4,
        ("qwen", "0.6b-base", _) => 5,
        ("indextts", _, _) => 6,
        ("cosyvoice3", _, _) => 6,
        ("omnivoice", _, _) => 4,
        ("moss", "realtime-1.7b", _) => 8,
        ("moss", "nano-candle", _) => 3,
        _ => return true,
    };
    if matches!(device, InferenceDevice::Cuda | InferenceDevice::Rocm) {
        return vram.is_none_or(|available| available >= required << 30);
    }
    ram.is_some_and(|available| available >= required << 30)
}

/// Suggestions are for later audition. Only immediate work depends on the
/// device memory budget.
#[derive(Clone, Copy)]
pub(crate) enum PresetUse {
    Suggest,
    Synthesize(Purpose, Option<u64>, Option<u64>),
}

impl PresetUse {
    pub(crate) fn eligible(
        self,
        entry: &ModelEntry,
        language: Language,
        device: InferenceDevice,
    ) -> bool {
        language_supported(entry, language)
            && match self {
                Self::Suggest => true,
                Self::Synthesize(_, ram, vram) => fits_device_memory(entry, device, ram, vram),
            }
    }

    pub(crate) fn timing(self) -> Purpose {
        match self {
            Self::Suggest => Purpose::Listening,
            Self::Synthesize(purpose, ..) => purpose,
        }
    }
}

fn device_with_evidence(
    entry: &ModelEntry,
    language: Language,
    preferred: InferenceDevice,
    revision: &str,
) -> InferenceDevice {
    if verified(entry, language, preferred, revision) {
        return preferred;
    }
    entry
        .available_devices
        .iter()
        .copied()
        .find(|&device| device != preferred && verified(entry, language, device, revision))
        .unwrap_or(preferred)
}

pub(crate) fn cuda_available(
    app: &tauri::AppHandle,
    backend: &str,
    model: &str,
    frozen: bool,
) -> bool {
    engine::cuda::vram(app, backend, model, frozen).is_some_and(|vram| {
        fits_model_memory(backend, model, InferenceDevice::Cuda, None, Some(vram))
    })
}

pub(crate) fn preferred_device(
    app: &tauri::AppHandle,
    choice: Option<ChapterAudioDeviceChoice>,
    entry: &ModelEntry,
) -> Result<InferenceDevice, ChapterAudioBlockerKind> {
    let available = engine::acceleration::devices(app, entry);
    select_device(choice, &available)
}

fn select_device(
    choice: Option<ChapterAudioDeviceChoice>,
    available: &[InferenceDevice],
) -> Result<InferenceDevice, ChapterAudioBlockerKind> {
    use InferenceDevice::{Cpu, Metal};
    match choice {
        Some(ChapterAudioDeviceChoice::Metal) => available
            .contains(&Metal)
            .then_some(Metal)
            .ok_or(ChapterAudioBlockerKind::MetalUnavailable),
        None => available
            .first()
            .copied()
            .ok_or(ChapterAudioBlockerKind::ResourceNotReady),
        _ => available
            .contains(&Cpu)
            .then_some(Cpu)
            .ok_or(ChapterAudioBlockerKind::ResourceNotReady),
    }
}

pub(crate) fn synthesis_device(
    app: &tauri::AppHandle,
    choice: Option<ChapterAudioDeviceChoice>,
    entry: &ModelEntry,
    language: Language,
    revision: &str,
) -> Result<InferenceDevice, ChapterAudioBlockerKind> {
    let preferred = preferred_device(app, choice, entry)?;
    Ok(
        if choice.is_none() && engine::acceleration::preference(app).is_none() {
            device_with_evidence(entry, language, preferred, revision)
        } else {
            preferred
        },
    )
}

fn prepare_entry(
    entry: &ModelEntry,
    device: InferenceDevice,
    bytes: Option<f64>,
) -> Option<RecommendedModel> {
    let missing = match entry.resource {
        ResourceState::Ready => Some(0.0),
        ResourceState::Missing { missing_bytes }
        | ResourceState::Partial { missing_bytes, .. }
        | ResourceState::Failed { missing_bytes, .. } => Some(missing_bytes),
        ResourceState::Downloading {
            total_bytes,
            downloaded_bytes,
            ..
        } => Some((total_bytes - downloaded_bytes).max(0.0)),
        _ => None,
    };
    if bytes
        .zip(missing)
        .is_some_and(|(available, required)| required > available)
    {
        return None;
    }
    Some(RecommendedModel {
        metrics: Metrics::default(),
        backend: entry.backend.clone(),
        model: entry.model.clone(),
        name: entry.name.clone(),
        device,
        ready: entry.resource == ResourceState::Ready,
        missing_bytes: missing,
    })
}

pub(super) fn preparation_candidates(
    app: &tauri::AppHandle,
    models: &[ModelEntry],
    language: Language,
    device: Option<ChapterAudioDeviceChoice>,
    ram: Option<u64>,
    vram: Option<u64>,
    bytes: Option<f64>,
) -> (
    Vec<(RecommendedModel, CompatibilityEvidence)>,
    Vec<RecommendationBlocker>,
) {
    let registry = app.state::<engine::EngineState>().registry().ok();
    let mut blockers = Vec::new();
    let candidates: Vec<_> = models
        .iter()
        .filter(|entry| entry.capabilities.preset && !entry.voice_catalog.is_empty())
        .filter_map(|entry| {
            let revision =
                engine::catalog::text_revision(registry.as_ref()?, &entry.backend, &entry.model)?;
            let device = synthesis_device(app, device, entry, language, &revision).ok()?;
            if !language_supported(entry, language) {
                return None;
            }
            let evidence = evidence_for(entry, language, device, &revision)?;
            if !fits_device_memory(entry, device, ram, vram) {
                if !blockers.contains(&RecommendationBlocker::Memory) {
                    blockers.push(RecommendationBlocker::Memory);
                }
                return None;
            }
            let Some(mut candidate) = prepare_entry(entry, device, bytes) else {
                if !blockers.contains(&RecommendationBlocker::Disk) {
                    blockers.push(RecommendationBlocker::Disk);
                }
                return None;
            };
            candidate.metrics =
                preference::metrics(entry, &revision, device, language, Purpose::Listening);
            Some((candidate, evidence))
        })
        .collect();
    (candidates, blockers)
}

async fn recommend(
    app: &tauri::AppHandle,
    project: Option<&str>,
    chapter: Option<&str>,
    device: Option<ChapterAudioDeviceChoice>,
    language: Option<Language>,
) -> Result<Recommendation, engine::commands::EngineCommandError> {
    let language = match (language, project, chapter) {
        (Some(language), _, _) => language,
        (_, Some(project), Some(chapter)) => chapter_language(app, project, chapter).await,
        _ => Language::Unknown,
    };
    let models = engine::commands::routing_models(app).await?;
    let saved = preferences(app);
    let priority = saved.model_priority;
    let (storage, profile) = tokio::join!(
        engine::commands::get_storage_status(app.clone()),
        hardware::detect_profile(),
    );
    let ram = profile.routing_ram_bytes();
    let vram = profile.gpu_vram_bytes;
    let tier = profile.tier;
    let mut pool = crate::voice_binding::load_presets(
        app,
        &models,
        device,
        project.unwrap_or_default(),
        language,
        PresetUse::Synthesize(Purpose::Listening, ram, vram),
        tier,
    )
    .await;
    pool.set_priority(&priority);

    let bytes = storage.ok().and_then(|status| status.available_bytes);
    let (mut candidates, blockers) =
        preparation_candidates(app, &models, language, device, ram, vram, bytes);
    if pool.default_narrator().is_some() {
        pool.set_preference(saved.preference);
    } else {
        pool.preference =
            preference::resolve(saved.preference, candidates.iter().map(|(c, _)| c.metrics));
    }
    let preference = pool.preference;
    let ready_voice = pool.default_narrator().cloned();
    rank_recommendations(
        &mut candidates,
        &priority,
        ready_voice.as_ref(),
        preference,
        tier,
    );
    let reason = pool.reason().or_else(|| {
        candidates.first().map(|(c, e)| {
            if priority_rank(&priority, &c.backend, &c.model) != u32::MAX {
                SpeechReason::Manual
            } else {
                let min_tier = hardware::expressive_min_tier(&c.backend, &c.model);
                c.metrics
                    .evaluate(preference, Some(*e), c.device, tier, min_tier)
                    .1
            }
        })
    });
    let mut candidates = candidates.into_iter();
    let primary = candidates.next().map(|(candidate, _)| candidate);
    let lighter = primary.as_ref().and_then(|primary| {
        candidates
            .find(|(alternative, evidence)| {
                (*evidence == CompatibilityEvidence::Compact && primary.backend != "kokoro")
                    || alternative
                        .missing_bytes
                        .zip(primary.missing_bytes)
                        .is_some_and(|(other, first)| other + 50_000_000.0 < first)
            })
            .map(|(candidate, _)| candidate)
    });
    Ok(Recommendation {
        preference,
        reason,
        language,
        device_profile: profile,
        ready_voice,
        primary,
        lighter,
        blockers,
    })
}

/// 手动顺序和可直接开听的选择优先，首次下载与就绪选声共用偏好排序。
fn rank_recommendations(
    candidates: &mut [(RecommendedModel, CompatibilityEvidence)],
    priority: &[SpeechModelKey],
    ready_voice: Option<&VoiceRef>,
    preference: SpeechPreference,
    tier: ComputeTier,
) {
    candidates.sort_by_key(|(candidate, evidence)| {
        let selected = matches!(ready_voice,
            Some(VoiceRef::Preset { backend, model, .. })
            if candidate.backend == *backend && candidate.model == *model
        );
        let min_tier = hardware::expressive_min_tier(&candidate.backend, &candidate.model);
        (
            priority_rank(priority, &candidate.backend, &candidate.model),
            !selected,
            !candidate.ready,
            candidate
                .metrics
                .evaluate(
                    preference,
                    Some(*evidence),
                    candidate.device,
                    tier,
                    min_tier,
                )
                .0,
            candidate.backend.clone(),
            candidate.model.clone(),
        )
    });
}

/// 已保存的自动选择顺序；状态不可读时按未调整处理，自动选择照常进行。
pub(crate) fn model_priority(app: &tauri::AppHandle) -> Vec<SpeechModelKey> {
    preferences(app).model_priority
}

pub(crate) fn preferences(app: &tauri::AppHandle) -> SpeechPreferences {
    app.try_state::<Arc<AppState>>()
        .and_then(|state| state.speech(None).ok())
        .unwrap_or_default()
}

/// 模型在手动顺序里的位次；未列入为 `u32::MAX`，排在已列入的模型之后。
pub(crate) fn priority_rank(order: &[SpeechModelKey], backend: &str, model: &str) -> u32 {
    order
        .iter()
        .position(|key| key.backend == backend && key.model == model)
        .map_or(u32::MAX, |index| index as u32)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn tts_recommend(
    app: tauri::AppHandle,
    project_id: Option<String>,
    chapter_id: Option<String>,
    device: Option<ChapterAudioDeviceChoice>,
    language: Option<Language>,
) -> Result<Recommendation, engine::commands::EngineCommandError> {
    recommend(
        &app,
        project_id.as_deref(),
        chapter_id.as_deref(),
        device,
        language,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::tts_routing::test_support::model;

    #[test]
    fn chapter_device_respects_capability_and_explicit_overrides() {
        use ChapterAudioBlockerKind::{MetalUnavailable, ResourceNotReady};
        use ChapterAudioDeviceChoice as Choice;
        use InferenceDevice::{Cpu, Cuda, Metal};

        assert_eq!(select_device(None, &[Metal, Cpu]), Ok(Metal));
        assert_eq!(select_device(None, &[Cuda, Cpu]), Ok(Cuda));
        assert_eq!(select_device(None, &[Cpu]), Ok(Cpu));
        assert_eq!(select_device(Some(Choice::Cpu), &[Cpu, Metal]), Ok(Cpu));
        assert_eq!(
            select_device(Some(Choice::Metal), &[Cpu]),
            Err(MetalUnavailable)
        );
        assert_eq!(
            select_device(Some(Choice::Cpu), &[Metal]),
            Err(ResourceNotReady)
        );
        assert_eq!(select_device(None, &[]), Err(ResourceNotReady));
    }

    #[test]
    fn initial_recommendation_is_pinned_to_verified_languages_devices_and_revisions() {
        let kokoro = model("kokoro", "1.1-zh-g2pw", ResourceState::Ready);
        let revision = "backend-owned-text-v2:01e7505-runtime-f32-v3-text-v5-loqui-neural-0.4.0:v5";
        for device in [
            InferenceDevice::Cpu,
            InferenceDevice::Metal,
            InferenceDevice::Cuda,
        ] {
            let evidence = evidence_for(&kokoro, Language::Chinese, device, revision).unwrap();
            assert_eq!(evidence, CompatibilityEvidence::Compact);
        }
        assert!(evidence_for(&kokoro, Language::Other, InferenceDevice::Cpu, revision).is_none());
        assert!(
            evidence_for(
                &kokoro,
                Language::Chinese,
                InferenceDevice::Cpu,
                "unverified"
            )
            .is_none()
        );
        let moss = model("moss", "nano-candle", ResourceState::Ready);
        let revision = "backend-owned-text-v2:44502f80dbf9743528fa921cc544d662c685ebec:v1";
        assert!(evidence_for(&moss, Language::Chinese, InferenceDevice::Cpu, revision).is_some());
        assert!(evidence_for(&moss, Language::Chinese, InferenceDevice::Metal, revision).is_none());
    }

    #[test]
    fn ready_candidates_respect_known_language_and_memory_limits() {
        let kokoro = model("kokoro", "1.1-zh-g2pw", ResourceState::Ready);
        let moss = model("moss", "nano-candle", ResourceState::Ready);
        assert_eq!(
            Language::of("Die Geschichte beginnt im Wald."),
            Language::Unknown
        );
        assert_eq!(
            Language::of("The story begins in the woods."),
            Language::English
        );
        let eligible = |entry: &ModelEntry, language, device, ram| {
            PresetUse::Synthesize(Purpose::Listening, ram, None).eligible(entry, language, device)
        };
        assert!(!PresetUse::Suggest.eligible(&kokoro, Language::Other, InferenceDevice::Cpu));
        assert!(!eligible(
            &kokoro,
            Language::Other,
            InferenceDevice::Cpu,
            None
        ));
        assert!(!eligible(
            &moss,
            Language::Chinese,
            InferenceDevice::Cpu,
            None
        ));
        assert!(!eligible(
            &moss,
            Language::Chinese,
            InferenceDevice::Metal,
            Some(2 << 30)
        ));
        assert!(eligible(
            &moss,
            Language::Chinese,
            InferenceDevice::Cpu,
            Some(3 << 30)
        ));
        assert!(eligible(
            &model("another", "ready", ResourceState::Ready),
            Language::Other,
            InferenceDevice::Cpu,
            None
        ));
    }

    #[test]
    fn auto_device_uses_verified_alternative_when_preferred_lacks_language_evidence() {
        let mut kokoro = model(
            "kokoro",
            "1.1-zh-g2pw",
            ResourceState::Missing {
                missing_bytes: 64.0,
            },
        );
        kokoro.available_devices.push(InferenceDevice::Metal);
        let revision = "backend-owned-text-v2:01e7505-runtime-f32-v3-text-v5-loqui-neural-0.4.0:v5";
        for device in [
            InferenceDevice::Metal,
            InferenceDevice::Vulkan,
            InferenceDevice::Rocm,
            InferenceDevice::Cuda,
        ] {
            assert_eq!(
                device_with_evidence(&kokoro, Language::English, device, revision),
                InferenceDevice::Cpu
            );
        }
        assert_eq!(
            device_with_evidence(&kokoro, Language::Chinese, InferenceDevice::Metal, revision),
            InferenceDevice::Metal
        );
    }

    #[test]
    fn preparation_needs_space_only_for_missing_resources() {
        let missing = model(
            "kokoro",
            "test",
            ResourceState::Missing {
                missing_bytes: 128.0,
            },
        );
        assert!(prepare_entry(&missing, InferenceDevice::Cpu, Some(127.0)).is_none());
        assert!(prepare_entry(&missing, InferenceDevice::Cpu, Some(128.0)).is_some());
        let ready = model("kokoro", "test", ResourceState::Ready);
        assert!(
            prepare_entry(&ready, InferenceDevice::Cpu, Some(0.0))
                .unwrap()
                .ready
        );
    }

    #[test]
    fn a_saved_order_leads_the_first_run_recommendation() {
        let key = |backend: &str, model: &str| SpeechModelKey {
            backend: backend.into(),
            model: model.into(),
        };
        let recommendation = |backend: &str, model: &str, ready| RecommendedModel {
            metrics: Metrics::default(),
            backend: backend.into(),
            model: model.into(),
            name: model.into(),
            device: InferenceDevice::Cpu,
            ready,
            missing_bytes: None,
        };
        let mut candidates = vec![
            (
                recommendation("kokoro", "1.1-zh-g2pw", true),
                CompatibilityEvidence::Compact,
            ),
            (
                recommendation("moss", "nano-candle", true),
                CompatibilityEvidence::Standard,
            ),
        ];
        assert_eq!(priority_rank(&[], "kokoro", "1.1-zh-g2pw"), u32::MAX);
        rank_recommendations(
            &mut candidates,
            &[],
            None,
            SpeechPreference::Balanced,
            ComputeTier::Ultra,
        );
        assert_eq!(candidates[0].0.backend, "kokoro");

        candidates.push((
            recommendation("voxcpm", "2b-q8_0", false),
            CompatibilityEvidence::Expressive,
        ));
        for (model, _) in &mut candidates {
            model.ready = false;
        }
        rank_recommendations(
            &mut candidates,
            &[],
            None,
            SpeechPreference::Balanced,
            ComputeTier::Ultra,
        );
        assert_eq!(candidates[0].0.backend, "kokoro");
        candidates
            .iter_mut()
            .find(|(entry, _)| entry.backend == "voxcpm")
            .unwrap()
            .0
            .device = InferenceDevice::Metal;
        // Standard tier (e.g. Apple M1/M4 base) keeps Kokoro first for smooth synthesis.
        rank_recommendations(
            &mut candidates,
            &[],
            None,
            SpeechPreference::Balanced,
            ComputeTier::Standard,
        );
        assert_eq!(candidates[0].0.backend, "kokoro");
        // High tier (e.g. M2 Pro / RTX 5060) promotes VoxCPM Q8 over Kokoro.
        rank_recommendations(
            &mut candidates,
            &[],
            None,
            SpeechPreference::Balanced,
            ComputeTier::High,
        );
        assert_eq!(candidates[0].0.backend, "voxcpm");
        assert_eq!(candidates[1].0.backend, "kokoro");

        // Ultra tier (e.g. M4 Pro / RTX 5070) promotes Qwen 1.7B CustomVoice first.
        let mut qwen = recommendation("qwen", crate::voice_binding::QWEN_MODEL, false);
        qwen.device = InferenceDevice::Metal;
        candidates.push((qwen, CompatibilityEvidence::Expressive));
        rank_recommendations(
            &mut candidates,
            &[],
            None,
            SpeechPreference::Balanced,
            ComputeTier::High,
        );
        assert_eq!(candidates[0].0.backend, "voxcpm");
        rank_recommendations(
            &mut candidates,
            &[],
            None,
            SpeechPreference::Balanced,
            ComputeTier::Ultra,
        );
        assert_eq!(candidates[0].0.backend, "qwen");
        candidates.retain(|(entry, _)| entry.backend != "qwen");

        // 把 MOSS 排到前面后，首次准备推荐随之改变；未列入的模型保持在后。
        let priority = [key("moss", "nano-candle")];
        assert_eq!(priority_rank(&priority, "moss", "nano-candle"), 0);
        rank_recommendations(
            &mut candidates,
            &priority,
            None,
            SpeechPreference::Balanced,
            ComputeTier::Ultra,
        );
        assert_eq!(candidates[0].0.backend, "moss");
        candidates[0].0.metrics = Metrics {
            score: Some(85),
            rtf: Some(400),
            style: false,
        };
        candidates[1].0.metrics = Metrics {
            score: Some(95),
            rtf: Some(800),
            style: true,
        };
        for mode in [SpeechPreference::Quality, SpeechPreference::Balanced] {
            rank_recommendations(&mut candidates, &[], None, mode, ComputeTier::Ultra);
            assert_eq!(candidates[0].0.metrics.score, Some(95));
        }
        rank_recommendations(
            &mut candidates,
            &[],
            None,
            SpeechPreference::Speed,
            ComputeTier::Ultra,
        );
        assert_eq!(candidates[0].0.metrics.rtf, Some(400));
        candidates[0].0.metrics.rtf = Some(1200);
        candidates[1].0.metrics.rtf = Some(1700);
        rank_recommendations(
            &mut candidates,
            &[],
            None,
            SpeechPreference::Balanced,
            ComputeTier::Ultra,
        );
        assert_eq!(candidates[0].0.metrics.rtf, Some(1200));
    }
    #[test]
    fn qwen_qualification_is_scoped_to_the_measured_chinese_metal_path() {
        use crate::voice_binding::QWEN_MODEL;
        use InferenceDevice::*;
        let mut entry = model("qwen", QWEN_MODEL, ResourceState::Ready);
        entry.capabilities.preset = true;
        entry.capabilities.narration_style = true;
        assert_eq!(
            evidence_for(&entry, Language::Chinese, Metal, MEASURED_QWEN),
            Some(CompatibilityEvidence::Expressive)
        );
        assert!(!verified(&entry, Language::English, Metal, MEASURED_QWEN));
        assert!(!verified(&entry, Language::Chinese, Cpu, MEASURED_QWEN));
        assert!(!verified(&entry, Language::Chinese, Metal, "new"));
        entry.capabilities.narration_style = false;
        assert!(!verified(&entry, Language::Chinese, Metal, MEASURED_QWEN));
    }

    #[test]
    fn qwen_metal_budgets_distinguish_presets_and_clones_for_immediate_work() {
        use InferenceDevice::*;
        for (name, gib) in [(crate::voice_binding::QWEN_MODEL, 10), ("1.7b-base", 12)] {
            let entry = model("qwen", name, ResourceState::Ready);
            assert!(PresetUse::Suggest.eligible(&entry, Language::Chinese, Metal));
            for purpose in [Purpose::Listening, Purpose::Production] {
                let eligible = |ram| {
                    PresetUse::Synthesize(purpose, ram, None).eligible(
                        &entry,
                        Language::Chinese,
                        Metal,
                    )
                };
                assert!(!eligible(None));
                assert!(!eligible(Some((gib << 30) - 1)));
                assert!(eligible(Some(gib << 30)));
            }
            let cuda = |bytes| {
                PresetUse::Synthesize(Purpose::Listening, None, Some(bytes)).eligible(
                    &entry,
                    Language::Chinese,
                    Cuda,
                )
            };
            assert!(!cuda((gib << 30) - 1));
            assert!(cuda(gib << 30));
            for device in [Cpu, Cuda] {
                assert!(fits_memory(&entry, device, None));
            }
        }
        let light = model("kokoro", "1.1-zh-g2pw", ResourceState::Ready);
        assert!(
            PresetUse::Synthesize(Purpose::Listening, None, None).eligible(
                &light,
                Language::Chinese,
                Metal
            )
        );
    }

    #[test]
    fn vox_evidence_requires_the_verified_front_end_capabilities_and_memory() {
        let mut vox = model("voxcpm", "2b-q8_0", ResourceState::Ready);
        let rev = MEASURED_VOXCPM;
        use InferenceDevice::*;
        assert!(!verified(&vox, Language::Chinese, Metal, rev));
        vox.capabilities.narration_style = true;
        vox.capabilities.reference_cloning = true;
        for device in [Cpu, Metal] {
            assert_eq!(
                evidence_for(&vox, Language::Chinese, device, rev),
                Some(CompatibilityEvidence::Expressive)
            );
            assert!(!verified(&vox, Language::Unknown, device, rev));
            assert!(!verified(&vox, Language::of("Hi!"), device, rev));
            for language in [Language::Chinese, Language::Unknown] {
                assert!(PresetUse::Suggest.eligible(&vox, language, device));
                for purpose in [Purpose::Listening, Purpose::Production] {
                    let eligible = |ram| {
                        PresetUse::Synthesize(purpose, ram, None).eligible(&vox, language, device)
                    };
                    assert!(!eligible(None));
                    assert!(!eligible(Some((6 << 30) - 1)));
                    assert!(eligible(Some(6 << 30)));
                }
            }
            assert!(!verified(&vox, Language::English, device, rev));
            assert!(!verified(&vox, Language::Other, device, rev));
            assert!(!verified(
                &vox,
                Language::Chinese,
                device,
                &format!("{rev}-new")
            ));
        }
        assert!(!verified(&vox, Language::Chinese, Cuda, rev));
        vox.model = "2b-bf16".into();
        assert!(!verified(&vox, Language::Chinese, Metal, rev));
    }
}
