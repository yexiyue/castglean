//! Run/unit persistence, product files, media registry and startup recovery.
//!
//! 数据库是任务与单元事实的权威；内存里只保留在途任务的取消信号与媒体
//! 身份到文件的映射（启动时从数据库重建）。
use super::{
    plan::{self, Plan, UnitConfig},
    reuse::{RedoScope, redo_scope, same_inputs},
    types::*,
};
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

mod query;
pub(crate) use query::{
    active_in_project, any_active, complete, find, latest_for_chapter, latest_playable,
    recent_tasks, redo_preview, reusable_recording, units, versions,
};
pub(super) use query::{adopted, complete_units, matches_current_source};
mod lifecycle;
pub(crate) use lifecycle::{
    Decision, Finish, begin_unit, complete_unit, decide, finish, request_cancel, resume, set_stage,
};
pub(super) use lifecycle::{complete_measured, freeze_style, retake_artifact};

mod staging;
pub(super) use staging::media_id;
use staging::{Staged, discard_inherited, stage_inherited};

pub(super) fn chapter_start(units: &[unit::Model]) -> i32 {
    units.first().map_or(0, |unit| unit.range_start)
}

/// Only a spoken unit's own snapshot is executable. The run summary is for display.
pub(super) fn unit_config(run: &run::Model, unit: &unit::Model, start: i32) -> Option<UnitConfig> {
    if unit.status == "empty"
        || unit.voice.is_empty()
        || run.mode != plan::mode_for_version(run.analysis_version_id.as_deref()).as_str()
    {
        return None;
    }
    // Serde also accepts positional arrays for structs. Require named fields at every level.
    let snapshot: serde_json::Value = serde_json::from_str(unit.config.as_deref()?).ok()?;
    snapshot.get("engine")?.as_object()?;
    if let Some(reference) = snapshot.get("reference") {
        reference.as_object()?;
    }
    let style = snapshot.get("style")?.as_object()?;
    if let Some(context) = style.get("context") {
        context.as_object()?;
    }
    let config: UnitConfig = serde_json::from_value(snapshot).ok()?;
    if let Some(reference) = &config.reference
        && (reference.id != unit.voice
            || !reference.valid()
            || !matches!(config.style, super::style::NarrationStyle::Off {}))
    {
        return None;
    }
    let engine = &config.engine;
    config
        .style
        .valid_for(
            &engine.backend,
            &engine.model,
            u32::try_from(start).ok()?,
            unit.status == "done",
        )
        .then_some(config)
}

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

/// 单事务写入任务与全部单元；全局单活动任务由部分唯一索引兜底。
pub(crate) async fn insert(
    db: &DatabaseConnection,
    run_id: &str,
    project_id: &str,
    chapter_id: &str,
    plan: &Plan,
    source_check: SourceCheck<'_>,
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
            redo_indexes: &[],
            staged: &[],
            source_check,
        },
    )
    .await
}

/// 建立派生任务的输入。
pub(super) struct Derivation<'a> {
    pub run_id: &'a str,
    pub project_id: &'a str,
    pub chapter_id: &'a str,
    pub plan: &'a Plan,
    pub parent: &'a run::Model,
    pub kind: ChapterAudioKind,
    pub source_check: SourceCheck<'a>,
}

/// 建立派生任务：沿用单元先落为派生目录内的独立副本，再与任务、单元和继承的停顿同事务提交。
pub(super) async fn derive(
    db: &DatabaseConnection,
    state: &ChapterAudioState,
    input: Derivation<'_>,
    scope: &RedoScope<'_>,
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
    let (pauses, dropped_pauses) = super::arrangement::inherit(
        &super::arrangement::saved_pauses(db, &parent.id).await?,
        scope.source_units(),
        plan,
    );
    let staged = stage_inherited(state, run_id, scope.inherited())?;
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
            redo_indexes: scope.redo_indexes(),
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
    redo_indexes: &'a [u32],
    staged: &'a [Staged],
    source_check: SourceCheck<'a>,
}

#[derive(Clone, Copy)]
pub(crate) enum SourceCheck<'a> {
    Live(&'a crate::engine::EngineState, &'a Plan),
    #[cfg(test)]
    Current,
    #[cfg(test)]
    Fixture,
}

