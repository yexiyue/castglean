//! One producer drives each frozen item; ready audio is consumed separately by the player.
use super::{
    edit::{self, Pending},
    prepare,
    store::{ChapterStage, Record},
};
use crate::{
    ai, chapter_analysis,
    chapter_analysis::jobs as analysis,
    chapter_audio::{
        self as audio, ChapterAudioInput, ChapterAudioMode, ChapterAudioStart, commands, store,
    },
    voice_binding,
};
use ai::RunStatus;
use sea_orm::{DatabaseConnection, TransactionTrait};
use std::sync::Arc;
use tauri::Manager;
use tokio::sync::mpsc::Receiver;
use tokio_util::sync::CancellationToken;

async fn cancel_analysis(
    app: &tauri::AppHandle,
    db: &DatabaseConnection,
    batch: &str,
    id: &str,
) -> anyhow::Result<()> {
    if analysis::cancel_batch(db, batch, id).await? {
        app.state::<Arc<crate::jobs::Runtime>>().cancel_analysis(id);
    }
    Ok(())
}

// An edit may move the current chapter without displacing it. Only an explicit
// switch, skip or clear may release its audio slot before completion.
async fn apply_edit(
    app: &tauri::AppHandle,
    db: &DatabaseConnection,
    batch: &mut Record,
    current: Option<usize>,
    Pending { edit, reply }: Pending,
) -> Option<usize> {
    let (updated, view) = match edit::commit(db, batch, edit, current).await {
        Ok(value) => value,
        Err(error) => {
            let _ = reply.send(Err(error));
            return current;
        }
    };
    let next = updated.continuing(batch, current);
    for item in &batch.items {
        if item.chapter.stage == ChapterStage::Analyzing
            && let Some(id) = &item.analysis_id
            && updated
                .position(&item.source.chapter_id)
                .is_none_or(|i| updated.items[i].chapter.stage != ChapterStage::Analyzing)
            && let Err(error) = cancel_analysis(app, db, &batch.id, id).await
        {
            tracing::error!(%error, "could not stop displaced chapter analysis");
        }
    }
    *batch = updated;
    batch.notify(app);
    let _ = reply.send(Ok(view));
    next
}

struct Current<'a> {
    index: usize,
    token: &'a CancellationToken,
    edits: &'a mut Receiver<Pending>,
}

impl Current<'_> {
    async fn analyze(
        &mut self,
        app: &tauri::AppHandle,
        db: &DatabaseConnection,
        batch: &mut Record,
    ) -> anyhow::Result<bool> {
        let mut id = start_analysis(app, db, batch, self.index).await?;
        loop {
            match analysis::batch_status(db, &batch.id, &id).await? {
                RunStatus::Succeeded => return Ok(true),
                RunStatus::Running | RunStatus::Queued | RunStatus::Cancelling => {
                    if !self.wait(app, db, batch).await {
                        return Ok(false);
                    }
                }
                // The previous analysis can still be cancelling when an interrupted
                // chapter reaches the front again. Wait for its lease to close first.
                RunStatus::Cancelled => {
                    batch.items[self.index].requeue();
                    id = start_analysis(app, db, batch, self.index).await?;
                }
                _ => anyhow::bail!("analysis_failed"),
            }
        }
    }

    async fn process_pending(
        &mut self,
        app: &tauri::AppHandle,
        db: &DatabaseConnection,
        batch: &mut Record,
    ) -> bool {
        while !self.token.is_cancelled()
            && let Ok(edit) = self.edits.try_recv()
        {
            let Some(index) = apply_edit(app, db, batch, Some(self.index), edit).await else {
                return false;
            };
            self.index = index;
        }
        !self.token.is_cancelled()
    }

    async fn wait(
        &mut self,
        app: &tauri::AppHandle,
        db: &DatabaseConnection,
        batch: &mut Record,
    ) -> bool {
        tokio::select! {
            biased;
            () = self.token.cancelled() => false,
            Some(edit) = self.edits.recv() => {
                let Some(index) = apply_edit(app, db, batch, Some(self.index), edit).await else {
                    return false;
                };
                self.index = index;
                true
            },
            () = tokio::time::sleep(std::time::Duration::from_millis(350)) => true,
        }
    }
}

