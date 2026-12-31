//! 资源准备任务：引擎线程上的状态机、磁盘预检、取消与事件。
//!
//! 引擎对象（`Rc`）全部生活在专用线程的 LocalSet 上，复用 Tauri
//! 运行时，符合 talechime「对象留在其 owner 线程」的约定。IPC 命令
//! 经 channel 与引擎线程通信；准备任务用 `spawn_local` 驱动，其
//! 下载使用 drop-future 取消，并等待任务退出。
//! 权威状态仍是离线盘点，任务阶段与失败是叠加视图；前端通过有序 Channel
//! 和重连快照消费，不拥有任务生命周期。
use std::{cell::RefCell, collections::HashMap, rc::Rc};

use tauri::Manager;
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use super::{
    EngineState, PrepareOutcome, ResourceState,
    config::{EngineSettingsView, SettingsRevision},
    events::ModelResourceUpdate,
    inventory,
    preparation::{Target, peak_additional_bytes, status},
};

mod channel;
mod gate;
pub(crate) use channel::EngineThread;
use channel::Message;
use channel::{EngineRequest, StopAction, respond};
pub(crate) use gate::{ModelGate, ModelUse};

/// Keep the effective source with the client, including when cancellation
/// bypasses the normal transfer result and saving the checkpoint fails.
#[derive(Clone)]
struct TransferSource {
    progress: Rc<RefCell<Option<TransferReader>>>,
    endpoint: Option<String>,
    fallback_from: Option<&'static str>,
}

struct TransferReader {
    ready: u64,
    rx: tokio::sync::watch::Receiver<talechime::TransferSnapshot>,
}

#[derive(Debug, thiserror::Error)]
#[error("download plan changed")]
pub(super) struct PlanChanged;

impl TransferSource {
    fn configured(endpoint: Option<String>) -> Self {
        Self {
            endpoint,
            fallback_from: None,
            progress: Default::default(),
        }
    }

    // Source changes share the same reader slot for the lifetime of one task.
    fn owns(&self, task: &LocalTask) -> bool {
        matches!(&task.kind,TaskKind::Download(_,current) if Rc::ptr_eq(&current.progress,&self.progress))
    }

    fn failure<'a>(
        &'a self,
        backend: &'a str,
        error: super::PrepareFailure,
    ) -> crate::telemetry::Failure<'a> {
        crate::telemetry::Failure::Model {
            backend,
            endpoint: self.endpoint.as_deref(),
            error,
            fallback_from: self.fallback_from,
        }
    }

    fn completed(&self, backend: &str, model: &str, duration_ms: u64) -> serde_json::Value {
        let mut fields = serde_json::json!({
            "backend": backend,
            "model": model,
            "endpoint_type": crate::telemetry::endpoint_type(self.endpoint.as_deref()),
            "duration_ms": duration_ms,
        });
        if let Some(from) = self.fallback_from {
            fields["fallback_from"] = serde_json::json!(from);
        }
        fields
    }
}

/// 引擎线程内进行中任务的登记表。
enum TaskKind {
    Request(CancellationToken),
    Finishing,
    Download(talechime::Downloads, TransferSource),
}
struct LocalTask {
    handle: tokio::task::JoinHandle<()>,
    kind: TaskKind,
}
impl LocalTask {
    // A cancelled request must still resolve its reply. Dropping the sender
    // is reserved for an unexpected loss of the engine task.
    fn request<T: 'static>(
        reply: oneshot::Sender<Result<T, String>>,
        work: impl Future<Output = Result<T, String>> + 'static,
    ) -> Self {
        let cancel = CancellationToken::new();
        let stopped = cancel.clone();
        let handle = tokio::task::spawn_local(async move {
            let result = tokio::select! {
                biased;
                () = stopped.cancelled() => Err("cancelled".into()),
                result = work => result,
            };
            respond(reply, result);
        });
        Self {
            handle,
            kind: TaskKind::Request(cancel),
        }
    }

    fn is_verifying(&self) -> bool {
        // Planning requests live in the separate pending map.
        matches!(self.kind, TaskKind::Request(_))
    }
    async fn stop(self) -> bool {
        match &self.kind {
            TaskKind::Request(cancel) => cancel.cancel(),
            _ => self.handle.abort(),
        }
        let _ = self.handle.await;
        matches!(self.kind, TaskKind::Download(client, _) if client.checkpoint_failed())
    }
}
type LocalTasks = Rc<RefCell<HashMap<(String, String), LocalTask>>>;
type PendingStarts = LocalTasks;

struct PendingStartGuard {
    pending: PendingStarts,
    key: (String, String),
}
impl Drop for PendingStartGuard {
    fn drop(&mut self) {
        self.pending.borrow_mut().remove(&self.key);
    }
}

async fn cancel_pending(pending: &PendingStarts, backend: &str, model: &str) -> bool {
    let task = pending
        .borrow_mut()
        .remove(&(backend.to_owned(), model.to_owned()));
    if let Some(task) = task {
        task.stop().await;
        true
    } else {
        false
    }
}

fn settings_view(
    state: &EngineState,
    revision: &SettingsRevision,
) -> Result<EngineSettingsView, String> {
    let settings = state.settings().map_err(|error| {
        tracing::error!(name: "host.engine_settings_read_failed", "engine settings unavailable");
        error.to_string()
    })?;
    Ok(EngineSettingsView::new(settings, revision.current()))
}

