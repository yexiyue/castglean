//! 章节音频域：合成单元构建、顺序生成任务、持久化与整章播放产物。
//!
//! 域契约：使用当前采用的章节分析与现有声音绑定，宿主拥有绑定到实际
//! 合成音色的解析；原文不可变，单元保存精确来源范围映射。执行复用引擎
//! 专用线程与试听互斥，不新增通用调度框架。
mod admission;
mod arrangement;
pub(crate) mod batch;
pub(crate) mod commands;
mod execution;
mod export;
mod group_voices;
mod listening;
pub(crate) use group_voices::references as group_voice_references;
pub(crate) use listening::{
    ListeningEnd, ListeningJob, PrepareError, complete_cast, needs_analysis,
};
pub(crate) mod media;
pub(crate) mod plan;
mod playback;
pub(crate) mod store;
mod types;
mod waveform;

pub(crate) use execution::memory::available_bytes as available_synthesis_memory;
pub(crate) use execution::run;
#[cfg(test)]
pub(crate) use execution::tests::exercise_real_plan;
pub(crate) use store::ChapterAudioState;
pub(crate) use types::*;

use tauri::Manager;

pub(crate) async fn active_tasks(app: &tauri::AppHandle) -> Result<u32, String> {
    let state = app.state::<ChapterAudioState>();
    let active = batch::active(app)
        || state.active()
        || store::any_active(app.state::<sea_orm::DatabaseConnection>().inner())
            .await
            .map_err(|_| "task_status_unavailable")?;
    let exports = app
        .state::<export::ExportState>()
        .active_count()
        .map_err(|_| "task_status_unavailable")?;
    Ok(u32::from(active) + exports)
}

pub(crate) fn exporting_book(app: &tauri::AppHandle, project_id: &str) -> bool {
    app.state::<export::ExportState>().active_for(project_id)
}

/// 启动恢复后注册域状态：上次在途任务标为中断，不自动重新生成。
pub(crate) fn init(app: &tauri::AppHandle) -> Result<(), tauri::Error> {
    let root = crate::storage::data(app).join("chapter-audio");
    std::fs::create_dir_all(&root)?;
    let state = ChapterAudioState::new(root);
    let db = app.state::<sea_orm::DatabaseConnection>().inner().clone();
    tauri::async_runtime::block_on(store::recover(&db, &state))
        .map_err(|_| tauri::Error::Io(std::io::Error::other("chapter audio recovery failed")))?;
    batch::init(app, &db)
        .map_err(|_| tauri::Error::Io(std::io::Error::other("listening batch recovery failed")))?;
    app.manage(state);
    app.manage(export::ExportState::default());
    Ok(())
}
