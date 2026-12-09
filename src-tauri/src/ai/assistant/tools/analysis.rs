//! Delegated analyses settle independent chapter inputs without re-entering the job queue.
use super::{ToolFailure, WorkspaceTools};
use crate::{
    ai::{
        self, AiError, RunFailure, RunStatus,
        dispatch::Call,
        messages::ResultReference,
        output::Output,
        runs::{self, Lease},
        tasks::Execution,
    },
    database::entity::{ai_run, analysis_input},
};
use sea_orm::{DatabaseConnection, DatabaseTransaction, EntityTrait, TransactionTrait};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

pub(super) fn chapter_session(run_id: &str, chapter: &str) -> Result<String, AiError> {
    let key = crate::project::hash(
        &serde_json::to_vec(&(run_id, chapter)).map_err(|_| AiError::StorageFailed)?,
    );
    uuid::Uuid::parse_str(key.get(..32).ok_or(AiError::StorageFailed)?)
        .map(|id| id.to_string())
        .map_err(|_| AiError::StorageFailed)
}

impl WorkspaceTools {
    pub(super) async fn analyze_delegated(
        &self,
        initial: DatabaseTransaction,
        project: &str,
        chapter: &str,
        parent: &ai_run::Model,
        call: &Call,
    ) -> Result<Value, ToolFailure> {
        let model = self.model.clone().ok_or(AiError::InvalidRequest)?;
        let session = chapter_session(&parent.id, chapter)?;
        if analysis_input::Entity::find_by_id(&parent.id)
            .one(&initial)
            .await?
            .is_some_and(|input| input.chapter_id == chapter)
        {
            return Err(AiError::Conflict.into());
        }
        ai::service::create_in(
            &initial,
            ai::CreateSession {
                id: session.clone(),
                project_id: project.to_owned(),
                chapter_id: Some(chapter.to_owned()),
                task_kind: "chapter_analysis".into(),
                title: "章节归属分析".into(),
            },
        )
        .await?;
        let config = serde_json::from_value(parent.configuration.clone())
            .map_err(|_| AiError::StorageFailed)?;
        let mut request = ai::StartRun {
            session_id: session.clone(),
            request_id: session.clone(),
            configuration: config,
            confirm_rebind: false,
            expected_project_revision: parent.base_revision as u32,
            workspace_context: None,
            resume: Vec::new(),
            trigger: ai::Trigger::Message {
                message: "分析本章角色归属".into(),
            },
        };
        let mut run = ai::start_analysis_run(&initial, request.clone()).await?;
        let child_lease = loop {
            if run.status == RunStatus::Queued {
                break runs::claim_delegated(&initial, &self.lease, &run.id)
                    .await?
                    .ok_or(AiError::Conflict)?;
            }
            if let Some(reference) =
                Output::saved_result(&initial, &session, &run.id, "chapter_analysis").await?
            {
                initial.commit().await?;
                return self.deliver_analysis(call, reference).await;
            }
            if run.status != RunStatus::Interrupted {
                return Err(AiError::Conflict.into());
            }
            request.request_id = chapter_session(&run.id, "retry")?;
            request.trigger = ai::Trigger::Retry { run_id: run.id };
            run = ai::start_analysis_run(&initial, request.clone()).await?;
        };
        let tools = self.clone();
        supervise_analysis(
            initial,
            self.db.clone(),
            child_lease,
            self.token.child_token(),
            async move |lease, token| {
                Execution {
                    #[cfg(test)]
                    experiment: tools.experiment,
                    db: &tools.db,
                    root: &tools.root,
                    lease: &lease,
                    token: &token,
                    workers: tools.workers,
                    catalog: tools.catalog,
                    app: tools.app.as_ref(),
                }
                .attribution(model)
                .await
            },
        )
        .await?;
        let reference = Output::saved_result(&self.db, &session, &run.id, "chapter_analysis")
            .await?
            .ok_or(AiError::StorageFailed)?;
        self.deliver_analysis(call, reference).await
    }