fn engine_loop(app: tauri::AppHandle, mut rx: mpsc::Receiver<Message>) {
    let local = tokio::task::LocalSet::new();
    tauri::async_runtime::block_on(local.run_until(async move {
        let tasks: LocalTasks = Rc::new(RefCell::new(HashMap::new()));
        let mut settings_receipts = super::config::SettingsReceipts::default();
        let mut settings_revision = SettingsRevision::default();
        let pending: PendingStarts = Default::default();
        // ASR is CPU-only and Send. Blocking inference never occupies the engine inbox.
        let mut transcriber =
            std::sync::Arc::new(std::sync::Mutex::new(super::asr::Session::default()));
        let studio_gate = Rc::new(tokio::sync::Semaphore::new(1));
        let mut dialogue = super::dialogue::Session::default();
        let mut pressure = tokio::time::interval(std::time::Duration::from_secs(5));
        pressure.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            let message = tokio::select! {
                message = rx.recv() => match message {
                    Some(message) => message,
                    None => break,
                },
                _ = pressure.tick(), if dialogue.needs_pressure_check() => {
                    dialogue.trim();
                    continue;
                }
            };
            let (usage, request) = match message {
                Message::Work(usage, request) => (usage, *request),
                Message::Remove(operation) => {
                    let busy = !tasks.borrow().is_empty()
                        || !pending.borrow().is_empty()
                        || studio_gate.available_permits() == 0
                        || app.state::<crate::voices::studio::StudioState>().active()
                        || app
                            .state::<crate::chapter_audio::ChapterAudioState>()
                            .active()
                        || crate::chapter_audio::batch::active(&app)
                        || app
                            .state::<EngineState>()
                            .task_states
                            .lock()
                            .map_or(true, |states| {
                                states.values().any(|state| {
                                    state.active() || matches!(state, ResourceState::Paused { .. })
                                })
                            });
                    let admission = if busy {
                        Err(gate::BUSY.to_owned())
                    } else {
                        transcriber = Default::default();
                        dialogue = Default::default();
                        Ok(app.clone())
                    };
                    // Keep a failed operation from taking down the engine inbox.
                    let _ = tokio::task::spawn_local(operation(admission)).await;
                    continue;
                }
            };
            // Evict idle ASR weights before loading other large models. An accepted
            // transcription owns its session until the blocking worker returns.
            if matches!(
                &request,
                EngineRequest::Studio(_)
                    | EngineRequest::ChapterAudio { .. }
                    | EngineRequest::Verify { .. }
                    | EngineRequest::UpdateSettings { .. }
            ) {
                transcriber = Default::default();
                // A queued worker keeps its old slot until completion. It can
                // never repopulate this generation after an eviction.
                dialogue = Default::default();
            }
            match request {
                EngineRequest::Plan {
                    backend,
                    model,
                    reply,
                } => {
                    let app = app.clone();
                    tokio::task::spawn_local(async move {
                        let _usage = usage;
                        let state = app.state::<EngineState>();
                        let result = super::preparation::plan(&state, &backend, model.as_deref())
                            .await
                            .map_err(|_| {
                                tracing::error!(name: "host.model_plan_failed", "model preparation planning failed");
                                "无法计算资源准备计划".to_string()
                            });
                        respond(reply, result);
                    });
                }
                EngineRequest::Studio(job) => {
                    let run = crate::voices::studio::execution::run(
                        app.clone(),
                        *job,
                        studio_gate.clone(),
                    );
                    tokio::task::spawn_local(async move {
                        let _usage = usage;
                        run.await;
                    });
                }
                EngineRequest::ChapterAudio { run_id } => {
                    let run = crate::chapter_audio::run(app.clone(), run_id, studio_gate.clone());
                    tokio::task::spawn_local(async move {
                        let _usage = usage;
                        run.await;
                    });
                }
                EngineRequest::Prepare {
                    backend,
                    model,
                    fingerprint,
                    reply,
                } => {
                    schedule_prepare(&app, &tasks, &pending, backend, model, fingerprint, reply);
                }
                EngineRequest::UpdateSettings {
                    settings,
                    operation_id,
                    reply,
                } => {
                    // 与任务启动同步串行处理，目录检查和任务登记之间不能切换配置。
                    let state = app.state::<EngineState>();
                    let result = settings_receipts
                        .execute(&operation_id, &settings, || {
                            if !settings_revision.matches(&settings.expected_revision) {
                                Err("settings_conflict".into())
                            } else if studio_gate.available_permits() == 0
                                || app.state::<crate::voices::studio::StudioState>().active()
                                || app
                                    .state::<crate::chapter_audio::ChapterAudioState>()
                                    .active()
                                || !tasks.borrow().is_empty()
                                || !pending.borrow().is_empty()
                            {
                                Err("音色任务正在运行，请稍后更改设置".into())
                            } else {
                                // An error can follow a disk commit. Invalidate older snapshots
                                // even when the write does not return success.
                                settings_revision.advance();
                                state.set_settings((&settings).into())
                                    .inspect_err(|_| {
                                        tracing::error!(name: "host.engine_settings_failed", "engine settings write failed");
                                    })
                                    .map_err(|error| error.to_string())
                            }
                        })
                        .and_then(|()| settings_view(&state, &settings_revision));
                    respond(reply, result);
                }
                EngineRequest::GetSettings { reply } => {
                    let state = app.state::<EngineState>();
                    respond(reply, settings_view(&state, &settings_revision));
                }
                EngineRequest::ClearApplicationCache { reply } => {
                    let state = app.state::<EngineState>();
                    let result =
                        if app.state::<crate::voices::studio::StudioState>().active()
                            || app
                                .state::<crate::chapter_audio::ChapterAudioState>()
                                .active()
                            || state.active_preparations().unwrap_or(1) > 0
                            || !tasks.borrow().is_empty()
                            || !pending.borrow().is_empty()
                        {
                            Err("模型任务正在运行，请稍后清理".to_string())
                        } else {
                            (|| -> anyhow::Result<u32> {
                                let data = crate::storage::data(&app);
                                let cache = crate::storage::cache(&app);
                                talechime::Registry::with_storage_paths(
                                    data,
                                    cache.clone(),
                                    &state.download_config()?,
                                    Default::default(),
                                )?;
                                let stale = crate::voices::studio::clear_stale_cache(&cache)?;
                                let calibration = state.registry()?.clear_calibration_cache()?;
                                Ok(u32::try_from(stale.saturating_add(calibration))
                                    .unwrap_or(u32::MAX))
                            })()
                            .inspect_err(|_| {
                                tracing::error!(name: "host.cache_cleanup_failed", "cache cleanup failed");
                            })
                            .map_err(|_| "无法清理应用缓存".to_string())
                        };
                    respond(reply, result);
                }
                EngineRequest::Verify {
                    backend,
                    model,
                    reply,
                } => {
                    schedule_verification(
                        &app,
                        &tasks,
                        &pending,
                        &studio_gate,
                        backend,
                        model,
                        reply,
                    );
                }
                EngineRequest::Dialogue { job, reply } => {
                    let app = app.clone();
                    let gate = studio_gate.clone();
                    let session = dialogue.clone();
                    tokio::task::spawn_local(async move {
                        let _usage = usage;
                        respond(reply, session.execute(&app, &gate, job).await);
                    });
                }
                EngineRequest::TranscribeAudio { model, wav, reply } => {
                    let app = app.clone();
                    let gate = studio_gate.clone();
                    let session = transcriber.clone();
                    tokio::task::spawn_local(async move {
                        let _usage = usage;
                        let Ok(_permit) = gate.acquire().await else {
                            respond(reply, Err("引擎线程已停止".into()));
                            return;
                        };
                        let cache = match app.state::<EngineState>().download_config() {
                            Ok(config) => config.cache_dir,
                            Err(error) => {
                                tracing::error!(name: "host.transcription_config_failed", "transcription configuration unavailable");
                                respond(reply, Err(error.to_string()));
                                return;
                            }
                        };
                        let result = tokio::task::spawn_blocking(move || {
                            session
                                .lock()
                                .map_err(|_| anyhow::anyhow!("transcription session unavailable"))?
                                .transcribe(model, &cache, &wav)
                        })
                        .await
                        .map_err(|error| error.to_string())
                        .and_then(|inner| inner.map_err(|error| error.to_string()));
                        if result.is_err() {
                            tracing::error!(name: "host.transcription_failed", "transcription failed");
                        }
                        respond(reply, result);
                    });
                }
                EngineRequest::Stop {
                    action,
                    backend,
                    model,
                    reply,
                } => {
                    let (owner, variant) = super::designs::resource_id(&backend, &model);
                    let (backend, model) = (owner.to_owned(), variant.to_owned());
                    if cancel_pending(&pending, &backend, &model).await {
                        respond(reply, Ok(true));
                        continue;
                    }
                    schedule_stop(&app, &tasks, (backend, model), action, reply).await;
                }
            }
        }
    }));
}

