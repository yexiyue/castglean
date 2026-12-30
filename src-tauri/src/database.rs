//! Application database connection and entity-first schema initialization.
pub(crate) mod entity;
mod reset;
mod schema;
pub(crate) use reset::archive_incompatible;

use apalis_sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sea_orm::DatabaseConnection;
use std::{path::Path, time::Duration};
use tauri::Manager;

const DATABASE_FILE: &str = "castglean.sqlite3";

#[derive(Debug, thiserror::Error)]
#[error("unsupported database schema version: {version}")]
pub(crate) struct UnsupportedSchema {
    pub(crate) version: i64,
}

pub(crate) async fn open(path: &Path) -> anyhow::Result<DatabaseConnection> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .foreign_keys(true)
        .journal_mode("wal".parse()?)
        .synchronous("normal".parse()?)
        .busy_timeout(Duration::from_secs(5));
    let pool = SqlitePoolOptions::new()
        .max_connections(4)
        .connect_with(options)
        .await?;
    let db = DatabaseConnection::from(pool);
    if let Err(error) = schema::initialize(&db).await {
        db.close().await?;
        return Err(error);
    }
    Ok(db)
}

pub(crate) fn init(app: &tauri::AppHandle) -> anyhow::Result<()> {
    let root = crate::storage::data(app);
    let started = std::time::Instant::now();
    let db = tauri::async_runtime::block_on(open(&root.join(DATABASE_FILE)))?;
    let version = tauri::async_runtime::block_on(async {
        use sea_orm::{ConnectionTrait, Statement};
        db.query_one_raw(Statement::from_string(
            sea_orm::DbBackend::Sqlite,
            "PRAGMA user_version",
        ))
        .await
        .ok()
        .flatten()
        .and_then(|row| row.try_get::<i64>("", "user_version").ok())
        .unwrap_or(0)
    });
    tracing::info!(
        event = "database_ready",
        schema = version,
        duration_ms = started.elapsed().as_millis() as u64,
    );
    app.manage(db);
    Ok(())
}

#[cfg(test)]
pub(crate) use tests::restore_v25_audio_schema;

