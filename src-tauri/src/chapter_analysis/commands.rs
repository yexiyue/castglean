//! Thin IPC boundary: domain queries run outside the WebView and return no paths.
use super::{
    emotion::{self, ChapterEmotions, EmotionError, EmotionProgress, EmotionTarget},
    query,
    types::*,
};
use sea_orm::DatabaseConnection;
use std::path::PathBuf;
use tauri::Manager;

fn resources(app: &tauri::AppHandle) -> Result<(DatabaseConnection, PathBuf), AnalysisError> {
    Ok((
        app.state::<DatabaseConnection>().inner().clone(),
        crate::storage::data(app).join("project-sources"),
    ))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_job_diagnostics(
    db: tauri::State<'_, DatabaseConnection>,
    job_id: String,
) -> Result<AnalysisDiagnosticDocument, AnalysisError> {
    Ok(AnalysisDiagnosticDocument {
        version: 1,
        data: super::observation::run(db.inner(), &job_id).await?,
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_ai_review(
    db: tauri::State<'_, DatabaseConnection>,
    job_id: String,
) -> Result<Option<AnalysisDiagnosticDocument>, AnalysisError> {
    Ok(super::observation::review(db.inner(), &job_id)
        .await?
        .map(|data| AnalysisDiagnosticDocument { version: 1, data }))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_snapshot(
    app: tauri::AppHandle,
    project_id: String,
    chapter_id: String,
) -> Result<query::AnalysisSnapshot, AnalysisError> {
    let (db, root) = resources(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(query::snapshot(&db, &root, &project_id, &chapter_id))
    })
    .await
    .map_err(|_| AnalysisError::ReadFailed)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_segments(
    app: tauri::AppHandle,
    project_id: String,
    version_id: String,
    range: ByteRange,
    after: Option<u32>,
) -> Result<query::SegmentPage, AnalysisError> {
    let (db, root) = resources(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(query::segments(
            &db,
            &root,
            &project_id,
            &version_id,
            range,
            after,
        ))
    })
    .await
    .map_err(|_| AnalysisError::ReadFailed)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_characters(
    db: tauri::State<'_, DatabaseConnection>,
    project_id: String,
) -> Result<Vec<Character>, AnalysisError> {
    query::characters(db.inner(), &project_id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_edit(
    app: tauri::AppHandle,
    project_id: String,
    chapter_id: String,
    command_id: String,
    expected_revision: u32,
    edit: super::edits::Edit,
) -> Result<crate::project::receipts::CommandResult, AnalysisError> {
    let (db, root) = resources(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(super::edits::apply(
            &db,
            &root,
            &project_id,
            &chapter_id,
            &command_id,
            expected_revision,
            edit,
        ))
    })
    .await
    .map_err(|_| AnalysisError::WriteFailed)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_candidate(
    db: tauri::State<'_, DatabaseConnection>,
    project_id: String,
    candidate_id: String,
) -> Result<super::candidates::Candidate, AnalysisError> {
    super::candidates::read(db.inner(), &project_id, &candidate_id).await
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_candidate_process(
    app: tauri::AppHandle,
    project_id: String,
    candidate_id: String,
    command_id: String,
    expected_revision: u32,
    selected: Option<Vec<String>>,
    allow_conflicts: Vec<String>,
) -> Result<crate::project::receipts::CommandResult, AnalysisError> {
    let (db, root) = resources(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(super::candidates::process(
            &db,
            &root,
            &project_id,
            &candidate_id,
            &command_id,
            expected_revision,
            super::candidates::Decision {
                selected,
                allow_conflicts,
            },
        ))
    })
    .await
    .map_err(|_| AnalysisError::WriteFailed)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_character_usage(
    db: tauri::State<'_, DatabaseConnection>,
    project_id: String,
    character_id: String,
) -> Result<Vec<super::characters::CharacterUsage>, AnalysisError> {
    super::characters::usage(db.inner(), &project_id, &character_id).await
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_character_edit(
    app: tauri::AppHandle,
    project_id: String,
    character_id: String,
    command_id: String,
    expected_revision: u32,
    edit: super::characters::CharacterEdit,
) -> Result<crate::project::receipts::CommandResult, AnalysisError> {
    let (db, root) = resources(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(super::characters::edit(
            &db,
            &root,
            &project_id,
            &character_id,
            &command_id,
            expected_revision,
            edit,
        ))
    })
    .await
    .map_err(|_| AnalysisError::WriteFailed)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_directory(
    db: tauri::State<'_, DatabaseConnection>,
    project_id: String,
) -> Result<Vec<query::DirectorySummary>, AnalysisError> {
    query::directory(db.inner(), &project_id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_excerpt(
    app: tauri::AppHandle,
    project_id: String,
    chapter_id: String,
    range: ByteRange,
) -> Result<query::Excerpt, AnalysisError> {
    let (db, root) = resources(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(query::excerpt(&db, &root, &project_id, &chapter_id, range))
    })
    .await
    .map_err(|_| AnalysisError::ReadFailed)?
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum AnalysisProgressTarget {
    Job { id: String },
    Assistant { run_id: String, chapter_id: String },
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_progress(
    db: tauri::State<'_, DatabaseConnection>,
    target: AnalysisProgressTarget,
) -> Result<super::observation::Progress, AnalysisError> {
    let id = match target {
        AnalysisProgressTarget::Job { id } => id,
        AnalysisProgressTarget::Assistant { run_id, chapter_id } => {
            super::jobs::for_chapter(db.inner(), &run_id, &chapter_id)
                .await
                .map_err(|_| AnalysisError::ReadFailed)?
                .filter(|job| {
                    use crate::ai::RunStatus;
                    matches!(
                        job.status,
                        RunStatus::Queued | RunStatus::Running | RunStatus::Cancelling
                    )
                })
                .ok_or(AnalysisError::NotFound)?
                .id
        }
    };
    super::observation::progress(db.inner(), &id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_issues(
    app: tauri::AppHandle,
    project_id: String,
    chapter_id: Option<String>,
    after: Option<query::IssueCursor>,
    search: String,
) -> Result<query::IssuePage, AnalysisError> {
    let (db, root) = resources(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(query::issues(
            &db,
            &root,
            &project_id,
            chapter_id.as_deref(),
            after,
            &search,
        ))
    })
    .await
    .map_err(|_| AnalysisError::ReadFailed)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_character_aliases(
    db: tauri::State<'_, DatabaseConnection>,
    project_id: String,
    character_id: String,
) -> Result<Vec<super::characters::AliasView>, AnalysisError> {
    super::characters::aliases(db.inner(), &project_id, &character_id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_versions(
    db: tauri::State<'_, DatabaseConnection>,
    project_id: String,
    after: Option<super::history::VersionCursor>,
) -> Result<super::history::VersionPage, AnalysisError> {
    super::history::list(db.inner(), &project_id, after).await
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_version_excerpt(
    app: tauri::AppHandle,
    project_id: String,
    version_id: String,
    range: ByteRange,
) -> Result<query::Excerpt, AnalysisError> {
    let (db, root) = resources(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(super::history::excerpt(
            &db,
            &root,
            &project_id,
            &version_id,
            range,
        ))
    })
    .await
    .map_err(|_| AnalysisError::ReadFailed)?
}

/// Resolve result ownership on the host; the visible chapter is never the authority.
#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_result_target(
    db: tauri::State<'_, DatabaseConnection>,
    project_id: String,
    result_id: String,
) -> Result<SourceBinding, AnalysisError> {
    use crate::database::entity::analysis_candidate;
    use sea_orm::EntityTrait;
    let version_id = if let Some(candidate) = analysis_candidate::Entity::find_by_id(&result_id)
        .one(db.inner())
        .await?
    {
        if candidate.project_id != project_id {
            return Err(AnalysisError::NotFound);
        }
        candidate.version_id
    } else {
        result_id
    };
    Ok(query::version(db.inner(), &project_id, &version_id)
        .await?
        .dependencies
        .source)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_analysis_group_page(
    app: tauri::AppHandle,
    project_id: String,
    version_id: String,
    selected_id: String,
    page: Option<u32>,
) -> Result<query::GroupEditPage, AnalysisError> {
    let (db, root) = resources(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(query::group_edit_page(
            &db,
            &root,
            &project_id,
            &version_id,
            &selected_id,
            page,
        ))
    })
    .await
    .map_err(|_| AnalysisError::ReadFailed)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chapter_emotions(
    app: tauri::AppHandle,
    source: SourceBinding,
    revision: u32,
) -> Result<ChapterEmotions, EmotionError> {
    let (db, root) = resources(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(emotion::read(&db, &root, source, revision))
    })
    .await
    .map_err(|_| EmotionError::Failed)?
}

#[derive(Default)]
pub(crate) struct EmotionRequests {
    registry: std::sync::Mutex<crate::request_registry::RequestRegistry>,
    // Serialize manual CPU jobs so a second request sees the first one's saved labels.
    // Reading, cancellation, attribution and audio never wait on this guard.
    analysis: tokio::sync::Mutex<()>,
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn analyze_emotions(
    app: tauri::AppHandle,
    requests: tauri::State<'_, EmotionRequests>,
    request_id: String,
    target: EmotionTarget,
    refresh: bool,
    progress: tauri::ipc::Channel<EmotionProgress>,
) -> Result<ChapterEmotions, EmotionError> {
    let id = uuid::Uuid::parse_str(&request_id).map_err(|_| EmotionError::Failed)?;
    let (db, root) = resources(&app)?;
    let token = requests
        .registry
        .lock()
        .map_err(|_| EmotionError::Failed)?
        .register(id)
        .ok_or(EmotionError::Failed)?;
    let _guard = requests.analysis.lock().await;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let engine = app.state::<crate::engine::EngineState>();
        tauri::async_runtime::block_on(emotion::analyze(
            &db,
            &root,
            engine.inner(),
            target,
            refresh,
            &token,
            |update| progress.send(update).is_ok(),
        ))
    })
    .await;
    requests
        .registry
        .lock()
        .map_err(|_| EmotionError::Failed)?
        .finish(id);
    result.map_err(|_| EmotionError::Failed)?
}

#[tauri::command]
#[specta::specta]
pub(crate) fn cancel_emotion_analysis(
    requests: tauri::State<'_, EmotionRequests>,
    request_id: String,
) -> Result<(), AnalysisError> {
    let id = uuid::Uuid::parse_str(&request_id).map_err(|_| AnalysisError::InvalidData)?;
    requests
        .registry
        .lock()
        .map_err(|_| AnalysisError::ReadFailed)?
        .stop(id);
    Ok(())
}
