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
mod stream;

mod context;

fn saved_subagents(history: &ai::HistoryPage) -> impl Iterator<Item = &ai::messages::SubagentView> {
    history
        .messages
        .iter()
        .flat_map(|message| message.parts.parts())
        .filter_map(|part| match part {
            MessagePart::Subagent { task } => Some(task),
            _ => None,
        })
}

#[tokio::test]
async fn committed_transcript_and_tools_survive_process_exit_before_rig_answer() {
    for (tool, args, terminal, partial) in [
        (
            "request_input",
            json!({"message":"选哪一章？"}),
            true,
            false,
        ),
        (
            "finish_splitting",
            json!({"plan":{"kind":"rules","rules":crate::project::detection::builtin()}}),
            false,
            false,
        ),
        ("directory", json!({}), false, false),
        ("analyze_chapter", json!({}), false, false),
        ("directory", json!({}), false, true),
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
                    audition: None,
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
            let delta = json!({"role":"assistant","content":"先查询工程。","tool_calls":[{"index":0,"id":"original_call",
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
                if partial {
                    "CASTGLEAN_CRASH_AFTER_TRANSCRIPT"
                } else if domain {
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
            Some(if partial {
                79
            } else if domain {
                78
            } else {
                77
            }),
            "worker did not reach the post-commit crash"
        );
        db.close().await.unwrap();

        let db = crate::database::open(&root.path().join("app.sqlite3"))
            .await
            .unwrap();
        let before = ai::history_page(&db, &session.id, None, 20).await.unwrap();
        let before_reply = before
            .messages
            .iter()
            .find(|message| message.role == "assistant")
            .expect("the original reply was committed");
        assert!(matches!(
            before_reply.parts.parts().iter().find(|part| !matches!(part, MessagePart::ModelBoundary { .. })),
            Some(MessagePart::Text { text }) if text == "先查询工程。"
        ));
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
                .cloned();
        assert_eq!(receipt.is_some(), !partial);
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
            if partial {
                return (
                    200,
                    "text/event-stream",
                    sse(
                        1,
                        json!({"role":"assistant","content":"先查询工程。已读取目录。"}),
                        false,
                    ),
                );
            }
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
            run_assistant(tools, model(&second_fixture.endpoint), None, None),
        )
        .await
        .expect("Rig continues the original turn")
        .unwrap();
        let page = ai::history_page(&db, &session.id, None, 20).await.unwrap();
        let restored = page
            .messages
            .iter()
            .find(|message| message.id == before_reply.id)
            .expect("recovery continues the same reply");
        let first_text = restored.parts.parts().iter().find_map(|part| match part {
            MessagePart::Text { text } => Some(text.as_str()),
            _ => None,
        });
        assert_eq!(
            first_text,
            Some(if partial {
                "先查询工程。已读取目录。"
            } else {
                "先查询工程。"
            }),
            "recovery duplicated or reordered the committed transcript",
        );
        assert_eq!(
            attempts.load(std::sync::atomic::Ordering::SeqCst),
            usize::from(!terminal)
        );
        // Replaying a receipt must cost neither a second tool call nor a new chapter job.
        assert_eq!(page.session.budget.tool_calls, u32::from(!partial));
        assert_eq!(page.session.budget.requests, 1 + u32::from(!terminal));
        if domain {
            use crate::database::entity::analysis_job;
            use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
            let jobs = analysis_job::Entity::find()
                .filter(analysis_job::Column::ParentRunId.eq(&run.id))
                .all(&db)
                .await
                .unwrap();
            assert_eq!(jobs.len(), 1);
            let job = &jobs[0];
            assert_eq!(job.status, "succeeded");
            assert_eq!(job.generation, 1);
            let ledger: ai::budget::Ledger = serde_json::from_value(job.budget.clone()).unwrap();
            assert_eq!(
                ledger.total().unwrap().requests,
                2,
                "one analysis and one review"
            );
            assert!(!restored.parts.parts().iter().any(
                |part| matches!(part, MessagePart::Tool { name, .. } if name == "finish_analysis")
            ));
            let Some(MessagePart::Result { reference }) = &receipt else {
                unreachable!()
            };
            assert!(page.messages.iter().flat_map(|message| message.parts.parts()).any(|part|
                matches!(part, MessagePart::Tool { name, state: ToolState::Completed, output: Some(value), .. }
                    if name == tool && value["id"] == reference.id)));
        }
        if let Some(receipt) = receipt {
            assert!(
                page.messages
                    .iter()
                    .any(|message| message.parts.parts().contains(&receipt))
            );
        }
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
    run_assistant(tools, model(&endpoint), None, None)
        .await
        .unwrap();
    panic!("tool was not committed before exit");
}
