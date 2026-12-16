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
            audition: None,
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

#[tokio::test]
async fn delegated_chapter_analyses_are_admitted_before_either_finishes() {
    delegated_chapters(false).await;
}

#[tokio::test]
async fn a_failed_delegated_chapter_keeps_the_other_chapters_result() {
    delegated_chapters(true).await;
}

async fn delegated_chapters(fail_second: bool) {
    use crate::database::entity::{ai_run, analysis_input, analysis_job};
    use sea_orm::{ColumnTrait, EntityTrait, PaginatorTrait, QueryFilter};
    use std::time::Duration;

    let coordinator = Fixture::raw(move |index, _, body| {
        let tools = body["tools"].as_array().unwrap();
        let root = tools.iter().any(|tool| tool["function"]["name"] == "task");
        let messages = body["messages"].as_array().unwrap();
        let calls = if index == 0 {
            ["chapter", "second", "chapter"].into_iter().enumerate().map(|(slot, chapter)| {
                        let args = json!({"description": format!("{chapter} {slot}"), "prompt": chapter, "tools": ["analyze_chapter"]});
                        json!({"index":slot,"id":format!("delegate-{slot}"),"type":"function","function":{"name":"task","arguments":args.to_string()}})
                    }).collect()
        } else if !root && !messages.iter().any(|message| message["role"] == "tool") {
            let received = messages
                .iter()
                .find(|message| message["role"] == "user")
                .and_then(|message| message["content"].as_str())
                .unwrap();
            let chapter = if received.contains("second") {
                "second"
            } else {
                assert!(received.contains("chapter"), "{received}");
                "chapter"
            };
            vec![
                json!({"index":0,"id":"analyze","type":"function","function":{
                    "name":"analyze_chapter","arguments":json!({"chapter_id":chapter}).to_string()
                }}),
            ]
        } else {
            Vec::new()
        };
        let tool = !calls.is_empty();
        let delta = if tool {
            json!({"role":"assistant","tool_calls": calls})
        } else {
            json!({"role":"assistant","content":"分析已回报"})
        };
        (200, "text/event-stream", sse(index, delta, tool))
    });
    let (release, wait) = std::sync::mpsc::channel();
    let analysis = Fixture::raw(move |index, _, body| {
        if index == 0 {
            let _ = wait.recv_timeout(Duration::from_secs(10));
        }
        if fail_second && body["messages"].to_string().contains("继续") {
            return (
                401,
                "application/json",
                br#"{"error":{"message":"fixture chapter refused"}}"#.to_vec(),
            );
        }
        crate::llm::test_support::completion_response(
            200,
            body,
            crate::chapter_analysis::fixture_response(body, index),
        )
    });
    let (root, db, mut book) = fixture().await;
    let second_start = book.document.project.sources[0]
        .text
        .find("第二章")
        .unwrap() as u32;
    let mut second = book.document.project.chapters[0].clone();
    book.document.project.chapters[0].end = second_start;
    second.start = second_start;
    second.id = "second".into();
    second.title = "第二章".into();
    book.document.project.chapters.push(second);
    store::save(&db, root.path(), &book, None).await.unwrap();
    let session = session(&db).await;
    let lease = start(
        &db,
        &session,
        WorkspaceAction::Auto,
        message("并行分析两章"),
    )
    .await;
    let mut tools = tool_context(root.path(), &db, &lease);
    let mut chapter_model = task_model(&analysis.endpoint);
    chapter_model.generation.model.context_window = Some(16_384);
    tools.model = Some(chapter_model);
    let observe = async {
        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                let running = analysis_job::Entity::find()
                    .filter(analysis_job::Column::Status.eq("running"))
                    .count(&db)
                    .await
                    .unwrap();
                if running == 2 {
                    release.send(()).unwrap();
                    break;
                }
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
        })
        .await
    };
    let run = run_assistant(tools, model(&coordinator.endpoint), None, None);
    let (parallel, result) = tokio::time::timeout(Duration::from_secs(15), async {
        tokio::join!(observe, run)
    })
    .await
    .unwrap();
    result.unwrap();
    let history = ai::history_page(&db, &session, None, 20).await.unwrap();
    assert!(
        parallel.is_ok(),
        "no simultaneous chapter leases: {:#?}",
        history.messages
    );
    for chapter in ["chapter", "second"] {
        assert_eq!(
            crate::chapter_analysis::analysis_state(&db, "project", chapter)
                .await
                .unwrap()
                .is_some(),
            chapter == "chapter" || !fail_second,
        );
    }
    assert_eq!(analysis_input::Entity::find().count(&db).await.unwrap(), 2);
    assert_eq!(ai_run::Entity::find().count(&db).await.unwrap(), 1);
    assert_eq!(
        crate::database::entity::ai_session::Entity::find()
            .count(&db)
            .await
            .unwrap(),
        1
    );
    let page = ai::protocol::page(
        &db,
        ai::history_page(&db, &session, None, 20).await.unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(
        page.records
            .iter()
            .flat_map(|row| row.tools.values())
            .filter(|reference| reference.kind == "chapter_analysis")
            .map(|reference| &reference.id)
            .collect::<std::collections::BTreeSet<_>>()
            .len(),
        if fail_second { 1 } else { 2 },
    );
}