impl SourceCheck<'_> {
    fn current(self) -> bool {
        match self {
            #[cfg(test)]
            Self::Fixture => false,
            _ => true,
        }
    }
    async fn references(
        self,
        tx: &sea_orm::DatabaseTransaction,
        project: &str,
        chapter: &str,
    ) -> Result<(), ChapterAudioError> {
        match self {
            Self::Live(engine, plan) => {
                plan::library::recheck(tx, project, chapter, engine, plan).await
            }
            #[cfg(test)]
            _ => Ok(()),
        }
    }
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
    if plan.units.is_empty() {
        return Err(ChapterAudioError::InvalidData);
    }
    let models =
        serde_json::to_string(&plan.models()).map_err(|_| ChapterAudioError::InvalidData)?;
    let transaction = db.begin().await.map_err(write_failed)?;
    let row = run::ActiveModel {
        id: Set(run_id.to_owned()),
        project_id: Set(project_id.to_owned()),
        chapter_id: Set(chapter_id.to_owned()),
        analysis_version_id: Set(plan.version_id.clone()),
        mode: Set(plan.mode().as_str().into()),
        source_id: Set(plan.source_id.clone()),
        source_sha256: Set(plan.source_sha256.clone()),
        models: Set(models),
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
            serde_json::to_string(redo_indexes).map_err(|_| ChapterAudioError::InvalidData)?
        ),
    }
    .insert(&transaction)
    .await
    .map_err(|_| ChapterAudioError::Busy)?;
    // The insert takes the SQLite writer lock before we re-read the chapter.
    // A stale plan rolls back this row before its units are written.
    if source_check.current()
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
    source_check
        .references(&transaction, project_id, chapter_id)
        .await?;
    // Copying precedes the writer lock. A concurrent adoption may have
    // changed which version can be retaken while the media was staged.
    if kind == ChapterAudioKind::Retake {
        let parent = parent.ok_or(ChapterAudioError::InvalidData)?;
        let current = adopted(&transaction, project_id, chapter_id, Some(plan.mode())).await?;
        if !current.is_some_and(|row| row.id == parent.id && row.status == "succeeded") {
            return Err(ChapterAudioError::Conflict);
        }
    }
    let mut pending = staged.iter().peekable();
    for (index, planned) in plan.units.iter().enumerate() {
        let (target_kind, character_id) = planned.target.columns();
        let inherited = pending.next_if(|unit| unit.index == index);
        let (status, config) = match (&planned.config, inherited) {
            (Some(_), Some(unit)) => ("done", Some(unit.config.clone())),
            (Some(config), None) => {
                let json =
                    serde_json::to_string(config).map_err(|_| ChapterAudioError::InvalidData)?;
                ("pending", Some(json))
            }
            (None, None) => ("empty", None),
            (None, Some(_)) => return Err(ChapterAudioError::InvalidData),
        };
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
            config: Set(config),
            status: Set(status.into()),
            media_id: Set(inherited.map(|unit| unit.media.clone())),
            duration_ms: Set(inherited.map(|unit| unit.duration)),
            error: Set(None),
            error_detail: Set(None),
        }
        .insert(&transaction)
        .await
        .map_err(write_failed)?;
    }
    if pending.next().is_some() {
        return Err(ChapterAudioError::InvalidData);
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
        for unit in staged {
            state.publish_media(&unit.media, state.unit_path(run_id, unit.index as u32));
        }
    }
    Ok(row)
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
    Ok(ChapterAudioRunView {
        id: row.id.clone(),
        project_id: row.project_id.clone(),
        chapter_id: row.chapter_id.clone(),
        chapter_title,
        status: ChapterAudioStatus::parse(&row.status).ok_or(ChapterAudioError::InvalidData)?,
        stage: row.stage.clone(),
        models: serde_json::from_str(&row.models).map_err(|_| ChapterAudioError::InvalidData)?,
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
    let rows = units(db, &row.id).await?;
    let start = chapter_start(&rows);
    let units = rows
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
            let config = unit_config(row, &u, start);
            let model = config.as_ref().map(|config| config.engine.model_view());
            let style = config.as_ref().and_then(|config| config.style.view());
            Ok(ChapterAudioUnitView {
                report: config.as_ref().and_then(|c| c.report),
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
                voice: config.map(|config| config.voice_ref(&u.voice)),
                model,
                style,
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

#[cfg(test)]
#[path = "store/tests/persistence.rs"]
mod tests;
