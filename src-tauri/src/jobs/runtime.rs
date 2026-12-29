//! Admission happens before queueing, so a busy connection cannot occupy all workers.
use super::{RunJob, RuntimeOwner};
use crate::{
    ai::{self, AiError, Configuration, RunFailure, RunStatus},
    chapter_analysis::jobs as analysis,
    database::entity::{ai_run, analysis_job},
    llm::LlmState,
};
mod dispatch;
#[cfg(test)]
use apalis::prelude::*;
use apalis_sqlite::SqliteStorage;
#[cfg(test)]
use sea_orm::{ColumnTrait, QueryFilter};
use sea_orm::{DatabaseConnection, EntityTrait};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

const MAX_ADMITTED_RUNS: usize = 2;

struct Admission {
    token: CancellationToken,
    connection: String,
}

struct ActiveRun<'a> {
    runtime: &'a Runtime,
    id: &'a RunJob,
    token: &'a CancellationToken,
}
impl Drop for ActiveRun<'_> {
    fn drop(&mut self) {
        self.token.cancel();
        self.runtime.release(self.id);
    }
}

pub(crate) struct Runtime {
    stream: Arc<ai::stream::Hub>,
    owner: RuntimeOwner,
    catalog: Option<crate::voice_binding::CatalogProvider>,
    app: std::sync::OnceLock<tauri::AppHandle>,
    db: DatabaseConnection,
    root: PathBuf,
    llm: Arc<LlmState>,
    admitted: Mutex<HashMap<RunJob, Admission>>,
    wake: tokio::sync::Notify,
}
impl Runtime {
    pub(super) fn new(
        owner: RuntimeOwner,
        db: DatabaseConnection,
        root: PathBuf,
        llm: Arc<LlmState>,
        catalog: Option<crate::voice_binding::CatalogProvider>,
    ) -> Arc<Self> {
        Arc::new(Self {
            stream: ai::stream::Hub::new(db.clone()),
            owner,
            catalog,
            app: std::sync::OnceLock::new(),
            db,
            root,
            llm,
            admitted: Mutex::new(HashMap::new()),
            wake: tokio::sync::Notify::new(),
        })
    }
    pub(super) fn attach_app(&self, app: tauri::AppHandle) -> anyhow::Result<()> {
        self.app
            .set(app)
            .map_err(|_| anyhow::anyhow!("application already attached to job runtime"))
    }
    pub(super) fn owner_id(&self) -> &str {
        &self.owner.id
    }

    pub(super) async fn dispatch_forever(&self, mut queue: SqliteStorage<RunJob>) {
        loop {
            let _ = self.dispatch(&mut queue).await;
            tokio::select! {
                () = self.wake.notified() => {},
                () = tokio::time::sleep(Duration::from_secs(1)) => {},
            }
        }
    }

    pub(crate) fn wake(&self) {
        self.wake.notify_one();
    }
    pub(crate) fn stream(&self) -> Arc<ai::stream::Hub> {
        Arc::clone(&self.stream)
    }
    pub(crate) fn cancel(&self, id: &str) {
        self.cancel_job(&RunJob::assistant(id));
    }
    pub(crate) fn cancel_analysis(&self, id: &str) {
        self.cancel_job(&RunJob::Analysis { job_id: id.into() });
    }
    fn cancel_job(&self, id: &RunJob) {
        if let Ok(admitted) = self.admitted.lock()
            && let Some(a) = admitted.get(id)
        {
            a.token.cancel();
        }
        self.wake();
    }
    fn admit(&self, run: &RunJob, connection: &str) -> Result<Option<CancellationToken>, AiError> {
        let mut admitted = self.admitted.lock().map_err(|_| AiError::StorageFailed)?;
        if let Some(existing) = admitted.get(run) {
            return Ok(Some(existing.token.clone()));
        }
        // The map holds every reservation until release, including queued runs.
        if admitted.len() >= MAX_ADMITTED_RUNS
            || admitted.values().any(|a| a.connection == connection)
        {
            return Ok(None);
        }
        let token = CancellationToken::new();
        admitted.insert(
            run.clone(),
            Admission {
                token: token.clone(),
                connection: connection.into(),
            },
        );
        Ok(Some(token))
    }
    fn release(&self, run: &RunJob) {
        if let Ok(mut admitted) = self.admitted.lock() {
            admitted.remove(run);
        }
        self.wake();
    }

    async fn configure(&self, config: Configuration) -> Result<ai::tasks::Model, RunFailure> {
        let llm = Arc::clone(&self.llm);
        tauri::async_runtime::spawn_blocking(move || {
            let connection = llm
                .acquire_for_run(&config.selection)
                .map_err(|_| RunFailure::ConfigurationUnavailable)?;
            if connection.connection.revision != config.revision {
                return Err(RunFailure::ConfigurationChanged);
            }
            let generation = crate::chapter_analysis::Generation {
                model: connection.model.clone(),
                completion_options: connection
                    .completion_options_with(config.reasoning)
                    .map_err(|_| RunFailure::ConfigurationUnavailable)?,
            };
            let client = crate::llm::run_model(connection, config.reasoning)
                .map_err(|_| RunFailure::ConfigurationUnavailable)?;
            Ok(ai::tasks::Model { client, generation })
        })
        .await
        .unwrap_or(Err(RunFailure::StorageFailed))
    }