async fn checkpoint(
    app: &tauri::AppHandle,
    db: &DatabaseConnection,
    batch: &mut Record,
    index: usize,
    stage: ChapterStage,
) -> anyhow::Result<()> {
    batch.items[index].chapter.stage = stage;
    batch.save(db).await?;
    if stage.ready() {
        crate::telemetry::capture_analytics(
            app,
            "listening_chapter_ready",
            serde_json::json!({
                "mode": batch.mode, "reused": stage == ChapterStage::Reused,
            }),
        );
    }
    batch.notify(app);
    Ok(())
}
pub(super) async fn produce(
    app: &tauri::AppHandle,
    db: &DatabaseConnection,
    batch: &mut Record,
    token: &CancellationToken,
    edits: &mut Receiver<Pending>,
) -> anyhow::Result<()> {
    let result = produce_ordered(app, db, batch, token, edits).await;
    if token.is_cancelled() || result.is_err() {
        for item in &batch.items {
            if item.chapter.stage == ChapterStage::Analyzing
                && let Some(id) = &item.analysis_id
            {
                cancel_analysis(app, db, &batch.id, id).await?;
            }
        }
    }
    result
}

async fn produce_ordered(
    app: &tauri::AppHandle,
    db: &DatabaseConnection,
    batch: &mut Record,
    token: &CancellationToken,
    edits: &mut Receiver<Pending>,
) -> anyhow::Result<()> {
    while !token.is_cancelled() {
        let pending = batch.pending();
        if let Ok(edit) = edits.try_recv() {
            let _ = apply_edit(app, db, batch, pending, edit).await;
            continue;
        }
        let Some(index) = pending else { break };
        if batch.items[index].chapter.stage != ChapterStage::Analyzing {
            checkpoint(app, db, batch, index, ChapterStage::Checking).await?;
        }
        let mut current = Current {
            index,
            token,
            edits,
        };
        if let Err(error) = chapter(app, db, batch, &mut current).await {
            let index = current.index;
            if token.is_cancelled() {
                break;
            }
            tracing::info!(chapter=%batch.items[index].source.chapter_id,%error,"batch chapter failed");
            let code = match error.to_string().as_str() {
                "source_changed" => "source_changed",
                "voice_required" => "voice_required",
                "narrator_changed" => "narrator_changed",
                "analysis_model_required" | "configuration_changed" => "analysis_model_required",
                "casting_blocked" => "casting_blocked",
                "analysis_failed" => "analysis_failed",
                // The analysis and synthesis workers own their terminal errors.
                "generation_failed"
                | "stopped"
                | "chapter_audio_blocked"
                | "chapter_audio_conflict" => "generation_failed",
                _ => {
                    tracing::error!(name: "host.batch_chapter_failed", "batch chapter preparation failed");
                    "generation_failed"
                }
            };
            batch.items[index].chapter.error = Some(code.to_owned());
            checkpoint(app, db, batch, index, ChapterStage::Failed).await?;
            crate::telemetry::capture_analytics(
                app,
                "listening_chapter_failed",
                serde_json::json!({
                    "mode": batch.mode, "reason": code,
                }),
            );
        }
    }
    Ok(())
}
async fn start_analysis(
    app: &tauri::AppHandle,
    db: &DatabaseConnection,
    batch: &mut Record,
    index: usize,
) -> anyhow::Result<String> {
    if let Some(id) = batch.items[index].analysis_id.clone() {
        let status = analysis::batch_status(db, &batch.id, &id).await?;
        if matches!(
            status,
            RunStatus::Running | RunStatus::Queued | RunStatus::Cancelling
        ) || (batch.items[index].chapter.stage == ChapterStage::Analyzing
            && !matches!(status, RunStatus::Interrupted | RunStatus::Cancelled))
        {
            checkpoint(app, db, batch, index, ChapterStage::Analyzing).await?;
            return Ok(id);
        }
    }
    let config = batch
        .configuration
        .clone()
        .ok_or_else(|| anyhow::anyhow!("analysis_model_required"))?;
    let llm = app.state::<Arc<crate::llm::LlmState>>();
    let lease = llm
        .acquire(&config.selection)
        .map_err(|_| anyhow::anyhow!("analysis_model_required"))?;
    anyhow::ensure!(
        lease.connection.revision == config.revision,
        "configuration_changed"
    );
    drop(lease);
    let id = admit_analysis(db, batch, index, config).await?;
    batch.notify(app);
    app.state::<Arc<crate::jobs::Runtime>>().wake();
    Ok(id)
}

