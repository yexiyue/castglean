//! Remove one book's relational data in dependency order.
use super::ProjectError;
use crate::{app_state::AppState, chapter_audio::ChapterAudioState};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use std::sync::Arc;
use tauri::Manager;

pub(super) async fn delete_book(app: &tauri::AppHandle, id: &str) -> Result<(), ProjectError> {
    let db = app.state::<DatabaseConnection>();
    let audio = app.state::<ChapterAudioState>();
    {
        let _admission = audio.starting.lock().await;
        if crate::chapter_audio::exporting_book(app, id) {
            return Err(ProjectError::Busy);
        }
        remove(&db, id).await?;
    }
    finish_cleanup(&db, &audio, &app.state::<Arc<AppState>>(), id).await
}

async fn remove(db: &DatabaseConnection, id: &str) -> Result<(), ProjectError> {
    let txn = db.begin().await.map_err(|_| ProjectError::WriteFailed)?;
    let bound = |sql: &str| Statement::from_sql_and_values(DbBackend::Sqlite, sql, [id.into()]);
    // The first statement acquires the SQLite write lock. A busy denial rolls
    // back the cleanup record as well. Replaying after commit preserves it.
    txn.execute_raw(bound(
        "INSERT INTO project_deletion_cleanup(project_id, run_ids)
        SELECT id, (SELECT json_group_array(id) FROM chapter_audio_runs WHERE project_id=?1)
        FROM projects WHERE id=?1",
    ))
    .await
    .map_err(|_| ProjectError::WriteFailed)?;
    let busy = txn
        .query_one_raw(bound(
            "SELECT 1 FROM chapter_audio_runs
             WHERE project_id=?1 AND status IN ('queued','running','cancelling')
             UNION ALL SELECT 1 FROM analysis_jobs
             WHERE project_id=?1 AND status IN ('queued','running','cancelling')
             UNION ALL SELECT 1 FROM listening_batches WHERE project_id=?1 AND json_extract(record,'$.status')='running'
             UNION ALL SELECT 1 FROM ai_runs
             WHERE session_id IN (SELECT id FROM ai_sessions WHERE project_id=?1)
               AND status IN ('queued','running','cancelling') LIMIT 1",
        ))
        .await
        .map_err(|_| ProjectError::ReadFailed)?;
    if busy.is_some() {
        return Err(ProjectError::Busy);
    }
    // Upgraded databases can still have this foreign key to the book's AI runs.
    if txn
        .query_one_raw(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='ai_invocations'",
        ))
        .await
        .map_err(|_| ProjectError::ReadFailed)?
        .is_some()
    {
        txn.execute_raw(bound("DELETE FROM ai_invocations WHERE session_id IN (SELECT id FROM ai_sessions WHERE project_id=?)"))
            .await.map_err(|_| ProjectError::WriteFailed)?;
    }
    for sql in [
        "DELETE FROM chapter_audio_arrangements WHERE id IN (SELECT id FROM chapter_audio_runs WHERE project_id=?)",
        "DELETE FROM chapter_audio_units WHERE run_id IN (SELECT id FROM chapter_audio_runs WHERE project_id=?)",
        "DELETE FROM analysis_windows WHERE input_id IN (SELECT id FROM analysis_inputs WHERE project_id=?)",
        "DELETE FROM ai_interrupts WHERE session_id IN (SELECT id FROM ai_sessions WHERE project_id=?)",
        "DELETE FROM ai_messages WHERE session_id IN (SELECT id FROM ai_sessions WHERE project_id=?)",
        "DELETE FROM split_proposals WHERE project_id=?",
        "DELETE FROM ai_runs WHERE session_id IN (SELECT id FROM ai_sessions WHERE project_id=?)",
    ] {
        txn.execute_raw(bound(sql))
            .await
            .map_err(|_| ProjectError::WriteFailed)?;
    }
    for table in [
        "ai_sessions",
        "casting_suggestions",
        "casting_inputs",
        "chapter_audio_runs",
        "chapter_group_voices",
        "analysis_candidates",
        "analysis_states",
        "analysis_edits",
        "analysis_versions",
        "analysis_inputs",
        "voice_binding_edits",
        "voice_bindings",
        "character_voice_profiles",
        "character_aliases",
        "characters",
        "command_receipts",
        "project_edit_state",
        "chapters",
        "volumes",
        "sources",
    ] {
        txn.execute_raw(bound(&format!("DELETE FROM {table} WHERE project_id=?")))
            .await
            .map_err(|_| ProjectError::WriteFailed)?;
    }
    txn.execute_raw(bound("DELETE FROM projects WHERE id=?"))
        .await
        .map_err(|_| ProjectError::WriteFailed)?;
    txn.commit().await.map_err(|_| ProjectError::WriteFailed)?;
    Ok(())
}