fn schedule_prepare(
    app: &tauri::AppHandle,
    tasks: &LocalTasks,
    pending: &PendingStarts,
    backend: String,
    model: Option<String>,
    fingerprint: String,
    reply: oneshot::Sender<Result<PrepareOutcome, String>>,
) {
    // reply 失败说明前端已离开；Started 的任务照常跑完并
    // 发送 Channel 更新（幂等，重进页面即见权威状态）。
    let selection = app
        .state::<EngineState>()
        .registry()
        .inspect_err(|error| {
            report_model_failure(app, &backend, inventory::classify_failure(error))
        })
        .and_then(|registry| {
            let resolved = Target::resolve(&registry, &backend, model.as_deref())?;
            Ok((registry, resolved))
        });
    let (registry, resolved) = match selection {
        Ok(selection) => selection,
        Err(error) => {
            respond(reply, Err(format!("unknown model: {error}")));
            return;
        }
    };
    let (owner, _) = super::designs::resource_id(&backend, model.as_deref().unwrap_or_default());
    let backend = owner.to_owned();
    let key = (backend.clone(), resolved.id().to_owned());
    if pending.borrow().contains_key(&key) {
        respond(reply, Ok(PrepareOutcome::AlreadyPreparing));
        return;
    }
    let app = app.clone();
    let tasks = tasks.clone();
    let pending_tasks = pending.clone();
    let pending_key = key.clone();
    let task = LocalTask::request(reply, async move {
        let _pending_guard = PendingStartGuard {
            pending: pending_tasks,
            key: pending_key,
        };
        begin_prepare(&app, &tasks, backend, registry, resolved, fingerprint).await
    });
    pending.borrow_mut().insert(key, task);
}

