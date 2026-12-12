//! Thin IPC boundary: semantic identities in, views out; no paths cross IPC.
use super::{
    group_voices::{GroupVoiceEdit, GroupVoiceSetting},
    store::{self, ChapterAudioState},
    types::*,
};
use crate::database::entity::chapter_audio_run as run;
use crate::voice_binding::{CatalogView, VoiceValidity};
use sea_orm::DatabaseConnection;
use tauri::Manager;
use tauri_specta::Event;

fn db(app: &tauri::AppHandle) -> Result<DatabaseConnection, ChapterAudioError> {
    Ok(app
        .try_state::<DatabaseConnection>()
        .ok_or(ChapterAudioError::ReadFailed)?
        .inner()
        .clone())
}

fn sources(app: &tauri::AppHandle) -> Result<std::path::PathBuf, ChapterAudioError> {
    Ok(store::sources_root(&crate::storage::data(app)))
}

async fn emit(
    app: &tauri::AppHandle,
    state: &tauri::State<'_, ChapterAudioState>,
    db: &DatabaseConnection,
    row: &run::Model,
) {
    if let Ok(view) = store::run_view(db, state, row).await {
        let _ = ChapterAudioUpdate(view).emit(app);
    }
}

async fn resolve_narrator(
    app: &tauri::AppHandle,
    project: &str,
    chapter: &str,
    input: ChapterAudioInput,
    purpose: crate::tts_routing::Purpose,
) -> Result<ChapterAudioInput, ChapterAudioError> {
    let ChapterAudioInput::Narrator {
        voice: None,
        device,
    } = input
    else {
        return Ok(input);
    };
    let pool = crate::voice_binding::ready_presets(app, device, project, chapter, purpose)
        .await
        .map_err(|_| ChapterAudioError::ReadFailed)?;
    Ok(ChapterAudioInput::Narrator {
        voice: pool.default_narrator().cloned(),
        device,
    })
}

/// 生成前检查：只读，不产生任务；阻塞带定位信息。给出沿用来源时同时报告重做范围。
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_check(
    app: tauri::AppHandle,
    project_id: String,
    chapter_id: String,
    input: ChapterAudioInput,
    inherit_from: Option<String>,
) -> Result<ChapterAudioCheck, ChapterAudioError> {
    let purpose = if inherit_from.is_some() {
        crate::tts_routing::Purpose::Production
    } else {
        crate::tts_routing::Purpose::Listening
    };
    let input = resolve_narrator(&app, &project_id, &chapter_id, input, purpose).await?;
    let db = db(&app)?;
    let root = sources(&app)?;
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let engine = app.state::<crate::engine::EngineState>();
        let state = app.state::<ChapterAudioState>();
        tauri::async_runtime::block_on(async {
            let choice = input.device();
            let outcome = super::plan::build(
                &db,
                &root,
                &engine,
                &project_id,
                &chapter_id,
                input,
                |model, language, revision| {
                    crate::tts_routing::synthesis_device(&app, choice, model, language, revision)
                },
            )
            .await?;
            let redo = match (&outcome, inherit_from) {
                (super::plan::Outcome::Ready(plan), Some(source)) => {
                    // 预检只读：来源不可沿用（不存在、在途或不属于本章）时不报告范围，不报错。
                    store::redo_preview(&db, &state, plan, &project_id, &chapter_id, &source)
                        .await?
                }
                _ => None,
            };
            Ok::<_, ChapterAudioError>((outcome, redo))
        })
    })
    .await
    .map_err(|_| ChapterAudioError::ReadFailed)??;
    Ok(match outcome {
        (super::plan::Outcome::Blocked(blockers), _) => ChapterAudioCheck {
            ready: false,
            blockers,
            plan: None,
            redo: None,
        },
        (super::plan::Outcome::Ready(plan), redo) => ChapterAudioCheck {
            ready: true,
            blockers: vec![],
            plan: Some(plan.summary()),
            redo,
        },
    })
}

