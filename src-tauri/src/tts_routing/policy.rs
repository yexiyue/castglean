use super::store::{Rating, evidence, statement};
use crate::{
    app_state::{AppState, speech::SpeechModelKey},
    chapter_audio::{
        ChapterAudioDeviceChoice,
        plan::{SynthesisDevice, UnitConfig},
    },
    engine::{self, InferenceDevice, ModelEntry, ResourceState},
    voice_binding::{BindingTarget, VoiceRef},
};
use sea_orm::{ConnectionTrait, DatabaseConnection};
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
                '\u{3400}'..='\u{9fff}' | '\u{20000}'..='\u{323af}' => han += 1,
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
    pub language: Language,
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
#[derive(Clone, Copy)]
struct CompatibilityEvidence {
    compact: bool,
}

fn evidence_for(
    entry: &ModelEntry,
    language: Language,
    device: SynthesisDevice,
    revision: &str,
) -> Option<CompatibilityEvidence> {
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
            SynthesisDevice::Cpu,
        ) => Some(CompatibilityEvidence { compact: true }),
        // The native mixed chapter and the CPU-cache acceptance ran actual
        // inference on this revision.
        (
            "moss",
            "nano-candle",
            "44502f80dbf9743528fa921cc544d662c685ebec",
            Language::Chinese,
            SynthesisDevice::Cpu,
        ) => Some(CompatibilityEvidence { compact: false }),
        _ => None,
    }
}

pub(crate) fn revision(app: &tauri::AppHandle, backend: &str, model: &str) -> Option<String> {
    let engine = app.try_state::<engine::EngineState>()?;
    UnitConfig::current(&engine.registry().ok()?, backend, model)
}

#[derive(Default)]
pub(crate) struct Observations {
    feedback: Vec<Feedback>,
    timing: Vec<Timing>,
}

struct Feedback {
    project: String,
    target: String,
    backend: String,
    model: String,
    revision: String,
    voice: String,
    vote: i32,
    fit_only: bool,
}

struct Timing {
    backend: String,
    model: String,
    revision: String,
    device: String,
    cold: bool,
    first_ms: Option<f64>,
    rtf: f64,
}

impl Observations {
    pub(crate) async fn load(
        db: &DatabaseConnection,
        language: Language,
    ) -> Result<Self, sea_orm::DbErr> {
        let mut feedback = Vec::new();
        for row in db.query_all_raw(statement(
            "SELECT project_id, target, backend, model, revision, voice, rating, comparison, adopted
             FROM tts_feedback WHERE language = ? OR language = 'unknown'",
            [language.key().into()],
        )).await? {
            let rating: Option<String> = row.try_get("", "rating")?;
            let rating = rating.as_deref().and_then(Rating::parse);
            let comparison = row.try_get("", "comparison")?;
            let adopted = row.try_get("", "adopted")?;
            let vote = evidence(rating, comparison, adopted);
            if vote == 0 {
                continue;
            }
            feedback.push(Feedback {
                project: row.try_get("", "project_id")?,
                target: row.try_get("", "target")?,
                backend: row.try_get("", "backend")?,
                model: row.try_get("", "model")?,
                revision: row.try_get("", "revision")?,
                voice: row.try_get("", "voice")?,
                vote,
                fit_only: !adopted && comparison == 0 && rating == Some(Rating::VoiceFit),
            });
        }
        let mut timing = Vec::new();
        for row in db
            .query_all_raw(statement(
                "SELECT backend, model, revision, device, cold, first_ms, rtf FROM tts_timing
             WHERE preview = 0 AND samples >= 2",
                [],
            ))
            .await?
        {
            timing.push(Timing {
                backend: row.try_get("", "backend")?,
                model: row.try_get("", "model")?,
                revision: row.try_get("", "revision")?,
                device: row.try_get("", "device")?,
                cold: row.try_get("", "cold")?,
                first_ms: row.try_get("", "first_ms")?,
                rtf: row.try_get("", "rtf")?,
            });
        }
        Ok(Self { feedback, timing })
    }

