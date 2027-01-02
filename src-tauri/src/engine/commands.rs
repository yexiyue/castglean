//! 引擎 IPC：参数校验后委托领域模块，自身无业务逻辑。
use serde::{Deserialize, Serialize};

use super::{
    EngineState, ModelEntry, PrepareOutcome, catalog,
    config::{EngineSettingsChange, EngineSettingsView},
    inventory,
};
use tauri::{Manager, State};

/// 引擎命令错误：类型化到前端可区分的程度。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub(crate) enum EngineCommandError {
    /// 引擎内部错误；可能含凭据的原始错误不跨 IPC 传播。
    Internal,
    /// The submitted settings snapshot has been superseded.
    Conflict,
    /// 无效输入（未知后端/模型或非法设置）。
    Invalid(String),
}

impl From<anyhow::Error> for EngineCommandError {
    fn from(error: anyhow::Error) -> Self {
        // 原始下载错误可能含凭据，只向前端返回稳定分类。
        let _ = error; // Download errors may contain credential-bearing URLs.
        EngineCommandError::Internal
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn list_models(
    app: tauri::AppHandle,
    backend: Option<String>,
    model: Option<String>,
) -> Result<Vec<ModelEntry>, EngineCommandError> {
    super::acceleration::ensure(&app).await;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<EngineState>();
        let entries = if backend.is_none() && model.is_none() {
            tauri::async_runtime::block_on(catalog::list_models(&state))
        } else {
            tauri::async_runtime::block_on(catalog::list_matching_models(&state, |b, m, _| {
                backend.as_deref().is_none_or(|value| value == b)
                    && model.as_deref().is_none_or(|value| value == m)
            }))
        }?;
        Ok::<_, anyhow::Error>(preview_devices(entries, |e| {
            super::acceleration::devices(&app, e)
        }))
    })
    .await
    .map_err(|_| EngineCommandError::Internal)?
    .map_err(EngineCommandError::from)
}

/// Suggestions can reuse the full inventory already shown in the workspace.
/// Never use this shortcut to admit a download, audition or chapter synthesis.
pub(crate) async fn casting_models(
    app: &tauri::AppHandle,
) -> Result<std::sync::Arc<[ModelEntry]>, EngineCommandError> {
    super::acceleration::ensure(app).await;
    if let Some(entries) = catalog::cached_for_casting(&app.state::<EngineState>()) {
        return Ok(entries);
    }
    routing_models(app).await
}