/// 发起生成：全局至多一个活动任务；阻塞时不落任何任务记录。
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_start(
    app: tauri::AppHandle,
    project_id: String,
    chapter_id: String,
    input: ChapterAudioInput,
    request: ChapterAudioStart,
    autoplay: Option<bool>,
) -> Result<ChapterAudioStatusView, ChapterAudioError> {
    if matches!(&request, ChapterAudioStart::Fresh { inherit_from: None })
        && let ChapterAudioInput::Listening { device, narrator } = &input
    {
        return super::listening::start_chapter(
            app,
            project_id,
            chapter_id,
            *device,
            narrator.clone(),
        )
        .await;
    }
    let purpose = if autoplay == Some(true) {
        crate::tts_routing::Purpose::Listening
    } else {
        crate::tts_routing::Purpose::Production
    };
    let input = match (&request, &input) {
        (
            ChapterAudioStart::Resume { run_id } | ChapterAudioStart::Retake { run_id, .. },
            ChapterAudioInput::Narrator {
                voice: None,
                device,
            },
        ) => {
            let db = db(&app)?;
            let previous = store::find(&db, run_id).await?;
            if previous.project_id != project_id || previous.chapter_id != chapter_id {
                return Err(ChapterAudioError::NotFound);
            }
            let voice = store::units(&db, run_id)
                .await?
                .into_iter()
                .find_map(|unit| {
                    let config = super::plan::UnitConfig::stored(&previous, &unit)?;
                    Some(crate::voice_binding::VoiceRef::Preset {
                        backend: config.backend,
                        model: config.model,
                        voice: unit.voice,
                    })
                });
            ChapterAudioInput::Narrator {
                voice,
                device: *device,
            }
        }
        _ => resolve_narrator(&app, &project_id, &chapter_id, input, purpose).await?,
    };
    start_audio(app, project_id, chapter_id, input, request, None)
        .await
        .map(|(status, _)| status)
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
    let root = sources(&app)?;
    let gate = app.state::<crate::desktop_updates::InstallGate>();
    let _admission =
        crate::desktop_updates::admit(gate.inner()).map_err(|()| ChapterAudioError::Busy)?;
    // 串行化“检查活动任务 → 写入新任务”，同一时间只允许一个启动路径。
    let _starting = state.starting.lock().await;
    store::reconcile_idle(&db, &state).await?;
    if let Some(source) = listening
        && let Some(row) = store::reusable_recording(&db, &state, source, input.mode()).await?
    {
        return Ok((store::status_view(&db, &state, &row).await?, false));
    }
    let fresh = matches!(&request, ChapterAudioStart::Fresh { .. });
    let plan = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        let db = db.clone();
        let (project_id, chapter_id) = (project_id.clone(), chapter_id.clone());
        move || {
            let engine = app.state::<crate::engine::EngineState>();
            tauri::async_runtime::block_on(async {
                let choice = if fresh { input.device() } else { None };
                super::plan::build(
                    &db,
                    &root,
                    &engine,
                    &project_id,
                    &chapter_id,
                    input,
                    |model, language, revision| {
                        if fresh {
                            crate::tts_routing::synthesis_device(
                                &app, choice, model, language, revision,
                            )
                        } else {
                            super::plan::SynthesisDevice::for_model(&app, choice, model)
                        }
                    },
                )
                .await
            })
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
    {
        let units = store::units(&db, &row.id).await?;
        if store::plan_matches(&row, &plan, &units)
            && matches!(row.status.as_str(), "queued" | "running")
            && row.kind == ChapterAudioKind::Generation.as_str()
        {
            return Ok((store::status_view(&db, &state, &row).await?, false));
        }
        if row.kind == ChapterAudioKind::Generation.as_str()
            && store::resumable(&row, &plan, &units)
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
            tauri::async_runtime::block_on(super::admission::persist(
                &app, &db, &state, project_id, chapter_id, plan, request,
            ))
        }
    })
    .await
    .map_err(|_| ChapterAudioError::WriteFailed)??;
    let run_id = row.id.clone();
    state.begin(&run_id);
    emit(&app, &state, &db, &row).await;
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
                        emit(&app, &state, &db, &row).await;
                    }
                });
                return Err(error);
            }
        };
        emit(&app, &state, &db, &row).await;
    }
    let row = store::find(&db, &run_id).await?;
    Ok((store::status_view(&db, &state, &row).await?, true))
}

