//! 章节音频域：合成单元构建、顺序生成任务、持久化与整章播放产物。
//!
//! 域契约：使用当前采用的章节分析与现有声音绑定，宿主拥有绑定到实际
//! 合成音色的解析；原文不可变，单元保存精确来源范围映射。执行复用引擎
//! 专用线程与试听互斥，不新增通用调度框架。
mod admission;
mod arrangement;
pub(crate) mod batch;
pub(crate) mod cleanup;
pub(crate) mod commands;
mod execution;
#[cfg(any(windows, target_os = "linux", test, feature = "isolated-worker"))]
pub(crate) use execution::WorkerUnit;
#[cfg(any(feature = "isolated-worker", test))]
pub use execution::serve_cuda;
mod export;
mod group_voices;
pub(crate) use group_voices::references as group_voice_references;
pub(crate) mod listening;
pub(crate) mod media;
mod pauses;
pub(crate) mod plan;
mod playback;
mod reuse;
pub(crate) mod store;
mod style;
mod style_edit;
mod types;
mod wav;
mod waveform;

pub(crate) use execution::memory::available_bytes as available_synthesis_memory;
pub(crate) use execution::run;
#[cfg(test)]
pub(crate) use execution::tests::exercise_real_plan;
pub(crate) use store::ChapterAudioState;
pub(crate) use style::NarrationCue;
pub(crate) use style_edit::{
    ChapterNarrationStyleChanged, StyleChangeReport, StyleRedoOutcome, StyleTargetSpec,
    active_mode as resolve_audio_mode, apply as apply_narration_style,
    resolve_targets as resolve_narration_style_targets,
};
pub(crate) use types::*;

use crate::database::entity::chapter_audio_run as run;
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

fn sources(app: &tauri::AppHandle) -> std::path::PathBuf {
    store::sources_root(&crate::storage::data(app))
}

async fn emit_update(
    app: &tauri::AppHandle,
    state: &ChapterAudioState,
    db: &DatabaseConnection,
    row: &run::Model,
) {
    if updated_view(app, state, db, row).await.is_err() {
        tracing::debug!(run_id = %row.id, "chapter audio view unavailable");
    }
}

async fn updated_view(
    app: &tauri::AppHandle,
    state: &ChapterAudioState,
    db: &DatabaseConnection,
    row: &run::Model,
) -> Result<ChapterAudioRunView, ChapterAudioError> {
    let update = ChapterAudioUpdate(store::run_view(db, state, row).await?);
    if update.emit(app).is_err() {
        tracing::debug!(run_id = %row.id, "chapter audio update not delivered");
    }
    Ok(update.0)
}

pub(crate) async fn active_tasks(app: &tauri::AppHandle) -> Result<(u32, u32), String> {
    let state = app.state::<ChapterAudioState>();
    let active = batch::active(app)
        || state.active()
        || store::any_active(app.state::<sea_orm::DatabaseConnection>().inner())
            .await
            .map_err(|_| "task_status_unavailable")?;
    Ok((u32::from(active), active_exports(app)?))
}
fn active_exports(app: &tauri::AppHandle) -> Result<u32, String> {
    app.state::<export::ExportState>()
        .active_count()
        .map_err(|_| "task_status_unavailable".to_owned())
}

pub(crate) fn exporting_book(app: &tauri::AppHandle, project_id: &str) -> bool {
    app.state::<export::ExportState>().active_for(project_id)
}

/// 启动恢复后注册域状态：上次在途任务标为中断，不自动重新生成。
pub(crate) fn init(app: &tauri::AppHandle) -> Result<(), tauri::Error> {
    let root = crate::storage::data(app).join("chapter-audio");
    let state = ChapterAudioState::open(root)?;
    let db = app.state::<sea_orm::DatabaseConnection>().inner().clone();
    tauri::async_runtime::block_on(store::recover(&db, &state))
        .map_err(|_| tauri::Error::Io(std::io::Error::other("chapter audio recovery failed")))?;
    batch::init(app, &db)
        .map_err(|_| tauri::Error::Io(std::io::Error::other("listening batch recovery failed")))?;
    app.manage(state);
    app.manage(export::ExportState::default());
    Ok(())
}
