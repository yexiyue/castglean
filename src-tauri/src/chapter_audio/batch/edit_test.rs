use super::*;
use crate::chapter_audio::batch::{admit_batch, store};
use sea_orm::ConnectionTrait;
use serde_json::json;

fn request(count: u32) -> BatchRequest {
    BatchRequest {
        project_id: "project".into(),
        first_chapter_id: "c1".into(),
        request_id: "batch".into(),
        target: BatchTarget::PrepareRange { count },
        configuration: None,
    }
}

async fn fixture(count: u32) -> (tempfile::TempDir, DatabaseConnection, Record) {
    let (root, db, mut project) = crate::project::test_support::fixture().await;
    let book = &mut project.document.project;
    let template = &book.chapters[0];
    book.chapters = crate::project::line_ranges(&book.sources[0].text)
        .into_iter()
        .enumerate()
        .map(|(i, (start, end))| crate::project::Chapter {
            id: format!("c{}", i + 1),
            title: format!("第{}章", i + 1),
            start,
            end,
            ..template.clone()
        })
        .collect();
    assert_eq!(book.chapters.len(), 4);
    crate::project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    let batch = admit_batch(&db, request(count), Default::default(), None)
        .await
        .unwrap();
    (root, db, batch)
}

fn ids(record: &Record) -> Vec<&str> {
    record
        .items
        .iter()
        .map(|i| i.chapter.chapter_id.as_str())
        .collect()
}

#[test]
fn ipc_uses_chapter_identity_and_only_starting_a_listening_target_requests_playback() {
    for kind in ["append", "next", "now"] {
        serde_json::from_value::<BatchEdit>(json!({"kind": kind, "chapterId":"c1", "count":3}))
            .unwrap();
    }
    for kind in ["skip", "remove", "retry"] {
        serde_json::from_value::<BatchEdit>(json!({"kind": kind, "chapterId":"c1"})).unwrap();
    }
    for kind in ["clear", "retry_failed"] {
        serde_json::from_value::<BatchEdit>(json!({"kind":kind})).unwrap();
    }
    for invalid in [
        json!({"kind":"now", "chapter_id":"c2", "count":1}),
        json!({"kind":"next", "chapterId":"c2"}),
        json!({"kind":"skip", "index":0}),
        json!({"kind":"append", "chapterId":"c1", "count":-1}),
    ] {
        assert!(serde_json::from_value::<BatchEdit>(invalid).is_err());
    }
    let target: BatchTarget =
        serde_json::from_value(json!({"kind":"prepare_range","count":2})).unwrap();
    assert!(!target.requests_playback());
    assert_eq!(target.count(), 2);
    assert_eq!(target.mode(&Default::default()), ChapterAudioMode::Narrator);
    assert!(BatchTarget::BookRange { count: 2 }.requests_playback());
    assert!(BatchTarget::MultiRoleChapter.requests_playback());
}

