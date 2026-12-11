//! Durable follow-ups. Starting a normal run and consuming its queue item share a transaction.
use super::{
    AiError, Configuration, StartRun, Trigger, WorkspaceAction, WorkspaceContext, service,
};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct QueuedMessage {
    pub id: String,
    pub text: String,
    pub configuration: Configuration,
    pub confirm_rebind: bool,
    pub expected_project_revision: u32,
    pub workspace_context: WorkspaceContext,
}

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
pub(crate) struct MessageQueueChanged {
    pub session: String,
}

pub(crate) fn notify(app: &tauri::AppHandle, session: &str) {
    use tauri_specta::Event;
    let _ = MessageQueueChanged {
        session: session.into(),
    }
    .emit(app);
}

#[derive(Default, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Document {
    items: Vec<QueuedMessage>,
    paused: bool,
    resumed_after: Option<String>,
    last_started: Option<String>,
}

#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MessageQueue {
    pub revision: u32,
    pub items: Vec<QueuedMessage>,
    pub paused: bool,
    pub latest_run_id: Option<String>,
    pub last_started: Option<String>,
}

#[derive(Deserialize, specta::Type)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum QueueEdit {
    Add {
        item: Box<QueuedMessage>,
    },
    Edit {
        id: String,
        text: String,
    },
    Remove {
        id: String,
    },
    Move {
        id: String,
        index: u32,
    },
    Resume {
        configuration: Configuration,
        revision: u32,
    },
}

async fn load(
    db: &impl ConnectionTrait,
    session: &str,
) -> Result<(u32, Document, Option<(String, String)>), AiError> {
    let row = db.query_one_raw(Statement::from_sql_and_values(DbBackend::Sqlite,
        "SELECT q.revision,q.document,r.id,r.status FROM ai_sessions s
         LEFT JOIN ai_message_queues q ON q.session_id=s.id
         LEFT JOIN ai_runs r ON r.rowid=(SELECT rowid FROM ai_runs WHERE session_id=s.id ORDER BY rowid DESC LIMIT 1)
         WHERE s.id=? AND s.task_kind='project_assistant' AND s.protocol_version=?",
        [session.into(), super::PROTOCOL_VERSION.into()],
    )).await?.ok_or(AiError::NotFound)?;
    let document = row
        .try_get::<Option<String>>("", "document")?
        .map(|s| serde_json::from_str(&s))
        .transpose()
        .map_err(|_| AiError::StorageFailed)?
        .unwrap_or_default();
    let run = row
        .try_get::<Option<String>>("", "id")?
        .zip(row.try_get("", "status")?);
    Ok((
        row.try_get::<Option<u32>>("", "revision")?.unwrap_or(0),
        document,
        run,
    ))
}

impl Document {
    fn snapshot(self, revision: u32, latest_run_id: Option<String>) -> MessageQueue {
        MessageQueue {
            revision,
            items: self.items,
            paused: self.paused,
            last_started: self.last_started,
            latest_run_id,
        }
    }
}

pub(crate) async fn read(
    db: &impl ConnectionTrait,
    session: &str,
) -> Result<MessageQueue, AiError> {
    let (revision, doc, run) = load(db, session).await?;
    Ok(doc.snapshot(revision, run.map(|(id, _)| id)))
}

async fn save(
    db: &impl ConnectionTrait,
    session: &str,
    revision: u32,
    doc: &Document,
) -> Result<u32, AiError> {
    let revision = revision.checked_add(1).ok_or(AiError::StorageFailed)?;
    let value = serde_json::to_string(doc).map_err(|_| AiError::StorageFailed)?;
    db.execute_raw(Statement::from_sql_and_values(DbBackend::Sqlite,
        "INSERT INTO ai_message_queues VALUES(?,?,?) ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision, document=excluded.document",
        [session.into(), revision.into(), value.into()],
    )).await?;
    Ok(revision)
}

fn check_text(text: &str) -> Result<(), AiError> {
    if text.trim().is_empty() || text.len() > 64 * 1024 || text.contains('\0') {
        Err(AiError::InvalidRequest)
    } else {
        Ok(())
    }
}

