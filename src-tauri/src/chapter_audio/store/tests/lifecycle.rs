use super::*;

#[tokio::test]
async fn resume_rejects_a_new_analysis_version_with_unchanged_chapter_source() {
    let (_root, db) = db().await;
    current_plan(&db, 6).await;
    insert(&db, "frozen", "p", "c", &plan(2), SourceCheck::Current)
        .await
        .unwrap();
    interrupt_active(&db).await.unwrap();
    for sql in [
        "INSERT INTO analysis_versions VALUES ('v2','p','c','v1','{}','2')",
        "UPDATE analysis_states SET current_version_id = 'v2' WHERE id = 'c'",
    ] {
        db.execute_unprepared(sql).await.unwrap();
    }
    assert_eq!(
        resume(&db, "frozen", SourceCheck::Current)
            .await
            .unwrap_err(),
        ChapterAudioError::Conflict,
    );
    assert_eq!(find(&db, "frozen").await.unwrap().status, "interrupted");
    assert_eq!(
        insert(&db, "stale", "p", "c", &plan(2), SourceCheck::Current)
            .await
            .unwrap_err(),
        ChapterAudioError::Conflict,
    );
    assert_eq!(
        find(&db, "stale").await.unwrap_err(),
        ChapterAudioError::NotFound
    );
}

#[tokio::test]
async fn admission_rechecks_the_source_after_a_concurrent_directory_edit() {
    let (_guard, logs) = crate::logging::capture();
    let (root, db) = db().await;
    db.execute_unprepared("UPDATE chapters SET end = 6 WHERE id = 'c'")
        .await
        .unwrap();
    let mut frozen = plan(2);
    frozen.version_id = None;
    let writer = db.begin().await.unwrap();
    writer
        .execute_unprepared("UPDATE chapters SET end = 9 WHERE id = 'c'")
        .await
        .unwrap();
    let mut admission = Box::pin(insert(
        &db,
        "stale",
        "p",
        "c",
        &frozen,
        SourceCheck::Current,
    ));
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(50), &mut admission)
            .await
            .is_err()
    );
    writer.commit().await.unwrap();
    assert_eq!(admission.await.unwrap_err(), ChapterAudioError::Conflict);
    assert!(!any_active(&db).await.unwrap());
    let mut current = plan(3);
    current.version_id = None;
    insert(&db, "new", "p", "c", &current, SourceCheck::Current)
        .await
        .unwrap();
    let state = ChapterAudioState::new(root.path().join("audio"));
    set_stage(&db, "new", ChapterAudioStatus::Running, "generating")
        .await
        .unwrap();
    let unit_id = units(&db, "new").await.unwrap().remove(1).id;
    std::fs::create_dir_all(state.run_dir("new")).unwrap();
    std::fs::write(state.unit_path("new", 1), b"parent audio").unwrap();
    complete_unit(&db, "new", &unit_id, Some(("saved-unit", 100.0)))
        .await
        .unwrap();
    request_cancel(&db, "new").await.unwrap();
    {
        let _gate = state.starting.lock().await;
        reconcile_idle(&db, &state).await.unwrap();
    }
    db.execute_unprepared("DELETE FROM chapters WHERE id = 'c'")
        .await
        .unwrap();
    assert_eq!(
        resume(&db, "new", SourceCheck::Current).await.unwrap_err(),
        ChapterAudioError::Conflict
    );
    let parent = find(&db, "new").await.unwrap();
    assert_eq!(parent.status, "interrupted");
    let source_units = units(&db, "new").await.unwrap();
    state.publish_media("saved-unit", state.unit_path("new", 1));
    let scope = redo_scope(&parent, &source_units, &current, has_audio_in(&state));
    assert_eq!(scope.summary().inheritable_units, 1);
    let result = derive(
        &db,
        &state,
        Derivation {
            run_id: "derived",
            project_id: "p",
            chapter_id: "c",
            plan: &current,
            parent: &parent,
            kind: ChapterAudioKind::Redo,
            source_check: SourceCheck::Current,
        },
        &scope,
    )
    .await;
    assert_eq!(result.unwrap_err(), ChapterAudioError::Conflict);
    assert!(!state.run_dir("derived").exists());
    assert_eq!(
        std::fs::read(state.unit_path("new", 1)).unwrap(),
        b"parent audio"
    );
    let logs = logs.lock().unwrap();
    let output = std::str::from_utf8(&logs).unwrap();
    assert!(output.contains("chapter_audio_admission_conflict"));
    assert!(output.contains("source_or_analysis_changed"));
    assert!(output.contains("chapter_missing"));
    assert!(output.lines().any(|line| {
        line.contains("chapter_audio_recovered_unowned_runs") && line.contains("run_id=new")
    }));
    assert!(!output.contains("parent audio"));
}

