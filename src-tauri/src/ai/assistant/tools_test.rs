use super::*;
use crate::{
    ai::{
        dispatch::{ECS_CALL, EcsCall},
        output::Output,
        test_support::request,
    },
    database::entity::{analysis_input, analysis_version},
    llm::test_support::{Fixture, configured},
    novel_import::splitting::{
        store,
        test_support::{fixture_saved, tool_context},
    },
    project::test_support::fixture,
};
use sea_orm::{PaginatorTrait, sea_query::Expr};
use std::{path::Path, time::Duration};
use tokio::sync::Notify;

#[tokio::test]
async fn project_assistant_publishes_unadopted_candidates_with_original_optional_arguments() {
    for (name, args) in [
        (
            "finish_splitting",
            json!({"plan":{"kind":"rules","rules":crate::project::detection::builtin()}}),
        ),
        (
            "finish_splitting",
            json!({"plan":{"kind":"boundaries","corrections":[{"sourceId":"source","line":0,"include":true}]}}),
        ),
    ] {
        let (root, db, state, lease) = fixture_saved().await;
        let tools = tool_context(root.path(), &db, &lease);
        tools
            .dispatch
            .begin("assistant", "call", name, args.clone())
            .await
            .unwrap();
        let output = tools.run_tool(name, args.clone()).await.unwrap();
        let output = output.as_json().unwrap();
        assert_ne!(output["ok"], false, "{output}");
        let id = output["proposal_id"].as_str().unwrap();
        let candidate = store::query(&db, id).await.unwrap();
        assert_eq!(candidate.status, store::ProposalStatus::Pending);
        let after = project::store::read(&db, root.path(), "project")
            .await
            .unwrap();
        assert_eq!(
            after.document.project.revision,
            state.document.project.revision
        );
        let page = ai::history_page(&db, lease.session_id(), None, 20)
            .await
            .unwrap();
        assert_eq!(page.session.budget.tool_calls, 1);
        let fact = page
            .messages
            .iter()
            .flat_map(|m| m.parts.parts())
            .find_map(|p| {
                if let ai::messages::MessagePart::Tool { input, .. } = p {
                    Some(input)
                } else {
                    None
                }
            })
            .unwrap();
        assert_eq!(fact, &args);
    }
}
#[tokio::test]
async fn casting_catalog_preload_runs_off_thread_without_holding_sqlite_writer() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let (root, db, _, lease) = fixture_saved().await;
    let mut tools = tool_context(root.path(), &db, &lease);
    let worker_db = db.clone();
    let async_thread = std::thread::current().id();
    let off_thread = Arc::new(AtomicBool::new(false));
    let observed = off_thread.clone();
    tools.catalog = Some(Arc::new(move || {
        observed.store(
            std::thread::current().id() != async_thread,
            Ordering::SeqCst,
        );
        // A separate write would time out if acceptance already held the writer.
        let write = tauri::async_runtime::block_on(tokio::time::timeout(
            std::time::Duration::from_secs(1),
            crate::database::entity::project::Entity::update_many()
                .col_expr(
                    crate::database::entity::project::Column::UpdatedAt,
                    Expr::col(crate::database::entity::project::Column::UpdatedAt),
                )
                .exec(&worker_db),
        ));
        match write {
            Ok(Ok(_)) => Ok(crate::voice_binding::CatalogSnapshot {
                library: vec![],
                presets: vec![],
            }),
            _ => Err(crate::voice_binding::BindingError::ReadFailed),
        }
    }));
    let output = ai::output::Output::new(db.clone(), lease.clone());
    output.start(1).await.unwrap();
    tools
        .dispatch
        .begin(
            &output.id().await.unwrap(),
            "cast",
            "cast_voices",
            json!({}),
        )
        .await
        .unwrap();
    let accepted = tools.run_tool("cast_voices", json!({})).await.unwrap();
    assert_eq!(
        accepted.as_json().unwrap()["error"],
        "configuration_unavailable"
    );
    assert!(
        crate::database::entity::casting_input::Entity::find_by_id(lease.run_id())
            .one(&db)
            .await
            .unwrap()
            .is_some()
    );
    assert!(off_thread.load(Ordering::SeqCst));
    let page = ai::history_page(&db, lease.session_id(), None, 20)
        .await
        .unwrap();
    assert_eq!(page.session.budget.tool_calls, 1);
}

