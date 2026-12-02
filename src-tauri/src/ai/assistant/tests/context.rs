//! Context boundaries use the real project/session store and native Rig wire format.
use super::*;
use crate::{
    ai::{
        Configuration, CreateSession, RunStatus, StartRun, Trigger, WorkspaceAction,
        WorkspaceContext, dispatch::ToolDispatch, runs::Lease,
    },
    llm::test_support::Fixture,
    project::{store, test_support::fixture},
};
use sea_orm::DatabaseConnection;
use std::sync::atomic::{AtomicUsize, Ordering};

const OLD_USER: &str = "unrelated-user-context-marker";
const OLD_ASSISTANT: &str = "unrelated-assistant-context-marker";
const OLD_FACT: &str = "unrelated-tool-fact-marker";

async fn session(db: &DatabaseConnection) -> String {
    ai::create_session(
        db,
        CreateSession {
            id: uuid::Uuid::new_v4().to_string(),
            project_id: "project".into(),
            task_kind: "project_assistant".into(),
            chapter_id: None,
            title: "工程助手上下文回归".into(),
        },
    )
    .await
    .unwrap()
    .id
}

async fn start(
    db: &DatabaseConnection,
    session: &str,
    action: WorkspaceAction,
    trigger: Trigger,
) -> Lease {
    start_with_context(
        db,
        session,
        trigger,
        WorkspaceContext {
            action,
            chapter_id: Some("chapter".into()),
            analysis_base_revision: None,
            selection: None,
        },
    )
    .await
}