#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm::{ConnectionTrait, DbBackend, EntityTrait, Statement};

    async fn execute(db: &DatabaseConnection, sql: &str) -> Result<(), sea_orm::DbErr> {
        db.execute_raw(Statement::from_string(DbBackend::Sqlite, sql))
            .await?;
        Ok(())
    }

    /// Downgrade the empty audio table before testing any migration from v19–25.
    pub(crate) async fn restore_v25_audio_schema(db: &DatabaseConnection) -> anyhow::Result<()> {
        for sql in [
            "ALTER TABLE chapter_audio_runs DROP COLUMN models",
            "ALTER TABLE chapter_audio_runs ADD COLUMN backend TEXT NOT NULL",
            "ALTER TABLE chapter_audio_runs ADD COLUMN model TEXT NOT NULL",
            "ALTER TABLE chapter_audio_runs ADD COLUMN device TEXT NOT NULL",
            "ALTER TABLE chapter_audio_runs ADD COLUMN text_semantics TEXT NOT NULL",
            "ALTER TABLE chapter_audio_runs ADD COLUMN models TEXT",
        ] {
            execute(db, sql).await?;
        }
        Ok(())
    }

    async fn fixture() -> (tempfile::TempDir, DatabaseConnection) {
        let root = tempfile::tempdir().unwrap();
        let db = open(&root.path().join("test.sqlite3")).await.unwrap();
        execute(&db, "INSERT INTO projects VALUES ('p', 'Title', '', 1, 'importing', '1', '1'), ('other', 'Other', '', 1, 'importing', '1', '1')").await.unwrap();
        (root, db)
    }

    #[tokio::test]
    async fn v28_preserves_jobs_and_adds_failure() {
        let (_root, db) = fixture().await;
        execute(&db, "ALTER TABLE analysis_jobs DROP COLUMN failure")
            .await
            .unwrap();
        execute(&db, "INSERT INTO analysis_inputs(id,project_id,chapter_id,content) VALUES ('j','p','c','{}')").await.unwrap();
        execute(&db, r#"INSERT INTO analysis_jobs
            (id,project_id,chapter_id,batch_id,status,generation,dispatch_after,checkpoint,budget,created_at)
            VALUES ('j','p','c','b','failed',1,0,'{"window":3}','{}','1')"#).await.unwrap();
        execute(&db, "PRAGMA user_version=28").await.unwrap();
        schema::initialize(&db).await.unwrap();
        schema::initialize(&db).await.unwrap();
        let job = entity::analysis_job::Entity::find_by_id("j")
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(job.status, "failed");
        assert_eq!(job.checkpoint, Some(serde_json::json!({"window":3})));
        assert_eq!(job.failure, None);
    }

    #[tokio::test]
    async fn v27_adds_assistant_focus_without_replacing_sessions() {
        let (_root, db) = fixture().await;
        session(&db, "preserved").await;
        execute(&db, "DROP TABLE assistant_focus").await.unwrap();
        execute(&db, "PRAGMA user_version=27").await.unwrap();
        schema::initialize(&db).await.unwrap();
        schema::initialize(&db).await.unwrap();
        execute(&db, "INSERT INTO assistant_focus(project_id,session_id) SELECT project_id,id FROM ai_sessions").await.unwrap();
        let rows = db
            .query_all_raw(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT session_id FROM assistant_focus",
            ))
            .await
            .unwrap();
        assert_eq!(
            rows[0].try_get::<String>("", "session_id").unwrap(),
            "preserved"
        );
    }

    #[tokio::test]
    async fn v26_adds_chapter_emotions_and_cascades_only_the_deleted_project() {
        let (_root, db) = fixture().await;
        execute(&db, "DROP TABLE chapter_emotions").await.unwrap();
        execute(&db, "PRAGMA user_version=26").await.unwrap();
        schema::initialize(&db).await.unwrap();
        schema::initialize(&db).await.unwrap();
        execute(
            &db,
            "INSERT INTO chapter_emotions SELECT id, 'chapter', '{}' FROM projects",
        )
        .await
        .unwrap();
        execute(&db, "DELETE FROM projects WHERE id='p'")
            .await
            .unwrap();
        let rows = db
            .query_all_raw(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT project_id FROM chapter_emotions",
            ))
            .await
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(
            rows[0].try_get::<String>("", "project_id").unwrap(),
            "other"
        );
    }

    async fn session(db: &DatabaseConnection, id: &str) {
        db.execute_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO ai_sessions (id, project_id, chapter_id, task_kind, title, configuration, budget, next_sequence, created_at, updated_at, protocol_version) VALUES (?, 'p', NULL, 'chapter_splitting', '', '{}', '{}', 0, '1', '1', 1)",
        [id.into()],
    )).await.unwrap();
    }

    async fn run(
        db: &DatabaseConnection,
        id: &str,
        session: &str,
        request: &str,
        status: &str,
    ) -> Result<(), sea_orm::DbErr> {
        db.execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO ai_runs (
            id, session_id, trigger_message_id, request_id, request_hash, status,
            configuration, base_revision, source_hashes, budget, dispatch_after,
            generation, cancel_requested, created_at
        ) VALUES (?, ?, 'user', ?, 'hash', ?, '{}', 1, '{}', '{}', 0, 0, false, '1')",
            [id.into(), session.into(), request.into(), status.into()],
        ))
        .await?;
        Ok(())
    }

    #[tokio::test]
    async fn v25_preserves_audio_and_does_not_repeat_the_job_migration() -> anyhow::Result<()> {
        let (_root, db) = fixture().await;
        restore_v25_audio_schema(&db).await?;
        session(&db, "unchanged").await;
        run(&db, "agent", "unchanged", "request", "running").await?;
        execute(&db, r#"INSERT INTO chapter_audio_runs
            (id, project_id, chapter_id, mode, source_id, source_sha256, backend, model, device,
             text_semantics, models, status, stage, unit_count, completed_units, revision, created_at,
             final_media_id)
            VALUES ('r', 'p', 'c', 'narrator', 's', 'sha', 'kokoro', 'zh', 'cpu', 'test',
                    '[{"backend":"kokoro","model":"zh","device":"cpu"}]',
                    'succeeded', 'finished', 1, 1, 1, '1', 'chapter-wav'),
                   ('other', 'p', 'c', 'narrator', 's', 'sha', 'kokoro', 'zh', 'cpu', 'test',
                    NULL, 'failed', 'finished', 1, 0, 1, '1', NULL)"#).await?;
        execute(
            &db,
            r#"INSERT INTO chapter_audio_units
            (id, run_id, "index", segment_id, range_start, range_end, line, target_kind,
             character_id, voice, config, status, media_id)
            VALUES ('u', 'r', 0, 'seg', 0, 3, 0, 'narrator', '', 'zf_001',
                    '{"original":true}', 'done', 'unit-wav')"#,
        )
        .await?;
        execute(&db, "PRAGMA user_version = 25").await?;
        schema::initialize(&db).await?;
        schema::initialize(&db).await?;

        let audio = entity::chapter_audio_run::Entity::find_by_id("r")
            .one(&db)
            .await?
            .unwrap();
        assert_eq!(
            audio.models,
            r#"[{"backend":"kokoro","model":"zh","device":"cpu"}]"#
        );
        assert_eq!(audio.final_media_id.as_deref(), Some("chapter-wav"));
        let other = entity::chapter_audio_run::Entity::find_by_id("other")
            .one(&db)
            .await?
            .unwrap();
        assert_eq!(other.models, "[]");
        let unit = entity::chapter_audio_unit::Entity::find_by_id("u")
            .one(&db)
            .await?
            .unwrap();
        assert_eq!(unit.run_id, audio.id);
        assert_eq!(unit.config.as_deref(), Some(r#"{"original":true}"#));
        assert_eq!(unit.media_id.as_deref(), Some("unit-wav"));
        let job = entity::ai_run::Entity::find_by_id("agent")
            .one(&db)
            .await?
            .unwrap();
        assert_eq!(job.status, "running");
        let obsolete = db
            .query_all_raw(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT name FROM pragma_table_info('chapter_audio_runs')
             WHERE name IN ('backend','model','device','text_semantics','old_models')",
            ))
            .await?;
        assert!(obsolete.is_empty());
        assert!(
            execute(&db, "UPDATE chapter_audio_runs SET models = NULL")
                .await
                .is_err()
        );
        Ok(())
    }

    #[tokio::test]
    async fn v24_adds_analysis_jobs_without_rewriting_existing_projects_or_history() {
        let (_root, db) = fixture().await;
        session(&db, "old").await;
        run(&db, "original", "old", "request", "succeeded")
            .await
            .unwrap();
        execute(&db, "DROP TABLE analysis_jobs").await.unwrap();
        restore_v25_audio_schema(&db).await.unwrap();
        execute(&db, "PRAGMA user_version = 24").await.unwrap();
        schema::initialize(&db).await.unwrap();
        schema::initialize(&db).await.unwrap();
        let counts = db
            .query_one_raw(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT (SELECT COUNT(*) FROM projects) AS projects,
            (SELECT COUNT(*) FROM ai_runs WHERE id='original') AS runs,
            (SELECT COUNT(*) FROM analysis_jobs) AS jobs",
            ))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(counts.try_get::<i64>("", "projects").unwrap(), 2);
        assert_eq!(counts.try_get::<i64>("", "runs").unwrap(), 1);
        assert_eq!(counts.try_get::<i64>("", "jobs").unwrap(), 0);
    }

    #[tokio::test]
    async fn upgrade_retires_orphan_work_and_keeps_listening_history_readable() {
        let (_root, db) = fixture().await;
        session(&db, "retired").await;
        session(&db, "assistant").await;
        execute(&db, "UPDATE ai_sessions SET protocol_version=2,task_kind='project_assistant' WHERE id='assistant'").await.unwrap();
        run(&db, "orphan", "retired", "one", "running")
            .await
            .unwrap();
        run(&db, "listen", "assistant", "two", "succeeded")
            .await
            .unwrap();
        run(&db, "current", "assistant", "three", "queued")
            .await
            .unwrap();
        execute(&db, r#"UPDATE ai_runs SET
            workspace_context='{"action":{"listen_range":{"count":3}},"chapterId":"c"}',
            tool_intents='{"format_version":1,"analyze":null,"cast":"a","listen":["b",{"action":{"listen_range":{"count":3}}}]}'
            WHERE id='listen'"#).await.unwrap();
        execute(&db, r#"INSERT INTO listening_batches VALUES ('batch','p',
            '{"formatVersion":1,"items":[{"analysis_id":"orphan","chapter":{"runId":"audio"}},{"chapter":{"title":"next"}}]}')"#).await.unwrap();
        restore_v25_audio_schema(&db).await.unwrap();
        execute(&db, "PRAGMA user_version = 24").await.unwrap();
        schema::initialize(&db).await.unwrap();
        let row = entity::ai_run::Entity::find_by_id("listen")
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        let context: crate::ai::WorkspaceContext =
            serde_json::from_value(row.workspace_context.unwrap()).unwrap();
        assert_eq!(context.action, crate::ai::WorkspaceAction::Auto);
        assert_eq!(context.chapter_id.as_deref(), Some("c"));
        assert_eq!(
            row.tool_intents.unwrap(),
            serde_json::json!({"format_version":2,"cast":"a","listen":["b",3]})
        );
        for (id, status) in [
            ("orphan", "interrupted"),
            ("listen", "succeeded"),
            ("current", "queued"),
        ] {
            assert_eq!(
                entity::ai_run::Entity::find_by_id(id)
                    .one(&db)
                    .await
                    .unwrap()
                    .unwrap()
                    .status,
                status
            );
        }
        let batch = db
            .query_one_raw(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT record FROM listening_batches WHERE id='batch'",
            ))
            .await
            .unwrap()
            .unwrap();
        let value: serde_json::Value =
            serde_json::from_str(&batch.try_get::<String>("", "record").unwrap()).unwrap();
        assert_eq!(
            value,
            serde_json::json!({"formatVersion":2,"items":[{"chapter":{"runId":"audio"}},{"chapter":{"title":"next"}}]})
        );
    }

    #[tokio::test]
    async fn initialization_is_idempotent_and_persistent() {
        let (root, db) = fixture().await;
        schema::initialize(&db).await.unwrap();
        let row = db
            .query_one_raw(Statement::from_string(
                DbBackend::Sqlite,
                "PRAGMA foreign_keys",
            ))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.try_get::<i32>("", "foreign_keys").unwrap(), 1);
        let row = db
            .query_one_raw(Statement::from_string(
                DbBackend::Sqlite,
                "PRAGMA journal_mode",
            ))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.try_get::<String>("", "journal_mode").unwrap(), "wal");
        db.close().await.unwrap();
        let reopened = open(&root.path().join("test.sqlite3")).await.unwrap();
        let row = reopened
            .query_one_raw(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT COUNT(*) AS n FROM projects",
            ))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.try_get::<i64>("", "n").unwrap(), 2);
    }

    #[tokio::test]
    async fn foreign_keys_reject_cross_project_sources() {
        let (_root, db) = fixture().await;
        execute(&db, "INSERT INTO sources VALUES ('s', 'p', 0, 'novel.txt', 'utf-8', 'hash', 'raw', 1, 'hash', 'text', 1)").await.unwrap();
        assert!(
        execute(
            &db,
            "INSERT INTO chapters VALUES ('c', 'other', 's', NULL, 'Chapter', 0, 1, NULL, 0, '[]')"
        )
        .await
        .is_err()
    );
        execute(
            &db,
            "INSERT INTO chapters VALUES ('c', 'p', 's', NULL, 'Chapter', 0, 1, NULL, 0, '[]')",
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn active_runs_and_request_ids_are_unique() {
        let (_root, db) = fixture().await;
        session(&db, "s").await;
        run(&db, "r1", "s", "q1", "queued").await.unwrap();
        assert!(run(&db, "r2", "s", "q2", "running").await.is_err());
        execute(&db, "UPDATE ai_runs SET status = 'failed' WHERE id = 'r1'")
            .await
            .unwrap();
        assert!(run(&db, "r2", "s", "q1", "queued").await.is_err());
        run(&db, "r2", "s", "q2", "queued").await.unwrap();
    }

    #[tokio::test]
    async fn message_order_and_run_scope_are_enforced() {
        let (_root, db) = fixture().await;
        session(&db, "s1").await;
        session(&db, "s2").await;
        run(&db, "r", "s1", "q", "queued").await.unwrap();
        assert!(execute(&db, "INSERT INTO ai_messages (id, session_id, run_id, ordinal, role, version, parts, status, usage, created_at) VALUES ('m', 's2', 'r', 0, 'assistant', 1, '[]', 'complete', NULL, '1')").await.is_err());
        execute(&db, "INSERT INTO ai_messages (id, session_id, run_id, ordinal, role, version, parts, status, usage, created_at) VALUES ('m', 's1', 'r', 0, 'assistant', 1, '[]', 'complete', NULL, '1')").await.unwrap();
        assert!(execute(&db, "INSERT INTO ai_messages (id, session_id, run_id, ordinal, role, version, parts, status, usage, created_at) VALUES ('m2', 's1', NULL, 0, 'user', 1, '[]', 'complete', NULL, '1')").await.is_err());
    }

    #[tokio::test]
    async fn unknown_schema_is_rejected_without_resetting_data() {
        let (root, db) = fixture().await;
        execute(&db, "PRAGMA user_version = 999").await.unwrap();
        db.close().await.unwrap();
        assert!(open(&root.path().join("test.sqlite3")).await.is_err());
        let options = SqliteConnectOptions::new().filename(root.path().join("test.sqlite3"));
        let pool = SqlitePoolOptions::new()
            .connect_with(options)
            .await
            .unwrap();
        let raw = DatabaseConnection::from(pool);
        let row = raw
            .query_one_raw(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT COUNT(*) AS n FROM projects",
            ))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.try_get::<i64>("", "n").unwrap(), 2);
    }

    #[tokio::test]
    async fn current_schema_enforces_chapter_audio_constraints() {
        let (_root, db) = fixture().await;
        let insert_run = |id: &str, status: &str| {
            format!(
                "INSERT INTO chapter_audio_runs (
                    id, project_id, chapter_id, analysis_version_id, mode, source_id, source_sha256,
                    status, stage, unit_count, completed_units, revision, created_at
                 ) VALUES ('{id}', 'p', 'c', 'v', 'multi_role', 'source', 'sha',
                    '{status}', 'queued', 1, 0, 0, '1')"
            )
        };
        execute(&db, &insert_run("r1", "succeeded")).await.unwrap();
        assert!(
            execute(&db, "UPDATE chapter_audio_runs SET models = NULL")
                .await
                .is_err()
        );
        for (id, ok) in [("u1", true), ("u2", false)] {
            let result = execute(
                &db,
                &format!(
                    "INSERT INTO chapter_audio_units (id, run_id, \"index\", segment_id, \
                 range_start, range_end, line, target_kind, character_id, voice, status, \
                 media_id, duration_ms, error, error_detail) VALUES ('{id}', 'r1', 0, 's', \
                 0, 3, 0, 'narrator', '', 'zf_001', 'done', NULL, NULL, NULL, NULL)"
                ),
            )
            .await;
            assert_eq!(result.is_ok(), ok, "unit order is unique within a run");
        }
        assert!(execute(&db, &insert_run("r2", "queued")).await.is_ok());
        assert!(
            execute(&db, &insert_run("r3", "running")).await.is_err(),
            "at most one active run exists at a time"
        );
        let version = db
            .query_one_raw(Statement::from_string(
                DbBackend::Sqlite,
                "PRAGMA user_version",
            ))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(version.try_get::<i64>("", "user_version").unwrap(), 29);
        // 新列在全新库上同样带默认值：既有插入语句不必列全。
        let defaults = db
        .query_one_raw(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT kind, adoption, inherited_units, dropped_pauses, parent_run_id, models FROM chapter_audio_runs WHERE id = 'r2'",
        ))
        .await
        .unwrap()
        .unwrap();
        assert_eq!(defaults.try_get::<String>("", "models").unwrap(), "[]");
        assert_eq!(
            defaults.try_get::<String>("", "kind").unwrap(),
            "generation"
        );
        assert_eq!(defaults.try_get::<String>("", "adoption").unwrap(), "none");
        assert_eq!(defaults.try_get::<i32>("", "inherited_units").unwrap(), 0);
        assert_eq!(defaults.try_get::<i32>("", "dropped_pauses").unwrap(), 0);
        assert!(
            defaults
                .try_get::<Option<String>>("", "parent_run_id")
                .unwrap()
                .is_none()
        );
        // 每章每种制作方式至多一个当前采用版本：原版本让位后才能登记新的。
        execute(&db, &insert_run("r4", "cancelled")).await.unwrap();
        execute(
            &db,
            "UPDATE chapter_audio_runs SET adoption = 'adopted' WHERE id = 'r1'",
        )
        .await
        .unwrap();
        assert!(
            execute(
                &db,
                "UPDATE chapter_audio_runs SET adoption = 'adopted' WHERE id = 'r2'"
            )
            .await
            .is_err(),
            "a second adopted version of the same chapter and mode is rejected"
        );
        execute(
            &db,
            "UPDATE chapter_audio_runs SET adoption = 'none' WHERE id = 'r1'",
        )
        .await
        .unwrap();
        execute(
            &db,
            "UPDATE chapter_audio_runs SET adoption = 'adopted' WHERE id = 'r2'",
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn comparison_migration_preserves_votes_and_requires_new_playback() -> anyhow::Result<()>
    {
        let (root, db) = fixture().await;
        execute(
            &db,
            "INSERT INTO tts_comparisons
            (id, project_id, run_id, target, record, vote, played_a, played_b)
            VALUES ('legacy', 'p', 'run', 'narrator', '[]', 'b', 1, 1)",
        )
        .await?;
        execute(
            &db,
            "INSERT INTO tts_comparison_ballots VALUES ('ballot', 'legacy', 'b')",
        )
        .await?;
        restore_v25_audio_schema(&db).await?;
        execute(&db, "PRAGMA user_version = 22").await?;
        db.close().await?;
        let db = open(&root.path().join("test.sqlite3")).await?;
        let row = db.query_one_raw(Statement::from_string(DbBackend::Sqlite,
            "SELECT c.vote, c.played_a, c.played_b, b.vote AS ballot
             FROM tts_comparisons c JOIN tts_comparison_ballots b ON b.comparison_id = c.id WHERE c.id = 'legacy'"
        )).await?.unwrap();
        assert_eq!(row.try_get::<String>("", "vote")?, "b");
        assert_eq!(row.try_get::<String>("", "ballot")?, "b");
        assert!(!row.try_get::<bool>("", "played_a")?);
        assert!(!row.try_get::<bool>("", "played_b")?);
        Ok(())
    }

    #[tokio::test]
    async fn older_schema_versions_are_rejected_without_rewriting() {
        for version in 1..19 {
            let (root, db) = fixture().await;
            execute(&db, &format!("PRAGMA user_version = {version}"))
                .await
                .unwrap();
            db.close().await.unwrap();
            assert!(open(&root.path().join("test.sqlite3")).await.is_err());
            let options = SqliteConnectOptions::new().filename(root.path().join("test.sqlite3"));
            let raw = DatabaseConnection::from(
                SqlitePoolOptions::new()
                    .connect_with(options)
                    .await
                    .unwrap(),
            );
            let row = raw
                .query_one_raw(Statement::from_string(
                    DbBackend::Sqlite,
                    "PRAGMA user_version",
                ))
                .await
                .unwrap()
                .unwrap();
            assert_eq!(row.try_get::<i64>("", "user_version").unwrap(), version);
        }
    }

    #[tokio::test]
    async fn initialization_failure_rolls_back_all_schema_changes() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("test.sqlite3");
        let options = SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true);
        let raw = DatabaseConnection::from(
            SqlitePoolOptions::new()
                .connect_with(options)
                .await
                .unwrap(),
        );
        execute(&raw, "CREATE TABLE marker (value TEXT)")
            .await
            .unwrap();
        execute(&raw, "CREATE INDEX source_order ON marker(value)")
            .await
            .unwrap();
        raw.close().await.unwrap();

        assert!(open(&path).await.is_err());
        let options = SqliteConnectOptions::new().filename(&path);
        let raw = DatabaseConnection::from(
            SqlitePoolOptions::new()
                .connect_with(options)
                .await
                .unwrap(),
        );
        let tables = raw
        .query_all_raw(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('marker', 'projects')",
        ))
        .await
        .unwrap();
        assert_eq!(tables.len(), 1);
        assert_eq!(tables[0].try_get::<String>("", "name").unwrap(), "marker");
    }

    #[tokio::test]
    async fn incompatible_database_is_archived_and_normal_startup_creates_an_empty_library() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(DATABASE_FILE);
        let db = open(&path).await.unwrap();
        execute(&db, "CREATE TABLE old_fixture (value TEXT NOT NULL)")
            .await
            .unwrap();
        execute(&db, "INSERT INTO old_fixture VALUES ('preserve me')")
            .await
            .unwrap();
        execute(&db, "PRAGMA user_version = 10").await.unwrap();
        db.close().await.unwrap();
        let error = open(&path).await.unwrap_err();
        assert_eq!(
            error.downcast_ref::<UnsupportedSchema>().unwrap().version,
            10
        );
        let source = root.path().join("source.txt");
        std::fs::write(&source, "keep separate data").unwrap();

        let owner = crate::jobs::acquire_owner(root.path()).unwrap();
        let backup = archive_incompatible(root.path(), 10).await.unwrap();
        assert!(backup.starts_with(root.path().join("database-backups")));
        assert!(!path.exists());
        drop(owner);

        let db = open(&path).await.unwrap();
        let project_count: i64 = db
            .query_one_raw(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT count(*) FROM projects",
            ))
            .await
            .unwrap()
            .unwrap()
            .try_get_by_index(0)
            .unwrap();
        assert_eq!(project_count, 0);
        assert_eq!(
            std::fs::read_to_string(source).unwrap(),
            "keep separate data"
        );
        let archived = DatabaseConnection::from(
            SqlitePoolOptions::new()
                .connect_with(SqliteConnectOptions::new().filename(backup).read_only(true))
                .await
                .unwrap(),
        );
        let old: String = archived
            .query_one_raw(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT value FROM old_fixture",
            ))
            .await
            .unwrap()
            .unwrap()
            .try_get_by_index(0)
            .unwrap();
        assert_eq!(old, "preserve me");
    }

    #[tokio::test]
    async fn reset_leaves_the_database_in_place_if_version_or_destination_changed() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(DATABASE_FILE);
        let db = open(&path).await.unwrap();
        execute(&db, "PRAGMA user_version = 10").await.unwrap();
        db.close().await.unwrap();
        let owner = crate::jobs::acquire_owner(root.path()).unwrap();
        assert!(archive_incompatible(root.path(), 9).await.is_err());
        assert!(path.is_file());

        let backups = root.path().join("database-backups");
        #[cfg(unix)]
        {
            let external = tempfile::tempdir().unwrap();
            std::os::unix::fs::symlink(external.path(), &backups).unwrap();
            assert!(archive_incompatible(root.path(), 10).await.is_err());
            assert!(path.is_file());
            assert!(external.path().read_dir().unwrap().next().is_none());
            std::fs::remove_file(&backups).unwrap();
        }
        std::fs::write(&backups, "occupied").unwrap();
        assert!(archive_incompatible(root.path(), 10).await.is_err());
        assert_eq!(
            open(&path)
                .await
                .unwrap_err()
                .downcast_ref::<UnsupportedSchema>()
                .unwrap()
                .version,
            10
        );
        drop(owner);
    }

    #[tokio::test]
    async fn version_20_cutover_keeps_candidates_after_discarding_their_runs() {
        let (root, db) = fixture().await;
        session(&db, "legacy").await;
        run(&db, "old-run", "legacy", "old-request", "succeeded")
            .await
            .unwrap();
        execute(&db, "DROP TABLE split_proposals").await.unwrap();
        execute(
            &db,
            "CREATE TABLE split_proposals (
            id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id),
            run_id TEXT NOT NULL REFERENCES ai_runs(id), base_revision INTEGER NOT NULL,
            source_hashes JSON NOT NULL, version INTEGER NOT NULL, content JSON NOT NULL,
            status TEXT NOT NULL
        )",
        )
        .await
        .unwrap();
        execute(&db, "INSERT INTO split_proposals VALUES ('candidate', 'p', 'old-run', 1, '{}', 1, '{}', 'pending')").await.unwrap();
        // RC 14 predates both TTS feedback and the assistant work tables.
        for table in [
            "ai_message_queues",
            "ai_plans",
            "tts_comparison_ballots",
            "tts_comparisons",
            "tts_feedback",
            "tts_timing",
        ] {
            execute(&db, &format!("DROP TABLE {table}")).await.unwrap();
        }
        restore_v25_audio_schema(&db).await.unwrap();
        execute(&db, "PRAGMA user_version = 20").await.unwrap();
        db.close().await.unwrap();

        let reopened = open(&root.path().join("test.sqlite3")).await.unwrap();
        let row = entity::split_proposal::Entity::find_by_id("candidate")
            .one(&reopened)
            .await
            .unwrap()
            .unwrap();
        let tables = reopened.query_all_raw(Statement::from_string(DbBackend::Sqlite,
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN
             ('ai_message_queues', 'ai_plans', 'tts_comparison_ballots', 'tts_comparisons', 'tts_feedback', 'tts_timing')"
        )).await.unwrap();
        assert_eq!(tables.len(), 6);
        assert_eq!(row.run_id, "old-run");
        assert_eq!(row.status, "pending");
        assert!(
            entity::ai_run::Entity::find_by_id("old-run")
                .one(&reopened)
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            reopened
                .query_all_raw(Statement::from_string(
                    DbBackend::Sqlite,
                    "PRAGMA foreign_key_check",
                ))
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn version_19_cutover_discards_assistant_rows_and_keeps_the_project() {
        let (root, db) = fixture().await;
        execute(&db, "INSERT INTO sources VALUES ('s', 'p', 0, 'novel.txt', 'utf-8', 'hash', 'raw', 1, 'hash', 'text', 1)").await.unwrap();
        execute(&db, "DROP TABLE rig_session_storage")
            .await
            .unwrap();
        execute(
            &db,
            "ALTER TABLE ai_sessions RENAME COLUMN context_compaction_run_id TO context_summary",
        )
        .await
        .unwrap();
        execute(&db, "ALTER TABLE ai_runs DROP COLUMN runtime_started")
            .await
            .unwrap();
        execute(&db, "ALTER TABLE ai_runs DROP COLUMN tool_intents")
            .await
            .unwrap();
        execute(
            &db,
            "INSERT INTO listening_batches VALUES ('batch', 'p', '{}')",
        )
        .await
        .unwrap();
        execute(&db, "ALTER TABLE ai_runs ADD COLUMN agent_checkpoint TEXT")
            .await
            .unwrap();
        session(&db, "legacy").await;
        run(&db, "old-run", "legacy", "old-request", "queued")
            .await
            .unwrap();
        restore_v25_audio_schema(&db).await.unwrap();
        execute(&db, "PRAGMA user_version = 19").await.unwrap();
        db.close().await.unwrap();

        let reopened = open(&root.path().join("test.sqlite3")).await.unwrap();
        let row = reopened
            .query_one_raw(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT (SELECT COUNT(*) FROM projects) AS projects,
                (SELECT COUNT(*) FROM sources) AS sources,
                (SELECT COUNT(*) FROM ai_sessions) AS sessions,
                (SELECT COUNT(*) FROM ai_runs) AS runs,
                (SELECT COUNT(*) FROM rig_session_storage) AS logs,
                (SELECT COUNT(*) FROM listening_batches) AS batches",
            ))
            .await
            .unwrap()
            .unwrap();
        for (key, expected) in [
            ("projects", 2),
            ("sources", 1),
            ("sessions", 0),
            ("runs", 0),
            ("logs", 0),
            ("batches", 1),
        ] {
            assert_eq!(row.try_get::<i64>("", key).unwrap(), expected, "{key}");
        }
    }
}