#[tokio::test]
async fn a_missing_inherited_unit_discards_only_this_attempts_staging() {
    let (root, db) = db().await;
    let state = ChapterAudioState::new(root.path().join("audio"));
    insert(&db, "parent", "p", "c", &plan(3), SourceCheck::Fixture)
        .await
        .unwrap();
    std::fs::create_dir_all(state.run_dir("parent")).unwrap();
    let original = state.unit_path("parent", 1);
    std::fs::write(&original, b"parent audio").unwrap();
    let parent = units(&db, "parent").await.unwrap();
    let mut inherited: Vec<_> = parent
        .iter()
        .skip(1)
        .map(|unit| (unit.index as usize, unit))
        .collect();
    assert!(matches!(
        stage_inherited(&state, "attempt", &inherited),
        Err(ChapterAudioError::WriteFailed)
    ));
    assert!(!state.run_dir("attempt").exists());
    assert_eq!(std::fs::read(original).unwrap(), b"parent audio");

    inherited.truncate(1);
    std::fs::create_dir(state.run_dir("attempt")).unwrap();
    let existing = state.unit_path("attempt", 1);
    std::fs::write(&existing, b"existing audio").unwrap();
    assert!(matches!(
        stage_inherited(&state, "attempt", &inherited),
        Err(ChapterAudioError::WriteFailed)
    ));
    assert_eq!(std::fs::read(existing).unwrap(), b"existing audio");
}

#[tokio::test]
async fn abandoned_run_recovers_after_the_terminal_write_becomes_available() {
    let (root, db) = db().await;
    let state = ChapterAudioState::new(root.path().join("audio"));
    insert(&db, "r1", "p", "c", &plan(2), SourceCheck::Fixture)
        .await
        .unwrap();
    state.begin("r1");
    set_stage(&db, "r1", ChapterAudioStatus::Running, "generating")
        .await
        .unwrap();
    let units_before = units(&db, "r1").await.unwrap();
    complete_unit(&db, "r1", &units_before[1].id, Some(("saved-unit", 100.0)))
        .await
        .unwrap();
    {
        let _gate = state.starting.lock().await;
        reconcile_idle(&db, &state).await.unwrap();
        assert_eq!(find(&db, "r1").await.unwrap().status, "running");
    }

    db.execute_unprepared(
            "CREATE TRIGGER deny_terminal BEFORE UPDATE OF status ON chapter_audio_runs
             WHEN NEW.status IN ('failed','interrupted') BEGIN SELECT RAISE(ABORT, 'disk error'); END",
        )
        .await
        .unwrap();
    assert_eq!(
        finish(
            &db,
            "r1",
            Finish {
                status: ChapterAudioStatus::Failed,
                error: Some("write_failed"),
                detail: None,
                failed: None,
                product: None,
                settled: None,
            },
        )
        .await
        .unwrap_err(),
        ChapterAudioError::WriteFailed
    );
    state.finish("r1");
    let mut recovery = Box::pin(retry_reconcile(&db, &state, "r1"));
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(100), &mut recovery)
            .await
            .is_err()
    );
    db.execute_unprepared("DROP TRIGGER deny_terminal")
        .await
        .unwrap();
    let row = tokio::time::timeout(std::time::Duration::from_secs(5), recovery)
        .await
        .unwrap()
        .expect("recovery returns the committed terminal row");
    assert_eq!(row.status, "interrupted");
    assert_eq!(row.completed_units, 1);
    assert_eq!(
        units(&db, "r1").await.unwrap()[1].media_id.as_deref(),
        Some("saved-unit")
    );
    assert!(!any_active(&db).await.unwrap());
}