    async fn deliver_analysis(
        &self,
        call: &Call,
        reference: ResultReference,
    ) -> Result<Value, ToolFailure> {
        let value = json!(reference);
        let tx = self.db.begin().await?;
        ai::tools::complete(
            &tx,
            &self.lease,
            &call.message_id,
            &call.id,
            value.clone(),
            false,
            Some(reference),
        )
        .await?;
        runs::commit(tx, &self.lease).await?;
        Ok(value)
    }
}

/// Rig owns the waiter. Once the claim commits, only the supervisor settles the lease.
async fn supervise_analysis<F: Future<Output = Result<(), RunFailure>> + Send + 'static>(
    initial: DatabaseTransaction,
    db: DatabaseConnection,
    lease: Lease,
    token: CancellationToken,
    execute: impl FnOnce(Lease, CancellationToken) -> F,
) -> Result<(), ToolFailure> {
    let _cancel_on_drop = token.clone().drop_guard();
    let work = ai::ecs::inherit_model_slots(execute(lease.clone(), token.clone()));
    tokio::spawn(async move {
        initial.commit().await?;
        let result = if token.is_cancelled() {
            Err(RunFailure::Cancelled)
        } else {
            let mut worker = tokio::spawn(work);
            tokio::select! {
                biased;
                () = token.cancelled() => {
                    if let Err(error) = runs::cancel_leased(&db, &lease).await {
                        tracing::warn!(run_id = lease.run_id(), %error, "Could not record analysis cancellation");
                    }
                    let _ = worker.await;
                    Err(RunFailure::Cancelled)
                }
                joined = &mut worker => joined.unwrap_or(Err(RunFailure::Unknown)),
            }
        };
        let status = match result {
            Ok(()) => RunStatus::Succeeded,
            Err(RunFailure::Cancelled) => RunStatus::Cancelled,
            Err(_) => RunStatus::Failed,
        };
        let receipt = runs::finish(&db, &lease, status, result.err()).await?;
        receipt.error.map_or(Ok(()), |error| Err(error.into()))
    })
    .await
    .map_err(|_| RunFailure::Unknown)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use ai::test_support::{fixture, request};
    use std::time::Duration;
    use tokio::sync::oneshot;

    async fn wait_for_status(db: &DatabaseConnection, id: &str, status: &str) -> ai_run::Model {
        loop {
            let row = ai_run::Entity::find_by_id(id)
                .one(db)
                .await
                .unwrap()
                .unwrap();
            if row.status == status {
                return row;
            }
            assert!(
                row.finished_at.is_none(),
                "unexpected terminal state {}",
                row.status
            );
            tokio::task::yield_now().await;
        }
    }

    #[tokio::test]
    async fn dropped_waiter_keeps_analysis_cancelling_until_nested_work_exits() {
        let (_root, db, session) = fixture().await;
        let run = ai::service::start(&db, request(&session), None)
            .await
            .unwrap();
        let lease = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let parent = CancellationToken::new();
        let (started, running) = oneshot::channel();
        let (observed_cancel, cancelled) = oneshot::channel();
        let (release, gate) = oneshot::channel();
        let waiter = tokio::spawn(supervise_analysis(
            db.begin().await.unwrap(),
            db.clone(),
            lease,
            parent.child_token(),
            async move |_, token| {
                let nested = tokio::task::spawn_blocking(move || {
                    started.send(()).unwrap();
                    gate.blocking_recv().unwrap();
                });
                token.cancelled().await;
                observed_cancel.send(()).unwrap();
                nested.await.unwrap();
                Ok(())
            },
        ));
        tokio::time::timeout(Duration::from_secs(10), async {
            running.await.unwrap();
            waiter.abort();
            assert!(waiter.await.unwrap_err().is_cancelled());
            cancelled.await.unwrap();
            assert!(!parent.is_cancelled());
            let draining = wait_for_status(&db, &run.id, "cancelling").await;
            assert!(draining.cancel_requested);
            assert!(draining.finished_at.is_none());

            release.send(()).unwrap();
            let finished = wait_for_status(&db, &run.id, "cancelled").await;
            assert!(finished.finished_at.is_some());
            assert_eq!(finished.error.as_deref(), Some("cancelled"));
        })
        .await
        .unwrap();
    }
}