fn schedule_verification(
    app: &tauri::AppHandle,
    tasks: &LocalTasks,
    pending: &PendingStarts,
    studio_gate: &Rc<tokio::sync::Semaphore>,
    backend: String,
    model: Option<String>,
    reply: oneshot::Sender<Result<(), String>>,
) {
    if app.state::<crate::voices::studio::StudioState>().active() {
        respond(reply, Err("音色任务正在运行".into()));
        return;
    }
    if app
        .state::<crate::chapter_audio::ChapterAudioState>()
        .active()
    {
        respond(reply, Err("章节音频正在生成".into()));
        return;
    }
    let state = app.state::<EngineState>();
    if state.active_preparations().unwrap_or(1) > 0 || !pending.borrow().is_empty() {
        respond(reply, Err("请先完成或取消资源准备，再验证模型".into()));
        return;
    }
    let resolved = state
        .registry()
        .inspect_err(|error| {
            report_model_failure(app, &backend, inventory::classify_failure(error))
        })
        .and_then(|registry| Target::resolve(&registry, &backend, model.as_deref()));
    match resolved {
        Err(error) => {
            respond(reply, Err(error.to_string()));
        }
        Ok(resolved) => {
            let (owner, _) =
                super::designs::resource_id(&backend, model.as_deref().unwrap_or_default());
            let key = (owner.to_owned(), resolved.id().to_owned());
            if tasks.borrow().contains_key(&key) {
                respond(reply, Err("模型任务正在运行".into()));
                return;
            }
            let active_tasks = tasks.clone();
            let task_key = key.clone();
            let verify_gate = studio_gate.clone();
            let app = app.clone();
            let task = LocalTask::request(reply, async move {
                let Ok(_permit) = verify_gate.acquire().await else {
                    active_tasks.borrow_mut().remove(&task_key);
                    return Err("模型验证已停止".into());
                };
                let result = resolved.verify().await;
                if result.is_err() {
                    tracing::error!(name: "host.model_verify_failed", "model verification failed");
                    let state = app.state::<EngineState>();
                    if super::is_analysis_backend(&task_key.0)
                        || task_key.0 == super::designs::BACKEND
                    {
                        *state.auxiliary_memo.lock().await = None;
                    } else {
                        *state.catalog_memo.lock().await = None;
                    }
                }
                active_tasks.borrow_mut().remove(&task_key);
                result
            });
            tasks.borrow_mut().insert(key, task);
        }
    }
}