/// 当前来源中的任务与单元。显式版本仍可查历史；播放调用要求来源匹配。
/// 未指定版本且 `complete_only` 时读取完整可播的当前采用版本。
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_status(
    app: tauri::AppHandle,
    project_id: String,
    chapter_id: String,
    mode: Option<ChapterAudioMode>,
    run_id: Option<String>,
    complete_only: Option<bool>,
) -> Result<Option<ChapterAudioStatusView>, ChapterAudioError> {
    let state = app.state::<ChapterAudioState>();
    let db = db(&app)?;
    let current_source = run_id.is_none() || complete_only == Some(true);
    let row = if let Some(run_id) = run_id {
        match store::find(&db, &run_id).await {
            Ok(row)
                if row.project_id == project_id
                    && row.chapter_id == chapter_id
                    && row.adoption != ChapterAudioAdoption::Rejected.as_str()
                    && mode.is_none_or(|mode| row.mode == mode.as_str()) =>
            {
                Some(row)
            }
            Ok(_) | Err(ChapterAudioError::NotFound) => None,
            Err(error) => return Err(error),
        }
    } else if complete_only.unwrap_or(false) {
        if let Some(mode) = mode {
            let source =
                crate::chapter_analysis::analysis_binding(&db, &project_id, &chapter_id).await?;
            store::reusable_recording(&db, &state, &source, mode).await?
        } else {
            store::latest_playable(&db, &state, &project_id, &chapter_id, mode).await?
        }
    } else {
        store::latest_for_chapter(&db, &project_id, &chapter_id, mode).await?
    };
    match row {
        Some(row) if !current_source || store::matches_current_source(&db, &row).await? => {
            Ok(Some(store::status_view(&db, &state, &row).await?))
        }
        Some(_) => Ok(None),
        None => Ok(None),
    }
}

/// A normal play action may cross one directory boundary using a finished, adopted recording.
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_next(
    app: tauri::AppHandle,
    project_id: String,
    chapter_id: String,
    mode: ChapterAudioMode,
) -> Result<Option<ChapterAudioStatusView>, ChapterAudioError> {
    use crate::app_state::book_audio::{PlaybackMode, book_audio_settings};
    use crate::database::entity::chapter;
    use sea_orm::{ColumnTrait, EntityTrait, QueryFilter, QueryOrder};
    let settings = book_audio_settings(app.clone(), project_id.clone(), None)
        .await
        .map_err(|_| ChapterAudioError::ReadFailed)?;
    if settings.preferences.playback == PlaybackMode::Chapter {
        return Ok(None);
    }
    let database = db(&app)?;
    let Some(current) = chapter::Entity::find_by_id(chapter_id)
        .filter(chapter::Column::ProjectId.eq(&project_id))
        .one(&database)
        .await
        .map_err(|_| ChapterAudioError::ReadFailed)?
    else {
        return Ok(None);
    };
    let Some(next) = chapter::Entity::find()
        .filter(chapter::Column::ProjectId.eq(&project_id))
        .filter(chapter::Column::Ordinal.gt(current.ordinal))
        .order_by_asc(chapter::Column::Ordinal)
        .one(&database)
        .await
        .map_err(|_| ChapterAudioError::ReadFailed)?
    else {
        return Ok(None);
    };
    let state = app.state::<ChapterAudioState>();
    let source =
        crate::chapter_analysis::analysis_binding(&database, &project_id, &next.id).await?;
    let Some(row) = store::reusable_recording(&database, &state, &source, mode).await? else {
        return Ok(None);
    };
    Ok(Some(store::status_view(&database, &state, &row).await?))
}

/// 某种制作方式的版本列表，最近在前，不含已放弃版本。
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_versions(
    app: tauri::AppHandle,
    project_id: String,
    chapter_id: String,
    mode: ChapterAudioMode,
) -> Result<Vec<ChapterAudioRunView>, ChapterAudioError> {
    let state = app.state::<ChapterAudioState>();
    let db = db(&app)?;
    let mut views = Vec::new();
    for row in store::versions(&db, &project_id, &chapter_id, mode).await? {
        views.push(store::run_view(&db, &state, &row).await?);
    }
    Ok(views)
}

