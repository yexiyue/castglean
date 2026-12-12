//! Run/unit persistence, product files, media registry and startup recovery.
//!
//! 数据库是任务与单元事实的权威；内存里只保留在途任务的取消信号与媒体
//! 身份到文件的映射（启动时从数据库重建）。
use super::{plan::Plan, types::*};
use crate::chapter_analysis::{ByteRange, SourceBinding};
use crate::database::entity::{
    chapter, chapter_audio_arrangement as arrangement, chapter_audio_run as run,
    chapter_audio_unit as unit, command_receipt as receipt,
};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DatabaseConnection, DbBackend, EntityTrait,
    ExprTrait, IntoActiveModel, PaginatorTrait, QueryFilter, QueryOrder, QuerySelect, Set,
    Statement, TransactionTrait,
};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tokio::sync::watch;

const ACTIVE: [&str; 3] = ["queued", "running", "cancelling"];

pub(crate) struct ChapterAudioState {
    root: PathBuf,
    /// 串行化启动：检查活动任务与写入新任务之间不可插入另一个启动。
    pub(crate) starting: tokio::sync::Mutex<()>,
    cancels: Mutex<HashMap<String, watch::Sender<bool>>>,
    media: Mutex<HashMap<String, PathBuf>>,
    pub(super) waveforms: super::waveform::Cache,
}

impl ChapterAudioState {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self {
            root,
            starting: tokio::sync::Mutex::new(()),
            cancels: Mutex::new(HashMap::new()),
            media: Mutex::new(HashMap::new()),
            waveforms: super::waveform::Cache::default(),
        }
    }

    /// 是否有在途生成任务占用引擎；锁不可用时保守视为占用。
    pub(crate) fn active(&self) -> bool {
        self.cancels.lock().map_or(true, |jobs| !jobs.is_empty())
    }

    pub(crate) fn begin(&self, run_id: &str) {
        if let Ok(mut jobs) = self.cancels.lock() {
            jobs.insert(run_id.to_owned(), watch::channel(false).0);
        }
    }

    pub(crate) fn cancellation(&self, run_id: &str) -> Option<watch::Receiver<bool>> {
        self.cancels
            .lock()
            .ok()?
            .get(run_id)
            .map(watch::Sender::subscribe)
    }

    pub(crate) fn request_cancel(&self, run_id: &str) {
        if let Ok(jobs) = self.cancels.lock()
            && let Some(cancel) = jobs.get(run_id)
        {
            cancel.send_replace(true);
        }
    }

    pub(crate) fn finish(&self, run_id: &str) {
        if let Ok(mut jobs) = self.cancels.lock() {
            jobs.remove(run_id);
        }
    }

    pub(crate) fn run_dir(&self, run_id: &str) -> PathBuf {
        self.root.join(run_id)
    }

    pub(crate) fn unit_path(&self, run_id: &str, index: u32) -> PathBuf {
        self.run_dir(run_id).join(format!("unit-{index:04}.wav"))
    }

    pub(crate) fn final_path(&self, run_id: &str) -> PathBuf {
        self.run_dir(run_id).join("chapter.wav")
    }

    /// 只登记已完整落盘的文件；缺失文件不获得可播放身份。
    pub(crate) fn publish_media(&self, id: &str, path: PathBuf) -> bool {
        if !path.is_file() {
            return false;
        }
        self.media
            .lock()
            .map(|mut media| media.insert(id.to_owned(), path))
            .is_ok()
    }

    pub(crate) fn media_path(&self, id: &str) -> Option<PathBuf> {
        self.media
            .lock()
            .ok()?
            .get(id)
            .filter(|path| path.is_file())
            .cloned()
    }
    pub(super) fn readable_unit(&self, unit: &unit::Model) -> bool {
        unit.media_id
            .as_deref()
            .and_then(|id| self.media_path(id))
            .is_some_and(|path| super::export::read_spec(&path).is_ok())
    }
}

fn write_failed(_: sea_orm::DbErr) -> ChapterAudioError {
    ChapterAudioError::WriteFailed
}

fn read_failed(_: sea_orm::DbErr) -> ChapterAudioError {
    ChapterAudioError::ReadFailed
}

/// 启动恢复：上次进程遗留的在途任务标记为中断，单元状态原样保留；
/// 随后从数据库重建媒体身份映射。不自动重新生成。
pub(crate) async fn recover(
    db: &DatabaseConnection,
    state: &ChapterAudioState,
) -> Result<(), ChapterAudioError> {
    interrupt_active(db).await?;
    for row in run::Entity::find().all(db).await.map_err(read_failed)? {
        if row.status == "interrupted" {
            tracing::warn!(
                event = "run_interrupted",
                run_id = %row.id,
                completed_units = row.completed_units,
            );
        }
        if let Some(id) = &row.final_media_id {
            state.publish_media(id, state.final_path(&row.id));
        }
    }
    for row in unit::Entity::find()
        .filter(unit::Column::MediaId.is_not_null())
        .all(db)
        .await
        .map_err(read_failed)?
    {
        if let (Some(id), Ok(index)) = (&row.media_id, u32::try_from(row.index)) {
            state.publish_media(id, state.unit_path(&row.run_id, index));
        }
    }
    Ok(())
}

async fn interrupt_active(db: &DatabaseConnection) -> Result<u64, ChapterAudioError> {
    let result = db.execute_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE chapter_audio_runs SET status = 'interrupted', stage = 'finished', finished_at = ?, \
         error = COALESCE(error, 'interrupted'), current_index = NULL, revision = revision + 1 \
         WHERE status IN ('queued', 'running', 'cancelling')",
        [crate::timestamp::unix_seconds().into()],
    ))
    .await
    .map_err(write_failed)?;
    Ok(result.rows_affected())
}

/// Call while holding the startup lock, so a committed admission cannot be
/// mistaken for an abandoned task before the worker's registration is installed.
pub(super) async fn reconcile_idle(
    db: &DatabaseConnection,
    state: &ChapterAudioState,
) -> Result<(), ChapterAudioError> {
    if !state.active()
        && let Some(row) = run::Entity::find()
            .filter(run::Column::Status.is_in(ACTIVE))
            .one(db)
            .await
            .map_err(read_failed)?
    {
        let recovered = interrupt_active(db).await?;
        if recovered > 0 {
            tracing::warn!(
                event = "chapter_audio_recovered_unowned_runs",
                run_id = %row.id,
                project_id = %row.project_id,
                chapter_id = %row.chapter_id,
                previous_status = %row.status,
                completed_units = row.completed_units,
                count = recovered,
            );
        }
    }
    Ok(())
}

pub(super) async fn retry_reconcile(
    db: &DatabaseConnection,
    state: &ChapterAudioState,
    run_id: &str,
) -> Option<run::Model> {
    let mut delay = std::time::Duration::from_millis(350);
    let mut attempt = 1u64;
    loop {
        let result = {
            let _starting = state.starting.lock().await;
            async {
                reconcile_idle(db, state).await?;
                find(db, run_id).await
            }
            .await
        };
        match result {
            Ok(row) => return (!ACTIVE.contains(&row.status.as_str())).then_some(row),
            Err(ChapterAudioError::NotFound) => return None,
            Err(error) => tracing::warn!(
                event = "chapter_audio_recovery_retrying",
                run_id,
                error_code = %error,
                attempt,
                retry_after_ms = delay.as_millis() as u64,
            ),
        }
        tokio::time::sleep(delay).await;
        delay = (delay * 2).min(std::time::Duration::from_secs(10));
        attempt = attempt.saturating_add(1);
    }
}

pub(crate) async fn any_active(db: &impl ConnectionTrait) -> Result<bool, ChapterAudioError> {
    Ok(run::Entity::find()
        .filter(run::Column::Status.is_in(ACTIVE))
        .one(db)
        .await
        .map_err(read_failed)?
        .is_some())
}

pub(crate) async fn find(
    db: &impl ConnectionTrait,
    run_id: &str,
) -> Result<run::Model, ChapterAudioError> {
    run::Entity::find_by_id(run_id)
        .one(db)
        .await
        .map_err(read_failed)?
        .ok_or(ChapterAudioError::NotFound)
}

/// 已放弃的版本不作为章节状态、可播版本或版本列表出现。
/// 创建时间只精确到秒，同一秒内的版本以插入顺序区分先后。
fn newest_first(query: sea_orm::Select<run::Entity>) -> sea_orm::Select<run::Entity> {
    query
        .order_by_desc(run::Column::CreatedAt)
        .order_by_desc(sea_orm::sea_query::Expr::cust("chapter_audio_runs.rowid"))
}

fn chapter_runs(
    project_id: &str,
    chapter_id: &str,
    mode: Option<ChapterAudioMode>,
) -> sea_orm::Select<run::Entity> {
    let query = run::Entity::find()
        .filter(run::Column::ProjectId.eq(project_id))
        .filter(run::Column::ChapterId.eq(chapter_id))
        .filter(run::Column::Adoption.ne("rejected"));
    let query = match mode {
        Some(mode) => query.filter(run::Column::Mode.eq(mode.as_str())),
        None => query,
    };
    newest_first(query)
}

pub(super) async fn adopted(
    db: &impl ConnectionTrait,
    project_id: &str,
    chapter_id: &str,
    mode: Option<ChapterAudioMode>,
) -> Result<Option<run::Model>, ChapterAudioError> {
    let query = run::Entity::find()
        .filter(run::Column::ProjectId.eq(project_id))
        .filter(run::Column::ChapterId.eq(chapter_id))
        .filter(run::Column::Adoption.eq("adopted"));
    let query = match mode {
        Some(mode) => query.filter(run::Column::Mode.eq(mode.as_str())),
        None => newest_first(query),
    };
    query.one(db).await.map_err(read_failed)
}

/// 章节状态是最近一个未放弃的任务。重新采用了更早的版本时，较新的已完成版本不再是
/// 当前版本，此时返回当前采用版本，不把非当前版本当作本章状态。
pub(crate) async fn latest_for_chapter(
    db: &impl ConnectionTrait,
    project_id: &str,
    chapter_id: &str,
    mode: Option<ChapterAudioMode>,
) -> Result<Option<run::Model>, ChapterAudioError> {
    let Some(latest) = chapter_runs(project_id, chapter_id, mode)
        .one(db)
        .await
        .map_err(read_failed)?
    else {
        return Ok(None);
    };
    if latest.status == "succeeded"
        && latest.adoption == "none"
        && let Some(current) = adopted(
            db,
            &latest.project_id,
            &latest.chapter_id,
            Some(ChapterAudioMode::parse(&latest.mode)?),
        )
        .await?
    {
        return Ok(Some(current));
    }
    Ok(Some(latest))
}

/// 全部单元已有可读音频或为空白，且至少有一段音频。
pub(crate) async fn complete(
    db: &impl ConnectionTrait,
    state: &ChapterAudioState,
    row: &run::Model,
) -> Result<bool, ChapterAudioError> {
    let units = units(db, &row.id).await?;
    Ok(complete_units(state, &units))
}

pub(super) fn complete_units(state: &ChapterAudioState, units: &[unit::Model]) -> bool {
    units.iter().any(|unit| unit.status == "done")
        && units.iter().all(|unit| {
            unit.status == "empty" || (unit.status == "done" && state.readable_unit(unit))
        })
}

/// Select a playable recording by source identity and range, independent of the
/// project's current casting and synthesis device.
pub(crate) async fn reusable_recording(
    db: &DatabaseConnection,
    state: &ChapterAudioState,
    source: &SourceBinding,
    mode: ChapterAudioMode,
) -> Result<Option<run::Model>, ChapterAudioError> {
    let Some(row) = adopted(db, &source.project_id, &source.chapter_id, Some(mode)).await? else {
        return Ok(None);
    };
    if row.status != "succeeded" {
        return Ok(None);
    }
    let units = units(db, &row.id).await?;
    if !covers_source(&row, &units, source) || !complete_units(state, &units) {
        return Ok(None);
    }
    if crate::chapter_analysis::analysis_binding(db, &source.project_id, &source.chapter_id).await?
        != *source
    {
        return Err(ChapterAudioError::Conflict);
    }
    Ok(Some(row))
}

fn covers_source(row: &run::Model, units: &[unit::Model], source: &SourceBinding) -> bool {
    row.source_id == source.source_id
        && row.source_sha256 == source.sha256
        && units.first().map(|unit| unit.range_start as u32) == Some(source.start)
        && units.last().map(|unit| unit.range_end as u32) == Some(source.end)
}

pub(super) async fn matches_current_source(
    db: &DatabaseConnection,
    row: &run::Model,
) -> Result<bool, ChapterAudioError> {
    let source =
        crate::chapter_analysis::analysis_binding(db, &row.project_id, &row.chapter_id).await?;
    Ok(covers_source(row, &units(db, &row.id).await?, &source))
}

/// 当前版本：完整可播的当前采用版本。没有时回退到最近的完整可播任务
/// （待采用与已放弃版本不参与），不伪造可播放状态。
pub(crate) async fn latest_playable(
    db: &DatabaseConnection,
    state: &ChapterAudioState,
    project_id: &str,
    chapter_id: &str,
    mode: Option<ChapterAudioMode>,
) -> Result<Option<run::Model>, ChapterAudioError> {
    if let Some(row) = adopted(db, project_id, chapter_id, mode).await?
        && complete(db, state, &row).await?
    {
        return Ok(Some(row));
    }
    let mut pages = chapter_runs(project_id, chapter_id, mode)
        .filter(run::Column::Status.eq("succeeded"))
        .filter(run::Column::Adoption.ne("pending"))
        .paginate(db, 16);
    while let Some(rows) = pages.fetch_and_next().await.map_err(read_failed)? {
        for row in rows {
            if complete(db, state, &row).await? {
                return Ok(Some(row));
            }
        }
    }
    Ok(None)
}

/// 某种制作方式的版本列表，最近在前，不含已放弃版本。
pub(crate) async fn versions(
    db: &impl ConnectionTrait,
    project_id: &str,
    chapter_id: &str,
    mode: ChapterAudioMode,
) -> Result<Vec<run::Model>, ChapterAudioError> {
    chapter_runs(project_id, chapter_id, Some(mode))
        .limit(32)
        .all(db)
        .await
        .map_err(read_failed)
}

pub(crate) async fn active_in_project(
    db: &impl ConnectionTrait,
    project_id: &str,
) -> Result<Option<run::Model>, ChapterAudioError> {
    run::Entity::find()
        .filter(run::Column::ProjectId.eq(project_id))
        .filter(run::Column::Status.is_in(ACTIVE))
        .one(db)
        .await
        .map_err(read_failed)
}