#[tokio::test]
async fn only_one_active_run_exists_at_the_database_level() {
    let (_root, db) = db().await;
    insert(&db, "r1", "p", "c", &plan(2), SourceCheck::Fixture)
        .await
        .unwrap();
    // 数据库唯一索引兜底：绕过入口约束直接插入活动任务会被拒绝。
    let mut competing = find(&db, "r1").await.unwrap().into_active_model();
    competing.id = Set("r2".into());
    competing.insert(&db).await.unwrap_err();
    assert!(any_active(&db).await.unwrap());
    finish(
        &db,
        "r1",
        Finish {
            status: ChapterAudioStatus::Cancelled,
            error: None,
            detail: None,
            failed: None,
            product: None,
            settled: None,
        },
    )
    .await
    .unwrap();
    assert!(!any_active(&db).await.unwrap());
    // 终态后再启动新任务是允许的。
    insert(&db, "r3", "p", "c", &plan(1), SourceCheck::Fixture)
        .await
        .unwrap();
}

#[tokio::test]
async fn unit_completion_advances_counter_atomically() {
    let (_root, db) = db().await;
    insert(&db, "r1", "p", "c", &plan(3), SourceCheck::Fixture)
        .await
        .unwrap();
    let rows = units(&db, "r1").await.unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0].status, "empty");
    assert_eq!(rows[1].status, "pending");
    // 空白单元没有产物但计入完成。
    let run = complete_unit(&db, "r1", &rows[0].id, None).await.unwrap();
    assert_eq!(run.completed_units, 1);
    let run = complete_unit(&db, "r1", &rows[1].id, Some(("m1", 1250.0)))
        .await
        .unwrap();
    assert_eq!(run.completed_units, 2);
    let updated = units(&db, "r1").await.unwrap();
    assert_eq!(updated[1].status, "done");
    assert_eq!(updated[1].media_id.as_deref(), Some("m1"));
    assert_eq!(updated[1].duration_ms, Some(1250.0));
}

#[tokio::test]
async fn failed_run_records_unit_and_keeps_completed_audio() {
    let (_root, db) = db().await;
    insert(&db, "r1", "p", "c", &plan(2), SourceCheck::Fixture)
        .await
        .unwrap();
    let rows = units(&db, "r1").await.unwrap();
    complete_unit(&db, "r1", &rows[0].id, None).await.unwrap();
    finish(
        &db,
        "r1",
        Finish {
            status: ChapterAudioStatus::Failed,
            error: Some("synthesis failed"),
            detail: Some("backend exploded with detail".into()),
            failed: Some((&rows[1].id, 1)),
            product: None,
            settled: None,
        },
    )
    .await
    .unwrap();
    let run = find(&db, "r1").await.unwrap();
    assert_eq!(run.status, "failed");
    assert_eq!(run.failed_index, Some(1));
    assert_eq!(run.completed_units, 1, "completed units are kept");
    let rows = units(&db, "r1").await.unwrap();
    assert_eq!(rows[1].status, "failed");
    assert_eq!(
        rows[1].error_detail.as_deref(),
        Some("backend exploded with detail")
    );
}

#[tokio::test]
async fn cancel_persists_intent_and_is_idempotent_on_terminal_runs() {
    let (_root, db) = db().await;
    insert(&db, "r1", "p", "c", &plan(1), SourceCheck::Fixture)
        .await
        .unwrap();
    let run = request_cancel(&db, "r1").await.unwrap();
    assert_eq!(run.status, "cancelling");
    finish(
        &db,
        "r1",
        Finish {
            status: ChapterAudioStatus::Cancelled,
            error: None,
            detail: None,
            failed: None,
            product: None,
            settled: None,
        },
    )
    .await
    .unwrap();
    let run = request_cancel(&db, "r1").await.unwrap();
    assert_eq!(run.status, "cancelled", "terminal runs are untouched");
}

