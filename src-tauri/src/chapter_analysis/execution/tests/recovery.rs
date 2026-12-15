use super::*;

#[tokio::test]
async fn failed_publication_has_no_draft_or_success_reference() {
    let (root, db, session) = fixture().await;
    let (lease, input) = start(&db, &session).await;
    let text = query::read_text(root.path(), &input.dependencies.source).unwrap();
    db.execute_raw(sea_orm::Statement::from_string(sea_orm::DbBackend::Sqlite,"CREATE TRIGGER reject_analysis BEFORE INSERT ON analysis_versions BEGIN SELECT RAISE(FAIL, 'injected'); END")).await.unwrap();
    assert!(
        publish_and_finish(
            &db,
            &lease,
            &input,
            vec![segment(&input.dependencies.source)],
            vec![],
            &text
        )
        .await
        .is_err()
    );
    assert!(
        query::snapshot(&db, root.path(), "project", "chapter")
            .await
            .unwrap()
            .version_id
            .is_none()
    );
    let history = ai::history_page(&db, &session, None, 100).await.unwrap();
    assert!(!history.messages.iter().any(|m| {
        m.parts
            .parts()
            .iter()
            .any(|p| matches!(p, MessagePart::Result { .. }))
    }));
}

#[tokio::test]
async fn attribution_redoes_incomplete_window_when_review_fails() {
    assert_attribution_window_recovery(0, Recovery::Off).await;
}

#[tokio::test]
async fn attribution_reuses_completed_window_when_next_review_fails() {
    assert_attribution_window_recovery(1, Recovery::Off).await;
}

#[derive(Clone, Copy)]
enum Recovery {
    Off,
    Downloaded,
    LocalOnly,
    Legacy(u32),
}

#[tokio::test]
async fn prefer_local_keeps_frozen_llm_protocol_after_download() {
    assert_attribution_window_recovery(1, Recovery::Downloaded).await;
}

#[tokio::test]
async fn switching_to_local_only_suppresses_new_llm_cues_on_retry() {
    assert_attribution_window_recovery(1, Recovery::LocalOnly).await;
}

#[tokio::test]
async fn old_configuration_digest_and_plain_prompts_resume_without_new_tools() {
    for version in [9, 10] {
        assert_attribution_window_recovery(1, Recovery::Legacy(version)).await;
    }
}