/// A bounded projection for the assistant. The active run may be an older resumed attempt.
pub(crate) async fn recent_tasks(
    db: &DatabaseConnection,
    state: &ChapterAudioState,
    project_id: &str,
) -> Result<Vec<ChapterAudioTaskView>, ChapterAudioError> {
    const LIMIT: u64 = 5;
    let tx = db.begin().await.map_err(read_failed)?;
    let active = active_in_project(&tx, project_id).await?;
    let recent = run::Entity::find()
        .filter(run::Column::ProjectId.eq(project_id))
        .filter(run::Column::Status.is_not_in(ACTIVE))
        .order_by_desc(run::Column::FinishedAt)
        .order_by_desc(run::Column::CreatedAt)
        .order_by_desc(run::Column::Id)
        .limit(LIMIT - u64::from(active.is_some()))
        .all(&tx)
        .await
        .map_err(read_failed)?;
    let mut tasks = Vec::with_capacity(LIMIT as usize);
    for row in active.into_iter().chain(recent) {
        let preview = unit::Entity::find()
            .select_only()
            .columns([unit::Column::Index, unit::Column::MediaId])
            .filter(unit::Column::RunId.eq(&row.id))
            .filter(unit::Column::Status.eq("done"))
            .filter(unit::Column::MediaId.is_not_null())
            .order_by_asc(unit::Column::Index)
            .into_tuple::<(i32, String)>()
            .all(&tx)
            .await
            .map_err(read_failed)?
            .into_iter()
            .find(|(_, media_id)| state.media_path(media_id).is_some());
        tasks.push(ChapterAudioTaskView {
            run: run_view(&tx, state, &row).await?,
            preview_unit_index: preview
                .map(|(index, _)| u32::try_from(index).map_err(|_| ChapterAudioError::InvalidData))
                .transpose()?,
        });
    }
    tx.commit().await.map_err(read_failed)?;
    Ok(tasks)
}

pub(crate) async fn units(
    db: &impl ConnectionTrait,
    run_id: &str,
) -> Result<Vec<unit::Model>, ChapterAudioError> {
    unit::Entity::find()
        .filter(unit::Column::RunId.eq(run_id))
        .order_by_asc(unit::Column::Index)
        .all(db)
        .await
        .map_err(read_failed)
}

/// 预检用的重做范围：只读，不建立任务、不复制文件。
/// 来源不存在、不属于本章或执行配置与当前计划不一致时不报告范围。
pub(crate) async fn redo_preview(
    db: &impl ConnectionTrait,
    state: &ChapterAudioState,
    plan: &Plan,
    project_id: &str,
    chapter_id: &str,
    source_id: &str,
) -> Result<Option<ChapterAudioRedo>, ChapterAudioError> {
    let source = match find(db, source_id).await {
        Ok(source) => source,
        Err(ChapterAudioError::NotFound) => return Ok(None),
        Err(error) => return Err(error),
    };
    if source.project_id != project_id
        || source.chapter_id != chapter_id
        || ChapterAudioStatus::parse(&source.status).is_some_and(ChapterAudioStatus::active)
        || !same_inputs(&source, plan)
    {
        return Ok(None);
    }
    let units = units(db, &source.id).await?;
    Ok(Some(
        redo_scope(&source, &units, plan, |unit| state.readable_unit(unit)).summary(),
    ))
}

/// 单事务写入任务与全部单元；全局单活动任务由部分唯一索引兜底。
pub(crate) async fn insert(
    db: &DatabaseConnection,
    run_id: &str,
    project_id: &str,
    chapter_id: &str,
    plan: &Plan,
    source_check: SourceCheck,
) -> Result<run::Model, ChapterAudioError> {
    write_run(
        db,
        None,
        Draft {
            run_id,
            project_id,
            chapter_id,
            plan,
            kind: ChapterAudioKind::Generation,
            parent: None,
            pauses: Vec::new(),
            dropped_pauses: 0,
            redo_indexes: Vec::new(),
            staged: &[],
            source_check,
        },
    )
    .await
}

/// 沿用单元：计划下标、为派生任务签发的产物身份、时长。
type Staged = (usize, String, f64);

/// 建立派生任务的输入。
pub(crate) struct Derivation<'a> {
    pub run_id: &'a str,
    pub project_id: &'a str,
    pub chapter_id: &'a str,
    pub plan: &'a Plan,
    pub parent: &'a run::Model,
    pub kind: ChapterAudioKind,
    pub source_check: SourceCheck,
}

/// 建立派生任务：沿用单元先落为派生目录内的独立副本，再与任务、单元和继承的停顿同事务提交。
pub(crate) async fn derive(
    db: &DatabaseConnection,
    state: &ChapterAudioState,
    input: Derivation<'_>,
    scope: &RedoScope,
) -> Result<run::Model, ChapterAudioError> {
    let Derivation {
        run_id,
        project_id,
        chapter_id,
        plan,
        parent,
        kind,
        source_check,
    } = input;
    let source_units = units(db, &parent.id).await?;
    let (pauses, dropped_pauses) = super::arrangement::inherit(
        &super::arrangement::saved_pauses(db, &parent.id).await?,
        &source_units,
        plan,
    );
    let staged = stage_inherited(state, run_id, &scope.inherited)?;
    let inherited_audio = staged.len();
    let result = write_run(
        db,
        Some(state),
        Draft {
            run_id,
            project_id,
            chapter_id,
            plan,
            // 没有沿用到音频就不是重做；重录始终记录来源。
            kind: if inherited_audio == 0 && kind == ChapterAudioKind::Redo {
                ChapterAudioKind::Generation
            } else {
                kind
            },
            parent: (inherited_audio > 0 || kind == ChapterAudioKind::Retake).then_some(parent),
            pauses,
            dropped_pauses,
            redo_indexes: scope.redo_indexes.clone(),
            staged: &staged,
            source_check,
        },
    )
    .await;
    if matches!(result, Err(ChapterAudioError::Conflict)) && !staged.is_empty() {
        // The validation failure rolled back before commit. This directory
        // belongs to this attempt and can be removed without touching its parent.
        discard_inherited(state, run_id);
    }
    result
}

/// 沿用单元先落为派生任务目录内的独立副本（同卷硬链接，失败回退复制）；
/// 记录提交后才登记为可播放身份。空白单元没有音频，不在此列。
fn stage_inherited(
    state: &ChapterAudioState,
    run_id: &str,
    inherited: &[(usize, unit::Model)],
) -> Result<Vec<Staged>, ChapterAudioError> {
    let mut audio = inherited
        .iter()
        .filter(|(_, source)| source.status == "done")
        .peekable();
    if audio.peek().is_none() {
        return Ok(Vec::new());
    }
    let dir = state.run_dir(run_id);
    std::fs::create_dir_all(&state.root).map_err(|_| ChapterAudioError::WriteFailed)?;
    std::fs::create_dir(&dir).map_err(|_| ChapterAudioError::WriteFailed)?;
    let staged: Result<Vec<_>, _> = audio
        .map(|(index, source)| {
            let source_index =
                u32::try_from(source.index).map_err(|_| ChapterAudioError::InvalidData)?;
            let from = state.unit_path(&source.run_id, source_index);
            let to = state.unit_path(run_id, *index as u32);
            if std::fs::hard_link(&from, &to).is_err() {
                let staged = tempfile::NamedTempFile::new_in(&dir)
                    .map_err(|_| ChapterAudioError::WriteFailed)?;
                std::fs::copy(&from, staged.path()).map_err(|_| ChapterAudioError::WriteFailed)?;
                staged
                    .as_file()
                    .sync_all()
                    .map_err(|_| ChapterAudioError::WriteFailed)?;
                staged
                    .persist(&to)
                    .map_err(|_| ChapterAudioError::WriteFailed)?;
            }
            Ok((*index, media_id(), source.duration_ms.unwrap_or_default()))
        })
        .collect();
    if staged.is_err() {
        discard_inherited(state, run_id);
    }
    staged
}

fn discard_inherited(state: &ChapterAudioState, run_id: &str) {
    if let Err(error) = std::fs::remove_dir_all(state.run_dir(run_id))
        && error.kind() != std::io::ErrorKind::NotFound
    {
        tracing::warn!(run_id, kind = ?error.kind(), "chapter audio staging cleanup failed");
    }
}

pub(super) fn media_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// 新任务的完整写入内容：整章生成没有沿用；派生任务带沿用的音频与继承的停顿。
struct Draft<'a> {
    run_id: &'a str,
    project_id: &'a str,
    chapter_id: &'a str,
    plan: &'a Plan,
    kind: ChapterAudioKind,
    parent: Option<&'a run::Model>,
    pauses: Vec<super::arrangement::Pause>,
    dropped_pauses: u32,
    /// 实际重新合成的单元下标。
    redo_indexes: Vec<u32>,
    staged: &'a [Staged],
    source_check: SourceCheck,
}

#[derive(Clone, Copy)]
pub(crate) enum SourceCheck {
    Current,
    #[cfg(test)]
    Fixture,
}

async fn admission_source(
    tx: &sea_orm::DatabaseTransaction,
    project_id: &str,
    chapter_id: &str,
    run_id: &str,
) -> Result<SourceBinding, ChapterAudioError> {
    crate::chapter_analysis::analysis_binding(tx, project_id, chapter_id)
        .await
        .map_err(|error| match error {
            crate::chapter_analysis::AnalysisError::NotFound => {
                tracing::info!(
                    event = "chapter_audio_admission_conflict",
                    project_id,
                    chapter_id,
                    run_id,
                    reason = "chapter_missing",
                );
                ChapterAudioError::Conflict
            }
            other => other.into(),
        })
}

async fn analysis_matches(
    tx: &sea_orm::DatabaseTransaction,
    project_id: &str,
    chapter_id: &str,
    frozen_version: Option<&str>,
) -> Result<bool, ChapterAudioError> {
    let Some(version) = frozen_version else {
        return Ok(true);
    };
    let state = crate::chapter_analysis::analysis_state(tx, project_id, chapter_id).await?;
    Ok(state.is_some_and(|state| state.current_version_id == version))
}

async fn write_run(
    db: &DatabaseConnection,
    state: Option<&ChapterAudioState>,
    draft: Draft<'_>,
) -> Result<run::Model, ChapterAudioError> {
    let Draft {
        run_id,
        project_id,
        chapter_id,
        plan,
        kind,
        parent,
        pauses,
        dropped_pauses,
        redo_indexes,
        staged,
        source_check,
    } = draft;
    let count = |value: usize| i32::try_from(value).map_err(|_| ChapterAudioError::InvalidData);
    let inherited = count(staged.len())?;
    let transaction = db.begin().await.map_err(write_failed)?;
    let models = plan.models();
    let row = run::ActiveModel {
        id: Set(run_id.to_owned()),
        project_id: Set(project_id.to_owned()),
        chapter_id: Set(chapter_id.to_owned()),
        analysis_version_id: Set(plan.version_id.clone()),
        mode: Set(plan.mode().as_str().into()),
        source_id: Set(plan.source_id.clone()),
        source_sha256: Set(plan.source_sha256.clone()),
        backend: Set(plan.backend.clone()),
        model: Set(plan.model.clone()),
        device: Set(plan.device.as_str().into()),
        models: Set(plan
            .units
            .iter()
            .any(|unit| unit.config.is_some())
            .then(|| serde_json::to_string(&models))
            .transpose()
            .map_err(|_| ChapterAudioError::InvalidData)?),
        text_semantics: Set(plan.text_semantics.clone()),
        status: Set("queued".into()),
        stage: Set("queued".into()),
        unit_count: Set(count(plan.units.len())?),
        completed_units: Set(inherited),
        revision: Set(0),
        current_index: Set(None),
        failed_index: Set(None),
        error: Set(None),
        error_detail: Set(None),
        final_media_id: Set(None),
        final_duration_ms: Set(None),
        created_at: Set(crate::timestamp::unix_seconds()),
        finished_at: Set(None),
        parent_run_id: Set(parent.map(|parent| parent.id.clone())),
        inherited_units: Set(inherited),
        dropped_pauses: Set(
            i32::try_from(dropped_pauses).map_err(|_| ChapterAudioError::InvalidData)?
        ),
        kind: Set(kind.as_str().into()),
        adoption: Set(ChapterAudioAdoption::None.as_str().into()),
        redo_indexes: Set(
            serde_json::to_string(&redo_indexes).map_err(|_| ChapterAudioError::InvalidData)?
        ),
    }
    .insert(&transaction)
    .await
    .map_err(|_| ChapterAudioError::Busy)?;
    // The insert takes the SQLite writer lock before we re-read the chapter.
    // A stale plan rolls back this row before its units are written.
    if matches!(source_check, SourceCheck::Current)
        && (!plan
            .matches_source(&admission_source(&transaction, project_id, chapter_id, run_id).await?)
            || !analysis_matches(
                &transaction,
                project_id,
                chapter_id,
                plan.version_id.as_deref(),
            )
            .await?)
    {
        tracing::info!(
            event = "chapter_audio_admission_conflict",
            project_id,
            chapter_id,
            run_id,
            reason = "source_or_analysis_changed",
            kind = kind.as_str(),
        );
        return Err(ChapterAudioError::Conflict);
    }
    for (index, planned) in plan.units.iter().enumerate() {
        let (target_kind, character_id) = planned.target.columns();
        let inherited = staged.iter().find(|(at, _, _)| *at == index);
        unit::ActiveModel {
            id: Set(uuid::Uuid::new_v4().to_string()),
            run_id: Set(run_id.to_owned()),
            index: Set(index as i32),
            segment_id: Set(planned.segment_id.clone()),
            range_start: Set(planned.range.start as i32),
            range_end: Set(planned.range.end as i32),
            line: Set(planned.line as i32),
            target_kind: Set(target_kind.to_owned()),
            character_id: Set(character_id.to_owned()),
            voice: Set(planned.voice.clone()),
            config: Set(planned
                .config
                .as_ref()
                .map(serde_json::to_string)
                .transpose()
                .map_err(|_| ChapterAudioError::InvalidData)?),
            status: Set(if inherited.is_some() {
                "done"
            } else if planned.empty {
                "empty"
            } else {
                "pending"
            }
            .into()),
            media_id: Set(inherited.map(|(_, media, _)| media.clone())),
            duration_ms: Set(inherited.map(|(_, _, duration)| *duration)),
            error: Set(None),
            error_detail: Set(None),
        }
        .insert(&transaction)
        .await
        .map_err(write_failed)?;
    }
    // 继承的停顿是派生任务的起始编排（修订 1），不是用户的编辑，不可撤销。
    if !pauses.is_empty() {
        arrangement::ActiveModel {
            id: Set(run_id.to_owned()),
            revision: Set(1),
            content: Set(super::arrangement::encode(&pauses)?),
            previous_content: Set(None),
        }
        .insert(&transaction)
        .await
        .map_err(write_failed)?;
    }
    transaction.commit().await.map_err(write_failed)?;
    if let Some(state) = state {
        for (index, media, _) in staged {
            state.publish_media(media, state.unit_path(run_id, *index as u32));
        }
    }
    Ok(row)
}

/// 派生范围：沿用单元与实际需要合成的单元。
#[derive(Debug, Default)]
pub(crate) struct RedoScope {
    /// (计划下标, 沿用的来源单元)，含空白单元。
    pub inherited: Vec<(usize, unit::Model)>,
    /// 需要合成的有声单元的计划下标。
    pub redo_indexes: Vec<u32>,
}

impl RedoScope {
    pub(crate) fn summary(&self) -> ChapterAudioRedo {
        ChapterAudioRedo {
            inheritable_units: self
                .inherited
                .iter()
                .filter(|(_, unit)| unit.status == "done")
                .count() as u32,
            redo_units: self.redo_indexes.len() as u32,
            redo_indexes: self.redo_indexes.clone(),
        }
    }
}