    pub(crate) fn quality(
        &self,
        project: &str,
        target: &str,
        voice: &VoiceRef,
        revision: &str,
    ) -> f64 {
        let VoiceRef::Preset {
            backend,
            model,
            voice,
        } = voice
        else {
            return 0.0;
        };
        let mut positive = 0.0;
        let mut negative = 0.0;
        let kind = target.split(':').next();
        for item in &self.feedback {
            if item.backend != *backend
                || item.model != *model
                || item.voice != *voice
                || item.revision != revision
                || item.target.split(':').next() != kind
            {
                continue;
            }
            let exact = item.project == project && item.target == target;
            if item.fit_only && !exact {
                continue;
            }
            let scale = if exact {
                1.0
            } else if item.project == project {
                0.35
            } else {
                0.15
            };
            positive += f64::from(item.vote.max(0)) * scale;
            negative += f64::from((-item.vote).max(0)) * scale;
        }
        (positive - negative) / (8.0 + positive + negative)
    }

    pub(crate) fn speed(
        &self,
        entry: &ModelEntry,
        revision: &str,
        device: SynthesisDevice,
        purpose: Purpose,
    ) -> Option<f64> {
        let rows = self.timing.iter().filter(|item| {
            item.backend == entry.backend
                && item.model == entry.model
                && item.revision == revision
                && item.device == device.as_str()
        });
        match purpose {
            Purpose::Listening => rows.filter(|item| item.cold).find_map(|item| item.first_ms),
            Purpose::Production => rows
                .filter(|item| !item.cold)
                .map(|item| item.rtf)
                .min_by(f64::total_cmp),
        }
    }
}

pub(crate) fn quality_band(evidence: f64, verified: bool) -> i32 {
    (evidence * 8.0).round() as i32 + i32::from(verified)
}

pub(crate) fn verified(
    entry: &ModelEntry,
    language: Language,
    device: SynthesisDevice,
    revision: &str,
) -> bool {
    evidence_for(entry, language, device, revision).is_some()
}

pub(crate) async fn available_ram() -> Option<u64> {
    tauri::async_runtime::spawn_blocking(crate::chapter_audio::available_synthesis_memory)
        .await
        .ok()
        .flatten()
}

fn language_supported(entry: &ModelEntry, language: Language) -> bool {
    // The bundled Kokoro front end has Mandarin and English phonemizers.
    (entry.backend.as_str(), entry.model.as_str(), language)
        != ("kokoro", "1.1-zh-g2pw", Language::Other)
}

fn fits_memory(entry: &ModelEntry, device: SynthesisDevice, ram: Option<u64>) -> bool {
    // Budget for the measured 2.39 GiB CPU peak and the shared-memory Metal path.
    if entry.backend == "moss" && entry.model == "nano-candle" && device != SynthesisDevice::Cuda {
        return ram.is_some_and(|available| available >= 3 * 1024 * 1024 * 1024);
    }
    true
}

pub(crate) fn eligible(
    entry: &ModelEntry,
    language: Language,
    device: SynthesisDevice,
    ram: Option<u64>,
) -> bool {
    language_supported(entry, language) && fits_memory(entry, device, ram)
}

fn device_with_evidence(
    entry: &ModelEntry,
    language: Language,
    preferred: SynthesisDevice,
    revision: &str,
) -> SynthesisDevice {
    if preferred == SynthesisDevice::Metal
        && entry.available_devices.contains(&InferenceDevice::Cpu)
        && !verified(entry, language, preferred, revision)
        && verified(entry, language, SynthesisDevice::Cpu, revision)
    {
        SynthesisDevice::Cpu
    } else {
        preferred
    }
}

pub(crate) fn synthesis_device(
    app: &tauri::AppHandle,
    choice: Option<ChapterAudioDeviceChoice>,
    entry: &ModelEntry,
    language: Language,
    revision: &str,
) -> Result<SynthesisDevice, crate::chapter_audio::ChapterAudioBlockerKind> {
    let preferred = SynthesisDevice::for_model(app, choice, entry)?;
    Ok(if choice.is_none() {
        device_with_evidence(entry, language, preferred, revision)
    } else {
        preferred
    })
}