async fn assert_attribution_window_recovery(completed_before_retry: usize, scenario: Recovery) {
    use sea_orm::IntoActiveModel;
    use serde_json::json;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    let started_with_llm = matches!(scenario, Recovery::Downloaded | Recovery::LocalOnly);
    let count = Arc::new(AtomicUsize::new(0));
    let calls = count.clone();
    let server = crate::llm::test_support::Fixture::new(move |index, _, body| {
        calls.fetch_add(1, Ordering::SeqCst);
        if index == completed_before_retry * 2 + 1 {
            return (
                200,
                json!({"id":"fixture","object":"chat.completion","model":"test","choices":[{"index":0,"message":{"role":"assistant","content":"{"},"finish_reason":"length"}]}),
            );
        }
        let mut response = crate::chapter_analysis::fixture_response(body, index);
        let prompt: serde_json::Value = serde_json::from_str(
            body["messages"]
                .as_array()
                .unwrap()
                .iter()
                .rev()
                .find(|m| m["role"] == "user")
                .unwrap()["content"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        if prompt["evaluationTask"] == "analysis" {
            let first_attempt = index < completed_before_retry * 2 + 1;
            let expect_cue =
                started_with_llm && (first_attempt || matches!(scenario, Recovery::Downloaded));
            assert_eq!(body["tools"].to_string().contains("\"cue\""), expect_cue);
        }
        if prompt["evaluationTask"] == "review" {
            response["choices"][0]["message"]["tool_calls"][0]["function"]["arguments"]=json!(json!({"expectedRevision":prompt["revision"],"issues":[{"targetId":"r0","suggestion":{"kind":"speech","speaker":"unknown"}}]}).to_string());
        }
        (200, response)
    });
    let (_config, state, selection, _revision) =
        crate::llm::test_support::configured(&server.endpoint);
    let connection = state.acquire_for_run(&selection).unwrap();
    let model = crate::llm::configured_model(&connection, None, None).unwrap();
    let (root, db, session) = fixture().await;
    let (lease, input) = start(&db, &session).await;
    let mut initial = Models::fixture(model.clone(), Some(6), None);
    if started_with_llm {
        initial.strategy = crate::chapter_analysis::agent_runtime::EmotionStrategy::resolve(
            Some(crate::app_state::speech::StyleAnalysisMode::PreferLocal),
            || None,
        );
    }
    let error = execute(&db, root.path(), &lease, initial, &CancellationToken::new())
        .await
        .unwrap_err();
    assert_eq!(error, RunFailure::InvalidResponse);
    assert!(
        query::snapshot(&db, root.path(), "project", "chapter")
            .await
            .unwrap()
            .version_id
            .is_none()
    );
    let progress = crate::chapter_analysis::observation::progress(&db, lease.id())
        .await
        .unwrap();
    assert_eq!(progress.completed as usize, completed_before_retry);
    assert!(progress.total > 1);
    if let Recovery::Legacy(version) = scenario {
        let old_digest = crate::project::hash(
            &serde_json::to_vec(&(&input.configuration, None::<u32>, Some(6_u32), None::<()>))
                .unwrap(),
        );
        for row in analysis_window::Entity::find().all(&db).await.unwrap() {
            let mut content = row.content.clone();
            content.format_version = version;
            content.llm_cue = None;
            content.configuration_hash.clone_from(&old_digest);
            let mut update = row.into_active_model();
            update.content = Set(content);
            update.update(&db).await.unwrap();
        }
    }
    let row = analysis_window::Entity::find()
        .all(&db)
        .await
        .unwrap()
        .into_iter()
        .find(|r| r.ordinal as usize == completed_before_retry)
        .unwrap();
    assert!(row.content.outcome.is_none());
    assert_eq!(row.status, "pending");
    runs::finish(&db, lease.parent(), ai::RunStatus::Failed, Some(error))
        .await
        .unwrap();
    let unrelated = Character {
        id: "unrelated-confirmed".into(),
        project_id: "project".into(),
        display_name: "另一个人物".into(),
        status: CharacterStatus::Confirmed,
        revision: 1,
        origin: input.dependencies.source.clone(),
        evidence: segment(&input.dependencies.source).evidence,
    };
    character::ActiveModel {
        id: Set(unrelated.id.clone()),
        project_id: Set(unrelated.project_id.clone()),
        display_name: Set(unrelated.display_name.clone()),
        status: Set("confirmed".into()),
        revision: Set(1),
        content: Set(serde_json::to_value(unrelated).unwrap()),
    }
    .insert(&db)
    .await
    .unwrap();
    let request = StartRun {
        resume: Vec::new(),
        workspace_context: None,
        session_id: session.clone(),
        request_id: uuid::Uuid::new_v4().to_string(),
        configuration: input.configuration,
        confirm_rebind: false,
        expected_project_revision: 1,
        trigger: Trigger::Retry {
            run_id: lease.parent().run_id().into(),
        },
    };
    let next = ai::start_run(&db, request, None).await.unwrap();
    let next = runs::claim(&db, &next.id, &uuid::Uuid::new_v4().to_string())
        .await
        .unwrap()
        .unwrap();
    let parent = next;
    let next = claim_job(&db, &parent).await;
    assert!(
        input::read(&db, next.id())
            .await
            .unwrap()
            .characters
            .is_empty()
    );
    let calls_before_retry = count.load(Ordering::SeqCst);
    for change_context in [true, false] {
        let mut invalid = row.content.clone();
        if change_context {
            invalid.context_hash = "different aliases".into();
        } else {
            invalid.configuration_hash = "different model".into();
        }
        let mut update = row.clone().into_active_model();
        update.content = Set(invalid);
        update.update(&db).await.unwrap();
        assert_eq!(
            execute(
                &db,
                root.path(),
                &next,
                Models::fixture(model.clone(), Some(6), None),
                &CancellationToken::new(),
            )
            .await
            .unwrap_err(),
            RunFailure::StaleProject
        );
        assert_eq!(count.load(Ordering::SeqCst), calls_before_retry);
    }
    // A newly available resource must not add a tool to an existing window plan.
    let emotion = crate::engine::EmotionSession::new(root.path());
    let retry = match scenario {
        Recovery::LocalOnly => Models::fixture(model, Some(6), None),
        Recovery::Legacy(_) => Models::fixture_llm(model, Some(6)),
        _ => Models::fixture(model, Some(6), Some(emotion)),
    };
    let mut restore = row.clone().into_active_model();
    restore.content = Set(row.content);
    restore.update(&db).await.unwrap();
    execute(&db, root.path(), &next, retry, &CancellationToken::new())
        .await
        .unwrap();
    assert!(
        query::snapshot(&db, root.path(), "project", "chapter")
            .await
            .unwrap()
            .version_id
            .is_some()
    );
    assert_eq!(
        count.load(Ordering::SeqCst),
        progress.total as usize * 2 + 2
    );
    assert_eq!(
        crate::chapter_analysis::observation::progress(&db, next.id())
            .await
            .unwrap()
            .completed,
        progress.total
    );
    let final_progress = crate::chapter_analysis::observation::progress(&db, next.id())
        .await
        .unwrap();
    let agent = final_progress.agent.unwrap();
    assert_eq!(agent.chapter_id, "chapter");
    assert_eq!(agent.review_findings.len(), progress.total as usize);
    assert_eq!(agent.review_findings[0].kind, Some(SegmentKind::Speech));
    let input_now = input::read(&db, next.id()).await.unwrap();
    assert_eq!(input_now.protocol, 2);
    assert_eq!(
        input_now.prompt_version.as_deref(),
        Some(crate::chapter_analysis::agent_core::PROTOCOL_VERSION)
    );
    let diagnostic = crate::chapter_analysis::observation::run(&db, next.id())
        .await
        .unwrap();
    assert_eq!(diagnostic["protocol"], "chapter-attribution/1");
    assert_eq!(
        diagnostic["windowVersion"],
        match scenario {
            Recovery::Legacy(version) => version,
            _ => crate::chapter_analysis::checkpoint::WINDOW_VERSION,
        }
    );
    assert!(diagnostic.get("traces").is_none());
    assert!(diagnostic.get("analysis").is_none());
    let ai_review = crate::chapter_analysis::observation::review(&db, next.id())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(ai_review["applied"], false);
    assert_eq!(
        ai_review["issues"].as_array().unwrap().len(),
        progress.total as usize
    );

    let current = store::state(&db, "project", "chapter")
        .await
        .unwrap()
        .unwrap();
    let version = query::version(&db, "project", &current.current_version_id)
        .await
        .unwrap();
    assert!(
        version
            .segments
            .iter()
            .all(|s| s.kind == SegmentKind::Narration)
    );
    let expected_cues = match scenario {
        Recovery::Downloaded => version.segments.len(),
        Recovery::LocalOnly => completed_before_retry,
        _ => 0,
    };
    assert_eq!(
        version.segments.iter().filter(|s| s.cue.is_some()).count(),
        expected_cues
    );
    let history = ai::history_page(&db, &session, None, 100).await.unwrap();
    assert!(
        history
            .messages
            .iter()
            .filter(|m| m.run_id.as_deref() == Some(parent.run_id()))
            .any(|m| m.usage.as_ref().is_some_and(|u| u.input_tokens == Some(10)))
    );
}
