use super::*;

#[tokio::test]
async fn sqlite_worker_dispatches_saved_intent_and_duplicate_delivery_never_calls_model_twice() {
    let calls = Arc::new(AtomicUsize::new(0));
    let wire_bytes = Arc::new(AtomicUsize::new(0));
    let observed = calls.clone();
    let observed_bytes = wire_bytes.clone();
    let server = Fixture::raw(move |index, _, body| {
        observed.fetch_add(1, Ordering::SeqCst);
        observed_bytes.fetch_add(serde_json::to_vec(body).unwrap().len(), Ordering::SeqCst);
        let reply = if index == 0 {
            let first = serde_json::json!({"id":"test","object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"candidate-call","type":"function","function":{"name":"finish_splitting","arguments":serde_json::to_string(&serde_json::json!({"plan":{"kind":"rules","rules":crate::project::detection::builtin()}})).unwrap()}}]},"finish_reason":null}]});
            let end = serde_json::json!({"id":"test","object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]});
            format!("data: {first}\n\ndata: {end}\n\ndata: [DONE]\n\n").into_bytes()
        } else {
            response("完成检查")
        };
        (200, "text/event-stream", reply)
    });
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let (_llm_root, llm, selection, revision) = configured(&server.endpoint);
    let id = queued(
        &db,
        Configuration {
            reasoning: None,
            selection,
            revision,
        },
    )
    .await;
    assert_eq!(ai::active_tasks(&db).await.unwrap(), 1);
    crate::jobs::setup(&db).await.unwrap();
    let runtime = Runtime::new(
        crate::jobs::acquire_owner(root.path()).unwrap(),
        db.clone(),
        root.path().into(),
        llm,
        None,
    );
    let mut queue = SqliteStorage::new(db.get_sqlite_connection_pool());
    // Simulate commit-before-enqueue crash: dispatcher discovers the saved row.
    runtime.dispatch(&mut queue).await.unwrap();
    // Simulate a persisted queue delivery whose dispatch response/stamp was
    // lost. Reconciliation sends it again without losing the original intent.
    use sea_orm::sea_query::Expr;
    ai_run::Entity::update_many()
        .col_expr(ai_run::Column::DispatchAfter, Expr::value(0))
        .col_expr(ai_run::Column::DispatchedAt, Expr::value(None::<i64>))
        .filter(ai_run::Column::Id.eq(&id))
        .exec(&db)
        .await
        .unwrap();
    runtime.dispatch(&mut queue).await.unwrap();
    let task = worker(runtime.clone(), queue.clone());
    assert_eq!(wait_terminal(&db, &id).await.status, "succeeded");
    wait_idle(&runtime).await;
    runtime
        .handle(RunJob::Assistant { run_id: id.clone() })
        .await
        .unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(
        crate::database::entity::split_proposal::Entity::find()
            .count(&db)
            .await
            .unwrap(),
        1
    );
    assert!(runtime.admitted.lock().unwrap().is_empty());
    assert_eq!(ai::active_tasks(&db).await.unwrap(), 0);
    let run = ai_run::Entity::find_by_id(&id)
        .one(&db)
        .await
        .unwrap()
        .unwrap();
    let budget: ai::budget::Ledger = serde_json::from_value(run.budget).unwrap();
    assert_eq!(budget.total().unwrap().requests, 2);
    assert_eq!(budget.total().unwrap().tool_calls, 1);
    // Wire accounting replaced the generic reservation rather than adding it.
    assert_eq!(
        budget.total().unwrap().input_bytes as usize,
        wire_bytes.load(Ordering::SeqCst)
    );
    let next = ai::start_run(
        &db,
        StartRun {
            resume: Vec::new(),
            workspace_context: Some(ai::WorkspaceContext {
                action: ai::WorkspaceAction::Auto,
                chapter_id: None,
                analysis_base_revision: None,
                audition: None,
                selection: None,
            }),
            session_id: run.session_id.clone(),
            request_id: uuid::Uuid::new_v4().to_string(),
            configuration: serde_json::from_value(run.configuration).unwrap(),
            confirm_rebind: false,
            expected_project_revision: 1,
            trigger: Trigger::Continue {
                run_id: id.clone(),
                message: "继续检查".into(),
            },
        },
        None,
    )
    .await
    .unwrap();
    assert_ne!(next.id, id);
    runtime
        .handle(RunJob::Assistant {
            run_id: next.id.clone(),
        })
        .await
        .unwrap();
    assert_eq!(wait_terminal(&db, &next.id).await.status, "succeeded");
    assert_eq!(calls.load(Ordering::SeqCst), 3);
    assert!(runtime.admitted.lock().unwrap().is_empty());
    let page = ai::history_page(&db, &run.session_id, None, 20)
        .await
        .unwrap();
    assert_eq!(page.session.budget.requests, 3);
    assert_eq!(page.messages.len(), 4);
    assert_eq!(
        crate::database::entity::split_proposal::Entity::find()
            .count(&db)
            .await
            .unwrap(),
        1
    );
    task.abort();
    let _ = task.await;
}

#[tokio::test]
async fn admission_keeps_busy_connection_from_consuming_second_global_slot() {
    let (root, db, _) = fixture().await;
    let (_llm_root, llm, _, _) = configured("http://127.0.0.1:1");
    let runtime = Runtime::new(
        crate::jobs::acquire_owner(root.path()).unwrap(),
        db,
        root.path().into(),
        llm,
        None,
    );
    assert!(
        runtime
            .admit(&RunJob::assistant("one"), "a")
            .unwrap()
            .is_some()
    );
    assert!(
        runtime
            .admit(&RunJob::assistant("two"), "a")
            .unwrap()
            .is_none()
    );
    assert!(
        runtime
            .admit(&RunJob::assistant("three"), "b")
            .unwrap()
            .is_some()
    );
    assert!(
        runtime
            .admit(&RunJob::assistant("four"), "c")
            .unwrap()
            .is_none()
    );
    runtime.cancel("one");
    assert!(
        runtime
            .admit(&RunJob::assistant("one"), "a")
            .unwrap()
            .unwrap()
            .is_cancelled()
    );
    runtime.release(&RunJob::assistant("one"));
    assert!(
        runtime
            .admit(&RunJob::assistant("four"), "c")
            .unwrap()
            .is_some()
    );
}

#[tokio::test]
async fn independent_connections_overlap_while_same_connection_waits_and_failure_is_isolated() {
    let active = Arc::new(AtomicUsize::new(0));
    let peak = Arc::new(AtomicUsize::new(0));
    let entered = Arc::new(AtomicUsize::new(0));
    let make_server = |fail_first| {
        let active = active.clone();
        let peak = peak.clone();
        let entered = entered.clone();
        Fixture::raw(move |index, _, _| {
            let count = active.fetch_add(1, Ordering::SeqCst) + 1;
            peak.fetch_max(count, Ordering::SeqCst);
            entered.fetch_add(1, Ordering::SeqCst);
            let deadline = std::time::Instant::now() + Duration::from_secs(2);
            while entered.load(Ordering::SeqCst) < 2 && std::time::Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(2));
            }
            // Keep both requests in flight long enough to observe their overlap.
            std::thread::sleep(Duration::from_millis(50));
            active.fetch_sub(1, Ordering::SeqCst);
            if fail_first && index == 0 {
                (500, "application/json", b"{}".to_vec())
            } else {
                (200, "text/event-stream", response("检查完成"))
            }
        })
    };
    let server_a = make_server(true);
    let server_b = make_server(false);
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let (_llm_root, llm, a, revision_a) = configured(&server_a.endpoint);
    let (b, revision_b) = crate::llm::test_support::add_connection(&llm, &server_b.endpoint);
    let a1 = queued(
        &db,
        Configuration {
            reasoning: None,
            selection: a.clone(),
            revision: revision_a,
        },
    )
    .await;
    let a2 = queued(
        &db,
        Configuration {
            reasoning: None,
            selection: a,
            revision: revision_a,
        },
    )
    .await;
    let b1 = queued(
        &db,
        Configuration {
            reasoning: None,
            selection: b,
            revision: revision_b,
        },
    )
    .await;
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
    assert_eq!(runtime.admitted.lock().unwrap().len(), 2);
    let task = worker(runtime.clone(), queue.clone());
    assert_eq!(wait_terminal(&db, &a1).await.status, "failed");
    assert_eq!(wait_terminal(&db, &b1).await.status, "succeeded");
    wait_idle(&runtime).await;
    assert_eq!(peak.load(Ordering::SeqCst), 2);
    assert_eq!(entered.load(Ordering::SeqCst), 2);
    assert_eq!(
        ai_run::Entity::find_by_id(&a2)
            .one(&db)
            .await
            .unwrap()
            .unwrap()
            .status,
        "queued"
    );
    runtime.dispatch(&mut queue).await.unwrap();
    assert_eq!(wait_terminal(&db, &a2).await.status, "succeeded");
    wait_idle(&runtime).await;
    assert_eq!(entered.load(Ordering::SeqCst), 3);
    assert!(runtime.admitted.lock().unwrap().is_empty());
    task.abort();
    let _ = task.await;
}
