use super::*;
use sea_orm::{ConnectionTrait, DbBackend, Statement};

async fn execute(db: &DatabaseConnection, sql: &str) -> Result<(), sea_orm::DbErr> {
    db.execute_raw(Statement::from_string(DbBackend::Sqlite, sql))
        .await?;
    Ok(())
}

async fn fixture() -> (tempfile::TempDir, DatabaseConnection) {
    let root = tempfile::tempdir().unwrap();
    let db = open(&root.path().join("test.sqlite3")).await.unwrap();
    execute(&db, "INSERT INTO projects VALUES ('p', 'Title', '', 1, 'importing', '1', '1'), ('other', 'Other', '', 1, 'importing', '1', '1')").await.unwrap();
    (root, db)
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
async fn v16_upgrade_adds_an_empty_deletion_journal_and_preserves_books() {
    let (root, db) = fixture().await;
    execute(&db, "DROP TABLE project_deletion_cleanup")
        .await
        .unwrap();
    execute(&db, "PRAGMA user_version = 16").await.unwrap();
    db.close().await.unwrap();
    let reopened = open(&root.path().join("test.sqlite3")).await.unwrap();
    let row = reopened.query_one_raw(Statement::from_string(DbBackend::Sqlite,
        "SELECT (SELECT count(*) FROM projects) AS books, (SELECT count(*) FROM project_deletion_cleanup) AS pending"))
        .await.unwrap().unwrap();
    assert_eq!(row.try_get::<i64>("", "books").unwrap(), 2);
    assert_eq!(row.try_get::<i64>("", "pending").unwrap(), 0);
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
    assert!(
        execute(
            &db,
            "INSERT INTO chapter_audio_runs (id, project_id, chapter_id, analysis_version_id, mode, source_id, \
             source_sha256, backend, model, device, text_semantics, status, stage, unit_count, completed_units, \
             failed_index, error, error_detail, final_media_id, final_duration_ms, created_at, \
             finished_at, revision, current_index) VALUES ('r1', 'p', 'c', 'v', 'multi_role', 'source', 'sha', 'kokoro', '1.1-zh', 'cpu', 'test', \
             'succeeded', 'finished', 1, 1, NULL, NULL, NULL, NULL, NULL, '1', NULL, 0, NULL)"
        )
        .await
        .is_ok(),
        "run row shape matches the entity"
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
    let active = |id: &str, status: &str| {
        format!(
            "INSERT INTO chapter_audio_runs (id, project_id, chapter_id, analysis_version_id, mode, source_id, source_sha256, backend, model, device, text_semantics, status, stage, unit_count, completed_units, revision, current_index, failed_index, error, error_detail, final_media_id, final_duration_ms, created_at, finished_at) VALUES ('{id}', 'p', 'c', 'v', 'multi_role', 'source', 'sha', 'kokoro', \
             '1.1-zh', 'cpu', 'test', '{status}', 'queued', 1, 0, 0, NULL, NULL, NULL, NULL, NULL, NULL, \
             '1', NULL)"
        )
    };
    assert!(execute(&db, &active("r2", "queued")).await.is_ok());
    assert!(
        execute(&db, &active("r3", "running")).await.is_err(),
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
    assert_eq!(version.try_get::<i64>("", "user_version").unwrap(), 19);
    // 新列在全新库上同样带默认值：既有插入语句不必列全。
    let defaults = db
        .query_one_raw(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT kind, adoption, inherited_units, dropped_pauses, parent_run_id FROM chapter_audio_runs WHERE id = 'r2'",
        ))
        .await
        .unwrap()
        .unwrap();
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
    execute(&db, &active("r4", "cancelled")).await.unwrap();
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

/// 把当前结构的库退回 v12 的形状，用于验证增量升级。
async fn strip_v13(db: &DatabaseConnection) {
    for sql in [
        "DROP TABLE chapter_group_voices",
        "ALTER TABLE chapter_audio_units DROP COLUMN config",
        "ALTER TABLE chapter_audio_runs DROP COLUMN models",
        "DROP INDEX chapter_audio_adopted",
        "ALTER TABLE chapter_audio_runs DROP COLUMN parent_run_id",
        "ALTER TABLE chapter_audio_runs DROP COLUMN inherited_units",
        "ALTER TABLE chapter_audio_runs DROP COLUMN dropped_pauses",
        "ALTER TABLE chapter_audio_runs DROP COLUMN kind",
        "ALTER TABLE chapter_audio_runs DROP COLUMN adoption",
        "ALTER TABLE chapter_audio_runs DROP COLUMN redo_indexes",
    ] {
        execute(db, sql).await.unwrap();
    }
}

#[tokio::test]
async fn v12_audio_runs_adopt_the_latest_success_per_chapter_and_mode() {
    let (root, db) = fixture().await;
    strip_v13(&db).await;
    execute(&db, "PRAGMA user_version = 12").await.unwrap();
    let old = |id: &str, chapter: &str, mode: &str, status: &str| {
        format!(
            "INSERT INTO chapter_audio_runs (id, project_id, chapter_id, analysis_version_id, mode, source_id, source_sha256, backend, model, device, text_semantics, status, stage, unit_count, completed_units, revision, current_index, failed_index, error, error_detail, final_media_id, final_duration_ms, created_at, finished_at) VALUES ('{id}', 'p', '{chapter}', 'v', '{mode}', 'source', 'sha', 'kokoro', \
             '1.1-zh', 'cpu', 'test', '{status}', 'finished', 1, 1, 0, NULL, NULL, NULL, NULL, NULL, NULL, \
             '1', NULL)"
        )
    };
    for (id, chapter, mode, status) in [
        ("z-multi", "c", "multi_role", "succeeded"),
        ("a-multi", "c", "multi_role", "succeeded"),
        ("failed-multi", "c", "multi_role", "failed"),
        ("narrator", "c", "narrator", "succeeded"),
        ("other-chapter", "c2", "multi_role", "succeeded"),
    ] {
        execute(&db, &old(id, chapter, mode, status)).await.unwrap();
    }
    db.close().await.unwrap();
    let db = open(&root.path().join("test.sqlite3")).await.unwrap();

    for (id, expected) in [
        ("a-multi", "none"),
        ("z-multi", "adopted"),
        ("failed-multi", "none"),
        ("narrator", "adopted"),
        ("other-chapter", "adopted"),
    ] {
        let row = db
            .query_one_raw(Statement::from_string(
                DbBackend::Sqlite,
                format!("SELECT adoption, kind, inherited_units, dropped_pauses, parent_run_id FROM chapter_audio_runs WHERE id = '{id}'"),
            ))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            row.try_get::<String>("", "adoption").unwrap(),
            expected,
            "{id}"
        );
        assert_eq!(row.try_get::<String>("", "kind").unwrap(), "generation");
        assert_eq!(row.try_get::<i32>("", "inherited_units").unwrap(), 0);
        assert_eq!(row.try_get::<i32>("", "dropped_pauses").unwrap(), 0);
        assert!(
            row.try_get::<Option<String>>("", "parent_run_id")
                .unwrap()
                .is_none()
        );
    }
    let version = db
        .query_one_raw(Statement::from_string(
            DbBackend::Sqlite,
            "PRAGMA user_version",
        ))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(version.try_get::<i64>("", "user_version").unwrap(), 19);
    assert!(
        execute(
            &db,
            "UPDATE chapter_audio_runs SET adoption = 'adopted' WHERE id = 'a-multi'"
        )
        .await
        .is_err(),
        "the adopted index is created by the upgrade"
    );
}

#[tokio::test]
async fn v11_chat_and_running_checkpoint_survive_the_summary_column_upgrade() {
    let (root, db) = fixture().await;
    session(&db, "s").await;
    run(&db, "r", "s", "request", "running").await.unwrap();
    execute(
        &db,
        "UPDATE ai_runs SET agent_checkpoint = 'saved' WHERE id = 'r'",
    )
    .await
    .unwrap();
    execute(&db, "INSERT INTO ai_messages (id, session_id, run_id, ordinal, role, version, parts, status, usage, created_at) VALUES ('message', 's', 'r', 0, 'user', 1, '[]', 'complete', NULL, '1')").await.unwrap();

    execute(&db, "ALTER TABLE ai_sessions DROP COLUMN context_summary")
        .await
        .unwrap();
    strip_v13(&db).await;
    execute(&db, "PRAGMA user_version = 11").await.unwrap();
    db.close().await.unwrap();
    let db = open(&root.path().join("test.sqlite3")).await.unwrap();

    let row = db.query_one_raw(Statement::from_string(DbBackend::Sqlite,
        "SELECT m.id, r.agent_checkpoint, s.context_summary FROM ai_messages m JOIN ai_runs r ON r.id = m.run_id JOIN ai_sessions s ON s.id = m.session_id",
    )).await.unwrap().unwrap();
    assert_eq!(row.try_get::<String>("", "id").unwrap(), "message");
    assert_eq!(
        row.try_get::<String>("", "agent_checkpoint").unwrap(),
        "saved"
    );
    assert_eq!(
        row.try_get::<Option<String>>("", "context_summary")
            .unwrap(),
        None
    );
    // v11 逐级升到当前版本，不停在中间版本。
    let version = db
        .query_one_raw(Statement::from_string(
            DbBackend::Sqlite,
            "PRAGMA user_version",
        ))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(version.try_get::<i64>("", "user_version").unwrap(), 19);
}

#[tokio::test]
async fn older_schema_versions_are_rejected_without_rewriting() {
    for version in 1..11 {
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
async fn v15_group_voice_migration_backfills_only_unambiguous_sources() {
    let (root, db) = fixture().await;
    execute(
        &db,
        "ALTER TABLE chapter_group_voices DROP COLUMN source_sha256",
    )
    .await
    .unwrap();
    execute(&db, "PRAGMA user_version = 15").await.unwrap();
    execute(
        &db,
        r#"INSERT INTO analysis_versions (id, project_id, chapter_id, content, created_at)
           VALUES ('v1', 'p', 'chapter', '{"dependencies":{"source":{"sha256":"old"}},"segments":[{"attribution":{"group":{"id":"a"}}},{"attribution":{"group":{"id":"b"}}}]}', '1'),
                  ('v2', 'p', 'chapter', '{"dependencies":{"source":{"sha256":"new"}},"segments":[{"attribution":{"group":{"id":"b"}}}]}', '2')"#,
    )
    .await
    .unwrap();
    execute(
        &db,
        r#"INSERT INTO chapter_group_voices
           (project_id, chapter_id, group_id, range_start, range_end, voice)
           VALUES ('p', 'chapter', 'a', -1, -1, '{"kind":"library","id":"voice"}'),
                  ('p', 'chapter', 'b', -1, -1, '{"kind":"library","id":"voice"}'),
                  ('p', 'chapter', 'c', -1, -1, '{"kind":"library","id":"voice"}')"#,
    )
    .await
    .unwrap();
    db.close().await.unwrap();

    let db = open(&root.path().join("test.sqlite3")).await.unwrap();
    let rows = db
        .query_all_raw(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT source_sha256 FROM chapter_group_voices ORDER BY group_id",
        ))
        .await
        .unwrap();
    let digests: Vec<String> = rows
        .iter()
        .map(|row| row.try_get("", "source_sha256").unwrap())
        .collect();
    assert_eq!(digests, ["old", "", ""]);
}