pub(crate) async fn routing_models(
    app: &tauri::AppHandle,
) -> Result<std::sync::Arc<[ModelEntry]>, EngineCommandError> {
    super::acceleration::ensure(app).await;
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<EngineState>();
        tauri::async_runtime::block_on(catalog::routing_models(&state))
    })
    .await
    .map_err(|_| EngineCommandError::Internal)?
    .map_err(EngineCommandError::from)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn get_engine_settings(
    engine: State<'_, super::resources::EngineThread>,
) -> Result<EngineSettingsView, EngineCommandError> {
    engine
        .get_settings()
        .await
        .map_err(|_| EngineCommandError::Internal)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn update_engine_settings(
    engine: State<'_, super::resources::EngineThread>,
    settings: EngineSettingsChange,
    operation_id: String,
) -> Result<EngineSettingsView, EngineCommandError> {
    engine
        .update_settings(settings, operation_id)
        .await
        .map_err(|error| {
            if error == "settings_conflict" {
                EngineCommandError::Conflict
            } else {
                EngineCommandError::Invalid(error)
            }
        })
}

/// 清理当前生效的校准、过期试听和反馈图片缓存。
#[tauri::command]
#[specta::specta]
pub(crate) async fn clear_application_cache(
    engine: State<'_, super::resources::EngineThread>,
) -> Result<u32, EngineCommandError> {
    engine
        .clear_application_cache()
        .await
        .map_err(EngineCommandError::Invalid)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn model_preparation_plan(
    engine: State<'_, super::resources::EngineThread>,
    backend: String,
    model: Option<String>,
) -> Result<super::preparation::ModelPreparationPlan, EngineCommandError> {
    engine
        .plan(backend, model)
        .await
        .map_err(|_| EngineCommandError::Internal)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn prepare_model(
    gate: State<'_, crate::desktop_updates::InstallGate>,
    engine: State<'_, super::resources::EngineThread>,
    backend: String,
    model: Option<String>,
    fingerprint: String,
) -> Result<PrepareOutcome, EngineCommandError> {
    let _admission = crate::desktop_updates::admit(gate.inner())
        .map_err(|()| EngineCommandError::Invalid("update_in_progress".into()))?;
    let backend = backend.trim().to_owned();
    if backend.is_empty() {
        return Err(EngineCommandError::Invalid("backend 不能为空".into()));
    }
    engine
        .prepare(backend, model, fingerprint)
        .await
        .map_err(EngineCommandError::Invalid)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn pause_prepare(
    engine: State<'_, super::resources::EngineThread>,
    backend: String,
    model: String,
) -> Result<bool, EngineCommandError> {
    engine
        .pause(backend, model)
        .await
        .map_err(EngineCommandError::Invalid)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn cancel_prepare(
    engine: State<'_, super::resources::EngineThread>,
    backend: String,
    model: String,
) -> Result<bool, EngineCommandError> {
    engine
        .cancel(backend, model)
        .await
        .map_err(EngineCommandError::Invalid)
}

/// 存储概览：生效缓存目录与其所在卷可用空间（供下载前确认对话展示）。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub(crate) struct StorageStatus {
    /// 生效的模型缓存目录（绝对路径）。
    pub cache_dir: String,
    /// 所在卷可用空间（字节）；查询失败为 None。
    pub available_bytes: Option<f64>,
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn get_storage_status(
    app: tauri::AppHandle,
) -> Result<StorageStatus, EngineCommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<EngineState>();
        let config = state.download_config()?;
        Ok(StorageStatus {
            cache_dir: config.cache_dir.display().to_string(),
            available_bytes: inventory::available_for(&config.cache_dir).ok(),
        })
    })
    .await
    .map_err(|_| EngineCommandError::Internal)?
}

/// 冒烟验证：通过专用引擎线程加载，成功即释放。
#[tauri::command]
#[specta::specta]
pub(crate) async fn verify_model(
    engine: State<'_, super::resources::EngineThread>,
    backend: String,
    model: Option<String>,
) -> Result<(), EngineCommandError> {
    engine
        .verify(backend, model)
        .await
        .map_err(EngineCommandError::Invalid)
}

/// 先取得盘点，再在同一流锁内叠加竞态期间的更新、发送快照并登记订阅。
#[tauri::command]
#[specta::specta]
pub(crate) async fn subscribe_model_resources(
    window: tauri::WebviewWindow,
    on_event: tauri::ipc::Channel<super::events::ModelResourceMessage>,
) -> Result<u32, EngineCommandError> {
    let app = window.app_handle().clone();
    super::acceleration::ensure(&app).await;
    let owner = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<EngineState>();
        let since = state.model_stream.sequence().map_err(anyhow::Error::msg)?;
        let entries =
            tauri::async_runtime::block_on(catalog::resource_entries(&state, |checked, total| {
                let (Ok(checked), Ok(total)) = (u32::try_from(checked), u32::try_from(total))
                else {
                    return;
                };
                let _ = on_event
                    .send(super::events::ModelResourceMessage::Inventory { checked, total });
            }))?;
        let entries = preview_devices(entries, |e| super::acceleration::devices(&app, e));
        state
            .model_stream
            .subscribe(owner, on_event, entries, since)
            .map_err(anyhow::Error::msg)
    })
    .await
    .map_err(|_| EngineCommandError::Internal)?
    .map_err(EngineCommandError::from)
}
#[tauri::command]
#[specta::specta]
pub(crate) fn unsubscribe_model_resources(window: tauri::WebviewWindow, subscription: u32) {
    window
        .state::<EngineState>()
        .model_stream
        .unsubscribe(window.label(), subscription);
}
/// 路径只取宿主当前生效的配置，不接受前端任意路径。
#[tauri::command]
#[specta::specta]
pub(crate) async fn open_model_cache(app: tauri::AppHandle) -> Result<(), EngineCommandError> {
    use tauri_plugin_opener::OpenerExt;
    tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<()> {
        let path = app.state::<EngineState>().ensure_model_cache()?;
        app.opener()
            .open_path(path.to_string_lossy(), None::<&str>)?;
        Ok(())
    })
    .await
    .map_err(|_| EngineCommandError::Internal)?
    .map_err(EngineCommandError::from)
}

// Keep isolated devices out of the local design and verification catalogs.
fn preview_devices(
    mut entries: Vec<ModelEntry>,
    devices: impl Fn(&ModelEntry) -> Vec<super::InferenceDevice>,
) -> Vec<ModelEntry> {
    use super::ModelPurpose;
    for entry in entries
        .iter_mut()
        .filter(|entry| entry.purpose == ModelPurpose::Speech)
    {
        entry.available_devices = devices(entry);
        for d in &entry.available_devices {
            if !entry.compiled_devices.contains(d) {
                entry.compiled_devices.push(*d)
            }
        }
        if !entry.available_devices.is_empty() {
            entry.unavailable_reason = None
        }
    }
    entries
}

#[cfg(test)]
mod preview_tests {
    use super::*;
    use crate::engine::{InferenceDevice::*, ModelPurpose, ResourceState};
    #[test]
    fn verified_worker_enables_only_speech_and_preserves_manual_cpu() {
        let mut voice = ModelEntry::cpu_analysis(
            ModelPurpose::Speech,
            "omnivoice",
            "0.6b",
            "OmniVoice",
            None,
            ResourceState::Ready,
        );
        let mut design = voice.clone();
        design.purpose = ModelPurpose::Design;
        let local = preview_devices(vec![voice.clone()], |_| vec![Cpu]);
        assert_eq!(local[0].available_devices, [Cpu]);
        voice.unavailable_reason = Some(crate::engine::ModelUnavailableReason::NoAvailableDevice);
        let mixed = preview_devices(vec![voice.clone(), design.clone()], |_| {
            vec![Cuda, Rocm, Cpu]
        });
        assert_eq!(mixed[0].available_devices, [Cuda, Rocm, Cpu]);
        assert_eq!(mixed[1].available_devices, [Cpu]);
        let entries = preview_devices(vec![voice, design], |_| vec![Cuda, Cpu]);
        assert_eq!(entries[0].available_devices, [Cuda, Cpu]);
        assert_eq!(entries[0].compiled_devices, [Cpu, Cuda]);
        assert!(entries[0].unavailable_reason.is_none());
        assert_eq!(entries[1].available_devices, [Cpu]);
    }
}