#[tokio::test]
async fn an_existing_subagent_receives_follow_up_with_its_original_context() {
    let server = Fixture::raw(move |index, _, body| {
        let messages = body["messages"].as_array().unwrap();
        let context = body["messages"].to_string();
        let can_delegate = body["tools"]
            .as_array()
            .is_some_and(|tools| tools.iter().any(|tool| tool["function"]["name"] == "task"));
        let call = if index == 0 {
            Some((
                "task",
                json!({"description":"查找角色","prompt":"original-child-brief","tools":[]}),
            ))
        } else if can_delegate
            && context.contains("first-child-report")
            && !context.contains("follow-up-brief")
        {
            let target = messages
                .iter()
                .filter(|message| message["role"] == "tool")
                .find_map(|message| {
                    message["content"]
                        .as_str()?
                        .strip_prefix("Started subagent `")?
                        .split_once('`')
                        .map(|(id, _)| id)
                });
            target.map(|target| ("message", json!({"agent":target,"text":"follow-up-brief"})))
        } else {
            None
        };
        let (delta, tool) = match call {
            Some((name, args)) => (
                json!({"role":"assistant","tool_calls":[
                    {"index":0,"id":format!("native-{index}"),"type":"function",
                     "function":{"name":name,"arguments":args.to_string()}}
                ]}),
                true,
            ),
            None if can_delegate => (json!({"role":"assistant","content":"root-summary"}), false),
            None if context.contains("follow-up-brief") => {
                assert!(
                    context.contains("original-child-brief")
                        && context.contains("first-child-report")
                );
                (
                    json!({"role":"assistant","content":"second-child-report"}),
                    false,
                )
            }
            None => (
                json!({"role":"assistant","content":"first-child-report"}),
                false,
            ),
        };
        (200, "text/event-stream", sse(index, delta, tool))
    });
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let session = session(&db).await;
    let lease = start(&db, &session, WorkspaceAction::Auto, message("查找再复核")).await;
    tokio::time::timeout(
        std::time::Duration::from_secs(8),
        run_assistant(
            tool_context(root.path(), &db, &lease),
            model(&server.endpoint),
            None,
            None,
        ),
    )
    .await
    .unwrap()
    .unwrap();
    let history = ai::history_page(&db, &session, None, 20).await.unwrap();
    let children: Vec<_> = saved_subagents(&history).collect();
    assert_eq!(children.len(), 1);
    assert!(
        children[0].text().contains("first-child-report")
            && children[0].text().contains("second-child-report")
    );
}

#[tokio::test]
async fn a_batch_of_nine_delegations_starts_eight_children() {
    let server = Fixture::raw(move |index, _, _| {
        let delta = if index == 0 {
            let calls: Vec<_> = (0..9).map(|i| {
                        let args = json!({"description":format!("task {i}"), "prompt":"return your report", "tools":[]});
                        json!({"index":i, "id":format!("task-{i}"), "type":"function",
                            "function":{"name":"task", "arguments":args.to_string()}})
                    }).collect();
            json!({"tool_calls":calls})
        } else {
            json!({"content":"done"})
        };
        (200, "text/event-stream", sse(index, delta, index == 0))
    });
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let session = session(&db).await;
    let lease = start(
        &db,
        &session,
        WorkspaceAction::Auto,
        message("分派九项任务"),
    )
    .await;
    tokio::time::timeout(
        Duration::from_secs(20),
        run_assistant(
            tool_context(root.path(), &db, &lease),
            model(&server.endpoint),
            None,
            None,
        ),
    )
    .await
    .unwrap()
    .unwrap();
    let history = ai::history_page(&db, &session, None, 20).await.unwrap();
    let page = ai::protocol::page(&db, history).await.unwrap();
    assert_eq!(
        page.records
            .iter()
            .flat_map(|record| &record.subagents)
            .count(),
        8
    );
}

