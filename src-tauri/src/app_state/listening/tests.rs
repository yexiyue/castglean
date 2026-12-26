use super::*;
use sea_orm::ConnectionTrait;
use serde_json::json;

fn bookmark(book: &str, chapter: &str, offset_ms: u32) -> ListeningBookmark {
    ListeningBookmark {
        project_id: book.into(),
        chapter_id: chapter.into(),
        chapter_title: "Chapter".into(),
        run_id: format!("run-{chapter}"),
        unit_index: 1,
        offset_ms,
    }
}

#[test]
fn legacy_positions_survive_reopen_and_remain_scoped_to_their_books() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app-state.json");
    let old = json!({
        "version": 1,
        "onboardingCompleted": true,
        "bookmark": bookmark("a", "10", 300),
        "bookmarks": { "b": bookmark("b", "10", 500) }
    });
    crate::atomic_json::save(&path, &old, None).unwrap();
    let state = AppState::open(path.clone());
    assert_eq!(state.ahead("a").unwrap(), 0);
    assert_eq!(state.listening("a").unwrap().history.len(), 1);
    state.save_bookmark(bookmark("a", "50", 200)).unwrap();
    state.save_bookmark(bookmark("a", "50", 400)).unwrap();
    let reopened = AppState::open(path);
    let history = reopened.listening("a").unwrap().history;
    assert_eq!(history.len(), 2);
    assert_eq!(
        serde_json::to_value(&history[0]).unwrap(),
        json!({
            "chapterId": "50", "finished": false, "bookmark": bookmark("a", "50", 400)
        })
    );
    assert_eq!(history[1].bookmark.as_ref().unwrap().offset_ms, 300);
    let other = reopened.listening("b").unwrap().history;
    assert_eq!(other[0].bookmark.as_ref().unwrap().offset_ms, 500);
    reopened.save_bookmark(bookmark("a", "10", 600)).unwrap();
    let recent = reopened.listening("a").unwrap().history;
    assert_eq!(recent.len(), 2);
    assert_eq!(recent[0].chapter_id, "10");
}

#[test]
fn finish_replay_and_reset_keep_resume_pointers_consistent() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app-state.json");
    let state = AppState::open(path.clone());
    let edit = |kind: &str, chapter: &str| {
        let change = serde_json::from_value(json!({"kind":kind, "chapterId":chapter})).unwrap();
        state.change_listening("a", change).unwrap();
    };
    state.save_bookmark(bookmark("a", "10", 100)).unwrap();
    state.save_bookmark(bookmark("a", "50", 200)).unwrap();
    edit("finish", "50");
    edit("finish", "11");
    edit("finish", "12");
    edit("finish", "12");
    let history = AppState::open(path.clone()).listening("a").unwrap().history;
    assert_eq!(history.len(), 4);
    assert!(history[0].finished);
    assert_eq!(history[0].bookmark.as_ref().unwrap().offset_ms, 200);
    assert!(history[2].finished && history[2].bookmark.is_none());
    assert_eq!(history[2].chapter_id, "12");
    assert_eq!(history[3].chapter_id, "11");
    edit("reset", "11");
    assert_eq!(state.snapshot().unwrap().bookmark.unwrap().chapter_id, "50");
    state.save_bookmark(bookmark("a", "50", 0)).unwrap();
    assert!(!state.listening("a").unwrap().history[0].finished);
    edit("reset", "50");
    let snapshot = state.snapshot().unwrap();
    assert_eq!(snapshot.bookmarks["a"].chapter_id, "10");
    assert_eq!(snapshot.bookmark.unwrap().chapter_id, "10");
    state.save_bookmark(bookmark("b", "10", 800)).unwrap();
    edit("reset", "10");
    let reopened = AppState::open(path);
    let snapshot = reopened.snapshot().unwrap();
    assert!(!snapshot.bookmarks.contains_key("a"));
    assert_eq!(snapshot.bookmark.unwrap().project_id, "b");
    assert_eq!(reopened.listening("a").unwrap().history.len(), 1);
}

