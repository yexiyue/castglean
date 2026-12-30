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
    Ok(catalog_snapshot(state, SNAPSHOT_TTL, |_, _| {})
        .await?
        .to_vec())
}

impl ModelEntry {
    pub(super) fn cpu_analysis(
        purpose: super::ModelPurpose,
        backend: &str,
        model: &str,
        name: &str,
        technical_spec: Option<String>,
        resource: super::ResourceState,
    ) -> Self {
        Self {
            purpose,
            technical_spec,
            design: None,
            backend: backend.into(),
            model: model.into(),
            name: name.into(),
            compiled_devices: vec![super::InferenceDevice::Cpu],
            available_devices: vec![super::InferenceDevice::Cpu],
            voice_catalog: vec![],
            default_voice: String::new(),
            capabilities: ModelCapabilities {
                preset: false,
                reference_cloning: false,
                narration_style: false,
                style: false,
            },
            style_spec: None,
            voices: 0,
            resource,
            unavailable_reason: None,
        }
    }
}

async fn prosody_entry(state: &EngineState) -> anyhow::Result<ModelEntry> {
    use crate::prosody;
    let cache = state.download_config()?.cache_dir;
    let scan = prosody::MANIFEST.inspect(&cache).await;
    Ok(ModelEntry::cpu_analysis(
        super::ModelPurpose::Prosody,
        prosody::BACKEND,
        prosody::MODEL,
        "WeTTS Baker",
        None,
        inventory::from_scan(scan.map(|s| s.status)),
    ))
}

/// Join non-narration capabilities for the resource stream only.
async fn auxiliary_entries(state: &EngineState) -> anyhow::Result<Vec<ModelEntry>> {
    let (emotion, qwen, sense_voice, prosody, dialogue, voice, designers) = tokio::try_join!(
        super::emotion::entry(state),
        super::asr::Model::Qwen.entry(state),
        super::asr::Model::SenseVoice.entry(state),
        prosody_entry(state),
        super::dialogue::entry(state),
        super::voice_models::entries(state),
        super::designs::list(state),
    )?;
    let mut entries = Vec::with_capacity(
        super::preparation::Analysis::FIXED.len() + voice.len() + designers.len(),
    );
    entries.push(emotion);
    entries.push(qwen);
    entries.push(sense_voice);
    entries.push(prosody);
    entries.push(dialogue);
    entries.extend(voice);
    entries.extend(designers.into_iter().map(ModelEntry::from));
    Ok(entries)
}

/// Only the shared resource stream includes analysis and design models. Voice routing,
/// diagnostics and casting keep their existing speech-only catalog.
pub(super) async fn resource_entries(
    state: &EngineState,
    report: impl FnMut(usize, usize),
) -> anyhow::Result<Vec<ModelEntry>> {
    let auxiliary = memoized(
        state,
        &state.auxiliary_memo,
        SNAPSHOT_TTL,
        auxiliary_entries(state),
    );
    let speech = catalog_snapshot(state, SNAPSHOT_TTL, report);
    let (entries, mut auxiliary) = tokio::try_join!(speech, auxiliary)?;
    let mut entries = entries.to_vec();
    for entry in &mut auxiliary {
        overlay_task(state, entry);
    }
    entries.extend(auxiliary);
    Ok(entries)
}

/// Recommendation reuses a recently verified full catalog. Synthesis
/// admission and resource preparation still validate their actual inputs.
pub(crate) async fn routing_models(state: &EngineState) -> anyhow::Result<Arc<[ModelEntry]>> {
    catalog_snapshot(state, Duration::from_secs(60), |_, _| {}).await
}

/// Suggestions need the last complete inventory, not a new integrity scan.
/// Starting a preview or production still uses the regular admission checks.
pub(crate) fn cached_for_casting(state: &EngineState) -> Option<Arc<[ModelEntry]>> {
    let memo = state.catalog_memo.try_lock().ok()?;
    let memo = memo.as_ref()?;
    (memo.sequence == state.model_stream.sequence().ok()?
        && memo.cache_dir == state.download_config().ok()?.cache_dir)
        .then(|| memo.entries.clone())
}