/// 采用版本：幂等；只接受完整且与当前归属、声音一致的版本。
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_adopt(
    app: tauri::AppHandle,
    project_id: String,
    run_id: String,
    operation_id: String,
) -> Result<ChapterAudioRunView, ChapterAudioError> {
    let state = app.state::<ChapterAudioState>();
    let db = db(&app)?;
    let row = store::decide(
        &db,
        &state,
        &project_id,
        &run_id,
        &operation_id,
        store::Decision::Adopt {
            sources: Some(&sources(&app)?),
        },
    )
    .await?;
    if row.kind == ChapterAudioKind::Retake.as_str() {
        crate::tts_routing::preferences_changed(&app);
    }
    emit(&app, &state, &db, &row).await;
    store::run_view(&db, &state, &row).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn tts_retake_rating(
    app: tauri::AppHandle,
    project_id: String,
    run_id: String,
    index: u32,
) -> Result<Option<crate::tts_routing::Rating>, ChapterAudioError> {
    let db = db(&app)?;
    let row = store::find(&db, &run_id).await?;
    if row.project_id != project_id {
        return Err(ChapterAudioError::NotFound);
    }
    let artifact = store::retake_artifact(
        Some(&sources(&app)?),
        &app.state::<ChapterAudioState>(),
        &db,
        &row,
        index,
    )
    .await?;
    crate::tts_routing::rating(&db, &artifact.id)
        .await
        .map_err(|_| ChapterAudioError::ReadFailed)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn tts_rate_retake(
    app: tauri::AppHandle,
    project_id: String,
    run_id: String,
    index: u32,
    rating: Option<crate::tts_routing::Rating>,
) -> Result<(), ChapterAudioError> {
    let db = db(&app)?;
    let row = store::find(&db, &run_id).await?;
    if row.project_id != project_id {
        return Err(ChapterAudioError::NotFound);
    }
    let artifact = store::retake_artifact(
        Some(&sources(&app)?),
        &app.state::<ChapterAudioState>(),
        &db,
        &row,
        index,
    )
    .await?;
    crate::tts_routing::rate(&db, &artifact, rating)
        .await
        .map_err(|_| ChapterAudioError::WriteFailed)?;
    crate::tts_routing::preferences_changed(&app);
    Ok(())
}

/// 放弃待采用版本：幂等；不删除任何音频，当前采用版本不变。
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_reject(
    app: tauri::AppHandle,
    project_id: String,
    run_id: String,
    operation_id: String,
) -> Result<ChapterAudioRunView, ChapterAudioError> {
    let state = app.state::<ChapterAudioState>();
    let db = db(&app)?;
    let row = store::decide(
        &db,
        &state,
        &project_id,
        &run_id,
        &operation_id,
        store::Decision::Reject,
    )
    .await?;
    emit(&app, &state, &db, &row).await;
    store::run_view(&db, &state, &row).await
}

/// 工程内在途任务（供跨章指示）；没有时返回 null。
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_active(
    app: tauri::AppHandle,
    project_id: String,
) -> Result<Option<ChapterAudioRunView>, ChapterAudioError> {
    let state = app.state::<ChapterAudioState>();
    let db = db(&app)?;
    match store::active_in_project(&db, &project_id).await? {
        Some(row) => Ok(Some(store::run_view(&db, &state, &row).await?)),
        None => Ok(None),
    }
}

/// 工程助手近期生成任务。只读恢复，活动任务优先。
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_recent_tasks(
    app: tauri::AppHandle,
    project_id: String,
) -> Result<Vec<ChapterAudioTaskView>, ChapterAudioError> {
    let state = app.state::<ChapterAudioState>();
    store::recent_tasks(&db(&app)?, &state, &project_id).await
}

/// 取消：先持久化意图；终态任务幂等返回当前状态。
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_cancel(
    app: tauri::AppHandle,
    run_id: String,
) -> Result<ChapterAudioRunView, ChapterAudioError> {
    let state = app.state::<ChapterAudioState>();
    let db = db(&app)?;
    let row = store::request_cancel(&db, &run_id).await?;
    state.request_cancel(&run_id);
    emit(&app, &state, &db, &row).await;
    store::run_view(&db, &state, &row).await
}

/// 停顿编排只修改独立制作设置，不调用语音引擎。
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_arrangement_edit(
    app: tauri::AppHandle,
    project_id: String,
    run_id: String,
    expected_revision: u32,
    operation_id: String,
    edit: super::arrangement::ChapterPauseEdit,
) -> Result<super::arrangement::Arrangement, ChapterAudioError> {
    super::arrangement::edit(
        &db(&app)?,
        &project_id,
        &run_id,
        expected_revision,
        &operation_id,
        edit,
    )
    .await
}

/// 冻结可播连续区间与停顿修订，缺口不被过滤或跨过。
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_playback(
    app: tauri::AppHandle,
    project_id: String,
    run_id: String,
    from_index: u32,
    clip_only: bool,
) -> Result<super::playback::Playback, ChapterAudioError> {
    tauri::async_runtime::spawn_blocking(move || {
        let database = db(&app)?;
        let state = app.state::<ChapterAudioState>();
        tauri::async_runtime::block_on(super::playback::prepare(
            &database,
            &state,
            &project_id,
            &run_id,
            from_index,
            clip_only,
        ))
    })
    .await
    .map_err(|_| ChapterAudioError::ReadFailed)?
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UnitSummary {
    index: u32,
    text: String,
}

/// Only the visible bounded window is returned; full source stays in the host.
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_summaries(
    app: tauri::AppHandle,
    project_id: String,
    run_id: String,
    from_index: u32,
    count: u32,
) -> Result<Vec<UnitSummary>, ChapterAudioError> {
    if count > 128 {
        return Err(ChapterAudioError::InvalidData);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let database = db(&app)?;
        tauri::async_runtime::block_on(async {
            let row = store::find(&database, &run_id).await?;
            if row.project_id != project_id {
                return Err(ChapterAudioError::NotFound);
            }
            super::playback::summaries(
                &sources(&app)?,
                &row.source_sha256,
                store::units(&database, &run_id).await?,
                from_index,
                count,
            )
            .map(|items| {
                items
                    .into_iter()
                    .map(|(index, text)| UnitSummary { index, text })
                    .collect()
            })
        })
    })
    .await
    .map_err(|_| ChapterAudioError::ReadFailed)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_export(
    app: tauri::AppHandle,
    project_id: String,
    run_id: String,
) -> Result<Option<super::export::ChapterExportView>, ChapterAudioError> {
    tauri::async_runtime::spawn_blocking(move || {
        let gate = app.state::<crate::desktop_updates::InstallGate>();
        let _admission =
            crate::desktop_updates::admit(gate.inner()).map_err(|()| ChapterAudioError::Busy)?;
        super::export::start(app.clone(), project_id, run_id)
    })
    .await
    .map_err(|_| ChapterAudioError::WriteFailed)?
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_export_status(
    app: tauri::AppHandle,
    id: String,
) -> Result<super::export::ChapterExportView, ChapterAudioError> {
    app.state::<super::export::ExportState>().view(&id)
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_export_cancel(
    app: tauri::AppHandle,
    id: String,
) -> Result<(), ChapterAudioError> {
    app.state::<super::export::ExportState>().cancel(&id)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_export_reveal(
    app: tauri::AppHandle,
    id: String,
) -> Result<(), ChapterAudioError> {
    let path = app.state::<super::export::ExportState>().output_path(&id)?;
    crate::desktop_window::reveal_file(&app, path)
        .await
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => ChapterAudioError::NotFound,
            std::io::ErrorKind::InvalidInput => ChapterAudioError::InvalidData,
            _ => ChapterAudioError::ReadFailed,
        })
}

/// Bounded PCM envelopes for visible, already-issued chapter media.
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_audio_waveforms(
    app: tauri::AppHandle,
    media_ids: Vec<String>,
) -> Result<std::collections::BTreeMap<String, Vec<f32>>, ChapterAudioError> {
    if media_ids.len() > 64 {
        return Err(ChapterAudioError::InvalidData);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ChapterAudioState>();
        media_ids
            .into_iter()
            .filter_map(|id| {
                let path = state.media_path(&id)?;
                let peaks = state.waveforms.read(&id, &path)?;
                Some((id, peaks))
            })
            .collect()
    })
    .await
    .map_err(|_| ChapterAudioError::ReadFailed)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_group_voices(
    app: tauri::AppHandle,
    project_id: String,
    chapter_id: String,
) -> Result<Vec<GroupVoiceSetting>, ChapterAudioError> {
    let db = app.state::<DatabaseConnection>();
    let source =
        crate::chapter_analysis::analysis_binding(db.inner(), &project_id, &chapter_id).await?;
    super::group_voices::read(db.inner(), &source).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_group_voice_edit(
    app: tauri::AppHandle,
    project_id: String,
    chapter_id: String,
    edit: GroupVoiceEdit,
) -> Result<Vec<GroupVoiceSetting>, ChapterAudioError> {
    let db = app.state::<DatabaseConnection>();
    let voices = app.state::<crate::voices::VoiceState>();
    let _guard = voices.binding_changes.lock().await;
    if let Some(voice) = &edit.voice {
        let catalog =
            CatalogView::from_snapshot(&crate::voice_binding::read_catalog(app.clone()).await?);
        if catalog.evaluate(voice) != VoiceValidity::Valid {
            return Err(ChapterAudioError::InvalidData);
        }
    }
    super::group_voices::apply(db.inner(), &project_id, &chapter_id, edit).await
}