#[tokio::test]
async fn cancellation_cannot_be_overwritten_by_stage_or_success() {
    let (_root, db) = db().await;
    insert(&db, "r1", "p", "c", &plan(1), SourceCheck::Fixture)
        .await
        .unwrap();
    request_cancel(&db, "r1").await.unwrap();
    let stage = set_stage(&db, "r1", ChapterAudioStatus::Running, "generating")
        .await
        .unwrap();
    assert_eq!(stage.status, "cancelling");
    let result = finish(
        &db,
        "r1",
        Finish {
            status: ChapterAudioStatus::Succeeded,
            error: None,
            detail: None,
            failed: None,
            product: Some(("final", 100.0)),
            settled: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(result.status, "cancelled");
    assert!(result.final_media_id.is_none());
    assert_eq!(request_cancel(&db, "r1").await.unwrap().status, "cancelled");
    assert!(!any_active(&db).await.unwrap());
}

#[tokio::test]
async fn concurrent_cancel_and_finish_never_leave_an_active_run() {
    let (_root, db) = db().await;
    for index in 0..25 {
        let id = format!("race-{index}");
        insert(&db, &id, "p", "c", &plan(1), SourceCheck::Fixture)
            .await
            .unwrap();
        let (cancelled, finished) = tokio::join!(
            request_cancel(&db, &id),
            finish(
                &db,
                &id,
                Finish {
                    status: ChapterAudioStatus::Succeeded,
                    error: None,
                    detail: None,
                    failed: None,
                    product: Some(("final", 100.0)),
                    settled: None,
                }
            ),
        );
        cancelled.unwrap();
        finished.unwrap();
        let row = find(&db, &id).await.unwrap();
        assert!(
            matches!(row.status.as_str(), "cancelled" | "succeeded"),
            "{}",
            row.status
        );
        assert!(!any_active(&db).await.unwrap());
    }
}

#[tokio::test]
async fn recovery_marks_inflight_runs_interrupted_and_rebuilds_media() {
    let (root, db) = db().await;
    insert(&db, "r1", "p", "c", &plan(2), SourceCheck::Fixture)
        .await
        .unwrap();
    set_stage(&db, "r1", ChapterAudioStatus::Running, "generating")
        .await
        .unwrap();
    let rows = units(&db, "r1").await.unwrap();
    complete_unit(&db, "r1", &rows[0].id, Some(("media-done", 800.0)))
        .await
        .unwrap();

    let state = ChapterAudioState::new(root.path().join("chapter-audio"));
    // 模拟上次进程退出：产物目录中只有已完成单元。
    std::fs::create_dir_all(state.run_dir("r1")).unwrap();
    std::fs::write(state.unit_path("r1", 0), b"wav").unwrap();
    state.publish_media("media-done", state.unit_path("r1", 0));
    drop(state);

    // 新进程状态：恢复 + 重建映射。
    let state = ChapterAudioState::new(root.path().join("chapter-audio"));
    recover(&db, &state).await.unwrap();
    let run = find(&db, "r1").await.unwrap();
    assert_eq!(run.status, "interrupted");
    assert_eq!(run.completed_units, 1, "completed units survive restart");
    assert!(state.media_path("media-done").is_some());
    assert!(state.media_path("media-missing").is_none());
    assert!(!any_active(&db).await.unwrap());
}

#[tokio::test]
async fn stale_clone_choice_rolls_back_before_dispatch() {
    let (root, db) = db().await;
    current_plan(&db, 6).await;
    let engine = crate::engine::EngineState::new(
        root.path().join("settings.json"),
        root.path().join("hub"),
        root.path().join("data"),
        root.path().join("cache"),
    );
    let mut stale = plan(2);
    stale.units[1].voice = "voice-a".into();
    let config = stale.units[1].config.as_mut().unwrap();
    config.engine.backend = "qwen".into();
    config.engine.model = "1.7b-base".into();
    config.reference = Some(plan::Reference {
        binding_id: "b".into(),
        binding_revision: 1,
        id: "voice-a".into(),
        fingerprint: "a".repeat(64),
    });
    // The narrator is a preset by the time the writer lock is acquired.
    assert_eq!(
        insert(
            &db,
            "stale",
            "p",
            "c",
            &stale,
            SourceCheck::Live(&engine, &stale)
        )
        .await
        .unwrap_err(),
        ChapterAudioError::Conflict
    );
    assert_eq!(
        find(&db, "stale").await.unwrap_err(),
        ChapterAudioError::NotFound
    );
}
