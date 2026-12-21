//! Bounded authoritative reads, independent of subscriptions and task dispatch.
use super::{types::decode, *};
use crate::database::entity::{ai_message, ai_run, ai_session};
use sea_orm::{
    ColumnTrait, DatabaseConnection, EntityTrait, PaginatorTrait, QueryFilter, QueryOrder,
    QuerySelect, QueryTrait, TransactionTrait,
};

pub(crate) async fn active_tasks(db: &DatabaseConnection) -> Result<u32, AiError> {
    ai_run::Entity::find()
        .filter(ai_run::Column::Status.is_in(["queued", "running", "cancelling"]))
        .filter(ai_run::Column::SessionId.in_subquery(current_sessions()))
        .count(db)
        .await?
        .try_into()
        .map_err(|_| AiError::StorageFailed)
}

pub(crate) async fn sessions(
    db: &DatabaseConnection,
    project: &str,
    before: Option<SessionCursor>,
) -> Result<SessionPage, AiError> {
    use sea_orm::Condition;
    let first_page = before.is_none();
    let mut query = ai_session::Entity::find()
        .filter(ai_session::Column::ProjectId.eq(project))
        .filter(ai_session::Column::ProtocolVersion.eq(super::PROTOCOL_VERSION))
        .filter(ai_session::Column::TaskKind.eq("project_assistant"));
    if let Some(cursor) = before {
        if cursor.created_at.len() > 40 || uuid::Uuid::parse_str(&cursor.id).is_err() {
            return Err(AiError::InvalidRequest);
        }
        query = query.filter(
            Condition::any()
                .add(ai_session::Column::CreatedAt.lt(cursor.created_at.clone()))
                .add(
                    Condition::all()
                        .add(ai_session::Column::CreatedAt.eq(cursor.created_at))
                        .add(ai_session::Column::Id.lt(cursor.id)),
                ),
        );
    }
    let mut rows = query
        .order_by_desc(ai_session::Column::CreatedAt)
        .order_by_desc(ai_session::Column::Id)
        .limit(33)
        .all(db)
        .await?;
    let more = rows.len() > 32;
    rows.truncate(32);
    let before = if more {
        rows.last().map(|r| SessionCursor {
            created_at: r.created_at.clone(),
            id: r.id.clone(),
        })
    } else {
        None
    };
    Ok(SessionPage {
        focus: if first_page {
            super::focus::read(db, project).await?
        } else {
            None
        },
        sessions: rows
            .into_iter()
            .map(session_info)
            .collect::<Result<_, _>>()?,
        before,
    })
}

pub(super) fn session_info(row: ai_session::Model) -> Result<SessionInfo, AiError> {
    if row.protocol_version != super::PROTOCOL_VERSION || row.task_kind != "project_assistant" {
        return Err(AiError::InvalidRequest);
    }
    Ok(SessionInfo {
        id: row.id,
        project_id: row.project_id,
        title: row.title,
        configuration: if row.configuration.is_null() {
            None
        } else {
            Some(decode(row.configuration)?)
        },
        context_compaction_run_id: row.context_compaction_run_id,
        budget: decode(row.budget)?,
        sequence: row
            .next_sequence
            .try_into()
            .map_err(|_| AiError::StorageFailed)?,
    })
}
// Creation uses fractional Unix seconds for ordering. Older records and
// completion timestamps use whole seconds.
fn whole_seconds(timestamp: &str) -> Option<u32> {
    let seconds = match timestamp.split_once('.') {
        Some((seconds, fraction))
            if (1..=9).contains(&fraction.len())
                && fraction.bytes().all(|digit| digit.is_ascii_digit()) =>
        {
            seconds
        }
        Some(_) => return None,
        None => timestamp,
    };
    seconds.parse().ok()
}

