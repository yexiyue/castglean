//! Native assistant SSE, isolated casting completion, publication and error continuation.
use super::*;
use crate::{
    ai::messages::{MessagePart, ToolState},
    database::entity::{casting_input, casting_suggestion},
    voice_binding::CatalogSnapshot,
};
use serde_json::{Value, json};

const REQUIREMENTS: &str = "只为旁白配音，保留原音色。frozen-casting-requirements";

fn casting_request() -> Vec<u8> {
    let chunk = json!({"id":"parent","object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"casting-call","type":"function","function":{"name":"cast_voices","arguments":json!({"requirements":REQUIREMENTS}).to_string()}}]},"finish_reason":null}]});
    let end = json!({"id":"parent","object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]});
    format!("data: {chunk}\n\ndata: {end}\n\ndata: [DONE]\n\n").into_bytes()
}

fn finish_response() -> Value {
    json!({
        "id":"child", "object":"chat.completion", "model":"test",
        "choices":[{"index":0,"message":{"role":"assistant","content":"我已核对旁白的音色。","tool_calls":[{
            "id":"casting-call","type":"function","function":{"name":"finish_casting","arguments":json!({
                "targets":[{"target":"narrator","profile":"清晰自然的旁白",
                    "voiceCandidates":[{"voice":{"kind":"library","id":"voice-a"},"reason":"原目录中明确描述的旁白音色"}]}]
            }).to_string()}
        }]},"finish_reason":"tool_calls"}]
    })
}

async fn casting_runtime(fail_child: bool) {
    let requests = Arc::new(Mutex::new(Vec::<Value>::new()));
    let observed = requests.clone();
    // Keep assertions outside the fixture thread so a failed protocol expectation
    // reports normally instead of panicking again in Fixture::drop.
    let server = Fixture::raw(move |index, _, body| {
        observed.lock().unwrap().push(body.clone());
        if index == 0 {
            (200, "text/event-stream", casting_request())
        } else if fail_child && index == 1 {
            (
                401,
                "application/json",
                serde_json::to_vec(&json!({"error":{"message":"synthetic child failure"}}))
                    .unwrap(),
            )
        } else if index == 2 {
            (200, "text/event-stream", response("已处理选角请求。"))
        } else {
            crate::llm::test_support::completion_response(200, body, finish_response())
        }
    });
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let (_config, llm, selection, revision) = configured(&server.endpoint);
    let session = ai::create_session(
        &db,
        CreateSession {
            id: uuid::Uuid::new_v4().to_string(),
            project_id: "project".into(),
            task_kind: "project_assistant".into(),
            chapter_id: None,
            title: "选角运行时回归".into(),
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
        workspace_context: Some(ai::WorkspaceContext {
            action: ai::WorkspaceAction::Auto,
            chapter_id: Some("chapter".into()),
            analysis_base_revision: None,
            selection: None,
        }),
        trigger: Trigger::Message {
            message: format!("请为旁白选角。{REQUIREMENTS}"),
        },
    };
    let original = ai::start_run(&db, request.clone(), None).await.unwrap();
    let catalog: CatalogSnapshot = serde_json::from_value(json!({
        "library":[{"id":"voice-a","name":"原音色","description":"清晰自然的旁白音色"}], "presets":[]
    })).unwrap();
    let catalog_reads = Arc::new(AtomicUsize::new(0));
    let reads = catalog_reads.clone();
    let provider: crate::voice_binding::CatalogProvider = Arc::new(move || {
        reads.fetch_add(1, Ordering::SeqCst);
        Ok(catalog.clone())
    });
    let runtime = Runtime::new(
        super::super::super::acquire_owner(root.path()).unwrap(),
        db.clone(),
        root.path().into(),
        llm,
        Some(provider),
    );
    super::super::super::setup(&db).await.unwrap();
    let mut queue = SqliteStorage::new(db.get_sqlite_connection_pool());
    runtime.dispatch(&mut queue).await.unwrap();
    let task = worker(runtime.clone(), queue.clone());
    let first = wait_terminal(&db, &original.id).await;
    wait_idle(&runtime).await;
    let frozen = casting_input::Entity::find_by_id(&original.id)
        .one(&db)
        .await
        .unwrap()
        .unwrap()
        .content;
    assert_eq!(frozen["instructions"], REQUIREMENTS);
    let terminal = first;
    // Stop the background worker before asserting the publication details.
    task.abort();
    let _ = task.await;
    assert_eq!(terminal.status, "succeeded", "{:?}", terminal.error);
    assert_eq!(catalog_reads.load(Ordering::SeqCst), 1);
    let suggestion = casting_suggestion::Entity::find_by_id(&terminal.id)
        .one(&db)
        .await
        .unwrap();
    if fail_child {
        assert!(suggestion.is_none());
    } else {
        assert_eq!(
            suggestion.unwrap().content["targets"][0]["voiceCandidates"][0]["voice"]["id"],
            "voice-a"
        );
    }
    runtime
        .handle(RunJob {
            run_id: original.id.clone(),
        })
        .await
        .unwrap();
    let wire = requests.lock().unwrap().clone();
    assert_eq!(wire.len(), 3);
    assert!(wire[1]["messages"].to_string().contains(REQUIREMENTS));
    assert!(!wire[1]["messages"].to_string().contains("cast_voices"));
    assert!(
        wire[2]["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|message| message["role"] == "tool"
                && message["content"].to_string().contains(if fail_child {
                    "configuration_unavailable"
                } else {
                    "casting_suggestion"
                }))
    );
    let page = ai::history_page(&db, &session.id, None, 100).await.unwrap();
    let completed = page
        .messages
        .iter()
        .find(|message| {
            message.role == "assistant" && message.run_id.as_deref() == Some(terminal.id.as_str())
        })
        .unwrap();
    assert_eq!(completed.status, "complete");
    let parts = completed.parts.parts();
    assert!(
        parts
            .iter()
            .any(|part| matches!(part, MessagePart::Text { text } if text == "已处理选角请求。"))
    );
    assert_eq!(parts.iter().any(|part|
        matches!(part, MessagePart::Result { reference } if reference.kind == "casting_suggestion" && reference.id == terminal.id)), !fail_child);
    assert!(parts.iter().any(
        |part| matches!(part, MessagePart::Tool { name, state, .. } if name == "cast_voices"
            && *state == if fail_child { ToolState::Failed } else { ToolState::Completed })
    ));
    assert_eq!(ai::active_tasks(&db).await.unwrap(), 0);
}

#[tokio::test]
async fn casting_tool_returns_the_published_suggestion() {
    casting_runtime(false).await;
}

#[tokio::test]
async fn casting_tool_returns_failure_and_allows_parent_to_answer() {
    casting_runtime(true).await;
}
