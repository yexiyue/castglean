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

mod recovery;
async fn queued(db: &DatabaseConnection, config: Configuration) -> String {
    let session = ai::create_session(
        db,
        CreateSession {
            id: uuid::Uuid::new_v4().to_string(),
            project_id: "project".into(),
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
                audition: None,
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

mod dispatch;

mod cancellation;

mod analysis;

mod casting;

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
    runtime
        .handle(RunJob::Assistant { run_id: id.clone() })
        .await
        .unwrap();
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
