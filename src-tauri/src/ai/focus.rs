//! A draft has no history row. Once created, its session owns the model choice.
use super::{AiError, Configuration, PROTOCOL_VERSION, types::encode};
use crate::database::entity::ai_session;
use sea_orm::{
    ActiveModelTrait, ConnectionTrait, DatabaseConnection, DbBackend, EntityTrait, Set, Statement,
    TransactionTrait,
};

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AssistantFocus {
    pub id: String,
    pub known: bool,
    pub configuration: Option<Configuration>,
}

pub(super) async fn read(
    db: &impl ConnectionTrait,
    project: &str,
) -> Result<Option<AssistantFocus>, AiError> {
    let query = "SELECT f.session_id, s.id IS NOT NULL AS known, f.draft_configuration
        FROM assistant_focus f LEFT JOIN ai_sessions s ON s.id=f.session_id
        WHERE f.project_id=? AND (s.id IS NULL OR
            (s.project_id=f.project_id AND s.task_kind='project_assistant' AND s.protocol_version=?))";
    let row = db
        .query_one_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            query,
            [project.into(), PROTOCOL_VERSION.into()],
        ))
        .await?;
    row.map(|r| {
        let raw: Option<String> = r.try_get("", "draft_configuration")?;
        Ok(AssistantFocus {
            id: r.try_get("", "session_id")?,
            known: r.try_get("", "known")?,
            configuration: raw
                .map(|s| serde_json::from_str(&s))
                .transpose()
                .map_err(|_| AiError::StorageFailed)?,
        })
    })
    .transpose()
}

pub(super) async fn store(
    db: &impl ConnectionTrait,
    project: &str,
    id: &str,
    draft: Option<&Configuration>,
) -> Result<(), AiError> {
    let json = draft
        .map(serde_json::to_string)
        .transpose()
        .map_err(|_| AiError::InvalidRequest)?;
    let query =
        "INSERT INTO assistant_focus(project_id,session_id,draft_configuration) VALUES(?,?,?)
        ON CONFLICT(project_id) DO UPDATE SET session_id=excluded.session_id,
        draft_configuration=excluded.draft_configuration";
    db.execute_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        query,
        [project.into(), id.into(), json.into()],
    ))
    .await?;
    Ok(())
}

pub(super) async fn remember(
    db: &DatabaseConnection,
    project: &str,
    id: &str,
    known: bool,
    choice: Option<&Configuration>,
) -> Result<(), AiError> {
    uuid::Uuid::parse_str(id).map_err(|_| AiError::InvalidRequest)?;
    let tx = db.begin().await?;
    // Take the writer slot before checking whether a draft was created in flight.
    store(&tx, project, id, choice).await?;
    if let Some(session) = ai_session::Entity::find_by_id(id).one(&tx).await? {
        if session.project_id != project
            || session.protocol_version != PROTOCOL_VERSION
            || session.task_kind != "project_assistant"
            || session.chapter_id.is_some()
        {
            return Err(AiError::NotFound);
        }
        if let Some(configuration) = choice {
            let mut update: ai_session::ActiveModel = session.into();
            update.configuration = Set(encode(configuration)?);
            update.update(&tx).await?;
            store(&tx, project, id, None).await?;
        }
    } else if known {
        return Err(AiError::NotFound);
    }
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::{
        CreateSession, history, service,
        test_support::{fixture, request},
    };
    use super::*;

    #[tokio::test]
    async fn draft_transfers_without_phantom_history_and_older_session_resumes() {
        let (root, db, first) = fixture().await;
        let id = uuid::Uuid::new_v4().to_string();
        let mut choice = request(&first).configuration;
        choice.reasoning = Some(crate::llm::ReasoningSetting::High);
        remember(&db, "p", &id, false, Some(&choice)).await.unwrap();
        let page = history::sessions(&db, "p", None).await.unwrap();
        assert_eq!(page.sessions.len(), 1);
        let draft = page.focus.unwrap();
        assert!(!draft.known);
        assert_eq!(draft.configuration.as_ref(), Some(&choice));
        let created = service::create(
            &db,
            CreateSession {
                id,
                project_id: "p".into(),
                title: "Second".into(),
            },
        )
        .await
        .unwrap();
        assert_eq!(created.configuration.as_ref(), Some(&choice));
        assert!(
            remember(&db, "other", &first.id, false, Some(&choice))
                .await
                .is_err()
        );
        assert!(read(&db, "other").await.unwrap().is_none());
        remember(&db, "p", &first.id, true, Some(&choice))
            .await
            .unwrap();
        remember(&db, "p", &created.id, true, None).await.unwrap();
        remember(&db, "p", &first.id, true, None).await.unwrap();
        db.close().await.unwrap();
        let db = crate::database::open(&root.path().join("app.sqlite3"))
            .await
            .unwrap();
        let focus = history::sessions(&db, "p", None)
            .await
            .unwrap()
            .focus
            .unwrap();
        assert!(focus.known);
        assert_eq!(focus.id, first.id);
        let history = history::page(&db, &first.id, None, 20).await.unwrap();
        assert_eq!(history.session.configuration, Some(choice));
        assert!(history.runs.is_empty());
    }
}