async fn catalog_snapshot(
    state: &EngineState,
    max_age: Duration,
    report: impl FnMut(usize, usize),
) -> anyhow::Result<Arc<[ModelEntry]>> {
    memoized(state, &state.catalog_memo, max_age, async {
        let registry = state.registry()?;
        Ok(scan_models(state, &registry, registry.catalog()?, report)
            .await?
            .into())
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
    includes: impl Fn(&str, &str, bool) -> bool,
) -> anyhow::Result<Vec<ModelEntry>> {
    scan_matching_models(state, &state.registry()?, includes).await
}

/// Filter by backend, model and reference cloning support before checking weights.
/// Use one registry snapshot for availability, model revisions and the Hub location.
pub(crate) async fn scan_matching_models(
    state: &EngineState,
    registry: &talechime::Registry,
    includes: impl Fn(&str, &str, bool) -> bool,
) -> anyhow::Result<Vec<ModelEntry>> {
    let mut models = registry.catalog()?;
    models.retain(|capabilities| {
        includes(
            &capabilities.backend,
            capabilities.model.as_deref().unwrap_or_default(),
            capabilities.cloning,
        )
    });
    scan_models(state, registry, models, |_, _| {}).await
}

async fn scan_models(
    state: &EngineState,
    registry: &talechime::Registry,
    models: Vec<Capabilities>,
    mut report: impl FnMut(usize, usize),
) -> anyhow::Result<Vec<ModelEntry>> {
    let started = std::time::Instant::now();
    let total = models.len();
    let mut entries = Vec::with_capacity(total);
    if total > 0 {
        report(0, total);
    }
    for capabilities in models {
        let resource = inventory::from_scan(
            registry
                .resource_status(&capabilities.backend, capabilities.model.as_deref())
                .await,
        );
        let available =
            registry.available_devices_for(&capabilities.backend, capabilities.model.as_deref());
        let mut entry = to_entry(capabilities, resource, Some(registry));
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
        report(entries.len(), total);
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

pub(super) fn overlay_task(state: &EngineState, entry: &mut ModelEntry) {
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

/// The only public preset inventory. An installed reference is an internal
/// implementation detail, including after a role's first audition.
pub(crate) fn preset_catalog(
    caps: &Capabilities,
    registry: Option<&talechime::Registry>,
) -> Vec<super::PresetVoice> {
    let model = caps.model.as_deref().unwrap_or_default();
    let revision = registry
        .filter(|_| !caps.voices.is_empty())
        .and_then(|r| text_revision(r, &caps.backend, model));
    caps.voices
        .iter()
        .filter(|id| !id.starts_with("custom:"))
        .map(|id| (id.as_str(), caps.voice_names.get(id).unwrap_or(id).as_str()))
        .chain(super::role_voice::presets(caps))
        .map(|(id, name)| super::PresetVoice {
            id: id.into(),
            name: name.into(),
            description: revision
                .as_deref()
                .and_then(|rev| {
                    crate::voice_binding::preset_description(&caps.backend, model, rev, id)
                })
                .map(str::to_owned),
        })
        .collect()
}

fn to_entry(
    capabilities: Capabilities,
    resource: super::ResourceState,
    registry: Option<&talechime::Registry>,
) -> ModelEntry {
    let voice_catalog = preset_catalog(&capabilities, registry);
    let voice_count = voice_catalog.len();
    let model = capabilities.model.unwrap_or_default();
    let narration_style = voice_count != 0
        && capabilities.style
        && accepts_narration_style(&capabilities.backend, &model);
    let (name, technical_spec) =
        super::names::labels(&capabilities.backend, &model, capabilities.model_name);
    ModelEntry {
        purpose: crate::engine::ModelPurpose::Speech,
        technical_spec,
        design: None,
        backend: capabilities.backend,
        model,
        name,
        compiled_devices: capabilities
            .compiled_devices
            .into_iter()
            .filter_map(super::InferenceDevice::from_engine)
            .collect(),
        available_devices: vec![],
        default_voice: capabilities.default_voice,
        voice_catalog,
        capabilities: ModelCapabilities {
            preset: voice_count != 0,
            reference_cloning: capabilities.cloning,
            style: capabilities.style,
            narration_style,
        },
        style_spec: capabilities.style_spec.map(Into::into),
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
            style_spec: None,
            compiled_devices: vec![],
            pronunciation: false,
            parameters: vec![],
        };
        let mut capabilities = capabilities;
        let entry = to_entry(
            capabilities.clone(),
            super::super::ResourceState::Ready,
            None,
        );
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
            to_entry(c, super::super::ResourceState::Ready, None)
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
    async fn subscription_counts_speech_checks_once_without_counting_analysis_or_cache_hits() {
        let root = tempfile::tempdir().unwrap();
        let state = EngineState::new(
            root.path().join("settings.json"),
            root.path().join("hub"),
            root.path().join("data"),
            root.path().join("app-cache"),
        );
        let mut progress = Vec::new();
        let entries = resource_entries(&state, |checked, total| progress.push((checked, total)))
            .await
            .unwrap();
        let speech = catalog_snapshot(&state, Duration::from_secs(60), |_, _| {
            panic!("a cache hit must not produce another inventory")
        })
        .await
        .unwrap();
        let total = speech.len();
        assert!(total > 0);
        assert_eq!(
            entries.len(),
            total
                + super::super::preparation::Analysis::FIXED.len()
                + crate::engine::voice_models::all().count()
                + super::super::designs::list(&state).await.unwrap().len()
        );
        assert_eq!(
            progress,
            (0..=total).map(|n| (n, total)).collect::<Vec<_>>()
        );
        assert_eq!(state.active_preparations(), Ok(0));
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
        {
            let mut guard = state.catalog_memo.lock().await;
            let memo = guard.as_mut().unwrap();
            memo.completed -= Duration::from_secs(120);
        }
        assert!(Arc::ptr_eq(&first, &cached_for_casting(&state).unwrap()));
        state.catalog_memo.lock().await.as_mut().unwrap().sequence += 1;
        assert!(cached_for_casting(&state).is_none());
        let refreshed = routing_models(&state).await.unwrap();
        assert!(Arc::ptr_eq(
            &refreshed,
            &cached_for_casting(&state).unwrap()
        ));
        state.settings.lock().unwrap().cache_dir = Some(root.path().join("different-hub"));
        assert!(cached_for_casting(&state).is_none());
        assert!(!Arc::ptr_eq(
            &refreshed,
            &routing_models(&state).await.unwrap()
        ));
        assert!(entries.iter().all(|entry| !entry.backend.is_empty()));
        assert!(
            entries
                .iter()
                .flat_map(|entry| &entry.voice_catalog)
                .all(|voice| !voice.id.is_empty())
        );
    }
    #[test]
    fn local_roles_are_visible_before_inference_and_never_leak_cached_references() {
        let mut caps = Capabilities {
            backend: "voxcpm".into(),
            model: Some("2b-q8_0".into()),
            model_name: "VoxCPM".into(),
            voices: vec!["narrator".into(), "custom:private".into()],
            default_voice: "narrator".into(),
            voice_names: Default::default(),
            native_streaming: true,
            cloning: true,
            style: true,
            style_spec: None,
            compiled_devices: vec![],
            pronunciation: false,
            parameters: vec![],
        };
        let entry = to_entry(caps.clone(), super::super::ResourceState::Ready, None);
        assert_eq!(entry.default_voice, "narrator");
        assert_eq!(entry.voices, 9);
        let ids: std::collections::HashSet<_> =
            entry.voice_catalog.iter().map(|v| v.id.as_str()).collect();
        assert_eq!(ids.len(), 9);
        assert!(!ids.contains("custom:private"));
        caps.voices.push("custom:materialized".into());
        assert_eq!(preset_catalog(&caps, None).len(), 9);
        caps.style = false;
        assert_eq!(preset_catalog(&caps, None).len(), 1);
        caps.style = true;
        caps.cloning = false;
        assert_eq!(preset_catalog(&caps, None).len(), 1);
        caps.cloning = true;
        caps.voices.remove(0);
        let entry = to_entry(caps, super::super::ResourceState::Ready, None);
        assert!(entry.voice_catalog.is_empty());
        assert!(!entry.capabilities.preset);
        assert_eq!(entry.voices, 0);
    }
}
