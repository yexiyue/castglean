//! One producer drives each frozen item; ready audio is consumed separately by the player.
use super::store::{ChapterStage, Record};
use crate::{
    ai, chapter_analysis,
    chapter_audio::{
        self as audio, ChapterAudioInput, ChapterAudioMode, ChapterAudioStart, commands, store,
    },
    database::entity::ai_run,
    voice_binding,
};
use sea_orm::{DatabaseConnection, EntityTrait, TransactionTrait};
use std::sync::Arc;
use tauri::Manager;
use tokio_util::sync::CancellationToken;

async fn wait_for_update(token: &CancellationToken) {
    tokio::select! {
        () = token.cancelled() => {},
        () = tokio::time::sleep(std::time::Duration::from_millis(350)) => {},
    }
}
async fn checkpoint(
    db: &DatabaseConnection,
    batch: &mut Record,
    index: usize,
    stage: ChapterStage,
) -> anyhow::Result<()> {
    batch.items[index].chapter.stage = stage;
    batch.save(db).await
}
pub(super) async fn produce(
    app: &tauri::AppHandle,
    db: &DatabaseConnection,
    batch: &mut Record,
    token: &CancellationToken,
) -> anyhow::Result<()> {
    let result = produce_ordered(app, db, batch, token).await;
    if token.is_cancelled() || result.is_err() {
        for item in &batch.items {
            if item.chapter.stage == ChapterStage::Analyzing
                && let Some(id) = &item.analysis_id
            {
                let _ = ai::runs::cancel(db, id).await;
                app.state::<Arc<crate::jobs::Runtime>>().cancel(id);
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
) -> anyhow::Result<()> {
    for index in 0..batch.items.len() {
        if token.is_cancelled() {
            break;
        }
        if batch.items[index].chapter.stage.ready() {
            continue;
        }
        if batch.items[index].chapter.stage != ChapterStage::Analyzing {
            checkpoint(db, batch, index, ChapterStage::Checking).await?;
        }
        if let Err(error) = chapter(app, db, batch, index, token).await {
            if token.is_cancelled() {
                break;
            }
            tracing::info!(chapter=%batch.items[index].source.chapter_id,%error,"batch chapter failed");
            let code = match error.to_string().as_str() {
                "source_changed" => "source_changed",
                "voice_required" => "voice_required",
                "analysis_model_required" | "configuration_changed" => "analysis_model_required",
                "casting_blocked" => "casting_blocked",
                "analysis_failed" => "analysis_failed",
                _ => "generation_failed",
            };
            batch.items[index].chapter.error = Some(code.to_owned());
            checkpoint(db, batch, index, ChapterStage::Failed).await?;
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
        let previous = ai_run::Entity::find_by_id(&id).one(db).await?;
        if batch.items[index].chapter.stage == ChapterStage::Analyzing
            || previous.is_some_and(|run| {
                matches!(run.status.as_str(), "running" | "queued" | "cancelling")
            })
        {
            checkpoint(db, batch, index, ChapterStage::Analyzing).await?;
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
    let id = uuid::Uuid::new_v4().to_string();
    let chapter = &batch.items[index].chapter;
    let session = ai::create_session(
        db,
        ai::CreateSession {
            id: id.clone(),
            project_id: batch.project.clone(),
            chapter_id: Some(chapter.chapter_id.clone()),
            task_kind: "chapter_analysis".into(),
            title: chapter.title.chars().take(120).collect(),
        },
    )
    .await?;
    admit_analysis(db, batch, index, &session.id, &id, config).await?;
    app.state::<Arc<crate::jobs::Runtime>>().wake();
    Ok(id)
}

async fn await_analysis(
    db: &DatabaseConnection,
    id: &str,
    token: &CancellationToken,
) -> anyhow::Result<()> {
    loop {
        anyhow::ensure!(!token.is_cancelled(), "stopped");
        let row = ai_run::Entity::find_by_id(id)
            .one(db)
            .await?
            .ok_or_else(|| anyhow::anyhow!("analysis_failed"))?;
        match row.status.as_str() {
            "succeeded" => return Ok(()),
            "running" | "queued" | "cancelling" => wait_for_update(token).await,
            _ => anyhow::bail!("analysis_failed"),
        }
    }
}
async fn admit_analysis(
    db: &DatabaseConnection,
    batch: &mut Record,
    index: usize,
    session_id: &str,
    request_id: &str,
    configuration: ai::Configuration,
) -> anyhow::Result<()> {
    let source = &batch.items[index].source;
    let tx = db.begin().await?;
    let revision = crate::project::store::lock(&tx, &source.project_id).await?;
    let run = ai::start_analysis_run(
        &tx,
        ai::StartRun {
            resume: vec![],
            workspace_context: None,
            session_id: session_id.into(),
            request_id: request_id.into(),
            configuration,
            confirm_rebind: false,
            expected_project_revision: revision,
            trigger: ai::Trigger::Message {
                message: "分析本章角色归属".into(),
            },
        },
    )
    .await?;
    // The queue can only see the new run once its actual analysis input matches the batch.
    anyhow::ensure!(
        chapter_analysis::frozen_source(&tx, &run.id).await? == *source,
        "source_changed"
    );
    let item = &mut batch.items[index];
    let previous_run = item.analysis_id.replace(run.id);
    let previous_stage = std::mem::replace(&mut item.chapter.stage, ChapterStage::Analyzing);
    let saved = async {
        batch.save(&tx).await?;
        tx.commit().await?;
        Ok(())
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
    index: usize,
    token: &CancellationToken,
) -> anyhow::Result<()> {
    let source = batch.items[index].source.clone();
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
        batch.items[index].chapter.run_id = Some(row.id);
        return checkpoint(db, batch, index, ChapterStage::Reused).await;
    }
    if batch.mode == ChapterAudioMode::Narrator && batch.narrator.is_none() {
        let choices = voice_binding::ready_presets(
            app,
            batch.device,
            &batch.project,
            &source.chapter_id,
            crate::tts_routing::Purpose::Production,
        )
        .await?;
        batch.narrator = choices.default_narrator().cloned();
        anyhow::ensure!(batch.narrator.is_some(), "voice_required");
        batch.save(db).await?;
    }
    let input = match batch.mode {
        ChapterAudioMode::MultiRole => ChapterAudioInput::Listening {
            device: batch.device,
            narrator: batch.narrator.clone(),
        },
        ChapterAudioMode::Narrator => ChapterAudioInput::Narrator {
            voice: batch.narrator.clone(),
            device: batch.device,
        },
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
        if audio::needs_analysis(&preflight) {
            let id = start_analysis(app, db, batch, index).await?;
            await_analysis(db, &id, token).await?;
            preflight = check().await?
        }
        if !preflight.ready {
            checkpoint(db, batch, index, ChapterStage::Casting).await?;
        }
        audio::complete_cast(
            app,
            &source,
            &batch.id,
            preflight,
            batch.device,
            batch.narrator.as_ref(),
            crate::tts_routing::Purpose::Production,
            token,
        )
        .await
        .map_err(|_| anyhow::anyhow!("casting_blocked"))?;
    }
    let (status, owned) = loop {
        anyhow::ensure!(!token.is_cancelled(), "stopped");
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
                if batch.items[index].chapter.stage != ChapterStage::WaitingForAudio {
                    checkpoint(db, batch, index, ChapterStage::WaitingForAudio).await?;
                }
                wait_for_update(token).await;
            }
            Err(error) => return Err(error.into()),
        }
    };
    let id = status.run.id.clone();
    batch.items[index].chapter.run_id = Some(id.clone());
    if let Err(error) = checkpoint(db, batch, index, ChapterStage::Generating).await {
        if owned {
            audio::listening::cancel_and_wait(app, &id).await?;
        }
        return Err(error);
    }
    if !token.is_cancelled()
        && batch.mode == ChapterAudioMode::MultiRole
        && let Err(error) = prepare_next_analysis(app, db, batch, index + 1, input).await
    {
        // The next iteration owns failures and retries for this chapter.
        tracing::debug!(%error, "deferred next chapter analysis");
    }
    loop {
        if token.is_cancelled() {
            if owned {
                audio::listening::cancel_and_wait(app, &id).await?;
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
                    db,
                    batch,
                    index,
                    if owned {
                        ChapterStage::Completed
                    } else {
                        ChapterStage::Reused
                    },
                )
                .await;
            }
            "running" | "queued" => wait_for_update(token).await,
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
        .filter(|item| !item.chapter.stage.ready())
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
    if audio::needs_analysis(&preflight) {
        start_analysis(app, db, batch, index).await?;
    }
    Ok(())
}

#[cfg(test)]
mod analysis_admission_tests {
    use super::*;
    use sea_orm::ConnectionTrait;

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
                count: 1,
                configuration: None,
                narrator: None,
            },
            Default::default(),
            None,
        )
        .await
        .unwrap();
        let session = ai::create_session(
            &db,
            ai::CreateSession {
                id: uuid::Uuid::new_v4().to_string(),
                project_id: "project".into(),
                chapter_id: Some("chapter".into()),
                task_kind: "chapter_analysis".into(),
                title: "分析".into(),
            },
        )
        .await
        .unwrap();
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
        let error = admit_analysis(&db, &mut batch, 0, &session.id, "attempt", config.clone())
            .await
            .unwrap_err();
        assert_eq!(error.to_string(), "source_changed");
        assert!(
            ai_run::Entity::find_by_id("attempt")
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
            admit_analysis(&db, &mut batch, 0, &session.id, "attempt", config.clone())
                .await
                .is_err()
        );
        assert!(batch.items[0].analysis_id.is_none());
        assert!(
            ai_run::Entity::find_by_id("attempt")
                .one(&db)
                .await
                .unwrap()
                .is_none()
        );
        db.execute_unprepared("DROP TRIGGER reject_batch")
            .await
            .unwrap();
        admit_analysis(&db, &mut batch, 0, &session.id, "attempt", config)
            .await
            .unwrap();
        let persisted = super::super::store::read(&db, "project", Some(&batch.id))
            .await
            .unwrap()
            .unwrap();
        let view = persisted.view(&db).await.unwrap();
        assert_eq!(view.analysis_runs["chapter"].id, "attempt");
        assert_eq!(view.analysis_runs["chapter"].status, ai::RunStatus::Queued);
        assert_eq!(view.chapters[0].stage, ChapterStage::Analyzing);
        ai::runs::cancel(&db, "attempt").await.unwrap();
        let view = persisted.view(&db).await.unwrap();
        assert_eq!(
            view.analysis_runs["chapter"].status,
            ai::RunStatus::Cancelled
        );
        assert_eq!(
            chapter_analysis::frozen_source(&db, "attempt")
                .await
                .unwrap(),
            current
        );
    }
}