async fn begin_prepare(
    app: &tauri::AppHandle,
    tasks: &LocalTasks,
    backend: String,
    registry: talechime::Registry,
    resolved: Target,
    fingerprint: String,
) -> Result<PrepareOutcome, String> {
    if app.state::<crate::voices::studio::StudioState>().active() {
        return Err("音色任务正在使用模型资源，请稍后准备".into());
    }
    if app
        .state::<crate::chapter_audio::ChapterAudioState>()
        .active()
    {
        return Err("章节音频正在使用模型资源，请稍后准备".into());
    }
    if tasks.borrow().values().any(LocalTask::is_verifying) {
        return Err("模型正在加载验证，请稍后准备资源".into());
    }
    let state = app.state::<EngineState>();
    let analytics = crate::telemetry::analytics_epoch(app);
    let key = (backend, resolved.id().to_owned());
    if tasks.borrow().contains_key(&key) {
        return Ok(PrepareOutcome::AlreadyPreparing);
    }

    let (config, automatic) = state
        .settings()
        .and_then(|settings| {
            Ok((
                settings.download_config(&state.default_cache_dir)?,
                settings.use_weight_sources(),
            ))
        })
        .map_err(|error| {
            report_model_failure(app, &key.0, inventory::classify_failure(&error));
            "无法读取资源设置"
        })?;
    let (inventory, transfer) = resolved
        .plan_download(&registry, &config, automatic)
        .await
        .map_err(|error| {
            report_model_failure(app, &key.0, inventory::classify_failure(&error));
            "无法计算资源准备计划"
        })?;
    // Inventory yields while hashing; recheck all start guards before registration.
    if app.state::<crate::voices::studio::StudioState>().active()
        || app
            .state::<crate::chapter_audio::ChapterAudioState>()
            .active()
        || tasks.borrow().values().any(LocalTask::is_verifying)
    {
        return Err("模型资源正在使用，请稍后准备".into());
    }
    if tasks.borrow().contains_key(&key) {
        return Ok(PrepareOutcome::AlreadyPreparing);
    }
    if fingerprint != inventory.fingerprint {
        return Ok(PrepareOutcome::PlanChanged);
    }
    let (backend, model_id) = &key;
    // 总量基线：本次准备还需下载的字节（就绪文件对进度分子分母都不贡献）。
    let missing_total = inventory.missing_bytes;
    let saved_state = state.task_state(backend, model_id);
    let prior_total = match saved_state {
        Some(ResourceState::Paused { total_bytes, .. }) => total_bytes as u64,
        _ => missing_total,
    };
    let progress_total = prior_total.max(missing_total);
    let ready_before = progress_total.saturating_sub(missing_total);
    if missing_total == 0 {
        ModelResourceUpdate::state(backend, model_id, ResourceState::Ready).publish(app)?;
        return Ok(PrepareOutcome::AlreadyReady);
    }
    // Paused progress is historical, and its temporary files may have been
    // removed or invalidated. Only the current inventory is authoritative.
    if let Some(outcome) = space_check(&state, peak_additional_bytes(missing_total)) {
        return Ok(outcome);
    }

    let app = app.clone();
    let task_id =
        download_baseline(backend, model_id, ready_before, progress_total).publish(&app)?;
    if let Err(error) = state.persist_resource_tasks() {
        report_model_failure(&app, backend, super::PrepareFailure::Disk);
        let _ = ModelResourceUpdate::state(
            backend,
            model_id,
            ResourceState::Failed {
                error: super::PrepareFailure::Disk,
                missing_bytes: missing_total as f64,
            },
        )
        .publish(&app);
        return Err(format!("无法保存下载任务：{error}"));
    }
    let (task_backend, task_model) = key.clone();
    let active_tasks = tasks.clone();
    let downloads = registry.downloads().clone();
    let prepare_started = std::time::Instant::now();
    let configured = TransferSource::configured(config.endpoint);
    let mut source = configured.clone();
    let approved = transfer.missing_identities();
    let handle = tokio::task::spawn_local(async move {
        let key = (task_backend.clone(), task_model.clone());
        let mut registry = registry;
        let mut result = run_transfer(
            &app,
            task_id,
            &key,
            &registry,
            transfer,
            (ready_before, progress_total),
            &source,
        )
        .await;
        if let Err(error) = &result
            && let Some(from) = fallback_source(
                source.endpoint.as_deref(),
                error,
                registry.downloads().checkpoint_failed(),
            )
            && let Some(alternative) = crate::setup::fallback_endpoint(from).await
        {
            source = TransferSource {
                endpoint: Some(alternative.clone()),
                fallback_from: Some(from),
                progress: source.progress.clone(),
            };
            result = async {
                let (next_registry, next_transfer, missing) =
                    prepare_fallback(&app, &task_backend, &task_model, alternative).await?;
                // An external cache change must not silently expand the approved transfer.
                anyhow::ensure!(
                    missing <= missing_total
                        && next_transfer.missing_identities().is_subset(&approved)
                        && registry.root() == next_registry.root()
                        && registry.cache() == next_registry.cache()
                        && registry.downloads().cache_dir()
                            == next_registry.downloads().cache_dir(),
                    PlanChanged
                );
                registry = next_registry;
                {
                    let mut tasks = active_tasks.borrow_mut();
                    let task = tasks
                        .get_mut(&key)
                        .filter(|t| source.owns(t))
                        .ok_or(PlanChanged)?;
                    task.kind = TaskKind::Download(registry.downloads().clone(), source.clone());
                }
                let ready = progress_total - missing;
                download_baseline(&task_backend, &task_model, ready, progress_total)
                    .publish_for(&app, task_id);
                run_transfer(
                    &app,
                    task_id,
                    &key,
                    &registry,
                    next_transfer,
                    (ready, progress_total),
                    &source,
                )
                .await
            }
            .await;
        }
        let next = match result {
            Ok(status) => inventory::from_engine(status),
            Err(error) => {
                let remaining = status(&registry, &task_backend, &task_model)
                    .await
                    .map(talechime::ResourceStatus::missing_bytes)
                    .unwrap_or(missing_total);
                ResourceState::Failed {
                    error: if registry.downloads().checkpoint_failed() {
                        super::PrepareFailure::Disk
                    } else {
                        inventory::classify_failure(&error)
                    },
                    missing_bytes: remaining as f64,
                }
            }
        };
        if !active_tasks
            .borrow()
            .get(&key)
            .is_some_and(|task| source.owns(task))
        {
            return;
        }
        active_tasks.borrow_mut().remove(&key);
        match &next {
            ResourceState::Ready => {
                if let Some(epoch) = analytics {
                    let properties = source.completed(
                        &task_backend,
                        &task_model,
                        prepare_started.elapsed().as_millis() as u64,
                    );
                    crate::telemetry::capture_owned(
                        &app,
                        &epoch,
                        "model_prepare_completed",
                        properties,
                    );
                }
            }
            ResourceState::Failed { error, .. } => {
                source.failure(&task_backend, *error).capture(&app);
            }
            _ => {}
        }
        ModelResourceUpdate::state(&task_backend, &task_model, next).publish_for(&app, task_id);
    });
    tasks.borrow_mut().insert(
        key,
        LocalTask {
            handle,
            kind: TaskKind::Download(downloads, configured),
        },
    );
    Ok(PrepareOutcome::Started)
}

fn space_check(
    state: &tauri::State<'_, EngineState>,
    missing_bytes: f64,
) -> Option<PrepareOutcome> {
    if missing_bytes == 0.0 {
        return None;
    }
    let config = state.download_config().ok()?;
    let available = inventory::available_for(&config.cache_dir).ok()?;
    (available < missing_bytes).then_some(PrepareOutcome::InsufficientSpace {
        available,
        required: missing_bytes,
    })
}

