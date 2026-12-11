//! Initialize the current application schema in one transaction.
use super::{UnsupportedSchema, entity::*};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};

const VERSION: i64 = 24;
const V22_SPEECH_TABLES: &[&str] = &[
    "CREATE TABLE IF NOT EXISTS tts_feedback (
        artifact TEXT PRIMARY KEY NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        target TEXT NOT NULL,
        language TEXT NOT NULL,
        backend TEXT NOT NULL,
        model TEXT NOT NULL,
        revision TEXT NOT NULL,
        voice TEXT NOT NULL,
        rating TEXT,
        comparison INTEGER NOT NULL DEFAULT 0 CHECK(comparison IN (-1, 0, 1)),
        adopted INTEGER NOT NULL DEFAULT 0 CHECK(adopted IN (0, 1))
    )",
    "CREATE INDEX IF NOT EXISTS tts_feedback_scope ON tts_feedback(language, target, backend, model, revision, voice)",
    "CREATE TABLE IF NOT EXISTS tts_timing (
        backend TEXT NOT NULL, model TEXT NOT NULL, revision TEXT NOT NULL,
        device TEXT NOT NULL, cold INTEGER NOT NULL, preview INTEGER NOT NULL,
        samples INTEGER NOT NULL, wait_ms REAL NOT NULL, load_ms REAL NOT NULL,
        first_ms REAL, rtf REAL NOT NULL,
        PRIMARY KEY (backend, model, revision, device, cold, preview)
    ) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS tts_comparisons (
        id TEXT PRIMARY KEY NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL,
        target TEXT NOT NULL,
        record TEXT NOT NULL CHECK(json_valid(record)),
        vote TEXT,
        played_a INTEGER NOT NULL DEFAULT 0,
        played_b INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL DEFAULT (unixepoch())
    )",
    "CREATE INDEX IF NOT EXISTS tts_comparisons_target ON tts_comparisons(project_id, run_id, target, started_at)",
    "CREATE TABLE IF NOT EXISTS tts_comparison_ballots (
        id TEXT PRIMARY KEY NOT NULL,
        comparison_id TEXT NOT NULL REFERENCES tts_comparisons(id) ON DELETE CASCADE,
        vote TEXT NOT NULL
    )",
];
const LISTENING_BATCHES: &str = "CREATE TABLE IF NOT EXISTS listening_batches (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    record TEXT NOT NULL CHECK(json_valid(record)))";

const RIG_SESSION_STORAGE: &str = "CREATE TABLE IF NOT EXISTS rig_session_storage (
    session_id TEXT NOT NULL REFERENCES ai_sessions(id) ON DELETE CASCADE,
    is_log INTEGER NOT NULL CHECK(is_log IN (0, 1)),
    name TEXT NOT NULL,
    bytes BLOB NOT NULL,
    PRIMARY KEY (session_id, is_log, name)
) WITHOUT ROWID";

const DELETION_CLEANUP: &str = "CREATE TABLE IF NOT EXISTS project_deletion_cleanup (
    project_id TEXT PRIMARY KEY NOT NULL, run_ids TEXT NOT NULL)";

async fn apply(connection: &impl ConnectionTrait, statements: &[&str]) -> anyhow::Result<()> {
    for &sql in statements {
        connection
            .execute_raw(Statement::from_string(DbBackend::Sqlite, sql))
            .await?;
    }
    Ok(())
}

