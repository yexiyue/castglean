//! The supervising task survives a dropped tool future and drains any in-flight request.
use super::{Entity, Job};
use crate::ai::{self, RunFailure, messages::ResultReference, tasks::Model};
use sea_orm::{DatabaseConnection, EntityTrait};
use std::path::Path;
use tokio_util::sync::CancellationToken;

pub(crate) async fn run(
    app: Option<&tauri::AppHandle>,
    db: &DatabaseConnection,
    root: &Path,
    job: Job,
    model: Model,
    token: &CancellationToken,
) -> Result<ResultReference, RunFailure> {
    let token = token.child_token();
    let cancel = token.clone();
    let _guard = token.clone().drop_guard();
    let root = root.to_owned();
    let db = db.clone();
    let worker_db = db.clone();
    let worker_job = job.clone();
    let telemetry_app = app.cloned();
    let started = std::time::Instant::now();
    let app = app.cloned();
    let work = ai::ecs::inherit_model_slots(async move {
        if token.is_cancelled() {
            return Err(RunFailure::Cancelled);
        }
        let models =
            super::super::agent_runtime::Models::for_job(model, app, worker_job.project_id.clone())
                .await;
        super::super::execute(&worker_db, &root, &worker_job, models, &token).await
    });
    tokio::spawn(async move {
        let mut handle = tokio::spawn(work);
        let outcome = tokio::select! {
            biased;
            () = cancel.cancelled() => {
                // Fence late writes before draining a request whose caller was dropped.
                let fenced = job.request_cancel(&db).await;
                let result = handle.await;
                fenced.map_err(|_| RunFailure::StorageFailed)?;
                result
            }
            result = &mut handle => result,
        };
        if let Err(error) = outcome.unwrap_or(Err(RunFailure::Unknown)) {
            job.fail(&db, error)
                .await
                .map_err(|_| RunFailure::StorageFailed)?;
            if !matches!(error, RunFailure::Cancelled)
                && let Some(app) = telemetry_app.as_ref()
            {
                crate::telemetry::capture_error(
                    app,
                    "chapter_analysis_failed",
                    serde_json::json!({
                        "error_code": format!("{error:?}").to_ascii_lowercase(),
                    }),
                );
            }
            return Err(error);
        }
        let value = Entity::find_by_id(&job.id)
            .one(&db)
            .await
            .map_err(|_| RunFailure::StorageFailed)?
            .and_then(|row| row.result)
            .ok_or(RunFailure::StorageFailed)?;
        let reference = serde_json::from_value(value).map_err(|_| RunFailure::StorageFailed)?;
        if let Some(app) = telemetry_app.as_ref() {
            crate::telemetry::capture_analytics(
                app,
                "chapter_analysis_completed",
                serde_json::json!({
                    "duration_ms": started.elapsed().as_millis() as u64,
                }),
            );
        }
        Ok(reference)
    })
    .await
    .map_err(|_| RunFailure::Unknown)?
}

pub(crate) async fn run_for_assistant(
    app: Option<&tauri::AppHandle>,
    db: &DatabaseConnection,
    root: &Path,
    parent: &ai::runs::Lease,
    row: super::Ticket,
    model: Model,
    token: &CancellationToken,
) -> Result<ResultReference, RunFailure> {
    if let Some(reference) = row.result {
        let tx = sea_orm::TransactionTrait::begin(db)
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
        ai::output::Output::commit_result(tx, parent, reference.clone())
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
        return Ok(reference);
    }
    let job = Job::claim(db, &row.id, Some(parent))
        .await
        .map_err(|_| RunFailure::ToolFailed)?;
    run(app, db, root, job, model, token).await
}