async fn finish_cleanup(
    db: &DatabaseConnection,
    audio: &ChapterAudioState,
    state: &Arc<AppState>,
    id: &str,
) -> Result<(), ProjectError> {
    let bound = |sql: &str| Statement::from_sql_and_values(DbBackend::Sqlite, sql, [id.into()]);
    let Some(row) = db
        .query_one_raw(bound(
            "SELECT run_ids FROM project_deletion_cleanup WHERE project_id=?",
        ))
        .await
        .map_err(|_| ProjectError::ReadFailed)?
    else {
        return Ok(());
    };
    let json: String = row
        .try_get("", "run_ids")
        .map_err(|_| ProjectError::ReadFailed)?;
    let runs: Vec<String> =
        serde_json::from_str(&json).map_err(|_| ProjectError::InvalidProject)?;
    let state = Arc::clone(state);
    let book = id.to_owned();
    tauri::async_runtime::spawn_blocking(move || state.forget_book(&book))
        .await
        .map_err(|_| ProjectError::WriteFailed)?
        .map_err(|_| ProjectError::WriteFailed)?;
    for run in runs {
        uuid::Uuid::parse_str(&run).map_err(|_| ProjectError::InvalidProject)?;
        if let Err(error) = tokio::fs::remove_dir_all(audio.run_dir(&run)).await
            && error.kind() != std::io::ErrorKind::NotFound
        {
            return Err(ProjectError::WriteFailed);
        }
    }
    db.execute_raw(bound(
        "DELETE FROM project_deletion_cleanup WHERE project_id=?",
    ))
    .await
    .map_err(|_| ProjectError::WriteFailed)?;
    Ok(())
}

pub(crate) fn recover_deletions(app: &tauri::AppHandle) -> anyhow::Result<()> {
    tauri::async_runtime::block_on(recover(
        &app.state::<DatabaseConnection>(),
        &app.state::<ChapterAudioState>(),
        &app.state::<Arc<AppState>>(),
    ))
}

