//! Local project IPC: metadata reads and committed commands, never portable files.
use super::query::{LocalProjectListItem, LocalProjectSnapshot};
use super::{
    ProjectDocument, ProjectError, TextPage, edits,
    receipts::CommandResult,
    store::{self, EditState, LocalProject},
};
use sea_orm::DatabaseConnection;
use std::path::PathBuf;
use tauri::Manager;

fn resources(app: &tauri::AppHandle) -> Result<(DatabaseConnection, PathBuf), ProjectError> {
    Ok((
        app.state::<DatabaseConnection>().inner().clone(),
        crate::storage::data(app).join("project-sources"),
    ))
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn local_project_create(
    app: tauri::AppHandle,
    title: String,
    description: String,
) -> Result<LocalProjectSnapshot, ProjectError> {
    let (db, root) = resources(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = LocalProject {
            document: ProjectDocument::new(uuid::Uuid::new_v4().to_string(), title, description),
            edit: EditState {
                rules: serde_json::to_value(super::detection::builtin())
                    .map_err(|_| ProjectError::InvalidProject)?,
                issues: serde_json::json!([]),
                single_chapter_sources: serde_json::json!([]),
                undo: None,
            },
        };
        tauri::async_runtime::block_on(store::save(&db, &root, &state, None))?;
        state.try_into()
    })
    .await
    .map_err(|_| ProjectError::WriteFailed)?
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn local_project_snapshot(
    app: tauri::AppHandle,
    id: String,
) -> Result<LocalProjectSnapshot, ProjectError> {
    let (db, root) = resources(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(store::read(&db, &root, &id)).and_then(TryInto::try_into)
    })
    .await
    .map_err(|_| ProjectError::ReadFailed)?
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn local_project_list(
    app: tauri::AppHandle,
) -> Result<Vec<LocalProjectListItem>, ProjectError> {
    let (db, _) = resources(&app)?;
    super::query::list(&db).await
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn local_project_edit(
    app: tauri::AppHandle,
    id: String,
    revision: u32,
    command_id: String,
    edit: edits::ProjectEdit,
) -> Result<CommandResult, ProjectError> {
    let (db, root) = resources(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(edits::apply(&db, &root, &id, revision, &command_id, edit))
    })
    .await
    .map_err(|_| ProjectError::WriteFailed)?
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn local_project_undo(
    app: tauri::AppHandle,
    id: String,
    revision: u32,
    command_id: String,
) -> Result<CommandResult, ProjectError> {
    let (db, root) = resources(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(edits::undo(&db, &root, &id, revision, &command_id))
    })
    .await
    .map_err(|_| ProjectError::WriteFailed)?
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn local_project_text(
    app: tauri::AppHandle,
    id: String,
    source_id: String,
    line: u32,
    count: u32,
) -> Result<TextPage, ProjectError> {
    let (db, root) = resources(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(super::read_source_text(
            &db, &root, &id, &source_id, line, count,
        ))
    })
    .await
    .map_err(|_| ProjectError::ReadFailed)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn local_project_delete(
    app: tauri::AppHandle,
    id: String,
) -> Result<(), ProjectError> {
    let (db, _) = resources(&app)?;
    let audio = app.state::<crate::chapter_audio::ChapterAudioState>();
    let runs = {
        let _admission = audio.starting.lock().await;
        if crate::chapter_audio::exporting_book(&app, &id) {
            return Err(ProjectError::Busy);
        }
        super::delete::remove(&db, &id).await?
    };
    let app_state = app
        .state::<std::sync::Arc<crate::app_state::AppState>>()
        .inner()
        .clone();
    if !matches!(
        tauri::async_runtime::spawn_blocking(move || app_state.forget_book(&id)).await,
        Ok(Ok(()))
    ) {
        tracing::warn!(target:"project", "could not clear deleted book bookmark");
    }
    for run in runs {
        if uuid::Uuid::parse_str(&run).is_ok()
            && let Err(err) = tokio::fs::remove_dir_all(audio.run_dir(&run)).await
            && err.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!(target:"project", "could not clean deleted book's audio cache");
        }
    }
    Ok(())
}
