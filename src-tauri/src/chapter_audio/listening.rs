//! Follow a chapter production job until its first playable unit and its terminal state.
use super::{
    ChapterAudioError, ChapterAudioInput, ChapterAudioStart, ChapterAudioState, commands, store,
};
use crate::chapter_analysis::SourceBinding;
use sea_orm::DatabaseConnection;
use tauri::Manager;
use tauri_specta::Event;
use tokio_util::sync::CancellationToken;

pub(crate) enum ListeningEnd {
    Complete,
    Cancelled,
}

pub(crate) struct ListeningJob {
    pub id: String,
    owned: bool,
    goal_id: String,
}

impl ListeningJob {
    pub(crate) async fn start(
        app: &tauri::AppHandle,
        source: &SourceBinding,
        goal: &str,
        input: ChapterAudioInput,
    ) -> Result<Self, ChapterAudioError> {
        let (status, owned) = super::admission::start_audio(
            app.clone(),
            source.project_id.clone(),
            source.chapter_id.clone(),
            input,
            ChapterAudioStart::Fresh { inherit_from: None },
            Some(source),
        )
        .await?;
        let id = status.run.id;
        Ok(Self {
            goal_id: goal.to_owned(),
            owned,
            id,
        })
    }

    pub(crate) fn reuse(goal: &str, id: String) -> Self {
        Self {
            id,
            owned: false,
            goal_id: goal.to_owned(),
        }
    }

    pub(crate) async fn cancel_owned(
        &self,
        app: &tauri::AppHandle,
    ) -> Result<(), ChapterAudioError> {
        if self.owned {
            cancel_and_wait(app, &self.id).await?;
        }
        Ok(())
    }

    pub(crate) async fn follow(
        &self,
        app: &tauri::AppHandle,
        db: &DatabaseConnection,
        source: &SourceBinding,
        token: &CancellationToken,
    ) -> Result<ListeningEnd, ChapterAudioError> {
        let id = &self.id;
        let mut announced = false;
        loop {
            if token.is_cancelled() {
                self.cancel_owned(app).await?;
                return Ok(ListeningEnd::Cancelled);
            }
            let row = store::find(db, id).await?;
            match row.status.as_str() {
                "cancelled" => return Ok(ListeningEnd::Cancelled),
                "cancelling" => {
                    tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                    continue;
                }
                "failed" | "interrupted" => return Err(ChapterAudioError::Conflict),
                _ => {}
            }
            if !announced && row.completed_units > 0 {
                let units = store::units(db, id).await?;
                let state = app.state::<ChapterAudioState>();
                if units
                    .iter()
                    .find(|unit| unit.status != "empty")
                    .is_some_and(|first| state.readable_unit(first))
                {
                    super::ChapterListeningReady {
                        goal_id: self.goal_id.clone(),
                        project_id: source.project_id.clone(),
                        chapter_id: source.chapter_id.clone(),
                        run_id: id.clone(),
                    }
                    .emit_to(app, "main")
                    .map_err(|_| ChapterAudioError::ReadFailed)?;
                    announced = true;
                }
            }
            if row.status == "succeeded" {
                return if announced {
                    Ok(ListeningEnd::Complete)
                } else {
                    Err(ChapterAudioError::InvalidData)
                };
            }
            tokio::select! {
                () = token.cancelled() => {},
                () = tokio::time::sleep(std::time::Duration::from_millis(400)) => {},
            }
        }
    }
}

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

pub(crate) fn needs_analysis(check: &super::ChapterAudioCheck) -> bool {
    check.blockers.iter().any(|b| {
        matches!(
            b.kind,
            super::ChapterAudioBlockerKind::NoAnalysis
                | super::ChapterAudioBlockerKind::AnalysisInvalid
        )
    })
}

pub(crate) enum PrepareError {
    Blocked(Box<super::ChapterAudioBlocker>),
    Assignment,
    Cancelled,
}

