//! Read run history and eligibility without starting work.
use super::*;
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

pub(in crate::chapter_audio) async fn adopted(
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

pub(in crate::chapter_audio) fn complete_units(
    state: &ChapterAudioState,
    units: &[unit::Model],
) -> bool {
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

pub(super) fn covers_source(
    row: &run::Model,
    units: &[unit::Model],
    source: &SourceBinding,
) -> bool {
    row.source_id == source.source_id
        && row.source_sha256 == source.sha256
        && units.first().map(|unit| unit.range_start as u32) == Some(source.start)
        && units.last().map(|unit| unit.range_end as u32) == Some(source.end)
}

pub(in crate::chapter_audio) async fn matches_current_source(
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
