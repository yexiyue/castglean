//! Apply transactional transitions to existing chapter runs and units.
use super::*;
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

/// Freeze a decision before synthesis. A failed or cancelled call can then
/// be resumed without needing to load the classifier again.
pub(in crate::chapter_audio) async fn freeze_style(
    db: &impl ConnectionTrait,
    unit: &unit::Model,
    config: &UnitConfig,
) -> Result<(), ChapterAudioError> {
    let json = serde_json::to_string(config).map_err(|_| ChapterAudioError::InvalidData)?;
    let updated = unit::Entity::update_many()
        .col_expr(unit::Column::Config, sea_orm::sea_query::Expr::val(json))
        .filter(unit::Column::Id.eq(&unit.id))
        .filter(
            unit::Column::Config.eq(unit
                .config
                .as_deref()
                .ok_or(ChapterAudioError::InvalidData)?),
        )
        .exec(db)
        .await
        .map_err(write_failed)?;
    if updated.rows_affected != 1 {
        return Err(ChapterAudioError::Conflict);
    }
    Ok(())
}

/// 单元完成：产物引用、时长与任务计数同事务提交。`media` 为空表示空白单元。
pub(crate) async fn complete_unit(
    db: &DatabaseConnection,
    run_id: &str,
    unit_id: &str,
    media: Option<(&str, f64)>,
) -> Result<run::Model, ChapterAudioError> {
    complete_measured(db, run_id, unit_id, media, None).await
}

pub(in crate::chapter_audio) async fn complete_measured(
    db: &DatabaseConnection,
    run_id: &str,
    unit_id: &str,
    media: Option<(&str, f64)>,
    config: Option<&UnitConfig>,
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
        if let Some(config) = config {
            row.config = Set(Some(
                serde_json::to_string(config).map_err(|_| ChapterAudioError::InvalidData)?,
            ));
        }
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
    } else if crate::chapter_audio::arrangement::valid(&transaction, &current).await? {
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
    row.error_detail = Set(finish.detail);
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

pub(in crate::chapter_audio) async fn retake_artifact(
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
    let rows = units(db, &row.id).await?;
    let start = chapter_start(&rows);
    let unit = rows
        .into_iter()
        .find(|unit| {
            u32::try_from(unit.index) == Ok(index)
                && unit.status == "done"
                && state.readable_unit(unit)
        })
        .ok_or(ChapterAudioError::NotFound)?;
    let config = unit_config(row, &unit, start).ok_or(ChapterAudioError::InvalidData)?;
    let engine = config.engine;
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
        reference_fingerprint: None,
        id: format!("retake:{}", unit.id),
        project: row.project_id.clone(),
        target,
        language,
        backend: engine.backend,
        model: engine.model,
        revision: engine.text_semantics,
        voice: if config.reference.is_some() {
            format!("library:{}", unit.voice)
        } else {
            unit.voice
        },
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
            if !crate::chapter_audio::arrangement::valid(&tx, &row).await? {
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

/// 续跑：失败/未做单元回到待合成，已完成单元与音频原样保留；
/// 计数回到“仅已完成”，空白单元在再次经过时计入。
pub(crate) async fn resume(
    db: &DatabaseConnection,
    run_id: &str,
    source_check: SourceCheck<'_>,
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
    if source_check.current() {
        source_check
            .references(&transaction, &current.project_id, &current.chapter_id)
            .await?;
        let project_id = &current.project_id;
        let chapter_id = &current.chapter_id;
        let source = admission_source(&transaction, project_id, chapter_id, run_id).await?;
        if !query::covers_source(&current, &units(&transaction, run_id).await?, &source)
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
