//! Choose and persist the run to dispatch after the host admits chapter synthesis.
use super::{
    db, emit_update,
    plan::Plan,
    reuse, sources,
    store::{self, ChapterAudioState, SourceCheck},
    types::*,
};
use crate::database::entity::chapter_audio_run as run;
use crate::engine::InferenceDevice;
use sea_orm::DatabaseConnection;
use tauri::Manager;

/// 沿用或重录的来源必须是同一章的终态任务；不存在或不属于本章按未找到处理。
async fn chapter_source(
    db: &DatabaseConnection,
    project_id: &str,
    chapter_id: &str,
    run_id: &str,
) -> Result<run::Model, ChapterAudioError> {
    let row = store::find(db, run_id).await?;
    if row.project_id != project_id
        || row.chapter_id != chapter_id
        || ChapterAudioStatus::parse(&row.status).is_some_and(ChapterAudioStatus::active)
    {
        return Err(ChapterAudioError::NotFound);
    }
    Ok(row)
}

async fn restore_frozen_settings(
    app: &tauri::AppHandle,
    source: &run::Model,
    units: &[crate::database::entity::chapter_audio_unit::Model],
    plan: &mut Plan,
) -> Result<(), ChapterAudioError> {
    if units.len() != plan.units.len() {
        return Err(ChapterAudioError::Conflict);
    }
    let engine = app.state::<crate::engine::EngineState>();
    let registry = engine
        .registry()
        .map_err(|_| ChapterAudioError::ReadFailed)?;
    let start = store::chapter_start(units);
    for (planned, unit) in plan.units.iter_mut().zip(units) {
        let Some(config) = &mut planned.config else {
            continue;
        };
        let frozen = store::unit_config(source, unit, start).ok_or(ChapterAudioError::Conflict)?;
        if config.reference != frozen.reference {
            return Err(ChapterAudioError::Conflict);
        }
        config.engine.device = frozen.engine.device;
        if config.engine != frozen.engine {
            return Err(ChapterAudioError::Conflict);
        }
        config.style = frozen.style;
    }
    // Revalidate the actual frozen routes before changing the persisted run.
    // This includes automatic listening resumes, regardless of today's preference.
    #[cfg(any(windows, target_os = "linux"))]
    if plan.engines().any(|e| e.device == InferenceDevice::Cuda)
        && !matches!(
            crate::engine::cuda::refresh(app).await,
            crate::engine::cuda::CudaStatus::Ready { .. }
        )
    {
        return Err(ChapterAudioError::Conflict);
    }
    crate::engine::acceleration::ensure(app).await;
    for engine in plan.engines() {
        let available = match engine.device {
            InferenceDevice::Rocm => {
                crate::engine::rocm::available(app, &engine.backend, &engine.model)
            }
            InferenceDevice::Cuda => crate::tts_routing::policy::cuda_available(
                app,
                &engine.backend,
                &engine.model,
                true,
            ),
            device => {
                crate::engine::acceleration::usable(app, device)
                    && registry
                        .available_devices_for(&engine.backend, Some(&engine.model))
                        .contains(&device.into())
            }
        };
        if !available {
            return Err(ChapterAudioError::Conflict);
        }
    }
    Ok(())
}

