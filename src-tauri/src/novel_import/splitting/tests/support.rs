//! Source-backed runtime fixtures for the assistant and split candidates.
use crate::{
    ai::{self, runs::Lease, *},
    project::{
        store::{self as projects, LocalProject},
        test_support::fixture,
    },
};
use sea_orm::DatabaseConnection;
use tokio_util::sync::CancellationToken;
pub(crate) async fn running(db: &DatabaseConnection, state: &LocalProject) -> Lease {
    let session = ai::create_session(
        db,
        CreateSession {
            id: uuid::Uuid::new_v4().to_string(),
            project_id: state.document.project.id.clone(),
            title: "分章检查".into(),
        },
    )
    .await
    .unwrap();
    let run = ai::start_run(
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
            configuration: Configuration {
                reasoning: None,
                selection: crate::llm::ModelSelection {
                    connection_id: "connection".into(),
                    model_id: "model".into(),
                },
                revision: 1,
            },
            confirm_rebind: false,
            expected_project_revision: state.document.project.revision,
            trigger: Trigger::Message {
                message: "检查分章".into(),
            },
        },
        None,
    )
    .await
    .unwrap();
    ai::runs::claim(db, &run.id, &uuid::Uuid::new_v4().to_string())
        .await
        .unwrap()
        .unwrap()
}

pub(crate) async fn fixture_saved() -> (tempfile::TempDir, DatabaseConnection, LocalProject, Lease)
{
    let (root, db, state) = fixture().await;
    projects::save(&db, root.path(), &state, None)
        .await
        .unwrap();
    let lease = running(&db, &state).await;
    (root, db, state, lease)
}

pub(crate) fn tool_context(
    root: &std::path::Path,
    db: &DatabaseConnection,
    lease: &Lease,
) -> crate::ai::assistant::tools::WorkspaceTools {
    crate::ai::assistant::tools::WorkspaceTools {
        model: None,
        app: None,
        catalog: None,
        experiment: None,
        root: root.into(),
        db: db.clone(),
        lease: lease.clone(),
        dispatch: ai::dispatch::ToolDispatch::new(db.clone(), lease.clone()),
        token: CancellationToken::new(),
        workers: std::sync::Arc::new(tokio::sync::Semaphore::new(1)),
    }
}

pub(crate) async fn run_assistant(
    tools: crate::ai::assistant::tools::WorkspaceTools,
    model: rig_core::DynModel<rig_core::operation::Completion>,
    max_output_tokens: Option<u32>,
    context_window: Option<u32>,
) -> Result<(), RunFailure> {
    let turn = ai::tasks::ProjectTurn::load(&tools.db, &tools.lease).await?;
    ai::assistant::execute(tools, turn, model, max_output_tokens, context_window).await
}