pub(super) fn run_info(row: ai_run::Model) -> Result<RunInfo, AiError> {
    let started_at_seconds = whole_seconds(&row.created_at);
    let elapsed_seconds = row
        .finished_at
        .as_deref()
        .and_then(whole_seconds)
        .and_then(|end| end.checked_sub(started_at_seconds?));
    Ok(RunInfo {
        started_at_seconds,
        elapsed_seconds,
        workspace_context: row.workspace_context.map(decode).transpose()?,
        id: row.id,
        session_id: row.session_id,
        retry_of: row.retry_of,
        status: RunStatus::parse(&row.status)?,
        configuration: decode(row.configuration)?,
        base_revision: row
            .base_revision
            .try_into()
            .map_err(|_| AiError::StorageFailed)?,
        budget: decode::<budget::Ledger>(row.budget)?.total()?,
        error: row.error.map(|error| {
            serde_json::from_value(serde_json::Value::String(error)).unwrap_or(RunFailure::Unknown)
        }),
    })
}

pub(crate) async fn page(
    db: &DatabaseConnection,
    session: &str,
    before: Option<u32>,
    limit: u32,
) -> Result<HistoryPage, AiError> {
    if limit == 0 || limit > 100 {
        return Err(AiError::InvalidRequest);
    }
    require_current(db, session).await?;
    let tx = db.begin().await?;
    let session = ai_session::Entity::find_by_id(session)
        .one(&tx)
        .await?
        .ok_or(AiError::NotFound)?;
    let mut query =
        ai_message::Entity::find().filter(ai_message::Column::SessionId.eq(&session.id));
    if let Some(before) = before {
        query = query.filter(ai_message::Column::Ordinal.lt(i64::from(before)));
    }
    let mut messages = query
        .order_by_desc(ai_message::Column::Ordinal)
        .limit(u64::from(limit) + 1)
        .all(&tx)
        .await?;
    let has_older = messages.len() > limit as usize;
    messages.truncate(limit as usize);
    messages.reverse();
    let before = if has_older {
        messages
            .first()
            .map(|m| m.ordinal.try_into().map_err(|_| AiError::StorageFailed))
            .transpose()?
    } else {
        None
    };
    // ai_runs is a SQLite rowid table. Insertion order also covers retries
    // that have not produced a message and is independent of the clock.
    let run = ai_run::Entity::find()
        .filter(ai_run::Column::SessionId.eq(&session.id))
        .order_by_desc(sea_orm::sea_query::Expr::cust("ai_runs.rowid"))
        .one(&tx)
        .await?;
    let run = run.map(run_info).transpose()?;
    let current_id = run.as_ref().map(|info| info.id.as_str());
    let ids: std::collections::BTreeSet<_> = messages
        .iter()
        .filter_map(|message| message.run_id.as_deref())
        .filter(|id| Some(*id) != current_id)
        .collect();
    let mut by_id = std::collections::BTreeMap::new();
    if !ids.is_empty() {
        for row in ai_run::Entity::find()
            .filter(ai_run::Column::SessionId.eq(&session.id))
            .filter(ai_run::Column::Id.is_in(ids))
            .all(&tx)
            .await?
        {
            by_id.insert(row.id.clone(), run_info(row)?);
        }
    }
    // Removing by ID yields each run once at its first message. The
    // current run comes last even when it has no message in this page.
    let runs: Vec<_> = messages
        .iter()
        .filter_map(|message| message.run_id.as_deref())
        .filter_map(|id| by_id.remove(id))
        .chain(run.iter().cloned())
        .collect();
    let contexts = runs
        .iter()
        .filter_map(|info| {
            info.workspace_context
                .as_ref()
                .map(|context| (info.id.clone(), context.clone()))
        })
        .collect();
    let interrupts = super::interrupts::pending(&tx, &session.id)
        .await?
        .into_iter()
        .map(|row| {
            let mut request = row.request;
            if request["reason"] == "casting_audition_approval"
                && let Some(metadata) = request["metadata"].as_object_mut()
            {
                // The action may be Auto. The interrupt row owns this approval.
                metadata.insert("castingRunId".into(), row.run_id.into());
            }
            request
        })
        .collect();
    let plan = super::plan::read(&tx, &session.id).await?;
    tx.commit().await?;
    for message in &messages {
        if !matches!(message.role.as_str(), "user" | "assistant")
            || (message.role == "user"
                && message
                    .parts
                    .parts()
                    .iter()
                    .any(|part| !matches!(part, messages::MessagePart::Text { .. })))
        {
            return Err(AiError::StorageFailed);
        }
    }
    let messages = messages
        .into_iter()
        .map(message_info)
        .collect::<Result<_, _>>()?;
    Ok(HistoryPage {
        plan,
        interrupts,
        contexts,
        session: session_info(session)?,
        messages,
        runs,
        run,
        before,
    })
}