#[tokio::test]
async fn recursive_tasks_keep_their_actual_parent_in_ag_ui() {
    let server = Fixture::raw(move |index, _, body| {
        let messages = body["messages"].as_array().unwrap();
        let task = if index == 0 {
            Some(json!({"description":"中间任务","prompt":"middle-delegation-brief","peers":true}))
        } else if messages.iter().any(|message| {
            message["role"] == "user"
                && message["content"]
                    .as_str()
                    .is_some_and(|text| text.contains("middle-delegation-brief"))
        }) && !messages.iter().any(|message| message["role"] == "tool")
        {
            Some(json!({"description":"末级任务","prompt":"leaf-delegation-brief","tools":[]}))
        } else {
            None
        };
        let tool = task.is_some();
        let delta = task.map_or_else(
            || json!({"role":"assistant","content":"报告已完成"}),
            |args| {
                json!({"role":"assistant","tool_calls":[
                    {"index":0,"id":format!("nested-{index}"),"type":"function",
                     "function":{"name":"task","arguments":args.to_string()}}
                ]})
            },
        );
        (200, "text/event-stream", sse(index, delta, tool))
    });
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let session = session(&db).await;
    let lease = start(
        &db,
        &session,
        WorkspaceAction::Auto,
        message("执行递归委派"),
    )
    .await;
    tokio::time::timeout(
        std::time::Duration::from_secs(8),
        run_assistant(
            tool_context(root.path(), &db, &lease),
            model(&server.endpoint),
            None,
            None,
        ),
    )
    .await
    .unwrap()
    .unwrap();
    finish(&db, &lease, RunStatus::Succeeded).await;
    let page = ai::protocol::page(
        &db,
        ai::history_page(&db, &session, None, 20).await.unwrap(),
    )
    .await
    .unwrap();
    let children: Vec<_> = page
        .records
        .iter()
        .flat_map(|record| &record.subagents)
        .collect();
    assert_eq!(children.len(), 2);
    assert!(children[0].parent.is_none());
    assert_eq!(children[1].parent.as_deref(), Some(children[0].id.as_str()));
    let events = ai::protocol::restore(&page).unwrap();
    assert!(
        events
            .iter()
            .any(|event| event["type"] == "SUBAGENT_STARTED"
                && event["subagentRunId"] == children[1].id
                && event["parentMessageId"] == format!("{}:reply", children[0].id))
    );
    assert!(
        events
            .iter()
            .any(|event| event["type"] == "TOOL_CALL_RESULT"
                && event["toolCallId"] == children[1].id
                && event["subagentRunId"] == children[0].id)
    );
    let reply = page.records.iter().find(|record| record.forkable).unwrap();
    let fork = ai::ecs::fork(&db, &session, &reply.id).await.unwrap();
    let inherited = ai::protocol::page(
        &db,
        ai::history_page(&db, &fork.id, None, 20).await.unwrap(),
    )
    .await
    .unwrap();
    assert!(inherited.run.is_none());
    let events = ai::protocol::restore(&inherited).unwrap();
    let kinds: Vec<_> = events
        .iter()
        .map(|event| event["type"].as_str().unwrap())
        .collect();
    assert_eq!(
        kinds,
        [
            "RUN_STARTED",
            "SUBAGENT_STARTED",
            "SUBAGENT_FINISHED",
            "SUBAGENT_STARTED",
            "SUBAGENT_FINISHED",
            "MESSAGES_SNAPSHOT",
            "STATE_SNAPSHOT",
            "RUN_FINISHED",
        ]
    );
    assert_eq!(events[0]["runId"], events.last().unwrap()["runId"]);
}

