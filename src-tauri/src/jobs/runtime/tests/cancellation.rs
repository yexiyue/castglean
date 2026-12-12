use super::*;

#[tokio::test]
async fn running_cancel_notifies_token_and_late_network_success_cannot_reverse_terminal() {
    let entered = Arc::new(AtomicUsize::new(0));
    let observed = entered.clone();
    let release = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let gate = release.clone();
    let server = Fixture::raw(move |_, _, _| {
        observed.fetch_add(1, Ordering::SeqCst);
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while !gate.load(Ordering::SeqCst) && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(2));
        }
        (200, "text/event-stream", response("迟到结果"))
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
    let runtime = Runtime::new(
        crate::jobs::acquire_owner(root.path()).unwrap(),
        db.clone(),
        root.path().into(),
        llm,
        None,
    );
    let runner = runtime.clone();
    let run_id = id.clone();
    let task = tokio::spawn(async move { runner.handle(RunJob::Assistant { run_id }).await });
    tokio::time::timeout(Duration::from_secs(3), async {
        while entered.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        ai::runs::cancel(&db, &id).await.unwrap().status,
        RunStatus::Cancelling
    );
    runtime.cancel(&id);
    task.await.unwrap().unwrap();
    assert_eq!(wait_terminal(&db, &id).await.status, "cancelled");
    release.store(true, Ordering::SeqCst);
    runtime
        .handle(RunJob::Assistant { run_id: id.clone() })
        .await
        .unwrap();
    assert_eq!(entered.load(Ordering::SeqCst), 1);
    assert_eq!(
        ai_run::Entity::find_by_id(id)
            .one(&db)
            .await
            .unwrap()
            .unwrap()
            .status,
        "cancelled"
    );
    assert!(runtime.admitted.lock().unwrap().is_empty());
}

#[tokio::test]
async fn stopping_waits_for_blocking_tool_and_fences_its_late_publication() {
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let (_llm_root, llm, selection, revision) = configured("http://127.0.0.1:1");
    let id = queued(
        &db,
        Configuration {
            reasoning: None,
            selection,
            revision,
        },
    )
    .await;
    let runtime = Runtime::new(
        crate::jobs::acquire_owner(root.path()).unwrap(),
        db.clone(),
        root.path().into(),
        llm,
        None,
    );
    let lease = ai::runs::claim(&db, &id, &runtime.owner.id)
        .await
        .unwrap()
        .unwrap();
    let workers = Arc::new(Semaphore::new(1));
    let held = workers.clone().acquire_owned().await.unwrap();
    ai::runs::cancel(&db, &id).await.unwrap();
    let runner = runtime.clone();
    let old_lease = lease.clone();
    let worker_db = db.clone();
    let (release, wait) = std::sync::mpsc::channel();
    let scan = tauri::async_runtime::spawn_blocking(move || {
        let _permit = held;
        wait.recv_timeout(Duration::from_secs(3)).unwrap();
        tauri::async_runtime::block_on(async move {
            let tx = worker_db.begin().await.unwrap();
            let result = ai::tools::begin(
                &tx,
                &old_lease,
                "late-assistant",
                "late-tool",
                "finish_splitting",
                serde_json::json!({"plan":{"kind":"rules","rules":[]}}),
            )
            .await;
            tx.rollback().await.unwrap();
            result
        })
    });
    let token = CancellationToken::new();
    let task = tokio::spawn(async move {
        runner
            .settle(&lease, &token, &workers, Err(RunFailure::Cancelled))
            .await
    });
    tokio::task::yield_now().await;
    assert!(!task.is_finished());
    assert_eq!(
        ai_run::Entity::find_by_id(&id)
            .one(&db)
            .await
            .unwrap()
            .unwrap()
            .status,
        "cancelling"
    );
    release.send(()).unwrap();
    assert_eq!(scan.await.unwrap(), Err(AiError::Conflict));
    task.await.unwrap().unwrap();
    assert_eq!(wait_terminal(&db, &id).await.status, "cancelled");
}

#[tokio::test]
async fn queued_cancel_and_config_failures_do_not_retry_and_old_quotas_allow_work() {
    let calls = Arc::new(AtomicUsize::new(0));
    let observed = calls.clone();
    let server = Fixture::raw(move |_, _, _| {
        observed.fetch_add(1, Ordering::SeqCst);
        (200, "text/event-stream", response("不应请求"))
    });
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let (_llm_root, llm, selection, revision) = configured(&server.endpoint);
    let config = Configuration {
        reasoning: None,
        selection,
        revision,
    };
    let runtime = Runtime::new(
        crate::jobs::acquire_owner(root.path()).unwrap(),
        db.clone(),
        root.path().into(),
        llm,
        None,
    );
    let cancelled = queued(&db, config.clone()).await;
    runtime
        .admit(
            &RunJob::assistant(&cancelled),
            &config.selection.connection_id,
        )
        .unwrap();
    assert_eq!(
        ai::runs::cancel(&db, &cancelled).await.unwrap().status,
        RunStatus::Cancelled
    );
    runtime.cancel(&cancelled);
    runtime
        .handle(RunJob::Assistant {
            run_id: cancelled.clone(),
        })
        .await
        .unwrap();
    crate::jobs::setup(&db).await.unwrap();
    let mut queue = SqliteStorage::new(db.get_sqlite_connection_pool());
    runtime.dispatch(&mut queue).await.unwrap();
    assert!(runtime.admitted.lock().unwrap().is_empty());
    let changed = queued(
        &db,
        Configuration {
            reasoning: None,
            revision: config.revision + 1,
            ..config.clone()
        },
    )
    .await;
    runtime
        .handle(RunJob::Assistant {
            run_id: changed.clone(),
        })
        .await
        .unwrap();
    let row = wait_terminal(&db, &changed).await;
    assert_eq!(row.status, "failed");
    assert_eq!(row.error.as_deref(), Some("configuration_changed"));
    let exhausted = queued(&db, config).await;
    let row = ai_run::Entity::find_by_id(&exhausted)
        .one(&db)
        .await
        .unwrap()
        .unwrap();
    let mut ledger = row.budget;
    ledger["total"]["requests"] = serde_json::json!(8);
    ledger["turnRequests"] = serde_json::json!(8);
    use sea_orm::sea_query::Expr;
    let tx = db.begin().await.unwrap();
    crate::database::entity::ai_session::Entity::update_many()
        .col_expr(
            crate::database::entity::ai_session::Column::Budget,
            Expr::value(ledger["total"].clone()),
        )
        .filter(crate::database::entity::ai_session::Column::Id.eq(&row.session_id))
        .exec(&tx)
        .await
        .unwrap();
    ai_run::Entity::update_many()
        .col_expr(ai_run::Column::Budget, Expr::value(ledger))
        .filter(ai_run::Column::Id.eq(&exhausted))
        .exec(&tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    runtime
        .handle(RunJob::Assistant {
            run_id: exhausted.clone(),
        })
        .await
        .unwrap();
    let row = wait_terminal(&db, &exhausted).await;
    assert_eq!(row.status, "succeeded");
    assert!(row.error.is_none());
    for id in [cancelled, changed, exhausted] {
        runtime
            .handle(RunJob::Assistant { run_id: id })
            .await
            .unwrap();
    }
    runtime.dispatch(&mut queue).await.unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert!(runtime.admitted.lock().unwrap().is_empty());
}

#[tokio::test]
async fn old_worker_is_fenced_before_the_same_run_resumes() {
    let calls = Arc::new(AtomicUsize::new(0));
    let observed = calls.clone();
    let release = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let gate = release.clone();
    let server = Fixture::raw(move |index, _, _| {
        observed.fetch_add(1, Ordering::SeqCst);
        if index == 0 {
            let deadline = std::time::Instant::now() + Duration::from_secs(3);
            while !gate.load(Ordering::SeqCst) && std::time::Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(2));
            }
        }
        (200, "text/event-stream", response("明确继续后完成"))
    });
    let (root, db, project) = fixture().await;
    store::save(&db, root.path(), &project, None).await.unwrap();
    let (_llm_root, llm, selection, revision) = configured(&server.endpoint);
    let config = Configuration {
        reasoning: None,
        selection,
        revision,
    };
    let id = queued(&db, config).await;
    let runtime = Runtime::new(
        crate::jobs::acquire_owner(root.path()).unwrap(),
        db.clone(),
        root.path().into(),
        llm,
        None,
    );
    crate::jobs::setup(&db).await.unwrap();
    let mut queue = SqliteStorage::new(db.get_sqlite_connection_pool());
    runtime.dispatch(&mut queue).await.unwrap();
    let task = worker(runtime.clone(), queue.clone());
    tokio::time::timeout(Duration::from_secs(3), async {
        while calls.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    })
    .await
    .unwrap();
    // Fence the in-flight request and allow its delayed response to arrive.
    ai::runs::interrupt_previous(&db, &uuid::Uuid::new_v4().to_string())
        .await
        .unwrap();
    release.store(true, Ordering::SeqCst);
    wait_idle(&runtime).await;
    let queued = ai_run::Entity::find_by_id(&id)
        .one(&db)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(queued.status, "queued");
    assert!(queued.owner_instance.is_none());
    runtime.dispatch(&mut queue).await.unwrap();
    let resumed = wait_terminal(&db, &id).await;
    assert_eq!(resumed.status, "succeeded");
    assert_eq!(resumed.generation, 2);
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    let page = ai::history_page(&db, &resumed.session_id, None, 20)
        .await
        .unwrap();
    assert_eq!(page.session.budget.requests, 2);
    assert_eq!(page.messages.len(), 2);
    assert_eq!(page.messages[1].run_id.as_deref(), Some(id.as_str()));
    assert_eq!(page.messages[1].status, "complete");
    assert_eq!(
        crate::database::entity::split_proposal::Entity::find()
            .count(&db)
            .await
            .unwrap(),
        0
    );
    task.abort();
    let _ = task.await;
}