/// Runs on the blocking pool, including media validation and inherited copies.
async fn persist(
    app: &tauri::AppHandle,
    db: &DatabaseConnection,
    state: &ChapterAudioState,
    project_id: String,
    chapter_id: String,
    mut plan: Plan,
    request: ChapterAudioStart,
) -> Result<run::Model, ChapterAudioError> {
    let engine = app.state::<crate::engine::EngineState>();
    let derive = async |plan: &Plan, source: &run::Model, scope: reuse::RedoScope<'_>, kind| {
        let run_id = uuid::Uuid::new_v4().to_string();
        store::derive(
            db,
            state,
            store::Derivation {
                run_id: &run_id,
                project_id: &project_id,
                chapter_id: &chapter_id,
                plan,
                parent: source,
                kind,
                source_check: SourceCheck::Live(&engine, plan),
            },
            &scope,
        )
        .await
    };
    let row = match request {
        ChapterAudioStart::Resume { run_id } => {
            let source = chapter_source(db, &project_id, &chapter_id, &run_id).await?;
            let units = store::units(db, &source.id).await?;
            restore_frozen_settings(app, &source, &units, &mut plan).await?;
            if !reuse::resumable(&source, &plan, &units) {
                return Err(ChapterAudioError::Conflict);
            }
            store::resume(db, &source.id, SourceCheck::Live(&engine, &plan)).await?
        }
        ChapterAudioStart::Fresh { inherit_from } => {
            let source = match inherit_from {
                Some(id) => Some(chapter_source(db, &project_id, &chapter_id, &id).await?),
                None => None,
            };
            let row = match source {
                Some(source) if reuse::same_inputs(&source, &plan) => {
                    let units = store::units(db, &source.id).await?;
                    let scope =
                        reuse::redo_scope(&source, &units, &plan, |unit| state.readable_unit(unit));
                    // 与来源完全一致且来源已完整时没有可做的工作，不建立空任务。
                    if scope.redo_indexes().is_empty()
                        && source.status == "succeeded"
                        && reuse::plan_matches(&source, &plan, &units)
                        && store::complete_units(state, &units)
                    {
                        return Err(ChapterAudioError::Conflict);
                    }
                    derive(&plan, &source, scope, ChapterAudioKind::Redo).await?
                }
                _ => {
                    let run_id = uuid::Uuid::new_v4().to_string();
                    store::insert(
                        db,
                        &run_id,
                        &project_id,
                        &chapter_id,
                        &plan,
                        SourceCheck::Live(&engine, &plan),
                    )
                    .await?
                }
            };
            tracing::info!(
                event = "chapter_audio_started",
                run_id = row.id,
                project_id,
                chapter_id,
                units = plan.units.len(),
                inherited = row.inherited_units,
                models = ?plan.models(),
            );
            row
        }
        ChapterAudioStart::Retake { run_id, units } => {
            let source = chapter_source(db, &project_id, &chapter_id, &run_id).await?;
            let source_units = store::units(db, &source.id).await?;
            restore_frozen_settings(app, &source, &source_units, &mut plan).await?;
            // 重录只针对完整、与当前计划一致的当前采用版本。
            if source.status != "succeeded"
                || source.adoption != ChapterAudioAdoption::Adopted.as_str()
                || !reuse::plan_matches(&source, &plan, &source_units)
                || !store::complete_units(state, &source_units)
            {
                return Err(ChapterAudioError::Conflict);
            }
            let scope = reuse::retake_scope(&source_units, &units)?;
            let row = derive(&plan, &source, scope, ChapterAudioKind::Retake).await?;
            tracing::info!(
                event = "chapter_audio_retake",
                run_id = row.id,
                source = source.id,
                units = units
                    .iter()
                    .map(u32::to_string)
                    .collect::<Vec<_>>()
                    .join(","),
                inherited = row.inherited_units,
            );
            row
        }
    };
    Ok(row)
}

pub(super) enum PlanPolicy {
    Current,
    /// Validate the model now and restore the original device and style at admission.
    Frozen,
}

/// Both preflight and submission run this on the blocking pool.
pub(super) async fn build_plan(
    app: &tauri::AppHandle,
    db: &DatabaseConnection,
    project: &str,
    chapter: &str,
    input: ChapterAudioInput,
    policy: PlanPolicy,
) -> Result<super::plan::Outcome, ChapterAudioError> {
    crate::engine::acceleration::ensure(app).await;
    let input = match policy {
        PlanPolicy::Current => input,
        PlanPolicy::Frozen => input.for_recording(),
    };
    let choice = input.device();
    let engine = app.state::<crate::engine::EngineState>();
    super::plan::build(
        db,
        &sources(app),
        &engine,
        super::plan::Request {
            project_id: project,
            chapter_id: chapter,
            input,
            use_wetts: crate::app_state::speech::use_wetts(app),
            auto_style: matches!(policy, PlanPolicy::Current)
                && crate::app_state::auto_style_enabled(app, project),
        },
        |model, language, revision| match policy {
            PlanPolicy::Current => {
                crate::tts_routing::synthesis_device(app, choice, model, language, revision)
            }
            PlanPolicy::Frozen => crate::tts_routing::preferred_device(app, None, model),
        },
    )
    .await
}

pub(super) async fn start_audio(
    app: tauri::AppHandle,
    project_id: String,
    chapter_id: String,
    input: ChapterAudioInput,
    request: ChapterAudioStart,
    listening: Option<&crate::chapter_analysis::SourceBinding>,
) -> Result<(ChapterAudioStatusView, bool), ChapterAudioError> {
    let listening = listening.cloned();
    // The host owns admission through dispatch, even if the IPC caller disconnects.
    tauri::async_runtime::spawn(async move {
        admit_audio(
            app,
            project_id,
            chapter_id,
            input,
            request,
            listening.as_ref(),
        )
        .await
    })
    .await
    .map_err(|_| ChapterAudioError::WriteFailed)?
}