    pub(super) async fn handle(&self, job: RunJob) -> Result<(), AiError> {
        let run_id = match &job {
            RunJob::Assistant { run_id } => run_id,
            RunJob::Analysis { job_id } => {
                let Some(row) = analysis_job::Entity::find_by_id(job_id)
                    .one(&self.db)
                    .await?
                else {
                    return Ok(());
                };
                if row.status != "queued" || row.batch_id.is_none() {
                    return Ok(());
                }
                let config = analysis::configuration(&self.db, job_id).await?;
                let Some(token) = self.admit(&job, &config.selection.connection_id)? else {
                    return Ok(());
                };
                let claim = match analysis::Job::claim(&self.db, job_id, None).await {
                    Ok(claim) => claim,
                    Err(AiError::Conflict) => return Ok(()),
                    Err(error) => return Err(error),
                };
                let _active = ActiveRun {
                    runtime: self,
                    id: &job,
                    token: &token,
                };
                let result = match self.configure(config).await {
                    Ok(model) => {
                        analysis::run(self.app.get(), &self.db, &self.root, claim, model, &token)
                            .await
                            .map(|_| ())
                    }
                    Err(error) => {
                        claim.fail(&self.db, error).await?;
                        Err(error)
                    }
                };
                if let Err(error) = result {
                    tracing::info!(%job_id,?error,"batch analysis stopped");
                    if !token.is_cancelled()
                        && let Some(app) = self.app.get()
                    {
                        crate::telemetry::Failure::Analysis(error).capture(app);
                    }
                }
                return Ok(());
            }
        };
        let row = ai_run::Entity::find_by_id(run_id)
            .one(&self.db)
            .await?
            .ok_or(AiError::NotFound)?;
        if row.status != "queued" {
            return Ok(());
        }
        match ai::history::require_current(&self.db, &row.session_id).await {
            Ok(()) => {}
            Err(AiError::InvalidRequest) => return Ok(()),
            Err(error) => return Err(error),
        }
        let config: Configuration =
            serde_json::from_value(row.configuration).map_err(|_| AiError::StorageFailed)?;
        let Some(token) = self.admit(&job, &config.selection.connection_id)? else {
            return Ok(());
        };
        let Some(lease) = ai::runs::claim(&self.db, run_id, &self.owner.id).await? else {
            return Ok(());
        };
        let lease = lease.with_stream(self.stream());
        self.stream.notify(lease.session_id()).await;
        let _active = ActiveRun {
            runtime: self,
            id: &job,
            token: &token,
        };
        let workers = Arc::new(Semaphore::new(1));
        let configured = self.configure(config).await;
        let outcome = match configured {
            Err(error) => Err(error),
            Ok(task_model) => {
                ai::tasks::Execution {
                    #[cfg(test)]
                    experiment: None,
                    catalog: self.catalog.clone(),
                    app: self.app.get(),
                    db: &self.db,
                    root: &self.root,
                    lease: &lease,
                    token: &token,
                    workers: Arc::clone(&workers),
                }
                .execute(task_model)
                .await
            }
        };
        self.settle(&lease, &token, &workers, outcome).await
    }

    async fn settle(
        &self,
        lease: &ai::runs::Lease,
        token: &CancellationToken,
        workers: &Semaphore,
        outcome: Result<(), RunFailure>,
    ) -> Result<(), AiError> {
        token.cancel();
        let _drained = workers
            .acquire()
            .await
            .map_err(|_| AiError::StorageFailed)?;
        let status = match outcome {
            Ok(()) => RunStatus::WaitingForInput,
            Err(RunFailure::Cancelled) => RunStatus::Cancelled,
            _ => RunStatus::Failed,
        };
        // Keep admission until the terminal commit. If this write fails the
        // started run stays interrupted/recoverable, never automatically rerun.
        let finished = ai::runs::finish(&self.db, lease, status, outcome.err()).await?;
        if let (RunStatus::Failed, Some(error), Some(app)) =
            (finished.status, finished.error, self.app.get())
        {
            use crate::telemetry::Failure;
            let action = finished.workspace_context.map(|context| context.action);
            match action {
                Some(ai::WorkspaceAction::Analyze) => Failure::Analysis(error),
                _ => Failure::Assistant(error),
            }
            .capture(app);
        }
        Ok(())
    }
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

#[cfg(test)]
#[path = "runtime/tests/worker.rs"]
mod tests;