/// Join the transfer before inspecting the published files. Keep the key
/// reserved until the scan completes, without stalling the engine inbox.
async fn schedule_stop(
    app: &tauri::AppHandle,
    tasks: &LocalTasks,
    key: (String, String),
    action: StopAction,
    reply: oneshot::Sender<Result<bool, String>>,
) {
    let (backend, model) = &key;
    if tasks
        .borrow()
        .get(&key)
        .is_some_and(|task| matches!(task.kind, TaskKind::Finishing))
    {
        respond(reply, Ok(false));
        return;
    }
    let current = app.state::<EngineState>().task_state(backend, model);
    let mut paused = match action {
        StopAction::Pause => {
            let Some(paused) = current.as_ref().and_then(super::resource_tasks::paused) else {
                respond(reply, Ok(false));
                return;
            };
            Some(paused)
        }
        StopAction::Cancel => {
            if !tasks.borrow().contains_key(&key)
                && !matches!(
                    current,
                    Some(ResourceState::Paused { .. } | ResourceState::Interrupted { .. })
                )
            {
                respond(reply, Ok(false));
                return;
            }
            None
        }
    };
    let active = tasks.borrow_mut().remove(&key);
    let source = match active.as_ref().map(|task| &task.kind) {
        Some(TaskKind::Download(_, source)) => source.clone(),
        _ => configured_source(app),
    };
    if let Some(task) = active
        && task.stop().await
    {
        respond(reply, Err(checkpoint_failure(app, backend, model, &source)));
        return;
    }
    if let Some(ResourceState::Paused {
        downloaded_bytes,
        total_bytes,
        ..
    }) = &mut paused
        && let Some(reader) = source.progress.borrow().as_ref()
    {
        let persisted = reader.rx.borrow().values().map(|v| v.durable).sum::<u64>();
        *downloaded_bytes = ((reader.ready + persisted) as f64).min(*total_bytes);
    }
    let app = app.clone();
    let active_tasks = tasks.clone();
    let task_key = key.clone();
    let handle = tokio::task::spawn_local(async move {
        let result = finish_stop(&app, &task_key.0, &task_key.1, paused, &source).await;
        active_tasks.borrow_mut().remove(&task_key);
        respond(reply, result);
    });
    tasks.borrow_mut().insert(
        key,
        LocalTask {
            handle,
            kind: TaskKind::Finishing,
        },
    );
}

async fn finish_stop(
    app: &tauri::AppHandle,
    backend: &str,
    model: &str,
    paused: Option<ResourceState>,
    source: &TransferSource,
) -> Result<bool, String> {
    let state = app.state::<EngineState>();
    let scan = match state.registry() {
        Ok(registry) => status(&registry, backend, model).await,
        Err(error) => Err(error),
    };
    let next = match (scan, paused) {
        (Ok(talechime::ResourceStatus::Ready), _) => ResourceState::Ready,
        (_, Some(paused)) => paused,
        (result, None) => inventory::from_scan(result),
    };
    ModelResourceUpdate::state(backend, model, next).publish(app)?;
    state
        .persist_resource_tasks()
        .inspect_err(|_| {
            source
                .failure(backend, super::PrepareFailure::Disk)
                .capture(app)
        })
        .map_err(|error| format!("下载已停止，但任务保存失败：{error}"))?;
    Ok(true)
}

fn configured_source(app: &tauri::AppHandle) -> TransferSource {
    TransferSource::configured(
        app.state::<EngineState>()
            .settings()
            .ok()
            .and_then(|s| s.download_endpoint),
    )
}

fn report_model_failure(app: &tauri::AppHandle, backend: &str, error: super::PrepareFailure) {
    configured_source(app).failure(backend, error).capture(app);
}

fn download_baseline(backend: &str, model: &str, ready: u64, total: u64) -> ModelResourceUpdate {
    ModelResourceUpdate::state(
        backend,
        model,
        ResourceState::Downloading {
            downloaded_bytes: ready as f64,
            total_bytes: total as f64,
            current_file: None,
            bytes_per_second: None,
            remaining_seconds: None,
            stalled: false,
            activity: Some(super::DownloadActivity {
                platform: None,
                phase: super::DownloadPhase::Connecting,
                received_bytes: None,
                durable_bytes: ready as f64,
                verified_bytes: 0.,
                verification_total: 0.,
            }),
        },
    )
}

/// One transfer to completion, forwarding progress only while it runs, then re-inventory.
async fn run_transfer(
    app: &tauri::AppHandle,
    task_id: u32,
    key: &(String, String),
    registry: &talechime::Registry,
    transfer: talechime::ResourcePlan,
    (ready_before, total): (u64, u64),
    source: &TransferSource,
) -> anyhow::Result<talechime::ResourceStatus> {
    let (tx, rx) = tokio::sync::watch::channel(Default::default());
    *source.progress.borrow_mut() = Some(TransferReader {
        ready: ready_before,
        rx: rx.clone(),
    });
    let plain = super::config::allow_plain_http(source.endpoint.as_deref());
    // Forwarding belongs to this task and drops with cancellation.
    let forward = super::progress::forward(rx, |resource, metrics| {
        ModelResourceUpdate::progress(
            &key.0,
            &key.1,
            (ready_before + metrics.downloaded) as f64,
            total.max(ready_before + metrics.downloaded) as f64,
            resource,
        )
        .with_metrics(metrics)
        .publish_for(app, task_id);
    });
    let (result, ()) = tokio::join!(transfer.prepare_observed(plain, tx), forward);
    result?;
    status(registry, &key.0, &key.1).await
}

/// The known mirror a rate-limited transfer may leave: never the official source,
/// never a custom endpoint, never after a local checkpoint failure.
fn fallback_source(
    endpoint: Option<&str>,
    error: &anyhow::Error,
    checkpoint_failed: bool,
) -> Option<&'static str> {
    let source = crate::engine::config::known_source_id(endpoint)?;
    (source != "official"
        && !checkpoint_failed
        && inventory::classify_failure(error) == super::PrepareFailure::RateLimited)
        .then_some(source)
}