/// Start a multi-character chapter from the playback bar without opening an assistant run.
pub(super) async fn start_chapter(
    app: tauri::AppHandle,
    project_id: String,
    chapter_id: String,
    device: Option<super::ChapterAudioDeviceChoice>,
    narrator: Option<crate::voice_binding::VoiceRef>,
) -> Result<super::ChapterAudioStatusView, ChapterAudioError> {
    let db = app
        .try_state::<DatabaseConnection>()
        .ok_or(ChapterAudioError::ReadFailed)?;
    let db = db.inner();
    let source = crate::chapter_analysis::analysis_binding(db, &project_id, &chapter_id).await?;
    let state = app.state::<ChapterAudioState>();
    if let Some(row) =
        store::reusable_recording(db, &state, &source, super::ChapterAudioMode::MultiRole).await?
    {
        return store::status_view(db, &state, &row).await;
    }
    let narrator = match narrator {
        Some(voice) => Some(voice),
        None => {
            crate::app_state::book_audio::book_audio_settings(app.clone(), project_id.clone(), None)
                .await
                .map_err(|_| ChapterAudioError::ReadFailed)?
                .preferences
                .voice
        }
    };
    let input = ChapterAudioInput::Listening {
        device,
        narrator: narrator.clone(),
    };
    let check = commands::chapter_audio_check(
        app.clone(),
        project_id.clone(),
        chapter_id.clone(),
        input.clone(),
        None,
    )
    .await?;
    complete_cast(
        &app,
        &source,
        &uuid::Uuid::new_v4().to_string(),
        check,
        device,
        narrator.as_ref(),
        crate::tts_routing::Purpose::Listening,
        &tokio_util::sync::CancellationToken::new(),
    )
    .await
    .map_err(|error| match error {
        PrepareError::Blocked(blocker) => ChapterAudioError::Blocked {
            blockers: vec![*blocker],
        },
        PrepareError::Assignment => ChapterAudioError::InvalidData,
        PrepareError::Cancelled => ChapterAudioError::Conflict,
    })?;
    super::admission::start_audio(
        app,
        project_id,
        chapter_id,
        input,
        ChapterAudioStart::Fresh { inherit_from: None },
        Some(&source),
    )
    .await
    .map(|(status, _)| status)
}

#[expect(
    clippy::too_many_arguments,
    reason = "Casting preflight, preferences and cancellation share one admission"
)]
pub(crate) async fn complete_cast(
    app: &tauri::AppHandle,
    source: &SourceBinding,
    origin: &str,
    check: super::ChapterAudioCheck,
    device: Option<super::ChapterAudioDeviceChoice>,
    narrator: Option<&crate::voice_binding::VoiceRef>,
    purpose: crate::tts_routing::Purpose,
    token: &CancellationToken,
) -> Result<(), PrepareError> {
    use crate::voice_binding;
    if let Some(blocker) = check
        .blockers
        .into_iter()
        .find(|blocker| blocker.kind != super::ChapterAudioBlockerKind::MissingBinding)
    {
        return Err(PrepareError::Blocked(Box::new(blocker)));
    }
    if token.is_cancelled() {
        return Err(PrepareError::Cancelled);
    }
    let db = app.state::<DatabaseConnection>();
    let pool =
        voice_binding::ready_presets(app, device, &source.project_id, &source.chapter_id, purpose)
            .await
            .map_err(|_| PrepareError::Assignment)?;
    let scope = load_casting_scope(app, db.inner(), source).await?;
    if !voice_binding::casting_needed(db.inner(), &source.project_id, &scope, &pool, narrator)
        .await
        .map_err(|_| PrepareError::Assignment)?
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
    voice_binding::commit_cast(db.inner(), source, origin, &scope, &pool, narrator)
        .await
        .map_err(|_| PrepareError::Assignment)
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
        tauri::async_runtime::block_on(super::plan::casting_scope(&db, &root, &source))
    })
    .await
    .map_err(|_| PrepareError::Assignment)?
    .map_err(|_| PrepareError::Assignment)
}
