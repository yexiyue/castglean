//! 本机朗读模型的手动顺序、适用性和设置页视图。
use super::policy::{PresetUse, fits_device_memory, language_supported};
use super::preference::SpeechReason;
use super::{Language, Purpose, priority_rank, synthesis_device, verified};
use crate::app_state::speech::SpeechPreference;
use crate::{
    app_state::{AppState, speech::SpeechModelKey},
    engine::{self, InferenceDevice, ModelEntry, ResourceState},
    voice_binding::VoiceRef,
};
use serde::Serialize;
use std::sync::Arc;
use tauri::Manager;

/// 能参与朗读的模型：有预置音色，且目录非空。
fn narrates(entry: &ModelEntry) -> bool {
    entry.capabilities.preset && !entry.voice_catalog.is_empty()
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
    pub preference: SpeechPreference,
    pub reason: Option<SpeechReason>,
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
    ready: &[crate::voice_binding::ReadyModel<'_>],
    unavailable_model: impl Fn(&ModelEntry) -> Option<(InferenceDevice, bool)>,
    language: Language,
    priority: &[SpeechModelKey],
    ram: Option<u64>,
    vram: Option<u64>,
) -> Vec<SpeechModelRow> {
    let mut rows: Vec<(u8, u32, usize, SpeechModelRow)> = models
        .iter()
        .enumerate()
        .filter(|(_, entry)| narrates(entry))
        .map(|(index, entry)| {
            let preset = ready
                .iter()
                .find(|model| model.backend == entry.backend && model.model == entry.model);
            let facts = preset
                .map(|model| (model.device, model.verified))
                .or_else(|| unavailable_model(entry));
            let device = facts.map(|(device, _)| device);
            let tried = preset.and_then(|model| model.tried);
            let supported = language_supported(entry, language);
            let fits = fits_device_memory(entry, device.unwrap_or(InferenceDevice::Cpu), ram, vram);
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
            } else if preset.is_some_and(|model| model.tried.is_none())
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
                index,
                SpeechModelRow {
                    backend: entry.backend.clone(),
                    model: entry.model.clone(),
                    automatic: tried.is_some(),
                    blockers,
                    verified: facts.is_some_and(|(_, verified)| verified),
                    device,
                    startup_ms: preset.and_then(|model| model.speed),
                },
            )
        })
        .collect();
    rows.sort_by_key(|(group, rank, position, _)| (*group, *rank, *position));
    rows.into_iter().map(|(_, _, _, row)| row).collect()
}

/// 读取顺序视图；`order` 为 `Some` 时先保存（空表示恢复自动排序）再返回。
async fn speech_order(
    app: &tauri::AppHandle,
    language: Language,
    order: Option<Vec<SpeechModelKey>>,
    preference: Option<SpeechPreference>,
) -> Result<SpeechModelOrder, SpeechOrderError> {
    // A preference changes ranking only. Editing the priority list also
    // validates the submitted model keys against current resources.
    let models = if order.is_some() {
        engine::commands::routing_models(app).await?
    } else {
        engine::commands::casting_models(app).await?
    };
    let saving = order.is_some() || preference.is_some();
    let profile = super::hardware::detect_profile().await;
    let ram = profile.routing_ram_bytes();
    let vram = profile.gpu_vram_bytes;
    let mut ready = crate::voice_binding::load_presets(
        app,
        &models,
        None,
        "",
        language,
        PresetUse::Synthesize(Purpose::Listening, ram, vram),
        profile.tier,
    )
    .await;
    let order = order.map(|keys| ready.narrating_keys(keys));
    let state = app
        .try_state::<Arc<AppState>>()
        .ok_or(SpeechOrderError::Preferences)?
        .inner()
        .clone();
    let saved = tauri::async_runtime::spawn_blocking(move || match preference {
        Some(mode) => state.save_preference(mode),
        None => state.speech(order),
    })
    .await
    .map_err(|_| SpeechOrderError::Preferences)??;
    let priority = saved.model_priority;
    ready.set_preference(saved.preference);
    let preference = if saved.preference.is_none() && ready.default_narrator().is_none() {
        let bytes = engine::commands::get_storage_status(app.clone())
            .await
            .ok()
            .and_then(|s| s.available_bytes);
        let (candidates, _) =
            super::policy::preparation_candidates(app, &models, language, None, ram, vram, bytes);
        super::preference::resolve(None, candidates.iter().map(|(c, _)| c.metrics))
    } else {
        ready.preference
    };
    ready.set_priority(&priority);
    let reason = ready.reason();
    let (narrator, ready) = ready.narrator_order();
    let registry = app
        .try_state::<engine::EngineState>()
        .and_then(|state| state.registry().ok());
    let unavailable_model = |entry: &ModelEntry| {
        let revision =
            engine::catalog::text_revision(registry.as_ref()?, &entry.backend, &entry.model)?;
        let device = synthesis_device(app, None, entry, language, &revision).ok()?;
        Some((device, verified(entry, language, device, &revision)))
    };
    let rows = speech_rows(
        &models,
        &ready,
        unavailable_model,
        language,
        &priority,
        ram,
        vram,
    );
    if saving {
        super::preferences_changed(app);
    }
    Ok(SpeechModelOrder {
        language,
        customized: !priority.is_empty(),
        preference,
        reason,
        default_voice: narrator.cloned(),
        rows,
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn speech_model_order(
    app: tauri::AppHandle,
    language: Language,
) -> Result<SpeechModelOrder, SpeechOrderError> {
    speech_order(&app, language, None, None).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn speech_model_order_save(
    app: tauri::AppHandle,
    language: Language,
    // 完整顺序；传空表示恢复自动排序。
    order: Option<Vec<SpeechModelKey>>,
    preference: Option<SpeechPreference>,
) -> Result<SpeechModelOrder, SpeechOrderError> {
    speech_order(&app, language, order, preference).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tts_routing::test_support::model;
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
                description: None,
                id: entry.model.clone(),
                name: entry.model.clone(),
            }];
        }
        // 内存不足时 Kokoro 就绪但不适用；MOSS 排在尝试顺序的第一位。
        let ready = [
            ReadyModel {
                backend: "kokoro",
                model: "1.1-zh-g2pw",
                tried: None,
                verified: true,
                device: InferenceDevice::Cpu,
                speed: None,
            },
            ReadyModel {
                backend: "moss",
                model: "nano-candle",
                tried: Some(0),
                verified: true,
                device: InferenceDevice::Cpu,
                speed: Some(900.0),
            },
        ];
        let rows = speech_rows(
            &narrating,
            &ready,
            |entry| {
                assert!(matches!(entry.backend.as_str(), "qwen" | "other"));
                Some((InferenceDevice::Cpu, entry.backend == "qwen"))
            },
            Language::Chinese,
            &[key("other", "missing")],
            None,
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
    }
}