pub(crate) async fn edit(
    db: &DatabaseConnection,
    session: &str,
    expected: u32,
    edit: QueueEdit,
) -> Result<MessageQueue, AiError> {
    let tx = db.begin().await?;
    service::lock_session(&tx, session).await?;
    let (revision, mut doc, run) = load(&tx, session).await?;
    if revision != expected {
        return Err(AiError::Conflict);
    }
    let index_of = |id: &str| {
        doc.items
            .iter()
            .position(|i| i.id == id)
            .ok_or(AiError::Conflict)
    };
    match edit {
        QueueEdit::Add { item } => {
            check_text(&item.text)?;
            if doc.items.len() >= 32
                || uuid::Uuid::parse_str(&item.id).is_err()
                || index_of(&item.id).is_ok()
                || item.workspace_context.action != WorkspaceAction::Auto
                || item.configuration.revision == 0
            {
                return Err(AiError::InvalidRequest);
            }
            if db_run_exists(&tx, &item.id).await? {
                return Err(AiError::Conflict);
            }
            doc.items.push(*item);
        }
        QueueEdit::Edit { id, text } => {
            check_text(&text)?;
            let index = index_of(&id)?;
            doc.items[index].text = text;
        }
        QueueEdit::Remove { id } => {
            let index = index_of(&id)?;
            doc.items.remove(index);
        }
        QueueEdit::Move { id, index } => {
            if index as usize >= doc.items.len() {
                return Err(AiError::InvalidRequest);
            }
            let old = index_of(&id)?;
            let item = doc.items.remove(old);
            doc.items.insert(index as usize, item);
        }
        QueueEdit::Resume {
            configuration,
            revision,
        } => {
            let head = doc
                .items
                .first_mut()
                .filter(|_| doc.paused)
                .ok_or(AiError::Conflict)?;
            head.configuration = configuration;
            head.confirm_rebind = true;
            head.expected_project_revision = revision;
            doc.resumed_after = run.as_ref().map(|r| r.0.clone());
            doc.paused = false;
        }
    }
    if doc.items.is_empty() {
        doc.paused = false;
        doc.resumed_after = None;
    }
    let revision = save(&tx, session, revision, &doc).await?;
    tx.commit().await?;
    Ok(doc.snapshot(revision, run.map(|(id, _)| id)))
}

async fn db_run_exists(db: &impl ConnectionTrait, id: &str) -> Result<bool, AiError> {
    Ok(db
        .query_one_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id FROM ai_runs WHERE id=?",
            [id.into()],
        ))
        .await?
        .is_some())
}

pub(crate) async fn eligible(db: &DatabaseConnection) -> Result<Vec<String>, AiError> {
    let rows = db.query_all_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT q.session_id FROM ai_message_queues q JOIN ai_sessions s ON s.id=q.session_id
         WHERE s.protocol_version=? AND json_array_length(q.document,'$.items')>0 AND json_extract(q.document,'$.paused')=0
         AND NOT EXISTS(SELECT 1 FROM ai_runs r WHERE r.session_id=s.id AND r.status IN ('running','queued','cancelling'))
         AND NOT EXISTS(SELECT 1 FROM ai_interrupts i WHERE i.session_id=s.id AND i.consumed_by IS NULL)",
        [super::PROTOCOL_VERSION.into()],
    )).await?;
    rows.into_iter()
        .map(|r| Ok(r.try_get("", "session_id")?))
        .collect()
}

