//! 目录组装：引擎 catalog × 离线盘点 → 应用层 `ModelEntry`。
use talechime::Capabilities;

use super::{EngineState, ModelCapabilities, ModelEntry, inventory};
use std::{
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};

/// Shared identity for the model resources and their text processing rules.
pub(crate) fn text_revision(
    registry: &talechime::Registry,
    backend: &str,
    model: &str,
) -> Option<String> {
    let resolved = registry.resolve(backend, Some(model)).ok()?;
    Some(format!(
        "backend-owned-text-v2:{}:{}",
        resolved.revision(),
        resolved.text_semantics_revision()
    ))
}

const SNAPSHOT_TTL: Duration = Duration::from_millis(400);
pub(super) type Memo<T> = tokio::sync::Mutex<Option<CatalogMemo<T>>>;
pub(super) struct CatalogMemo<T> {
    completed: Instant,
    sequence: u32,
    cache_dir: PathBuf,
    entries: T,
}

/// 模型中心快照：真实构建支持 + 盘点状态 + 进行中任务叠加。
pub(crate) async fn list_models(state: &EngineState) -> anyhow::Result<Vec<ModelEntry>> {
    Ok(catalog_snapshot(state, SNAPSHOT_TTL).await?.to_vec())
}

/// Only the shared resource stream includes text analysis. Voice routing,
/// diagnostics and casting keep their existing speech-only catalog.
pub(super) async fn resource_entries(state: &EngineState) -> anyhow::Result<Vec<ModelEntry>> {
    let analysis = memoized(
        state,
        &state.analysis_memo,
        SNAPSHOT_TTL,
        super::emotion::entry(state),
    );
    let (mut entries, mut entry) = tokio::try_join!(list_models(state), analysis)?;
    overlay_task(state, &mut entry);
    entries.push(entry);
    Ok(entries)
}

/// Recommendation reuses a recently verified full catalog. Synthesis
/// admission and resource preparation still validate their actual inputs.
pub(crate) async fn routing_models(state: &EngineState) -> anyhow::Result<Arc<[ModelEntry]>> {
    catalog_snapshot(state, Duration::from_secs(60)).await
}

async fn catalog_snapshot(
    state: &EngineState,
    max_age: Duration,
) -> anyhow::Result<Arc<[ModelEntry]>> {
    memoized(state, &state.catalog_memo, max_age, async {
        Ok(list_matching_models(state, |_, _| true).await?.into())
    })
    .await
}

// Concurrent subscribers share one integrity scan, including when the scan
// itself lasts longer than the TTL. Confirmation and loading always recheck.
async fn memoized<T: Clone>(
    state: &EngineState,
    slot: &Memo<T>,
    max_age: Duration,
    scan: impl Future<Output = anyhow::Result<T>>,
) -> anyhow::Result<T> {
    let requested = Instant::now();
    let mut memo = slot.lock().await;
    let sequence = state.model_stream.sequence().map_err(anyhow::Error::msg)?;
    let cache_dir = state.download_config()?.cache_dir;
    if let Some(memo) = memo.as_ref()
        && memo.completed >= requested.checked_sub(max_age).unwrap_or(requested)
        && memo.cache_dir == cache_dir
        && memo.sequence == sequence
    {
        return Ok(memo.entries.clone());
    }
    let entries = scan.await?;
    if state.model_stream.sequence().ok() == Some(sequence)
        && state.download_config()?.cache_dir == cache_dir
    {
        *memo = Some(CatalogMemo {
            completed: Instant::now(),
            sequence,
            cache_dir,
            entries: entries.clone(),
        });
    }
    Ok(entries)
}

pub(crate) async fn list_matching_models(
    state: &EngineState,
    includes: impl Fn(&str, &str) -> bool,
) -> anyhow::Result<Vec<ModelEntry>> {
    scan_matching_models(state, &state.registry()?, includes).await
}

/// Use one registry snapshot for availability, model revisions and the Hub location.
pub(crate) async fn scan_matching_models(
    state: &EngineState,
    registry: &talechime::Registry,
    includes: impl Fn(&str, &str) -> bool,
) -> anyhow::Result<Vec<ModelEntry>> {
    let started = std::time::Instant::now();
    let mut entries = Vec::new();
    for capabilities in registry.catalog()? {
        if !includes(
            &capabilities.backend,
            capabilities.model.as_deref().unwrap_or_default(),
        ) {
            continue;
        }
        let resource = inventory::from_scan(
            registry
                .resource_status(&capabilities.backend, capabilities.model.as_deref())
                .await,
        );
        let available =
            registry.available_devices_for(&capabilities.backend, capabilities.model.as_deref());
        let mut entry = to_entry(capabilities, resource);
        entry.available_devices = super::InferenceDevice::preferred_order(available);
        entry.unavailable_reason = if entry.compiled_devices.is_empty() {
            Some(super::ModelUnavailableReason::NoCompiledDevice)
        } else if entry.available_devices.is_empty() {
            Some(super::ModelUnavailableReason::NoAvailableDevice)
        } else {
            None
        };
        overlay_task(state, &mut entry);
        entries.push(entry);
    }
    tracing::info!(
        event = "model_inventory_complete",
        models = entries.len(),
        ready = entries
            .iter()
            .filter(|entry| matches!(entry.resource, super::ResourceState::Ready))
            .count(),
        duration_ms = started.elapsed().as_millis() as u64,
    );
    Ok(entries)
}