pub(super) async fn initialize(db: &DatabaseConnection) -> anyhow::Result<()> {
    let transaction = db.begin().await?;
    let row = transaction
        .query_one_raw(Statement::from_string(
            DbBackend::Sqlite,
            "PRAGMA user_version",
        ))
        .await?
        .ok_or_else(|| anyhow::anyhow!("missing database schema version"))?;
    let version: i64 = row.try_get("", "user_version")?;
    if version == VERSION {
        transaction.commit().await?;
        return Ok(());
    }
    if !matches!(version, 0 | 19..=23) {
        return Err(UnsupportedSchema { version }.into());
    }
    if matches!(version, 19 | 20) {
        if version == 19 {
            // The legacy candidate format was retired with the pre-Rig ledger.
            apply(
                &transaction,
                &[
                    "DELETE FROM split_proposals",
                    "ALTER TABLE ai_runs DROP COLUMN agent_checkpoint",
                    "ALTER TABLE ai_runs ADD COLUMN runtime_started BOOLEAN NOT NULL DEFAULT FALSE",
                    "ALTER TABLE ai_runs ADD COLUMN tool_intents JSON",
                    "ALTER TABLE ai_sessions DROP COLUMN context_summary",
                    "ALTER TABLE ai_sessions ADD COLUMN context_compaction_run_id TEXT",
                    RIG_SESSION_STORAGE,
                ],
            )
            .await?;
        }
        // Domain candidates keep their source run ID even after the assistant
        // ledger has been discarded. The project still owns their lifetime.
        apply(&transaction, &[
            "CREATE TABLE split_proposals_v21 (
                id TEXT PRIMARY KEY NOT NULL,
                project_id TEXT NOT NULL REFERENCES projects(id),
                run_id TEXT NOT NULL,
                base_revision INTEGER NOT NULL,
                source_hashes JSON NOT NULL,
                version INTEGER NOT NULL,
                content JSON NOT NULL,
                status TEXT NOT NULL
            )",
            "INSERT INTO split_proposals_v21
                SELECT id, project_id, run_id, base_revision, source_hashes, version, content, status
                FROM split_proposals",
            "DROP TABLE split_proposals",
            "ALTER TABLE split_proposals_v21 RENAME TO split_proposals",
            "DELETE FROM ai_interrupts",
            "DELETE FROM ai_messages",
            "DELETE FROM ai_runs",
            "DELETE FROM ai_sessions",
        ]).await?;
    }
    if version == 0 {
        db.get_schema_builder()
            .register(project::Entity)
            .register(source::Entity)
            .register(volume::Entity)
            .register(chapter::Entity)
            .register(project_edit_state::Entity)
            .register(ai_session::Entity)
            .register(ai_interrupt::Entity)
            .register(ai_run::Entity)
            .register(ai_message::Entity)
            .register(split_proposal::Entity)
            .register(command_receipt::Entity)
            .register(analysis_input::Entity)
            .register(analysis_window::Entity)
            .register(analysis_version::Entity)
            .register(analysis_state::Entity)
            .register(analysis_candidate::Entity)
            .register(analysis_edit::Entity)
            .register(character::Entity)
            .register(character_alias::Entity)
            .register(voice_binding::Entity)
            .register(voice_binding_edit::Entity)
            .register(character_voice_profile::Entity)
            .register(casting_input::Entity)
            .register(casting_suggestion::Entity)
            .register(chapter_audio_run::Entity)
            .register(chapter_audio_unit::Entity)
            .register(chapter_group_voice::Entity)
            .register(chapter_audio_arrangement::Entity)
            .apply(&transaction)
            .await?;
        apply(&transaction, &[
        "CREATE UNIQUE INDEX source_project_identity ON sources(id, project_id)",
        "CREATE UNIQUE INDEX volume_source_identity ON volumes(id, source_id)",
        "CREATE UNIQUE INDEX run_session_identity ON ai_runs(id, session_id)",
        "CREATE UNIQUE INDEX source_order ON sources(project_id, ordinal)",
        "CREATE UNIQUE INDEX chapter_order ON chapters(project_id, ordinal)",
        "CREATE UNIQUE INDEX message_order ON ai_messages(session_id, ordinal)",
        "CREATE UNIQUE INDEX run_request ON ai_runs(session_id, request_id)",
        "CREATE UNIQUE INDEX session_active_run ON ai_runs(session_id) WHERE status IN ('queued', 'running', 'cancelling')",
        "CREATE INDEX pending_runs ON ai_runs(status, dispatch_after)",
        "CREATE UNIQUE INDEX analysis_window_order ON analysis_windows(input_id, ordinal)",
        "CREATE UNIQUE INDEX analysis_run_version ON analysis_versions(run_id) WHERE run_id IS NOT NULL",
        "CREATE INDEX analysis_chapter_versions ON analysis_versions(project_id, chapter_id)",
        "CREATE INDEX analysis_chapter_candidates ON analysis_candidates(project_id, chapter_id, status)",
        "CREATE INDEX project_characters ON characters(project_id, status)",
        "CREATE UNIQUE INDEX voice_binding_target ON voice_bindings(project_id, target_kind, character_id)",
        "CREATE INDEX voice_binding_audit ON voice_binding_edits(binding_id, revision)",
        "CREATE UNIQUE INDEX voice_profile_target ON character_voice_profiles(project_id, target_kind, character_id)",
        "CREATE INDEX casting_suggestions_project ON casting_suggestions(project_id)",
        "CREATE UNIQUE INDEX chapter_audio_unit_order ON chapter_audio_units(run_id, \"index\")",
        "CREATE INDEX chapter_audio_chapter_runs ON chapter_audio_runs(project_id, chapter_id)",
        "CREATE UNIQUE INDEX chapter_audio_single_active ON chapter_audio_runs((1)) WHERE status IN ('queued', 'running', 'cancelling')",
        "CREATE INDEX ai_interrupt_session ON ai_interrupts(session_id, consumed_by)",
        "CREATE INDEX chapter_audio_mode_runs ON chapter_audio_runs(project_id, chapter_id, mode, created_at)",
        "CREATE UNIQUE INDEX chapter_audio_adopted ON chapter_audio_runs(project_id, chapter_id, mode) WHERE adoption = 'adopted'",
        DELETION_CLEANUP,
        LISTENING_BATCHES,
        RIG_SESSION_STORAGE,
    ]).await?;
    }
    if version <= 21 {
        apply(&transaction, V22_SPEECH_TABLES).await?;
    }
    if version == 22 {
        apply(
            &transaction,
            &["UPDATE tts_comparisons SET played_a = 0, played_b = 0"],
        )
        .await?;
    }
    apply(&transaction, &[
            "CREATE TABLE IF NOT EXISTS ai_plans (session_id TEXT PRIMARY KEY REFERENCES ai_sessions(id) ON DELETE CASCADE, items TEXT NOT NULL CHECK(json_valid(items)))",
            "CREATE TABLE IF NOT EXISTS ai_message_queues (session_id TEXT PRIMARY KEY REFERENCES ai_sessions(id) ON DELETE CASCADE, revision INTEGER NOT NULL, document TEXT NOT NULL CHECK(json_valid(document)))",
        ]).await?;
    transaction
        .execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            format!("PRAGMA user_version = {VERSION}"),
        ))
        .await?;
    transaction.commit().await?;
    Ok(())
}