pub(crate) async fn advance<L>(
    db: &DatabaseConnection,
    session: &str,
    acquire: impl AsyncFnOnce(Configuration) -> Result<Option<L>, AiError>,
) -> Result<bool, AiError> {
    let (expected_revision, queue, _) = load(db, session).await?;
    let Some(head) = queue.items.into_iter().next().filter(|_| !queue.paused) else {
        return Ok(false);
    };
    // Configuration lookup can touch disk. Keep its lease through commit, and
    // never use it for a head that changed while we were acquiring the lease.
    let lease = acquire(head.configuration).await?;
    let tx = db.begin().await?;
    service::lock_session(&tx, session).await?;
    let (revision, mut doc, run) = load(&tx, session).await?;
    if revision != expected_revision {
        return Ok(false);
    }
    let Some(head) = doc.items.first() else {
        return Ok(false);
    };
    if doc.paused || !super::interrupts::pending(&tx, session).await?.is_empty() {
        return Ok(false);
    }
    if let Some((id, status)) = &run {
        if matches!(
            status.as_str(),
            "queued" | "running" | "cancelling" | "waiting_for_input"
        ) {
            return Ok(false);
        }
        if status != "succeeded" && doc.resumed_after.as_ref() != Some(id) {
            doc.paused = true;
        }
    }
    if !doc.paused && lease.is_some() {
        let request = StartRun {
            resume: vec![],
            workspace_context: Some(head.workspace_context.clone()),
            session_id: session.into(),
            request_id: head.id.clone(),
            configuration: head.configuration.clone(),
            confirm_rebind: head.confirm_rebind,
            expected_project_revision: head.expected_project_revision,
            trigger: Trigger::Message {
                message: head.text.clone(),
            },
        };
        match service::start_desktop(&tx, request, None, None).await {
            Ok(run) => {
                doc.last_started = Some(run.id);
                doc.items.remove(0);
                doc.resumed_after = None;
            }
            Err(AiError::Busy) => return Ok(false),
            Err(AiError::StorageFailed) => return Err(AiError::StorageFailed),
            Err(_) => doc.paused = true,
        }
    } else {
        doc.paused = true;
    }
    save(&tx, session, revision, &doc).await?;
    tx.commit().await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::{
        self,
        test_support::{fixture, request, sql},
    };

    #[tokio::test]
    async fn queue_keeps_order_survives_restart_and_admits_each_message_once() {
        let (root, db, session) = fixture().await;
        sql(&db, "UPDATE ai_sessions SET task_kind='project_assistant'").await;
        let id = &session.id;
        let add = |text: &str| QueueEdit::Add {
            item: Box::new(QueuedMessage {
                id: uuid::Uuid::new_v4().to_string(),
                text: text.into(),
                configuration: request(&session).configuration,
                expected_project_revision: 1,
                confirm_rebind: false,
                workspace_context: WorkspaceContext {
                    action: WorkspaceAction::Auto,
                    chapter_id: None,
                    selection: None,
                    analysis_base_revision: None,
                },
            }),
        };
        let one = edit(&db, id, 0, add("first")).await.unwrap();
        let first = one.items[0].id.clone();
        let two = edit(&db, id, 1, add("second")).await.unwrap();
        let second = two.items[1].id.clone();
        assert_eq!(
            edit(&db, id, 1, QueueEdit::Remove { id: first.clone() })
                .await
                .unwrap_err(),
            AiError::Conflict
        );
        edit(
            &db,
            id,
            2,
            QueueEdit::Move {
                id: second.clone(),
                index: 0,
            },
        )
        .await
        .unwrap();
        edit(
            &db,
            id,
            3,
            QueueEdit::Edit {
                id: second.clone(),
                text: "edited".into(),
            },
        )
        .await
        .unwrap();
        db.close().await.unwrap();
        let db = crate::database::open(&root.path().join("app.sqlite3"))
            .await
            .unwrap();
        assert_eq!(read(&db, id).await.unwrap().items[0].text, "edited");
        let changed_during_admission = advance(&db, id, async |_| {
            edit(
                &db,
                id,
                4,
                QueueEdit::Edit {
                    id: second.clone(),
                    text: "updated during admission".into(),
                },
            )
            .await?;
            Ok(Some(()))
        })
        .await
        .unwrap();
        assert!(!changed_during_admission);
        assert_eq!(
            read(&db, id).await.unwrap().items[0].text,
            "updated during admission"
        );
        let (a, b) = tokio::join!(
            advance(&db, id, async |_| Ok(Some(()))),
            advance(&db, id, async |_| Ok(Some(())))
        );
        assert_ne!(a.unwrap(), b.unwrap());
        assert_eq!(
            read(&db, id).await.unwrap().latest_run_id,
            Some(second.clone())
        );
        assert!(eligible(&db).await.unwrap().is_empty());
        sql(&db, "UPDATE ai_runs SET status='failed'").await;
        advance(&db, id, async |_| Ok(Some(()))).await.unwrap();
        let paused = read(&db, id).await.unwrap();
        assert!(paused.paused);
        assert_eq!(paused.items[0].id, first);
        edit(
            &db,
            id,
            paused.revision,
            QueueEdit::Resume {
                configuration: request(&session).configuration,
                revision: 1,
            },
        )
        .await
        .unwrap();
        db.execute_raw(Statement::from_sql_and_values(DbBackend::Sqlite,
            "INSERT INTO ai_interrupts(id,session_id,run_id,request) VALUES ('decision',?,?,json_object('reason','casting_audition_approval'))",
            [id.as_str().into(),second.into()])).await.unwrap();
        assert!(eligible(&db).await.unwrap().is_empty());
        assert!(!advance(&db, id, async |_| Ok(Some(()))).await.unwrap());
        let activity = ai::history::session_activity(&db, "p").await.unwrap();
        assert!(matches!(
            activity[0].activity,
            ai::history::SessionActivity::Approval
        ));
        assert!(
            ai::history::session_activity(&db, "other")
                .await
                .unwrap()
                .is_empty()
        );
        sql(&db, "DELETE FROM ai_interrupts").await;
        assert!(advance(&db, id, async |_| Ok(Some(()))).await.unwrap());
        let state = read(&db, id).await.unwrap();
        assert!(state.items.is_empty());
        assert_eq!(state.latest_run_id, Some(first));
    }
}