async fn session(db: &DatabaseConnection) -> ai::SessionInfo {
    ai::create_session(
        db,
        ai::CreateSession {
            id: uuid::Uuid::new_v4().to_string(),
            project_id: "project".into(),
            title: "project".into(),
        },
    )
    .await
    .unwrap()
}

async fn shortcut(db: &DatabaseConnection) -> ai::StartRun {
    let mut req = request(&session(db).await);
    req.workspace_context = Some(ai::WorkspaceContext {
        action: ai::WorkspaceAction::Analyze,
        chapter_id: Some("chapter".into()),
        analysis_base_revision: None,
        audition: None,
        selection: None,
    });
    req
}

async fn assistant(db: &DatabaseConnection, root: &Path, endpoint: &str) -> WorkspaceTools {
    let session = session(db).await;
    let (_settings, llm, selection, revision) = configured(endpoint);
    let connection = llm.acquire_for_run(&selection).unwrap();
    let mut req = request(&session);
    req.configuration.selection = selection;
    req.configuration.revision = revision;
    req.workspace_context = Some(ai::WorkspaceContext {
        action: ai::WorkspaceAction::Auto,
        chapter_id: Some("chapter".into()),
        analysis_base_revision: None,
        audition: None,
        selection: None,
    });
    let run = ai::start_run(db, req, None).await.unwrap();
    assert_eq!(
        run.workspace_context.unwrap().analysis_base_revision,
        Some(0)
    );
    let lease = ai::runs::claim(db, &run.id, &uuid::Uuid::new_v4().to_string())
        .await
        .unwrap()
        .unwrap();
    let mut tools = tool_context(root, db, &lease);
    let mut model = connection.model.clone();
    model.context_window = Some(16_384);
    tools.model = Some(ai::tasks::Model {
        client: crate::llm::configured_model(&connection, None, None).unwrap(),
        generation: crate::chapter_analysis::Generation {
            model,
            completion_options: connection.completion_options_with(None).unwrap(),
        },
    });
    Output::new(db.clone(), lease).start(1).await.unwrap();
    tools
}

async fn analyze(tools: &WorkspaceTools, position: &str, delegated: bool) -> Value {
    invoke_analysis(
        tools,
        position,
        delegated,
        "analyze_chapter",
        json!({"chapter_id":"chapter"}),
    )
    .await
}

async fn invoke_analysis(
    tools: &WorkspaceTools,
    position: &str,
    delegated: bool,
    name: &str,
    args: Value,
) -> Value {
    let mut tools = tools.clone();
    tools.dispatch = tools.dispatch.for_conversation();
    let output = Output::resume(tools.db.clone(), tools.lease.clone())
        .await
        .unwrap();

    ECS_CALL
        .scope(
            EcsCall {
                position: position.into(),
                delegated,
            },
            async {
                if let Some((value, _)) = tools
                    .dispatch
                    .begin_or_replay(&output.id().await.unwrap(), position, name, args.clone())
                    .await
                    .unwrap()
                {
                    return value;
                }
                tools
                    .run_tool(name, args)
                    .await
                    .unwrap()
                    .as_json()
                    .unwrap()
                    .clone()
            },
        )
        .await
}

#[tokio::test]
async fn direct_admission_excludes_delegated_analysis_across_roots() {
    overlapping_chapter(false).await;
}

#[tokio::test]
async fn delegated_admission_excludes_direct_analysis_across_roots() {
    overlapping_chapter(true).await;
}