pub(crate) fn entry_device(device: SynthesisDevice) -> InferenceDevice {
    match device {
        SynthesisDevice::Cpu => InferenceDevice::Cpu,
        SynthesisDevice::Metal => InferenceDevice::Metal,
        SynthesisDevice::Cuda => InferenceDevice::Cuda,
    }
}

fn prepare_entry(
    entry: &ModelEntry,
    device: SynthesisDevice,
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
        backend: entry.backend.clone(),
        model: entry.model.clone(),
        name: entry.name.clone(),
        device: entry_device(device),
        ready: entry.resource == ResourceState::Ready,
        missing_bytes: missing,
    })
}

pub(crate) async fn recommend(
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
    let models = engine::commands::routing_models(app.clone()).await?;
    let priority = model_priority(app);
    let (storage, ram) = tokio::join!(
        engine::commands::get_storage_status(app.clone()),
        available_ram(),
    );
    let mut pool = crate::voice_binding::load_presets(
        app,
        models.clone(),
        device,
        project.unwrap_or_default(),
        language,
        Purpose::Listening,
        ram,
    )
    .await;
    pool.set_priority(&priority);
    let ready_voice = pool.default_narrator().cloned();
    let bytes = storage.ok().and_then(|status| status.available_bytes);
    let registry = app.state::<engine::EngineState>().registry().ok();
    let mut blockers = Vec::new();
    let mut candidates: Vec<_> = models
        .iter()
        .filter(|entry| entry.capabilities.preset && !entry.voice_catalog.is_empty())
        .filter_map(|entry| {
            let revision = UnitConfig::current(registry.as_ref()?, &entry.backend, &entry.model)?;
            let device = synthesis_device(app, device, entry, language, &revision).ok()?;
            let evidence = evidence_for(entry, language, device, &revision)?;
            if !fits_memory(entry, device, ram) {
                if !blockers.contains(&RecommendationBlocker::Memory) {
                    blockers.push(RecommendationBlocker::Memory);
                }
                return None;
            }
            let Some(candidate) = prepare_entry(entry, device, bytes) else {
                if !blockers.contains(&RecommendationBlocker::Disk) {
                    blockers.push(RecommendationBlocker::Disk);
                }
                return None;
            };
            Some((candidate, evidence))
        })
        .collect();
    rank_recommendations(&mut candidates, &priority, ready_voice.as_ref());
    let primary = candidates.first().map(|(candidate, _)| candidate.clone());
    let lighter = primary.as_ref().and_then(|primary| {
        candidates
            .into_iter()
            .skip(1)
            .find(|(alternative, evidence)| {
                (evidence.compact && primary.backend != "kokoro")
                    || alternative
                        .missing_bytes
                        .zip(primary.missing_bytes)
                        .is_some_and(|(other, first)| other + 50_000_000.0 < first)
            })
            .map(|(candidate, _)| candidate)
    });
    Ok(Recommendation {
        language,
        ready_voice,
        primary,
        lighter,
        blockers,
    })
}

/// 首次准备推荐的先后：手动顺序优先，其内按「当前旁白所用、已就绪、轻量」。
fn rank_recommendations(
    candidates: &mut [(RecommendedModel, CompatibilityEvidence)],
    priority: &[SpeechModelKey],
    ready_voice: Option<&VoiceRef>,
) {
    candidates.sort_by_key(|(candidate, evidence)| {
        let selected = matches!(ready_voice,
            Some(VoiceRef::Preset { backend, model, .. })
            if candidate.backend == *backend && candidate.model == *model
        );
        (
            priority_rank(priority, &candidate.backend, &candidate.model),
            !selected,
            !candidate.ready,
            !evidence.compact,
        )
    });
}

/// 已保存的自动选择顺序；状态不可读时按未调整处理，自动选择照常进行。
pub(crate) fn model_priority(app: &tauri::AppHandle) -> Vec<SpeechModelKey> {
    app.try_state::<Arc<AppState>>()
        .and_then(|state| state.speech(None).ok())
        .map(|preferences| preferences.model_priority)
        .unwrap_or_default()
}