/// Rebuild the registry against another known source and plan what is still missing.
async fn prepare_fallback(
    app: &tauri::AppHandle,
    backend: &str,
    model: &str,
    endpoint: String,
) -> anyhow::Result<(talechime::Registry, talechime::ResourcePlan, u64)> {
    let state = app.state::<EngineState>();
    let (registry, config) = state.registry_at(endpoint)?;
    let target = Target::resolve(&registry, backend, Some(model))?;
    // A 429 fallback must not re-enter the platform race.
    let (inventory, transfer) = target.plan_download(&registry, &config, false).await?;
    Ok((registry, transfer, inventory.missing_bytes))
}

fn checkpoint_failure(
    app: &tauri::AppHandle,
    backend: &str,
    model: &str,
    source: &TransferSource,
) -> String {
    let state = app.state::<EngineState>();
    source
        .failure(backend, super::PrepareFailure::Disk)
        .capture(app);
    let missing_bytes = match state
        .task_state(backend, model)
        .as_ref()
        .and_then(super::resource_tasks::paused)
    {
        Some(ResourceState::Paused {
            total_bytes,
            downloaded_bytes,
            ..
        }) => (total_bytes - downloaded_bytes).max(0.0),
        _ => 0.0,
    };
    let _ = ModelResourceUpdate::state(
        backend,
        model,
        ResourceState::Failed {
            error: super::PrepareFailure::Disk,
            missing_bytes,
        },
    )
    .publish(app);
    "下载已停止，但断点保存失败，请检查缓存目录权限与空间".into()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn cancelling_pending_start_waits_for_inventory_to_stop() {
        tokio::task::LocalSet::new()
            .run_until(async {
                struct OnDrop(Rc<std::cell::Cell<bool>>);
                impl Drop for OnDrop {
                    fn drop(&mut self) {
                        self.0.set(true);
                    }
                }
                let pending: PendingStarts = Default::default();
                let stopped = Rc::new(std::cell::Cell::new(false));
                let marker = stopped.clone();
                let (started, started_rx) = oneshot::channel();
                let (reply, result) = oneshot::channel();
                let task = LocalTask::request(reply, async move {
                    let _guard = OnDrop(marker);
                    let _ = started.send(());
                    std::future::pending::<Result<(), String>>().await
                });
                pending
                    .borrow_mut()
                    .insert(("voxcpm".into(), "2b-q8_0".into()), task);
                started_rx.await.unwrap();
                assert!(cancel_pending(&pending, "voxcpm", "2b-q8_0").await);
                assert!(stopped.get());
                assert_eq!(result.await.unwrap(), Err("cancelled".into()));
                assert!(pending.borrow().is_empty());
                assert!(!cancel_pending(&pending, "voxcpm", "2b-q8_0").await);
            })
            .await;
    }
    #[tokio::test]
    async fn download_cancellation_waits_for_future_drop() {
        tokio::task::LocalSet::new()
            .run_until(async {
                struct OnDrop(Rc<std::cell::Cell<bool>>);
                impl Drop for OnDrop {
                    fn drop(&mut self) {
                        self.0.set(true);
                    }
                }
                let temp = tempfile::tempdir().unwrap();
                let downloads = talechime::Downloads::new(&talechime::DownloadConfig {
                    cache_dir: temp.path().join("hf"),
                    endpoint: None,
                    token: None,
                })
                .unwrap();
                let dropped = Rc::new(std::cell::Cell::new(false));
                let marker = dropped.clone();
                let (started, ready) = oneshot::channel();
                let handle = tokio::task::spawn_local(async move {
                    let _guard = OnDrop(marker);
                    let _ = started.send(());
                    std::future::pending::<()>().await;
                });
                ready.await.unwrap();
                assert!(
                    !LocalTask {
                        handle,
                        kind: TaskKind::Download(downloads, TransferSource::configured(None))
                    }
                    .stop()
                    .await
                );
                assert!(dropped.get());
            })
            .await;
    }
}

#[cfg(test)]
mod fallback_tests {
    use super::*;
    use talechime::DownloadFailure;