/// Only audio from the same immutable source and production mode can be reused.
pub(crate) fn same_inputs(source: &run::Model, plan: &Plan) -> bool {
    source.mode == plan.mode().as_str()
        && source.source_id == plan.source_id
        && source.source_sha256 == plan.source_sha256
}

pub(crate) fn redo_scope(
    source: &run::Model,
    source_units: &[unit::Model],
    plan: &Plan,
    has_audio: impl Fn(&unit::Model) -> bool,
) -> RedoScope {
    let by_range: HashMap<_, _> = source_units
        .iter()
        .map(|unit| ((unit.range_start, unit.range_end), unit))
        .collect();
    let mut scope = RedoScope::default();
    for (index, planned) in plan
        .units
        .iter()
        .enumerate()
        .filter(|(_, unit)| !unit.empty)
    {
        let previous = by_range.get(&(planned.range.start as i32, planned.range.end as i32));
        match previous.copied() {
            Some(unit)
                if same_inputs(source, plan)
                    && unit.status == "done"
                    && unit.voice == planned.voice
                    && super::plan::UnitConfig::stored(source, unit).as_ref()
                        == Some(&plan.config(planned))
                    && has_audio(unit) =>
            {
                scope.inherited.push((index, unit.clone()));
            }
            _ => scope.redo_indexes.push(index as u32),
        }
    }
    scope
}

/// 重录范围：指定的有声单元重新合成，其余有声单元全部沿用。
pub(crate) fn retake_scope(
    source_units: &[unit::Model],
    units: &[u32],
) -> Result<RedoScope, ChapterAudioError> {
    let mut scope = RedoScope::default();
    for (index, unit) in source_units.iter().enumerate() {
        if unit.status != "done" {
            continue;
        }
        if units.contains(&(index as u32)) {
            scope.redo_indexes.push(index as u32);
        } else {
            scope.inherited.push((index, unit.clone()));
        }
    }
    if scope.redo_indexes.is_empty()
        || units
            .iter()
            .any(|index| !scope.redo_indexes.contains(index))
    {
        return Err(ChapterAudioError::InvalidData);
    }
    Ok(scope)
}

pub(crate) async fn set_stage(
    db: &impl ConnectionTrait,
    run_id: &str,
    status: ChapterAudioStatus,
    stage: &str,
) -> Result<run::Model, ChapterAudioError> {
    run::Entity::update_many()
        .col_expr(
            run::Column::Status,
            sea_orm::sea_query::Expr::val(status_name(status)),
        )
        .col_expr(run::Column::Stage, sea_orm::sea_query::Expr::val(stage))
        .col_expr(
            run::Column::CurrentIndex,
            sea_orm::sea_query::Expr::val(None::<i32>),
        )
        .col_expr(
            run::Column::Revision,
            sea_orm::sea_query::Expr::col(run::Column::Revision).add(1),
        )
        .filter(run::Column::Id.eq(run_id))
        .filter(run::Column::Status.is_in(["queued", "running"]))
        .exec(db)
        .await
        .map_err(write_failed)?;
    find(db, run_id).await
}

/// 单元完成：产物引用、时长与任务计数同事务提交。`media` 为空表示空白单元。
pub(crate) async fn complete_unit(
    db: &DatabaseConnection,
    run_id: &str,
    unit_id: &str,
    media: Option<(&str, f64)>,
) -> Result<run::Model, ChapterAudioError> {
    let transaction = db.begin().await.map_err(write_failed)?;
    transaction
        .execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE chapter_audio_runs SET id = id WHERE id = ?",
            [run_id.into()],
        ))
        .await
        .map_err(write_failed)?;
    if let Some((media_id, duration_ms)) = media {
        let mut row = unit::Entity::find_by_id(unit_id)
            .one(&transaction)
            .await
            .map_err(read_failed)?
            .ok_or(ChapterAudioError::NotFound)?
            .into_active_model();
        row.status = Set("done".into());
        row.media_id = Set(Some(media_id.to_owned()));
        row.duration_ms = Set(Some(duration_ms));
        row.update(&transaction).await.map_err(write_failed)?;
    }
    let current = find(&transaction, run_id).await?;
    let completed = current.completed_units + 1;
    let revision = current
        .revision
        .checked_add(1)
        .ok_or(ChapterAudioError::InvalidData)?;
    let mut row = current.into_active_model();
    row.revision = Set(revision);
    row.current_index = Set(None);
    row.completed_units = Set(completed);
    let updated = row.update(&transaction).await.map_err(write_failed)?;
    transaction.commit().await.map_err(write_failed)?;
    Ok(updated)
}

/// 终态提交。失败时可同时记录失败单元与诊断详情；已完成单元与产物保持不变。
pub(crate) struct Finish<'a> {
    pub status: ChapterAudioStatus,
    pub error: Option<&'a str>,
    /// 引擎/IO 的原始错误（已截断），仅用于诊断，不进入界面文案。
    pub detail: Option<String>,
    pub failed: Option<(&'a str, u32)>,
    pub product: Option<(&'a str, f64)>,
    /// 终态时已定单元（done + empty）的精确计数；None 表示保持现状。
    pub settled: Option<u32>,
}

pub(crate) async fn finish(
    db: &DatabaseConnection,
    run_id: &str,
    finish: Finish<'_>,
) -> Result<run::Model, ChapterAudioError> {
    let transaction = db.begin().await.map_err(write_failed)?;
    // 先取得 SQLite 写锁，再读取状态，避免并发取消时读事务升级失败。
    transaction
        .execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE chapter_audio_runs SET stage = stage WHERE id = ?",
            [run_id.into()],
        ))
        .await
        .map_err(write_failed)?;
    if let Some((unit_id, _)) = finish.failed {
        let mut row = unit::Entity::find_by_id(unit_id)
            .one(&transaction)
            .await
            .map_err(read_failed)?
            .ok_or(ChapterAudioError::NotFound)?
            .into_active_model();
        row.status = Set("failed".into());
        row.error = Set(finish.error.map(str::to_owned));
        row.error_detail = Set(finish.detail.clone());
        row.update(&transaction).await.map_err(write_failed)?;
    }
    let current = find(&transaction, run_id).await?;
    // 取消在最后一次检查与终态提交之间到达时，不能将它覆盖为成功。
    let status = if current.status == "cancelling" && finish.status == ChapterAudioStatus::Succeeded
    {
        ChapterAudioStatus::Cancelled
    } else {
        finish.status
    };
    let revision = current.revision + 1;
    // 重录的结果等待用户决定；整章生成与局部重做成功即成为当前采用版本。
    let adoption = if status != ChapterAudioStatus::Succeeded {
        None
    } else if ChapterAudioKind::parse(&current.kind)? == ChapterAudioKind::Retake {
        Some(ChapterAudioAdoption::Pending)
    } else if super::arrangement::valid(&transaction, &current).await? {
        // 生成期间可能修改了归属或绑定。校验与采用共用写事务。
        supersede_adopted(&transaction, &current).await?;
        Some(ChapterAudioAdoption::Adopted)
    } else {
        None
    };
    let mut row = current.into_active_model();
    if let Some(adoption) = adoption {
        row.adoption = Set(adoption.as_str().into());
    }
    row.revision = Set(revision);
    row.current_index = Set(None);
    row.status = Set(status_name(status).into());
    row.stage = Set("finished".into());
    row.error = Set(finish.error.map(str::to_owned));
    row.error_detail = Set(finish.detail.clone());
    row.failed_index = Set(finish.failed.map(|(_, index)| index as i32));
    row.finished_at = Set(Some(crate::timestamp::unix_seconds()));
    if let Some(settled) = finish.settled {
        row.completed_units = Set(settled as i32);
    }
    if status == ChapterAudioStatus::Succeeded
        && let Some((media_id, duration_ms)) = finish.product
    {
        row.final_media_id = Set(Some(media_id.to_owned()));
        row.final_duration_ms = Set(Some(duration_ms));
    }
    let updated = row.update(&transaction).await.map_err(write_failed)?;
    transaction.commit().await.map_err(write_failed)?;
    tracing::info!(
        event = "chapter_audio_finished",
        run_id,
        status = status_name(status),
        units = updated.unit_count,
        completed = updated.completed_units,
        failed_index = updated.failed_index,
        error_code = updated.error.as_deref(),
    );
    Ok(updated)
}

/// 取消意图先持久化；终态任务原样返回（幂等）。
pub(crate) async fn request_cancel(
    db: &impl ConnectionTrait,
    run_id: &str,
) -> Result<run::Model, ChapterAudioError> {
    run::Entity::update_many()
        .col_expr(
            run::Column::Status,
            sea_orm::sea_query::Expr::val("cancelling"),
        )
        .col_expr(
            run::Column::Revision,
            sea_orm::sea_query::Expr::col(run::Column::Revision).add(1),
        )
        .filter(run::Column::Id.eq(run_id))
        .filter(run::Column::Status.is_in(["queued", "running"]))
        .exec(db)
        .await
        .map_err(write_failed)?;
    find(db, run_id).await
}

fn status_name(status: ChapterAudioStatus) -> &'static str {
    match status {
        ChapterAudioStatus::Queued => "queued",
        ChapterAudioStatus::Running => "running",
        ChapterAudioStatus::Cancelling => "cancelling",
        ChapterAudioStatus::Cancelled => "cancelled",
        ChapterAudioStatus::Failed => "failed",
        ChapterAudioStatus::Interrupted => "interrupted",
        ChapterAudioStatus::Succeeded => "succeeded",
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Decision<'a> {
    Adopt { sources: Option<&'a Path> },
    Reject,
}

pub(super) async fn retake_artifact(
    root: Option<&Path>,
    state: &ChapterAudioState,
    db: &impl ConnectionTrait,
    row: &run::Model,
    index: u32,
) -> Result<crate::tts_routing::Artifact, ChapterAudioError> {
    use crate::tts_routing::{Artifact, Language};
    let indexes = serde_json::from_str::<Vec<u32>>(&row.redo_indexes)
        .map_err(|_| ChapterAudioError::InvalidData)?;
    if row.kind != ChapterAudioKind::Retake.as_str()
        || row.status != "succeeded"
        || !indexes.contains(&index)
    {
        return Err(ChapterAudioError::InvalidData);
    }
    let unit = units(db, &row.id)
        .await?
        .into_iter()
        .find(|unit| {
            u32::try_from(unit.index) == Ok(index)
                && unit.status == "done"
                && state.readable_unit(unit)
        })
        .ok_or(ChapterAudioError::NotFound)?;
    let config =
        super::plan::UnitConfig::stored(row, &unit).ok_or(ChapterAudioError::InvalidData)?;
    let language = if let Some(root) = root {
        let root = root.to_owned();
        let digest = row.source_sha256.clone();
        let range = (unit.range_start as u32, unit.range_end as u32);
        tauri::async_runtime::spawn_blocking(move || {
            crate::project::source_asset_prefixes(&root, &digest, &[range], 80)
                .map_or(Language::Unknown, |parts| Language::of(&parts.concat()))
        })
        .await
        .unwrap_or_default()
    } else {
        Language::Unknown
    };
    let target = if unit.character_id.is_empty() {
        unit.target_kind
    } else {
        format!("{}:{}", unit.target_kind, unit.character_id)
    };
    Ok(Artifact {
        id: format!("retake:{}", unit.id),
        project: row.project_id.clone(),
        target,
        language,
        backend: config.backend,
        model: config.model,
        revision: config.text_semantics,
        voice: unit.voice,
    })
}

/// 在同一事务内让旧版让位，部分唯一索引约束当前采用指针。
async fn supersede_adopted(
    db: &impl ConnectionTrait,
    current: &run::Model,
) -> Result<(), ChapterAudioError> {
    run::Entity::update_many()
        .col_expr(
            run::Column::Adoption,
            sea_orm::sea_query::Expr::val(ChapterAudioAdoption::None.as_str()),
        )
        .filter(run::Column::ProjectId.eq(&current.project_id))
        .filter(run::Column::ChapterId.eq(&current.chapter_id))
        .filter(run::Column::Mode.eq(&current.mode))
        .filter(run::Column::Adoption.eq(ChapterAudioAdoption::Adopted.as_str()))
        .filter(run::Column::Id.ne(&current.id))
        .col_expr(
            run::Column::Revision,
            sea_orm::sea_query::Expr::col(run::Column::Revision).add(1),
        )
        .exec(db)
        .await
        .map_err(write_failed)?;
    Ok(())
}

/// 采用或放弃。命令回执保证幂等；采用在同一事务内让原当前采用版本让位，
/// 任何决定都不删除或改写其他版本的音频与停顿。
pub(crate) async fn decide(
    db: &DatabaseConnection,
    state: &ChapterAudioState,
    project_id: &str,
    run_id: &str,
    operation_id: &str,
    decision: Decision<'_>,
) -> Result<run::Model, ChapterAudioError> {
    if operation_id.is_empty() || operation_id.len() > 128 {
        return Err(ChapterAudioError::InvalidData);
    }
    let operation = match decision {
        Decision::Adopt { .. } => "chapter_audio_adopt",
        Decision::Reject => "chapter_audio_reject",
    };
    let request = crate::project::hash(format!("{operation}:{project_id}:{run_id}").as_bytes());
    let tx = db.begin().await.map_err(write_failed)?;
    tx.execute_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE chapter_audio_runs SET id = id WHERE id = ?",
        [run_id.into()],
    ))
    .await
    .map_err(write_failed)?;
    let row = find(&tx, run_id).await?;
    if row.project_id != project_id {
        return Err(ChapterAudioError::NotFound);
    }
    if let Some(saved) = receipt::Entity::find_by_id(operation_id)
        .one(&tx)
        .await
        .map_err(read_failed)?
    {
        if saved.operation != operation || saved.request_hash != request {
            return Err(ChapterAudioError::Conflict);
        }
        // 重放已提交的决定：返回当前事实，不重复提交。
        return Ok(row);
    }
    let current = ChapterAudioAdoption::parse(&row.adoption)?;
    let next = match decision {
        Decision::Adopt { .. } if current == ChapterAudioAdoption::Adopted => current,
        Decision::Adopt { .. } if current == ChapterAudioAdoption::Rejected => {
            return Err(ChapterAudioError::Conflict);
        }
        Decision::Adopt { sources } => {
            // 只采用完整、与当前归属和声音一致的版本。
            if row.status != "succeeded" || !complete(&tx, state, &row).await? {
                return Err(ChapterAudioError::Conflict);
            }
            if !super::arrangement::valid(&tx, &row).await? {
                return Err(ChapterAudioError::Conflict);
            }
            supersede_adopted(&tx, &row).await?;
            if row.kind == ChapterAudioKind::Retake.as_str()
                && let [index] = serde_json::from_str::<Vec<u32>>(&row.redo_indexes)
                    .map_err(|_| ChapterAudioError::InvalidData)?
                    .as_slice()
            {
                let artifact = retake_artifact(sources, state, &tx, &row, *index).await?;
                crate::tts_routing::adoption(&tx, &artifact)
                    .await
                    .map_err(write_failed)?;
            }
            ChapterAudioAdoption::Adopted
        }
        Decision::Reject => match current {
            ChapterAudioAdoption::Pending => ChapterAudioAdoption::Rejected,
            ChapterAudioAdoption::Rejected => current,
            _ => return Err(ChapterAudioError::Conflict),
        },
    };
    if next != current {
        tracing::info!(
            event = "chapter_audio_decided",
            run_id,
            adoption = next.as_str()
        );
        let mut model = row.clone().into_active_model();
        model.adoption = Set(next.as_str().into());
        model.revision = Set(row.revision + 1);
        model.update(&tx).await.map_err(write_failed)?;
    }
    receipt::ActiveModel {
        id: Set(operation_id.to_owned()),
        project_id: Set(project_id.to_owned()),
        operation: Set(operation.into()),
        request_hash: Set(request),
        result: Set(serde_json::json!({ "runId": run_id, "adoption": next.as_str() })),
    }
    .insert(&tx)
    .await
    .map_err(|_| ChapterAudioError::WriteFailed)?;
    tx.commit().await.map_err(write_failed)?;
    find(db, run_id).await
}