/// 模型在手动顺序里的位次；未列入为 `u32::MAX`，排在已列入的模型之后。
pub(crate) fn priority_rank(order: &[SpeechModelKey], backend: &str, model: &str) -> u32 {
    order
        .iter()
        .position(|key| key.backend == backend && key.model == model)
        .map_or(u32::MAX, |index| index as u32)
}

/// 能参与朗读的模型：有预置音色，且目录非空。
fn narrates(entry: &ModelEntry) -> bool {
    entry.capabilities.preset && !entry.voice_catalog.is_empty()
}

/// Only persist models eligible for automatic selection at save time.
fn narrating_keys(
    models: &[crate::voice_binding::ReadyModel],
    keys: Vec<SpeechModelKey>,
) -> Vec<SpeechModelKey> {
    let mut kept = Vec::new();
    for key in keys {
        if kept.len() >= 64 {
            break;
        }
        let known = models.iter().any(|entry| {
            entry.backend == key.backend && entry.model == key.model && entry.tried.is_some()
        });
        if known && !kept.contains(&key) {
            kept.push(key);
        }
    }
    kept
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SpeechModelBlocker {
    NotReady,
    Device,
    Language,
    Memory,
}

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SpeechModelRow {
    pub backend: String,
    pub model: String,
    /// 当前书籍语言与自动设备下参与自动选择。
    pub automatic: bool,
    pub blockers: Vec<SpeechModelBlocker>,
    /// 当前语言与设备组合有发布验证证据。
    pub verified: bool,
    pub device: Option<InferenceDevice>,
    /// 冷启动到首段可播放的毫秒数；没有可比样本时为空。
    pub startup_ms: Option<f64>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SpeechModelOrder {
    pub language: Language,
    /// 已保存手动顺序。
    pub customized: bool,
    pub default_voice: Option<VoiceRef>,
    /// 参与自动选择的模型在前，即尝试顺序；其余在后。
    pub rows: Vec<SpeechModelRow>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type, thiserror::Error)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SpeechOrderError {
    #[error("catalog_unavailable")]
    Catalog,
    #[error("preferences_unavailable")]
    Preferences,
}

impl From<engine::commands::EngineCommandError> for SpeechOrderError {
    fn from(_: engine::commands::EngineCommandError) -> Self {
        Self::Catalog
    }
}

impl From<crate::app_state::AppStateError> for SpeechOrderError {
    fn from(_: crate::app_state::AppStateError) -> Self {
        Self::Preferences
    }
}

/// 顺序视图的行：参与自动选择的按尝试顺序在前，其余按手动位次、再按目录顺序。
fn speech_rows(
    models: &[ModelEntry],
    ready: &[crate::voice_binding::ReadyModel],
    candidates: &[(usize, Option<SynthesisDevice>, bool)],
    language: Language,
    priority: &[SpeechModelKey],
    ram: Option<u64>,
) -> Vec<SpeechModelRow> {
    let mut rows: Vec<(u8, u32, usize, SpeechModelRow)> = candidates
        .iter()
        .map(|(index, device, verified)| {
            let entry = &models[*index];
            let preset = ready
                .iter()
                .position(|model| model.backend == entry.backend && model.model == entry.model);
            let tried = preset.and_then(|position| ready[position].tried);
            let supported = language_supported(entry, language);
            let fits = fits_memory(entry, device.unwrap_or(SynthesisDevice::Cpu), ram);
            let mut blockers = Vec::new();
            if preset.is_none() {
                blockers.push(if entry.resource == ResourceState::Ready {
                    SpeechModelBlocker::Device
                } else {
                    SpeechModelBlocker::NotReady
                });
            }
            if !supported {
                blockers.push(SpeechModelBlocker::Language);
            } else if preset.is_some_and(|position| !ready[position].eligible)
                || (preset.is_none() && !fits)
            {
                blockers.push(SpeechModelBlocker::Memory);
            }
            (
                u8::from(tried.is_none()),
                tried.map_or_else(
                    || priority_rank(priority, &entry.backend, &entry.model),
                    |position| position as u32,
                ),
                *index,
                SpeechModelRow {
                    backend: entry.backend.clone(),
                    model: entry.model.clone(),
                    automatic: tried.is_some(),
                    blockers,
                    verified: preset.map_or(*verified, |position| ready[position].verified),
                    device: preset
                        .map(|position| ready[position].device)
                        .or(*device)
                        .map(entry_device),
                    startup_ms: preset.and_then(|position| ready[position].speed),
                },
            )
        })
        .collect();
    rows.sort_by_key(|(group, rank, position, _)| (*group, *rank, *position));
    rows.into_iter().map(|(_, _, _, row)| row).collect()
}

/// 读取顺序视图；`order` 为 `Some` 时先保存（空表示恢复自动排序）再返回。
pub(crate) async fn speech_order(
    app: &tauri::AppHandle,
    language: Language,
    order: Option<Vec<SpeechModelKey>>,
) -> Result<SpeechModelOrder, SpeechOrderError> {
    let models = engine::commands::routing_models(app.clone()).await?;
    let saving = order.is_some();
    let ram = available_ram().await;
    let mut ready = crate::voice_binding::load_presets(
        app,
        models.clone(),
        None,
        "",
        language,
        Purpose::Listening,
        ram,
    )
    .await;
    let order = order.map(|keys| narrating_keys(&ready.ready_models(), keys));
    let state = app
        .try_state::<Arc<AppState>>()
        .ok_or(SpeechOrderError::Preferences)?
        .inner()
        .clone();
    let priority = tauri::async_runtime::spawn_blocking(move || state.speech(order))
        .await
        .map_err(|_| SpeechOrderError::Preferences)??
        .model_priority;
    ready.set_priority(&priority);
    let default_voice = ready.default_narrator().cloned();
    let ready = ready.ready_models();
    let registry = app
        .try_state::<engine::EngineState>()
        .and_then(|state| state.registry().ok());
    let candidates: Vec<_> = models
        .iter()
        .enumerate()
        .filter(|(_, entry)| narrates(entry))
        .map(|(index, entry)| {
            let facts = registry
                .as_ref()
                .and_then(|registry| UnitConfig::current(registry, &entry.backend, &entry.model))
                .and_then(|revision| {
                    let device = synthesis_device(app, None, entry, language, &revision).ok()?;
                    Some((device, verified(entry, language, device, &revision)))
                });
            (
                index,
                facts.map(|(device, _)| device),
                facts.is_some_and(|(_, verified)| verified),
            )
        })
        .collect();
    let rows = speech_rows(&models, &ready, &candidates, language, &priority, ram);
    if saving {
        super::preferences_changed(app);
    }
    Ok(SpeechModelOrder {
        language,
        customized: !priority.is_empty(),
        default_voice,
        rows,
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn speech_model_order(
    app: tauri::AppHandle,
    language: Language,
) -> Result<SpeechModelOrder, SpeechOrderError> {
    speech_order(&app, language, None).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn speech_model_order_save(
    app: tauri::AppHandle,
    language: Language,
    // 完整顺序；传空表示恢复自动排序。
    order: Vec<SpeechModelKey>,
) -> Result<SpeechModelOrder, SpeechOrderError> {
    speech_order(&app, language, Some(order)).await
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

    fn model(backend: &str, model: &str, resource: ResourceState) -> ModelEntry {
        ModelEntry {
            backend: backend.into(),
            model: model.into(),
            name: model.into(),
            compiled_devices: vec![InferenceDevice::Cpu, InferenceDevice::Metal],
            available_devices: vec![InferenceDevice::Cpu],
            voice_catalog: vec![],
            default_voice: String::new(),
            capabilities: engine::ModelCapabilities {
                preset: true,
                reference_cloning: false,
                style: false,
            },
            voices: 0,
            resource,
            unavailable_reason: None,
        }
    }

    #[test]
    fn initial_recommendation_is_pinned_to_verified_languages_devices_and_revisions() {
        let kokoro = model("kokoro", "1.1-zh-g2pw", ResourceState::Ready);
        let revision = "backend-owned-text-v2:01e7505-runtime-f32-v3-text-v5-loqui-neural-0.4.0:v5";
        for device in [
            SynthesisDevice::Cpu,
            SynthesisDevice::Metal,
            SynthesisDevice::Cuda,
        ] {
            let evidence = evidence_for(&kokoro, Language::Chinese, device, revision).unwrap();
            assert!(evidence.compact);
        }
        assert!(evidence_for(&kokoro, Language::Other, SynthesisDevice::Cpu, revision).is_none());
        assert!(
            evidence_for(
                &kokoro,
                Language::Chinese,
                SynthesisDevice::Cpu,
                "unverified"
            )
            .is_none()
        );
        let moss = model("moss", "nano-candle", ResourceState::Ready);
        let revision = "backend-owned-text-v2:44502f80dbf9743528fa921cc544d662c685ebec:v1";
        assert!(evidence_for(&moss, Language::Chinese, SynthesisDevice::Cpu, revision).is_some());
        assert!(evidence_for(&moss, Language::Chinese, SynthesisDevice::Metal, revision).is_none());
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
        assert!(!eligible(
            &kokoro,
            Language::Other,
            SynthesisDevice::Cpu,
            None
        ));
        assert!(!eligible(
            &moss,
            Language::Chinese,
            SynthesisDevice::Cpu,
            None
        ));
        assert!(!eligible(
            &moss,
            Language::Chinese,
            SynthesisDevice::Metal,
            Some(2 << 30)
        ));
        assert!(eligible(
            &moss,
            Language::Chinese,
            SynthesisDevice::Cpu,
            Some(3 << 30)
        ));
        assert!(eligible(
            &model("another", "ready", ResourceState::Ready),
            Language::Other,
            SynthesisDevice::Cpu,
            None
        ));
    }

    #[test]
    fn auto_device_uses_the_verified_cpu_pair_when_metal_lacks_language_evidence() {
        let mut kokoro = model(
            "kokoro",
            "1.1-zh-g2pw",
            ResourceState::Missing {
                missing_bytes: 64.0,
            },
        );
        kokoro.available_devices.push(InferenceDevice::Metal);
        let revision = "backend-owned-text-v2:01e7505-runtime-f32-v3-text-v5-loqui-neural-0.4.0:v5";
        assert_eq!(
            device_with_evidence(&kokoro, Language::English, SynthesisDevice::Metal, revision),
            SynthesisDevice::Cpu
        );
        assert_eq!(
            device_with_evidence(&kokoro, Language::Chinese, SynthesisDevice::Metal, revision),
            SynthesisDevice::Metal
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
        assert!(prepare_entry(&missing, SynthesisDevice::Cpu, Some(127.0)).is_none());
        assert!(prepare_entry(&missing, SynthesisDevice::Cpu, Some(128.0)).is_some());
        let ready = model("kokoro", "test", ResourceState::Ready);
        assert!(
            prepare_entry(&ready, SynthesisDevice::Cpu, Some(0.0))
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
                CompatibilityEvidence { compact: true },
            ),
            (
                recommendation("moss", "nano-candle", true),
                CompatibilityEvidence { compact: false },
            ),
        ];
        assert_eq!(priority_rank(&[], "kokoro", "1.1-zh-g2pw"), u32::MAX);
        rank_recommendations(&mut candidates, &[], None);
        assert_eq!(candidates[0].0.backend, "kokoro");

        // 把 MOSS 排到前面后，首次准备推荐随之改变；未列入的模型保持在后。
        let priority = [key("moss", "nano-candle")];
        assert_eq!(priority_rank(&priority, "moss", "nano-candle"), 0);
        rank_recommendations(&mut candidates, &priority, None);
        assert_eq!(candidates[0].0.backend, "moss");
    }

    #[test]
    fn order_rows_put_automatic_models_first_and_explain_the_rest() {
        use crate::voice_binding::ReadyModel;
        let key = |backend: &str, model: &str| SpeechModelKey {
            backend: backend.into(),
            model: model.into(),
        };
        let mut narrating = [
            model("kokoro", "1.1-zh-g2pw", ResourceState::Ready),
            model("moss", "nano-candle", ResourceState::Ready),
            model(
                "qwen",
                "fixed",
                ResourceState::Missing { missing_bytes: 4.0 },
            ),
            model(
                "other",
                "missing",
                ResourceState::Missing { missing_bytes: 8.0 },
            ),
        ];
        for entry in &mut narrating {
            entry.voice_catalog = vec![engine::PresetVoice {
                id: entry.model.clone(),
                name: entry.model.clone(),
            }];
        }
        // 内存不足时 Kokoro 就绪但不适用；MOSS 排在尝试顺序的第一位。
        let ready = [
            ReadyModel {
                backend: "kokoro".into(),
                model: "1.1-zh-g2pw".into(),
                tried: None,
                eligible: false,
                verified: true,
                device: SynthesisDevice::Cpu,
                speed: None,
            },
            ReadyModel {
                backend: "moss".into(),
                model: "nano-candle".into(),
                tried: Some(0),
                eligible: true,
                verified: true,
                device: SynthesisDevice::Cpu,
                speed: Some(900.0),
            },
        ];
        let candidates = narrating
            .iter()
            .enumerate()
            .map(|(index, entry)| (index, Some(SynthesisDevice::Cpu), entry.backend == "qwen"))
            .collect::<Vec<_>>();
        let rows = speech_rows(
            &narrating,
            &ready,
            &candidates,
            Language::Chinese,
            &[key("other", "missing")],
            None,
        );
        fn names(rows: &[SpeechModelRow]) -> Vec<(String, bool, Vec<SpeechModelBlocker>)> {
            rows.iter()
                .map(|row| (row.model.clone(), row.automatic, row.blockers.clone()))
                .collect()
        }
        let shown = |name: &str| name.to_owned();
        assert_eq!(
            names(&rows),
            [
                (shown("nano-candle"), true, vec![]),
                (shown("missing"), false, vec![SpeechModelBlocker::NotReady]),
                (
                    shown("1.1-zh-g2pw"),
                    false,
                    vec![SpeechModelBlocker::Memory]
                ),
                (shown("fixed"), false, vec![SpeechModelBlocker::NotReady]),
            ]
        );
        assert_eq!(
            (rows[0].device, rows[0].startup_ms),
            (Some(InferenceDevice::Cpu), Some(900.0))
        );
        assert!(!rows[2].automatic && rows[2].verified);
        assert!(
            narrating_keys(
                &ready,
                vec![
                    key("other", "missing"),
                    key("kokoro", "1.1-zh-g2pw"),
                    key("moss", "nano-candle"),
                    key("moss", "nano-candle"),
                    key("gone", "x")
                ]
            ) == [key("moss", "nano-candle")]
        );
    }

    #[test]
    fn listening_and_production_use_separate_timing_observations() {
        let entry = model("kokoro", "test", ResourceState::Ready);
        let timing = |cold, first_ms, rtf| Timing {
            backend: "kokoro".into(),
            model: "test".into(),
            revision: "r".into(),
            device: "cpu".into(),
            cold,
            first_ms,
            rtf,
        };
        let observations = Observations {
            feedback: vec![],
            timing: vec![timing(true, Some(1200.0), 3.0), timing(false, None, 0.7)],
        };
        assert_eq!(
            observations.speed(&entry, "r", SynthesisDevice::Cpu, Purpose::Listening),
            Some(1200.0)
        );
        assert_eq!(
            observations.speed(&entry, "r", SynthesisDevice::Cpu, Purpose::Production),
            Some(0.7)
        );
        assert_eq!(
            observations.speed(&entry, "changed", SynthesisDevice::Cpu, Purpose::Production),
            None
        );
        assert_eq!(
            observations.speed(&entry, "r", SynthesisDevice::Metal, Purpose::Listening),
            None
        );
    }
}