async fn admit_analysis(
    db: &DatabaseConnection,
    batch: &mut Record,
    index: usize,
    configuration: ai::Configuration,
) -> anyhow::Result<String> {
    let source = &batch.items[index].source;
    let tx = db.begin().await?;
    crate::project::store::lock(&tx, &source.project_id).await?;
    let run = analysis::admit(
        &tx,
        &source.project_id,
        &source.chapter_id,
        analysis::Origin::Batch(&batch.id),
        configuration,
        batch.items[index].analysis_id.as_deref(),
    )
    .await?;
    // The queue can only see the new run once its actual analysis input matches the batch.
    anyhow::ensure!(
        analysis::frozen_source(&tx, &run.id).await? == *source,
        "source_changed"
    );
    let item = &mut batch.items[index];
    let previous_run = item.analysis_id.replace(run.id.clone());
    let previous_stage = std::mem::replace(&mut item.chapter.stage, ChapterStage::Analyzing);
    let saved = async {
        batch.save(&tx).await?;
        tx.commit().await?;
        Ok(run.id)
    }
    .await;
    if saved.is_err() {
        let item = &mut batch.items[index];
        item.analysis_id = previous_run;
        item.chapter.stage = previous_stage;
    }
    saved
}

async fn chapter(
    app: &tauri::AppHandle,
    db: &DatabaseConnection,
    batch: &mut Record,
    current: &mut Current<'_>,
) -> anyhow::Result<()> {
    let token = current.token;
    let source = batch.items[current.index].source.clone();
    anyhow::ensure!(
        chapter_analysis::analysis_binding(db, &batch.project, &source.chapter_id).await? == source,
        "source_changed"
    );
    if let Some(row) = store::reusable_recording(
        db,
        app.state::<audio::ChapterAudioState>().inner(),
        &source,
        batch.mode,
    )
    .await?
    {
        batch.items[current.index].chapter.run_id = Some(row.id);
        return checkpoint(app, db, batch, current.index, ChapterStage::Reused).await;
    }
    if batch.mode == ChapterAudioMode::Narrator && batch.narrator.is_none() {
        batch.narrator = voice_binding::single_narrator(
            app,
            batch.device,
            &batch.project,
            &source.chapter_id,
            batch.purpose(),
        )
        .await?;
        anyhow::ensure!(batch.narrator.is_some(), "voice_required");
        batch.save(db).await?;
    }
    let input = ChapterAudioInput::Listening {
        mode: batch.mode,
        device: batch.device,
        narrator: batch.narrator.clone(),
        route: batch.narrator_route.clone(),
    };
    if batch.mode == ChapterAudioMode::MultiRole {
        let check = || {
            commands::chapter_audio_check(
                app.clone(),
                source.project_id.clone(),
                source.chapter_id.clone(),
                input.clone(),
                None,
            )
        };
        let mut preflight = check().await?;
        if !current.process_pending(app, db, batch).await {
            return Ok(());
        }
        if prepare::needs_analysis(&preflight) {
            if !current.analyze(app, db, batch).await? {
                return Ok(());
            }
            preflight = check().await?
        }
        checkpoint(app, db, batch, current.index, ChapterStage::Casting).await?;
        prepare::complete_cast(app, &source, batch, preflight, token)
            .await
            .map_err(|error| match error {
                prepare::PrepareError::VoiceRequired => anyhow::anyhow!("voice_required"),
                prepare::PrepareError::Cancelled => anyhow::anyhow!("stopped"),
                prepare::PrepareError::Blocked => anyhow::anyhow!("casting_blocked"),
            })?;
        // Committed bindings are now readable, even if the synthesizer is busy.
        checkpoint(app, db, batch, current.index, ChapterStage::WaitingForAudio).await?;
    }
    let (status, owned) = loop {
        if !current.process_pending(app, db, batch).await {
            return Ok(());
        }
        match audio::admission::start_audio(
            app.clone(),
            batch.project.clone(),
            source.chapter_id.clone(),
            input.clone(),
            ChapterAudioStart::Fresh { inherit_from: None },
            Some(&source),
        )
        .await
        {
            Ok(accepted) => break accepted,
            Err(audio::ChapterAudioError::Busy) => {
                if batch.items[current.index].chapter.stage != ChapterStage::WaitingForAudio {
                    checkpoint(app, db, batch, current.index, ChapterStage::WaitingForAudio)
                        .await?;
                }
                if !current.wait(app, db, batch).await {
                    return Ok(());
                }
            }
            Err(error) => return Err(error.into()),
        }
    };
    let id = status.run.id.clone();
    batch.items[current.index].chapter.run_id = Some(id.clone());
    if let Err(error) = checkpoint(app, db, batch, current.index, ChapterStage::Generating).await {
        if owned {
            prepare::cancel_and_wait(app, &id).await?;
        }
        return Err(error);
    }
    if !token.is_cancelled()
        && current.edits.is_empty()
        && batch.mode == ChapterAudioMode::MultiRole
        && !batch
            .items
            .iter()
            .any(|item| item.chapter.stage == ChapterStage::Analyzing)
        && let Err(error) = prepare_next_analysis(app, db, batch, current.index + 1, input).await
    {
        // The next iteration owns failures and retries for this chapter.
        tracing::debug!(%error, "deferred next chapter analysis");
    }
    loop {
        if token.is_cancelled() {
            if owned {
                prepare::cancel_and_wait(app, &id).await?;
            }
            anyhow::bail!("stopped")
        }
        let row = store::find(db, &id).await?;
        match row.status.as_str() {
            "succeeded" => {
                anyhow::ensure!(
                    store::complete(db, &app.state::<audio::ChapterAudioState>(), &row).await?,
                    "audio_unavailable"
                );
                return checkpoint(
                    app,
                    db,
                    batch,
                    current.index,
                    if owned {
                        ChapterStage::Completed
                    } else {
                        ChapterStage::Reused
                    },
                )
                .await;
            }
            "running" | "queued" => {
                if !current.wait(app, db, batch).await {
                    if owned && let Err(error) = prepare::cancel_and_wait(app, &id).await {
                        tracing::error!(%error, "could not persist synthesis cancellation");
                    }
                    return Ok(());
                }
            }
            _ => anyhow::bail!("generation_failed"),
        }
    }
}

