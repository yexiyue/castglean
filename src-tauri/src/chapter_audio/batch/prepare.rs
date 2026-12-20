//! Prepare chapter voices and coordinate cancellation with the synthesis worker.
use super::Record;
use crate::chapter_analysis::SourceBinding;
use crate::chapter_audio::{
    ChapterAudioBlockerKind, ChapterAudioCheck, ChapterAudioError, ChapterAudioState, commands,
    plan, store,
};
use sea_orm::DatabaseConnection;
use tauri::Manager;
use tokio_util::sync::CancellationToken;

/// Wait for the engine to acknowledge a cancellation before releasing the owning workflow.
pub(super) async fn cancel_and_wait(
    app: &tauri::AppHandle,
    id: &str,
) -> Result<(), ChapterAudioError> {
    let state = app.state::<ChapterAudioState>();
    let Some(mut worker) = state.cancellation(id) else {
        return Ok(());
    };
    let receipt = commands::chapter_audio_cancel(app.clone(), id.to_owned()).await;
    if receipt.is_err() {
        state.request_cancel(id);
    }
    // The engine drops the sender after closing synthesis and releasing its permit.
    while worker.changed().await.is_ok() {}
    receipt.map(|_| ())
}

pub(super) fn needs_analysis(check: &ChapterAudioCheck) -> bool {
    check.blockers.iter().any(|b| {
        matches!(
            b.kind,
            ChapterAudioBlockerKind::NoAnalysis | ChapterAudioBlockerKind::AnalysisInvalid
        )
    })
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum PrepareError {
    Blocked,
    VoiceRequired,
    Cancelled,
}

impl From<crate::voice_binding::BindingError> for PrepareError {
    fn from(error: crate::voice_binding::BindingError) -> Self {
        match error {
            crate::voice_binding::BindingError::InvalidVoiceRef => Self::VoiceRequired,
            _ => Self::Blocked,
        }
    }
}

pub(super) async fn complete_cast(
    app: &tauri::AppHandle,
    source: &SourceBinding,
    batch: &Record,
    check: ChapterAudioCheck,
    token: &CancellationToken,
) -> Result<(), PrepareError> {
    use crate::voice_binding;
    if let Some(blocker) = check
        .blockers
        .into_iter()
        .find(|blocker| blocker.kind != ChapterAudioBlockerKind::MissingBinding)
    {
        return Err(match blocker.kind {
            ChapterAudioBlockerKind::ResourceNotReady | ChapterAudioBlockerKind::VoiceMissing => {
                PrepareError::VoiceRequired
            }
            _ => PrepareError::Blocked,
        });
    }
    if token.is_cancelled() {
        return Err(PrepareError::Cancelled);
    }
    let db = app.state::<DatabaseConnection>();
    let pool = voice_binding::casting_pool(
        app,
        batch.device,
        &source.project_id,
        &source.chapter_id,
        batch.purpose(),
    )
    .await
    .map_err(|_| PrepareError::Blocked)?;
    let scope = load_casting_scope(app, db.inner(), source).await?;
    let narrator = batch.narrator.as_ref();
    if !voice_binding::casting_needed(db.inner(), &source.project_id, &scope, &pool, narrator)
        .await?
    {
        return Ok(());
    }
    let voices = app.state::<crate::voices::VoiceState>();
    let _guard = voices.binding_changes.lock().await;
    if token.is_cancelled() {
        return Err(PrepareError::Cancelled);
    }
    // A group voice edit shares this lock and can change whether a narrator is required.
    let scope = load_casting_scope(app, db.inner(), source).await?;
    if token.is_cancelled() {
        return Err(PrepareError::Cancelled);
    }
    // A library item could have been edited or deleted before the binding lock.
    let pool = if pool.has_library() {
        voice_binding::casting_pool(
            app,
            batch.device,
            &source.project_id,
            &source.chapter_id,
            batch.purpose(),
        )
        .await?
    } else {
        pool
    };
    voice_binding::commit_cast(db.inner(), source, &batch.id, &scope, &pool, narrator).await?;
    Ok(())
}

async fn load_casting_scope(
    app: &tauri::AppHandle,
    db: &DatabaseConnection,
    source: &SourceBinding,
) -> Result<crate::voice_binding::CastingScope, PrepareError> {
    let root = store::sources_root(&crate::storage::data(app));
    let db = db.clone();
    let source = source.clone();
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(plan::casting_scope(&db, &root, &source))
    })
    .await
    .map_err(|_| PrepareError::Blocked)?
    .map_err(|_| PrepareError::Blocked)
}
