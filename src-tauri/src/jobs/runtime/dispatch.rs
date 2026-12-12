//! Submit eligible work without letting a busy connection hide other jobs.
use super::{RunJob, Runtime, now};
use crate::{
    ai::{self, AiError, Configuration},
    chapter_analysis::jobs as analysis,
    database::entity::{ai_run, analysis_job},
};
use apalis::prelude::*;
use apalis_sqlite::SqliteStorage;
use sea_orm::{ColumnTrait, EntityTrait, QueryFilter, QueryOrder};

impl Runtime {
    pub(in crate::jobs) async fn dispatch(
        &self,
        queue: &mut SqliteStorage<RunJob>,
    ) -> Result<(), AiError> {
        if let Some(app) = self.app.get() {
            use tauri::Manager;
            let gate = app.state::<crate::desktop_updates::InstallGate>();
            if let Ok(_admission) = crate::desktop_updates::admit(gate.inner()) {
                for session in ai::queue::eligible(&self.db).await? {
                    match ai::queue::advance(&self.db, &session, |config| {
                        self.llm
                            .acquire(&config.selection)
                            .is_ok_and(|lease| lease.connection.revision == config.revision)
                    })
                    .await
                    {
                        Ok(true) => {
                            ai::queue::notify(app, &session);
                            self.stream.notify(&session).await;
                        }
                        Err(error) => tracing::warn!(%error, "follow-up queue dispatch failed"),
                        Ok(false) => {}
                    }
                }
            }
        }
        let now = now();
        // Inspect all eligible intents: a long queue for connection A must not
        // hide runnable work for B behind an arbitrary first-page limit.
        let runs = ai_run::Entity::find()
            .filter(ai_run::Column::Status.eq("queued"))
            .filter(ai_run::Column::SessionId.in_subquery(ai::history::current_sessions()))
            .filter(ai_run::Column::DispatchAfter.lte(now))
            .order_by_asc(ai_run::Column::CreatedAt)
            .all(&self.db)
            .await?;
        let mut pending = Vec::new();
        for run in runs {
            let config: Configuration =
                serde_json::from_value(run.configuration).map_err(|_| AiError::StorageFailed)?;
            pending.push((run.created_at, RunJob::Assistant { run_id: run.id }, config));
        }
        for row in analysis_job::Entity::find()
            .filter(analysis_job::Column::Status.eq("queued"))
            .filter(analysis_job::Column::BatchId.is_not_null())
            .filter(analysis_job::Column::DispatchAfter.lte(now))
            .all(&self.db)
            .await?
        {
            let config = analysis::configuration(&self.db, &row.id).await?;
            pending.push((row.created_at, RunJob::Analysis { job_id: row.id }, config));
        }
        pending.sort_by(|a, b| a.0.cmp(&b.0));
        for (_, job, config) in pending {
            if self.admit(&job, &config.selection.connection_id)?.is_none() {
                continue;
            }
            let pushed = queue
                .push_task(TaskBuilder::new(job.clone()).max_attempts(1).build())
                .await
                .is_ok();
            // Delivery may repeat. Only the conditional claim starts work.
            use sea_orm::sea_query::Expr;
            match &job {
                RunJob::Assistant { run_id } => {
                    ai_run::Entity::update_many()
                        .col_expr(ai_run::Column::DispatchAfter, Expr::value(now + 30))
                        .col_expr(
                            ai_run::Column::DispatchedAt,
                            Expr::value(pushed.then_some(now)),
                        )
                        .filter(ai_run::Column::Id.eq(run_id))
                        .filter(ai_run::Column::Status.eq("queued"))
                        .exec(&self.db)
                        .await?;
                }
                RunJob::Analysis { job_id } => {
                    analysis_job::Entity::update_many()
                        .col_expr(analysis_job::Column::DispatchAfter, Expr::value(now + 30))
                        .filter(analysis_job::Column::Id.eq(job_id))
                        .filter(analysis_job::Column::Status.eq("queued"))
                        .exec(&self.db)
                        .await?;
                }
            }
            if !pushed {
                self.release(&job);
            }
        }
        // Queued cancellation can leave an admission without a future handler.
        let ids: Vec<_> = self
            .admitted
            .lock()
            .map_err(|_| AiError::StorageFailed)?
            .keys()
            .cloned()
            .collect();
        for id in ids {
            let status = match &id {
                RunJob::Assistant { run_id } => ai_run::Entity::find_by_id(run_id)
                    .one(&self.db)
                    .await?
                    .map(|r| r.status),
                RunJob::Analysis { job_id } => analysis_job::Entity::find_by_id(job_id)
                    .one(&self.db)
                    .await?
                    .map(|r| r.status),
            };
            if status.is_none_or(|s| !matches!(s.as_str(), "queued" | "running" | "cancelling")) {
                self.release(&id);
            }
        }
        Ok(())
    }
}