async fn prepare_next_analysis(
    app: &tauri::AppHandle,
    db: &DatabaseConnection,
    batch: &mut Record,
    index: usize,
    input: ChapterAudioInput,
) -> anyhow::Result<()> {
    let Some(item) = batch
        .items
        .get(index)
        .filter(|item| item.chapter.stage == ChapterStage::Queued)
    else {
        return Ok(());
    };
    if store::reusable_recording(
        db,
        app.state::<audio::ChapterAudioState>().inner(),
        &item.source,
        batch.mode,
    )
    .await?
    .is_some()
    {
        return Ok(());
    }
    let preflight = commands::chapter_audio_check(
        app.clone(),
        batch.project.clone(),
        item.source.chapter_id.clone(),
        input,
        None,
    )
    .await?;
    if prepare::needs_analysis(&preflight) {
        start_analysis(app, db, batch, index).await?;
    }
    Ok(())
}

#[cfg(test)]
mod analysis_admission_tests {
    use super::*;
    use crate::database::entity::analysis_job;
    use sea_orm::ConnectionTrait;
    use sea_orm::EntityTrait;

    #[tokio::test]
    async fn analysis_admission_checks_frozen_source_after_directory_edit() {
        let (_root, db, _project, lease) =
            crate::novel_import::splitting::test_support::fixture_saved().await;
        let mut batch = super::super::admit_batch(
            &db,
            super::super::BatchRequest {
                request_id: "analysis-batch".into(),
                project_id: "project".into(),
                first_chapter_id: "chapter".into(),
                target: super::super::BatchTarget::MultiRoleChapter,
                configuration: None,
            },
            Default::default(),
            None,
        )
        .await
        .unwrap();
        use crate::database::entity::ai_run;
        let config: ai::Configuration = serde_json::from_value(
            ai_run::Entity::find_by_id(lease.run_id())
                .one(&db)
                .await
                .unwrap()
                .unwrap()
                .configuration,
        )
        .unwrap();
        let tx = db.begin().await.unwrap();
        tx.execute_unprepared("UPDATE chapters SET start=3 WHERE id='chapter'")
            .await
            .unwrap();
        tx.execute_unprepared("UPDATE projects SET revision=revision+1 WHERE id='project'")
            .await
            .unwrap();
        tx.commit().await.unwrap();
        let error = admit_analysis(&db, &mut batch, 0, config.clone())
            .await
            .unwrap_err();
        assert_eq!(error.to_string(), "source_changed");
        assert!(
            analysis_job::Entity::find()
                .one(&db)
                .await
                .unwrap()
                .is_none()
        );
        let current = chapter_analysis::analysis_binding(&db, "project", "chapter")
            .await
            .unwrap();
        batch.items[0].source = current.clone();
        db.execute_unprepared(
            "CREATE TRIGGER reject_batch BEFORE UPDATE ON listening_batches BEGIN SELECT RAISE(ABORT,'injected'); END",
        )
        .await
        .unwrap();
        assert!(
            admit_analysis(&db, &mut batch, 0, config.clone())
                .await
                .is_err()
        );
        assert!(batch.items[0].analysis_id.is_none());
        assert!(
            analysis_job::Entity::find()
                .one(&db)
                .await
                .unwrap()
                .is_none()
        );
        db.execute_unprepared("DROP TRIGGER reject_batch")
            .await
            .unwrap();
        let id = admit_analysis(&db, &mut batch, 0, config).await.unwrap();
        let persisted = super::super::store::read(&db, "project", Some(&batch.id))
            .await
            .unwrap()
            .unwrap();
        let view = persisted.view(&db).await.unwrap();
        assert_eq!(view.analysis_jobs["chapter"].id, id);
        assert_eq!(view.analysis_jobs["chapter"].status, ai::RunStatus::Queued);
        assert_eq!(view.chapters[0].stage, ChapterStage::Analyzing);
        assert!(!analysis::cancel_batch(&db, "unrelated", &id).await.unwrap());
        assert!(analysis::batch_status(&db, "unrelated", &id).await.is_err());
        assert_eq!(
            analysis::batch_status(&db, &batch.id, &id).await.unwrap(),
            RunStatus::Queued
        );
        assert!(analysis::cancel_batch(&db, &batch.id, &id).await.unwrap());
        let view = persisted.view(&db).await.unwrap();
        assert_eq!(
            view.analysis_jobs["chapter"].status,
            ai::RunStatus::Cancelled
        );
        assert_eq!(analysis::frozen_source(&db, &id).await.unwrap(), current);
    }
}
