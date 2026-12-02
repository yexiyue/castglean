//! Fork an idle project's root conversation at a completed application reply.
use crate::{
    ai::{
        self, AiError, CreateSession, SessionInfo,
        messages::{MessagePart, MessageParts},
    },
    database::entity::{ai_message, ai_run, ai_session},
};
use rig_core::conversation::{AuthorKind, Change, MessageId, TurnEnd, TurnRecord};
use rig_memory::{LogRecord, MemoryStore, Store, Writer};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DatabaseConnection, DbBackend, EntityTrait,
    IntoActiveModel, QueryFilter, QueryOrder, Set, Statement, TransactionTrait,
};
use std::{collections::HashMap, sync::Arc};

use super::runner::ROOT;

const SOURCE: &str = "source";

pub(crate) async fn fork(
    db: &DatabaseConnection,
    source_id: &str,
    message_id: &str,
) -> Result<SessionInfo, AiError> {
    let tx = db.begin().await?;
    let row = ai_session::Entity::find_by_id(source_id)
        .one(&tx)
        .await?
        .ok_or(AiError::NotFound)?;
    let source = ai::history::session_info(row)?;
    if source.task_kind != "project_assistant" {
        return Err(AiError::InvalidRequest);
    }
    if ai_run::Entity::find()
        .filter(ai_run::Column::SessionId.eq(source_id))
        .filter(ai_run::Column::Status.is_in(["queued", "running", "cancelling"]))
        .one(&tx)
        .await?
        .is_some()
    {
        return Err(AiError::Busy);
    }
    let selected = ai_message::Entity::find_by_id(message_id)
        .one(&tx)
        .await?
        .filter(|row| {
            row.session_id == source_id && row.role == "assistant" && row.status == "complete"
        })
        .ok_or(AiError::InvalidRequest)?;
    let selected_boundary = selected.parts.fork_boundary().map(str::to_owned);
    let mut eligible = std::collections::HashSet::new();
    for row in ai_run::Entity::find()
        .filter(ai_run::Column::SessionId.eq(source_id))
        .filter(ai_run::Column::Status.eq("succeeded"))
        .all(&tx)
        .await?
    {
        let run = ai::history::run_info(row)?;
        if run.can_fork_reply() {
            eligible.insert(run.id);
        }
    }
    if selected_boundary.is_none()
        && !selected
            .run_id
            .as_ref()
            .is_some_and(|id| eligible.contains(id))
    {
        return Err(AiError::InvalidRequest);
    }
    let history = ai_message::Entity::find()
        .filter(ai_message::Column::SessionId.eq(source_id))
        .filter(ai_message::Column::Ordinal.lte(selected.ordinal))
        .order_by_asc(ai_message::Column::Ordinal)
        .all(&tx)
        .await?;
    let bytes = tx
        .query_one_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT bytes FROM rig_session_storage WHERE session_id = ? AND is_log AND name = ?",
            [source_id.into(), ROOT.into()],
        ))
        .await?
        .ok_or(AiError::InvalidRequest)?
        .try_get::<Vec<u8>>("", "bytes")?;
    let (log, boundaries) = tauri::async_runtime::spawn_blocking(move || {
        let store = Arc::new(MemoryStore::default());
        store
            .append_log(SOURCE, 0, &bytes)
            .map_err(|_| AiError::StorageFailed)?;
        let boundaries = reply_boundaries(&*store)?;
        let answer = if let Some(id) = selected_boundary {
            id.parse::<MessageId>()
                .map_err(|_| AiError::StorageFailed)?
        } else {
            *boundaries
                .get(selected.run_id.as_deref().ok_or(AiError::InvalidRequest)?)
                .ok_or(AiError::InvalidRequest)?
        };
        let (writer, _) = Writer::open(store.clone()).map_err(|_| AiError::StorageFailed)?;
        writer.start();
        let branch = writer
            .fork_log(SOURCE, ROOT, Some(answer))
            .map_err(|_| AiError::StorageFailed)?;
        // Keep the native turn history and fresh lineage. Execution settings and waits belong to the original world.
        for key in branch.saved.keys() {
            writer.save_value(ROOT, key, None, false);
        }
        writer.flush().map_err(|_| AiError::StorageFailed)?;
        Ok::<_, AiError>((
            store.read_log(ROOT).map_err(|_| AiError::StorageFailed)?,
            boundaries,
        ))
    })
    .await
    .map_err(|_| AiError::StorageFailed)??;
    // Rig records images as quoted blob:<content hash> references. Read only files inside this cut.
    let blobs = tx.query_all_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        r#"SELECT name, bytes FROM rig_session_storage WHERE session_id = ? AND NOT is_log
           AND name LIKE 'blobs/%' AND instr(?, CAST('"blob:' || substr(name,7) || '"' AS BLOB)) > 0"#,
        [source_id.into(), log.as_slice().into()],
    )).await?;
    tx.commit().await?;
    let id = uuid::Uuid::new_v4().to_string();
    let tx = db.begin().await?;
    let branch = ai::service::create_in(
        &tx,
        CreateSession {
            id: id.clone(),
            project_id: source.project_id,
            chapter_id: None,
            task_kind: source.task_kind,
            title: source.title,
        },
    )
    .await?;
    for mut row in history {
        if row.role == "assistant"
            && row.status == "complete"
            && row.parts.fork_boundary().is_none()
            && let Some(answer) = row
                .run_id
                .as_ref()
                .filter(|id| eligible.contains(*id))
                .and_then(|id| boundaries.get(id))
        {
            let mut saved = row.parts.parts().to_vec();
            saved.push(MessagePart::ForkBoundary {
                message_id: answer.to_string(),
            });
            row.parts = MessageParts::new(saved).map_err(|_| AiError::StorageFailed)?;
        }
        let mut row = row.into_active_model();
        row.id = Set(uuid::Uuid::new_v4().to_string());
        row.session_id = Set(id.clone());
        row.run_id = Set(None);
        row.insert(&tx).await?;
    }
    let mut files = vec![(ROOT.to_owned(), true, log)];
    for row in blobs {
        files.push((row.try_get("", "name")?, false, row.try_get("", "bytes")?));
    }
    for (name, log, bytes) in files {
        tx.execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO rig_session_storage(session_id, is_log, name, bytes) VALUES (?, ?, ?, ?)",
            [id.clone().into(), log.into(), name.into(), bytes.into()],
        ))
        .await?;
    }
    tx.commit().await?;
    Ok(branch)
}

/// Several native turns (including child reports) can belong to one application reply.
fn reply_boundaries(store: &dyn Store) -> Result<HashMap<String, MessageId>, AiError> {
    let mut current = None;
    let mut answers = HashMap::new();
    for (_, record) in rig_memory::history(store, SOURCE).map_err(|_| AiError::StorageFailed)? {
        let LogRecord::Change(record) = record else {
            continue;
        };
        match record.change {
            Change::Push { entries } => {
                for request in entries
                    .iter()
                    .filter_map(|entry| entry.author.as_ref())
                    .filter(|author| author.kind == AuthorKind::User)
                    .filter_map(|author| author.request.as_ref())
                    .filter(|request| !request.0.starts_with("supervision/"))
                {
                    current = Some(request.0.clone());
                }
            }
            Change::Aside {
                aside: Some(aside), ..
            } => {
                if let Some(request) = &current
                    && let Some(TurnEnd::Answered { answer: Some(id) }) =
                        TurnRecord::of(&aside).and_then(|turn| turn.end)
                {
                    answers.insert(request.clone(), id);
                }
            }
            _ => {}
        }
    }
    Ok(answers)
}
