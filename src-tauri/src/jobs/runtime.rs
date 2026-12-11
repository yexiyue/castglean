//! Admission happens before queueing, so a busy connection cannot occupy all workers.
use super::{RunJob, RuntimeOwner};
use crate::{
    ai::{self, AiError, Configuration, RunFailure, RunStatus},
    database::entity::ai_run,
    llm::LlmState,
};
use apalis::prelude::*;
use apalis_sqlite::SqliteStorage;
use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter, QueryOrder};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio_util::sync::CancellationToken;

struct Admission {
    token: CancellationToken,
    connection: String,
    _permit: OwnedSemaphorePermit,
}

struct ActiveRun<'a> {
    runtime: &'a Runtime,
    id: &'a str,
    token: CancellationToken,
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
    slots: Arc<Semaphore>,
    admitted: Mutex<HashMap<String, Admission>>,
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
            slots: Arc::new(Semaphore::new(2)),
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
    pub(super) fn stream(&self) -> Arc<ai::stream::Hub> {
        self.stream.clone()
    }
    pub(crate) fn cancel(&self, id: &str) {
        if let Ok(admitted) = self.admitted.lock()
            && let Some(a) = admitted.get(id)
        {
            a.token.cancel();
        }
        self.wake();
    }
    fn admit(&self, run: &str, connection: &str) -> Result<Option<CancellationToken>, AiError> {
        let mut admitted = self.admitted.lock().map_err(|_| AiError::StorageFailed)?;
        if let Some(existing) = admitted.get(run) {
            return Ok(Some(existing.token.clone()));
        }
        if admitted.values().any(|a| a.connection == connection) {
            return Ok(None);
        }
        let Ok(permit) = self.slots.clone().try_acquire_owned() else {
            return Ok(None);
        };
        let token = CancellationToken::new();
        admitted.insert(
            run.into(),
            Admission {
                token: token.clone(),
                connection: connection.into(),
                _permit: permit,
            },
        );
        Ok(Some(token))
    }
    fn release(&self, run: &str) {
        if let Ok(mut admitted) = self.admitted.lock() {
            admitted.remove(run);
        }
        self.wake();
    }

    pub(super) async fn dispatch(&self, queue: &mut SqliteStorage<RunJob>) -> Result<(), AiError> {
        if let Some(app) = self.app.get() {
            use tauri::Manager;
            let gate = app.state::<crate::desktop_updates::InstallGate>();
            if let Ok(_admission) = crate::desktop_updates::admit(gate.inner()) {
                for session in ai::queue::eligible(&self.db).await? {
                    match ai::queue::advance(&self.db, &session, async |config| {
                        let llm = self.llm.clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            llm.acquire(&config.selection)
                                .ok()
                                .filter(|lease| lease.connection.revision == config.revision)
                        })
                        .await
                        .map_err(|_| AiError::StorageFailed)
                    })
                    .await
                    {
                        Ok(true) => {
                            ai::queue::notify(app, &session);
                            let _ = self.stream.publish(&session).await;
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
        for run in runs {
            let config: Configuration =
                serde_json::from_value(run.configuration).map_err(|_| AiError::StorageFailed)?;
            if self
                .admit(&run.id, &config.selection.connection_id)?
                .is_none()
            {
                continue;
            }
            let pushed = queue
                .push_task(
                    TaskBuilder::new(RunJob {
                        run_id: run.id.clone(),
                    })
                    .max_attempts(1)
                    .build(),
                )
                .await
                .is_ok();
            // On lost responses the same intent is dispatched again. The run
            // CAS, rather than queue delivery, is the side-effect boundary.
            use sea_orm::sea_query::Expr;
            ai_run::Entity::update_many()
                .col_expr(ai_run::Column::DispatchAfter, Expr::value(now + 30))
                .col_expr(
                    ai_run::Column::DispatchedAt,
                    Expr::value(pushed.then_some(now)),
                )
                .filter(ai_run::Column::Id.eq(&run.id))
                .filter(ai_run::Column::Status.eq("queued"))
                .exec(&self.db)
                .await?;
            if !pushed {
                self.release(&run.id);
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
            let row = ai_run::Entity::find_by_id(&id).one(&self.db).await?;
            if row.is_none_or(|r| !matches!(r.status.as_str(), "queued" | "running" | "cancelling"))
            {
                self.release(&id);
            }
        }
        Ok(())
    }

    pub(super) async fn handle(&self, job: RunJob) -> Result<(), AiError> {
        let row = ai_run::Entity::find_by_id(&job.run_id)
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
        let Some(token) = self.admit(&job.run_id, &config.selection.connection_id)? else {
            return Ok(());
        };
        let Some(lease) = ai::runs::claim(&self.db, &job.run_id, &self.owner.id).await? else {
            return Ok(());
        };
        let lease = lease.with_stream(self.stream.clone());
        let _ = self.stream.publish(lease.session_id()).await;
        let _active = ActiveRun {
            runtime: self,
            id: &job.run_id,
            token: token.clone(),
        };
        let workers = Arc::new(Semaphore::new(1));
        let llm = self.llm.clone();
        let configured = tauri::async_runtime::spawn_blocking(move || {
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
        .map_err(|_| AiError::StorageFailed)?;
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
                    workers: workers.clone(),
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
        let finished = ai::runs::finish(&self.db, lease, status, outcome.err()).await;
        finished.map(|_| ())
    }
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        ai::{CreateSession, StartRun, Trigger},
        llm::test_support::{Fixture, configured},
        project::{store, test_support::fixture},
    };
    use sea_orm::{PaginatorTrait, TransactionTrait};
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn worker(
        runtime: Arc<Runtime>,
        queue: SqliteStorage<RunJob>,
    ) -> tokio::task::JoinHandle<Result<(), WorkerError>> {
        let worker = WorkerBuilder::new("fixture-worker")
            .backend(queue.poll_with_interval(Duration::from_millis(250)))
            .concurrency(2)
            .parallelize(|future| tokio::spawn(future))
            .data(runtime)
            .build(|job: RunJob, runtime: Data<Arc<Runtime>>| async move {
                if let Err(error) = runtime.handle(job).await {
                    eprintln!("fixture handler failed: {error}");
                }
            });
        tokio::spawn(worker.run())
    }

    fn response(text: &str) -> Vec<u8> {
        let first = serde_json::json!({"id":"test","object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":{"role":"assistant","content":text},"finish_reason":null}]});
        let end = serde_json::json!({"id":"test","object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]});
        format!("data: {first}\n\ndata: {end}\n\ndata: [DONE]\n\n").into_bytes()
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn heartbeat_failure_restarts_consumer_without_replaying_an_active_model_request() {
        use sea_orm::{ConnectionTrait, DbBackend, Statement};
        let calls = Arc::new(AtomicUsize::new(0));
        let observed = calls.clone();
        let release = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let gate = release.clone();
        let server = Fixture::raw(move |_, _, _| {
            observed.fetch_add(1, Ordering::SeqCst);
            let until = std::time::Instant::now() + Duration::from_secs(10);
            while !gate.load(Ordering::SeqCst) && std::time::Instant::now() < until {
                std::thread::sleep(Duration::from_millis(2));
            }
            (200, "text/event-stream", response("已检查目录。"))
        });
        let second_calls = Arc::new(AtomicUsize::new(0));
        let second_observed = second_calls.clone();
        let second_server = Fixture::raw(move |_, _, _| {
            second_observed.fetch_add(1, Ordering::SeqCst);
            (200, "text/event-stream", response("已检查目录。"))
        });
        let (root, db, project) = fixture().await;
        store::save(&db, root.path(), &project, None).await.unwrap();
        super::super::setup(&db).await.unwrap();
        // A recent registration from the previous process used to reject the
        // fixed "local-ai" worker name for 30 seconds, killing the only consumer.
        db.execute_raw(Statement::from_string(DbBackend::Sqlite,
        "INSERT INTO Workers (id, worker_type, storage_name, layers, last_seen, started_at) VALUES ('local-ai', 'castglean_lib::jobs::RunJob', 'SqliteStorage', 'previous process', strftime('%s','now'), strftime('%s','now'))"))
        .await.unwrap();
        let (_llm_root, llm, selection, revision) = configured(&server.endpoint);
        let (second_selection, second_revision) =
            crate::llm::test_support::add_connection(&llm, &second_server.endpoint);
        let id = queued(
            &db,
            Configuration {
                reasoning: None,
                selection,
                revision,
            },
        )
        .await;
        let runtime = Runtime::new(
            super::super::acquire_owner(root.path()).unwrap(),
            db.clone(),
            root.path().into(),
            llm,
            None,
        );
        let config = apalis_sqlite::Config::default()
            .queue(std::any::type_name::<RunJob>())
            .heartbeat_interval(Duration::from_secs(1));
        let mut queue = SqliteStorage::new(db.get_sqlite_connection_pool()).with_config(config);
        runtime.dispatch(&mut queue).await.unwrap();
        let supervisor = tokio::spawn(crate::jobs::consumer::supervise(
            runtime.clone(),
            queue.clone(),
        ));
        tokio::time::timeout(Duration::from_secs(4), async {
            while calls.load(Ordering::SeqCst) == 0 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        // Exercise the real Apalis persistence state machine, not a fake exit future.
        db.execute_raw(Statement::from_string(DbBackend::Sqlite,
        "CREATE TRIGGER fail_consumer_heartbeat BEFORE UPDATE OF last_seen ON Workers BEGIN SELECT RAISE(ABORT, 'injected heartbeat failure'); END"))
        .await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let row = db
                    .query_one_raw(Statement::from_string(
                        DbBackend::Sqlite,
                        "SELECT COUNT(*) AS count FROM Workers",
                    ))
                    .await
                    .unwrap()
                    .unwrap();
                if row.try_get::<i64>("", "count").unwrap() >= 3 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("heartbeat failure must rebuild the consumer without restarting the host");
        db.execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "DROP TRIGGER fail_consumer_heartbeat",
        ))
        .await
        .unwrap();
        let second = queued(
            &db,
            Configuration {
                reasoning: None,
                selection: second_selection,
                revision: second_revision,
            },
        )
        .await;
        runtime.dispatch(&mut queue).await.unwrap();
        queue
            .push_task(
                TaskBuilder::new(RunJob { run_id: id.clone() })
                    .max_attempts(1)
                    .build(),
            )
            .await
            .unwrap();
        assert_eq!(wait_terminal(&db, &second).await.status, "succeeded");
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "active model request must not be replayed"
        );
        release.store(true, Ordering::SeqCst);
        assert_eq!(wait_terminal(&db, &id).await.status, "succeeded");
        wait_idle(&runtime).await;
        assert_eq!(second_calls.load(Ordering::SeqCst), 1);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        for run_id in [&id, &second] {
            let run = ai_run::Entity::find_by_id(run_id)
                .one(&db)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(run.generation, 1);
            let ledger: ai::budget::Ledger = serde_json::from_value(run.budget).unwrap();
            assert_eq!(ledger.total().unwrap().requests, 1);
        }
        supervisor.abort();
        let _ = supervisor.await;
    }
    async fn queued(db: &DatabaseConnection, config: Configuration) -> String {
        let session = ai::create_session(
            db,
            CreateSession {
                id: uuid::Uuid::new_v4().to_string(),
                project_id: "project".into(),
                task_kind: "project_assistant".into(),
                chapter_id: None,
                title: "分章".into(),
            },
        )
        .await
        .unwrap();
        ai::start_run(
            db,
            StartRun {
                resume: Vec::new(),
                workspace_context: Some(ai::WorkspaceContext {
                    action: ai::WorkspaceAction::Auto,
                    chapter_id: None,
                    analysis_base_revision: None,
                    selection: None,
                }),
                session_id: session.id,
                request_id: uuid::Uuid::new_v4().to_string(),
                configuration: config,
                confirm_rebind: false,
                expected_project_revision: 1,
                trigger: Trigger::Message {
                    message: "检查目录".into(),
                },
            },
            None,
        )
        .await
        .unwrap()
        .id
    }
    async fn wait_terminal(db: &DatabaseConnection, id: &str) -> ai_run::Model {
        let terminal = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let row = ai_run::Entity::find_by_id(id)
                    .one(db)
                    .await
                    .unwrap()
                    .unwrap();
                if !matches!(row.status.as_str(), "queued" | "running" | "cancelling") {
                    return row;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
        match terminal {
            Ok(row) => row,
            Err(_) => panic!(
                "run {id} did not terminate: {:?}",
                ai_run::Entity::find_by_id(id)
                    .one(db)
                    .await
                    .unwrap()
                    .map(|r| (r.status, r.error))
            ),
        }
    }

    // A committed terminal state can be observed before post-commit notification and
    // the handler's RAII guard return. Assert eventual release without a fixed sleep.
    async fn wait_idle(runtime: &Runtime) {
        tokio::time::timeout(Duration::from_secs(3), async {
            while !runtime.admitted.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
        })
        .await
        .expect("terminal handlers must release admission");
    }

    #[tokio::test]
    async fn sqlite_worker_dispatches_saved_intent_and_duplicate_delivery_never_calls_model_twice()
    {
        let calls = Arc::new(AtomicUsize::new(0));
        let wire_bytes = Arc::new(AtomicUsize::new(0));
        let observed = calls.clone();
        let observed_bytes = wire_bytes.clone();
        let server = Fixture::raw(move |index, _, body| {
            observed.fetch_add(1, Ordering::SeqCst);
            observed_bytes.fetch_add(serde_json::to_vec(body).unwrap().len(), Ordering::SeqCst);
            let reply = if index == 0 {
                let first = serde_json::json!({"id":"test","object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"candidate-call","type":"function","function":{"name":"finish_splitting","arguments":serde_json::to_string(&serde_json::json!({"plan":{"kind":"rules","rules":crate::project::detection::builtin()}})).unwrap()}}]},"finish_reason":null}]});
                let end = serde_json::json!({"id":"test","object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]});
                format!("data: {first}\n\ndata: {end}\n\ndata: [DONE]\n\n").into_bytes()
            } else {
                response("完成检查")
            };
            (200, "text/event-stream", reply)
        });
        let (root, db, project) = fixture().await;
        store::save(&db, root.path(), &project, None).await.unwrap();
        let (_llm_root, llm, selection, revision) = configured(&server.endpoint);
        let id = queued(
            &db,
            Configuration {
                reasoning: None,
                selection,
                revision,
            },
        )
        .await;
        assert_eq!(ai::active_tasks(&db).await.unwrap(), 1);
        super::super::setup(&db).await.unwrap();
        let runtime = Runtime::new(
            super::super::acquire_owner(root.path()).unwrap(),
            db.clone(),
            root.path().into(),
            llm,
            None,
        );
        let mut queue = SqliteStorage::new(db.get_sqlite_connection_pool());
        // Simulate commit-before-enqueue crash: dispatcher discovers the saved row.
        runtime.dispatch(&mut queue).await.unwrap();
        // Simulate a persisted queue delivery whose dispatch response/stamp was
        // lost. Reconciliation sends it again without losing the original intent.
        use sea_orm::sea_query::Expr;
        ai_run::Entity::update_many()
            .col_expr(ai_run::Column::DispatchAfter, Expr::value(0))
            .col_expr(ai_run::Column::DispatchedAt, Expr::value(None::<i64>))
            .filter(ai_run::Column::Id.eq(&id))
            .exec(&db)
            .await
            .unwrap();
        runtime.dispatch(&mut queue).await.unwrap();
        let task = worker(runtime.clone(), queue.clone());
        assert_eq!(wait_terminal(&db, &id).await.status, "succeeded");
        wait_idle(&runtime).await;
        runtime.handle(RunJob { run_id: id.clone() }).await.unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(
            crate::database::entity::split_proposal::Entity::find()
                .count(&db)
                .await
                .unwrap(),
            1
        );
        assert!(runtime.admitted.lock().unwrap().is_empty());
        assert_eq!(ai::active_tasks(&db).await.unwrap(), 0);
        let run = ai_run::Entity::find_by_id(&id)
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        let budget: ai::budget::Ledger = serde_json::from_value(run.budget).unwrap();
        assert_eq!(budget.total().unwrap().requests, 2);
        assert_eq!(budget.total().unwrap().tool_calls, 1);
        // Wire accounting replaced the generic reservation rather than adding it.
        assert_eq!(
            budget.total().unwrap().input_bytes as usize,
            wire_bytes.load(Ordering::SeqCst)
        );
        assert!(run.checkpoint.is_none());
        let next = ai::start_run(
            &db,
            StartRun {
                resume: Vec::new(),
                workspace_context: Some(ai::WorkspaceContext {
                    action: ai::WorkspaceAction::Auto,
                    chapter_id: None,
                    analysis_base_revision: None,
                    selection: None,
                }),
                session_id: run.session_id.clone(),
                request_id: uuid::Uuid::new_v4().to_string(),
                configuration: serde_json::from_value(run.configuration).unwrap(),
                confirm_rebind: false,
                expected_project_revision: 1,
                trigger: Trigger::Continue {
                    run_id: id.clone(),
                    message: "继续检查".into(),
                },
            },
            None,
        )
        .await
        .unwrap();
        assert_ne!(next.id, id);
        runtime
            .handle(RunJob {
                run_id: next.id.clone(),
            })
            .await
            .unwrap();
        assert_eq!(wait_terminal(&db, &next.id).await.status, "succeeded");
        assert_eq!(calls.load(Ordering::SeqCst), 3);
        assert!(runtime.admitted.lock().unwrap().is_empty());
        let page = ai::history_page(&db, &run.session_id, None, 20)
            .await
            .unwrap();
        assert_eq!(page.session.budget.requests, 3);
        assert_eq!(page.messages.len(), 4);
        assert_eq!(
            crate::database::entity::split_proposal::Entity::find()
                .count(&db)
                .await
                .unwrap(),
            1
        );
        task.abort();
        let _ = task.await;
    }

    #[tokio::test]
    async fn admission_keeps_busy_connection_from_consuming_second_global_slot() {
        let (root, db, _) = fixture().await;
        let (_llm_root, llm, _, _) = configured("http://127.0.0.1:1");
        let runtime = Runtime::new(
            super::super::acquire_owner(root.path()).unwrap(),
            db,
            root.path().into(),
            llm,
            None,
        );
        assert!(runtime.admit("one", "a").unwrap().is_some());
        assert!(runtime.admit("two", "a").unwrap().is_none());
        assert!(runtime.admit("three", "b").unwrap().is_some());
        assert!(runtime.admit("four", "c").unwrap().is_none());
        runtime.cancel("one");
        assert!(runtime.admit("one", "a").unwrap().unwrap().is_cancelled());
        runtime.release("one");
        assert!(runtime.admit("four", "c").unwrap().is_some());
    }

    #[tokio::test]
    async fn independent_connections_overlap_while_same_connection_waits_and_failure_is_isolated() {
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let entered = Arc::new(AtomicUsize::new(0));
        let make_server = |fail_first| {
            let active = active.clone();
            let peak = peak.clone();
            let entered = entered.clone();
            Fixture::raw(move |index, _, _| {
                let count = active.fetch_add(1, Ordering::SeqCst) + 1;
                peak.fetch_max(count, Ordering::SeqCst);
                entered.fetch_add(1, Ordering::SeqCst);
                let deadline = std::time::Instant::now() + Duration::from_secs(2);
                while entered.load(Ordering::SeqCst) < 2 && std::time::Instant::now() < deadline {
                    std::thread::sleep(Duration::from_millis(2));
                }
                // Keep both requests in flight long enough to observe their overlap.
                std::thread::sleep(Duration::from_millis(50));
                active.fetch_sub(1, Ordering::SeqCst);
                if fail_first && index == 0 {
                    (500, "application/json", b"{}".to_vec())
                } else {
                    (200, "text/event-stream", response("检查完成"))
                }
            })
        };
        let server_a = make_server(true);
        let server_b = make_server(false);
        let (root, db, project) = fixture().await;
        store::save(&db, root.path(), &project, None).await.unwrap();
        let (_llm_root, llm, a, revision_a) = configured(&server_a.endpoint);
        let (b, revision_b) = crate::llm::test_support::add_connection(&llm, &server_b.endpoint);
        let a1 = queued(
            &db,
            Configuration {
                reasoning: None,
                selection: a.clone(),
                revision: revision_a,
            },
        )
        .await;
        let a2 = queued(
            &db,
            Configuration {
                reasoning: None,
                selection: a,
                revision: revision_a,
            },
        )
        .await;
        let b1 = queued(
            &db,
            Configuration {
                reasoning: None,
                selection: b,
                revision: revision_b,
            },
        )
        .await;
        super::super::setup(&db).await.unwrap();
        let runtime = Runtime::new(
            super::super::acquire_owner(root.path()).unwrap(),
            db.clone(),
            root.path().into(),
            llm,
            None,
        );
        let mut queue = SqliteStorage::new(db.get_sqlite_connection_pool());
        runtime.dispatch(&mut queue).await.unwrap();
        assert_eq!(runtime.admitted.lock().unwrap().len(), 2);
        let task = worker(runtime.clone(), queue.clone());
        assert_eq!(wait_terminal(&db, &a1).await.status, "failed");
        assert_eq!(wait_terminal(&db, &b1).await.status, "succeeded");
        wait_idle(&runtime).await;
        assert_eq!(peak.load(Ordering::SeqCst), 2);
        assert_eq!(entered.load(Ordering::SeqCst), 2);
        assert_eq!(
            ai_run::Entity::find_by_id(&a2)
                .one(&db)
                .await
                .unwrap()
                .unwrap()
                .status,
            "queued"
        );
        runtime.dispatch(&mut queue).await.unwrap();
        assert_eq!(wait_terminal(&db, &a2).await.status, "succeeded");
        wait_idle(&runtime).await;
        assert_eq!(entered.load(Ordering::SeqCst), 3);
        assert!(runtime.admitted.lock().unwrap().is_empty());
        task.abort();
        let _ = task.await;
    }

    #[tokio::test]
    async fn running_cancel_notifies_token_and_late_network_success_cannot_reverse_terminal() {
        let entered = Arc::new(AtomicUsize::new(0));
        let observed = entered.clone();
        let release = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let gate = release.clone();
        let server = Fixture::raw(move |_, _, _| {
            observed.fetch_add(1, Ordering::SeqCst);
            let deadline = std::time::Instant::now() + Duration::from_secs(2);
            while !gate.load(Ordering::SeqCst) && std::time::Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(2));
            }
            (200, "text/event-stream", response("迟到结果"))
        });
        let (root, db, project) = fixture().await;
        store::save(&db, root.path(), &project, None).await.unwrap();
        let (_llm_root, llm, selection, revision) = configured(&server.endpoint);
        let id = queued(
            &db,
            Configuration {
                reasoning: None,
                selection,
                revision,
            },
        )
        .await;
        let runtime = Runtime::new(
            super::super::acquire_owner(root.path()).unwrap(),
            db.clone(),
            root.path().into(),
            llm,
            None,
        );
        let runner = runtime.clone();
        let run_id = id.clone();
        let task = tokio::spawn(async move { runner.handle(RunJob { run_id }).await });
        tokio::time::timeout(Duration::from_secs(3), async {
            while entered.load(Ordering::SeqCst) == 0 {
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(
            ai::runs::cancel(&db, &id).await.unwrap().status,
            RunStatus::Cancelling
        );
        runtime.cancel(&id);
        task.await.unwrap().unwrap();
        assert_eq!(wait_terminal(&db, &id).await.status, "cancelled");
        release.store(true, Ordering::SeqCst);
        runtime.handle(RunJob { run_id: id.clone() }).await.unwrap();
        assert_eq!(entered.load(Ordering::SeqCst), 1);
        assert_eq!(
            ai_run::Entity::find_by_id(id)
                .one(&db)
                .await
                .unwrap()
                .unwrap()
                .status,
            "cancelled"
        );
        assert!(runtime.admitted.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn stopping_waits_for_blocking_tool_and_fences_its_late_publication() {
        let (root, db, project) = fixture().await;
        store::save(&db, root.path(), &project, None).await.unwrap();
        let (_llm_root, llm, selection, revision) = configured("http://127.0.0.1:1");
        let id = queued(
            &db,
            Configuration {
                reasoning: None,
                selection,
                revision,
            },
        )
        .await;
        let runtime = Runtime::new(
            super::super::acquire_owner(root.path()).unwrap(),
            db.clone(),
            root.path().into(),
            llm,
            None,
        );
        let lease = ai::runs::claim(&db, &id, &runtime.owner.id)
            .await
            .unwrap()
            .unwrap();
        let workers = Arc::new(Semaphore::new(1));
        let held = workers.clone().acquire_owned().await.unwrap();
        ai::runs::cancel(&db, &id).await.unwrap();
        let runner = runtime.clone();
        let old_lease = lease.clone();
        let worker_db = db.clone();
        let (release, wait) = std::sync::mpsc::channel();
        let scan = tauri::async_runtime::spawn_blocking(move || {
            let _permit = held;
            wait.recv_timeout(Duration::from_secs(3)).unwrap();
            tauri::async_runtime::block_on(async move {
                let tx = worker_db.begin().await.unwrap();
                let result = ai::tools::begin(
                    &tx,
                    &old_lease,
                    "late-assistant",
                    "late-tool",
                    "finish_splitting",
                    serde_json::json!({"plan":{"kind":"rules","rules":[]}}),
                )
                .await;
                tx.rollback().await.unwrap();
                result
            })
        });
        let token = CancellationToken::new();
        let task = tokio::spawn(async move {
            runner
                .settle(&lease, &token, &workers, Err(RunFailure::Cancelled))
                .await
        });
        tokio::task::yield_now().await;
        assert!(!task.is_finished());
        assert_eq!(
            ai_run::Entity::find_by_id(&id)
                .one(&db)
                .await
                .unwrap()
                .unwrap()
                .status,
            "cancelling"
        );
        release.send(()).unwrap();
        assert_eq!(scan.await.unwrap(), Err(AiError::Conflict));
        task.await.unwrap().unwrap();
        assert_eq!(wait_terminal(&db, &id).await.status, "cancelled");
    }

    #[tokio::test]
    async fn queued_cancel_and_config_failures_do_not_retry_and_old_quotas_allow_work() {
        let calls = Arc::new(AtomicUsize::new(0));
        let observed = calls.clone();
        let server = Fixture::raw(move |_, _, _| {
            observed.fetch_add(1, Ordering::SeqCst);
            (200, "text/event-stream", response("不应请求"))
        });
        let (root, db, project) = fixture().await;
        store::save(&db, root.path(), &project, None).await.unwrap();
        let (_llm_root, llm, selection, revision) = configured(&server.endpoint);
        let config = Configuration {
            reasoning: None,
            selection,
            revision,
        };
        let runtime = Runtime::new(
            super::super::acquire_owner(root.path()).unwrap(),
            db.clone(),
            root.path().into(),
            llm,
            None,
        );
        let cancelled = queued(&db, config.clone()).await;
        runtime
            .admit(&cancelled, &config.selection.connection_id)
            .unwrap();
        assert_eq!(
            ai::runs::cancel(&db, &cancelled).await.unwrap().status,
            RunStatus::Cancelled
        );
        runtime.cancel(&cancelled);
        runtime
            .handle(RunJob {
                run_id: cancelled.clone(),
            })
            .await
            .unwrap();
        super::super::setup(&db).await.unwrap();
        let mut queue = SqliteStorage::new(db.get_sqlite_connection_pool());
        runtime.dispatch(&mut queue).await.unwrap();
        assert!(runtime.admitted.lock().unwrap().is_empty());
        let changed = queued(
            &db,
            Configuration {
                reasoning: None,
                revision: config.revision + 1,
                ..config.clone()
            },
        )
        .await;
        runtime
            .handle(RunJob {
                run_id: changed.clone(),
            })
            .await
            .unwrap();
        let row = wait_terminal(&db, &changed).await;
        assert_eq!(row.status, "failed");
        assert_eq!(row.error.as_deref(), Some("configuration_changed"));
        let exhausted = queued(&db, config).await;
        let row = ai_run::Entity::find_by_id(&exhausted)
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        let mut ledger = row.budget;
        ledger["total"]["requests"] = serde_json::json!(8);
        ledger["turnRequests"] = serde_json::json!(8);
        use sea_orm::sea_query::Expr;
        let tx = db.begin().await.unwrap();
        crate::database::entity::ai_session::Entity::update_many()
            .col_expr(
                crate::database::entity::ai_session::Column::Budget,
                Expr::value(ledger["total"].clone()),
            )
            .filter(crate::database::entity::ai_session::Column::Id.eq(&row.session_id))
            .exec(&tx)
            .await
            .unwrap();
        ai_run::Entity::update_many()
            .col_expr(ai_run::Column::Budget, Expr::value(ledger))
            .filter(ai_run::Column::Id.eq(&exhausted))
            .exec(&tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        runtime
            .handle(RunJob {
                run_id: exhausted.clone(),
            })
            .await
            .unwrap();
        let row = wait_terminal(&db, &exhausted).await;
        assert_eq!(row.status, "succeeded");
        assert!(row.error.is_none());
        for id in [cancelled, changed, exhausted] {
            runtime.handle(RunJob { run_id: id }).await.unwrap();
        }
        runtime.dispatch(&mut queue).await.unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert!(runtime.admitted.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn old_worker_is_fenced_before_the_same_run_resumes() {
        let calls = Arc::new(AtomicUsize::new(0));
        let observed = calls.clone();
        let release = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let gate = release.clone();
        let server = Fixture::raw(move |index, _, _| {
            observed.fetch_add(1, Ordering::SeqCst);
            if index == 0 {
                let deadline = std::time::Instant::now() + Duration::from_secs(3);
                while !gate.load(Ordering::SeqCst) && std::time::Instant::now() < deadline {
                    std::thread::sleep(Duration::from_millis(2));
                }
            }
            (200, "text/event-stream", response("明确继续后完成"))
        });
        let (root, db, project) = fixture().await;
        store::save(&db, root.path(), &project, None).await.unwrap();
        let (_llm_root, llm, selection, revision) = configured(&server.endpoint);
        let config = Configuration {
            reasoning: None,
            selection,
            revision,
        };
        let id = queued(&db, config).await;
        let runtime = Runtime::new(
            super::super::acquire_owner(root.path()).unwrap(),
            db.clone(),
            root.path().into(),
            llm,
            None,
        );
        super::super::setup(&db).await.unwrap();
        let mut queue = SqliteStorage::new(db.get_sqlite_connection_pool());
        runtime.dispatch(&mut queue).await.unwrap();
        let task = worker(runtime.clone(), queue.clone());
        tokio::time::timeout(Duration::from_secs(3), async {
            while calls.load(Ordering::SeqCst) == 0 {
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
        })
        .await
        .unwrap();
        // Fence the in-flight request and allow its delayed response to arrive.
        ai::runs::interrupt_previous(&db, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap();
        release.store(true, Ordering::SeqCst);
        wait_idle(&runtime).await;
        let queued = ai_run::Entity::find_by_id(&id)
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(queued.status, "queued");
        assert!(queued.owner_instance.is_none());
        runtime.dispatch(&mut queue).await.unwrap();
        let resumed = wait_terminal(&db, &id).await;
        assert_eq!(resumed.status, "succeeded");
        assert_eq!(resumed.generation, 2);
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        let page = ai::history_page(&db, &resumed.session_id, None, 20)
            .await
            .unwrap();
        assert_eq!(page.session.budget.requests, 2);
        assert_eq!(page.messages.len(), 2);
        assert_eq!(page.messages[1].run_id.as_deref(), Some(id.as_str()));
        assert_eq!(page.messages[1].status, "complete");
        assert_eq!(
            crate::database::entity::split_proposal::Entity::find()
                .count(&db)
                .await
                .unwrap(),
            0
        );
        task.abort();
        let _ = task.await;
    }

    #[tokio::test]
    async fn chapter_analysis_dispatches_through_sqlite_worker_once_without_a_subscriber() {
        let calls = Arc::new(AtomicUsize::new(0));
        let seen = calls.clone();
        let server = Fixture::new(move |index, _, body| {
            seen.fetch_add(1, Ordering::SeqCst);
            let mut response = crate::chapter_analysis::fixture_response(body, index);
            response["choices"][0]["message"]["content"] = serde_json::json!("已核对本章。");
            (200, response)
        });
        let (root, db, project) = fixture().await;
        store::save(&db, root.path(), &project, None).await.unwrap();
        let (_config, llm, selection, revision) = configured(&server.endpoint);
        let session = ai::create_session(
            &db,
            CreateSession {
                id: uuid::Uuid::new_v4().to_string(),
                project_id: "project".into(),
                chapter_id: Some("chapter".into()),
                task_kind: "chapter_analysis".into(),
                title: "分析".into(),
            },
        )
        .await
        .unwrap();
        let run = ai::start_analysis_run(
            &db,
            StartRun {
                resume: Vec::new(),
                workspace_context: None,
                session_id: session.id.clone(),
                request_id: uuid::Uuid::new_v4().to_string(),
                configuration: Configuration {
                    reasoning: None,
                    selection,
                    revision,
                },
                confirm_rebind: false,
                expected_project_revision: 1,
                trigger: Trigger::Message {
                    message: "分析本章".into(),
                },
            },
        )
        .await
        .unwrap();
        super::super::setup(&db).await.unwrap();
        let runtime = Runtime::new(
            super::super::acquire_owner(root.path()).unwrap(),
            db.clone(),
            root.path().into(),
            llm,
            None,
        );
        let mut queue = SqliteStorage::new(db.get_sqlite_connection_pool());
        runtime.dispatch(&mut queue).await.unwrap();
        let worker = worker(runtime.clone(), queue);
        assert_eq!(wait_terminal(&db, &run.id).await.status, "succeeded");
        wait_idle(&runtime).await;
        runtime
            .handle(RunJob {
                run_id: run.id.clone(),
            })
            .await
            .unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(
            crate::database::entity::analysis_state::Entity::find()
                .count(&db)
                .await
                .unwrap(),
            1
        );
        let history = ai::history_page(&db, &session.id, None, 100).await.unwrap();
        assert!(history.messages.iter().any(|m| {
            m.parts
                .parts()
                .iter()
                .any(|p| matches!(p, ai::messages::MessagePart::Result { .. }))
        }));
        let messages = ai::protocol::messages(&history);
        assert_eq!(
            messages
                .iter()
                .filter(|message| {
                    let value = serde_json::to_value(message).unwrap();
                    value["role"] == "assistant"
                        && value["content"] == "已核对本章。"
                        && value.get("subagentRunId").is_none()
                })
                .count(),
            1,
            "analysis and review publish a single assistant reply",
        );
        assert_eq!(ai::active_tasks(&db).await.unwrap(), 0);
        worker.abort();
    }

    #[tokio::test]
    async fn project_assistant_continues_after_published_analysis_in_same_session() {
        use serde_json::json;
        let calls = Arc::new(AtomicUsize::new(0));
        let seen = calls.clone();
        let server = Fixture::raw(move |index, _, body| {
            seen.fetch_add(1, Ordering::SeqCst);
            if index == 0 {
                assert!(
                    body["tools"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|t| t["function"]["name"] == "analyze_chapter")
                );
                let first = json!({"id":"test","object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"analysis-call","type":"function","function":{"name":"analyze_chapter","arguments":"{}"}}]},"finish_reason":null}]});
                let end = json!({"id":"test","object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]});
                return (
                    200,
                    "text/event-stream",
                    format!("data: {first}\n\ndata: {end}\n\ndata: [DONE]\n\n").into_bytes(),
                );
            }
            if index == 3 {
                assert!(
                    body["messages"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|message| message["role"] == "tool"
                            && message["content"].to_string().contains("chapter_analysis"))
                );
                return (200, "text/event-stream", response("分析已保存。"));
            }
            let messages = body["messages"].to_string();
            assert!(!messages.contains("请求已受理，等待完整分析结果。"));
            assert!(!messages.contains("请分析当前章的角色与说话人归属。"));
            assert!(!messages.contains("analysis-call"));
            let mut reply = crate::chapter_analysis::fixture_response(body, index);
            // Independent analysis/review providers may reuse the same call identity.
            reply["choices"][0]["message"]["tool_calls"][0]["id"] = json!("same-native-id");
            crate::llm::test_support::completion_response(200, body, reply)
        });
        let (root, db, project) = fixture().await;
        store::save(&db, root.path(), &project, None).await.unwrap();
        let (_config, llm, selection, revision) = configured(&server.endpoint);
        let session = ai::create_session(
            &db,
            CreateSession {
                id: uuid::Uuid::new_v4().to_string(),
                project_id: "project".into(),
                chapter_id: None,
                task_kind: "project_assistant".into(),
                title: "工程助手".into(),
            },
        )
        .await
        .unwrap();
        let request = StartRun {
            resume: Vec::new(),
            session_id: session.id.clone(),
            request_id: uuid::Uuid::new_v4().to_string(),
            configuration: Configuration {
                reasoning: None,
                selection,
                revision,
            },
            confirm_rebind: false,
            expected_project_revision: 1,
            trigger: Trigger::Message {
                message: "请分析当前章的角色与说话人归属。".into(),
            },
            workspace_context: Some(ai::WorkspaceContext {
                action: ai::WorkspaceAction::Auto,
                chapter_id: Some("chapter".into()),
                analysis_base_revision: None,
                selection: None,
            }),
        };
        let run = ai::start_run(&db, request, None).await.unwrap();
        super::super::setup(&db).await.unwrap();
        let runtime = Runtime::new(
            super::super::acquire_owner(root.path()).unwrap(),
            db.clone(),
            root.path().into(),
            llm,
            None,
        );
        let mut queue = SqliteStorage::new(db.get_sqlite_connection_pool());
        runtime.dispatch(&mut queue).await.unwrap();
        let worker = worker(runtime.clone(), queue);
        let terminal = wait_terminal(&db, &run.id).await;
        assert_eq!(terminal.status, "succeeded", "{:?}", terminal.error);
        wait_idle(&runtime).await;
        runtime
            .handle(RunJob {
                run_id: run.id.clone(),
            })
            .await
            .unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 4);
        assert_eq!(
            crate::database::entity::analysis_state::Entity::find()
                .count(&db)
                .await
                .unwrap(),
            1
        );
        let history = ai::history_page(&db, &session.id, None, 100).await.unwrap();
        assert_eq!(
            history
                .messages
                .iter()
                .filter(|m| m.role == "assistant")
                .count(),
            1,
            "one stable assistant response per run"
        );
        assert_eq!(
            history
                .run
                .as_ref()
                .unwrap()
                .workspace_context
                .as_ref()
                .unwrap()
                .chapter_id
                .as_deref(),
            Some("chapter")
        );
        assert!(
            history
                .messages
                .iter()
                .flat_map(|m| m.parts.parts())
                .any(|p| matches!(p, ai::messages::MessagePart::Result { .. }))
        );
        assert!(history.messages.iter().flat_map(|m|m.parts.parts()).any(|p|matches!(p,ai::messages::MessagePart::Tool{name,state:ai::messages::ToolState::Completed,..} if name=="analyze_chapter")));
        assert_eq!(ai::active_tasks(&db).await.unwrap(), 0);
        worker.abort();
    }

    mod casting {
        //! Native assistant SSE, isolated casting completion, publication and error continuation.
        use super::*;
        use crate::{
            ai::messages::{MessagePart, ToolState},
            database::entity::{casting_input, casting_suggestion},
            voice_binding::CatalogSnapshot,
        };
        use serde_json::{Value, json};

        const REQUIREMENTS: &str = "只为旁白配音，保留原音色。frozen-casting-requirements";

        fn casting_request() -> Vec<u8> {
            let chunk = json!({"id":"parent","object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"casting-call","type":"function","function":{"name":"cast_voices","arguments":json!({"requirements":REQUIREMENTS}).to_string()}}]},"finish_reason":null}]});
            let end = json!({"id":"parent","object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]});
            format!("data: {chunk}\n\ndata: {end}\n\ndata: [DONE]\n\n").into_bytes()
        }

        fn finish_response() -> Value {
            json!({
                "id":"child", "object":"chat.completion", "model":"test",
                "choices":[{"index":0,"message":{"role":"assistant","content":"我已核对旁白的音色。","tool_calls":[{
                    "id":"casting-call","type":"function","function":{"name":"finish_casting","arguments":json!({
                        "targets":[{"target":"narrator","profile":"清晰自然的旁白",
                            "voiceCandidates":[{"voice":{"kind":"library","id":"voice-a"},"reason":"原目录中明确描述的旁白音色"}]}]
                    }).to_string()}
                }]},"finish_reason":"tool_calls"}]
            })
        }

        async fn casting_runtime(fail_child: bool) {
            let requests = Arc::new(Mutex::new(Vec::<Value>::new()));
            let observed = requests.clone();
            // Keep assertions outside the fixture thread so a failed protocol expectation
            // reports normally instead of panicking again in Fixture::drop.
            let server = Fixture::raw(move |index, _, body| {
                observed.lock().unwrap().push(body.clone());
                if index == 0 {
                    (200, "text/event-stream", casting_request())
                } else if fail_child && index == 1 {
                    (
                        401,
                        "application/json",
                        serde_json::to_vec(&json!({"error":{"message":"synthetic child failure"}}))
                            .unwrap(),
                    )
                } else if index == 2 {
                    (200, "text/event-stream", response("已处理选角请求。"))
                } else {
                    crate::llm::test_support::completion_response(200, body, finish_response())
                }
            });
            let (root, db, project) = fixture().await;
            store::save(&db, root.path(), &project, None).await.unwrap();
            let (_config, llm, selection, revision) = configured(&server.endpoint);
            let session = ai::create_session(
                &db,
                CreateSession {
                    id: uuid::Uuid::new_v4().to_string(),
                    project_id: "project".into(),
                    task_kind: "project_assistant".into(),
                    chapter_id: None,
                    title: "选角运行时回归".into(),
                },
            )
            .await
            .unwrap();
            let request = StartRun {
                resume: Vec::new(),
                session_id: session.id.clone(),
                request_id: uuid::Uuid::new_v4().to_string(),
                configuration: Configuration {
                    reasoning: None,
                    selection,
                    revision,
                },
                confirm_rebind: false,
                expected_project_revision: 1,
                workspace_context: Some(ai::WorkspaceContext {
                    action: ai::WorkspaceAction::Auto,
                    chapter_id: Some("chapter".into()),
                    analysis_base_revision: None,
                    selection: None,
                }),
                trigger: Trigger::Message {
                    message: format!("请为旁白选角。{REQUIREMENTS}"),
                },
            };
            let original = ai::start_run(&db, request.clone(), None).await.unwrap();
            let catalog: CatalogSnapshot = serde_json::from_value(json!({
        "library":[{"id":"voice-a","name":"原音色","description":"清晰自然的旁白音色"}], "presets":[]
    })).unwrap();
            let catalog_reads = Arc::new(AtomicUsize::new(0));
            let reads = catalog_reads.clone();
            let provider: crate::voice_binding::CatalogProvider = Arc::new(move || {
                reads.fetch_add(1, Ordering::SeqCst);
                Ok(catalog.clone())
            });
            let runtime = Runtime::new(
                super::super::super::acquire_owner(root.path()).unwrap(),
                db.clone(),
                root.path().into(),
                llm,
                Some(provider),
            );
            super::super::super::setup(&db).await.unwrap();
            let mut queue = SqliteStorage::new(db.get_sqlite_connection_pool());
            runtime.dispatch(&mut queue).await.unwrap();
            let task = worker(runtime.clone(), queue.clone());
            let first = wait_terminal(&db, &original.id).await;
            wait_idle(&runtime).await;
            let frozen = casting_input::Entity::find_by_id(&original.id)
                .one(&db)
                .await
                .unwrap()
                .unwrap()
                .content;
            assert_eq!(frozen["instructions"], REQUIREMENTS);
            let terminal = first;
            // Stop the background worker before asserting the publication details.
            task.abort();
            let _ = task.await;
            assert_eq!(terminal.status, "succeeded", "{:?}", terminal.error);
            assert_eq!(catalog_reads.load(Ordering::SeqCst), 1);
            let suggestion = casting_suggestion::Entity::find_by_id(&terminal.id)
                .one(&db)
                .await
                .unwrap();
            if fail_child {
                assert!(suggestion.is_none());
            } else {
                assert_eq!(
                    suggestion.unwrap().content["targets"][0]["voiceCandidates"][0]["voice"]["id"],
                    "voice-a"
                );
            }
            runtime
                .handle(RunJob {
                    run_id: original.id.clone(),
                })
                .await
                .unwrap();
            let wire = requests.lock().unwrap().clone();
            assert_eq!(wire.len(), 3);
            assert!(wire[1]["messages"].to_string().contains(REQUIREMENTS));
            assert!(!wire[1]["messages"].to_string().contains("cast_voices"));
            assert!(
                wire[2]["messages"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|message| message["role"] == "tool"
                        && message["content"].to_string().contains(if fail_child {
                            "configuration_unavailable"
                        } else {
                            "casting_suggestion"
                        }))
            );
            let page = ai::history_page(&db, &session.id, None, 100).await.unwrap();
            let completed = page
                .messages
                .iter()
                .find(|message| {
                    message.role == "assistant"
                        && message.run_id.as_deref() == Some(terminal.id.as_str())
                })
                .unwrap();
            assert_eq!(completed.status, "complete");
            let parts = completed.parts.parts();
            assert!(parts.iter().any(
                |part| matches!(part, MessagePart::Text { text } if text == "已处理选角请求。")
            ));
            assert_eq!(parts.iter().any(|part|
        matches!(part, MessagePart::Result { reference } if reference.kind == "casting_suggestion" && reference.id == terminal.id)), !fail_child);
            assert!(parts.iter().any(
                |part| matches!(part, MessagePart::Tool { name, state, .. } if name == "cast_voices"
            && *state == if fail_child { ToolState::Failed } else { ToolState::Completed })
            ));
            assert_eq!(ai::active_tasks(&db).await.unwrap(), 0);
        }

        #[tokio::test]
        async fn casting_tool_returns_the_published_suggestion() {
            casting_runtime(false).await;
        }

        #[tokio::test]
        async fn casting_tool_returns_failure_and_allows_parent_to_answer() {
            casting_runtime(true).await;
        }
    }

    #[tokio::test]
    async fn invalid_reasoning_override_settles_the_run_and_releases_admission_without_network() {
        let (root, db, project) = fixture().await;
        store::save(&db, root.path(), &project, None).await.unwrap();
        let (_config_root, llm, selection, revision) = configured("http://127.0.0.1:1");
        let id = queued(
            &db,
            Configuration {
                selection,
                revision,
                reasoning: Some(crate::llm::ReasoningSetting::Max),
            },
        )
        .await;
        let runtime = Runtime::new(
            super::super::acquire_owner(root.path()).unwrap(),
            db.clone(),
            root.path().into(),
            llm,
            None,
        );
        runtime.handle(RunJob { run_id: id.clone() }).await.unwrap();
        let run = ai_run::Entity::find_by_id(id)
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(run.status, "failed");
        assert_eq!(run.error.as_deref(), Some("configuration_unavailable"));
        assert_eq!(ai::active_tasks(&db).await.unwrap(), 0);
        assert!(runtime.admitted.lock().unwrap().is_empty());
    }
}