#[tokio::test]
async fn append_deduplicates_next_keeps_current_and_now_moves_an_existing_range() {
    let (_root, db, mut plan) = fixture(3).await;
    plan.items[0].chapter.stage = ChapterStage::Completed;
    plan.items[0].chapter.run_id = Some("ready".into());
    plan.items[1].chapter.stage = ChapterStage::Generating;
    plan.items[1].chapter.run_id = Some("active".into());
    let (plan, view) = commit(
        &db,
        &plan,
        BatchEdit::Append {
            chapter_id: "c2".into(),
            count: 3,
        },
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(ids(&plan), ["c1", "c2", "c3", "c4"]);
    assert_eq!((view.ready, view.total), (1, 4));
    let (plan, view) = commit(
        &db,
        &plan,
        BatchEdit::Next {
            chapter_id: "c4".into(),
            count: 1,
        },
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(ids(&plan), ["c1", "c2", "c4", "c3"]);
    assert_eq!(view.chapters[1].stage, ChapterStage::Generating);
    assert_eq!(view.chapters[1].run_id.as_deref(), Some("active"));
    let (mut plan, view) = commit(
        &db,
        &plan,
        BatchEdit::Now {
            chapter_id: "c3".into(),
            count: 2,
        },
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(ids(&plan), ["c1", "c3", "c4", "c2"]);
    assert_eq!(view.chapters[0].run_id.as_deref(), Some("ready"));
    assert_eq!(view.chapters[3].stage, ChapterStage::Queued);
    assert_eq!(view.chapters[3].run_id.as_deref(), Some("active"));
    assert_eq!(plan.pending(), Some(1));
    plan.items[1].chapter.stage = ChapterStage::Completed;
    plan.items[2].chapter.stage = ChapterStage::Reused;
    assert_eq!(plan.pending(), Some(3));
    store::interrupt_running(&db).await.unwrap();
    let restored = store::read(&db, "project", Some("batch"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(restored.status, BatchStatus::Interrupted);
    assert_eq!(ids(&restored), ids(&plan));
    assert!(restored.matches_request(&request(3)));
    assert!(!restored.matches_request(&request(4)));
}

#[tokio::test]
async fn ready_item_moving_across_current_does_not_restart_generation() {
    let (_root, db, mut plan) = fixture(4).await;
    plan.items[0].chapter.stage = ChapterStage::Reused;
    plan.items[1].chapter.stage = ChapterStage::Generating;
    let (plan, _) = commit(
        &db,
        &plan,
        BatchEdit::Next {
            chapter_id: "c1".into(),
            count: 3,
        },
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(ids(&plan), ["c2", "c1", "c3", "c4"]);
    assert_eq!(plan.position("c2"), Some(0));
    assert_eq!(plan.items[0].chapter.stage, ChapterStage::Generating);
    let (plan, _) = commit(
        &db,
        &plan,
        BatchEdit::Now {
            chapter_id: "c1".into(),
            count: 2,
        },
        Some(0),
    )
    .await
    .unwrap();
    assert_eq!(ids(&plan), ["c1", "c2", "c3", "c4"]);
    assert_eq!(plan.items[1].chapter.stage, ChapterStage::Generating);
}

#[tokio::test]
async fn skip_is_scoped_to_current_and_clear_preserves_only_ready_media() {
    let (_root, db, mut plan) = fixture(4).await;
    plan.items[0].chapter.stage = ChapterStage::Completed;
    plan.items[0].chapter.run_id = Some("audio".into());
    plan.items[1].chapter.stage = ChapterStage::Generating;
    plan.items[3].chapter.stage = ChapterStage::Failed;
    for edit in [
        BatchEdit::Remove {
            chapter_id: "c2".into(),
        },
        BatchEdit::Skip {
            chapter_id: "c3".into(),
        },
        BatchEdit::Remove {
            chapter_id: "c1".into(),
        },
        BatchEdit::Retry {
            chapter_id: "c2".into(),
        },
    ] {
        assert!(matches!(
            commit(&db, &plan, edit, Some(1)).await,
            Err(Error::Conflict)
        ));
    }
    let (plan, _) = commit(
        &db,
        &plan,
        BatchEdit::Remove {
            chapter_id: "c3".into(),
        },
        Some(1),
    )
    .await
    .unwrap();
    let (plan, _) = commit(
        &db,
        &plan,
        BatchEdit::Skip {
            chapter_id: "c2".into(),
        },
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(ids(&plan), ["c1", "c4"]);
    assert!(plan.pending().is_none());
    let (plan, view) = commit(&db, &plan, BatchEdit::Clear, None).await.unwrap();
    assert_eq!(ids(&plan), ["c1"]);
    assert_eq!((view.ready, view.total, view.failed), (1, 1, 0));
    assert_eq!(view.chapters[0].run_id.as_deref(), Some("audio"));
}

#[tokio::test]
async fn only_a_finished_queue_refreshes_the_narrator_when_retrying() {
    let (_root, db, mut batch) = fixture(2).await;
    // The project has since unbound the narrator frozen into this batch.
    batch.narrator = Some(crate::voice_binding::VoiceRef::Library { id: "old".into() });
    batch.narrator_route = Some(crate::voice_binding::CloneRoute {
        backend: "indextts".into(),
        model: "2.5".into(),
        revision: "rev".into(),
        fingerprint: "a".repeat(64),
        versions: None,
    });
    batch.items[0].chapter.stage = ChapterStage::Failed;
    batch.items[0].chapter.error = Some("narrator_changed".into());
    let (active, _) = commit(&db, &batch, BatchEdit::RetryFailed, Some(1))
        .await
        .unwrap();
    assert_eq!(active.narrator, batch.narrator);
    assert_eq!(active.narrator_route, batch.narrator_route);

    batch.status = BatchStatus::Finished;
    batch.items[1].chapter.stage = ChapterStage::Completed;
    let (restarted, view) = commit(&db, &batch, BatchEdit::RetryFailed, None)
        .await
        .unwrap();
    assert!(restarted.narrator.is_none() && restarted.narrator_route.is_none());
    assert_eq!(view.chapters[0].stage, ChapterStage::Queued);
    assert_eq!(view.chapters[1].stage, ChapterStage::Completed);
}

#[tokio::test]
async fn retry_does_not_requeue_other_failures() {
    let (_root, db, mut plan) = fixture(3).await;
    plan.status = BatchStatus::Finished;
    plan.items[0].chapter.stage = ChapterStage::Completed;
    for item in &mut plan.items[1..] {
        item.chapter.stage = ChapterStage::Failed;
        item.chapter.error = Some("analysis_failed".into());
    }
    let (plan, view) = commit(
        &db,
        &plan,
        BatchEdit::Retry {
            chapter_id: "c3".into(),
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(view.status, BatchStatus::Running);
    assert_eq!((view.ready, view.failed), (1, 1));
    assert_eq!(view.chapters[1].error.as_deref(), Some("analysis_failed"));
    assert!(view.chapters[2].error.is_none());
    assert_eq!(plan.pending(), Some(2));
    let (_, view) = commit(&db, &plan, BatchEdit::RetryFailed, Some(2))
        .await
        .unwrap();
    assert_eq!((view.ready, view.failed), (1, 0));
    assert_eq!(view.chapters[1].chapter_id, "c3");
    assert_eq!(view.chapters[2].chapter_id, "c2");
    assert_eq!(view.chapters[2].stage, ChapterStage::Queued);
}

#[tokio::test]
async fn stopped_append_does_not_restart_and_empty_clear_preserves_original_request() {
    let (_root, db, mut plan) = fixture(2).await;
    plan.status = BatchStatus::Stopped;
    let (plan, view) = commit(
        &db,
        &plan,
        BatchEdit::Append {
            chapter_id: "c2".into(),
            count: 2,
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(view.status, BatchStatus::Stopped);
    let (plan, _) = commit(&db, &plan, BatchEdit::Clear, None).await.unwrap();
    assert!(plan.items.is_empty());
    assert!(plan.matches_request(&request(2)));
    let (plan, view) = commit(
        &db,
        &plan,
        BatchEdit::Append {
            chapter_id: "c4".into(),
            count: 1,
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(view.status, BatchStatus::Running);
    assert_eq!(ids(&plan), ["c4"]);
}

#[tokio::test]
async fn invalid_ranges_and_failed_commits_leave_the_old_plan_intact() {
    let (_root, db, plan) = fixture(2).await;
    for count in [0, 2] {
        assert!(matches!(
            commit(
                &db,
                &plan,
                BatchEdit::Now {
                    chapter_id: "c4".into(),
                    count
                },
                Some(0)
            )
            .await,
            Err(Error::InvalidData)
        ));
    }
    assert!(matches!(
        commit(
            &db,
            &plan,
            BatchEdit::Next {
                chapter_id: "foreign".into(),
                count: 1
            },
            Some(0)
        )
        .await,
        Err(Error::NotFound)
    ));
    db.execute_unprepared("UPDATE chapters SET start = start + 1 WHERE id='c1'")
        .await
        .unwrap();
    assert!(matches!(
        commit(
            &db,
            &plan,
            BatchEdit::Now {
                chapter_id: "c1".into(),
                count: 1
            },
            Some(0)
        )
        .await,
        Err(Error::Conflict)
    ));
    db.execute_unprepared("CREATE TRIGGER reject_edit BEFORE UPDATE ON listening_batches BEGIN SELECT RAISE(ABORT,'injected'); END").await.unwrap();
    assert!(matches!(
        commit(&db, &plan, BatchEdit::Clear, Some(0)).await,
        Err(Error::WriteFailed)
    ));
    let restored = store::read(&db, "project", Some("batch"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(ids(&restored), ["c1", "c2"]);
}

#[tokio::test]
async fn now_retries_only_selected_failures_and_releases_the_old_producer_by_identity() {
    let (_root, db, mut previous) = fixture(4).await;
    for item in &mut previous.items[..2] {
        item.chapter.stage = ChapterStage::Failed;
        item.chapter.error = Some("generation_failed".into());
        item.chapter.run_id = Some("bad".into());
    }
    previous.items[2].chapter.stage = ChapterStage::Generating;
    previous.items[2].chapter.run_id = Some("playing".into());
    let (updated, view) = commit(
        &db,
        &previous,
        BatchEdit::Now {
            chapter_id: "c1".into(),
            count: 1,
        },
        Some(2),
    )
    .await
    .unwrap();
    assert_eq!(ids(&updated), ["c2", "c1", "c3", "c4"]);
    assert_eq!(view.failed, 1);
    assert_eq!(view.chapters[0].error.as_deref(), Some("generation_failed"));
    assert_eq!(view.chapters[1].stage, ChapterStage::Queued);
    assert!(view.chapters[1].run_id.is_none() && view.chapters[1].error.is_none());
    assert_eq!(view.chapters[2].stage, ChapterStage::Queued);
    assert_eq!(view.chapters[2].run_id.as_deref(), Some("playing"));
    assert_eq!(updated.continuing(&previous, Some(2)), None);
    assert_eq!(updated.pending(), Some(1));
}

#[tokio::test]
async fn active_cursor_tracks_identity_after_removal_and_rejects_a_stale_skip() {
    let (_root, db, mut previous) = fixture(4).await;
    previous.items[0].chapter.stage = ChapterStage::Failed;
    previous.items[1].chapter.stage = ChapterStage::Generating;
    let (updated, _) = commit(
        &db,
        &previous,
        BatchEdit::Remove {
            chapter_id: "c1".into(),
        },
        Some(1),
    )
    .await
    .unwrap();
    let current = updated.continuing(&previous, Some(1));
    assert_eq!(current, Some(0));
    assert!(matches!(
        commit(
            &db,
            &updated,
            BatchEdit::Skip {
                chapter_id: "c3".into()
            },
            current
        )
        .await,
        Err(Error::Conflict)
    ));
    let (skipped, _) = commit(
        &db,
        &updated,
        BatchEdit::Skip {
            chapter_id: "c2".into(),
        },
        current,
    )
    .await
    .unwrap();
    assert_eq!(skipped.continuing(&updated, current), None);
    assert_eq!(ids(&skipped), ["c3", "c4"]);
}

#[tokio::test]
async fn active_edits_are_scoped_serialized_and_closed_by_stop() {
    let (_root, db, mut plan) = fixture(2).await;
    let (edits, mut inbox) = tokio::sync::mpsc::channel(2);
    let active = ActiveBatch {
        request: plan.identity(),
        token: tokio_util::sync::CancellationToken::new(),
        edits,
    };
    for (project, batch) in [("other", "batch"), ("project", "other")] {
        assert!(matches!(
            active.submit(project, batch, BatchEdit::Clear),
            Err(Error::Busy)
        ));
    }
    let mut append = active
        .submit(
            "project",
            "batch",
            BatchEdit::Append {
                chapter_id: "c2".into(),
                count: 2,
            },
        )
        .unwrap();
    let next = active
        .submit(
            "project",
            "batch",
            BatchEdit::Next {
                chapter_id: "c3".into(),
                count: 1,
            },
        )
        .unwrap();
    assert!(matches!(
        append.try_recv(),
        Err(tokio::sync::oneshot::error::TryRecvError::Empty)
    ));
    for _ in 0..2 {
        let Pending { edit, reply } = inbox.try_recv().unwrap();
        let (updated, view) = commit(&db, &plan, edit, plan.pending()).await.unwrap();
        plan = updated;
        assert!(reply.send(Ok(view)).is_ok());
    }
    assert_eq!(append.await.unwrap().unwrap().chapters[1].chapter_id, "c2");
    assert_eq!(next.await.unwrap().unwrap().chapters[1].chapter_id, "c3");
    let stored = store::read(&db, "project", Some("batch"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(ids(&stored), ["c1", "c3", "c2"]);
    active.token.cancel();
    assert!(matches!(
        active.submit("project", "batch", BatchEdit::Clear),
        Err(Error::Busy)
    ));
    assert!(inbox.is_empty());
}

#[tokio::test]
async fn legacy_single_role_request_survives_clear_without_weakening_new_identity() {
    let (_root, db, mut plan) = fixture(1).await;
    plan.mode = ChapterAudioMode::MultiRole;
    let mut single = request(1);
    single.target = BatchTarget::MultiRoleChapter;
    assert!(!plan.matches_request(&single));
    plan.initial = None;
    assert!(plan.matches_request(&single));
    let (changed, _) = commit(&db, &plan, BatchEdit::Clear, None).await.unwrap();
    let restored = store::read(&db, &changed.project, Some(&changed.id))
        .await
        .unwrap()
        .unwrap();
    assert!(restored.items.is_empty());
    assert!(restored.matches_request(&single));
    single.target = BatchTarget::BookRange { count: 1 };
    assert!(restored.matches_request(&single));
    assert!(!restored.matches_request(&request(1)));
    single.target = BatchTarget::BookRange { count: 2 };
    assert!(!restored.matches_request(&single));
}

#[test]
fn cleanup_and_plan_updates_are_mutually_exclusive() {
    let controller = super::super::Controller::default();
    let edit = controller.admission.try_lock().unwrap();
    assert!(matches!(
        controller.guard_cleanup("project"),
        Err(Error::Busy)
    ));
    drop(edit);
    let cleanup = controller.guard_cleanup("project").unwrap();
    assert!(controller.admission.try_lock().is_err());
    drop(cleanup);
    assert!(controller.admission.try_lock().is_ok());
}