/// 仅统计已产出音频的单元；续跑计数从这里重启，空白单元经过时再计入。
async fn done_units(db: &impl ConnectionTrait, run_id: &str) -> Result<u32, ChapterAudioError> {
    let count = unit::Entity::find()
        .filter(unit::Column::RunId.eq(run_id))
        .filter(unit::Column::Status.eq("done"))
        .count(db)
        .await
        .map_err(read_failed)?;
    u32::try_from(count).map_err(|_| ChapterAudioError::InvalidData)
}

/// 冻结输入与单元计划是否与当前计划完全一致；不看任务状态。
pub(crate) fn plan_matches(row: &run::Model, plan: &Plan, units: &[unit::Model]) -> bool {
    row.mode == plan.mode().as_str()
        && row.analysis_version_id == plan.version_id
        && row.source_id == plan.source_id
        && row.source_sha256 == plan.source_sha256
        && units.len() == plan.units.len()
        && units.iter().zip(&plan.units).all(|(unit, planned)| {
            unit.range_start == planned.range.start as i32
                && unit.range_end == planned.range.end as i32
                && unit.voice == planned.voice
                && unit.target_kind == planned.target.columns().0
                && unit.character_id == planned.target.columns().1
                && (unit.status == "empty") == planned.empty
                && (planned.empty
                    || super::plan::UnitConfig::stored(row, unit).as_ref()
                        == Some(&plan.config(planned)))
        })
}

/// 终态任务是否可以续跑：冻结输入与单元计划必须与当前计划完全一致。
pub(crate) fn resumable(row: &run::Model, plan: &Plan, units: &[unit::Model]) -> bool {
    let status = ChapterAudioStatus::parse(&row.status);
    !status.is_some_and(ChapterAudioStatus::active)
        && status.is_some()
        && status != Some(ChapterAudioStatus::Succeeded)
        && plan_matches(row, plan, units)
}

/// 续跑：失败/未做单元回到待合成，已完成单元与音频原样保留；
/// 计数回到“仅已完成”，空白单元在再次经过时计入。
pub(crate) async fn resume(
    db: &DatabaseConnection,
    run_id: &str,
    source_check: SourceCheck,
) -> Result<run::Model, ChapterAudioError> {
    let transaction = db.begin().await.map_err(write_failed)?;
    transaction
        .execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE chapter_audio_runs SET id = id WHERE id = ?",
            [run_id.into()],
        ))
        .await
        .map_err(write_failed)?;
    let current = find(&transaction, run_id).await?;
    if ChapterAudioStatus::parse(&current.status).is_some_and(ChapterAudioStatus::active) {
        return Err(ChapterAudioError::Busy);
    }
    if matches!(source_check, SourceCheck::Current) {
        let project_id = &current.project_id;
        let chapter_id = &current.chapter_id;
        let source = admission_source(&transaction, project_id, chapter_id, run_id).await?;
        if !covers_source(&current, &units(&transaction, run_id).await?, &source)
            || !analysis_matches(
                &transaction,
                project_id,
                chapter_id,
                current.analysis_version_id.as_deref(),
            )
            .await?
        {
            tracing::info!(
                event = "chapter_audio_admission_conflict",
                project_id,
                chapter_id,
                run_id,
                reason = "source_or_analysis_changed",
                kind = "resume",
            );
            return Err(ChapterAudioError::Conflict);
        }
    }
    unit::Entity::update_many()
        .col_expr(
            unit::Column::Status,
            sea_orm::sea_query::Expr::val("pending"),
        )
        .col_expr(
            unit::Column::Error,
            sea_orm::sea_query::Expr::val(None::<String>),
        )
        .col_expr(
            unit::Column::ErrorDetail,
            sea_orm::sea_query::Expr::val(None::<String>),
        )
        .filter(unit::Column::RunId.eq(run_id))
        .filter(unit::Column::Status.eq("failed"))
        .exec(&transaction)
        .await
        .map_err(write_failed)?;
    let done = done_units(&transaction, run_id).await?;
    let revision = current.revision + 1;
    let mut row = current.into_active_model();
    row.revision = Set(revision);
    row.current_index = Set(None);
    row.status = Set("queued".into());
    row.stage = Set("queued".into());
    row.completed_units = Set(done as i32);
    row.failed_index = Set(None);
    row.error = Set(None);
    row.error_detail = Set(None);
    row.finished_at = Set(None);
    let updated = row.update(&transaction).await.map_err(write_failed)?;
    transaction.commit().await.map_err(write_failed)?;
    tracing::info!(
        event = "chapter_audio_resumed",
        run_id,
        kept_done_units = done
    );
    Ok(updated)
}

pub(crate) async fn run_view(
    db: &impl ConnectionTrait,
    state: &ChapterAudioState,
    row: &run::Model,
) -> Result<ChapterAudioRunView, ChapterAudioError> {
    let chapter_title = chapter::Entity::find_by_id(&row.chapter_id)
        .one(db)
        .await
        .map_err(read_failed)?
        .map(|c| c.title)
        .unwrap_or_default();
    let count = |value: i32| u32::try_from(value).map_err(|_| ChapterAudioError::InvalidData);
    let models: Vec<ChapterAudioModel> = match &row.models {
        Some(value) => serde_json::from_str(value).map_err(|_| ChapterAudioError::InvalidData)?,
        None => vec![ChapterAudioModel {
            backend: row.backend.clone(),
            model: row.model.clone(),
            device: row.device.clone(),
        }],
    };
    let single = models.first().filter(|_| models.len() == 1);
    let device = models
        .first()
        .filter(|first| models.iter().all(|model| model.device == first.device));
    Ok(ChapterAudioRunView {
        id: row.id.clone(),
        project_id: row.project_id.clone(),
        chapter_id: row.chapter_id.clone(),
        chapter_title,
        status: ChapterAudioStatus::parse(&row.status).ok_or(ChapterAudioError::InvalidData)?,
        stage: row.stage.clone(),
        backend: single
            .map(|model| model.backend.clone())
            .unwrap_or_default(),
        model: single.map(|model| model.model.clone()).unwrap_or_default(),
        device: device.map(|model| model.device.clone()).unwrap_or_default(),
        models,
        mode: ChapterAudioMode::parse(&row.mode)?,
        analysis_version_id: row.analysis_version_id.clone(),
        unit_count: count(row.unit_count)?,
        completed_units: count(row.completed_units)?,
        revision: count(row.revision)?,
        current_index: row.current_index.map(count).transpose()?,
        failed_index: row.failed_index.map(count).transpose()?,
        error: row.error.clone(),
        // 产物文件缺失时不暴露可播放身份。
        final_media_id: row
            .final_media_id
            .clone()
            .filter(|id| state.media_path(id).is_some()),
        final_duration_ms: row.final_duration_ms,
        created_at: row.created_at.clone(),
        finished_at: row.finished_at.clone(),
        kind: ChapterAudioKind::parse(&row.kind)?,
        adoption: ChapterAudioAdoption::parse(&row.adoption)?,
        parent_run_id: row.parent_run_id.clone(),
        inherited_units: count(row.inherited_units)?,
        dropped_pauses: count(row.dropped_pauses)?,
        redo_indexes: serde_json::from_str(&row.redo_indexes)
            .map_err(|_| ChapterAudioError::InvalidData)?,
    })
}

pub(crate) async fn status_view(
    db: &impl ConnectionTrait,
    state: &ChapterAudioState,
    row: &run::Model,
) -> Result<ChapterAudioStatusView, ChapterAudioError> {
    let names: HashMap<String, String> =
        crate::chapter_analysis::analysis_characters(db, &row.project_id)
            .await?
            .into_iter()
            .map(|c| (c.id, c.display_name))
            .collect();
    let group_names: HashMap<_, _> = if let Some(id) = &row.analysis_version_id {
        crate::chapter_analysis::analysis_version(db, &row.project_id, id)
            .await
            .ok()
            .into_iter()
            .flat_map(|version| version.segments)
            .filter_map(|segment| match segment.attribution {
                crate::chapter_analysis::Attribution::Group { group, .. } => {
                    Some((group.id, group.name))
                }
                _ => None,
            })
            .collect()
    } else {
        HashMap::new()
    };
    let units = units(db, &row.id)
        .await?
        .into_iter()
        .map(|u| {
            let number =
                |value: i32| u32::try_from(value).map_err(|_| ChapterAudioError::InvalidData);
            let character_id = (u.target_kind == "character" && !u.character_id.is_empty())
                .then(|| u.character_id.clone());
            let name = if u.target_kind.starts_with("group_") {
                group_names.get(&u.character_id).cloned()
            } else {
                character_id.as_ref().and_then(|id| names.get(id).cloned())
            };
            let model = (u.status != "empty")
                .then(|| super::plan::UnitConfig::stored(row, &u).map(|config| config.model_view()))
                .flatten();
            Ok(ChapterAudioUnitView {
                index: number(u.index)?,
                range: ByteRange {
                    start: number(u.range_start)?,
                    end: number(u.range_end)?,
                },
                line: number(u.line)?,
                segment_id: u.segment_id,
                target_kind: u.target_kind,
                character_name: name,
                character_id,
                voice: u.voice,
                model,
                status: ChapterAudioUnitStatus::parse(&u.status),
                media_id: u.media_id.filter(|id| state.media_path(id).is_some()),
                duration_ms: u.duration_ms,
            })
        })
        .collect::<Result<_, ChapterAudioError>>()?;
    Ok(ChapterAudioStatusView {
        run: run_view(db, state, row).await?,
        units,
        arrangement: super::arrangement::read(db, row).await?,
    })
}

pub(crate) fn sources_root(app_data: &Path) -> PathBuf {
    app_data.join("project-sources")
}

/// 发布实际执行位置；取消后不再开始新单元。
pub(crate) async fn begin_unit(
    db: &impl ConnectionTrait,
    run_id: &str,
    index: u32,
    stage: &str,
) -> Result<run::Model, ChapterAudioError> {
    db.execute_raw(Statement::from_sql_and_values(DbBackend::Sqlite,
        "UPDATE chapter_audio_runs SET current_index = ?, stage = ?, revision = revision + 1 WHERE id = ? AND status = 'running'",
        [(index as i32).into(), stage.into(), run_id.into()])).await.map_err(write_failed)?;
    find(db, run_id).await
}

#[cfg(test)]
mod tests {
    //! 存储测试：单活动任务约束、单元计数、取消意图与启动恢复。
    use super::*;
    use crate::chapter_audio::plan::{PlannedUnit, SynthesisDevice};
    use crate::voice_binding::BindingTarget;
    use sea_orm::{DbBackend, Statement};