#[test]
fn ahead_is_bounded_persistent_and_removed_with_the_book() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app-state.json");
    let state = AppState::open(path.clone());
    for count in [1, 3, 5, 0, MAX_AHEAD] {
        let change = serde_json::from_value(json!({"kind":"ahead","count":count})).unwrap();
        state.change_listening("a", change).unwrap();
        assert_eq!(AppState::open(path.clone()).ahead("a").unwrap(), count);
    }
    assert_eq!(
        state.change_listening(
            "a",
            ListeningChange::Ahead {
                count: MAX_AHEAD + 1
            }
        ),
        Err(AppStateError::InvalidChange)
    );
    assert_eq!(state.ahead("a").unwrap(), MAX_AHEAD);
    assert_eq!(state.ahead("b").unwrap(), 0);
    assert!(state.listening("a").unwrap().history.is_empty());
    state
        .change_listening(
            "a",
            ListeningChange::Finish {
                chapter_id: "marked".into(),
            },
        )
        .unwrap();
    state.forget_book("a").unwrap();
    state.save_bookmark(bookmark("a", "late", 123)).unwrap();
    let reopened = AppState::open(path);
    assert_eq!(reopened.ahead("a").unwrap(), 0);
    assert!(reopened.listening("a").unwrap().history.is_empty());
    assert!(reopened.snapshot().unwrap().bookmark.is_none());
}

#[test]
fn write_failure_does_not_publish_progress_or_replace_the_resume_target() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("app-state.json");
    let state = AppState::open(path.clone());
    state.save_bookmark(bookmark("a", "10", 25)).unwrap();
    std::fs::rename(&path, path.with_extension("bak")).unwrap();
    std::fs::create_dir(&path).unwrap();
    assert_eq!(
        state.save_bookmark(bookmark("a", "50", 55)),
        Err(AppStateError::WriteFailed)
    );
    assert_eq!(state.listening("a").unwrap().history.len(), 1);
    assert_eq!(state.snapshot().unwrap().bookmark.unwrap().chapter_id, "10");
}

#[tokio::test]
async fn directory_requires_matching_source_mode_adoption_and_all_spoken_media() {
    let dir = tempfile::tempdir().unwrap();
    let db = crate::database::open(&dir.path().join("test.sqlite"))
        .await
        .unwrap();
    let audio = ChapterAudioState::new(dir.path().join("audio"));
    for sql in [
        "INSERT INTO projects VALUES ('p','Title','',1,'importing','1','1')",
        "INSERT INTO sources VALUES ('s','p',0,'story.txt','utf-8','hash','raw',6,'hash','text',6)",
        "INSERT INTO chapters VALUES ('c','p','s',NULL,'Chapter',0,6,NULL,0,'[]')",
        "INSERT INTO chapter_audio_runs
         (id, project_id, chapter_id, mode, source_id, source_sha256, status, stage, unit_count,
          completed_units, revision, created_at, adoption)
         VALUES ('r','p','c','narrator','s','hash','succeeded','finished',3,3,1,'1','adopted')",
        r#"INSERT INTO chapter_audio_units
           (id,run_id,"index",segment_id,range_start,range_end,line,target_kind,character_id,voice,status,media_id)
           VALUES ('u0','r',0,'seg',0,2,0,'narrator','','v','done','m0'),
                  ('u1','r',1,'seg',2,4,0,'narrator','','','empty',NULL),
                  ('u2','r',2,'seg',4,6,0,'narrator','','v','done','m2')"#,
    ] {
        db.execute_unprepared(sql).await.unwrap();
    }
    let chapters = || playable::chapters(&db, &audio, "p", ChapterAudioMode::Narrator);
    for id in ["m0", "m2"] {
        assert!(chapters().await.unwrap().is_empty());
        let path = dir.path().join(id);
        std::fs::write(&path, b"directory checks presence only").unwrap();
        assert!(audio.publish_media(id, path));
    }
    assert_eq!(chapters().await.unwrap(), ["c"]);
    assert!(
        playable::chapters(&db, &audio, "p", ChapterAudioMode::MultiRole)
            .await
            .unwrap()
            .is_empty()
    );
    assert!(
        playable::chapters(&db, &audio, "other", ChapterAudioMode::Narrator)
            .await
            .unwrap()
            .is_empty()
    );
    for (invalidate, restore) in [
        ("UPDATE chapters SET end=5", "UPDATE chapters SET end=6"),
        (
            "UPDATE sources SET text_sha256='changed'",
            "UPDATE sources SET text_sha256='hash'",
        ),
        (
            "UPDATE chapter_audio_runs SET adoption='pending'",
            "UPDATE chapter_audio_runs SET adoption='adopted'",
        ),
        (
            "UPDATE chapter_audio_units SET status='failed' WHERE id='u1'",
            "UPDATE chapter_audio_units SET status='empty' WHERE id='u1'",
        ),
    ] {
        db.execute_unprepared(invalidate).await.unwrap();
        assert!(chapters().await.unwrap().is_empty());
        db.execute_unprepared(restore).await.unwrap();
        assert_eq!(chapters().await.unwrap(), ["c"]);
    }
    std::fs::remove_file(dir.path().join("m2")).unwrap();
    assert!(chapters().await.unwrap().is_empty());
}