fn overlay_task(state: &EngineState, entry: &mut ModelEntry) {
    if let Some(task) = state.task_state(&entry.backend, &entry.model)
        && (task.active()
            || matches!(
                entry.resource,
                super::ResourceState::Missing { .. } | super::ResourceState::Partial { .. }
            ))
    {
        entry.resource = task;
    }
}

/// Some SDKs only accept style prompts for voice design, not for narration.
pub(crate) fn accepts_narration_style(backend: &str, model: &str) -> bool {
    matches!(
        (backend, model),
        ("qwen", "1.7b-customvoice") | ("voxcpm", "2b-q8_0" | "2b-bf16")
    )
}

fn to_entry(capabilities: Capabilities, resource: super::ResourceState) -> ModelEntry {
    let voice_count = capabilities.voices.len();
    let model = capabilities.model.unwrap_or_default();
    let narration_style = voice_count != 0
        && capabilities.style
        && accepts_narration_style(&capabilities.backend, &model);
    ModelEntry {
        backend: capabilities.backend,
        model,
        name: capabilities.model_name,
        compiled_devices: capabilities
            .compiled_devices
            .into_iter()
            .filter_map(super::InferenceDevice::from_engine)
            .collect(),
        available_devices: vec![],
        default_voice: capabilities.default_voice,
        voice_catalog: capabilities
            .voices
            .into_iter()
            .filter(|id| !id.starts_with("custom:"))
            .map(|id| super::PresetVoice {
                name: capabilities.voice_names.get(&id).unwrap_or(&id).clone(),
                id,
            })
            .collect(),
        capabilities: ModelCapabilities {
            preset: voice_count != 0,
            reference_cloning: capabilities.cloning,
            style: capabilities.style,
            narration_style,
        },
        voices: u32::try_from(voice_count).unwrap_or(u32::MAX),
        resource,
        unavailable_reason: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn to_entry_maps_capabilities_honestly() {
        let capabilities = Capabilities {
            backend: "moss".into(),
            model: Some("nano-candle".into()),
            model_name: "MOSS Nano Candle".into(),
            voices: vec!["Weiguo".into()],
            default_voice: "Weiguo".into(),
            voice_names: Default::default(),
            native_streaming: true,
            cloning: true,
            style: false,
            compiled_devices: vec![],
            pronunciation: false,
            parameters: vec![],
        };
        let mut capabilities = capabilities;
        let entry = to_entry(capabilities.clone(), super::super::ResourceState::Ready);
        assert!(entry.capabilities.preset);
        assert!(entry.capabilities.reference_cloning);
        assert!(entry.available_devices.is_empty());
        assert_eq!(entry.voice_catalog[0].id, "Weiguo");
        assert_eq!(entry.voices, 1);
        assert_eq!(entry.resource, super::super::ResourceState::Ready);
        assert!(!entry.capabilities.narration_style);

        capabilities.backend = "qwen".into();
        capabilities.model = Some("1.7b-customvoice".into());
        let can_direct = |c| {
            to_entry(c, super::super::ResourceState::Ready)
                .capabilities
                .narration_style
        };
        assert!(!can_direct(capabilities.clone()));
        capabilities.style = true;
        assert!(can_direct(capabilities.clone()));
        capabilities.voices.clear();
        assert!(!can_direct(capabilities));
    }

    #[tokio::test]
    async fn invalid_cache_path_fails_catalog_then_valid_path_recovers() {
        let root = tempfile::tempdir().unwrap();
        let state = EngineState::new(
            root.path().join("settings.json"),
            "relative-cache".into(),
            root.path().join("data"),
            root.path().join("app-cache"),
        );
        let error = list_models(&state).await.unwrap_err();
        assert!(error.to_string().contains("下载缓存目录必须是绝对路径"));

        state.settings.lock().unwrap().cache_dir = Some(root.path().join("hub"));
        let entries = list_models(&state).await.unwrap();
        assert!(
            !entries.is_empty(),
            "compiled catalog must be returned after recovery"
        );
        let first = routing_models(&state).await.unwrap();
        let second = routing_models(&state).await.unwrap();
        assert!(Arc::ptr_eq(&first, &second));
        state.settings.lock().unwrap().cache_dir = Some(root.path().join("different-hub"));
        assert!(!Arc::ptr_eq(&first, &routing_models(&state).await.unwrap()));
        assert!(entries.iter().all(|entry| !entry.backend.is_empty()));
        assert!(
            entries
                .iter()
                .flat_map(|entry| &entry.voice_catalog)
                .all(|voice| !voice.id.is_empty())
        );
    }
}