async fn recover(
    db: &DatabaseConnection,
    audio: &ChapterAudioState,
    state: &Arc<AppState>,
) -> anyhow::Result<()> {
    let pending = db
        .query_all_raw(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT project_id FROM project_deletion_cleanup",
        ))
        .await?;
    for row in pending {
        let id: String = row.try_get("", "project_id")?;
        if let Err(error) = finish_cleanup(db, audio, state, &id).await {
            tracing::warn!(target: "project", %error, "book deletion cleanup remains pending");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::{store, test_support};
    #[tokio::test]
    async fn deletes_only_the_selected_book_and_replays_safely() {
        let (root, db, book) = test_support::fixture().await;
        store::save(&db, root.path(), &book, None).await.unwrap();
        db.execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT INTO projects VALUES ('other','Other','',1,'importing','1','1')",
        ))
        .await
        .unwrap();
        // A running generation holds the book. The denial must keep its chapters readable.
        let writer = db.begin().await.unwrap();
        let run_id = uuid::Uuid::new_v4().to_string();
        writer.execute_raw(Statement::from_sql_and_values(DbBackend::Sqlite, "INSERT INTO chapter_audio_runs
            (id,project_id,chapter_id,mode,source_id,source_sha256,backend,model,device,text_semantics,status,stage,unit_count,completed_units,revision,created_at)
            VALUES (?,'project','chapter','narrator','source','sha','kokoro','test','cpu','test','running','generating',1,0,1,'1')", [run_id.clone().into()])).await.unwrap();
        let mut deletion = Box::pin(remove(&db, "project"));
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(50), &mut deletion)
                .await
                .is_err()
        );
        writer.commit().await.unwrap();
        assert!(matches!(deletion.await, Err(ProjectError::Busy)));
        assert!(!cleanup_pending(&db).await);
        assert_eq!(
            store::read(&db, root.path(), "project")
                .await
                .unwrap()
                .document
                .project
                .chapters
                .len(),
            1
        );
        db.execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE chapter_audio_runs SET status='cancelled' WHERE project_id='project'",
        ))
        .await
        .unwrap();
        remove(&db, "project").await.unwrap();
        remove(&db, "project").await.unwrap();
        assert!(cleanup_pending(&db).await);

        // A non-directory at the expected location makes cleanup fail after commit.
        let audio = ChapterAudioState::new(root.path().join("audio"));
        let dir = audio.run_dir(&run_id);
        std::fs::create_dir_all(dir.parent().unwrap()).unwrap();
        std::fs::write(&dir, b"obstruction").unwrap();
        let state_path = root.path().join("app-state.json");
        let state = Arc::new(AppState::open(state_path.clone()));
        assert!(matches!(
            finish_cleanup(&db, &audio, &state, "project").await,
            Err(ProjectError::WriteFailed)
        ));
        assert!(cleanup_pending(&db).await);
        std::fs::remove_file(&dir).unwrap();
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("chapter.wav"), b"audio").unwrap();
        let other_dir = audio.run_dir(&uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&other_dir).unwrap();

        db.close().await.unwrap();
        let db = crate::database::open(&root.path().join("app.sqlite3"))
            .await
            .unwrap();
        recover(&db, &audio, &Arc::new(AppState::open(state_path)))
            .await
            .unwrap();
        assert!(!dir.exists());
        assert!(other_dir.exists());
        assert!(!cleanup_pending(&db).await);
        let books = crate::project::query::list(&db).await.unwrap();
        assert_eq!(books.len(), 1);
        assert_eq!(serde_json::to_value(&books[0]).unwrap()["id"], "other");
    }
    #[tokio::test]
    async fn deletes_retired_foreign_keys_only_for_the_requested_book() {
        let (root, db, book) = test_support::fixture().await;
        store::save(&db, root.path(), &book, None).await.unwrap();
        for sql in [
            "INSERT INTO projects VALUES ('other','Other','',1,'importing','1','1')",
            "INSERT INTO ai_sessions (id, project_id, task_kind, title, configuration, budget, next_sequence, created_at, updated_at, protocol_version)
             SELECT id, id, 'chapter_splitting', '', '{}', '{}', 0, '1', '1', 1 FROM projects",
            "CREATE TABLE ai_invocations(session_id TEXT NOT NULL REFERENCES ai_sessions(id))",
            "INSERT INTO ai_invocations SELECT id FROM ai_sessions",
        ] {
            db.execute_unprepared(sql).await.unwrap();
        }
        remove(&db, "project").await.unwrap();
        let remaining = db
            .query_all_raw(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT session_id FROM ai_invocations",
            ))
            .await
            .unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(
            remaining[0].try_get::<String>("", "session_id").unwrap(),
            "other"
        );
    }
    async fn cleanup_pending(db: &DatabaseConnection) -> bool {
        db.query_one_raw(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT 1 FROM project_deletion_cleanup",
        ))
        .await
        .unwrap()
        .is_some()
    }
}