async fn admit_audio(
    app: tauri::AppHandle,
    project_id: String,
    chapter_id: String,
    input: ChapterAudioInput,
    mut request: ChapterAudioStart,
    listening: Option<&crate::chapter_analysis::SourceBinding>,
) -> Result<(ChapterAudioStatusView, bool), ChapterAudioError> {
    let state = app.state::<ChapterAudioState>();
    let db = db(&app)?;
    let gate = app.state::<crate::desktop_updates::InstallGate>();
    let _admission =
        crate::desktop_updates::admit(gate.inner()).map_err(|()| ChapterAudioError::Busy)?;
    let _usage = app
        .state::<crate::engine::EngineState>()
        .model_gate
        .enter()
        .map_err(|_| ChapterAudioError::Busy)?;
    // 串行化“检查活动任务 → 写入新任务”，同一时间只允许一个启动路径。
    let _starting = state.starting.lock().await;
    store::reconcile_idle(&db, &state).await?;
    if let Some(source) = listening
        && let Some(row) = store::reusable_recording(&db, &state, source, input.mode()).await?
    {
        return Ok((store::status_view(&db, &state, &row).await?, false));
    }
    let policy = match request {
        ChapterAudioStart::Fresh { .. } => PlanPolicy::Current,
        ChapterAudioStart::Resume { .. } | ChapterAudioStart::Retake { .. } => PlanPolicy::Frozen,
    };
    let plan = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        let (project_id, chapter_id) = (project_id.clone(), chapter_id.clone());
        move || {
            let db = app.state::<DatabaseConnection>();
            tauri::async_runtime::block_on(build_plan(
                &app,
                db.inner(),
                &project_id,
                &chapter_id,
                input,
                policy,
            ))
        }
    })
    .await
    .map_err(|_| ChapterAudioError::ReadFailed)??;
    let plan = match plan {
        super::plan::Outcome::Blocked(blockers) => {
            return Err(ChapterAudioError::Blocked { blockers });
        }
        super::plan::Outcome::Ready(plan) => plan,
    };
    if let Some(source) = listening
        && !plan.matches_source(source)
    {
        return Err(ChapterAudioError::Conflict);
    }
    if listening.is_some()
        && let Some(row) =
            store::latest_for_chapter(&db, &project_id, &chapter_id, Some(plan.mode())).await?
        && row.kind == ChapterAudioKind::Generation.as_str()
    {
        let units = store::units(&db, &row.id).await?;
        let compatible = reuse::listening_matches(&row, &plan, &units);
        if compatible && matches!(row.status.as_str(), "queued" | "running") {
            return Ok((store::status_view(&db, &state, &row).await?, false));
        }
        if compatible
            && reuse::can_resume(&row)
            && units
                .iter()
                .filter(|unit| unit.status == "done")
                .all(|unit| state.readable_unit(unit))
        {
            request = ChapterAudioStart::Resume { run_id: row.id };
        }
    }
    let busy = ChapterAudioError::Busy;
    if state.active() || store::any_active(&db).await? {
        return Err(busy);
    }
    if app.state::<crate::voices::studio::StudioState>().active()
        || app
            .state::<crate::engine::EngineState>()
            .active_preparations()
            .map_err(|_| ChapterAudioError::ReadFailed)?
            > 0
    {
        return Err(busy);
    }
    let row = tauri::async_runtime::spawn_blocking({
        let (app, db) = (app.clone(), db.clone());
        move || {
            let state = app.state::<ChapterAudioState>();
            tauri::async_runtime::block_on(persist(
                &app, &db, &state, project_id, chapter_id, plan, request,
            ))
        }
    })
    .await
    .map_err(|_| ChapterAudioError::WriteFailed)??;
    state.begin(&row.id);
    emit_update(&app, &state, &db, &row).await;
    let run_id = row.id;
    if app
        .state::<crate::engine::resources::EngineThread>()
        .chapter_audio(run_id.clone())
        .await
        .is_err()
    {
        state.finish(&run_id);
        let result = store::finish(
            &db,
            &run_id,
            store::Finish {
                status: ChapterAudioStatus::Failed,
                error: Some(super::execution::code::ENGINE),
                detail: Some("engine thread unavailable".into()),
                failed: None,
                product: None,
                settled: None,
            },
        )
        .await;
        let row = match result {
            Ok(row) => row,
            Err(error) => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<ChapterAudioState>();
                    if let Some(row) = store::retry_reconcile(&db, &state, &run_id).await {
                        emit_update(&app, &state, &db, &row).await;
                    }
                });
                return Err(error);
            }
        };
        emit_update(&app, &state, &db, &row).await;
    }
    let row = store::find(&db, &run_id).await?;
    Ok((store::status_view(&db, &state, &row).await?, true))
}