#[tokio::test]
async fn native_analysis_reserves_the_chapter_from_queue_through_cancellation() {
    let (root, db, book) = fixture().await;
    project::store::save(&db, root.path(), &book, None)
        .await
        .unwrap();
    let a = shortcut(&db).await;
    let b = shortcut(&db).await;
    let (first, second) = tokio::join!(
        ai::start_run(&db, a.clone(), None),
        ai::start_run(&db, b.clone(), None),
    );
    let (winner, pending) = match (first, second) {
        (Ok(run), Err(ai::AiError::Conflict)) => (run, b),
        (Err(ai::AiError::Conflict), Ok(run)) => (run, a),
        results => panic!("expected exactly one admission: {results:?}"),
    };

    let lease = ai::runs::claim(&db, &winner.id, &uuid::Uuid::new_v4().to_string())
        .await
        .unwrap()
        .unwrap();
    let cancelled = ai::runs::cancel(&db, &winner.id).await.unwrap();
    assert_eq!(cancelled.status, ai::RunStatus::Cancelling);
    assert_eq!(
        ai::start_run(&db, pending.clone(), None).await.unwrap_err(),
        ai::AiError::Conflict
    );
    ai::runs::finish(
        &db,
        &lease,
        ai::RunStatus::Cancelled,
        Some(ai::RunFailure::Cancelled),
    )
    .await
    .unwrap();
    ai::start_run(&db, pending, None).await.unwrap();
}

