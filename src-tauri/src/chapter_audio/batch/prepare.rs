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

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub(super) enum PrepareError {
    #[error("casting_blocked")]
    Blocked,
    #[error("model_required")]
    ModelRequired,
    #[error("model_incompatible")]
    ModelIncompatible,
    #[error("voice_resource_required")]
    ResourceRequired,
    #[error("voice_missing")]
    VoiceMissing,
    #[error("voice_route_changed")]
    RouteChanged,
    #[error("narrator_required")]
    NarratorRequired,
    #[error("no_matching_voice")]
    NoMatchingVoice,
    #[error("stopped")]
    Cancelled,
}

#[derive(Default)]
pub(super) struct CastStats {
    pub presets: usize,
    pub library: usize,
    pub targets: usize,
    pub ready_models: usize,
    pub changes: crate::voice_binding::CastChanges,
}

fn missing_candidates(ready_models: usize) -> PrepareError {
    if ready_models == 0 {
        PrepareError::ModelRequired
    } else {
        PrepareError::ModelIncompatible
    }
}

pub(super) async fn check_resources(
    app: &tauri::AppHandle,
    source: &SourceBinding,
    batch: &Record,
) -> Result<(), PrepareError> {
    let pool = crate::voice_binding::casting_pool(
        app,
        batch.device,
        &source.project_id,
        &source.chapter_id,
        batch.purpose(),
    )
    .await?;
    // Existing bindings can use a route excluded from new automatic choices.
    if pool.candidate_counts() == (0, 0)
        && batch.narrator.is_none()
        && !crate::voice_binding::has_saved_voice(
            app.state::<DatabaseConnection>().inner(),
            &source.project_id,
        )
        .await?
    {
        return Err(missing_candidates(pool.ready_models));
    }
    Ok(())
}

impl From<crate::voice_binding::BindingError> for PrepareError {
    fn from(error: crate::voice_binding::BindingError) -> Self {
        match error {
            crate::voice_binding::BindingError::InvalidVoiceRef => Self::RouteChanged,
            crate::voice_binding::BindingError::NoMatchingVoice => Self::NoMatchingVoice,
            crate::voice_binding::BindingError::NarratorRequired => Self::NarratorRequired,
            _ => Self::Blocked,
        }
    }
}

pub(super) async fn complete_cast(
    app: &tauri::AppHandle,
    source: &SourceBinding,
    batch: &Record,
    check: ChapterAudioCheck,
    stats: &mut CastStats,
    token: &CancellationToken,
) -> Result<(), PrepareError> {
    use crate::voice_binding;
    if let Some(blocker) = check
        .blockers
        .into_iter()
        .find(|blocker| blocker.kind != ChapterAudioBlockerKind::MissingBinding)
    {
        return Err(match blocker.kind {
            ChapterAudioBlockerKind::ResourceNotReady => PrepareError::ResourceRequired,
            ChapterAudioBlockerKind::VoiceMissing => PrepareError::VoiceMissing,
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
    stats.ready_models = pool.ready_models;
    stats.targets = scope.targets.len();
    (stats.presets, stats.library) = pool.candidate_counts();
    let narrator = batch.narrator.as_ref();
    if !voice_binding::casting_needed(db.inner(), &source.project_id, &scope, &pool, narrator)
        .await
        .map_err(|error| {
            let cause = PrepareError::from(error);
            if stats.presets + stats.library == 0
                && matches!(
                    cause,
                    PrepareError::NarratorRequired | PrepareError::NoMatchingVoice
                )
            {
                missing_candidates(pool.ready_models)
            } else {
                cause
            }
        })?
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
    stats.ready_models = pool.ready_models;
    stats.targets = scope.targets.len();
    (stats.presets, stats.library) = pool.candidate_counts();
    stats.changes =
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
