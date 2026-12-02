//! Real native Rig/SSE fixtures. No external provider or project adoption.
use super::*;
use crate::ai::messages::{MessagePart, ToolState};
use crate::novel_import::splitting::test_support::{fixture_saved, run_assistant, tool_context};
use serde_json::json;
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
fn model(endpoint: &str) -> DynModel<Completion> {
    rig_core::providers::openai::OpenAIConfig::new("test")
        .with_base_url(format!("{endpoint}/v1"))
        .connect(crate::llm::TestHttp::new(endpoint).unwrap())
        .chat("test")
        .erase()
}
fn task_model(endpoint: &str) -> ai::tasks::Model {
    ai::tasks::Model {
        client: model(endpoint),
        generation: crate::chapter_analysis::Generation {
            model: serde_json::from_value(json!({"id":"model","modelId":"test","name":"test"}))
                .unwrap(),
            completion_options: Default::default(),
        },
    }
}

fn sse(index: usize, delta: Value, tool: bool) -> Vec<u8> {
    let first = json!({"id":format!("reply{index}"),"object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":delta,"finish_reason":null}]});
    let end = json!({"id":format!("reply{index}"),"object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":{},"finish_reason":if tool {"tool_calls"} else {"stop"}}]});
    format!("data: {first}\n\ndata: {end}\n\ndata: [DONE]\n\n").into_bytes()
}
#[tokio::test]
async fn assistant_can_analyze_and_cast_in_the_same_run() {
    let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
    let observed = requests.clone();
    let fixture = crate::llm::test_support::Fixture::raw(move |index, _, body| {
        observed.lock().unwrap().push(body.clone());
        let response = match index {
            0 => ("analyze_chapter", json!({"chapter_id":"chapter"})),
            1 | 2 => {
                let response = crate::chapter_analysis::fixture_response(body, index);
                return crate::llm::test_support::completion_response(200, body, response);
            }
            3 => {
                assert!(body["messages"].as_array().unwrap().iter().any(|message| {
                    message["role"] == "tool"
                        && message["content"].to_string().contains("chapter_analysis")
                }));
                ("read_analysis", json!({"chapter_id":"chapter","page":0}))
            }
            4 => {
                assert!(body["messages"].as_array().unwrap().iter().any(|message| {
                    message["role"] == "tool" && message["content"].to_string().contains("segments")
                }));
                ("cast_voices", json!({"requirements":"只提供旁白画像"}))
            }
            5 => {
                let arguments = json!({"targets":[{"target":"narrator",
                "profile":"清晰自然的旁白","voiceCandidates":[{
                    "voice":{"kind":"library","id":"voice-a"},"reason":"音色清晰自然"
                }]}]});
                let response = json!({
                    "id":"casting","object":"chat.completion","model":"test",
                    "choices":[{"index":0,"message":{"role":"assistant","content":null,"tool_calls":[{
                        "id":"finish","type":"function","function":{"name":"finish_casting","arguments":arguments.to_string()}
                    }]},"finish_reason":"tool_calls"}]
                });
                return crate::llm::test_support::completion_response(200, body, response);
            }
            6 => {
                return (
                    200,
                    "text/event-stream",
                    sse(
                        index,
                        json!({"role":"assistant","content":"已检查本章，没有存疑归属。"}),
                        false,
                    ),
                );
            }
            _ => return (400, "text/plain", Vec::new()),
        };
        let (name, args) = response;
        (
            200,
            "text/event-stream",
            sse(
                index,
                json!({
                    "role":"assistant","tool_calls":[{"index":0,"id":format!("call-{index}"),
                        "type":"function","function":{"name":name,"arguments":args.to_string()}}]
                }),
                true,
            ),
        )
    });
    let (root, db, project) = crate::project::test_support::fixture().await;
    crate::project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    let session = ai::create_session(
        &db,
        ai::CreateSession {
            id: uuid::Uuid::new_v4().to_string(),
            project_id: "project".into(),
            task_kind: "project_assistant".into(),
            chapter_id: None,
            title: "归属后继续回答".into(),
        },
    )
    .await
    .unwrap();
    let run = ai::start_run(
        &db,
        ai::StartRun {
            resume: vec![],
            workspace_context: Some(ai::WorkspaceContext {
                action: ai::WorkspaceAction::Auto,
                chapter_id: Some("chapter".into()),
                analysis_base_revision: None,
                selection: None,
            }),
            session_id: session.id.clone(),
            request_id: uuid::Uuid::new_v4().to_string(),
            configuration: ai::Configuration {
                reasoning: None,
                selection: crate::llm::ModelSelection {
                    connection_id: "connection".into(),
                    model_id: "model".into(),
                },
                revision: 1,
            },
            confirm_rebind: false,
            expected_project_revision: project.document.project.revision,
            trigger: ai::Trigger::Message {
                message: "分析本章，告诉我哪些归属存疑，然后给旁白提个建议。".into(),
            },
        },
        None,
    )
    .await
    .unwrap();
    let owner = uuid::Uuid::new_v4().to_string();
    let lease = ai::runs::claim(&db, &run.id, &owner)
        .await
        .unwrap()
        .unwrap();
    let model = task_model(&fixture.endpoint);
    async fn execute(
        db: &sea_orm::DatabaseConnection,
        root: &std::path::Path,
        lease: &ai::runs::Lease,
        model: ai::tasks::Model,
    ) -> Result<(), RunFailure> {
        let tools = tool_context(root, db, lease);
        ai::tasks::Execution {
            db,
            lease,
            root,
            token: &tools.token,
            workers: tools.workers,
            experiment: None,
            catalog: Some(Arc::new(|| {
                Ok(serde_json::from_value(json!({
                    "library":[{"id":"voice-a","name":"旁白","description":"清晰自然"}],
                    "presets":[]
                }))
                .unwrap())
            })),
            app: None,
        }
        .execute(model)
        .await
    }
    execute(&db, root.path(), &lease, model).await.unwrap();
    let requests = requests.lock().unwrap().clone();
    assert_eq!(requests.len(), 7);
    let tool_results = requests[6]["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|part| part["role"] == "tool")
        .collect::<Vec<_>>();
    assert!(
        tool_results
            .iter()
            .any(|part| part["content"].to_string().contains("casting_suggestion")),
        "{tool_results:?}"
    );

    let page = ai::history_page(&db, &session.id, None, 20).await.unwrap();
    let replies = page
        .messages
        .iter()
        .filter(|message| message.role == "assistant")
        .collect::<Vec<_>>();
    assert_eq!(replies.len(), 1);
    let reply = replies[0];
    assert_eq!(reply.run_id.as_deref(), Some(run.id.as_str()));
    assert!(reply.parts.parts().iter().any(|part| matches!(part,
        MessagePart::Result { reference } if reference.kind == "chapter_analysis")));
    assert!(reply.parts.parts().iter().any(|part| matches!(part,
        MessagePart::Result { reference } if reference.kind == "casting_suggestion")));
    assert!(reply.parts.parts().iter().any(|part| matches!(part,
        MessagePart::Text { text } if text == "已检查本章，没有存疑归属。")));
}

#[tokio::test]
async fn malformed_typed_call_is_failed_counted_and_repair_creates_one_pending_candidate() {
    let fixture = crate::llm::test_support::Fixture::raw(|index, _, body| {
        let (delta, tool) = if index < 2 {
            let args = if index == 0 {
                json!({"plan":{"kind":"rules","rules":"not-an-array"}})
            } else {
                let outputs = body["messages"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|m| m["role"] == "tool")
                    .collect::<Vec<_>>();
                assert_eq!(outputs.len(), 1);
                assert!(
                    outputs[0]["content"]
                        .as_str()
                        .unwrap()
                        .contains("invalid_arguments")
                );
                json!({"plan":{"kind":"rules","rules":crate::project::detection::builtin()}})
            };
            (
                json!({"role":"assistant","content":null,"tool_calls":[{"index":0,"id":format!("call{index}"),"type":"function","function":{"name":"finish_splitting","arguments":args.to_string()}}]}),
                true,
            )
        } else {
            assert_eq!(index, 2);
            (json!({"role":"assistant","content":"请审阅候选。"}), false)
        };
        let tools = body["tools"].as_array().unwrap();
        for name in ["finish_splitting", "compare_rules", "analyze_chapter"] {
            assert!(tools.iter().any(|tool| tool["function"]["name"] == name));
        }
        (200, "text/event-stream", sse(index, delta, tool))
    });
    let (root, db, state, lease) = fixture_saved().await;
    run_assistant(
        tool_context(root.path(), &db, &lease),
        model(&fixture.endpoint),
        None,
        None,
    )
    .await
    .unwrap();
    let page = ai::history_page(&db, lease.session_id(), None, 20)
        .await
        .unwrap();
    assert_eq!(page.session.budget.requests, 3);
    assert_eq!(page.session.budget.tool_calls, 2);
    let facts = page
        .messages
        .iter()
        .flat_map(|m| m.parts.parts())
        .filter_map(|p| {
            if let MessagePart::Tool {
                state,
                result,
                output,
                ..
            } = p
            {
                Some((state, result, output))
            } else {
                None
            }
        })
        .collect::<Vec<_>>();
    assert_eq!(facts.len(), 2);
    assert_eq!(*facts[0].0, ToolState::Failed);
    assert!(facts[0].1.is_none());
    assert_eq!(facts[0].2.as_ref().unwrap()["error"], "invalid_arguments");
    assert_eq!(*facts[1].0, ToolState::Completed);
    assert!(facts[1].1.is_some());
    let latest = crate::project::store::read(&db, root.path(), &state.document.project.id)
        .await
        .unwrap();
    assert_eq!(
        latest.document.project.revision,
        state.document.project.revision
    );
}
#[tokio::test]
async fn actual_stream_provider_errors_keep_their_safe_categories_and_unknown_usage() {
    for (status, expected) in [
        (401, RunFailure::ConfigurationUnavailable),
        (408, RunFailure::Timeout),
        (429, RunFailure::Unknown),
    ] {
        let fixture = crate::llm::test_support::Fixture::new(move |_, _, _| {
            (
                status,
                json!({"error":{"message":"private provider detail"}}),
            )
        });
        let (root, db, _, lease) = fixture_saved().await;
        assert_eq!(
            run_assistant(
                tool_context(root.path(), &db, &lease),
                model(&fixture.endpoint),
                None,
                None
            )
            .await,
            Err(expected)
        );
        let page = ai::history_page(&db, lease.session_id(), None, 20)
            .await
            .unwrap();
        assert_eq!(page.session.budget.requests, 1);
        assert_eq!(page.session.budget.tool_calls, 0);
        assert!(page.messages.iter().all(|m| m.usage.is_none()));
        assert!(
            !serde_json::to_string(&page)
                .unwrap()
                .contains("private provider detail")
        );
    }
}
#[tokio::test]
async fn cancellation_interrupts_a_stream_before_its_next_chunk() {
    let started = Arc::new(tokio::sync::Notify::new());
    let observed = started.clone();
    let fixture = crate::llm::test_support::Fixture::raw(move |_, _, _| {
        observed.notify_one();
        std::thread::sleep(Duration::from_secs(1));
        (
            200,
            "text/event-stream",
            sse(0, json!({"role":"assistant","content":"迟到"}), false),
        )
    });
    let (root, db, _, lease) = fixture_saved().await;
    let tools = tool_context(root.path(), &db, &lease);
    let token = tools.token.clone();
    let cancel = async {
        started.notified().await;
        token.cancel();
        Instant::now()
    };
    let run = run_assistant(tools, model(&fixture.endpoint), None, None);
    let (cancelled, result) = tokio::join!(cancel, run);
    assert_eq!(result, Err(RunFailure::Cancelled));
    assert!(cancelled.elapsed() < Duration::from_millis(500));
}

mod context;

#[tokio::test]
async fn committed_tool_survives_process_exit_before_rig_answer() {
    for (tool, args, terminal) in [
        ("request_input", json!({"message":"选哪一章？"}), true),
        (
            "finish_splitting",
            json!({"plan":{"kind":"rules","rules":crate::project::detection::builtin()}}),
            false,
        ),
        ("directory", json!({}), false),
        ("analyze_chapter", json!({}), false),
    ] {
        let domain = tool == "analyze_chapter";
        let (root, db, saved) = crate::project::test_support::fixture().await;
        crate::project::store::save(&db, root.path(), &saved, None)
            .await
            .unwrap();
        let session = ai::create_session(
            &db,
            ai::CreateSession {
                id: uuid::Uuid::new_v4().to_string(),
                project_id: saved.document.project.id.clone(),
                task_kind: "project_assistant".into(),
                chapter_id: None,
                title: "恢复检查".into(),
            },
        )
        .await
        .unwrap();
        let run = ai::start_run(
            &db,
            ai::StartRun {
                resume: Vec::new(),
                workspace_context: Some(ai::WorkspaceContext {
                    action: ai::WorkspaceAction::Auto,
                    chapter_id: Some("chapter".into()),
                    analysis_base_revision: None,
                    selection: None,
                }),
                session_id: session.id.clone(),
                request_id: uuid::Uuid::new_v4().to_string(),
                configuration: ai::Configuration {
                    reasoning: None,
                    selection: crate::llm::ModelSelection {
                        connection_id: "connection".into(),
                        model_id: "model".into(),
                    },
                    revision: 1,
                },
                confirm_rebind: false,
                expected_project_revision: saved.document.project.revision,
                trigger: ai::Trigger::Message {
                    message: "请先查询工程。".into(),
                },
            },
            None,
        )
        .await
        .unwrap();
        let first_fixture = crate::llm::test_support::Fixture::raw(move |index, _, body| {
            if domain && index > 0 {
                let reply = crate::chapter_analysis::fixture_response(body, index);
                return crate::llm::test_support::completion_response(200, body, reply);
            }
            let delta = json!({"role":"assistant","tool_calls":[{"index":0,"id":"original_call",
                "type":"function","function":{"name":tool,"arguments":args.to_string()}}]});
            (200, "text/event-stream", sse(0, delta, true))
        });
        let mut child = tokio::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--ignored",
                "--exact",
                "ai::assistant::tests::assistant_crash_worker",
            ])
            .env("CASTGLEAN_CRASH_FIXTURE_ROOT", root.path())
            .env("CASTGLEAN_CRASH_FIXTURE_RUN", &run.id)
            .env("CASTGLEAN_CRASH_FIXTURE_ENDPOINT", &first_fixture.endpoint)
            .env(
                if domain {
                    "CASTGLEAN_CRASH_AFTER_DOMAIN_PUBLICATION"
                } else {
                    "CASTGLEAN_CRASH_FIXTURE_ENABLED"
                },
                "1",
            )
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let status = tokio::time::timeout(Duration::from_secs(40), child.wait())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            status.code(),
            Some(if domain { 78 } else { 77 }),
            "worker did not reach the post-commit crash"
        );
        db.close().await.unwrap();

        let db = crate::database::open(&root.path().join("app.sqlite3"))
            .await
            .unwrap();
        let before = ai::history_page(&db, &session.id, None, 20).await.unwrap();
        let receipt = before
            .messages
            .iter()
            .flat_map(|message| message.parts.parts())
            .find(
                |part| {
                    if domain {
                        matches!(part, MessagePart::Result { reference } if reference.kind == "chapter_analysis")
                    } else {
                        matches!(part, MessagePart::Tool { state, .. } if *state == ToolState::Completed)
                    }
                },
            )
            .expect("the authoritative result must already be committed")
            .clone();
        let gates = ai::interrupts::pending(&db, &session.id).await.unwrap();
        assert_eq!(gates.len(), usize::from(tool == "request_input"));

        let owner = uuid::Uuid::new_v4().to_string();
        ai::runs::interrupt_previous(&db, &owner).await.unwrap();
        let lease = ai::runs::claim(&db, &run.id, &owner)
            .await
            .unwrap()
            .unwrap();
        let attempts = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let tracker = attempts.clone();
        let second_fixture = crate::llm::test_support::Fixture::raw(move |_, _, body| {
            tracker.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let paired =
                body["messages"].as_array().unwrap().iter().any(|entry| {
                    entry["role"] == "tool" && entry["tool_call_id"] == "original_call"
                });
            if !paired {
                return (400, "text/plain", Vec::new());
            }
            (
                200,
                "text/event-stream",
                sse(
                    1,
                    json!({"role":"assistant","content":"已读取目录。"}),
                    false,
                ),
            )
        });
        let mut tools = tool_context(root.path(), &db, &lease);
        tools.model = Some(task_model(&second_fixture.endpoint));
        tokio::time::timeout(
            Duration::from_secs(8),
            execute(tools, model(&second_fixture.endpoint), None, None),
        )
        .await
        .expect("Rig continues the original turn")
        .unwrap();
        let page = ai::history_page(&db, &session.id, None, 20).await.unwrap();
        assert_eq!(
            attempts.load(std::sync::atomic::Ordering::SeqCst),
            usize::from(!terminal)
        );
        assert_eq!(page.session.budget.tool_calls, if domain { 3 } else { 1 });
        assert_eq!(
            page.session.budget.requests,
            1 + u32::from(!terminal) + if domain { 2 } else { 0 }
        );
        if domain {
            let MessagePart::Result { reference } = &receipt else {
                unreachable!()
            };
            assert!(page.messages.iter().flat_map(|message| message.parts.parts()).any(|part|
                matches!(part, MessagePart::Tool { name, state: ToolState::Completed, output: Some(value), .. }
                    if name == tool && value["id"] == reference.id)));
        }
        assert!(
            page.messages
                .iter()
                .any(|message| message.parts.parts().contains(&receipt))
        );
        assert_eq!(
            ai::interrupts::pending(&db, &session.id)
                .await
                .unwrap()
                .len(),
            gates.len()
        );
    }
}

#[tokio::test]
#[ignore = "subprocess fixture for abrupt exit after the application commits"]
async fn assistant_crash_worker() {
    let root = std::path::PathBuf::from(std::env::var_os("CASTGLEAN_CRASH_FIXTURE_ROOT").unwrap());
    let run = std::env::var("CASTGLEAN_CRASH_FIXTURE_RUN").unwrap();
    let endpoint = std::env::var("CASTGLEAN_CRASH_FIXTURE_ENDPOINT").unwrap();
    let db = crate::database::open(&root.join("app.sqlite3"))
        .await
        .unwrap();
    let owner = uuid::Uuid::new_v4().to_string();
    let lease = ai::runs::claim(&db, &run, &owner).await.unwrap().unwrap();
    let mut tools = tool_context(&root, &db, &lease);
    tools.model = Some(task_model(&endpoint));
    execute(tools, model(&endpoint), None, None).await.unwrap();
    panic!("tool was not committed before exit");
}