async fn overlapping_chapter(delegated_first: bool) {
    let (root, db, book) = fixture().await;
    project::store::save(&db, root.path(), &book, None)
        .await
        .unwrap();
    let started = Arc::new(Notify::new());
    let observed = started.clone();
    let (release, gate) = std::sync::mpsc::channel();
    let provider = Fixture::new(move |index, _, body| {
        if index == 0 {
            observed.notify_one();
            gate.recv_timeout(Duration::from_secs(20)).unwrap();
        }
        (200, crate::chapter_analysis::fixture_response(body, index))
    });
    let other_provider =
        Fixture::new(|_, _, _| (401, json!({"error":{"message":"unexpected request"}})));
    let first = assistant(&db, root.path(), &provider.endpoint).await;
    let second = assistant(&db, root.path(), &other_provider.endpoint).await;
    let native = shortcut(&db).await;

    let competing = async {
        tokio::time::timeout(Duration::from_secs(15), started.notified())
            .await
            .unwrap();
        assert_eq!(
            analyze(&first, "same-root", !delegated_first).await["error"],
            "conflict"
        );
        for delegated in [!delegated_first, delegated_first] {
            let position = if delegated { "child" } else { "direct" };
            assert_eq!(
                analyze(&second, position, delegated).await["error"],
                "conflict"
            );
        }
        assert_eq!(
            ai::start_run(&db, native.clone(), None).await.unwrap_err(),
            ai::AiError::Conflict
        );
        let frozen = analysis_input::Entity::find()
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        let parent = ai_run::Entity::find_by_id(first.lease.run_id())
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(frozen.content["configuration"], parent.configuration);
        release.send(()).unwrap();
    };
    let (published, ()) = tokio::join!(analyze(&first, "accepted", delegated_first), competing);
    assert_eq!(published["kind"], "chapter_analysis", "{published}");
    let replay = if delegated_first {
        "another-child"
    } else {
        "accepted"
    };
    assert_eq!(analyze(&first, replay, delegated_first).await, published);
    ai::runs::finish(&db, &first.lease, ai::RunStatus::Succeeded, None)
        .await
        .unwrap();

    // No competing admission remains, but this root still holds revision zero.
    for delegated in [false, true] {
        let position = if delegated {
            "stale-child"
        } else {
            "stale-direct"
        };
        assert_eq!(
            analyze(&second, position, delegated).await["error"],
            "conflict"
        );
    }
    assert_eq!(
        analysis_version::Entity::find().count(&db).await.unwrap(),
        1
    );
    assert_eq!(analysis_input::Entity::find().count(&db).await.unwrap(), 1);
    let next = ai::start_run(&db, native.clone(), None).await.unwrap();
    assert_eq!(ai::start_run(&db, native, None).await.unwrap().id, next.id);
}
#[tokio::test]
async fn one_assistant_tool_handles_a_fixed_list_and_reuses_per_chapter_receipts() {
    use crate::database::entity::{ai_session, analysis_job};
    let (root, db, mut book) = fixture().await;
    let start = book.document.project.sources[0]
        .text
        .find("第二章")
        .unwrap() as u32;
    let mut second = book.document.project.chapters[0].clone();
    book.document.project.chapters[0].end = start;
    second.start = start;
    second.id = "second".into();
    book.document.project.chapters.push(second);
    project::store::save(&db, root.path(), &book, None)
        .await
        .unwrap();
    let server = Fixture::new(|index, _, body| {
        (200, crate::chapter_analysis::fixture_response(body, index))
    });
    let tools = assistant(&db, root.path(), &server.endpoint).await;
    let invalid = invoke_analysis(
        &tools,
        "duplicate",
        false,
        "analyze_chapters",
        json!({"chapter_ids":["chapter","chapter"]}),
    )
    .await;
    assert_eq!(invalid["error"], "invalid_arguments");
    let nested = invoke_analysis(
        &tools,
        "nested-list",
        true,
        "analyze_chapters",
        json!({"chapter_ids":["chapter","second"]}),
    )
    .await;
    assert_eq!(nested["error"], "invalid_arguments");
    assert_eq!(analysis_job::Entity::find().count(&db).await.unwrap(), 0);
    let value = invoke_analysis(
        &tools,
        "many",
        false,
        "analyze_chapters",
        json!({"chapter_ids":["chapter","missing","second"]}),
    )
    .await;
    let replies = value["chapters"].as_array().unwrap();
    assert_eq!(replies[0]["result"]["kind"], "chapter_analysis", "{value}");
    assert!(replies[1]["error"].is_string());
    assert_eq!(replies[2]["result"]["kind"], "chapter_analysis");
    assert_ne!(replies[0]["result"]["id"], replies[2]["result"]["id"]);
    assert_eq!(
        analyze(&tools, "same-chapter", false).await,
        replies[0]["result"]
    );
    assert_eq!(analysis_job::Entity::find().count(&db).await.unwrap(), 2);
    assert_eq!(
        analysis_version::Entity::find().count(&db).await.unwrap(),
        2
    );
    assert_eq!(ai_session::Entity::find().count(&db).await.unwrap(), 1);
    assert_eq!(ai_run::Entity::find().count(&db).await.unwrap(), 1);

    // Simulate two failures after the same partial success. Both retries must
    // reuse the published chapters, including the one outside the open chapter.
    let mut owner = tools;
    for attempt in ["retry-one", "retry-two"] {
        let failed = ai::runs::finish(
            &db,
            &owner.lease,
            ai::RunStatus::Failed,
            Some(ai::RunFailure::Unknown),
        )
        .await
        .unwrap();
        let page = ai::history_page(&db, &failed.session_id, None, 20)
            .await
            .unwrap();
        let mut req = request(&page.session);
        req.configuration = failed.configuration;
        req.trigger = ai::Trigger::Retry { run_id: failed.id };
        let run = ai::start_run(&db, req, None).await.unwrap();
        let lease = ai::runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let mut retry = tool_context(root.path(), &db, &lease);
        Output::new(db.clone(), lease).start(1).await.unwrap();
        retry.model = owner.model.take();
        let replay = invoke_analysis(
            &retry,
            attempt,
            false,
            "analyze_chapters",
            json!({"chapter_ids":["chapter","second"]}),
        )
        .await;
        assert_eq!(replay["chapters"][0], replies[0], "{replay}");
        assert_eq!(replay["chapters"][1], replies[2], "{replay}");
        assert_eq!(
            analysis_version::Entity::find().count(&db).await.unwrap(),
            2
        );
        owner = retry;
    }
}