    #[tokio::test]
    async fn all_three_plans_start_with_a_frozen_subset_and_anonymous_observation()
    -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let config = talechime::DownloadConfig {
            cache_dir: root.path().join("hub"),
            endpoint: Some(format!("http://{}/prefix", listener.local_addr()?)),
            token: None,
        };
        let registry =
            talechime::Registry::with_downloads(Some(root.path().join("data")), &config)?;
        let design = registry
            .designers()
            .await?
            .into_iter()
            .find(|v| !v.reuses_synthesis_model)
            .unwrap();
        for (backend, model) in [
            ("design", design.id),
            ("moss", "realtime-1.7b"),
            ("emotion", "roberta-multilabel-28-3-classes"),
        ] {
            let target = Target::resolve(&registry, backend, Some(model))?;
            let (_, plan) = target.plan_download(&registry, &config, false).await?;
            let ids = plan.missing_identities();
            assert!(!ids.is_empty());
            let (_, again) = target.plan_download(&registry, &config, false).await?;
            assert_eq!(ids, again.missing_identities());
            let (tx, mut rx) = tokio::sync::watch::channel(talechime::TransferSnapshot::new());
            tokio::select! {
                result=plan.prepare_observed(true,tx)=>panic!("unexpected completion: {result:?}"),
                _=tokio::time::sleep(std::time::Duration::from_secs(4))=>panic!("missing initial sample"),
                event=rx.changed()=>event?,
            }
            assert!(
                rx.borrow()
                    .values()
                    .all(|v| v.phase == talechime::TransferPhase::Connecting
                        && v.covered == 0
                        && v.network.is_none())
            );
        }
        Ok(())
    }

    #[test]
    fn fallback_stays_anonymous_and_reuses_cache_without_overwriting_settings() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("settings.json");
        let before = crate::engine::config::EngineSettings {
            download_endpoint: Some(crate::setup::MIRROR_HF_ENDPOINT.into()),
            ..Default::default()
        };
        crate::engine::config::save(&path, &before).unwrap();
        let state = EngineState::new(
            path.clone(),
            root.path().join("cache"),
            root.path().join("data"),
            root.path().join("app-cache"),
        );
        let cache = state.download_config().unwrap().cache_dir;
        let endpoint = crate::setup::OFFICIAL_HF_ENDPOINT;
        let (registry, config) = state.registry_at(endpoint.to_owned()).unwrap();
        assert_eq!(config.endpoint.as_deref(), Some(endpoint));
        assert!(config.token.is_none());
        assert_eq!(registry.downloads().cache_dir(), cache);
        assert_eq!(state.settings().unwrap(), before);
        assert_eq!(crate::engine::config::load(&path), before);
    }

    #[test]
    fn completion_and_checkpoint_failure_use_the_same_source() {
        let source = TransferSource {
            endpoint: Some(crate::setup::OFFICIAL_HF_ENDPOINT.into()),
            fallback_from: Some("mirror"),
            progress: Default::default(),
        };
        let fields = source.completed("kokoro", "kokoro", 500);
        assert_eq!(fields["endpoint_type"], "official");
        assert_eq!(fields["fallback_from"], "mirror");
        assert!(matches!(
            source.failure("kokoro", super::super::PrepareFailure::Disk),
            crate::telemetry::Failure::Model {
                endpoint: Some(crate::setup::OFFICIAL_HF_ENDPOINT),
                fallback_from: Some("mirror"),
                ..
            }
        ));
        let custom = TransferSource::configured(Some("https://private.example".into()))
            .completed("kokoro", "kokoro", 500);
        assert_eq!(custom["endpoint_type"], "custom");
        assert!(custom.get("fallback_from").is_none());
        assert!(!custom.to_string().contains("private.example"));
    }

    fn limited() -> anyhow::Error {
        anyhow::Error::new(DownloadFailure::RateLimited).context("download failed")
    }

    fn down() -> anyhow::Error {
        anyhow::Error::new(DownloadFailure::Network("reset".into())).context("download failed")
    }

    #[test]
    fn a_rate_limited_known_mirror_may_fall_back() {
        let from = fallback_source(Some("https://hf-mirror.com"), &limited(), false);
        assert_eq!(from, Some("mirror"));
        assert_eq!(
            fallback_source(Some("https://hf-mirror.com/"), &limited(), false),
            Some("mirror")
        );
    }

    #[test]
    fn net_mirror_is_known_and_retains_anonymous_file_support() {
        use crate::engine::config::allow_plain_http;
        assert!(!allow_plain_http(None));
        assert!(!allow_plain_http(Some(crate::setup::MIRROR_HF_ENDPOINT)));
        assert!(allow_plain_http(Some("https://other.example/dir")));
        for url in [crate::setup::NET_HF_ENDPOINT, "https://HF-MIRROR.net:443/"] {
            assert!(allow_plain_http(Some(url)));
            assert_eq!(
                fallback_source(Some(url), &limited(), false),
                Some("mirror_net")
            );
            assert_eq!(fallback_source(Some(url), &limited(), true), None);
            assert_eq!(fallback_source(Some(url), &down(), false), None);
            assert_eq!(crate::telemetry::endpoint_type(Some(url)), "mirror");
        }
    }

    #[test]
    fn official_and_custom_sources_never_fall_back() {
        assert_eq!(fallback_source(None, &limited(), false), None);
        assert_eq!(
            fallback_source(Some("https://huggingface.co"), &limited(), false),
            None
        );
        assert_eq!(
            fallback_source(Some("https://mirror.corp.internal/hf"), &limited(), false),
            None
        );
        for custom in [
            "https://hf-mirror.net/custom",
            "http://hf-mirror.net",
            "https://hf-mirror.net:8443",
            "https://hf-mirror.net.example.org",
            "https://alpha.hf-mirror.com",
            "https://beta.hf-mirror.com",
            "http://hf-mirror.com",
            "https://hf-mirror.com:8443",
            "https://hf-mirror.com/custom",
        ] {
            assert_eq!(fallback_source(Some(custom), &limited(), false), None);
        }
        // A look-alike host is not the known mirror.
        assert_eq!(
            fallback_source(Some("https://hf-mirror.com.example.net"), &limited(), false),
            None
        );
    }

    #[test]
    fn other_reasons_and_checkpoint_failures_never_fall_back() {
        assert_eq!(
            fallback_source(Some("https://hf-mirror.com"), &down(), false),
            None
        );
        assert_eq!(
            fallback_source(Some("https://hf-mirror.com"), &limited(), true),
            None
        );
    }
}
