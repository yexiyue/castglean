use super::super::test_support::{fixture_saved, running, tool_context};
use super::*;
use crate::{
    ai::{
        self,
        assistant::tools::splitting::{SplitError, publish},
        messages::{MessagePart, ToolState},
        runs::Lease,
        *,
    },
    database::entity::{ai_message, command_receipt},
    project::{self, test_support::fixture},
};
use sea_orm::sea_query::Expr;
use sea_orm::{DbBackend, Statement};
use serde_json::json;

async fn sql(db: &DatabaseConnection, query: &str) {
    db.execute_raw(Statement::from_string(DbBackend::Sqlite, query))
        .await
        .unwrap();
}

async fn begin(db: &DatabaseConnection, lease: &Lease, proposed: &PreparedProposal) {
    let tx = db.begin().await.unwrap();
    assert!(
        ai::tools::begin(
            &tx,
            lease,
            "assistant",
            "call",
            proposed.tool_name,
            proposed.input.clone()
        )
        .await
        .unwrap()
    );
    ai::runs::commit(tx, lease).await.unwrap();
}
async fn pending(db: &DatabaseConnection, state: &LocalProject, lease: &Lease) -> String {
    let proposed = propose(
        state,
        ProposalAction::Rules(crate::project::detection::builtin()),
        &CancellationToken::new(),
    )
    .unwrap();
    begin(db, lease, &proposed).await;
    publish(db, lease, "assistant", "call", proposed)
        .await
        .unwrap()["proposal_id"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[tokio::test]
async fn corrupted_source_cannot_publish_a_split_candidate() {
    let (root, db, state, lease) = fixture_saved().await;
    let source = &state.document.project.sources[0];
    let path = root.path().join(format!("{}.txt", source.sha256));
    std::fs::write(&path, "损坏的正文").unwrap();
    let tools = tool_context(root.path(), &db, &lease);
    let args = json!({"plan":{"kind":"rules","rules":crate::project::detection::builtin()}});
    tools
        .dispatch
        .begin("assistant", "call", "finish_splitting", args.clone())
        .await
        .unwrap();
    let result = tools.run_tool("finish_splitting", args).await.unwrap();
    assert_eq!(result.as_json().unwrap()["ok"], false);
    assert!(
        split_proposal::Entity::find()
            .all(&db)
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(std::fs::read_to_string(path).unwrap(), "损坏的正文");
}

mod tools;
#[tokio::test]
async fn publication_commits_candidate_fact_and_budget_under_one_cursor() {
    let (_root, db, state, lease) = fixture_saved().await;
    let proposed = propose(
        &state,
        ProposalAction::Rules(crate::project::detection::builtin()),
        &CancellationToken::new(),
    )
    .unwrap();
    begin(&db, &lease, &proposed).await;
    let before = ai::history_page(&db, lease.session_id(), None, 10)
        .await
        .unwrap();
    let id = publish(&db, &lease, "assistant", "call", proposed)
        .await
        .unwrap()["proposal_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let page = ai::history_page(&db, lease.session_id(), None, 10)
        .await
        .unwrap();
    assert_eq!(page.session.sequence, before.session.sequence + 1);
    assert_eq!(page.session.budget.tool_calls, 1);
    assert!(page.session.budget.tool_bytes > 0);
    assert!(
        matches!(&page.messages[1].parts.parts()[0], MessagePart::Tool { state:ToolState::Completed, result:Some(reference), .. } if reference.id == id)
    );
    let proposal = query(&db, &id).await.unwrap();
    assert_eq!(proposal.status, ProposalStatus::Pending);
    assert!(!proposal.stale);
    assert_eq!(proposal.content.chapters.len(), 2);
    assert_eq!(
        project::store::read(&db, _root.path(), "project")
            .await
            .unwrap()
            .document
            .project
            .chapters
            .len(),
        1
    );
}

#[tokio::test]
async fn duplicate_publication_replays_the_existing_result_without_charging_twice() {
    let (_root, db, state, lease) = fixture_saved().await;
    let id = pending(&db, &state, &lease).await;
    let before = ai::history_page(&db, lease.session_id(), None, 10)
        .await
        .unwrap();
    let proposed = propose(
        &state,
        ProposalAction::Rules(crate::project::detection::builtin()),
        &CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(
        publish(&db, &lease, "assistant", "call", proposed)
            .await
            .unwrap()["proposal_id"]
            .as_str()
            .unwrap()
            .to_owned(),
        id
    );
    assert_eq!(split_proposal::Entity::find().count(&db).await.unwrap(), 1);
    let after = ai::history_page(&db, lease.session_id(), None, 10)
        .await
        .unwrap();
    assert_eq!(before.session.budget, after.session.budget);
    assert_eq!(before.session.sequence, after.session.sequence);
}

#[tokio::test]
async fn completed_tool_without_candidate_reports_storage_failure() {
    let (_root, db, state, lease) = fixture_saved().await;
    let id = pending(&db, &state, &lease).await;
    split_proposal::Entity::delete_by_id(id)
        .exec(&db)
        .await
        .unwrap();
    let proposed = propose(
        &state,
        ProposalAction::Rules(crate::project::detection::builtin()),
        &CancellationToken::new(),
    )
    .unwrap();
    assert!(matches!(
        publish(&db, &lease, "assistant", "call", proposed).await,
        Err(SplitError::Ai(AiError::StorageFailed))
    ));
    assert_eq!(split_proposal::Entity::find().count(&db).await.unwrap(), 0);
}

#[tokio::test]
async fn candidate_insert_failure_cannot_publish_a_successful_tool_reference() {
    let (_root, db, state, lease) = fixture_saved().await;
    let proposed = propose(
        &state,
        ProposalAction::Rules(crate::project::detection::builtin()),
        &CancellationToken::new(),
    )
    .unwrap();
    begin(&db, &lease, &proposed).await;
    let before = ai::history_page(&db, lease.session_id(), None, 10)
        .await
        .unwrap();
    sql(&db, "CREATE TRIGGER reject_candidate BEFORE INSERT ON split_proposals BEGIN SELECT RAISE(ABORT, 'injected failure'); END").await;
    assert!(
        publish(&db, &lease, "assistant", "call", proposed)
            .await
            .is_err()
    );
    let page = ai::history_page(&db, lease.session_id(), None, 10)
        .await
        .unwrap();
    assert_eq!(page.session.sequence, before.session.sequence);
    assert_eq!(page.session.budget.tool_calls, 1);
    assert_eq!(page.session.budget.tool_bytes, 0);
    assert!(matches!(
        &page.messages[1].parts.parts()[0],
        MessagePart::Tool {
            state: ToolState::Running,
            output: None,
            result: None,
            ..
        }
    ));
    assert_eq!(split_proposal::Entity::find().count(&db).await.unwrap(), 0);
}

#[tokio::test]
async fn tool_fact_write_failure_rolls_back_the_candidate_insert() {
    let (_root, db, state, lease) = fixture_saved().await;
    let proposed = propose(
        &state,
        ProposalAction::Rules(crate::project::detection::builtin()),
        &CancellationToken::new(),
    )
    .unwrap();
    begin(&db, &lease, &proposed).await;
    sql(&db, "CREATE TRIGGER reject_fact BEFORE UPDATE ON ai_messages BEGIN SELECT RAISE(ABORT, 'injected failure'); END").await;
    assert!(
        publish(&db, &lease, "assistant", "call", proposed)
            .await
            .is_err()
    );
    assert_eq!(split_proposal::Entity::find().count(&db).await.unwrap(), 0);
    assert_eq!(
        ai::history_page(&db, lease.session_id(), None, 10)
            .await
            .unwrap()
            .session
            .budget
            .tool_bytes,
        0
    );
}

#[tokio::test]
async fn adopted_result_and_undo_are_idempotent_without_reverting_history() {
    let (root, db, state, lease) = fixture_saved().await;
    let id = pending(&db, &state, &lease).await;
    let command = uuid::Uuid::new_v4().to_string();
    let committed = adopt(&db, root.path(), &id, &command).await.unwrap();
    assert_eq!(committed.revision, 2);
    assert_eq!(
        adopt(&db, root.path(), &id, &command).await.unwrap(),
        committed
    );
    assert_eq!(
        project::store::read(&db, root.path(), "project")
            .await
            .unwrap()
            .document
            .project
            .chapters
            .len(),
        2
    );
    let undo_command = uuid::Uuid::new_v4().to_string();
    let undone = project::edits::undo(&db, root.path(), "project", 2, &undo_command)
        .await
        .unwrap();
    assert_eq!(undone.revision, 3);
    assert_eq!(
        project::edits::undo(&db, root.path(), "project", 2, &undo_command)
            .await
            .unwrap(),
        undone
    );
    let restored = project::store::read(&db, root.path(), "project")
        .await
        .unwrap();
    assert_eq!(
        restored.document.project.chapters,
        state.document.project.chapters
    );
    assert!(restored.edit.undo.is_none());
    assert_eq!(
        query(&db, &id).await.unwrap().status,
        ProposalStatus::Adopted
    );
    let message = ai_message::Entity::find_by_id("assistant")
        .one(&db)
        .await
        .unwrap()
        .unwrap();
    assert!(
        matches!(&message.parts.parts()[0], MessagePart::Tool { state:ToolState::Completed, result:Some(reference), .. } if reference.id == id)
    );
}

#[tokio::test]
async fn receipt_failure_rolls_back_partition_candidate_and_revision() {
    let (root, db, state, lease) = fixture_saved().await;
    let id = pending(&db, &state, &lease).await;
    sql(&db, "CREATE TRIGGER reject_receipt BEFORE INSERT ON command_receipts BEGIN SELECT RAISE(ABORT, 'injected failure'); END").await;
    let command = uuid::Uuid::new_v4().to_string();
    assert!(adopt(&db, root.path(), &id, &command).await.is_err());
    let restored = project::store::read(&db, root.path(), "project")
        .await
        .unwrap();
    assert_eq!(restored.document.project.revision, 1);
    assert_eq!(
        restored.document.project.chapters,
        state.document.project.chapters
    );
    assert_eq!(
        query(&db, &id).await.unwrap().status,
        ProposalStatus::Pending
    );
    assert!(
        command_receipt::Entity::find_by_id(command)
            .one(&db)
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn changed_project_marks_candidate_stale_and_never_overwrites_human_edit() {
    let (root, db, mut state, lease) = fixture_saved().await;
    let id = pending(&db, &state, &lease).await;
    state.document.project.title = "人工更正".into();
    state.document.project.revision = 2;
    projects::save(&db, root.path(), &state, Some(1))
        .await
        .unwrap();
    assert!(query(&db, &id).await.unwrap().stale);
    assert!(matches!(
        adopt(&db, root.path(), &id, &uuid::Uuid::new_v4().to_string()).await,
        Err(ProjectError::Conflict)
    ));
    let proposed = propose(
        &state,
        ProposalAction::Rules(crate::project::detection::builtin()),
        &CancellationToken::new(),
    )
    .unwrap();
    assert!(
        publish(&db, &lease, "assistant", "call", proposed)
            .await
            .is_err()
    );
    assert_eq!(
        projects::read(&db, root.path(), "project")
            .await
            .unwrap()
            .document
            .project
            .title,
        "人工更正"
    );
}

#[tokio::test]
async fn discard_replays_original_receipt_and_cannot_be_reused_for_adoption() {
    let (root, db, state, lease) = fixture_saved().await;
    let id = pending(&db, &state, &lease).await;
    let command = uuid::Uuid::new_v4().to_string();
    let saved = discard(&db, &id, &command).await.unwrap();
    assert_eq!(discard(&db, &id, &command).await.unwrap(), saved);
    assert_eq!(
        query(&db, &id).await.unwrap().status,
        ProposalStatus::Discarded
    );
    assert!(matches!(
        adopt(&db, root.path(), &id, &command).await,
        Err(ProjectError::Conflict)
    ));
    assert!(
        adopt(&db, root.path(), &id, &uuid::Uuid::new_v4().to_string())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn manual_corrections_are_preserved_and_tampered_candidates_are_rejected() {
    let (root, db, mut state) = fixture().await;
    let correction = Correction {
        source_id: "source".into(),
        line: 2,
        include: true,
        title: Some("人工章节名".into()),
        volume_id: None,
    };
    let mut issues = Vec::new();
    crate::project::partition::patch_boundaries(
        &mut state.document,
        &mut issues,
        vec![correction.clone()],
        &CancellationToken::new(),
    )
    .unwrap();
    state.edit.issues = serde_json::to_value(issues).unwrap();
    projects::save(&db, root.path(), &state, None)
        .await
        .unwrap();
    assert!(matches!(
        propose(
            &state,
            ProposalAction::Boundaries(vec![correction]),
            &CancellationToken::new()
        ),
        Err(ProjectError::Conflict)
    ));
    let lease = running(&db, &state).await;
    let id = pending(&db, &state, &lease).await;
    let row = split_proposal::Entity::find_by_id(&id)
        .one(&db)
        .await
        .unwrap()
        .unwrap();
    let mut bad = row.content;
    bad["corrections"] = json!([]);
    split_proposal::Entity::update_many()
        .col_expr(split_proposal::Column::Content, Expr::value(bad))
        .filter(split_proposal::Column::Id.eq(&id))
        .exec(&db)
        .await
        .unwrap();
    assert!(matches!(
        adopt(&db, root.path(), &id, &uuid::Uuid::new_v4().to_string()).await,
        Err(ProjectError::Conflict)
    ));
}

#[tokio::test]
async fn a_natural_language_agreement_never_adopts_a_candidate() {
    let (root, db, state, lease) = fixture_saved().await;
    let id = pending(&db, &state, &lease).await;
    ai::runs::finish(&db, &lease, RunStatus::WaitingForInput, None)
        .await
        .unwrap();
    let run = ai::start_run(
        &db,
        StartRun {
            resume: Vec::new(),
            workspace_context: Some(WorkspaceContext {
                action: WorkspaceAction::Auto,
                chapter_id: None,
                analysis_base_revision: None,
                audition: None,
                selection: None,
            }),
            session_id: lease.session_id().into(),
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
            expected_project_revision: 1,
            trigger: Trigger::Message {
                message: "同意".into(),
            },
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(run.status, RunStatus::Queued);
    assert_eq!(
        query(&db, &id).await.unwrap().status,
        ProposalStatus::Pending
    );
    assert_eq!(
        projects::read(&db, root.path(), "project")
            .await
            .unwrap()
            .document
            .project
            .revision,
        1
    );
}

#[tokio::test]
async fn cancelled_execution_cannot_publish_a_late_proposal() {
    let (_root, db, state, lease) = fixture_saved().await;
    let proposed = propose(
        &state,
        ProposalAction::Rules(crate::project::detection::builtin()),
        &CancellationToken::new(),
    )
    .unwrap();
    begin(&db, &lease, &proposed).await;
    ai::runs::cancel(&db, lease.run_id()).await.unwrap();
    assert!(matches!(
        publish(&db, &lease, "assistant", "call", proposed).await,
        Err(SplitError::Ai(AiError::Conflict))
    ));
    assert_eq!(split_proposal::Entity::find().count(&db).await.unwrap(), 0);
}

#[tokio::test]
async fn undo_receipt_failure_preserves_the_adopted_partition_and_undo_state() {
    let (root, db, state, lease) = fixture_saved().await;
    let id = pending(&db, &state, &lease).await;
    adopt(&db, root.path(), &id, &uuid::Uuid::new_v4().to_string())
        .await
        .unwrap();
    sql(&db, "CREATE TRIGGER reject_undo_receipt BEFORE INSERT ON command_receipts BEGIN SELECT RAISE(ABORT, 'injected failure'); END").await;
    let command = uuid::Uuid::new_v4().to_string();
    assert!(
        project::edits::undo(&db, root.path(), "project", 2, &command)
            .await
            .is_err()
    );
    let preserved = projects::read(&db, root.path(), "project").await.unwrap();
    assert_eq!(preserved.document.project.revision, 2);
    assert_eq!(preserved.document.project.chapters.len(), 2);
    assert!(preserved.edit.undo.is_some());
    sql(&db, "DROP TRIGGER reject_undo_receipt").await;
    assert_eq!(
        project::edits::undo(&db, root.path(), "project", 2, &command)
            .await
            .unwrap()
            .revision,
        3
    );
}

#[tokio::test]
async fn replay_reads_the_committed_receipt_before_revalidating_current_sources() {
    let (root, db, state, lease) = fixture_saved().await;
    let id = pending(&db, &state, &lease).await;
    let command = uuid::Uuid::new_v4().to_string();
    let committed = adopt(&db, root.path(), &id, &command).await.unwrap();
    std::fs::write(
        root.path()
            .join(format!("{}.txt", state.document.project.sources[0].sha256)),
        "damaged",
    )
    .unwrap();
    assert_eq!(
        adopt(&db, root.path(), &id, &command).await.unwrap(),
        committed
    );
    assert!(matches!(
        projects::read(&db, root.path(), "project").await,
        Err(ProjectError::ChecksumMismatch)
    ));
}

#[tokio::test]
async fn model_outcome_replay_preserves_the_committed_business_reference() {
    let (_root, db, state, lease) = fixture_saved().await;
    let proposed = propose(
        &state,
        ProposalAction::Rules(crate::project::detection::builtin()),
        &CancellationToken::new(),
    )
    .unwrap();
    begin(&db, &lease, &proposed).await;
    let published = publish(&db, &lease, "assistant", "call", proposed)
        .await
        .unwrap();
    let before = ai::history_page(&db, lease.session_id(), None, 10)
        .await
        .unwrap();
    let tx = db.begin().await.unwrap();
    assert!(
        !ai::tools::complete(
            &tx,
            &lease,
            "assistant",
            "call",
            published.clone(),
            false,
            None
        )
        .await
        .unwrap()
    );
    tx.rollback().await.unwrap();
    let after = ai::history_page(&db, lease.session_id(), None, 10)
        .await
        .unwrap();
    assert_eq!(after.session.budget, before.session.budget);
    assert!(
        matches!(&after.messages[1].parts.parts()[0], MessagePart::Tool { result:Some(reference), .. } if reference.id == published["proposal_id"].as_str().unwrap())
    );
}

#[tokio::test]
async fn already_published_tool_result_can_replay_after_human_adoption() {
    let (root, db, state, lease) = fixture_saved().await;
    let id = pending(&db, &state, &lease).await;
    adopt(&db, root.path(), &id, &uuid::Uuid::new_v4().to_string())
        .await
        .unwrap();
    let original = propose(
        &state,
        ProposalAction::Rules(crate::project::detection::builtin()),
        &CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(
        publish(&db, &lease, "assistant", "call", original)
            .await
            .unwrap()["proposal_id"]
            .as_str()
            .unwrap()
            .to_owned(),
        id
    );
    assert_eq!(
        projects::read(&db, root.path(), "project")
            .await
            .unwrap()
            .document
            .project
            .revision,
        2
    );
}