    async fn db() -> (tempfile::TempDir, DatabaseConnection) {
        let root = tempfile::tempdir().unwrap();
        let db = crate::database::open(&root.path().join("test.sqlite3"))
            .await
            .unwrap();
        for sql in [
            "INSERT INTO projects VALUES ('p', 'Title', '', 1, 'importing', '1', '1')",
            "INSERT INTO sources VALUES ('s', 'p', 0, 'novel.txt', 'utf-8', 'raw', 'raw', 1, 'sha', 'sha', 1)",
        ] {
            db.execute_raw(Statement::from_string(DbBackend::Sqlite, sql))
                .await
                .unwrap();
        }
        db.execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT INTO chapters VALUES ('c', 'p', 's', NULL, '第一章', 0, 20, 0, 0, '[]')",
        ))
        .await
        .unwrap();
        (root, db)
    }

    fn plan(units: usize) -> Plan {
        Plan {
            version_id: Some("v1".into()),
            source_id: "s".into(),
            text_semantics: "test-model:test-text".into(),
            source_sha256: "sha".into(),
            backend: "kokoro".into(),
            model: "1.1-zh-g2pw".into(),
            device: crate::chapter_audio::plan::SynthesisDevice::Cpu,
            units: (0..units)
                .map(|i| PlannedUnit {
                    segment_id: format!("s{i}"),
                    range: ByteRange {
                        start: i as u32 * 3,
                        end: i as u32 * 3 + 3,
                    },
                    line: i as u32,
                    target: BindingTarget::Narrator.into(),
                    voice: "zf_001".into(),
                    config: None,
                    empty: i == 0,
                })
                .collect(),
        }
    }

    #[tokio::test]
    async fn resume_rejects_a_new_analysis_version_with_unchanged_chapter_source() {
        let (_root, db) = db().await;
        current_plan(&db, 6).await;
        insert(&db, "frozen", "p", "c", &plan(2), SourceCheck::Current)
            .await
            .unwrap();
        interrupt_active(&db).await.unwrap();
        for sql in [
            "INSERT INTO analysis_versions VALUES ('v2','p','c','v1','{}','2')",
            "UPDATE analysis_states SET current_version_id = 'v2' WHERE id = 'c'",
        ] {
            db.execute_unprepared(sql).await.unwrap();
        }
        assert_eq!(
            resume(&db, "frozen", SourceCheck::Current)
                .await
                .unwrap_err(),
            ChapterAudioError::Conflict,
        );
        assert_eq!(find(&db, "frozen").await.unwrap().status, "interrupted");
        assert_eq!(
            insert(&db, "stale", "p", "c", &plan(2), SourceCheck::Current)
                .await
                .unwrap_err(),
            ChapterAudioError::Conflict,
        );
        assert_eq!(
            find(&db, "stale").await.unwrap_err(),
            ChapterAudioError::NotFound
        );
    }

    #[tokio::test]
    async fn admission_rechecks_the_source_after_a_concurrent_directory_edit() {
        let (_guard, logs) = crate::logging::capture();
        let (root, db) = db().await;
        db.execute_unprepared("UPDATE chapters SET end = 6 WHERE id = 'c'")
            .await
            .unwrap();
        let mut frozen = plan(2);
        frozen.version_id = None;
        let writer = db.begin().await.unwrap();
        writer
            .execute_unprepared("UPDATE chapters SET end = 9 WHERE id = 'c'")
            .await
            .unwrap();
        let mut admission = Box::pin(insert(
            &db,
            "stale",
            "p",
            "c",
            &frozen,
            SourceCheck::Current,
        ));
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(50), &mut admission)
                .await
                .is_err()
        );
        writer.commit().await.unwrap();
        assert_eq!(admission.await.unwrap_err(), ChapterAudioError::Conflict);
        assert!(!any_active(&db).await.unwrap());
        let mut current = plan(3);
        current.version_id = None;
        insert(&db, "new", "p", "c", &current, SourceCheck::Current)
            .await
            .unwrap();
        let state = ChapterAudioState::new(root.path().join("audio"));
        set_stage(&db, "new", ChapterAudioStatus::Running, "generating")
            .await
            .unwrap();
        let unit_id = units(&db, "new").await.unwrap().remove(1).id;
        std::fs::create_dir_all(state.run_dir("new")).unwrap();
        std::fs::write(state.unit_path("new", 1), b"parent audio").unwrap();
        complete_unit(&db, "new", &unit_id, Some(("saved-unit", 100.0)))
            .await
            .unwrap();
        request_cancel(&db, "new").await.unwrap();
        {
            let _gate = state.starting.lock().await;
            reconcile_idle(&db, &state).await.unwrap();
        }
        db.execute_unprepared("DELETE FROM chapters WHERE id = 'c'")
            .await
            .unwrap();
        assert_eq!(
            resume(&db, "new", SourceCheck::Current).await.unwrap_err(),
            ChapterAudioError::Conflict
        );
        let parent = find(&db, "new").await.unwrap();
        assert_eq!(parent.status, "interrupted");
        let inherited = units(&db, "new").await.unwrap().remove(1);
        let scope = RedoScope {
            inherited: vec![(1, inherited)],
            redo_indexes: vec![2],
        };
        let result = derive(
            &db,
            &state,
            Derivation {
                run_id: "derived",
                project_id: "p",
                chapter_id: "c",
                plan: &current,
                parent: &parent,
                kind: ChapterAudioKind::Redo,
                source_check: SourceCheck::Current,
            },
            &scope,
        )
        .await;
        assert_eq!(result.unwrap_err(), ChapterAudioError::Conflict);
        assert!(!state.run_dir("derived").exists());
        assert_eq!(
            std::fs::read(state.unit_path("new", 1)).unwrap(),
            b"parent audio"
        );
        let logs = logs.lock().unwrap();
        let output = std::str::from_utf8(&logs).unwrap();
        assert!(output.contains("chapter_audio_admission_conflict"));
        assert!(output.contains("source_or_analysis_changed"));
        assert!(output.contains("chapter_missing"));
        assert!(output.lines().any(|line| {
            line.contains("chapter_audio_recovered_unowned_runs") && line.contains("run_id=new")
        }));
        assert!(!output.contains("parent audio"));
    }

    #[tokio::test]
    async fn a_missing_inherited_unit_discards_only_this_attempts_staging() {
        let (root, db) = db().await;
        let state = ChapterAudioState::new(root.path().join("audio"));
        insert(&db, "parent", "p", "c", &plan(3), SourceCheck::Fixture)
            .await
            .unwrap();
        std::fs::create_dir_all(state.run_dir("parent")).unwrap();
        let original = state.unit_path("parent", 1);
        std::fs::write(&original, b"parent audio").unwrap();
        let mut inherited: Vec<_> = units(&db, "parent")
            .await
            .unwrap()
            .into_iter()
            .skip(1)
            .map(|mut unit| {
                unit.status = "done".into();
                (unit.index as usize, unit)
            })
            .collect();
        assert!(matches!(
            stage_inherited(&state, "attempt", &inherited),
            Err(ChapterAudioError::WriteFailed)
        ));
        assert!(!state.run_dir("attempt").exists());
        assert_eq!(std::fs::read(original).unwrap(), b"parent audio");

        inherited.truncate(1);
        std::fs::create_dir(state.run_dir("attempt")).unwrap();
        let existing = state.unit_path("attempt", 1);
        std::fs::write(&existing, b"existing audio").unwrap();
        assert!(matches!(
            stage_inherited(&state, "attempt", &inherited),
            Err(ChapterAudioError::WriteFailed)
        ));
        assert_eq!(std::fs::read(existing).unwrap(), b"existing audio");
    }

    #[tokio::test]
    async fn abandoned_run_recovers_after_the_terminal_write_becomes_available() {
        let (root, db) = db().await;
        let state = ChapterAudioState::new(root.path().join("audio"));
        insert(&db, "r1", "p", "c", &plan(2), SourceCheck::Fixture)
            .await
            .unwrap();
        state.begin("r1");
        set_stage(&db, "r1", ChapterAudioStatus::Running, "generating")
            .await
            .unwrap();
        let units_before = units(&db, "r1").await.unwrap();
        complete_unit(&db, "r1", &units_before[1].id, Some(("saved-unit", 100.0)))
            .await
            .unwrap();
        {
            let _gate = state.starting.lock().await;
            reconcile_idle(&db, &state).await.unwrap();
            assert_eq!(find(&db, "r1").await.unwrap().status, "running");
        }

        db.execute_unprepared(
            "CREATE TRIGGER deny_terminal BEFORE UPDATE OF status ON chapter_audio_runs
             WHEN NEW.status IN ('failed','interrupted') BEGIN SELECT RAISE(ABORT, 'disk error'); END",
        )
        .await
        .unwrap();
        assert_eq!(
            finish(
                &db,
                "r1",
                Finish {
                    status: ChapterAudioStatus::Failed,
                    error: Some("write_failed"),
                    detail: None,
                    failed: None,
                    product: None,
                    settled: None,
                },
            )
            .await
            .unwrap_err(),
            ChapterAudioError::WriteFailed
        );
        state.finish("r1");
        let mut recovery = Box::pin(retry_reconcile(&db, &state, "r1"));
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(100), &mut recovery)
                .await
                .is_err()
        );
        db.execute_unprepared("DROP TRIGGER deny_terminal")
            .await
            .unwrap();
        let row = tokio::time::timeout(std::time::Duration::from_secs(5), recovery)
            .await
            .unwrap()
            .expect("recovery returns the committed terminal row");
        assert_eq!(row.status, "interrupted");
        assert_eq!(row.completed_units, 1);
        assert_eq!(
            units(&db, "r1").await.unwrap()[1].media_id.as_deref(),
            Some("saved-unit")
        );
        assert!(!any_active(&db).await.unwrap());
    }

    #[tokio::test]
    async fn only_one_active_run_exists_at_the_database_level() {
        let (_root, db) = db().await;
        insert(&db, "r1", "p", "c", &plan(2), SourceCheck::Fixture)
            .await
            .unwrap();
        // 数据库唯一索引兜底：绕过入口约束直接插入活动任务会被拒绝。
        let mut competing = find(&db, "r1").await.unwrap().into_active_model();
        competing.id = Set("r2".into());
        competing.insert(&db).await.unwrap_err();
        assert!(any_active(&db).await.unwrap());
        finish(
            &db,
            "r1",
            Finish {
                status: ChapterAudioStatus::Cancelled,
                error: None,
                detail: None,
                failed: None,
                product: None,
                settled: None,
            },
        )
        .await
        .unwrap();
        assert!(!any_active(&db).await.unwrap());
        // 终态后再启动新任务是允许的。
        insert(&db, "r3", "p", "c", &plan(1), SourceCheck::Fixture)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn unit_completion_advances_counter_atomically() {
        let (_root, db) = db().await;
        insert(&db, "r1", "p", "c", &plan(3), SourceCheck::Fixture)
            .await
            .unwrap();
        let rows = units(&db, "r1").await.unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].status, "empty");
        assert_eq!(rows[1].status, "pending");
        // 空白单元没有产物但计入完成。
        let run = complete_unit(&db, "r1", &rows[0].id, None).await.unwrap();
        assert_eq!(run.completed_units, 1);
        let run = complete_unit(&db, "r1", &rows[1].id, Some(("m1", 1250.0)))
            .await
            .unwrap();
        assert_eq!(run.completed_units, 2);
        let updated = units(&db, "r1").await.unwrap();
        assert_eq!(updated[1].status, "done");
        assert_eq!(updated[1].media_id.as_deref(), Some("m1"));
        assert_eq!(updated[1].duration_ms, Some(1250.0));
    }

    #[tokio::test]
    async fn failed_run_records_unit_and_keeps_completed_audio() {
        let (_root, db) = db().await;
        insert(&db, "r1", "p", "c", &plan(2), SourceCheck::Fixture)
            .await
            .unwrap();
        let rows = units(&db, "r1").await.unwrap();
        complete_unit(&db, "r1", &rows[0].id, None).await.unwrap();
        finish(
            &db,
            "r1",
            Finish {
                status: ChapterAudioStatus::Failed,
                error: Some("synthesis failed"),
                detail: Some("backend exploded with detail".into()),
                failed: Some((&rows[1].id, 1)),
                product: None,
                settled: None,
            },
        )
        .await
        .unwrap();
        let run = find(&db, "r1").await.unwrap();
        assert_eq!(run.status, "failed");
        assert_eq!(run.failed_index, Some(1));
        assert_eq!(run.completed_units, 1, "completed units are kept");
        let rows = units(&db, "r1").await.unwrap();
        assert_eq!(rows[1].status, "failed");
        assert_eq!(
            rows[1].error_detail.as_deref(),
            Some("backend exploded with detail")
        );
    }

    #[tokio::test]
    async fn cancel_persists_intent_and_is_idempotent_on_terminal_runs() {
        let (_root, db) = db().await;
        insert(&db, "r1", "p", "c", &plan(1), SourceCheck::Fixture)
            .await
            .unwrap();
        let run = request_cancel(&db, "r1").await.unwrap();
        assert_eq!(run.status, "cancelling");
        finish(
            &db,
            "r1",
            Finish {
                status: ChapterAudioStatus::Cancelled,
                error: None,
                detail: None,
                failed: None,
                product: None,
                settled: None,
            },
        )
        .await
        .unwrap();
        let run = request_cancel(&db, "r1").await.unwrap();
        assert_eq!(run.status, "cancelled", "terminal runs are untouched");
    }

    #[tokio::test]
    async fn cancellation_cannot_be_overwritten_by_stage_or_success() {
        let (_root, db) = db().await;
        insert(&db, "r1", "p", "c", &plan(1), SourceCheck::Fixture)
            .await
            .unwrap();
        request_cancel(&db, "r1").await.unwrap();
        let stage = set_stage(&db, "r1", ChapterAudioStatus::Running, "generating")
            .await
            .unwrap();
        assert_eq!(stage.status, "cancelling");
        let result = finish(
            &db,
            "r1",
            Finish {
                status: ChapterAudioStatus::Succeeded,
                error: None,
                detail: None,
                failed: None,
                product: Some(("final", 100.0)),
                settled: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(result.status, "cancelled");
        assert!(result.final_media_id.is_none());
        assert_eq!(request_cancel(&db, "r1").await.unwrap().status, "cancelled");
        assert!(!any_active(&db).await.unwrap());
    }

    #[tokio::test]
    async fn concurrent_cancel_and_finish_never_leave_an_active_run() {
        let (_root, db) = db().await;
        for index in 0..25 {
            let id = format!("race-{index}");
            insert(&db, &id, "p", "c", &plan(1), SourceCheck::Fixture)
                .await
                .unwrap();
            let (cancelled, finished) = tokio::join!(
                request_cancel(&db, &id),
                finish(
                    &db,
                    &id,
                    Finish {
                        status: ChapterAudioStatus::Succeeded,
                        error: None,
                        detail: None,
                        failed: None,
                        product: Some(("final", 100.0)),
                        settled: None,
                    }
                ),
            );
            cancelled.unwrap();
            finished.unwrap();
            let row = find(&db, &id).await.unwrap();
            assert!(
                matches!(row.status.as_str(), "cancelled" | "succeeded"),
                "{}",
                row.status
            );
            assert!(!any_active(&db).await.unwrap());
        }
    }

    #[tokio::test]
    async fn recovery_marks_inflight_runs_interrupted_and_rebuilds_media() {
        let (root, db) = db().await;
        insert(&db, "r1", "p", "c", &plan(2), SourceCheck::Fixture)
            .await
            .unwrap();
        set_stage(&db, "r1", ChapterAudioStatus::Running, "generating")
            .await
            .unwrap();
        let rows = units(&db, "r1").await.unwrap();
        complete_unit(&db, "r1", &rows[0].id, Some(("media-done", 800.0)))
            .await
            .unwrap();

        let state = ChapterAudioState::new(root.path().join("chapter-audio"));
        // 模拟上次进程退出：产物目录中只有已完成单元。
        std::fs::create_dir_all(state.run_dir("r1")).unwrap();
        std::fs::write(state.unit_path("r1", 0), b"wav").unwrap();
        state.publish_media("media-done", state.unit_path("r1", 0));
        drop(state);

        // 新进程状态：恢复 + 重建映射。
        let state = ChapterAudioState::new(root.path().join("chapter-audio"));
        recover(&db, &state).await.unwrap();
        let run = find(&db, "r1").await.unwrap();
        assert_eq!(run.status, "interrupted");
        assert_eq!(run.completed_units, 1, "completed units survive restart");
        assert!(state.media_path("media-done").is_some());
        assert!(state.media_path("media-missing").is_none());
        assert!(!any_active(&db).await.unwrap());
    }

    #[tokio::test]
    async fn completed_recordings_require_readable_media_in_every_nonempty_unit() {
        let (root, db) = db().await;
        let state = ChapterAudioState::new(root.path().join("chapter-audio"));
        current_plan(&db, 9).await;
        for id in ["r1", "r2"] {
            insert(&db, id, "p", "c", &plan(3), SourceCheck::Fixture)
                .await
                .unwrap();
            generated(&db, &state, id).await;
        }
        let mode = Some(ChapterAudioMode::MultiRole);
        let adopted = adopted(&db, "p", "c", mode).await.unwrap().unwrap();
        assert_eq!(adopted.id, "r2");
        assert!(complete(&db, &state, &adopted).await.unwrap());
        let path = state.unit_path("r2", 2);
        let length = std::fs::metadata(&path).unwrap().len();
        std::fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(length - 2)
            .unwrap();
        assert!(!complete(&db, &state, &adopted).await.unwrap());
        assert_eq!(
            latest_playable(&db, &state, "p", "c", mode)
                .await
                .unwrap()
                .unwrap()
                .id,
            "r1"
        );
        std::fs::remove_file(path).unwrap();
        assert!(!complete(&db, &state, &adopted).await.unwrap());
    }

    #[tokio::test]
    async fn listening_reuses_a_complete_adopted_recording_across_cast_changes() {
        let (root, db) = db().await;
        let state = ChapterAudioState::new(root.path().join("chapter-audio"));
        current_plan(&db, 9).await;
        insert(&db, "recording", "p", "c", &plan(3), SourceCheck::Fixture)
            .await
            .unwrap();
        generated(&db, &state, "recording").await;
        let mut recast = plan(3);
        recast.units[1].voice = "zm_001".into();
        let source = crate::chapter_analysis::SourceBinding {
            project_id: "p".into(),
            chapter_id: "c".into(),
            source_id: "s".into(),
            sha256: "sha".into(),
            start: 0,
            end: 9,
        };
        let mode = ChapterAudioMode::MultiRole;
        let check = |mode| reusable_recording(&db, &state, &source, mode);
        let reused = check(mode).await.unwrap().unwrap();
        assert_eq!(reused.id, "recording");
        assert!(!plan_matches(
            &reused,
            &recast,
            &units(&db, &reused.id).await.unwrap()
        ));
        assert!(check(ChapterAudioMode::Narrator).await.unwrap().is_none());
        let different_range = crate::chapter_analysis::SourceBinding {
            end: 6,
            ..source.clone()
        };
        assert!(
            reusable_recording(&db, &state, &different_range, mode)
                .await
                .unwrap()
                .is_none()
        );
        std::fs::remove_file(state.unit_path("recording", 1)).unwrap();
        assert!(check(mode).await.unwrap().is_none());
        db.execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE chapters SET end = 6 WHERE id = 'c'",
        ))
        .await
        .unwrap();
        assert!(!matches_current_source(&db, &reused).await.unwrap());
    }

    #[tokio::test]
    async fn status_view_hides_products_without_files() {
        let (root, db) = db().await;
        insert(&db, "r1", "p", "c", &plan(2), SourceCheck::Fixture)
            .await
            .unwrap();
        let rows = units(&db, "r1").await.unwrap();
        complete_unit(&db, "r1", &rows[1].id, Some(("media-done", 900.0)))
            .await
            .unwrap();
        finish(
            &db,
            "r1",
            Finish {
                status: ChapterAudioStatus::Succeeded,
                error: None,
                detail: None,
                failed: None,
                product: Some(("media-final", 2100.0)),
                settled: None,
            },
        )
        .await
        .unwrap();
        let state = ChapterAudioState::new(root.path().join("chapter-audio"));
        let view = status_view(&db, &state, &find(&db, "r1").await.unwrap())
            .await
            .unwrap();
        assert_eq!(view.run.chapter_title, "第一章");
        assert!(
            view.run.final_media_id.is_none(),
            "missing file hides the id"
        );
        assert!(view.units[1].media_id.is_none());
        // 文件落盘后身份可见。
        std::fs::create_dir_all(state.run_dir("r1")).unwrap();
        std::fs::write(state.final_path("r1"), b"wav").unwrap();
        state.publish_media("media-final", state.final_path("r1"));
        let view = status_view(&db, &state, &find(&db, "r1").await.unwrap())
            .await
            .unwrap();
        assert_eq!(view.run.final_media_id.as_deref(), Some("media-final"));
        assert_eq!(view.run.final_duration_ms, Some(2100.0));
        std::fs::remove_file(state.final_path("r1")).unwrap();
        let view = status_view(&db, &state, &find(&db, "r1").await.unwrap())
            .await
            .unwrap();
        assert!(
            view.run.final_media_id.is_none(),
            "removed files are unavailable immediately"
        );
    }

    #[tokio::test]
    async fn execution_position_is_explicit_and_revision_survives_resume() {
        let (_root, db) = db().await;
        insert(&db, "r1", "p", "c", &plan(4), SourceCheck::Fixture)
            .await
            .unwrap();
        let loading = set_stage(&db, "r1", ChapterAudioStatus::Running, "loading")
            .await
            .unwrap();
        assert_eq!(loading.current_index, None);
        let units = units(&db, "r1").await.unwrap();
        let done = complete_unit(&db, "r1", &units[3].id, Some(("m", 100.0)))
            .await
            .unwrap();
        let executing = begin_unit(&db, "r1", 1, "generating").await.unwrap();
        assert_eq!(executing.current_index, Some(1));
        assert!(executing.revision > done.revision);
        let cancelled = request_cancel(&db, "r1").await.unwrap();
        let late = begin_unit(&db, "r1", 2, "generating").await.unwrap();
        assert_eq!(late.current_index, Some(1));
        assert_eq!(late.revision, cancelled.revision);
        recover(&db, &ChapterAudioState::new(std::env::temp_dir()))
            .await
            .unwrap();
        let recovered = find(&db, "r1").await.unwrap();
        assert_eq!(recovered.current_index, None);
        assert!(recovered.revision > cancelled.revision);
        let resumed = resume(&db, "r1", SourceCheck::Fixture).await.unwrap();
        assert_eq!(resumed.current_index, None);
        assert!(resumed.revision > recovered.revision);
    }

    #[tokio::test]
    async fn narration_has_its_own_run_and_resume_identity() {
        let (root, db) = db().await;
        let mut narration = plan(4);
        narration.version_id = None;
        db.execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE chapters SET end = 12 WHERE id = 'c'",
        ))
        .await
        .unwrap();
        insert(&db, "narration", "p", "c", &narration, SourceCheck::Fixture)
            .await
            .unwrap();
        let state = ChapterAudioState::new(root.path().join("chapter-audio"));
        recover(&db, &state).await.unwrap();
        let row = find(&db, "narration").await.unwrap();
        let saved = units(&db, &row.id).await.unwrap();
        assert_eq!(row.status, "interrupted");
        assert!(resumable(&row, &narration, &saved));
        assert!(!resumable(&row, &plan(4), &saved));
        assert!(super::super::arrangement::valid(&db, &row).await.unwrap());

        for sql in [
            "INSERT INTO analysis_versions VALUES ('v1','p','c',NULL,'{}','1')",
            "INSERT INTO analysis_states VALUES ('c','p','v1',1,0,NULL)",
        ] {
            db.execute_raw(Statement::from_string(DbBackend::Sqlite, sql))
                .await
                .unwrap();
        }
        insert(&db, "cast", "p", "c", &plan(4), SourceCheck::Fixture)
            .await
            .unwrap();
        for (mode, id) in [
            (ChapterAudioMode::Narrator, "narration"),
            (ChapterAudioMode::MultiRole, "cast"),
        ] {
            assert_eq!(
                latest_for_chapter(&db, "p", "c", Some(mode))
                    .await
                    .unwrap()
                    .unwrap()
                    .id,
                id,
            );
        }
        assert!(super::super::arrangement::valid(&db, &row).await.unwrap());
        narration.units[0].voice = "other-voice".into();
        assert!(!resumable(&row, &narration, &saved));
        db.execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE chapters SET end = 11 WHERE id = 'c'",
        ))
        .await
        .unwrap();
        assert!(!super::super::arrangement::valid(&db, &row).await.unwrap());
    }

    #[tokio::test]
    async fn pauses_are_revisioned_idempotent_and_undoable_after_reopen() {
        use crate::chapter_audio::arrangement::{self, ChapterPauseEdit};
        let (root, db) = db().await;
        insert(&db, "r1", "p", "c", &plan(4), SourceCheck::Fixture)
            .await
            .unwrap();
        db.execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE chapters SET end = 12 WHERE id = 'c'",
        ))
        .await
        .unwrap();
        db.execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT INTO analysis_versions VALUES ('v1','p','c',NULL,'{}','1')",
        ))
        .await
        .unwrap();
        db.execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT INTO analysis_states VALUES ('c','p','v1',1,0,NULL)",
        ))
        .await
        .unwrap();
        db.execute_raw(Statement::from_string(DbBackend::Sqlite, r#"INSERT INTO voice_bindings VALUES ('b','p','narrator','',1,'{"formatVersion":1,"voice":{"kind":"preset","backend":"kokoro","model":"1.1-zh-g2pw","voice":"zf_001"},"origin":null,"updatedAt":"1"}')"#)).await.unwrap();
        let first = arrangement::edit(
            &db,
            "p",
            "r1",
            0,
            "op1",
            ChapterPauseEdit::Set {
                after_index: 1,
                duration_ms: 500,
            },
        )
        .await
        .unwrap();
        assert_eq!(first.revision, 1);
        let replay = arrangement::edit(
            &db,
            "p",
            "r1",
            0,
            "op1",
            ChapterPauseEdit::Set {
                after_index: 1,
                duration_ms: 500,
            },
        )
        .await
        .unwrap();
        assert_eq!(replay.revision, 1);
        assert!(
            arrangement::edit(&db, "other", "r1", 1, "bad", ChapterPauseEdit::Undo)
                .await
                .is_err()
        );
        assert!(
            arrangement::edit(&db, "p", "r1", 0, "conflict", ChapterPauseEdit::Undo)
                .await
                .is_err()
        );
        assert!(
            arrangement::edit(
                &db,
                "p",
                "r1",
                1,
                "invalid",
                ChapterPauseEdit::Set {
                    after_index: 3,
                    duration_ms: 500
                }
            )
            .await
            .is_err()
        );
        assert!(
            arrangement::edit(
                &db,
                "p",
                "r1",
                1,
                "invalid-time",
                ChapterPauseEdit::Set {
                    after_index: 2,
                    duration_ms: 501
                }
            )
            .await
            .is_err()
        );
        let second = arrangement::edit(
            &db,
            "p",
            "r1",
            1,
            "op2",
            ChapterPauseEdit::Move {
                after_index: 1,
                to_index: 2,
            },
        )
        .await
        .unwrap();
        assert_eq!(second.pauses[0].after_index, 2);
        db.close().await.unwrap();
        let reopened = crate::database::open(&root.path().join("test.sqlite3"))
            .await
            .unwrap();
        let undone = arrangement::edit(&reopened, "p", "r1", 2, "undo", ChapterPauseEdit::Undo)
            .await
            .unwrap();
        assert_eq!(undone.revision, 3);
        assert_eq!(undone.pauses[0].after_index, 1);
        assert!(!undone.can_undo);
        let removed = arrangement::edit(
            &reopened,
            "p",
            "r1",
            3,
            "remove",
            ChapterPauseEdit::Set {
                after_index: 1,
                duration_ms: 0,
            },
        )
        .await
        .unwrap();
        assert!(removed.pauses.is_empty());
        arrangement::edit(
            &reopened,
            "p",
            "r1",
            4,
            "add-again",
            ChapterPauseEdit::Set {
                after_index: 1,
                duration_ms: 500,
            },
        )
        .await
        .unwrap();
        arrangement::edit(
            &reopened,
            "p",
            "r1",
            5,
            "add-other",
            ChapterPauseEdit::Set {
                after_index: 2,
                duration_ms: 500,
            },
        )
        .await
        .unwrap();
        assert!(
            arrangement::edit(
                &reopened,
                "p",
                "r1",
                6,
                "occupied",
                ChapterPauseEdit::Move {
                    after_index: 1,
                    to_index: 2
                }
            )
            .await
            .is_err()
        );
        let current_units = units(&reopened, "r1").await.unwrap();
        let (edited, completed) = tokio::join!(
            arrangement::edit(
                &reopened,
                "p",
                "r1",
                6,
                "concurrent",
                ChapterPauseEdit::Set {
                    after_index: 1,
                    duration_ms: 600
                }
            ),
            complete_unit(
                &reopened,
                "r1",
                &current_units[1].id,
                Some(("parallel-media", 100.0))
            )
        );
        assert_eq!(edited.unwrap().revision, 7);
        assert_eq!(completed.unwrap().completed_units, 1);
        // A changed chapter boundary invalidates the frozen arrangement without deleting its units.
        let before_boundary = units(&reopened, "r1").await.unwrap();
        reopened
            .execute_raw(Statement::from_string(
                DbBackend::Sqlite,
                "UPDATE chapters SET end = 9 WHERE id = 'c'",
            ))
            .await
            .unwrap();
        assert!(
            arrangement::read(&reopened, &find(&reopened, "r1").await.unwrap())
                .await
                .unwrap()
                .stale
        );
        let after_boundary = units(&reopened, "r1").await.unwrap();
        assert!(
            arrangement::edit(
                &reopened,
                "p",
                "r1",
                7,
                "boundary-stale-edit",
                ChapterPauseEdit::Undo
            )
            .await
            .is_err()
        );
        assert_eq!(
            before_boundary
                .iter()
                .map(|unit| &unit.id)
                .collect::<Vec<_>>(),
            after_boundary
                .iter()
                .map(|unit| &unit.id)
                .collect::<Vec<_>>()
        );
        assert_eq!(before_boundary[1].media_id, after_boundary[1].media_id);
        reopened
            .execute_raw(Statement::from_string(
                DbBackend::Sqlite,
                "UPDATE chapters SET end = 12 WHERE id = 'c'",
            ))
            .await
            .unwrap();
        reopened
            .execute_raw(Statement::from_string(
                DbBackend::Sqlite,
                "UPDATE voice_bindings SET content = json_set(content, '$.voice.voice', 'zf_002')",
            ))
            .await
            .unwrap();
        assert!(
            arrangement::read(&reopened, &find(&reopened, "r1").await.unwrap())
                .await
                .unwrap()
                .stale
        );
        assert!(
            arrangement::edit(
                &reopened,
                "p",
                "r1",
                6,
                "stale-edit",
                ChapterPauseEdit::Undo
            )
            .await
            .is_err()
        );
        insert(&reopened, "r2", "p", "c", &plan(4), SourceCheck::Fixture)
            .await
            .unwrap_err();
        // 一个新任务即使范围相同也不隐式继承旧停顿。
        let mut other = find(&reopened, "r1").await.unwrap();
        other.id = "not-saved".into();
        assert!(
            arrangement::read(&reopened, &other)
                .await
                .unwrap()
                .pauses
                .is_empty()
        );
    }

    #[tokio::test]
    async fn playback_stops_at_gaps_and_summaries_are_bounded() {
        let (root, db) = db().await;
        let state = ChapterAudioState::new(root.path().join("audio"));
        let mut playback_plan = plan(4);
        playback_plan.units[0].empty = false;
        insert(&db, "r1", "p", "c", &playback_plan, SourceCheck::Fixture)
            .await
            .unwrap();
        std::fs::create_dir_all(state.run_dir("r1")).unwrap();
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 24000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let rows = units(&db, "r1").await.unwrap();
        for index in [1, 3] {
            let path = state.unit_path("r1", index);
            let mut writer = hound::WavWriter::create(&path, spec).unwrap();
            for _ in 0..2400 {
                writer.write_sample(123i16).unwrap();
            }
            writer.finalize().unwrap();
            let media = format!("{index:032x}");
            state.publish_media(&media, path);
            complete_unit(&db, "r1", &rows[index as usize].id, Some((&media, 100.0)))
                .await
                .unwrap();
        }
        let result = crate::chapter_audio::playback::prepare(&db, &state, "p", "r1", 1, false)
            .await
            .unwrap();
        assert_eq!(result.entries.len(), 1);
        assert_eq!(result.gap_index, Some(2));
        assert!(!result.chapter_clock);
        let first_path = state.unit_path("r1", 0);
        std::fs::copy(state.unit_path("r1", 1), &first_path).unwrap();
        let first_media = format!("{:032x}", 0);
        assert!(state.publish_media(&first_media, first_path));
        complete_unit(&db, "r1", &rows[0].id, Some((&first_media, 100.0)))
            .await
            .unwrap();
        let result = crate::chapter_audio::playback::prepare(&db, &state, "p", "r1", 1, false)
            .await
            .unwrap();
        assert!(result.chapter_clock);
        assert_eq!(
            result
                .entries
                .iter()
                .map(|e| e.unit_index)
                .collect::<Vec<_>>(),
            vec![0, 1]
        );
        assert_eq!(result.gap_index, Some(2));
        std::fs::write(state.unit_path("r1", 1), b"broken wav header").unwrap();
        let result = crate::chapter_audio::playback::prepare(&db, &state, "p", "r1", 0, false)
            .await
            .unwrap();
        assert_eq!(result.entries.len(), 1);
        assert_eq!(result.gap_index, Some(1));
        let clip = crate::chapter_audio::playback::prepare(&db, &state, "p", "r1", 0, true)
            .await
            .unwrap();
        assert_eq!(clip.entries.len(), 1);
        assert_eq!(clip.gap_index, None);
        assert!(
            crate::chapter_audio::playback::prepare(&db, &state, "other", "r1", 0, false)
                .await
                .is_err()
        );
        let text = "山风月色星河夜色";
        let digest = crate::project::hash(text.as_bytes());
        std::fs::write(root.path().join(format!("{digest}.txt")), text).unwrap();
        let summaries =
            crate::chapter_audio::playback::summaries(root.path(), &digest, rows.clone(), 1, 2)
                .unwrap();
        assert_eq!(summaries.len(), 2);
        assert_eq!(summaries[0].1, "风");
        assert!(
            crate::chapter_audio::playback::summaries(root.path(), &digest, rows, 0, 129).is_err()
        );
    }

    #[tokio::test]
    async fn real_structure_edit_preserves_manual_correction_and_existing_wav() {
        use crate::chapter_audio::arrangement;
        use crate::project::{self, edits::ProjectEdit};
        let (root, db, state) = project::test_support::fixture().await;
        project::store::save(&db, root.path(), &state, None)
            .await
            .unwrap();
        // Use the normal deterministic partitioner, then protect the first title manually.
        let id = uuid::Uuid::new_v4().to_string();
        project::edits::apply(
            &db,
            root.path(),
            "project",
            1,
            &id,
            ProjectEdit::Rules {
                rules: crate::project::detection::builtin(),
            },
        )
        .await
        .unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        project::edits::apply(
            &db,
            root.path(),
            "project",
            2,
            &id,
            ProjectEdit::Boundary {
                correction: project::Correction {
                    source_id: "source".into(),
                    line: 0,
                    include: true,
                    title: Some("人工标题".into()),
                    volume_id: None,
                },
            },
        )
        .await
        .unwrap();
        let before = project::store::read(&db, root.path(), "project")
            .await
            .unwrap();
        let chapter = before
            .document
            .project
            .chapters
            .iter()
            .find(|chapter| chapter.heading == Some(0))
            .unwrap();
        let chapter_id = chapter.id.clone();
        for sql in [
        format!("INSERT INTO analysis_versions VALUES ('v1','project','{chapter_id}',NULL,'{{}}','1')"),
        format!("INSERT INTO analysis_states VALUES ('{chapter_id}','project','v1',1,1,NULL)"),
        r#"INSERT INTO voice_bindings VALUES ('b','project','narrator','',1,'{"formatVersion":1,"voice":{"kind":"preset","backend":"kokoro","model":"1.1-zh-g2pw","voice":"zf_001"},"origin":null,"updatedAt":"1"}')"#.into(),
    ] { db.execute_raw(Statement::from_string(DbBackend::Sqlite, sql)).await.unwrap(); }
        let plan = Plan {
            version_id: Some("v1".into()),
            source_id: "source".into(),
            source_sha256: before.document.project.sources[0].sha256.clone(),
            backend: "kokoro".into(),
            model: "1.1-zh-g2pw".into(),
            device: crate::chapter_audio::plan::SynthesisDevice::Cpu,
            text_semantics: "test".into(),
            units: vec![PlannedUnit {
                segment_id: "segment".into(),
                range: ByteRange {
                    start: chapter.start,
                    end: chapter.end,
                },
                line: 0,
                target: BindingTarget::Narrator.into(),
                voice: "zf_001".into(),
                config: None,
                empty: false,
            }],
        };
        insert(
            &db,
            "history-run",
            "project",
            &chapter_id,
            &plan,
            SourceCheck::Fixture,
        )
        .await
        .unwrap();
        let audio = ChapterAudioState::new(root.path().join("chapter-audio"));
        std::fs::create_dir_all(audio.run_dir("history-run")).unwrap();
        let path = audio.unit_path("history-run", 0);
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 24000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::create(&path, spec).unwrap();
        writer.write_sample::<i16>(123).unwrap();
        writer.finalize().unwrap();
        let unit = units(&db, "history-run").await.unwrap().remove(0);
        complete_unit(&db, "history-run", &unit.id, Some(("history-media", 1.0)))
            .await
            .unwrap();
        let bytes = std::fs::read(&path).unwrap();
        let run = find(&db, "history-run").await.unwrap();
        assert!(!arrangement::read(&db, &run).await.unwrap().stale);
        let id = uuid::Uuid::new_v4().to_string();
        project::edits::apply(
            &db,
            root.path(),
            "project",
            3,
            &id,
            ProjectEdit::Boundary {
                correction: project::Correction {
                    source_id: "source".into(),
                    line: 1,
                    include: true,
                    title: Some("新增章节".into()),
                    volume_id: None,
                },
            },
        )
        .await
        .unwrap();
        let after = project::store::read(&db, root.path(), "project")
            .await
            .unwrap();
        assert!(
            after
                .document
                .project
                .chapters
                .iter()
                .any(|chapter| chapter.id == chapter_id && chapter.title == "人工标题")
        );
        assert_eq!(
            after.document.project.sources[0].sha256,
            before.document.project.sources[0].sha256
        );
        assert!(
            arrangement::read(&db, &find(&db, "history-run").await.unwrap())
                .await
                .unwrap()
                .stale
        );
        assert_eq!(
            units(&db, "history-run").await.unwrap()[0]
                .media_id
                .as_deref(),
            Some("history-media")
        );
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
    }

    #[tokio::test]
    async fn assistant_tasks_restore_the_same_run_and_check_ready_media() {
        let (root, db) = db().await;
        let state = ChapterAudioState::new(root.path().join("chapter-audio"));
        let plan = plan(3);
        for index in 0..6 {
            let id = format!("recent-{index}");
            insert(&db, &id, "p", "c", &plan, SourceCheck::Fixture)
                .await
                .unwrap();
            let terminal = finish(
                &db,
                &id,
                Finish {
                    status: ChapterAudioStatus::Cancelled,
                    error: None,
                    detail: None,
                    failed: None,
                    product: None,
                    settled: None,
                },
            )
            .await
            .unwrap();
            let mut terminal = terminal.into_active_model();
            terminal.finished_at = Set(Some("1".into()));
            terminal.update(&db).await.unwrap();
        }
        let id = "recent-0";
        resume(&db, id, SourceCheck::Fixture).await.unwrap();
        let unit = units(&db, id).await.unwrap().remove(1);
        complete_unit(&db, id, &unit.id, Some(("media-done", 900.0)))
            .await
            .unwrap();
        let path = state.unit_path(id, 1);
        std::fs::create_dir_all(state.run_dir(id)).unwrap();
        std::fs::write(&path, b"wav").unwrap();
        state.publish_media("media-done", path.clone());
        let tasks = recent_tasks(&db, &state, "p").await.unwrap();
        assert_eq!(tasks.len(), 5);
        assert_eq!(tasks[0].run.id, id);
        assert_eq!(tasks[0].preview_unit_index, Some(1));
        assert_eq!(tasks[0].run.completed_units, 1);
        assert!(
            recent_tasks(&db, &state, "another-project")
                .await
                .unwrap()
                .is_empty()
        );

        drop(db);
        let reopened = crate::database::open(&root.path().join("test.sqlite3"))
            .await
            .unwrap();
        let recovered_state = ChapterAudioState::new(root.path().join("chapter-audio"));
        recover(&reopened, &recovered_state).await.unwrap();
        let now = recent_tasks(&reopened, &recovered_state, "p")
            .await
            .unwrap();
        let restored = now.iter().find(|task| task.run.id == id).unwrap();
        assert_eq!(restored.run.status, ChapterAudioStatus::Interrupted);
        assert_eq!(restored.preview_unit_index, Some(1));
        assert_eq!(restored.run.completed_units, 1);
        std::fs::remove_file(path).unwrap();
        let missing = recent_tasks(&reopened, &recovered_state, "p")
            .await
            .unwrap();
        assert_eq!(
            missing
                .iter()
                .find(|task| task.run.id == id)
                .unwrap()
                .preview_unit_index,
            None
        );
        assert!(!any_active(&reopened).await.unwrap());
    }

    fn audio_state(root: &tempfile::TempDir) -> ChapterAudioState {
        ChapterAudioState::new(root.path().join("audio"))
    }

    fn has_audio_in(state: &ChapterAudioState) -> impl Fn(&unit::Model) -> bool + '_ {
        move |unit: &unit::Model| {
            unit.media_id
                .as_deref()
                .and_then(|id| state.media_path(id))
                .is_some()
        }
    }

    /// 把章节范围、采用的分析和旁白绑定对齐到测试计划，供采用与编排校验读取。
    async fn current_plan(db: &DatabaseConnection, end: i32) {
        for sql in [
        format!("UPDATE chapters SET end = {end} WHERE id = 'c'"),
        "INSERT INTO analysis_versions VALUES ('v1','p','c',NULL,'{}','1')".to_owned(),
        "INSERT INTO analysis_states VALUES ('c','p','v1',1,0,NULL)".to_owned(),
        r#"INSERT INTO voice_bindings VALUES ('b','p','narrator','',1,'{"formatVersion":1,"voice":{"kind":"preset","backend":"kokoro","model":"1.1-zh-g2pw","voice":"zf_001"},"origin":null,"updatedAt":"1"}')"#.to_owned(),
    ] {
        db.execute_raw(Statement::from_string(DbBackend::Sqlite, sql))
            .await
            .unwrap();
    }
    }

    /// 把任务里的待合成单元写成真实可播放的 WAV，并以成功终态提交。
    async fn generated(
        db: &DatabaseConnection,
        state: &ChapterAudioState,
        run_id: &str,
    ) -> run::Model {
        std::fs::create_dir_all(state.run_dir(run_id)).unwrap();
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 24000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        for row in units(db, run_id)
            .await
            .unwrap()
            .into_iter()
            .filter(|row| row.status == "pending")
        {
            let index = u32::try_from(row.index).unwrap();
            let path = state.unit_path(run_id, index);
            let mut writer = hound::WavWriter::create(&path, spec).unwrap();
            for _ in 0..2400 {
                writer.write_sample(123i16).unwrap();
            }
            writer.finalize().unwrap();
            let media = media_id();
            state.publish_media(&media, path);
            complete_unit(db, run_id, &row.id, Some((&media, 100.0)))
                .await
                .unwrap();
        }
        finish(
            db,
            run_id,
            Finish {
                status: ChapterAudioStatus::Succeeded,
                error: None,
                detail: None,
                failed: None,
                product: Some(("final", 300.0)),
                settled: None,
            },
        )
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn derived_runs_inherit_identical_units_and_only_redo_changed_ones() {
        let (root, db) = db().await;
        let state = audio_state(&root);
        current_plan(&db, 12).await;
        insert(&db, "base", "p", "c", &plan(4), SourceCheck::Fixture)
            .await
            .unwrap();
        let base = generated(&db, &state, "base").await;
        assert_eq!(base.adoption, "adopted", "a finished chapter is adopted");
        let base_units = units(&db, "base").await.unwrap();

        // 只改第 2 个单元的声音：其余单元沿用，只有它需要重做。
        let mut changed = plan(4);
        changed.units[2].voice = "zf_002".into();
        changed.units[2].target = BindingTarget::Character {
            character_id: "speaker".into(),
        }
        .into();
        db.execute_raw(Statement::from_string(
        DbBackend::Sqlite,
        r#"INSERT INTO voice_bindings VALUES ('speaker-binding','p','character','speaker',1,'{"formatVersion":1,"voice":{"kind":"preset","backend":"kokoro","model":"1.1-zh-g2pw","voice":"zf_002"},"origin":null,"updatedAt":"1"}')"#,
    ))
    .await
    .unwrap();
        let mut model_changed_with_same_voice = plan(4);
        model_changed_with_same_voice.units[2].config =
            Some(crate::chapter_audio::plan::UnitConfig {
                backend: "moss".into(),
                model: "nano-candle".into(),
                device: SynthesisDevice::Cpu,
                text_semantics: base.text_semantics.clone(),
            });
        let same_name = redo_scope(
            &base,
            &base_units,
            &model_changed_with_same_voice,
            has_audio_in(&state),
        );
        assert_eq!(same_name.redo_indexes, vec![2]);
        assert_eq!(same_name.summary().inheritable_units, 2);
        let scope = redo_scope(&base, &base_units, &changed, has_audio_in(&state));
        assert_eq!(scope.summary().inheritable_units, 2);
        assert_eq!(scope.summary().redo_indexes, vec![2]);
        let derived = derive(
            &db,
            &state,
            Derivation {
                run_id: "redo",
                project_id: "p",
                chapter_id: "c",
                plan: &changed,
                parent: &base,
                kind: ChapterAudioKind::Redo,
                source_check: SourceCheck::Fixture,
            },
            &scope,
        )
        .await
        .unwrap();
        assert_eq!(derived.parent_run_id.as_deref(), Some("base"));
        assert_eq!(derived.kind, "redo");
        assert_eq!(derived.inherited_units, 2);
        assert_eq!(
            derived.completed_units, 2,
            "inherited audio counts as settled"
        );
        assert_eq!(derived.adoption, "none");
        let rows = units(&db, "redo").await.unwrap();
        let statuses: Vec<_> = rows.iter().map(|row| row.status.as_str()).collect();
        assert_eq!(statuses, ["empty", "done", "pending", "done"]);
        // 沿用单元有自己的产物身份，文件在派生目录内且内容与来源一致。
        for index in [1usize, 3] {
            let media = rows[index].media_id.clone().unwrap();
            assert_ne!(Some(&media), base_units[index].media_id.as_ref());
            let path = state.media_path(&media).unwrap();
            assert_eq!(path, state.unit_path("redo", index as u32));
            assert_eq!(
                std::fs::read(&path).unwrap(),
                std::fs::read(state.unit_path("base", index as u32)).unwrap()
            );
        }
        assert_eq!(rows[2].media_id, None);
        // 来源任务、其采用状态与产物不变。
        assert_eq!(find(&db, "base").await.unwrap(), base);
        assert_eq!(units(&db, "base").await.unwrap(), base_units);

        let done = generated(&db, &state, "redo").await;
        assert_eq!(done.adoption, "adopted", "a finished redo is adopted");
        assert_eq!(
            find(&db, "base").await.unwrap().adoption,
            "none",
            "the previous version yields"
        );

        // 新进程的启动恢复从数据库重建沿用单元的产物登记。
        let restarted = ChapterAudioState::new(root.path().join("audio"));
        recover(&db, &restarted).await.unwrap();
        let view = status_view(&db, &restarted, &done).await.unwrap();
        assert_eq!(view.run.kind, ChapterAudioKind::Redo);
        assert_eq!(view.run.inherited_units, 2);
        for (index, unit) in view.units.iter().enumerate() {
            assert_eq!(
                unit.media_id.is_some(),
                index != 0,
                "every audible unit stays playable after restart ({index})"
            );
        }
        assert!(
            complete(&db, &restarted, &done).await.unwrap(),
            "the adopted version resolves as the current version"
        );
    }

    #[tokio::test]
    async fn result_frozen_before_a_binding_change_does_not_replace_the_adopted_version() {
        let (root, db) = db().await;
        let state = audio_state(&root);
        current_plan(&db, 12).await;
        insert(&db, "base", "p", "c", &plan(4), SourceCheck::Fixture)
            .await
            .unwrap();
        assert_eq!(generated(&db, &state, "base").await.adoption, "adopted");

        insert(&db, "stale", "p", "c", &plan(4), SourceCheck::Fixture)
            .await
            .unwrap();
        db.execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "DELETE FROM voice_bindings WHERE id = 'b'",
        ))
        .await
        .unwrap();

        let result = generated(&db, &state, "stale").await;
        assert_eq!(result.status, "succeeded");
        assert_eq!(result.adoption, "none");
        assert_eq!(find(&db, "base").await.unwrap().adoption, "adopted");
        assert!(complete(&db, &state, &result).await.unwrap());
    }

    #[tokio::test]
    async fn units_without_readable_audio_or_with_other_inputs_are_redone() {
        let (root, db) = db().await;
        let state = audio_state(&root);
        insert(&db, "base", "p", "c", &plan(4), SourceCheck::Fixture)
            .await
            .unwrap();
        generated(&db, &state, "base").await;
        let base = find(&db, "base").await.unwrap();
        let base_units = units(&db, "base").await.unwrap();
        assert!(same_inputs(&base, &plan(4)));
        for mutated in [
            run::Model {
                model: "other-model".into(),
                ..base.clone()
            },
            run::Model {
                text_semantics: "new-model:test-text".into(),
                ..base.clone()
            },
            run::Model {
                mode: "narrator".into(),
                ..base.clone()
            },
        ] {
            assert!(!plan_matches(&mutated, &plan(4), &base_units));
            assert_eq!(
                redo_scope(&mutated, &base_units, &plan(4), has_audio_in(&state)).redo_indexes,
                vec![1, 2, 3]
            );
        }
        // 产物文件已不存在的单元不沿用，回到重做。
        std::fs::remove_file(state.unit_path("base", 1)).unwrap();
        let scope = redo_scope(&base, &base_units, &plan(4), has_audio_in(&state));
        assert_eq!(scope.summary().inheritable_units, 2);
        assert_eq!(scope.summary().redo_indexes, vec![1]);
        let derived = derive(
            &db,
            &state,
            Derivation {
                run_id: "redo",
                project_id: "p",
                chapter_id: "c",
                plan: &plan(4),
                parent: &base,
                kind: ChapterAudioKind::Redo,
                source_check: SourceCheck::Fixture,
            },
            &scope,
        )
        .await
        .unwrap();
        assert_eq!(derived.inherited_units, 2);
        assert_eq!(
            units(&db, "redo").await.unwrap()[1].status,
            "pending",
            "the unit with the missing file is synthesized again"
        );
    }

    #[tokio::test]
    async fn retakes_wait_for_an_explicit_decision() {
        let (root, db) = db().await;
        let state = audio_state(&root);
        current_plan(&db, 12).await;
        insert(&db, "v1", "p", "c", &plan(4), SourceCheck::Fixture)
            .await
            .unwrap();
        let first = generated(&db, &state, "v1").await;
        let first_units = units(&db, "v1").await.unwrap();
        for invalid in [&[][..], &[0u32][..], &[9u32][..]] {
            assert_eq!(
                retake_scope(&first_units, invalid).unwrap_err(),
                ChapterAudioError::InvalidData
            );
        }
        let scope = retake_scope(&first_units, &[2, 2]).unwrap();
        assert_eq!(scope.redo_indexes, vec![2]);
        derive(
            &db,
            &state,
            Derivation {
                run_id: "take",
                project_id: "p",
                chapter_id: "c",
                plan: &plan(4),
                parent: &first,
                kind: ChapterAudioKind::Retake,
                source_check: SourceCheck::Fixture,
            },
            &scope,
        )
        .await
        .unwrap();
        // 未完成的重录版本不能被采用，也不能导出。
        let unfinished = find(&db, "take").await.unwrap();
        assert_eq!(
            decide(
                &db,
                &state,
                "p",
                "take",
                "early",
                Decision::Adopt { sources: None }
            )
            .await
            .unwrap_err(),
            ChapterAudioError::Conflict
        );
        assert_eq!(
            crate::chapter_audio::export::require_adopted(&unfinished).unwrap_err(),
            ChapterAudioError::Conflict
        );

        let done = generated(&db, &state, "take").await;
        assert_eq!(done.kind, "retake");
        assert_eq!(done.adoption, "pending", "a retake waits for the user");
        let multi = ChapterAudioMode::MultiRole;
        assert_eq!(
            latest_playable(&db, &state, "p", "c", Some(multi))
                .await
                .unwrap()
                .unwrap()
                .id,
            "v1",
            "the current version stays playable"
        );
        assert_eq!(
            latest_for_chapter(&db, "p", "c", None)
                .await
                .unwrap()
                .unwrap()
                .id,
            "take",
            "the pending retake is the chapter status"
        );
        assert_eq!(
            crate::chapter_audio::export::require_adopted(&done).unwrap_err(),
            ChapterAudioError::Conflict,
            "a pending version cannot be exported"
        );
        // 放弃只作用于待采用版本；重放不重复提交，同一操作换内容冲突。
        assert_eq!(
            decide(&db, &state, "p", "v1", "not-pending", Decision::Reject)
                .await
                .unwrap_err(),
            ChapterAudioError::Conflict
        );
        assert_eq!(
            decide(&db, &state, "p", "take", "op-reject", Decision::Reject)
                .await
                .unwrap()
                .adoption,
            "rejected"
        );
        decide(&db, &state, "p", "take", "op-reject", Decision::Reject)
            .await
            .unwrap();
        assert_eq!(
            decide(
                &db,
                &state,
                "p",
                "take",
                "op-reject",
                Decision::Adopt { sources: None }
            )
            .await
            .unwrap_err(),
            ChapterAudioError::Conflict
        );
        assert_eq!(
            latest_for_chapter(&db, "p", "c", None)
                .await
                .unwrap()
                .unwrap()
                .id,
            "v1",
            "a rejected version is not the chapter status"
        );
        assert_eq!(versions(&db, "p", "c", multi).await.unwrap().len(), 1);

        // 再次重录并采用：先前的当前版本让位。
        let scope = retake_scope(&first_units, &[3]).unwrap();
        derive(
            &db,
            &state,
            Derivation {
                run_id: "take2",
                project_id: "p",
                chapter_id: "c",
                plan: &plan(4),
                parent: &first,
                kind: ChapterAudioKind::Retake,
                source_check: SourceCheck::Fixture,
            },
            &scope,
        )
        .await
        .unwrap();
        let second = generated(&db, &state, "take2").await;
        assert_eq!(second.adoption, "pending");
        db.execute_unprepared(
            "CREATE TRIGGER fail_tts_feedback BEFORE INSERT ON tts_feedback
            BEGIN SELECT RAISE(ABORT, 'feedback write fault'); END",
        )
        .await
        .unwrap();
        assert_eq!(
            decide(
                &db,
                &state,
                "p",
                "take2",
                "op-adopt",
                Decision::Adopt { sources: None }
            )
            .await
            .unwrap_err(),
            ChapterAudioError::WriteFailed
        );
        assert_eq!(find(&db, "take2").await.unwrap().adoption, "pending");
        assert_eq!(find(&db, "v1").await.unwrap().adoption, "adopted");
        db.execute_unprepared("DROP TRIGGER fail_tts_feedback")
            .await
            .unwrap();

        assert_eq!(
            decide(
                &db,
                &state,
                "p",
                "take2",
                "op-adopt",
                Decision::Adopt { sources: None }
            )
            .await
            .unwrap()
            .adoption,
            "adopted"
        );
        decide(
            &db,
            &state,
            "p",
            "take2",
            "op-adopt",
            Decision::Adopt { sources: None },
        )
        .await
        .unwrap();
        assert_eq!(
            decide(&db, &state, "p", "take2", "op-adopt", Decision::Reject)
                .await
                .unwrap_err(),
            ChapterAudioError::Conflict
        );
        assert_eq!(find(&db, "v1").await.unwrap().adoption, "none");
        let feedback = db
            .query_one_raw(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT artifact, adopted FROM tts_feedback",
            ))
            .await
            .unwrap()
            .unwrap();
        let unit = &units(&db, "take2").await.unwrap()[3];
        assert_eq!(
            feedback.try_get::<String>("", "artifact").unwrap(),
            format!("retake:{}", unit.id)
        );
        assert!(feedback.try_get::<bool>("", "adopted").unwrap());
        let adopted = find(&db, "take2").await.unwrap();
        assert!(crate::chapter_audio::export::require_adopted(&adopted).is_ok());
        assert_eq!(
            crate::chapter_audio::export::require_adopted(&find(&db, "v1").await.unwrap())
                .unwrap_err(),
            ChapterAudioError::Conflict,
            "a superseded version cannot be exported"
        );
        // 产物缺失的版本不能被采用。
        std::fs::remove_file(state.unit_path("v1", 3)).unwrap();
        assert_eq!(
            decide(
                &db,
                &state,
                "p",
                "v1",
                "readopt-missing",
                Decision::Adopt { sources: None }
            )
            .await
            .unwrap_err(),
            ChapterAudioError::Conflict
        );

        // 重新采用先前的版本：较新的版本让位，章节状态与当前版本都回到它。
        std::fs::copy(state.unit_path("take2", 3), state.unit_path("v1", 3)).unwrap();
        decide(
            &db,
            &state,
            "p",
            "v1",
            "readopt",
            Decision::Adopt { sources: None },
        )
        .await
        .unwrap();
        assert_eq!(find(&db, "take2").await.unwrap().adoption, "none");
        for current in [
            latest_for_chapter(&db, "p", "c", None)
                .await
                .unwrap()
                .unwrap(),
            latest_playable(&db, &state, "p", "c", None)
                .await
                .unwrap()
                .unwrap(),
        ] {
            assert_eq!(current.id, "v1");
            assert_eq!(current.adoption, "adopted");
        }
    }

    #[tokio::test]
    async fn derived_runs_inherit_pauses_that_still_anchor_to_a_boundary() {
        use crate::chapter_audio::arrangement::{self, ChapterPauseEdit};
        let (root, db) = db().await;
        let state = audio_state(&root);
        current_plan(&db, 15).await;
        insert(&db, "base", "p", "c", &plan(5), SourceCheck::Fixture)
            .await
            .unwrap();
        let base = generated(&db, &state, "base").await;
        for (operation, expected, after_index, duration_ms) in
            [("pause-1", 0, 1u32, 500u32), ("pause-2", 1, 3u32, 300u32)]
        {
            arrangement::edit(
                &db,
                "p",
                "base",
                expected,
                operation,
                ChapterPauseEdit::Set {
                    after_index,
                    duration_ms,
                },
            )
            .await
            .unwrap();
        }

        // 新计划把第 1、2 个单元并为 3–9 的一个单元，并在 15–18 新增一个单元：
        // 锚定在字节 6 的停顿失去边界，锚定在字节 12 的停顿映射到新的第 2 个单元。
        let spoken = |segment_id: &str, start: u32, end: u32| PlannedUnit {
            segment_id: segment_id.into(),
            range: ByteRange { start, end },
            line: 0,
            target: BindingTarget::Narrator.into(),
            voice: "zf_001".into(),
            config: None,
            empty: false,
        };
        let merged = Plan {
            units: vec![
                PlannedUnit {
                    empty: true,
                    ..spoken("s0", 0, 3)
                },
                spoken("s1", 3, 9),
                spoken("s2", 9, 12),
                spoken("s3", 12, 15),
                spoken("s4", 15, 18),
            ],
            ..plan(5)
        };
        let scope = redo_scope(
            &base,
            &units(&db, "base").await.unwrap(),
            &merged,
            has_audio_in(&state),
        );
        assert_eq!(
            scope.summary().redo_indexes,
            vec![1, 4],
            "a merged range and a new range are synthesized"
        );
        let derived = derive(
            &db,
            &state,
            Derivation {
                run_id: "redo",
                project_id: "p",
                chapter_id: "c",
                plan: &merged,
                parent: &base,
                kind: ChapterAudioKind::Redo,
                source_check: SourceCheck::Fixture,
            },
            &scope,
        )
        .await
        .unwrap();
        assert_eq!(derived.dropped_pauses, 1);
        let inherited = arrangement::read(&db, &derived).await.unwrap();
        assert_eq!(inherited.revision, 1);
        assert!(!inherited.can_undo, "inherited pauses are not a user edit");
        assert_eq!(
            inherited.pauses,
            vec![arrangement::Pause {
                after_index: 2,
                duration_ms: 300,
            }]
        );
        let source = arrangement::read(&db, &base).await.unwrap();
        assert_eq!(source.revision, 2);
        assert_eq!(
            source.pauses.len(),
            2,
            "the source arrangement is unchanged"
        );
    }

    #[tokio::test]
    async fn redo_preview_is_read_only_and_only_reports_compatible_sources() {
        let (root, db) = db().await;
        let audio = root.path().join("audio");
        let state = audio_state(&root);
        insert(&db, "base", "p", "c", &plan(4), SourceCheck::Fixture)
            .await
            .unwrap();
        generated(&db, &state, "base").await;
        let mut changed = plan(4);
        changed.units[2].voice = "zf_002".into();

        let summary = redo_preview(&db, &state, &changed, "p", "c", "base")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (
                summary.inheritable_units,
                summary.redo_units,
                summary.redo_indexes
            ),
            (2, 1, vec![2])
        );
        // 来源不存在、不属于本章或执行配置与当前计划不同：不报告范围，也不报错。
        assert_eq!(
            redo_preview(&db, &state, &changed, "p", "c", "missing")
                .await
                .unwrap(),
            None
        );
        assert_eq!(
            redo_preview(&db, &state, &changed, "p", "other", "base")
                .await
                .unwrap(),
            None
        );
        let mut other_model = changed.clone();
        other_model.model = "other-model".into();
        assert_eq!(
            redo_preview(&db, &state, &other_model, "p", "c", "base")
                .await
                .unwrap()
                .unwrap()
                .redo_indexes,
            vec![1, 2, 3]
        );
        // 预检只读：没有新任务，也没有为沿用准备任何副本。
        assert_eq!(run::Entity::find().count(&db).await.unwrap(), 1);
        let mut entries = std::fs::read_dir(&audio)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect::<Vec<_>>();
        entries.sort();
        assert_eq!(entries, vec![std::ffi::OsString::from("base")]);
    }
}
