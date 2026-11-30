//! Remove one book's relational data in dependency order.
use super::ProjectError;
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};

pub(super) async fn remove(db: &DatabaseConnection, id: &str) -> Result<Vec<String>, ProjectError> {
    let txn = db.begin().await.map_err(|_| ProjectError::WriteFailed)?;
    let bound = |sql: &str| Statement::from_sql_and_values(DbBackend::Sqlite, sql, [id.into()]);
    let busy = txn
        .query_one_raw(bound(
            "SELECT 1 FROM chapter_audio_runs
             WHERE project_id=?1 AND status IN ('queued','running','cancelling')
             UNION ALL SELECT 1 FROM ai_runs
             WHERE session_id IN (SELECT id FROM ai_sessions WHERE project_id=?1)
               AND status IN ('queued','running','cancelling') LIMIT 1",
        ))
        .await
        .map_err(|_| ProjectError::ReadFailed)?;
    if busy.is_some() {
        return Err(ProjectError::Busy);
    }
    let runs = txn
        .query_all_raw(bound(
            "SELECT id FROM chapter_audio_runs WHERE project_id=?",
        ))
        .await
        .map_err(|_| ProjectError::ReadFailed)?
        .into_iter()
        .map(|row| row.try_get("", "id"))
        .collect::<Result<Vec<String>, _>>()
        .map_err(|_| ProjectError::ReadFailed)?;
    for sql in [
        "DELETE FROM chapter_audio_arrangements WHERE id IN (SELECT id FROM chapter_audio_runs WHERE project_id=?)",
        "DELETE FROM chapter_audio_units WHERE run_id IN (SELECT id FROM chapter_audio_runs WHERE project_id=?)",
        "DELETE FROM analysis_windows WHERE input_id IN (SELECT id FROM analysis_inputs WHERE project_id=?)",
        "DELETE FROM ai_interrupts WHERE session_id IN (SELECT id FROM ai_sessions WHERE project_id=?)",
        "DELETE FROM ai_invocations WHERE session_id IN (SELECT id FROM ai_sessions WHERE project_id=?)",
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
    Ok(runs)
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
        db.execute_raw(Statement::from_string(DbBackend::Sqlite, "INSERT INTO chapter_audio_runs
            (id,project_id,chapter_id,mode,source_id,source_sha256,backend,model,device,text_semantics,status,stage,unit_count,completed_units,revision,created_at)
            VALUES ('run','project','chapter','narrator','source','sha','kokoro','test','cpu','test','running','generating',1,0,1,'1')")).await.unwrap();
        assert!(matches!(
            remove(&db, "project").await,
            Err(ProjectError::Busy)
        ));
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
            "UPDATE chapter_audio_runs SET status='cancelled' WHERE id='run'",
        ))
        .await
        .unwrap();
        assert_eq!(remove(&db, "project").await.unwrap(), ["run"]);
        assert!(remove(&db, "project").await.unwrap().is_empty());
        let books = crate::project::query::list(&db).await.unwrap();
        assert_eq!(books.len(), 1);
        assert_eq!(serde_json::to_value(&books[0]).unwrap()["id"], "other");
    }
}