#[tokio::test]
async fn fork_uses_the_selected_reply_boundary_in_native_and_project_history() {
    let server = Fixture::raw(move |index, _, body| {
        if index == 2 {
            let messages = body["messages"].to_string();
            assert!(messages.contains("first-source-turn"));
            assert!(!messages.contains("later-source-turn"));
            assert!(messages.contains("branch-turn"));
        }
        (
            200,
            "text/event-stream",
            sse(
                index,
                json!({"content": format!("actual reply {index}")}),
                false,
            ),
        )
    });
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let source = session(&db).await;
    let first = start(
        &db,
        &source,
        WorkspaceAction::Auto,
        message("first-source-turn"),
    )
    .await;
    run_assistant(
        tool_context(root.path(), &db, &first),
        model(&server.endpoint),
        None,
        None,
    )
    .await
    .unwrap();
    finish(&db, &first, RunStatus::Succeeded).await;
    let chosen = ai::history_page(&db, &source, None, 20)
        .await
        .unwrap()
        .messages
        .into_iter()
        .find(|row| row.role == "assistant")
        .unwrap();
    let later = start(
        &db,
        &source,
        WorkspaceAction::Auto,
        message("later-source-turn"),
    )
    .await;
    run_assistant(
        tool_context(root.path(), &db, &later),
        model(&server.endpoint),
        None,
        None,
    )
    .await
    .unwrap();
    finish(&db, &later, RunStatus::Succeeded).await;
    use sea_orm::{ConnectionTrait, DbBackend, Statement};
    db.execute_raw(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO rig_session_storage(session_id,is_log,name,bytes) VALUES (?,0,'blobs/later',X'01')",
                [source.clone().into()],
            )).await.unwrap();
    let branch = ai::ecs::fork(&db, &source, &chosen.id).await.unwrap();
    assert!(
        db.query_one_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT 1 FROM rig_session_storage WHERE session_id = ? AND name = 'blobs/later'",
            [branch.id.clone().into()],
        ))
        .await
        .unwrap()
        .is_none()
    );
    assert_ne!(branch.id, source);
    let history = ai::history_page(&db, &branch.id, None, 20).await.unwrap();
    assert_eq!(history.messages.len(), 2);
    assert!(
        history
            .messages
            .iter()
            .all(|row| row.run_id.is_none() && row.id != chosen.id)
    );
    let next = start(
        &db,
        &branch.id,
        WorkspaceAction::Auto,
        message("branch-turn"),
    )
    .await;
    run_assistant(
        tool_context(root.path(), &db, &next),
        model(&server.endpoint),
        None,
        None,
    )
    .await
    .unwrap();
    finish(&db, &next, RunStatus::Succeeded).await;
    let inherited = history
        .messages
        .iter()
        .find(|message| message.role == "assistant")
        .unwrap();
    let refork = ai::ecs::fork(&db, &branch.id, &inherited.id).await.unwrap();
    let inherited_history = ai::history_page(&db, &refork.id, None, 20).await.unwrap();
    assert_eq!(inherited_history.messages.len(), 2);
    let probe = Fixture::raw(|index, _, body| {
        let messages = body["messages"].to_string();
        assert!(messages.contains("first-source-turn") && messages.contains("refork-prompt"));
        assert!(!messages.contains("later-source-turn") && !messages.contains("branch-turn"));
        (
            200,
            "text/event-stream",
            sse(index, json!({"content":"done"}), false),
        )
    });
    let next = start(
        &db,
        &refork.id,
        WorkspaceAction::Auto,
        message("refork-prompt"),
    )
    .await;
    run_assistant(
        tool_context(root.path(), &db, &next),
        model(&probe.endpoint),
        None,
        None,
    )
    .await
    .unwrap();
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
            audition: None,
            selection: Some(target.clone()),
        },
    )
    .await;
    run_assistant(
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
async fn model_plan_updates_reach_the_session_and_survive_a_later_reply() {
    let server = Fixture::raw(|index, _, body| {
        let first = index == 0;
        let reply = if first {
            assert!(
                body["tools"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|tool| tool["function"]["name"] == "update_plan")
            );
            let args = json!({"items":[{"id":"chapter","text":"核对章节","status":"active"}]});
            json!({"role":"assistant","tool_calls":[{"index":0,"id":"planning","type":"function","function":{"name":"update_plan","arguments":args.to_string()}}]})
        } else {
            json!({"role":"assistant","content":"已记录计划。"})
        };
        (200, "text/event-stream", sse(index, reply, first))
    });
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let session = session(&db).await;
    let lease = start(&db, &session, WorkspaceAction::Auto, message("拟定计划")).await;
    run_assistant(
        tool_context(root.path(), &db, &lease),
        model(&server.endpoint),
        None,
        None,
    )
    .await
    .unwrap();
    let page = ai::history_page(&db, &session, None, 1).await.unwrap();
    assert_eq!(page.plan[0].id, "chapter");
    assert!(matches!(page.plan[0].status, ai::plan::PlanStatus::Active));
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
    let outcome = run_assistant(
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
    let messages = events
        .iter()
        .find(|event| event["type"] == "MESSAGES_SNAPSHOT")
        .unwrap()["messages"]
        .as_array()
        .unwrap();
    let call = messages
        .iter()
        .flat_map(|record| record["toolCalls"].as_array().into_iter().flatten())
        .find(|call| call["function"]["name"] == "request_input")
        .unwrap();
    assert!(
        messages
            .iter()
            .any(|message| message["role"] == "tool" && message["toolCallId"] == call["id"])
    );
    assert_eq!(events.last().unwrap()["outcome"]["type"], "interrupt");
    assert!(ai::protocol::update(&native, &native).unwrap().is_empty());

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
                audition: None,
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
    run_assistant(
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
            run_assistant(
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
                    json!({"content":"first-inspecting","tool_calls":[{"index":0,"id":"child-directory","type":"function",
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
        run_assistant(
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
    let history = ai::history_page(&db, &session, None, 20).await.unwrap();
    let page = ai::protocol::page(&db, history.clone()).await.unwrap();
    let children: Vec<_> = saved_subagents(&history).collect();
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
    let timing = first
        .timing
        .as_ref()
        .expect("the host records delegation time");
    assert!(
        timing
            .completed_at_ms
            .as_ref()
            .is_some_and(|end| end >= &timing.started_at_ms)
    );
    assert_eq!(second.state, ToolState::Failed);
    assert!(
        second
            .timing
            .as_ref()
            .and_then(|timing| timing.completed_at_ms.as_ref())
            .is_some()
    );
    let transcript: Vec<_> = first
        .entries
        .iter()
        .filter(|entry| {
            !matches!(
                entry,
                crate::ai::messages::SubagentEntry::ModelBoundary { .. }
            )
        })
        .collect();
    assert!(
        matches!(
            &transcript[..],
            [crate::ai::messages::SubagentEntry::Text { text }, crate::ai::messages::SubagentEntry::Tool { name, .. }, crate::ai::messages::SubagentEntry::Text { text: report }]
                if text == "first-inspecting" && name == "directory" && report == "first-report"
        ),
        "{:?}",
        first.entries
    );
    let read = first.tool_call_ids().next().unwrap().to_owned();
    assert_eq!(first.tool_call_ids().count(), 1);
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
    let snapshot = events
        .iter()
        .find(|event| event["type"] == "MESSAGES_SNAPSHOT")
        .unwrap()["messages"]
        .as_array()
        .unwrap();
    assert!(snapshot.iter().any(|message| message["role"] == "tool"
        && message["subagentRunId"] == first.id
        && message["toolCallId"] == read));
    assert!(snapshot.iter().any(|message| message["role"] == "assistant"
        && message["subagentRunId"] == first.id
        && message["content"] == "first-report"));
    assert!(
                events
                    .iter()
                    .any(|event| event["type"] == "SUBAGENT_FINISHED"
                        && event["subagentRunId"] == first.id)
            );
    assert!(
        events
            .iter()
            .any(|event| event["type"] == "SUBAGENT_ERROR" && event["subagentRunId"] == second.id)
    );
}

async fn compact_lease(db: &DatabaseConnection, session: &str) -> Lease {
    start_with_context(
        db,
        session,
        Trigger::Compact,
        WorkspaceContext {
            action: WorkspaceAction::Compact,
            chapter_id: None,
            analysis_base_revision: None,
            audition: None,
            selection: None,
        },
    )
    .await
}

#[tokio::test]
async fn compaction_charges_the_lease_without_opening_an_assistant_message() {
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let session = session(&db).await;
    let lease = compact_lease(&db, &session).await;
    let policy = compaction::Compaction {
        db: db.clone(),
        lease: lease.clone(),
        token: tokio_util::sync::CancellationToken::new(),
    };
    let request = rig_core::completion::CompletionRequest::new("compact");
    let bytes = serde_json::to_vec(&request).unwrap();
    assert!(
        policy
            .before_request(&request, &bytes)
            .await
            .unwrap()
            .is_some()
    );
    let page = ai::history_page(&db, &session, None, 20).await.unwrap();
    assert_eq!(page.session.budget.requests, 1);
    assert_eq!(page.session.budget.input_bytes as usize, bytes.len());
    assert!(page.messages.is_empty());
    assert!(page.session.context_compaction_run_id.is_none());
    finish(&db, &lease, RunStatus::Failed).await;
    assert!(policy.before_request(&request, &bytes).await.is_err());
    let page = ai::history_page(&db, &session, None, 20).await.unwrap();
    assert_eq!(page.session.budget.requests, 1);
    assert!(page.session.context_compaction_run_id.is_none());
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
    let lease = compact_lease(&db, &session).await;
    tokio::time::timeout(
        Duration::from_secs(8),
        run_assistant(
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