fn message_info(row: ai_message::Model) -> Result<Message, AiError> {
    Ok(Message {
        usage: row.usage.map(decode).transpose()?,
        id: row.id,
        run_id: row.run_id,
        ordinal: row.ordinal.try_into().map_err(|_| AiError::StorageFailed)?,
        role: row.role,
        version: row.version.try_into().map_err(|_| AiError::StorageFailed)?,
        parts: row.parts,
        status: row.status,
    })
}

pub(crate) async fn trigger_text(
    db: &impl sea_orm::ConnectionTrait,
    session: &str,
    message_id: &str,
) -> Result<String, AiError> {
    let trigger = ai_message::Entity::find_by_id(message_id)
        .one(db)
        .await?
        .filter(|message| message.session_id == session && message.role == "user")
        .ok_or(AiError::InvalidRequest)?;
    Ok(trigger
        .parts
        .parts()
        .iter()
        .filter_map(|part| match part {
            messages::MessagePart::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect())
}

pub(crate) async fn require_current(
    db: &impl sea_orm::ConnectionTrait,
    id: &str,
) -> Result<(), AiError> {
    let session = ai_session::Entity::find_by_id(id)
        .one(db)
        .await?
        .ok_or(AiError::NotFound)?;
    if session.protocol_version != super::PROTOCOL_VERSION
        || session.task_kind != "project_assistant"
    {
        return Err(AiError::InvalidRequest);
    }
    Ok(())
}

pub(crate) fn current_sessions() -> sea_orm::sea_query::SelectStatement {
    ai_session::Entity::find()
        .select_only()
        .column(ai_session::Column::Id)
        .filter(ai_session::Column::ProtocolVersion.eq(super::PROTOCOL_VERSION))
        .filter(ai_session::Column::TaskKind.eq("project_assistant"))
        .into_query()
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SessionActivity {
    Running,
    Question,
    Approval,
}

#[derive(serde::Serialize, specta::Type)]
pub(crate) struct ActiveSession {
    pub id: String,
    pub title: String,
    pub activity: SessionActivity,
}

pub(crate) async fn session_activity(
    db: &DatabaseConnection,
    project: &str,
) -> Result<Vec<ActiveSession>, AiError> {
    use sea_orm::{ConnectionTrait, DbBackend, Statement};
    let rows = db.query_all_raw(Statement::from_sql_and_values(DbBackend::Sqlite,
        "SELECT s.id,s.title,CASE
         WHEN EXISTS(SELECT 1 FROM ai_interrupts WHERE session_id=s.id AND consumed_by IS NULL AND json_extract(request,'$.reason')=?) THEN 'approval'
         WHEN EXISTS(SELECT 1 FROM ai_interrupts WHERE session_id=s.id AND consumed_by IS NULL) THEN 'question'
         WHEN EXISTS(SELECT 1 FROM ai_runs WHERE session_id=s.id AND status IN ('queued','running','cancelling')) THEN 'running'
         END AS activity FROM ai_sessions s WHERE project_id=? AND task_kind='project_assistant' AND protocol_version=? AND activity IS NOT NULL ORDER BY (activity='running'), s.created_at DESC,s.id DESC",
        [crate::voice_binding::suggest::auditions::APPROVAL_REASON.into(),project.into(), super::PROTOCOL_VERSION.into()])).await?;
    rows.into_iter()
        .map(|row| {
            Ok(ActiveSession {
                id: row.try_get("", "id")?,
                title: row.try_get("", "title")?,
                activity: match row.try_get::<String>("", "activity")?.as_str() {
                    "approval" => SessionActivity::Approval,
                    "question" => SessionActivity::Question,
                    _ => SessionActivity::Running,
                },
            })
        })
        .collect()
}
