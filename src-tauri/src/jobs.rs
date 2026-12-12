//! Queue infrastructure; application run state remains authoritative in the application tables.
use apalis_sqlite::SqliteStorage;
use sea_orm::DatabaseConnection;
use serde::{Deserialize, Serialize};
use tauri::Manager;
mod consumer;
mod owner;
pub(crate) use owner::{RuntimeOwner, acquire_owner};
mod runtime;
pub(crate) use runtime::Runtime;

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub(crate) enum RunJob {
    Assistant { run_id: String },
    Analysis { job_id: String },
}
impl RunJob {
    fn assistant(id: &str) -> Self {
        Self::Assistant {
            run_id: id.to_owned(),
        }
    }
}

async fn setup(db: &DatabaseConnection) -> anyhow::Result<()> {
    // The app owns pool pragmas. SqliteStorage::setup additionally sets
    // synchronous=OFF on a shared connection, so use its schema migrator only.
    SqliteStorage::migrations()
        .run(db.get_sqlite_connection_pool())
        .await?;
    Ok(())
}

pub(crate) fn init(app: &tauri::AppHandle, owner: RuntimeOwner) -> anyhow::Result<()> {
    let root = crate::storage::data(app);
    let db = app.state::<DatabaseConnection>();
    tauri::async_runtime::block_on(setup(db.inner()))?;
    tauri::async_runtime::block_on(crate::chapter_analysis::jobs::interrupt_batch_jobs(
        db.inner(),
    ))?;
    tauri::async_runtime::block_on(crate::ai::runs::interrupt_previous(db.inner(), &owner.id))?;
    if tauri::async_runtime::block_on(crate::voice_binding::suggest::auditions::recover_assets(
        app,
        db.inner(),
    ))
    .is_err()
    {
        tracing::warn!(event = "casting_preview_recovery_failed");
    }
    let queue = SqliteStorage::<RunJob>::new(db.get_sqlite_connection_pool());
    let catalog_app = app.clone();
    let runtime = Runtime::new(
        owner,
        db.inner().clone(),
        root.join("project-sources"),
        app.state::<std::sync::Arc<crate::llm::LlmState>>()
            .inner()
            .clone(),
        Some(std::sync::Arc::new(move || {
            crate::voice_binding::catalog_snapshot(&catalog_app)
        })),
    );
    runtime.attach_app(app.clone())?;
    app.manage(runtime.clone());
    tauri::async_runtime::spawn(runtime.stream().watch());
    tauri::async_runtime::spawn(consumer::supervise(runtime.clone(), queue.clone()));
    tauri::async_runtime::spawn(async move { runtime.dispatch_forever(queue).await });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm::{ConnectionTrait, DbBackend, Statement, TransactionTrait};

    #[tokio::test]
    async fn queue_schema_preserves_pragmas_on_every_shared_pool_connection() {
        let root = tempfile::tempdir().unwrap();
        let db = crate::database::open(&root.path().join("app.sqlite3"))
            .await
            .unwrap();
        setup(&db).await.unwrap();
        setup(&db).await.unwrap();
        let mut connections = Vec::new();
        for _ in 0..4 {
            connections.push(db.begin().await.unwrap());
        }
        for connection in connections {
            for (pragma, expected) in [
                ("foreign_keys", 1),
                ("synchronous", 1),
                ("busy_timeout", 5000),
            ] {
                let row = connection
                    .query_one_raw(Statement::from_string(
                        DbBackend::Sqlite,
                        format!("PRAGMA {pragma}"),
                    ))
                    .await
                    .unwrap()
                    .unwrap();
                assert_eq!(
                    row.try_get_by_index::<i32>(0).unwrap(),
                    expected,
                    "{pragma}"
                );
            }
            let row = connection
                .query_one_raw(Statement::from_string(
                    DbBackend::Sqlite,
                    "PRAGMA journal_mode",
                ))
                .await
                .unwrap()
                .unwrap();
            assert_eq!(row.try_get_by_index::<String>(0).unwrap(), "wal");
            connection.rollback().await.unwrap();
        }
    }
    #[test]
    fn a_live_runtime_owner_prevents_a_second_startup_recovery() {
        let root = tempfile::tempdir().unwrap();
        let owner = acquire_owner(root.path()).unwrap();
        let first = owner.id.clone();
        assert!(acquire_owner(root.path()).is_err());
        drop(owner);
        assert_ne!(acquire_owner(root.path()).unwrap().id, first);
    }
}