async fn start_with_context(
    db: &DatabaseConnection,
    session: &str,
    trigger: Trigger,
    context: WorkspaceContext,
) -> Lease {
    let run = ai::start_run(
        db,
        StartRun {
            resume: Vec::new(),
            session_id: session.into(),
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
            trigger,
            workspace_context: Some(context),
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

fn message(text: &str) -> Trigger {
    Trigger::Message {
        message: text.into(),
    }
}

async fn finish(db: &DatabaseConnection, lease: &Lease, status: RunStatus) {
    ai::runs::finish(db, lease, status, None).await.unwrap();
}

// Persist facts through the same leased Output/dispatch APIs as the native hook.
// No model request is needed to arrange history for the boundary under test.
async fn fact(
    db: &DatabaseConnection,
    lease: &Lease,
    text: &str,
    marker: &str,
    complete: bool,
) -> String {
    let output = Output::new(db.clone(), lease.clone());
    output.start(1).await.unwrap();
    output.text(text).await.unwrap();
    let dispatch = ToolDispatch::new(db.clone(), lease.clone());
    let input = json!({"page":0});
    dispatch
        .begin(
            &output.id().await.unwrap(),
            marker,
            "directory",
            input.clone(),
        )
        .await
        .unwrap();
    let id = dispatch.accepted("directory", &input).await.unwrap().id;
    dispatch
        .complete(marker, "directory", &input, json!({"marker":marker}), false)
        .await
        .unwrap();
    if complete {
        output.complete().await.unwrap();
    }
    id
}

#[tokio::test]
async fn selection_attribution_uses_only_bounded_source_and_does_not_write() {
    use crate::chapter_analysis::{self, ByteRange, SelectionAttributionTarget};

    let (root, db, mut project) = fixture().await;
    let text = project.document.project.sources[0].text.clone();
    let selected = "正文🙂";
    let start_byte = text.find(selected).unwrap();
    let end_byte = start_byte + selected.len();
    let chapter_end = text.find("第二章").unwrap();
    let mut following = project.document.project.chapters[0].clone();
    following.id = "chapter-2".into();
    following.title = "第二章".into();
    following.start = chapter_end as u32;
    project.document.project.chapters[0].end = chapter_end as u32;
    project.document.project.chapters.push(following);
    store::save(&db, root.path(), &project, None).await.unwrap();
    let session = session(&db).await;
    let older = start(&db, &session, WorkspaceAction::Auto, message(OLD_USER)).await;
    fact(&db, &older, OLD_ASSISTANT, OLD_FACT, true).await;
    finish(&db, &older, RunStatus::Succeeded).await;
    let target = SelectionAttributionTarget {
        source: chapter_analysis::analysis_binding(&db, "project", "chapter")
            .await
            .unwrap(),
        revision: 0,
        range: ByteRange {
            start: start_byte as u32,
            end: end_byte as u32,
        },
    };
    let prompt = json!({
        "instruction": "请建议选区归属",
        "excerpt": { "before": &text[..start_byte], "selection": selected, "after": &text[end_byte..chapter_end] },
    });
    let calls = Arc::new(AtomicUsize::new(0));
    let seen = calls.clone();
    let server = Fixture::raw(move |index, _, body| {
        seen.fetch_add(1, Ordering::SeqCst);
        assert_eq!(index, 0);
        let tools = body["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(
            tools[0]["function"]["name"],
            "suggest_selection_attribution"
        );
        let messages = body["messages"].as_array().unwrap();
        assert_eq!(messages.len(), 2);
        let user = messages
            .iter()
            .find(|value| value["role"] == "user")
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(user["content"].as_str().unwrap()).unwrap(),
            prompt,
        );
        (
            200,
            "text/event-stream",
            sse(
                index,
                json!({"role":"assistant","tool_calls":[{"index":0,"id":"selection","type":"function","function":{"name":"suggest_selection_attribution","arguments":json!({"kind":"speech","name":"阿岚","reason":"选区上下文"}).to_string()}}]}),
                true,
            ),
        )
    });
    let lease = start_with_context(
        &db,
        &session,
        message("请建议选区归属"),
        WorkspaceContext {
            action: WorkspaceAction::Auto,
            chapter_id: Some("chapter".into()),
            analysis_base_revision: None,
            selection: Some(target.clone()),
        },
    )
    .await;
    execute(
        tool_context(root.path(), &db, &lease),
        model(&server.endpoint),
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert!(
        chapter_analysis::analysis_state(&db, "project", "chapter")
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        chapter_analysis::analysis_characters(&db, "project")
            .await
            .unwrap()
            .is_empty()
    );
    let page = ai::history_page(&db, &session, None, 20).await.unwrap();
    assert!(page.messages.iter().flat_map(|message| message.parts.parts()).any(|part| {
        matches!(part, MessagePart::Tool { name, state: ToolState::Completed, output: Some(value), .. }
            if name == "suggest_selection_attribution" && value["target"] == json!(target) && value["speaker"]["name"] == "阿岚")
    }));
}

#[tokio::test]
async fn a_native_request_input_tool_persists_one_gate_and_stops_the_model_loop() {
    let calls = Arc::new(AtomicUsize::new(0));
    let seen = calls.clone();
    let server = Fixture::raw(move |index, _, body| {
        seen.fetch_add(1, Ordering::SeqCst);
        if index == 1 {
            let last = body["messages"].as_array().unwrap().last().unwrap();
            assert_eq!(last["role"], "user");
            assert!(last["content"].to_string().contains("只用数字标题"));
            return (
                200,
                "text/event-stream",
                sse(
                    index,
                    json!({"role":"assistant","content":"按数字标题检查。"}),
                    false,
                ),
            );
        }
        (
            200,
            "text/event-stream",
            sse(
                index,
                json!({"role":"assistant","tool_calls":[{"index":0,"id":"ask","type":"function","function":{"name":"request_input","arguments":"{\"message\":\"使用哪种章节规则？\"}"}}]}),
                true,
            ),
        )
    });
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let session = session(&db).await;
    let lease = start(
        &db,
        &session,
        WorkspaceAction::Auto,
        message("先问我必要的问题"),
    )
    .await;
    let outcome = execute(
        tool_context(root.path(), &db, &lease),
        model(&server.endpoint),
        None,
        None,
    )
    .await;
    assert!(outcome.is_ok(), "{outcome:?}");
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        crate::ai::interrupts::pending(&db, &session)
            .await
            .unwrap()
            .len(),
        1
    );
    let page = ai::history_page(&db, &session, None, 20).await.unwrap();
    assert!(page.messages.iter().flat_map(|message|message.parts.parts()).any(|part| {
        matches!(part, MessagePart::Tool { name, state: ToolState::Completed, output: Some(value), .. }
            if name == "request_input" && value["status"] == "waiting")
    }));
    finish(&db, &lease, RunStatus::WaitingForInput).await;
    assert_eq!(ai::active_tasks(&db).await.unwrap(), 0);
    let native = ai::protocol::page(
        &db,
        ai::history_page(&db, &session, None, 20).await.unwrap(),
    )
    .await
    .unwrap();
    let events = ai::protocol::restore(&native).unwrap();
    for kind in [
        "TOOL_CALL_START",
        "TOOL_CALL_ARGS",
        "TOOL_CALL_END",
        "TOOL_CALL_RESULT",
    ] {
        assert!(
            events.iter().any(|event| event["type"] == kind),
            "tool-only interrupt replay lost {kind}"
        );
    }
    assert_eq!(events.last().unwrap()["outcome"]["type"], "interrupt");
    assert!(
        ai::protocol::update(&native, &native)
            .unwrap()
            .iter()
            .all(|event| !event["type"].as_str().unwrap().starts_with("TOOL_CALL_"))
    );

    let run = native.run.unwrap();
    let response =
        ag_ui::ResumeEntry::resolved(native.interrupts[0]["id"].as_str().unwrap(), "只用数字标题");
    let config = native.session.configuration.unwrap();
    let resumed = ai::start_run(
        &db,
        StartRun {
            resume: vec![response],
            workspace_context: Some(WorkspaceContext {
                action: WorkspaceAction::Auto,
                chapter_id: Some("chapter".into()),
                analysis_base_revision: None,
                selection: None,
            }),
            session_id: session.clone(),
            request_id: uuid::Uuid::new_v4().to_string(),
            configuration: config,
            confirm_rebind: false,
            expected_project_revision: 1,
            trigger: Trigger::Continue {
                run_id: run.id,
                message: "只用数字标题".into(),
            },
        },
        None,
    )
    .await
    .unwrap();
    let lease = ai::runs::claim(&db, &resumed.id, &uuid::Uuid::new_v4().to_string())
        .await
        .unwrap()
        .unwrap();
    execute(
        tool_context(root.path(), &db, &lease),
        model(&server.endpoint),
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn project_conversation_restores_rig_history_for_a_new_run() {
    let server = Fixture::raw(|index, _, body| {
        let wire = body["messages"].to_string();
        assert!(wire.contains("rig-persistent-first-user"));
        if index == 1 {
            assert!(wire.contains("rig-persistent-first-reply"));
            assert!(wire.contains("rig-persistent-followup"));
        }
        assert!(index < 2);
        (
            200,
            "text/event-stream",
            sse(
                index,
                json!({"content": "rig-persistent-first-reply"}),
                false,
            ),
        )
    });
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let session = session(&db).await;
    for prompt in ["rig-persistent-first-user", "rig-persistent-followup"] {
        let lease = start(&db, &session, WorkspaceAction::Auto, message(prompt)).await;
        tokio::time::timeout(
            Duration::from_secs(8),
            execute(
                tool_context(root.path(), &db, &lease),
                model(&server.endpoint),
                None,
                None,
            ),
        )
        .await
        .expect("Rig finishes a text turn")
        .unwrap();
        finish(&db, &lease, RunStatus::WaitingForInput).await;
    }
}

#[tokio::test]
async fn official_subagents_report_to_root_and_project_stable_ag_ui_attribution() {
    let parent_received = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let observed = parent_received.clone();
    let server = Fixture::raw(move |index, _, body| {
        let messages = body["messages"].as_array().unwrap();
        let tools = body["tools"].as_array();
        let is_parent =
            tools.is_some_and(|tools| tools.iter().any(|t| t["function"]["name"] == "task"));
        let (delta, tool) = if index == 0 {
            assert!(is_parent);
            let calls: Vec<_> = ["first", "second"].into_iter().enumerate().map(|(i, name)| {
                let args = json!({"description": name, "prompt": format!("inspect-{name}"), "tools":["directory"]});
                json!({"index":i,"id":format!("delegate-{name}"),"type":"function",
                    "function":{"name":"task","arguments":args.to_string()}})
            }).collect();
            (json!({"role":"assistant","tool_calls":calls}), true)
        } else if is_parent {
            if body["messages"].to_string().contains("first-report") {
                observed.store(true, Ordering::Release);
            }
            (json!({"content":"parent-report"}), false)
        } else {
            assert!(!tools.is_some_and(|tools| {
                tools
                    .iter()
                    .any(|t| t["function"]["name"] == "listen_to_chapter")
            }));
            let prompt = messages
                .iter()
                .find(|message| message["role"] == "user")
                .unwrap();
            if !prompt["content"].to_string().contains("inspect-first") {
                return (
                    401,
                    "application/json",
                    br#"{"error":{"message":"fixture failure"}}"#.to_vec(),
                );
            }
            if messages.iter().any(|message| message["role"] == "tool") {
                (json!({"content":"first-report"}), false)
            } else {
                (
                    json!({"tool_calls":[{"index":0,"id":"child-directory","type":"function",
                    "function":{"name":"directory","arguments":"{}"}}]}),
                    true,
                )
            }
        };
        (200, "text/event-stream", sse(index, delta, tool))
    });
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let session = session(&db).await;
    let lease = start(
        &db,
        &session,
        WorkspaceAction::Auto,
        message("委派两个独立的只读任务"),
    )
    .await;
    tokio::time::timeout(
        Duration::from_secs(10),
        execute(
            tool_context(root.path(), &db, &lease),
            model(&server.endpoint),
            None,
            None,
        ),
    )
    .await
    .expect("parent and subagents finish")
    .unwrap();
    finish(&db, &lease, RunStatus::WaitingForInput).await;
    let page = ai::history_page(&db, &session, None, 20).await.unwrap();
    let page = ai::protocol::page(&db, page).await.unwrap();
    let children: Vec<_> = page
        .records
        .iter()
        .flat_map(|record| &record.subagents)
        .collect();
    assert_eq!(children.len(), 2);
    assert!(parent_received.load(Ordering::Acquire));
    let first = children
        .iter()
        .find(|child| child.title == "first")
        .unwrap();
    let second = children
        .iter()
        .find(|child| child.title == "second")
        .unwrap();
    assert_eq!(first.state, ToolState::Completed);
    assert_eq!(second.state, ToolState::Failed);
    assert_eq!(first.tool_call_ids.len(), 1);
    let events = ai::protocol::restore(&page).unwrap();
    for child in [first, second] {
        assert!(
            events
                .iter()
                .any(|event| event["type"] == "SUBAGENT_STARTED"
                    && event["subagentRunId"] == child.id
                    && event["parentToolCallId"] == child.id)
        );
    }
    for kind in ["TOOL_CALL_START", "TOOL_CALL_RESULT"] {
        assert!(events.iter().any(|event| event["type"] == kind
            && event["subagentRunId"] == first.id
            && event["toolCallId"] == first.tool_call_ids[0]));
    }
    assert!(
        events
            .iter()
            .any(|event| event["type"] == "TEXT_MESSAGE_CONTENT"
                && event["subagentRunId"] == first.id
                && event["delta"] == "first-report")
    );
    assert!(events.iter().any(|event| event["type"] == "SUBAGENT_FINISHED" && event["subagentRunId"] == first.id));
    assert!(
        events
            .iter()
            .any(|event| event["type"] == "SUBAGENT_ERROR" && event["subagentRunId"] == second.id)
    );
}

#[tokio::test]
async fn manual_compaction_of_a_short_session_finishes_without_a_request() {
    let calls = Arc::new(AtomicUsize::new(0));
    let seen = calls.clone();
    let server = Fixture::new(move |_, _, _| {
        seen.fetch_add(1, Ordering::Relaxed);
        (500, json!({"error":"unexpected request"}))
    });
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let session = session(&db).await;
    let lease = start_with_context(
        &db,
        &session,
        Trigger::Compact,
        WorkspaceContext {
            action: WorkspaceAction::Compact,
            chapter_id: None,
            analysis_base_revision: None,
            selection: None,
        },
    )
    .await;
    tokio::time::timeout(
        Duration::from_secs(8),
        execute(
            tool_context(root.path(), &db, &lease),
            model(&server.endpoint),
            None,
            None,
        ),
    )
    .await
    .expect("Rig compaction settles")
    .unwrap();
    assert_eq!(calls.load(Ordering::Relaxed), 0);
    let page = ai::history_page(&db, &session, None, 20).await.unwrap();
    assert!(page.messages.is_empty());
    assert_eq!(
        page.session.context_compaction_run_id.as_deref(),
        Some(lease.run_id())
    );
}
