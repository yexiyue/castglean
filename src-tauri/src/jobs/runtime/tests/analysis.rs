use super::*;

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
            title: "分析".into(),
        },
    )
    .await
    .unwrap();
    let run = ai::start_run(
        &db,
        StartRun {
            resume: Vec::new(),
            workspace_context: Some(ai::WorkspaceContext {
                action: ai::WorkspaceAction::Analyze,
                chapter_id: Some("chapter".into()),
                analysis_base_revision: None,
                audition: None,
                selection: None,
            }),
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
        None,
    )
    .await
    .unwrap();
    crate::jobs::setup(&db).await.unwrap();
    let runtime = Runtime::new(
        crate::jobs::acquire_owner(root.path()).unwrap(),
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
        .handle(RunJob::Assistant {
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
            audition: None,
            selection: None,
        }),
    };
    let run = ai::start_run(&db, request, None).await.unwrap();
    crate::jobs::setup(&db).await.unwrap();
    let runtime = Runtime::new(
        crate::jobs::acquire_owner(root.path()).unwrap(),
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
        .handle(RunJob::Assistant {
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

#[tokio::test]
async fn batch_attribution_needs_no_conversation_and_repeated_delivery_is_free() {
    use crate::{
        chapter_analysis::jobs as analysis,
        database::entity::{ai_message, ai_session},
    };
    let calls = Arc::new(AtomicUsize::new(0));
    let seen = calls.clone();
    let server = Fixture::new(move |index, _, body| {
        seen.fetch_add(1, Ordering::SeqCst);
        (200, crate::chapter_analysis::fixture_response(body, index))
    });
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let (_config, llm, selection, revision) = configured(&server.endpoint);
    let tx = db.begin().await.unwrap();
    let row = analysis::admit(
        &tx,
        "project",
        "chapter",
        analysis::Origin::Batch("listen"),
        Configuration {
            selection,
            revision,
            reasoning: None,
        },
        None,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    crate::jobs::setup(&db).await.unwrap();
    let runtime = Runtime::new(
        crate::jobs::acquire_owner(root.path()).unwrap(),
        db.clone(),
        root.path().into(),
        llm,
        None,
    );
    let mut queue = SqliteStorage::new(db.get_sqlite_connection_pool());
    runtime.dispatch(&mut queue).await.unwrap();
    let worker = worker(runtime.clone(), queue);
    wait_idle(&runtime).await;
    let saved = analysis_job::Entity::find_by_id(&row.id)
        .one(&db)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(saved.status, "succeeded");
    assert_eq!(saved.result.unwrap()["kind"], "chapter_analysis");
    let ledger: ai::budget::Ledger = serde_json::from_value(saved.budget).unwrap();
    assert_eq!(ledger.total().unwrap().requests, 2);
    runtime
        .handle(RunJob::Analysis { job_id: row.id })
        .await
        .unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(ai_session::Entity::find().count(&db).await.unwrap(), 0);
    assert_eq!(ai_run::Entity::find().count(&db).await.unwrap(), 0);
    assert_eq!(ai_message::Entity::find().count(&db).await.unwrap(), 0);
    worker.abort();
}