#[tokio::test]
async fn dropping_a_tool_waiter_drains_the_request_and_fences_publication() {
    use crate::database::entity::analysis_job;
    let (root, db, book) = fixture().await;
    crate::project::store::save(&db, root.path(), &book, None)
        .await
        .unwrap();
    let started = std::sync::Arc::new(Notify::new());
    let signalled = started.clone();
    let (release, waiting) = std::sync::mpsc::channel();
    let server = Fixture::new(move |index, _, body| {
        signalled.notify_one();
        let _ = waiting.recv_timeout(Duration::from_secs(15));
        (200, crate::chapter_analysis::fixture_response(body, index))
    });
    let tools = assistant(&db, root.path(), &server.endpoint).await;
    let waiter = tokio::spawn(async move { analyze(&tools, "dropped", false).await });
    tokio::time::timeout(Duration::from_secs(10), started.notified())
        .await
        .unwrap();
    waiter.abort();
    assert!(waiter.await.unwrap_err().is_cancelled());
    let wait_for = |terminal: bool| {
        let db = &db;
        async move {
            tokio::time::timeout(Duration::from_secs(10), async {
                loop {
                    let row = analysis_job::Entity::find().one(db).await.unwrap().unwrap();
                    if row.status == "cancelled" || (!terminal && row.status == "cancelling") {
                        assert!(row.result.is_none());
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
        }
    };
    wait_for(false).await;
    let _ = release.send(());
    wait_for(true).await;
    assert_eq!(
        analysis_version::Entity::find().count(&db).await.unwrap(),
        0
    );
}

#[tokio::test]
async fn set_narration_style_persists_clears_and_exposes_in_read_analysis() {
    let (root, db, _state, lease) = fixture_saved().await;
    let tools = tool_context(root.path(), &db, &lease);
    let set_args = json!({"chapter_id": "chapter", "edits": [{"line": 0, "style": "anger"}]});
    tools
        .dispatch
        .begin(
            "assistant",
            "call-1",
            "set_narration_style",
            set_args.clone(),
        )
        .await
        .unwrap();
    let set_output = tools
        .run_tool("set_narration_style", set_args.clone())
        .await
        .unwrap();
    let set_reply = set_output.as_json().unwrap();
    assert_eq!(set_reply["redo"], "no_adopted_audio", "{set_reply}");
    assert_eq!(set_reply["overrides"].as_array().unwrap().len(), 1);
    assert_eq!(set_reply["overrides"][0]["cue"], "anger");
    tools
        .dispatch
        .complete(
            "call-1",
            "set_narration_style",
            &set_args,
            set_reply.clone(),
            false,
        )
        .await
        .unwrap();

    let read_args = json!({"chapter_id": "chapter", "page": 0});
    tools
        .dispatch
        .begin("assistant", "call-2", "read_analysis", read_args.clone())
        .await
        .unwrap();
    let read_output = tools
        .run_tool("read_analysis", read_args.clone())
        .await
        .unwrap();
    let inspected = read_output.as_json().unwrap();
    assert_eq!(inspected["style_overrides"].as_array().unwrap().len(), 1);
    assert_eq!(inspected["style_overrides"][0]["cue"], "anger");
    tools
        .dispatch
        .complete(
            "call-2",
            "read_analysis",
            &read_args,
            inspected.clone(),
            false,
        )
        .await
        .unwrap();

    let clear_args = json!({"chapter_id": "chapter", "edits": [{"line": 0, "style": "auto"}]});
    tools
        .dispatch
        .begin(
            "assistant",
            "call-3",
            "set_narration_style",
            clear_args.clone(),
        )
        .await
        .unwrap();
    let clear_output = tools
        .run_tool("set_narration_style", clear_args)
        .await
        .unwrap();
    let cleared = clear_output.as_json().unwrap();
    assert!(cleared["overrides"].as_array().unwrap().is_empty());
}
