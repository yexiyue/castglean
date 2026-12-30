//! Initialize the current application schema in one transaction.
use super::{UnsupportedSchema, entity::*};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};

const VERSION: i64 = 29;
const CURRENT_VERSION: &str = "PRAGMA user_version = 29";
// Migration for existing databases. New databases use the chapter_emotion entity.
const CHAPTER_EMOTIONS: &str = "CREATE TABLE IF NOT EXISTS chapter_emotions (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    chapter_id TEXT NOT NULL,
    record TEXT NOT NULL,
    PRIMARY KEY (project_id, chapter_id)
)";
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
    match version {
        VERSION => return Ok(transaction.commit().await?),
        0 => create_schema(db, &transaction).await?,
        19 | 20 => migrate_assistant(&transaction, version).await?,
        21 | 23 | 24 | 25 | 26 | 27 | 28 => {}
        22 => {
            apply(
                &transaction,
                &["UPDATE tts_comparisons SET played_a = 0, played_b = 0"],
            )
            .await?;
        }
        _ => return Err(UnsupportedSchema { version }.into()),
    }
    if version < 22 {
        apply(&transaction, crate::tts_routing::SCHEMA).await?;
    }
    if version < 25 {
        if version != 0 {
            migrate_chapter_jobs(&transaction).await?;
        }
        create_job_tables(&transaction).await?;
    }
    if (1..26).contains(&version) {
        migrate_audio_runs(&transaction).await?;
    }
    if version != 0 {
        apply(&transaction, &[CHAPTER_EMOTIONS]).await?;
    }
    if transaction
        .query_one_raw(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT 1 FROM pragma_table_info('analysis_jobs') WHERE name='failure'",
        ))
        .await?
        .is_none()
    {
        apply(
            &transaction,
            &["ALTER TABLE analysis_jobs ADD COLUMN failure JSON"],
        )
        .await?;
    }
    let assistant_focus = "CREATE TABLE IF NOT EXISTS assistant_focus (
        project_id TEXT PRIMARY KEY NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL, draft_configuration TEXT CHECK(draft_configuration IS NULL OR json_valid(draft_configuration))
    )";
    apply(&transaction, &[assistant_focus, CURRENT_VERSION]).await?;
    transaction.commit().await?;
    Ok(())
}

// Keep the parent table and its foreign keys intact. A run may span many
// engines, so its first unit cannot supply any other unit's configuration.
async fn migrate_audio_runs(tx: &impl ConnectionTrait) -> anyhow::Result<()> {
    apply(
        tx,
        &[
            "ALTER TABLE chapter_audio_runs RENAME COLUMN models TO old_models",
            "ALTER TABLE chapter_audio_runs ADD COLUMN models TEXT NOT NULL DEFAULT '[]'",
            "UPDATE chapter_audio_runs SET models = old_models WHERE old_models IS NOT NULL",
            "ALTER TABLE chapter_audio_runs DROP COLUMN old_models",
            "ALTER TABLE chapter_audio_runs DROP COLUMN backend",
            "ALTER TABLE chapter_audio_runs DROP COLUMN model",
            "ALTER TABLE chapter_audio_runs DROP COLUMN device",
            "ALTER TABLE chapter_audio_runs DROP COLUMN text_semantics",
        ],
    )
    .await
}

async fn create_job_tables(tx: &impl ConnectionTrait) -> anyhow::Result<()> {
    apply(tx, &[
        "CREATE TABLE IF NOT EXISTS ai_plans (session_id TEXT PRIMARY KEY REFERENCES ai_sessions(id) ON DELETE CASCADE, items TEXT NOT NULL CHECK(json_valid(items)))",
        "CREATE TABLE IF NOT EXISTS ai_message_queues (session_id TEXT PRIMARY KEY REFERENCES ai_sessions(id) ON DELETE CASCADE, revision INTEGER NOT NULL, document TEXT NOT NULL CHECK(json_valid(document)))",
        "CREATE TABLE IF NOT EXISTS analysis_jobs (
            id TEXT PRIMARY KEY NOT NULL REFERENCES analysis_inputs(id) ON DELETE CASCADE,
            project_id TEXT NOT NULL, chapter_id TEXT NOT NULL,
            parent_run_id TEXT, call_id TEXT, batch_id TEXT,
            status TEXT NOT NULL, generation INTEGER NOT NULL, dispatch_after INTEGER NOT NULL,
            checkpoint JSON, budget JSON NOT NULL, result JSON, failure JSON, created_at TEXT NOT NULL, finished_at TEXT,
            CHECK ((parent_run_id IS NOT NULL) <> (batch_id IS NOT NULL)),
            CHECK (call_id IS NULL OR parent_run_id IS NOT NULL),
            UNIQUE(parent_run_id, chapter_id)
        )",
        "CREATE UNIQUE INDEX IF NOT EXISTS analysis_chapter_owner ON analysis_jobs(project_id,chapter_id)
            WHERE status IN ('queued','running','cancelling')",
        "CREATE INDEX IF NOT EXISTS analysis_dispatch ON analysis_jobs(status,dispatch_after)",
    ]).await
}

// Retire obsolete execution identities once, without teaching the runtime to
// dispatch old actions. Keep messages, published versions and batch audio.
async fn migrate_chapter_jobs(tx: &impl ConnectionTrait) -> anyhow::Result<()> {
    apply(
        tx,
        &[
            "UPDATE ai_runs SET status='interrupted', error='interrupted',
             owner_instance=NULL, finished_at=strftime('%s','now')
         WHERE status IN ('queued','running','cancelling') AND (
             session_id IN (SELECT id FROM ai_sessions
                 WHERE task_kind <> 'project_assistant' OR protocol_version <> 2)
             OR json_extract(workspace_context,'$.action')='analyze'
             OR json_type(workspace_context,'$.action.listen_range')='object'
             OR json_type(tool_intents,'$.analyze')='text')",
            "UPDATE ai_runs SET workspace_context=json_set(workspace_context,'$.action','auto')
         WHERE json_type(workspace_context,'$.action.listen_range')='object'",
            "UPDATE ai_runs SET tool_intents=json_object(
             'format_version',2,'cast',json_extract(tool_intents,'$.cast'),
             'listen',CASE WHEN json_type(tool_intents,'$.listen')='array' THEN
                 json_array(json_extract(tool_intents,'$.listen[0]'),
                     json_extract(tool_intents,'$.listen[1].action.listen_range.count')) END)
         WHERE json_extract(tool_intents,'$.format_version')=1",
            "UPDATE listening_batches SET record=json_set(record,'$.formatVersion',2,'$.items',
             (SELECT json_group_array(json_remove(value,'$.analysis_id') ORDER BY key)
              FROM json_each(record,'$.items')))
         WHERE json_extract(record,'$.formatVersion')=1 AND json_type(record,'$.items')='array'",
        ],
    )
    .await
}

async fn migrate_assistant(transaction: &impl ConnectionTrait, version: i64) -> anyhow::Result<()> {
    if version == 19 {
        // The legacy candidate format was retired with the pre-Rig ledger.
        apply(
            transaction,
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
    apply(
        transaction,
        &[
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
        ],
    )
    .await?;
    Ok(())
}

async fn create_schema(
    db: &DatabaseConnection,
    transaction: &impl ConnectionTrait,
) -> anyhow::Result<()> {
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
        .register(chapter_emotion::Entity)
        .register(chapter_group_voice::Entity)
        .register(chapter_audio_arrangement::Entity)
        .apply(transaction)
        .await?;
    apply(transaction, &[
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
    Ok(())
}
