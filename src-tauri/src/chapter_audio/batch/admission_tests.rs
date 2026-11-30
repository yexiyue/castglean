use super::*;
use crate::ai::{messages::MessagePart, output::Output};
use sea_orm::ConnectionTrait;

async fn assistant_range() -> (tempfile::TempDir, DatabaseConnection, Lease, BatchRequest) {
    let (root, db, project) = crate::project::test_support::fixture().await;
    crate::project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    let session = ai::create_session(
        &db,
        ai::CreateSession {
            id: uuid::Uuid::new_v4().to_string(),
            project_id: "project".into(),
            chapter_id: None,
            task_kind: "project_assistant".into(),
            title: "范围".into(),
        },
    )
    .await
    .unwrap();
    let run = ai::start_run(
        &db,
        ai::StartRun {
            resume: vec![],
            workspace_context: Some(ai::WorkspaceContext {
                action: ai::WorkspaceAction::ListenRange { count: 1 },
                chapter_id: Some("chapter".into()),
                analysis_base_revision: None,
                selection: None,
            }),
            request_id: uuid::Uuid::new_v4().to_string(),
            session_id: session.id,
            configuration: Configuration {
                selection: crate::llm::ModelSelection {
                    connection_id: "connection".into(),
                    model_id: "model".into(),
                },
                revision: 1,
                reasoning: None,
            },
            expected_project_revision: project.document.project.revision,
            confirm_rebind: false,
            trigger: ai::Trigger::Message {
                message: "请读一章".into(),
            },
        },
        None,
    )
    .await
    .unwrap();
    let lease = ai::runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
        .await
        .unwrap()
        .unwrap();
    let request = BatchRequest {
        project_id: "project".into(),
        first_chapter_id: "chapter".into(),
        request_id: run.id,
        count: 1,
        configuration: Some(run.configuration),
        narrator: None,
    };
    (root, db, lease, request)
}

#[tokio::test]
async fn range_and_reference_share_one_commit_and_one_root_message() {
    let (_root, db, lease, request) = assistant_range().await;
    let out = Output::new(db.clone(), lease.clone());
    out.start(12).await.unwrap();
    let message_id = out.id().await.unwrap();
    out.complete().await.unwrap();
    let page = || ai::history_page(&db, lease.session_id(), None, 10);
    let before = page().await.unwrap();
    assert_eq!(before.messages.last().unwrap().status, "streaming");

    db.execute_unprepared("CREATE TRIGGER reject_reference BEFORE UPDATE OF parts ON ai_messages BEGIN SELECT RAISE(ABORT,'injected'); END").await.unwrap();
    assert!(matches!(
        admit_batch(&db, request.clone(), Default::default(), Some(&lease)).await,
        Err(Error::WriteFailed)
    ));
    assert!(
        store::read(&db, "project", Some(&request.request_id))
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        before.session.sequence,
        page().await.unwrap().session.sequence
    );

    db.execute_unprepared("DROP TRIGGER reject_reference")
        .await
        .unwrap();
    let batch = admit_batch(&db, request, Default::default(), Some(&lease))
        .await
        .unwrap();
    assert!(
        store::read(&db, "project", Some(&batch.id))
            .await
            .unwrap()
            .is_some()
    );
    publish_result(db.begin().await.unwrap(), &batch, &lease)
        .await
        .unwrap();
    assert_eq!(
        page().await.unwrap().session.sequence,
        before.session.sequence + 1
    );
    ai::runs::finish(&db, &lease, ai::RunStatus::Succeeded, None)
        .await
        .unwrap();
    let page = page().await.unwrap();
    assert_eq!(page.messages.len(), 2);
    let root = page.messages.last().unwrap();
    assert_eq!(root.id, message_id);
    assert_eq!(root.status, "complete");
    assert!(
        matches!(root.parts.parts(), [MessagePart::Result { reference }] if reference.id == batch.id && reference.kind == "listening_batch")
    );
}

#[tokio::test]
async fn directory_edit_after_assistant_acceptance_rejects_range() {
    let (_root, db, lease, request) = assistant_range().await;
    let tx = db.begin().await.unwrap();
    tx.execute_unprepared("UPDATE chapters SET start=3 WHERE id='chapter'")
        .await
        .unwrap();
    tx.execute_unprepared("UPDATE projects SET revision=revision+1 WHERE id='project'")
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert!(matches!(
        admit_batch(&db, request, Default::default(), Some(&lease)).await,
        Err(Error::Conflict)
    ));
    assert!(store::read(&db, "project", None).await.unwrap().is_none());
    assert_eq!(
        ai::history_page(&db, lease.session_id(), None, 10)
            .await
            .unwrap()
            .messages
            .len(),
        1
    );
}
